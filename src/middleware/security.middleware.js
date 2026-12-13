import cors from "cors";
import helmet from "helmet";
import {
  extractRequestAuditContext,
  recordAuditEvent,
} from "../modules/audit/audit.service.js";
import { isProductionRuntime } from "../utils/logger.js";
import {
  CUSTOMER_SESSION_COOKIE_NAME,
  parseCookies,
  SESSION_COOKIE_NAME,
} from "./auth.middleware.js";

export const DEPLOYED_FRONTEND_ORIGIN = "https://lead-generation-clinet.vercel.app";

export const LOCAL_DEV_ORIGINS = Object.freeze([
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);

const SAFE_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const BODYLESS_MUTATION_PATHS = new Set([
  "/api/auth/logout",
  "/api/customer/auth/logout",
  "/api/telegram/link",
  "/api/telegram/disconnect",
  "/api/dsa/notifications/read-all",
]);

const NOTIFICATION_READ_PATH_REGEX = /^\/api\/dsa\/notifications\/[^/]+\/read$/;
const DSA_ENQUIRY_DELETE_PATH_REGEX =
  /^\/api\/dsa\/enquiries\/(?:(?:website|cibil|bank-rejected|manual|deleted)\/)?[^/]+$/;
const DSA_DELETED_RECOVER_PATH_REGEX =
  /^\/api\/dsa\/enquiries\/deleted\/[^/]+\/recover$/;

export const normalizeOrigin = (origin) =>
  typeof origin === "string" ? origin.trim().replace(/\/+$/, "") : "";

export const isLocalhostOrigin = (origin) => {
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return false;
  }
};

const isValidHttpOrigin = (origin, { requireHttps = false } = {}) => {
  if (!origin || origin === "null" || origin.includes("*")) {
    return false;
  }
  try {
    const parsed = new URL(origin);
    const validProtocol = requireHttps
      ? parsed.protocol === "https:"
      : parsed.protocol === "http:" || parsed.protocol === "https:";
    return (
      validProtocol &&
      Boolean(parsed.host) &&
      parsed.pathname === "/" &&
      !parsed.search &&
      !parsed.hash
    );
  } catch {
    return false;
  }
};

const extractOriginFromReferer = (refererHeader) => {
  if (typeof refererHeader !== "string" || !refererHeader.trim()) {
    return "";
  }
  try {
    const parsed = new URL(refererHeader.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    return normalizeOrigin(parsed.origin);
  } catch {
    return "";
  }
};

const getCleanRequestPath = (req) =>
  String(req.originalUrl || req.url || "/").split("?")[0];

const isBodylessMutationPath = (cleanPath, method = "") =>
  BODYLESS_MUTATION_PATHS.has(cleanPath) ||
  NOTIFICATION_READ_PATH_REGEX.test(cleanPath) ||
  (method === "DELETE" && DSA_ENQUIRY_DELETE_PATH_REGEX.test(cleanPath)) ||
  (method === "POST" && DSA_DELETED_RECOVER_PATH_REGEX.test(cleanPath));

const isProtectedMutationPath = (cleanPath) =>
  cleanPath.startsWith("/api/dsa") ||
  cleanPath.startsWith("/api/super-admin") ||
  cleanPath.startsWith("/api/customer") ||
  cleanPath === "/api/auth/change-password" ||
  cleanPath === "/api/auth/logout" ||
  (cleanPath.startsWith("/api/telegram") &&
    cleanPath !== "/api/telegram/webhook");

const hasIncomingRequestBody = (req) => {
  const contentLength = Number(req.headers?.["content-length"]);
  if (Number.isFinite(contentLength) && contentLength > 0) {
    return true;
  }
  if (req.headers?.["transfer-encoding"]) {
    return true;
  }
  return false;
};

/**
 * Collects trusted frontend origins dynamically per request:
 * - Production (`NODE_ENV=production` or `VERCEL=1`): allows ONLY the exact
 *   production frontend origin (plus explicit non-localhost https:// env origins).
 *   Never allows localhost or wildcard `*` in production.
 * - Local development / test: allows localhost Vite dev origins alongside the
 *   deployed frontend origin and explicit non-wildcard http(s) origins.
 */
export const getAllowedOrigins = (env = process.env) => {
  const isProd =
    env.NODE_ENV === "production" || env.VERCEL === "1";

  const configured = [env.CLIENT_URL, env.FRONTEND_URL, env.ALLOWED_ORIGINS]
    .filter(Boolean)
    .flatMap((entry) => String(entry).split(","))
    .map(normalizeOrigin)
    .filter((origin) => {
      if (!isValidHttpOrigin(origin, { requireHttps: isProd })) {
        return false;
      }
      if (isProd && isLocalhostOrigin(origin)) {
        return false;
      }
      return true;
    });

  if (isProd) {
    return Array.from(new Set([DEPLOYED_FRONTEND_ORIGIN, ...configured]));
  }

  return Array.from(
    new Set([...configured, ...LOCAL_DEV_ORIGINS, DEPLOYED_FRONTEND_ORIGIN])
  );
};

const CORS_AUDIT_COOLDOWN_MS = 60 * 1000;
const MAX_CORS_THROTTLE_ENTRIES = 1000;
const corsAuditCooldownMap = new Map();

export const resetCorsAuditThrottleForTest = () => {
  if (process.env.NODE_ENV === "test") {
    corsAuditCooldownMap.clear();
  }
};

const shouldAuditCorsRejection = (req) => {
  const method = String(req.method || "GET").toUpperCase();
  if (SAFE_HTTP_METHODS.has(method)) {
    return false;
  }

  const now = Date.now();
  const context = extractRequestAuditContext(req);
  const ipKey = context.ipAddress || "unknown";
  const lastLoggedAt = corsAuditCooldownMap.get(ipKey);

  if (lastLoggedAt !== undefined && now - lastLoggedAt < CORS_AUDIT_COOLDOWN_MS) {
    return false;
  }

  if (corsAuditCooldownMap.size >= MAX_CORS_THROTTLE_ENTRIES) {
    for (const [k, ts] of corsAuditCooldownMap.entries()) {
      if (now - ts >= CORS_AUDIT_COOLDOWN_MS) {
        corsAuditCooldownMap.delete(k);
      }
    }
    if (corsAuditCooldownMap.size >= MAX_CORS_THROTTLE_ENTRIES) {
      const oldestKey = corsAuditCooldownMap.keys().next().value;
      if (oldestKey !== undefined) {
        corsAuditCooldownMap.delete(oldestKey);
      }
    }
  }

  corsAuditCooldownMap.set(ipKey, now);
  return true;
};

export const createCorsMiddleware = () => {
  const corsMiddleware = cors({
    origin(requestOrigin, callback) {
      if (!requestOrigin) {
        return callback(null, true);
      }

      const normalizedRequestOrigin = normalizeOrigin(requestOrigin);
      const allowedOrigins = getAllowedOrigins();

      if (
        normalizedRequestOrigin !== "null" &&
        !normalizedRequestOrigin.includes("*") &&
        allowedOrigins.includes(normalizedRequestOrigin)
      ) {
        return callback(null, true);
      }

      const corsError = new Error(
        `Origin ${requestOrigin} is not allowed by CORS.`
      );
      corsError.statusCode = 403;
      corsError.errorCode = "CORS_ORIGIN_DENIED";
      return callback(corsError);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
    optionsSuccessStatus: 204,
    maxAge: 600,
  });

  return (req, res, next) => {
    corsMiddleware(req, res, (err) => {
      if (err?.errorCode === "CORS_ORIGIN_DENIED" && shouldAuditCorsRejection(req)) {
        void recordAuditEvent({
          eventType: "security.csrf_blocked",
          category: "security",
          actorRole: "anonymous",
          action: "cors_origin_blocked",
          outcome: "failure",
          requestContext: extractRequestAuditContext(req),
          metadata: {
            errorCode: "CORS_ORIGIN_DENIED",
            reason: "untrusted_origin",
          },
        });
      }
      return next(err);
    });
  };
};

/**
 * Configures Helmet security headers tailored for the Express JSON API backend.
 * HSTS is handled dynamically in `additionalSecurityHeaders` for HTTPS production only,
 * and legacy `X-XSS-Protection` is omitted in favor of modern CSP protections.
 */
export const configureHelmetMiddleware = () =>
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    frameguard: { action: "deny" },
    xContentTypeOptions: true,
    referrerPolicy: { policy: "no-referrer" },
    hsts: false,
    xssFilter: false,
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        "default-src": ["'none'"],
        "base-uri": ["'none'"],
        "form-action": ["'none'"],
        "frame-ancestors": ["'none'"],
        "object-src": ["'none'"],
      },
    },
  });

/**
 * Adds modern `Permissions-Policy` and HTTPS-production-only `Strict-Transport-Security`.
 */
export const additionalSecurityHeaders = (req, res, next) => {
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()"
  );

  const forwardedProto = req.get?.("x-forwarded-proto");
  const firstForwardedProto =
    typeof forwardedProto === "string"
      ? forwardedProto.split(",")[0].trim().toLowerCase()
      : "";
  const isHttps = Boolean(req.secure) || firstForwardedProto === "https";

  if (isProductionRuntime() && isHttps) {
    res.setHeader(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains"
    );
  }

  return next();
};

const buildSecurityRejection = ({ statusCode, errorCode, message }) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  return err;
};

const rejectCsrfRequest = (next, req, { action, errorCode, reason, message }) => {
  void recordAuditEvent({
    eventType: "security.csrf_blocked",
    category: "security",
    actorRole: "anonymous",
    action,
    outcome: "failure",
    requestContext: extractRequestAuditContext(req),
    metadata: {
      errorCode,
      reason,
    },
  });

  return next(
    buildSecurityRejection({
      statusCode: 403,
      errorCode,
      message,
    })
  );
};

/**
 * CSRF & Content-Type defense-in-depth middleware for `/api` mutations:
 * - Excludes safe `GET`, `HEAD`, and `OPTIONS` methods.
 * - Excludes server-to-server `POST /api/telegram/webhook` (verified via secret token).
 * - Validates `Origin` (or `Referer` fallback when `Origin` is absent) against exact
 *   trusted origins, rejecting untrusted or missing headers on cookie-authenticated
 *   and protected mutation endpoints.
 * - Enforces `application/json` on payload-bearing / JSON API mutations while allowing
 *   bodyless action calls (logout, telegram link/disconnect, notification mark-read)
 *   to omit `Content-Type` only when no body is sent.
 */
export const csrfAndContentTypeProtection = (req, res, next) => {
  const method = String(req.method || "GET").toUpperCase();
  if (SAFE_HTTP_METHODS.has(method)) {
    return next();
  }

  const cleanPath = getCleanRequestPath(req);
  if (cleanPath === "/api/telegram/webhook") {
    return next();
  }

  const allowedOrigins = getAllowedOrigins();
  const rawOrigin = req.get?.("origin");
  const rawReferer = req.get?.("referer");
  const cookies = parseCookies(req.headers?.cookie);
  const hasSessionCookie = Boolean(
    cookies[SESSION_COOKIE_NAME] || cookies[CUSTOMER_SESSION_COOKIE_NAME]
  );

  if (rawOrigin !== undefined) {
    const normalizedOrigin = normalizeOrigin(rawOrigin);
    if (
      !normalizedOrigin ||
      normalizedOrigin === "null" ||
      !allowedOrigins.includes(normalizedOrigin)
    ) {
      return rejectCsrfRequest(next, req, {
        action: "Blocked cross-site request with untrusted Origin header",
        errorCode: "CSRF_ORIGIN_DENIED",
        reason: "untrusted_origin",
        message: "Cross-site request blocked: untrusted origin.",
      });
    }
  } else if (rawReferer !== undefined) {
    const refererOrigin = extractOriginFromReferer(rawReferer);
    if (!refererOrigin || !allowedOrigins.includes(refererOrigin)) {
      return rejectCsrfRequest(next, req, {
        action: "Blocked cross-site request with untrusted Referer header",
        errorCode: "CSRF_ORIGIN_DENIED",
        reason: "untrusted_referer",
        message: "Cross-site request blocked: untrusted referer.",
      });
    }
  } else if (hasSessionCookie || isProtectedMutationPath(cleanPath)) {
    return rejectCsrfRequest(next, req, {
      action: "Blocked protected mutation missing Origin and Referer headers",
      errorCode: "CSRF_ORIGIN_REQUIRED",
      reason: "missing_origin_and_referer",
      message:
        "Request blocked: Origin or Referer header is required for protected state-changing requests.",
    });
  }

  const rawContentType = req.get?.("content-type");
  const hasBody = hasIncomingRequestBody(req);
  const allowEmptyBodyWithoutContentType =
    isBodylessMutationPath(cleanPath, method) && !hasBody;

  if (rawContentType !== undefined) {
    if (!req.is("application/json")) {
      return next(
        buildSecurityRejection({
          statusCode: 415,
          errorCode: "UNSUPPORTED_MEDIA_TYPE",
          message:
            "Unsupported Content-Type. State-changing API requests must use application/json.",
        })
      );
    }
  } else if (!allowEmptyBodyWithoutContentType) {
    return next(
      buildSecurityRejection({
        statusCode: 415,
        errorCode: "UNSUPPORTED_MEDIA_TYPE",
        message:
          "Missing Content-Type header. State-changing API requests must use application/json.",
      })
    );
  }

  return next();
};
