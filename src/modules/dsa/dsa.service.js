import mongoose from "mongoose";
import {
  isEnquiryIdentifier,
  isStrictObjectId,
} from "../../middleware/validate.middleware.js";
import BankRejectedEnquiry from "../../models/bankRejectedEnquiry.model.js";
import CibilEnquiry from "../../models/cibilEnquiry.model.js";
import DeletedEnquiry, {
  RECOVERABLE_ENQUIRY_SOURCES,
} from "../../models/deletedEnquiry.model.js";
import Enquiry, { ENQUIRY_STATUS_VALUES } from "../../models/enquiry.model.js";
import ManualEnquiry from "../../models/manualEnquiry.model.js";
import User from "../../models/user.model.js";
import { generateReferenceId } from "../../utils/generateReference.js";
import { recordAuditEvent } from "../audit/audit.service.js";
import { sanitizeUserForClient } from "../auth/auth.service.js";
import { notifyCustomerApplicationEvent } from "../customer/customerNotification.service.js";
import {
  buildConsentEvidence,
  isDuplicateReferenceError,
} from "../enquiry/enquiry.service.js";
import {
  EMPLOYMENT_TYPES,
  LOAN_PURPOSE_OPTIONS,
} from "../enquiry/enquiry.validator.js";

const SOURCE_MODEL_MAP = {
  website: Enquiry,
  cibil: CibilEnquiry,
  bank_rejected: BankRejectedEnquiry,
  manual: ManualEnquiry,
};

const SOURCE_ORDER = ["website", "cibil", "bank_rejected", "manual"];
const MAX_REFERENCE_GENERATION_ATTEMPTS = 5;

const canQueryModel = (Model, methodName) =>
  mongoose.connection.readyState === 1 ||
  Object.prototype.hasOwnProperty.call(Model, methodName);

const ALLOWED_SORT_FIELDS = new Set([
  "createdAt",
  "amount",
  "income",
  "name",
  "status",
]);

const escapeRegex = (str) =>
  String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const getDsaProfile = async (userId) => {
  const user = await User.findById(userId).select(
    "_id name email mobile city companyName role status approvedAt lastLoginAt createdAt telegram"
  );
  if (!user) {
    const err = new Error("DSA profile not found.");
    err.statusCode = 404;
    throw err;
  }
  return sanitizeUserForClient(user);
};

export const updateDsaProfile = async (userId, payload, requestContext = {}) => {
  const duplicateMobile = await User.findOne({
    mobile: payload.mobile,
    _id: { $ne: userId },
  }).select("_id");

  if (duplicateMobile) {
    const conflictError = new Error(
      "This mobile number is already registered with another account."
    );
    conflictError.statusCode = 409;
    throw conflictError;
  }

  // Email, role, and status are intentionally excluded from self-service updates
  const updated = await User.findByIdAndUpdate(
    userId,
    {
      $set: {
        name: payload.name,
        mobile: payload.mobile,
        city: payload.city,
        companyName: payload.companyName || "",
      },
    },
    { new: true, runValidators: true }
  ).select(
    "_id name email mobile city companyName role status approvedAt lastLoginAt createdAt telegram"
  );

  if (!updated) {
    const err = new Error("DSA profile not found.");
    err.statusCode = 404;
    throw err;
  }

  await recordAuditEvent({
    eventType: "account.dsa_profile_updated",
    category: "account",
    actorUserId: updated._id,
    actorRole: updated.role || "dsa",
    targetUserId: updated._id,
    action: "update_dsa_profile",
    outcome: "success",
    requestContext,
    metadata: {
      updatedFields: Object.keys(payload || {}),
    },
  });

  return sanitizeUserForClient(updated);
};

/**
 * Generates zero-filled trend buckets so daily/weekly/monthly charts always
 * align cleanly even on days with zero submissions.
 */
const buildTrendBuckets = (period) => {
  const now = new Date();
  const buckets = [];

  if (period === "weekly") {
    for (let i = 7; i >= 0; i -= 1) {
      const start = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i * 7)
      );
      const dayOfWeek = start.getUTCDay();
      const diffToMonday = (dayOfWeek + 6) % 7;
      start.setUTCDate(start.getUTCDate() - diffToMonday);
      const key = start.toISOString().slice(0, 10);
      if (!buckets.some((b) => b.key === key)) {
        buckets.push({
          key,
          label: `Wk ${start.toLocaleDateString("en-IN", {
            day: "2-digit",
            month: "short",
            timeZone: "UTC",
          })}`,
          start,
        });
      }
    }
    return buckets;
  }

  if (period === "monthly") {
    for (let i = 5; i >= 0; i -= 1) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(
        2,
        "0"
      )}`;
      buckets.push({
        key,
        label: d.toLocaleDateString("en-IN", {
          month: "short",
          year: "2-digit",
          timeZone: "UTC",
        }),
        start: d,
      });
    }
    return buckets;
  }

  // Default: daily (last 14 days)
  for (let i = 13; i >= 0; i -= 1) {
    const d = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i)
    );
    const key = d.toISOString().slice(0, 10);
    buckets.push({
      key,
      label: d.toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        timeZone: "UTC",
      }),
      start: d,
    });
  }
  return buckets;
};

const getBucketKey = (date, period) => {
  const d = new Date(date);
  if (period === "monthly") {
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(
      2,
      "0"
    )}`;
  }
  if (period === "weekly") {
    const monday = new Date(
      Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
    );
    const diff = (monday.getUTCDay() + 6) % 7;
    monday.setUTCDate(monday.getUTCDate() - diff);
    return monday.toISOString().slice(0, 10);
  }
  return d.toISOString().slice(0, 10);
};

export const getDsaDashboardStats = async (period = "daily") => {
  const safePeriod = ["daily", "weekly", "monthly"].includes(period)
    ? period
    : "daily";
  const activeFilter = { isArchived: { $ne: true } };

  const buckets = buildTrendBuckets(safePeriod);
  const earliestStart = buckets[0]?.start || new Date(0);

  const [
    websiteCounts,
    cibilCounts,
    bankCounts,
    manualCounts,
    deletedEnquiries,
    websiteRecentForTrend,
    cibilRecentForTrend,
    bankRecentForTrend,
    manualRecentForTrend,
  ] = await Promise.all([
    Enquiry.aggregate([
      { $match: activeFilter },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    CibilEnquiry.aggregate([
      { $match: activeFilter },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    BankRejectedEnquiry.aggregate([
      { $match: activeFilter },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    canQueryModel(ManualEnquiry, "aggregate")
      ? ManualEnquiry.aggregate([
          { $match: activeFilter },
          { $group: { _id: "$status", count: { $sum: 1 } } },
        ])
      : Promise.resolve([]),
    canQueryModel(DeletedEnquiry, "countDocuments")
      ? DeletedEnquiry.countDocuments({})
      : Promise.resolve(0),
    Enquiry.find({ ...activeFilter, createdAt: { $gte: earliestStart } })
      .select("createdAt")
      .lean(),
    CibilEnquiry.find({ ...activeFilter, createdAt: { $gte: earliestStart } })
      .select("createdAt")
      .lean(),
    BankRejectedEnquiry.find({
      ...activeFilter,
      createdAt: { $gte: earliestStart },
    })
      .select("createdAt")
      .lean(),
    canQueryModel(ManualEnquiry, "find")
      ? ManualEnquiry.find({ ...activeFilter, createdAt: { $gte: earliestStart } })
          .select("createdAt")
          .lean()
      : Promise.resolve([]),
  ]);

  const statusTotals = {
    new: 0,
    initial_review: 0,
    contacted: 0,
    in_progress: 0,
    follow_up_required: 0,
    qualified: 0,
    documents_requested: 0,
    documents_submitted: 0,
    documents_under_review: 0,
    reupload_required: 0,
    documents_verified: 0,
    referred_to_lender: 0,
    converted: 0,
    rejected: 0,
    closed: 0,
  };

  const sumGroup = (rows) => {
    let total = 0;
    rows.forEach((r) => {
      total += r.count;
      if (Object.prototype.hasOwnProperty.call(statusTotals, r._id)) {
        statusTotals[r._id] += r.count;
      }
    });
    return total;
  };

  const websiteEnquiries = sumGroup(websiteCounts);
  const cibilEnquiries = sumGroup(cibilCounts);
  const bankRejectedEnquiries = sumGroup(bankCounts);
  const manualEnquiries = sumGroup(manualCounts);
  const totalEnquiries =
    websiteEnquiries +
    cibilEnquiries +
    bankRejectedEnquiries +
    manualEnquiries;

  const bucketMap = new Map(
    buckets.map((b) => [
      b.key,
      {
        key: b.key,
        label: b.label,
        website: 0,
        cibil: 0,
        bankRejected: 0,
        manual: 0,
        total: 0,
      },
    ])
  );

  const tallyTrend = (docs, field) => {
    docs.forEach((doc) => {
      const key = getBucketKey(doc.createdAt, safePeriod);
      const entry = bucketMap.get(key);
      if (entry) {
        entry[field] += 1;
        entry.total += 1;
      }
    });
  };

  tallyTrend(websiteRecentForTrend, "website");
  tallyTrend(cibilRecentForTrend, "cibil");
  tallyTrend(bankRecentForTrend, "bankRejected");
  tallyTrend(manualRecentForTrend, "manual");

  return {
    kpis: {
      totalEnquiries,
      websiteEnquiries,
      cibilEnquiries,
      bankRejectedEnquiries,
      manualEnquiries,
      deletedEnquiries,
      newEnquiries: statusTotals.new,
      convertedEnquiries: statusTotals.converted,
    },
    sourceDistribution: [
      { source: "website", label: "Website Enquiries", count: websiteEnquiries },
      { source: "cibil", label: "CIBIL Enquiries", count: cibilEnquiries },
      {
        source: "bank_rejected",
        label: "Bank Rejected Enquiries",
        count: bankRejectedEnquiries,
      },
      { source: "manual", label: "Manual Enquiries", count: manualEnquiries },
    ],
    statusOverview: [
      { status: "new", label: "New", count: statusTotals.new },
      { status: "contacted", label: "Contacted", count: statusTotals.contacted },
      {
        status: "in_progress",
        label: "In Progress",
        count: statusTotals.in_progress,
      },
      {
        status: "follow_up_required",
        label: "Follow-up Required",
        count: statusTotals.follow_up_required,
      },
      { status: "converted", label: "Converted", count: statusTotals.converted },
      { status: "rejected", label: "Rejected", count: statusTotals.rejected },
      { status: "closed", label: "Closed", count: statusTotals.closed },
      ...(statusTotals.qualified > 0
        ? [
            {
              status: "qualified",
              label: "Qualified",
              count: statusTotals.qualified,
            },
          ]
        : []),
      ...[
        { status: "initial_review", label: "Initial Review" },
        { status: "documents_requested", label: "Documents Requested" },
        { status: "documents_submitted", label: "Documents Submitted" },
        { status: "documents_under_review", label: "Documents Under Review" },
        { status: "reupload_required", label: "Re-upload Required" },
        { status: "documents_verified", label: "Documents Verified" },
        { status: "referred_to_lender", label: "Referred to Lender" },
      ]
        .filter((item) => statusTotals[item.status] > 0)
        .map((item) => ({ ...item, count: statusTotals[item.status] })),
    ],
    period: safePeriod,
    trend: Array.from(bucketMap.values()),
  };
};

export const getRecentDsaEnquiries = async (limit = 8) => {
  const safeLimit = Math.min(Math.max(Number(limit) || 8, 1), 25);
  const activeFilter = { isArchived: { $ne: true } };

  const [websiteDocs, cibilDocs, bankDocs, manualDocs] = await Promise.all([
    Enquiry.find(activeFilter)
      .sort({ createdAt: -1 })
      .limit(safeLimit)
      .select("_id referenceId name mobile amount status createdAt")
      .lean(),
    CibilEnquiry.find(activeFilter)
      .sort({ createdAt: -1 })
      .limit(safeLimit)
      .select("_id referenceId name mobile amount status createdAt")
      .lean(),
    BankRejectedEnquiry.find(activeFilter)
      .sort({ createdAt: -1 })
      .limit(safeLimit)
      .select("_id referenceId name mobile amount status createdAt")
      .lean(),
    canQueryModel(ManualEnquiry, "find")
      ? ManualEnquiry.find(activeFilter)
          .sort({ createdAt: -1 })
          .limit(safeLimit)
          .select("_id referenceId name mobile amount status createdAt")
          .lean()
      : Promise.resolve([]),
  ]);

  const combined = [
    ...websiteDocs.map((d) => ({ ...d, source: "website" })),
    ...cibilDocs.map((d) => ({ ...d, source: "cibil" })),
    ...bankDocs.map((d) => ({ ...d, source: "bank_rejected" })),
    ...manualDocs.map((d) => ({ ...d, source: "manual" })),
  ];

  combined.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return combined.slice(0, safeLimit);
};

const buildEnquiryFilter = ({ source, query = {}, isDeleted = false }) => {
  const filter = {};
  const andConditions = [];

  if (!isDeleted) {
    if (query.archived === "true") {
      filter.isArchived = true;
    } else if (query.archived !== "all") {
      filter.isArchived = { $ne: true };
    }
  } else if (
    typeof query.originalSource === "string" &&
    query.originalSource !== "all" &&
    RECOVERABLE_ENQUIRY_SOURCES.includes(query.originalSource)
  ) {
    filter.originalSource = query.originalSource;
  }

  if (
    typeof query.status === "string" &&
    query.status !== "all" &&
    ENQUIRY_STATUS_VALUES.includes(query.status)
  ) {
    filter.status = query.status;
  }

  if (
    typeof query.employment === "string" &&
    query.employment !== "all" &&
    EMPLOYMENT_TYPES.includes(query.employment)
  ) {
    filter.employment = query.employment;
  }

  if (typeof query.city === "string" && query.city.trim()) {
    filter.city = new RegExp(escapeRegex(query.city.trim().slice(0, 80)), "i");
  }

  if (
    typeof query.purpose === "string" &&
    query.purpose !== "all" &&
    LOAN_PURPOSE_OPTIONS.includes(query.purpose)
  ) {
    filter.purpose = query.purpose;
  }

  const hasMinAmount =
    query.minAmount !== undefined && query.minAmount !== null && query.minAmount !== "";
  const hasMaxAmount =
    query.maxAmount !== undefined && query.maxAmount !== null && query.maxAmount !== "";
  const minAmount = hasMinAmount ? Number(query.minAmount) : NaN;
  const maxAmount = hasMaxAmount ? Number(query.maxAmount) : NaN;
  if (Number.isFinite(minAmount) || Number.isFinite(maxAmount)) {
    filter.amount = {};
    if (Number.isFinite(minAmount)) {
      filter.amount.$gte = minAmount;
    }
    if (Number.isFinite(maxAmount)) {
      filter.amount.$lte = maxAmount;
    }
  }

  if (
    (typeof query.dateFrom === "string" && query.dateFrom) ||
    (typeof query.dateTo === "string" && query.dateTo)
  ) {
    const dateRange = {};
    if (typeof query.dateFrom === "string" && query.dateFrom) {
      const fromDate = new Date(query.dateFrom);
      if (!Number.isNaN(fromDate.getTime())) {
        dateRange.$gte = fromDate;
      }
    }
    if (typeof query.dateTo === "string" && query.dateTo) {
      const toDate = new Date(query.dateTo);
      if (!Number.isNaN(toDate.getTime())) {
        toDate.setUTCHours(23, 59, 59, 999);
        dateRange.$lte = toDate;
      }
    }
    if (Object.keys(dateRange).length > 0) {
      if (isDeleted) {
        andConditions.push({
          $or: [
            { originalCreatedAt: dateRange },
            { originalCreatedAt: null, createdAt: dateRange },
          ],
        });
      } else {
        filter.createdAt = dateRange;
      }
    }
  }

  if (typeof query.search === "string" && query.search.trim()) {
    const pattern = new RegExp(escapeRegex(query.search.trim().slice(0, 100)), "i");
    const searchOr = [
      { referenceId: pattern },
      { name: pattern },
      { mobile: pattern },
      { city: pattern },
      ...(source === "bank_rejected" || isDeleted ? [{ bankName: pattern }] : []),
    ];
    if (andConditions.length > 0 || filter.$or) {
      andConditions.push({ $or: searchOr });
    } else {
      filter.$or = searchOr;
    }
  }

  if (andConditions.length > 0) {
    filter.$and = andConditions;
  }

  return filter;
};

export const listEnquiriesBySource = async ({ source, query = {} }) => {
  const Model = SOURCE_MODEL_MAP[source];
  if (!Model) {
    const err = new Error("Unsupported enquiry source.");
    err.statusCode = 400;
    throw err;
  }

  const filter = buildEnquiryFilter({ source, query, isDeleted: false });

  const sortField = ALLOWED_SORT_FIELDS.has(query.sortBy)
    ? query.sortBy
    : "createdAt";
  const sortDirection = query.sortOrder === "asc" ? 1 : -1;

  const parsedLimit = Number(query.limit);
  const limit = Number.isInteger(parsedLimit)
    ? Math.min(Math.max(parsedLimit, 1), 50)
    : 10;
  const parsedPage = Number(query.page);
  const page = Number.isInteger(parsedPage)
    ? Math.min(Math.max(parsedPage, 1), 10000)
    : 1;
  const skip = (page - 1) * limit;

  const [items, total, totalActive, newCount, inProgressCount, convertedCount, archivedCount] =
    await Promise.all([
      Model.find(filter)
        .sort({ [sortField]: sortDirection })
        .skip(skip)
        .limit(limit)
        .lean(),
      Model.countDocuments(filter),
      Model.countDocuments({ isArchived: { $ne: true } }),
      Model.countDocuments({ isArchived: { $ne: true }, status: "new" }),
      Model.countDocuments({
        isArchived: { $ne: true },
        status: { $in: ["contacted", "in_progress", "follow_up_required"] },
      }),
      Model.countDocuments({ isArchived: { $ne: true }, status: "converted" }),
      Model.countDocuments({ isArchived: true }),
    ]);

  return {
    source,
    items: items.map((doc) => ({ ...doc, source })),
    summary: {
      totalActive,
      newCount,
      inProgressCount,
      convertedCount,
      archivedCount,
    },
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(Math.ceil(total / limit), 1),
    },
  };
};

export const listDeletedEnquiries = async ({ query = {} }) => {
  const filter = buildEnquiryFilter({
    source: "deleted",
    query,
    isDeleted: true,
  });

  const requestedSort =
    query.sortBy === "deletedAt" || ALLOWED_SORT_FIELDS.has(query.sortBy)
      ? query.sortBy
      : "deletedAt";
  const sortField =
    requestedSort === "createdAt" ? "originalCreatedAt" : requestedSort;
  const sortDirection = query.sortOrder === "asc" ? 1 : -1;

  const parsedLimit = Number(query.limit);
  const limit = Number.isInteger(parsedLimit)
    ? Math.min(Math.max(parsedLimit, 1), 50)
    : 10;
  const parsedPage = Number(query.page);
  const page = Number.isInteger(parsedPage)
    ? Math.min(Math.max(parsedPage, 1), 10000)
    : 1;
  const skip = (page - 1) * limit;

  const [
    items,
    total,
    totalDeleted,
    websiteCount,
    cibilCount,
    bankRejectedCount,
    manualCount,
  ] = await Promise.all([
    DeletedEnquiry.find(filter)
      .sort({ [sortField]: sortDirection })
      .skip(skip)
      .limit(limit)
      .lean(),
    DeletedEnquiry.countDocuments(filter),
    DeletedEnquiry.countDocuments({}),
    DeletedEnquiry.countDocuments({ originalSource: "website" }),
    DeletedEnquiry.countDocuments({ originalSource: "cibil" }),
    DeletedEnquiry.countDocuments({ originalSource: "bank_rejected" }),
    DeletedEnquiry.countDocuments({ originalSource: "manual" }),
  ]);

  return {
    source: "deleted",
    items: items.map((doc) => ({ ...doc, source: "deleted" })),
    summary: {
      totalDeleted,
      websiteCount,
      cibilCount,
      bankRejectedCount,
      manualCount,
    },
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(Math.ceil(total / limit), 1),
    },
  };
};

export const createManualEnquiryByDsa = async ({ payload, actor }) => {
  if (payload?.consent !== true) {
    const consentError = new Error(
      "Customer enquiry consent must be confirmed before saving."
    );
    consentError.statusCode = 400;
    throw consentError;
  }

  const allowlistedFields = {
    name: payload.name,
    mobile: payload.mobile,
    city: payload.city,
    employment: payload.employment,
    income: payload.income,
    company: payload.company,
    experience: payload.experience,
    amount: payload.amount,
    emi: payload.emi,
    purpose: payload.purpose,
  };

  const consentEvidence = buildConsentEvidence(
    new Date(),
    "Manual personal loan enquiry entered by authorized DSA partner"
  );

  for (
    let attempt = 1;
    attempt <= MAX_REFERENCE_GENERATION_ATTEMPTS;
    attempt += 1
  ) {
    const referenceId = generateReferenceId();
    try {
      const saved = await ManualEnquiry.create({
        ...allowlistedFields,
        referenceId,
        source: "manual",
        status: "new",
        createdBy: actor._id || actor.id,
        createdByName: actor.name || "",
        consent: consentEvidence,
      });

      const plain = saved.toObject ? saved.toObject() : { ...saved };
      return {
        ...plain,
        source: "manual",
      };
    } catch (error) {
      if (
        isDuplicateReferenceError(error) &&
        attempt < MAX_REFERENCE_GENERATION_ATTEMPTS
      ) {
        continue;
      }

      if (isDuplicateReferenceError(error)) {
        const collisionError = new Error(
          "Unable to allocate a unique enquiry reference ID. Please try again."
        );
        collisionError.statusCode = 500;
        throw collisionError;
      }

      throw error;
    }
  }
};

const resolveDeletedEnquiryDocument = async (id) => {
  if (!isEnquiryIdentifier(id)) {
    const invalidIdErr = new Error("Invalid enquiry identifier format.");
    invalidIdErr.statusCode = 400;
    invalidIdErr.errorCode = "INVALID_ID";
    throw invalidIdErr;
  }
  const isObjectId = isStrictObjectId(id);
  const query = isObjectId ? { _id: id } : { referenceId: id };
  return DeletedEnquiry.findOne(query);
};

const resolveEnquiryDocument = async ({ id, source }) => {
  if (!isEnquiryIdentifier(id)) {
    const invalidIdErr = new Error("Invalid enquiry identifier format.");
    invalidIdErr.statusCode = 400;
    invalidIdErr.errorCode = "INVALID_ID";
    throw invalidIdErr;
  }

  const candidates =
    source && SOURCE_MODEL_MAP[source] ? [source] : SOURCE_ORDER;
  const isObjectId = isStrictObjectId(id);

  for (const candidateSource of candidates) {
    const Model = SOURCE_MODEL_MAP[candidateSource];
    if (!canQueryModel(Model, "findOne")) {
      continue;
    }
    const query = isObjectId ? { _id: id } : { referenceId: id };
    const doc = await Model.findOne(query);
    if (doc) {
      return { doc, source: candidateSource, Model };
    }
  }

  const err = new Error("Enquiry record not found.");
  err.statusCode = 404;
  throw err;
};

export const getEnquiryDetail = async ({ id, source }) => {
  if (source === "deleted") {
    const deletedDoc = await resolveDeletedEnquiryDocument(id);
    if (!deletedDoc) {
      const err = new Error("Deleted enquiry record not found.");
      err.statusCode = 404;
      throw err;
    }
    const plain = deletedDoc.toObject ? deletedDoc.toObject() : { ...deletedDoc };
    return {
      ...plain,
      source: "deleted",
    };
  }

  try {
    const { doc, source: resolvedSource } = await resolveEnquiryDocument({
      id,
      source,
    });
    const plain = doc.toObject ? doc.toObject() : { ...doc };
    return {
      ...plain,
      source: resolvedSource,
    };
  } catch (err) {
    if (!source && err.statusCode === 404 && canQueryModel(DeletedEnquiry, "findOne")) {
      const deletedFallback = await resolveDeletedEnquiryDocument(id);
      if (deletedFallback) {
        const plain = deletedFallback.toObject
          ? deletedFallback.toObject()
          : { ...deletedFallback };
        return {
          ...plain,
          source: "deleted",
        };
      }
    }
    throw err;
  }
};

export const updateEnquiryByDsa = async ({ id, source, payload, actor }) => {
  const { doc, source: resolvedSource } = await resolveEnquiryDocument({
    id,
    source,
  });

  const editableFields = [
    "name",
    "mobile",
    "city",
    "employment",
    "income",
    "company",
    "experience",
    "amount",
    "emi",
    "purpose",
  ];

  editableFields.forEach((field) => {
    if (payload[field] !== undefined) {
      doc[field] = payload[field];
    }
  });

  let statusChangedTo = null;
  if (payload.status && payload.status !== doc.status) {
    statusChangedTo = payload.status;
    doc.statusHistory.push({
      fromStatus: doc.status,
      toStatus: payload.status,
      changedBy: actor._id || actor.id,
      changedByName: actor.name,
      note: payload.note || "",
      changedAt: new Date(),
    });
    doc.status = payload.status;
  }

  if (payload.note) {
    doc.notes.push({
      text: payload.note,
      authorId: actor._id || actor.id,
      authorName: actor.name,
      createdAt: new Date(),
    });
  }

  if (typeof payload.isArchived === "boolean") {
    doc.isArchived = payload.isArchived;
    doc.archivedAt = payload.isArchived ? new Date() : null;
  }

  await doc.save();

  if (statusChangedTo && doc.customerId) {
    const labelMap = {
      initial_review: "Application moved to initial review",
      contacted: "Team reached out regarding your enquiry",
      qualified: "Enquiry marked suitable for further assessment",
      referred_to_lender: "Application shared for lender assessment",
      converted: "Final lender decision recorded: Approved",
      rejected: "Application status updated by lender",
      closed: "Application closed",
    };
    await notifyCustomerApplicationEvent({
      customerId: doc.customerId,
      enquiryId: doc._id,
      referenceId: doc.referenceId,
      eventType: "status_updated",
      title: labelMap[statusChangedTo] || "Application status updated",
      message: `Your application (${doc.referenceId}) status is now updated.`,
    });
  }

  return {
    ...doc.toObject(),
    source: resolvedSource,
  };
};

export const softDeleteEnquiryByDsa = async ({ id, source, actor }) => {
  const { doc, source: resolvedSource, Model } = await resolveEnquiryDocument({
    id,
    source,
  });

  const plain = doc.toObject ? doc.toObject() : { ...doc };
  delete plain.__v;

  const deletedSnapshot = {
    _id: plain._id,
    originalId: plain._id,
    originalSource: resolvedSource,
    source: "deleted",
    referenceId: plain.referenceId,
    name: plain.name,
    mobile: plain.mobile,
    city: plain.city ?? "",
    employment: plain.employment ?? "",
    income: plain.income ?? null,
    company: plain.company ?? "",
    experience: plain.experience ?? "",
    amount: plain.amount,
    emi: plain.emi ?? null,
    purpose: plain.purpose ?? "",
    cibilScore: plain.cibilScore ?? null,
    bureauStatus: plain.bureauStatus ?? "",
    bankName: plain.bankName ?? "",
    rejectionReason: plain.rejectionReason ?? "",
    enquiryDate: plain.enquiryDate ?? null,
    consent: plain.consent ?? null,
    createdBy: plain.createdBy ?? null,
    createdByName: plain.createdByName ?? "",
    status: plain.status || "new",
    isArchived: Boolean(plain.isArchived),
    archivedAt: plain.archivedAt ?? null,
    notes: Array.isArray(plain.notes) ? plain.notes : [],
    statusHistory: Array.isArray(plain.statusHistory) ? plain.statusHistory : [],
    originalCreatedAt: plain.createdAt ?? null,
    originalUpdatedAt: plain.updatedAt ?? null,
    deletedAt: new Date(),
    deletedBy: actor?._id || actor?.id || null,
    deletedByName: actor?.name || "",
  };

  let createdDeleted;
  try {
    createdDeleted = await DeletedEnquiry.create(deletedSnapshot);
  } catch (err) {
    if (err?.code === 11000) {
      const conflictError = new Error("Enquiry has already been moved to Deleted Enquiries.");
      conflictError.statusCode = 409;
      throw conflictError;
    }
    throw err;
  }

  try {
    await Model.deleteOne({ _id: plain._id });
  } catch (err) {
    await DeletedEnquiry.deleteOne({ _id: createdDeleted._id }).catch(() => {});
    throw err;
  }

  const deletedPlain = createdDeleted.toObject
    ? createdDeleted.toObject()
    : { ...createdDeleted };

  return {
    deletedEnquiry: {
      ...deletedPlain,
      source: "deleted",
    },
  };
};

export const recoverDeletedEnquiryByDsa = async ({ id, actor }) => {
  const deletedDoc = await resolveDeletedEnquiryDocument(id);
  if (!deletedDoc) {
    const err = new Error("Deleted enquiry record not found.");
    err.statusCode = 404;
    throw err;
  }

  const plain = deletedDoc.toObject ? deletedDoc.toObject() : { ...deletedDoc };
  const targetSource = plain.originalSource;
  const TargetModel = SOURCE_MODEL_MAP[targetSource];

  if (!TargetModel) {
    const err = new Error("Original enquiry source is unsupported.");
    err.statusCode = 400;
    throw err;
  }

  const baseRestored = {
    _id: plain.originalId || plain._id,
    referenceId: plain.referenceId,
    source: targetSource,
    name: plain.name,
    mobile: plain.mobile,
    city: plain.city ?? "",
    employment: plain.employment ?? "",
    income: plain.income ?? null,
    company: plain.company ?? "",
    experience: plain.experience ?? "",
    amount: plain.amount,
    emi: plain.emi ?? null,
    purpose: plain.purpose ?? "",
    status: plain.status || "new",
    isArchived: Boolean(plain.isArchived),
    archivedAt: plain.archivedAt ?? null,
    notes: Array.isArray(plain.notes) ? plain.notes : [],
    statusHistory: Array.isArray(plain.statusHistory) ? plain.statusHistory : [],
    createdAt: plain.originalCreatedAt || plain.createdAt || new Date(),
  };

  if (targetSource === "website") {
    baseRestored.consent =
      plain.consent || buildConsentEvidence(baseRestored.createdAt);
  } else if (targetSource === "manual") {
    baseRestored.consent =
      plain.consent ||
      buildConsentEvidence(
        baseRestored.createdAt,
        "Manual personal loan enquiry entered by authorized DSA partner"
      );
    baseRestored.createdBy = plain.createdBy || actor?._id || actor?.id;
    baseRestored.createdByName = plain.createdByName || actor?.name || "";
  } else if (targetSource === "cibil") {
    baseRestored.cibilScore = plain.cibilScore ?? null;
    baseRestored.bureauStatus = plain.bureauStatus ?? "";
  } else if (targetSource === "bank_rejected") {
    baseRestored.bankName = plain.bankName ?? "";
    baseRestored.rejectionReason = plain.rejectionReason ?? "";
    baseRestored.enquiryDate = plain.enquiryDate ?? null;
  }

  let restored;
  try {
    restored = await TargetModel.create(baseRestored);
  } catch (err) {
    if (err?.code === 11000) {
      const conflictError = new Error(
        "An enquiry with this reference ID already exists in the destination table."
      );
      conflictError.statusCode = 409;
      throw conflictError;
    }
    throw err;
  }

  try {
    await DeletedEnquiry.deleteOne({ _id: plain._id });
  } catch (err) {
    await TargetModel.deleteOne({ _id: restored._id }).catch(() => {});
    throw err;
  }

  const restoredPlain = restored.toObject ? restored.toObject() : { ...restored };
  return {
    enquiry: {
      ...restoredPlain,
      source: targetSource,
    },
    recoveredTo: targetSource,
  };
};

export const permanentlyDeleteEnquiryByDsa = async ({ id }) => {
  const deletedDoc = await resolveDeletedEnquiryDocument(id);
  if (!deletedDoc) {
    const err = new Error("Deleted enquiry record not found.");
    err.statusCode = 404;
    throw err;
  }

  const plain = deletedDoc.toObject ? deletedDoc.toObject() : { ...deletedDoc };
  await DeletedEnquiry.deleteOne({ _id: plain._id });

  return {
    deletedId: plain._id,
    referenceId: plain.referenceId,
    originalSource: plain.originalSource,
  };
};
