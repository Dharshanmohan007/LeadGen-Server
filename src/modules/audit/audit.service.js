import crypto from "node:crypto";
import { isIP } from "node:net";
import mongoose from "mongoose";
import { isStrictObjectId } from "../../middleware/validate.middleware.js";
import AuditLog, {
  AUDIT_EVENT_CATEGORIES,
  AUDIT_EVENT_OUTCOMES,
  AUDIT_EVENT_TYPES,
  LOGIN_HISTORY_EVENT_TYPES,
} from "../../models/auditLog.model.js";
import logger, { redactSensitiveText } from "../../utils/logger.js";

const DEFAULT_MODEL_CREATE = AuditLog.create;

const ALLOWED_ACTOR_ROLES = new Set([
  "dsa",
  "super_admin",
  "customer",
  "anonymous",
  "unknown",
]);

/**
 * Explicit allowlist of non-sensitive diagnostic metadata keys permitted inside
 * persistent audit records. Any secret, token, password, body, or customer PII
 * key is automatically discarded before writing to MongoDB.
 */
export const ALLOWED_AUDIT_META_KEYS = new Set([
  "portal",
  "reason",
  "errorCode",
  "httpStatus",
  "method",
  "path",
  "rememberMe",
  "fromStatus",
  "toStatus",
  "updatedFields",
  "sessionsRevoked",
  "attemptedRoles",
  "providerConfigured",
  "hadActiveSession",
  "referenceId",
  "documentType",
  "version",
  "reviewStatus",
  "cibilStatus",
  "channel",
  "stage",
  "mimeType",
  "size",
]);

const FORBIDDEN_VALUE_PATTERNS = [
  /@/,
  /\b[6-9]\d{9}\b/,
  /\b[A-Z]{5}\d{4}[A-Z]\b/i,
  /\bbearer\s+\S+/i,
  /mongodb(?:\+srv)?:\/\//i,
  /bot\d+:[A-Za-z0-9_-]+/i,
  /muktiva_session=/i,
  /muktiva_customer_session=/i,
];

const sanitizeMetaString = (value) => {
  const redacted = redactSensitiveText(value).trim().slice(0, 160);
  if (!redacted) return "";
  if (FORBIDDEN_VALUE_PATTERNS.some((pattern) => pattern.test(redacted))) {
    return "[REDACTED]";
  }
  return redacted;
};

/**
 * Strips any non-allowlisted fields and scrubs secret/PII patterns from audit
 * metadata so sensitive values can never reach MongoDB or audit API responses.
 */
export const sanitizeAuditMetadata = (rawMeta = {}) => {
  if (!rawMeta || typeof rawMeta !== "object" || Array.isArray(rawMeta)) {
    return {};
  }

  const clean = {};

  for (const key of Object.keys(rawMeta)) {
    if (!ALLOWED_AUDIT_META_KEYS.has(key)) {
      continue;
    }

    const val = rawMeta[key];
    if (val === undefined || val === null || val === "") {
      continue;
    }

    if (typeof val === "boolean") {
      clean[key] = val;
    } else if (typeof val === "number" && Number.isFinite(val)) {
      clean[key] = val;
    } else if (typeof val === "string") {
      clean[key] = sanitizeMetaString(val);
    } else if (Array.isArray(val)) {
      clean[key] = val
        .filter((item) => typeof item === "string")
        .slice(0, 12)
        .map(sanitizeMetaString)
        .filter(Boolean);
    }
  }

  return clean;
};

export const normalizeAuditIp = (rawIp) => {
  if (typeof rawIp !== "string") return null;
  let cleaned = rawIp.trim();
  if (!cleaned) return null;
  if (cleaned.startsWith("::ffff:")) {
    cleaned = cleaned.slice("::ffff:".length);
  }
  if (!isIP(cleaned)) return null;
  return cleaned.slice(0, 64);
};

export const extractRequestAuditContext = (req) => {
  if (!req || typeof req !== "object") {
    return {
      requestId: null,
      ipAddress: null,
      userAgent: "",
      method: null,
      path: null,
    };
  }

  const rawUa = typeof req.get === "function"
    ? req.get("user-agent")
    : req.headers?.["user-agent"];

  return {
    requestId: req.requestId ? String(req.requestId).slice(0, 64) : null,
    ipAddress: normalizeAuditIp(req.ip || req.socket?.remoteAddress),
    userAgent: redactSensitiveText(rawUa || "").slice(0, 256),
    method: req.method ? String(req.method).toUpperCase().slice(0, 12) : null,
    path: String(req.originalUrl || req.url || "/")
      .split("?")[0]
      .slice(0, 160),
  };
};

/**
 * Middleware assigning a validated/generated correlation `req.requestId` to
 * correlate Pino logs and persistent MongoDB audit records cleanly.
 */
export const attachRequestContext = (req, res, next) => {
  const incoming = req.get?.("x-request-id");
  const isSafeIncoming =
    typeof incoming === "string" &&
    /^[a-zA-Z0-9_-]{8,64}$/.test(incoming.trim());

  const requestId = isSafeIncoming
    ? incoming.trim()
    : crypto.randomUUID();

  req.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);
  return next();
};

const normalizeObjectIdOrNull = (val) =>
  val && isStrictObjectId(String(val)) ? String(val) : null;

export const buildSafeAuditDocument = ({
  eventType,
  category,
  actorUserId = null,
  actorRole = "anonymous",
  targetUserId = null,
  action,
  outcome = "success",
  requestContext = {},
  metadata = {},
  timestamp = new Date(),
}) => {
  if (!AUDIT_EVENT_TYPES.includes(eventType)) {
    throw new Error(`Unsupported audit eventType: ${eventType}`);
  }
  if (!AUDIT_EVENT_CATEGORIES.includes(category)) {
    throw new Error(`Unsupported audit category: ${category}`);
  }
  if (!AUDIT_EVENT_OUTCOMES.includes(outcome)) {
    throw new Error(`Unsupported audit outcome: ${outcome}`);
  }

  const normalizedRole = !actorRole
    ? "anonymous"
    : ALLOWED_ACTOR_ROLES.has(actorRole)
      ? actorRole
      : "unknown";

  const mergedMeta = {
    ...(requestContext.method ? { method: requestContext.method } : {}),
    ...(requestContext.path ? { path: requestContext.path } : {}),
    ...metadata,
  };

  return {
    eventType,
    category,
    actorUserId: normalizeObjectIdOrNull(actorUserId),
    actorRole: normalizedRole,
    targetUserId: normalizeObjectIdOrNull(targetUserId),
    action: sanitizeMetaString(action || eventType).slice(0, 80),
    outcome,
    timestamp: timestamp instanceof Date ? timestamp : new Date(timestamp),
    requestId: requestContext.requestId || null,
    ipAddress: normalizeAuditIp(requestContext.ipAddress),
    userAgent: redactSensitiveText(requestContext.userAgent || "").slice(0, 256),
    metadata: sanitizeAuditMetadata(mergedMeta),
  };
};

const canPersistAuditRecord = () =>
  mongoose.connection.readyState === 1 ||
  AuditLog.create !== DEFAULT_MODEL_CREATE;

/**
 * Safely persists an audit event without ever throwing back to the caller or
 * breaking the primary business operation if MongoDB is unavailable.
 */
export const recordAuditEvent = async (eventInput) => {
  let safeDoc;
  try {
    safeDoc = buildSafeAuditDocument(eventInput);
  } catch (buildErr) {
    logger.error(
      {
        component: "audit",
        errMessage: redactSensitiveText(buildErr?.message),
      },
      "Invalid audit event payload rejected"
    );
    return { persisted: false, error: buildErr };
  }

  logger.info(
    {
      component: "audit",
      eventType: safeDoc.eventType,
      category: safeDoc.category,
      outcome: safeDoc.outcome,
      actorRole: safeDoc.actorRole,
      requestId: safeDoc.requestId,
    },
    "Security audit event recorded"
  );

  if (!canPersistAuditRecord()) {
    logger.warn(
      {
        component: "audit",
        eventType: safeDoc.eventType,
        requestId: safeDoc.requestId,
      },
      "Skipped persistent audit write because database connection is inactive"
    );
    return { persisted: false, skipped: true };
  }

  try {
    const created = await AuditLog.create(safeDoc);
    return { persisted: true, id: String(created._id) };
  } catch (dbErr) {
    logger.error(
      {
        component: "audit",
        eventType: safeDoc.eventType,
        requestId: safeDoc.requestId,
        errName: dbErr?.name || "Error",
        errMessage: redactSensitiveText(dbErr?.message),
      },
      "Failed to persist security audit record"
    );
    return { persisted: false, error: dbErr };
  }
};

export const sanitizeAuditEntryForClient = (doc) => ({
  id: String(doc._id),
  eventType: doc.eventType,
  category: doc.category,
  actorUserId: doc.actorUserId ? String(doc.actorUserId) : null,
  actorRole: doc.actorRole || "anonymous",
  targetUserId: doc.targetUserId ? String(doc.targetUserId) : null,
  action: doc.action,
  outcome: doc.outcome,
  timestamp: doc.timestamp,
  requestId: doc.requestId || null,
  ipAddress: doc.ipAddress || null,
  userAgent: doc.userAgent || "",
  metadata: sanitizeAuditMetadata(doc.metadata || {}),
});

/**
 * Queries persistent `AuditLog` entries with validated filters, strict bounds,
 * and safe timestamp sorting (supports both full audit logs & login history).
 */
export const queryAuditLogs = async ({ query = {}, loginHistoryOnly = false }) => {
  const filter = {};

  if (loginHistoryOnly) {
    filter.category = "auth";
    if (
      typeof query.eventType === "string" &&
      query.eventType !== "" &&
      query.eventType !== "all" &&
      LOGIN_HISTORY_EVENT_TYPES.includes(query.eventType)
    ) {
      filter.eventType = query.eventType;
    } else {
      filter.eventType = { $in: LOGIN_HISTORY_EVENT_TYPES };
    }
  } else {
    if (
      typeof query.category === "string" &&
      query.category !== "" &&
      query.category !== "all" &&
      AUDIT_EVENT_CATEGORIES.includes(query.category)
    ) {
      filter.category = query.category;
    }

    if (
      typeof query.eventType === "string" &&
      query.eventType !== "" &&
      query.eventType !== "all" &&
      AUDIT_EVENT_TYPES.includes(query.eventType)
    ) {
      filter.eventType = query.eventType;
    }
  }

  if (
    typeof query.outcome === "string" &&
    query.outcome !== "" &&
    query.outcome !== "all" &&
    AUDIT_EVENT_OUTCOMES.includes(query.outcome)
  ) {
    filter.outcome = query.outcome;
  }

  if (isStrictObjectId(query.actorUserId)) {
    filter.actorUserId = query.actorUserId;
  }

  if (isStrictObjectId(query.targetUserId)) {
    filter.targetUserId = query.targetUserId;
  }

  if (
    (typeof query.dateFrom === "string" && query.dateFrom) ||
    (typeof query.dateTo === "string" && query.dateTo)
  ) {
    filter.timestamp = {};
    if (typeof query.dateFrom === "string" && query.dateFrom) {
      const fromDate = new Date(query.dateFrom);
      if (!Number.isNaN(fromDate.getTime())) {
        filter.timestamp.$gte = fromDate;
      }
    }
    if (typeof query.dateTo === "string" && query.dateTo) {
      const toDate = new Date(query.dateTo);
      if (!Number.isNaN(toDate.getTime())) {
        toDate.setUTCHours(23, 59, 59, 999);
        filter.timestamp.$lte = toDate;
      }
    }
    if (Object.keys(filter.timestamp).length === 0) {
      delete filter.timestamp;
    }
  }

  const sortDirection = query.sortOrder === "asc" ? 1 : -1;
  const parsedLimit = Number(query.limit);
  const limit = Number.isInteger(parsedLimit)
    ? Math.min(Math.max(parsedLimit, 1), 50)
    : 20;
  const parsedPage = Number(query.page);
  const page = Number.isInteger(parsedPage)
    ? Math.min(Math.max(parsedPage, 1), 10000)
    : 1;
  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    AuditLog.find(filter)
      .sort({ timestamp: sortDirection })
      .skip(skip)
      .limit(limit)
      .lean(),
    AuditLog.countDocuments(filter),
  ]);

  return {
    items: items.map(sanitizeAuditEntryForClient),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(Math.ceil(total / limit), 1),
    },
  };
};
