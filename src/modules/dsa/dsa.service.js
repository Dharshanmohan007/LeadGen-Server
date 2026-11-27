import mongoose from "mongoose";
import BankRejectedEnquiry from "../../models/bankRejectedEnquiry.model.js";
import CibilEnquiry from "../../models/cibilEnquiry.model.js";
import Enquiry from "../../models/enquiry.model.js";
import User from "../../models/user.model.js";
import { sanitizeUserForClient } from "../auth/auth.service.js";

const SOURCE_MODEL_MAP = {
  website: Enquiry,
  cibil: CibilEnquiry,
  bank_rejected: BankRejectedEnquiry,
};

const SOURCE_ORDER = ["website", "cibil", "bank_rejected"];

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

export const updateDsaProfile = async (userId, payload) => {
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
    websiteRecentForTrend,
    cibilRecentForTrend,
    bankRecentForTrend,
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
  ]);

  const statusTotals = {
    new: 0,
    contacted: 0,
    in_progress: 0,
    follow_up_required: 0,
    qualified: 0,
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
  const totalEnquiries =
    websiteEnquiries + cibilEnquiries + bankRejectedEnquiries;

  const bucketMap = new Map(
    buckets.map((b) => [
      b.key,
      {
        key: b.key,
        label: b.label,
        website: 0,
        cibil: 0,
        bankRejected: 0,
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

  return {
    kpis: {
      totalEnquiries,
      websiteEnquiries,
      cibilEnquiries,
      bankRejectedEnquiries,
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
    ],
    period: safePeriod,
    trend: Array.from(bucketMap.values()),
  };
};

export const getRecentDsaEnquiries = async (limit = 8) => {
  const safeLimit = Math.min(Math.max(Number(limit) || 8, 1), 25);
  const activeFilter = { isArchived: { $ne: true } };

  const [websiteDocs, cibilDocs, bankDocs] = await Promise.all([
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
  ]);

  const combined = [
    ...websiteDocs.map((d) => ({ ...d, source: "website" })),
    ...cibilDocs.map((d) => ({ ...d, source: "cibil" })),
    ...bankDocs.map((d) => ({ ...d, source: "bank_rejected" })),
  ];

  combined.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return combined.slice(0, safeLimit);
};

export const listEnquiriesBySource = async ({ source, query = {} }) => {
  const Model = SOURCE_MODEL_MAP[source];
  if (!Model) {
    const err = new Error("Unsupported enquiry source.");
    err.statusCode = 400;
    throw err;
  }

  const filter = {};

  // Archived filter (active only by default)
  if (query.archived === "true") {
    filter.isArchived = true;
  } else if (query.archived !== "all") {
    filter.isArchived = { $ne: true };
  }

  if (query.status && query.status !== "all") {
    filter.status = query.status;
  }

  if (query.employment && query.employment !== "all") {
    filter.employment = query.employment;
  }

  if (query.city && query.city.trim()) {
    filter.city = new RegExp(escapeRegex(query.city.trim()), "i");
  }

  if (query.purpose && query.purpose !== "all") {
    filter.purpose = query.purpose;
  }

  const minAmount = Number(query.minAmount);
  const maxAmount = Number(query.maxAmount);
  if (
    (Number.isFinite(minAmount) && query.minAmount !== "") ||
    (Number.isFinite(maxAmount) && query.maxAmount !== "")
  ) {
    filter.amount = {};
    if (Number.isFinite(minAmount) && query.minAmount !== "") {
      filter.amount.$gte = minAmount;
    }
    if (Number.isFinite(maxAmount) && query.maxAmount !== "") {
      filter.amount.$lte = maxAmount;
    }
  }

  if (query.dateFrom || query.dateTo) {
    filter.createdAt = {};
    if (query.dateFrom) {
      const fromDate = new Date(query.dateFrom);
      if (!Number.isNaN(fromDate.getTime())) {
        filter.createdAt.$gte = fromDate;
      }
    }
    if (query.dateTo) {
      const toDate = new Date(query.dateTo);
      if (!Number.isNaN(toDate.getTime())) {
        toDate.setUTCHours(23, 59, 59, 999);
        filter.createdAt.$lte = toDate;
      }
    }
    if (Object.keys(filter.createdAt).length === 0) {
      delete filter.createdAt;
    }
  }

  if (query.search && query.search.trim()) {
    const pattern = new RegExp(escapeRegex(query.search.trim()), "i");
    filter.$or = [
      { referenceId: pattern },
      { name: pattern },
      { mobile: pattern },
      { city: pattern },
      ...(source === "bank_rejected" ? [{ bankName: pattern }] : []),
    ];
  }

  const sortField = ALLOWED_SORT_FIELDS.has(query.sortBy)
    ? query.sortBy
    : "createdAt";
  const sortDirection = query.sortOrder === "asc" ? 1 : -1;

  const parsedLimit = Number(query.limit);
  const limit = [10, 25, 50].includes(parsedLimit) ? parsedLimit : 10;
  const page = Math.max(Number(query.page) || 1, 1);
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

const resolveEnquiryDocument = async ({ id, source }) => {
  const candidates =
    source && SOURCE_MODEL_MAP[source] ? [source] : SOURCE_ORDER;
  const isObjectId = mongoose.Types.ObjectId.isValid(id);

  for (const candidateSource of candidates) {
    const Model = SOURCE_MODEL_MAP[candidateSource];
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
  const { doc, source: resolvedSource } = await resolveEnquiryDocument({
    id,
    source,
  });

  const plain = doc.toObject();
  return {
    ...plain,
    source: resolvedSource,
  };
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

  if (payload.status && payload.status !== doc.status) {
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

  return {
    ...doc.toObject(),
    source: resolvedSource,
  };
};
