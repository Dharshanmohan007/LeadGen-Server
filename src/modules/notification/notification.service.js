import mongoose from "mongoose";
import { isStrictObjectId } from "../../middleware/validate.middleware.js";
import {
  isTelegramConfigured,
  warnIfTelegramUnconfigured,
} from "../../config/telegram.config.js";
import Notification from "../../models/notification.model.js";
import PortalNotification from "../../models/portalNotification.model.js";
import User from "../../models/user.model.js";
import {
  sanitizeTelegramError,
  sendTelegramMessage,
} from "../telegram/telegram.service.js";

const MAX_DELIVERY_ATTEMPTS = 2;
const RETRY_DELAY_CAP_MS = 3000;

const SOURCE_LABELS = {
  website: "Website Enquiry",
  cibil: "CIBIL Enquiry",
  bank_rejected: "Bank Rejected Enquiry",
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DIVIDER_LINE = "━━━━━━━━━━━━━━━━━━━━";
const DEFAULT_LOAN_TYPE = "Personal Loan";
const INR_NUMBER_FORMATTER = new Intl.NumberFormat("en-IN", {
  maximumFractionDigits: 0,
});

/**
 * Escapes dynamic text for safe rendering under Telegram HTML parse mode
 * (`<b>`, `<code>`, `<i>`), neutralizing injection and entity parse failures.
 */
export const escapeTelegramHtml = (value) =>
  String(value ?? "")
    .replace(/[\r\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const normalizeFieldText = (value, fallback) => {
  if (typeof value !== "string" && typeof value !== "number") {
    return fallback;
  }
  const cleaned = String(value).replace(/[\r\n]+/g, " ").trim();
  return cleaned || fallback;
};

/**
 * Formats a non-negative numeric amount using Indian numbering (₹8,00,000).
 */
export const formatInrAmount = (value) => {
  if (value === null || value === undefined || value === "") {
    return "Not specified";
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) {
    return "Not specified";
  }
  return `₹${INR_NUMBER_FORMATTER.format(Math.round(numeric))}`;
};

/**
 * Builds the MUKTIVA-branded Telegram HTML alert containing structured customer,
 * loan, location, and application summary fields with strict HTML escaping.
 */
export const buildNewLeadNotificationMessage = (
  enquiryOrReferenceId,
  dashboardUrlOrOptions = {},
  maybeOptions = {}
) => {
  const isObjectInput =
    Boolean(enquiryOrReferenceId) && typeof enquiryOrReferenceId === "object";

  const extraOptions =
    typeof dashboardUrlOrOptions === "object" && dashboardUrlOrOptions !== null
      ? dashboardUrlOrOptions
      : maybeOptions;

  const source = isObjectInput
    ? enquiryOrReferenceId
    : { referenceId: enquiryOrReferenceId, ...extraOptions };

  const safeName = escapeTelegramHtml(
    normalizeFieldText(source.name, "Not specified")
  );
  const safePhone = escapeTelegramHtml(
    normalizeFieldText(source.mobile ?? source.phone, "Not specified")
  );
  const safeLoanType = escapeTelegramHtml(
    normalizeFieldText(source.loanType, DEFAULT_LOAN_TYPE)
  );
  const safeAmount = escapeTelegramHtml(
    formatInrAmount(source.amount ?? source.requestedAmount)
  );
  const safeIncome = escapeTelegramHtml(
    formatInrAmount(source.income ?? source.monthlySalary ?? source.salary)
  );
  const safeEmi = escapeTelegramHtml(
    formatInrAmount(source.emi ?? source.existingEmi)
  );
  const safeCity = escapeTelegramHtml(
    normalizeFieldText(source.city, "Not specified")
  );
  const safeReferenceId = escapeTelegramHtml(
    normalizeFieldText(source.referenceId, "N/A")
  );

  return [
    "🏦 <b>MUKTIVA</b>",
    "<code>LEAD MANAGEMENT SYSTEM</code>",
    "",
    DIVIDER_LINE,
    "",
    "🆕 <b>NEW LOAN APPLICATION</b>",
    "",
    "<b>👤 CUSTOMER DETAILS</b>",
    "",
    `▪️ Name: ${safeName}`,
    `▪️ Phone: ${safePhone}`,
    "",
    DIVIDER_LINE,
    "",
    "<b>💰 LOAN INFORMATION</b>",
    "",
    `▪️ Loan Type: ${safeLoanType}`,
    `▪️ Requested Amount: ${safeAmount}`,
    `▪️ Monthly Salary: ${safeIncome}`,
    `▪️ Existing EMI: ${safeEmi}`,
    "",
    DIVIDER_LINE,
    "",
    "<b>📍 LOCATION</b>",
    "",
    `▪️ ${safeCity}`,
    "",
    DIVIDER_LINE,
    "",
    "<b>📋 APPLICATION DETAILS</b>",
    "",
    `▪️ Application ID: <code>${safeReferenceId}</code>`,
    "▪️ Status: 🟡 Pending Review",
    "",
    DIVIDER_LINE,
    "",
    "<i>Muktiva Lead Management System</i>",
    "<i>Because Every Lead Matters.</i>",
  ].join("\n");
};

/**
 * Creates in-app portal notification records (`PortalNotification`) for every
 * active DSA Admin and Super Admin whenever a new enquiry arrives from Website,
 * CIBIL, or Bank Rejected sources. Uses atomic upserts to prevent duplicates.
 */
export const createPortalNotificationsForEnquiry = async (
  enquiry,
  source = "website"
) => {
  if (!enquiry?._id || !enquiry?.referenceId) {
    return { created: 0 };
  }

  if (mongoose.connection.readyState !== 1) {
    return { created: 0 };
  }

  const activeAdmins = await User.find({
    role: { $in: ["dsa", "super_admin"] },
    status: "active",
  }).select("_id");

  if (activeAdmins.length === 0) {
    return { created: 0 };
  }

  const sourceLabel = SOURCE_LABELS[source] || "Website Enquiry";

  const operations = activeAdmins.map((admin) => ({
    updateOne: {
      filter: {
        recipientAdminId: admin._id,
        enquiryId: enquiry._id,
        source,
        type: "new_enquiry",
      },
      update: {
        $setOnInsert: {
          recipientAdminId: admin._id,
          enquiryId: enquiry._id,
          referenceId: enquiry.referenceId,
          source,
          type: "new_enquiry",
          title: "New Enquiry Received",
          message: `You received a new customer enquiry (${sourceLabel}).`,
          isRead: false,
          readAt: null,
        },
      },
      upsert: true,
    },
  }));

  const bulkResult = await PortalNotification.bulkWrite(operations, {
    ordered: false,
  });

  return { created: bulkResult.upsertedCount || 0 };
};

/**
 * Sends a Telegram notification to one eligible admin while enforcing
 * duplicate-send protection and bounded retries for transient API errors.
 */
const deliverToAdmin = async (enquiry, admin) => {
  const chatId = admin?.telegram?.chatId;
  if (!chatId) {
    return { adminId: admin?._id, status: "skipped_missing_chat" };
  }

  let logRecord = await Notification.findOne({
    enquiryId: enquiry._id,
    adminId: admin._id,
    channel: "telegram",
  });

  if (logRecord?.status === "sent") {
    return { adminId: admin._id, status: "skipped_duplicate" };
  }

  if (
    logRecord?.isPermanentFailure &&
    logRecord?.telegramChatId === String(chatId)
  ) {
    return { adminId: admin._id, status: "skipped_permanent_failure" };
  }

  if (!logRecord) {
    try {
      logRecord = await Notification.create({
        enquiryId: enquiry._id,
        referenceId: enquiry.referenceId,
        adminId: admin._id,
        telegramChatId: String(chatId),
        channel: "telegram",
        status: "pending",
        attempts: 0,
      });
    } catch (error) {
      if (error?.code === 11000) {
        logRecord = await Notification.findOne({
          enquiryId: enquiry._id,
          adminId: admin._id,
          channel: "telegram",
        });
        if (logRecord?.status === "sent") {
          return { adminId: admin._id, status: "skipped_duplicate" };
        }
      } else {
        throw error;
      }
    }
  }

  const messageText = buildNewLeadNotificationMessage(enquiry);

  let lastFailure = null;
  let attemptsMade = logRecord.attempts || 0;

  for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt += 1) {
    attemptsMade += 1;
    const result = await sendTelegramMessage({
      chatId,
      text: messageText,
      parseMode: "HTML",
    });

    if (result.ok) {
      await Notification.findByIdAndUpdate(logRecord._id, {
        $set: {
          telegramChatId: String(chatId),
          status: "sent",
          telegramMessageId: result.messageId,
          errorMessage: null,
          isPermanentFailure: false,
          attempts: attemptsMade,
          sentAt: new Date(),
        },
      });

      return {
        adminId: admin._id,
        status: "sent",
        telegramMessageId: result.messageId,
      };
    }

    lastFailure = result;
    if (result.permanent) {
      break;
    }

    if (attempt < MAX_DELIVERY_ATTEMPTS) {
      const waitMs = Math.min(
        (result.retryAfterSeconds || 1) * 1000,
        RETRY_DELAY_CAP_MS
      );
      await delay(waitMs);
    }
  }

  const safeError = sanitizeTelegramError(
    lastFailure?.errorMessage || "Telegram delivery failed"
  );

  await Notification.findByIdAndUpdate(logRecord._id, {
    $set: {
      telegramChatId: String(chatId),
      status: "failed",
      errorMessage: safeError,
      isPermanentFailure: Boolean(lastFailure?.permanent),
      attempts: attemptsMade,
    },
  });

  console.error(
    `[Notification] Telegram delivery failed for enquiry ${enquiry.referenceId} (admin ${admin._id}): ${safeError}`
  );

  return {
    adminId: admin._id,
    status: "failed",
    permanent: Boolean(lastFailure?.permanent),
    errorMessage: safeError,
  };
};

/**
 * Fans out new-enquiry alerts across BOTH channels:
 * 1. In-app portal notifications (`PortalNotification`) for all active admins.
 * 2. Private Telegram Bot messages for Telegram-connected active admins.
 */
export const notifyAdminsAboutNewEnquiry = async (
  enquiry,
  source = "website"
) => {
  if (!enquiry?._id || !enquiry?.referenceId) {
    return { sent: 0, failed: 0, skipped: 0, portalCreated: 0 };
  }

  let portalCreated = 0;
  try {
    const portalSummary = await createPortalNotificationsForEnquiry(
      enquiry,
      source
    );
    portalCreated = portalSummary.created;
  } catch (error) {
    console.error(
      `[Notification] Portal notification insert failed for ${enquiry.referenceId}:`,
      sanitizeTelegramError(error?.message)
    );
  }

  if (!isTelegramConfigured()) {
    warnIfTelegramUnconfigured();
    return { sent: 0, failed: 0, skipped: 0, portalCreated };
  }

  if (mongoose.connection.readyState !== 1) {
    return { sent: 0, failed: 0, skipped: 0, portalCreated };
  }

  const eligibleAdmins = await User.find({
    role: { $in: ["dsa", "super_admin"] },
    status: "active",
    "telegram.isConnected": true,
    "telegram.notificationsEnabled": true,
    "telegram.chatId": { $nin: [null, ""] },
  }).select("_id role telegram.chatId");

  if (eligibleAdmins.length === 0) {
    return { sent: 0, failed: 0, skipped: 0, portalCreated };
  }

  const settled = await Promise.allSettled(
    eligibleAdmins.map((admin) => deliverToAdmin(enquiry, admin))
  );

  const summary = { sent: 0, failed: 0, skipped: 0, portalCreated };
  settled.forEach((entry) => {
    if (entry.status === "fulfilled") {
      if (entry.value.status === "sent") summary.sent += 1;
      else if (entry.value.status === "failed") summary.failed += 1;
      else summary.skipped += 1;
    } else {
      summary.failed += 1;
      console.error(
        `[Notification] Unexpected error notifying admin for ${enquiry.referenceId}:`,
        sanitizeTelegramError(entry.reason?.message || entry.reason)
      );
    }
  });

  return summary;
};

/**
 * Triggers notifications asynchronously in the background after an enquiry is saved
 * so notification latency or outages never delay or fail the customer's HTTP 201 response.
 */
export const triggerNewEnquiryNotifications = (enquiry, source = "website") => {
  setImmediate(() => {
    notifyAdminsAboutNewEnquiry(enquiry, source).catch((error) => {
      console.error(
        `[Notification] Background notification trigger failed for ${enquiry?.referenceId}:`,
        sanitizeTelegramError(error?.message)
      );
    });
  });
};

/**
 * Lists paginated in-app notifications scoped strictly to the authenticated admin.
 */
export const listPortalNotificationsForAdmin = async ({
  adminId,
  readStatus = "all",
  source = "all",
  page = 1,
  limit = 20,
}) => {
  const filter = { recipientAdminId: adminId };

  if (readStatus === "unread") filter.isRead = false;
  else if (readStatus === "read") filter.isRead = true;

  if (["website", "cibil", "bank_rejected"].includes(source)) {
    filter.source = source;
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const safePage = Math.max(Number(page) || 1, 1);
  const skip = (safePage - 1) * safeLimit;

  const [items, total, unreadCount] = await Promise.all([
    PortalNotification.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(safeLimit)
      .lean(),
    PortalNotification.countDocuments(filter),
    PortalNotification.countDocuments({
      recipientAdminId: adminId,
      isRead: false,
    }),
  ]);

  return {
    items,
    unreadCount,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.max(Math.ceil(total / safeLimit), 1),
    },
  };
};

export const getUnreadCountForAdmin = async (adminId) => {
  return PortalNotification.countDocuments({
    recipientAdminId: adminId,
    isRead: false,
  });
};

export const markPortalNotificationRead = async ({
  adminId,
  notificationId,
}) => {
  if (!isStrictObjectId(notificationId)) {
    const err = new Error("Invalid notification ID.");
    err.statusCode = 400;
    err.errorCode = "INVALID_ID";
    throw err;
  }

  const updated = await PortalNotification.findOneAndUpdate(
    { _id: notificationId, recipientAdminId: adminId },
    { $set: { isRead: true, readAt: new Date() } },
    { new: true }
  ).lean();

  if (!updated) {
    const err = new Error("Notification not found.");
    err.statusCode = 404;
    throw err;
  }

  const unreadCount = await getUnreadCountForAdmin(adminId);
  return { notification: updated, unreadCount };
};

export const markAllPortalNotificationsRead = async (adminId) => {
  const result = await PortalNotification.updateMany(
    { recipientAdminId: adminId, isRead: false },
    { $set: { isRead: true, readAt: new Date() } }
  );

  return {
    modifiedCount: result.modifiedCount || 0,
    unreadCount: 0,
  };
};
