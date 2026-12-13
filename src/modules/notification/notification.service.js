import mongoose from "mongoose";
import logger from "../../utils/logger.js";
import { isStrictObjectId } from "../../middleware/validate.middleware.js";
import {
  getTelegramConfig,
  isTelegramSendConfigured,
  sanitizeDashboardUrl,
  warnIfTelegramUnconfigured,
} from "../../config/telegram.config.js";
import Notification from "../../models/notification.model.js";
import PortalNotification from "../../models/portalNotification.model.js";
import TelegramGroup from "../../models/telegramGroup.model.js";
import TelegramGroupNotification from "../../models/telegramGroupNotification.model.js";
import User from "../../models/user.model.js";
import {
  escapeTelegramHtml,
  sanitizeTelegramError,
  sendTelegramMessage,
} from "../telegram/telegram.service.js";

export { escapeTelegramHtml };

const MAX_DELIVERY_ATTEMPTS = 2;
const RETRY_DELAY_CAP_MS = 3000;

const SOURCE_LABELS = {
  website: "Website Enquiry",
  cibil: "CIBIL Enquiry",
  bank_rejected: "Bank Rejected Enquiry",
  manual: "Manual Enquiry",
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DIVIDER_LINE = "━━━━━━━━━━━━━━━━━━━━";
const DEFAULT_LOAN_TYPE = "Personal Loan";
const INR_NUMBER_FORMATTER = new Intl.NumberFormat("en-IN", {
  maximumFractionDigits: 0,
});
const INR_GROUP_NUMBER_FORMATTER = new Intl.NumberFormat("en-IN", {
  maximumFractionDigits: 20,
});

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

export const buildGroupLeadNotificationMessage = (enquiry) => {
  const safeName = escapeTelegramHtml(
    normalizeFieldText(enquiry?.name, "Not provided")
  );
  const safePhone = escapeTelegramHtml(
    normalizeFieldText(enquiry?.mobile ?? enquiry?.phone, "Not provided")
  );
  const safeLoanType = escapeTelegramHtml(
    normalizeFieldText(enquiry?.purpose ?? enquiry?.loanType, "Not provided")
  );
  const safeCity = escapeTelegramHtml(
    normalizeFieldText(enquiry?.city, "Not provided")
  );
  const safeReferenceId = escapeTelegramHtml(
    normalizeFieldText(enquiry?.referenceId, "Not provided")
  );
  const formatGroupInrAmount = (value) => {
    if (
      (typeof value !== "number" && typeof value !== "string") ||
      (typeof value === "string" && value.trim() === "")
    ) {
      return "Not provided";
    }

    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric < 0) {
      return "Not provided";
    }

    return `₹${INR_GROUP_NUMBER_FORMATTER.format(numeric)}`;
  };
  const safeAmount = escapeTelegramHtml(
    formatGroupInrAmount(enquiry?.amount ?? enquiry?.requestedAmount)
  );
  const safeIncome = escapeTelegramHtml(
    formatGroupInrAmount(
      enquiry?.income ?? enquiry?.monthlySalary ?? enquiry?.salary
    )
  );
  const safeEmi = escapeTelegramHtml(
    formatGroupInrAmount(enquiry?.emi ?? enquiry?.existingEmi)
  );

  return [
    "🏦 <b>MUKTIVA</b>",
    "<code>LEAD MANAGEMENT SYSTEM</code>",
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
const sendWithBoundedRetry = async ({
  chatId,
  text,
  parseMode = "HTML",
  replyMarkup = null,
  startingAttempts = 0,
}) => {
  let lastFailure = null;
  let attemptsMade = startingAttempts;

  for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt += 1) {
    attemptsMade += 1;
    const result = await sendTelegramMessage({
      chatId,
      text,
      parseMode,
      replyMarkup,
    });

    if (result.ok) {
      return { ok: true, result, attemptsMade };
    }

    lastFailure = result;
    if (result.permanent || result.stopRetrying) {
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

  return { ok: false, lastFailure, attemptsMade };
};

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
  const delivery = await sendWithBoundedRetry({
    chatId,
    text: messageText,
    parseMode: "HTML",
    startingAttempts: logRecord.attempts || 0,
  });

  if (delivery.ok) {
    await Notification.findByIdAndUpdate(logRecord._id, {
      $set: {
        telegramChatId: String(chatId),
        status: "sent",
        telegramMessageId: delivery.result.messageId,
        errorMessage: null,
        isPermanentFailure: false,
        attempts: delivery.attemptsMade,
        sentAt: new Date(),
      },
    });

    return {
      adminId: admin._id,
      status: "sent",
      telegramMessageId: delivery.result.messageId,
    };
  }

  const safeError = sanitizeTelegramError(
    delivery.lastFailure?.errorMessage || "Telegram delivery failed"
  );

  await Notification.findByIdAndUpdate(logRecord._id, {
    $set: {
      telegramChatId: String(chatId),
      status: "failed",
      errorMessage: safeError,
      isPermanentFailure: Boolean(delivery.lastFailure?.permanent),
      attempts: delivery.attemptsMade,
    },
  });

  console.error(
    `[Notification] Telegram delivery failed for enquiry ${enquiry.referenceId} (admin ${admin._id}): ${safeError}`
  );

  return {
    adminId: admin._id,
    status: "failed",
    permanent: Boolean(delivery.lastFailure?.permanent),
    errorMessage: safeError,
  };
};

const buildGroupReplyMarkup = (enquiry, source = "website") => {
  const enquiryId = String(enquiry?._id || "").trim();
  const { frontendUrl, dsaDashboardUrl } = getTelegramConfig();
  const safeSource = encodeURIComponent(String(source || "website"));
  const applicationUrl = isStrictObjectId(enquiryId)
    ? sanitizeDashboardUrl(
        `${frontendUrl}/dsa/enquiries/${encodeURIComponent(enquiryId)}?source=${safeSource}`,
        dsaDashboardUrl
      )
    : dsaDashboardUrl;

  if (/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\b/i.test(applicationUrl)) {
    return null;
  }

  return {
    inline_keyboard: [[{ text: "View Application", url: applicationUrl }]],
  };
};

/**
 * Atomically reserves a delivery slot in `TelegramGroupNotification` so only one
 * worker can execute a Telegram `sendMessage` call for `(enquiryId, chatId)`.
 */
const claimGroupDeliverySlot = async ({
  enquiry,
  initialChatId,
  groupDoc,
  deliverySource,
  idempotencyKey,
}) => {
  const claimExistingRecord = async (record) => {
    if (!record) {
      return { claimed: false, status: "skipped_duplicate" };
    }
    if (record.status === "sent" || record.status === "pending") {
      return { claimed: false, status: "skipped_duplicate" };
    }
    if (record.status === "failed" && record.isPermanentFailure) {
      return { claimed: false, status: "skipped_permanent_failure" };
    }
    if (record.status === "failed" && !record.isPermanentFailure) {
      const claimedRecord = await TelegramGroupNotification.findOneAndUpdate(
        {
          _id: record._id,
          status: "failed",
          isPermanentFailure: false,
        },
        {
          $set: {
            status: "pending",
            telegramChatId: initialChatId,
          },
        },
        { new: true }
      );
      if (!claimedRecord) {
        return { claimed: false, status: "skipped_duplicate" };
      }
      return { claimed: true, logRecord: claimedRecord };
    }
    return { claimed: false, status: "skipped_duplicate" };
  };

  const existing = await TelegramGroupNotification.findOne({ idempotencyKey });
  if (existing) {
    return claimExistingRecord(existing);
  }

  try {
    const created = await TelegramGroupNotification.create({
      enquiryId: enquiry._id,
      referenceId: enquiry.referenceId,
      telegramGroupId: groupDoc?._id || null,
      deliverySource,
      telegramChatId: initialChatId,
      idempotencyKey,
      channel: "telegram_group",
      status: "pending",
      attempts: 0,
    });
    return { claimed: true, logRecord: created };
  } catch (error) {
    if (error?.code === 11000) {
      const raced = await TelegramGroupNotification.findOne({ idempotencyKey });
      return claimExistingRecord(raced);
    }
    throw error;
  }
};

/**
 * Sends a Telegram enquiry alert to either the primary static group
 * (`TELEGRAM_GROUP_CHAT_ID`) or an active registered dynamic Telegram group
 * while enforcing idempotency (`enquiryId + telegramChatId`).
 */
const deliverGroupNotification = async ({
  enquiry,
  source = "website",
  chatId,
  groupDoc = null,
  deliverySource = "dynamic_group",
  requestId = null,
}) => {
  const initialChatId = chatId ? String(chatId).trim() : "";
  if (!initialChatId || (deliverySource === "dynamic_group" && !groupDoc?._id)) {
    logger.warn(
      {
        component: "notification",
        event: "telegram_group_skipped",
        requestId,
        referenceId: enquiry?.referenceId || null,
        deliverySource,
        groupId: groupDoc?._id ? String(groupDoc._id) : null,
        reason: "missing_chat_id",
      },
      "Skipped Telegram group delivery due to missing chatId"
    );
    return {
      groupId: groupDoc?._id || null,
      deliverySource,
      status: "skipped_missing_chat",
    };
  }

  const idempotencyKey = `${String(enquiry._id)}:${initialChatId}`;
  const slot = await claimGroupDeliverySlot({
    enquiry,
    initialChatId,
    groupDoc,
    deliverySource,
    idempotencyKey,
  });

  if (!slot.claimed) {
    return {
      groupId: groupDoc?._id || null,
      deliverySource,
      status: slot.status,
    };
  }

  const logRecord = slot.logRecord;

  const messageText = buildGroupLeadNotificationMessage(enquiry);
  const replyMarkup = buildGroupReplyMarkup(enquiry, source);
  let targetChatId = initialChatId;
  let delivery = await sendWithBoundedRetry({
    chatId: targetChatId,
    text: messageText,
    parseMode: "HTML",
    replyMarkup,
    startingAttempts: logRecord.attempts || 0,
  });

  if (
    !delivery.ok &&
    delivery.lastFailure?.permanentReason === "chat_migrated" &&
    delivery.lastFailure?.migrateToChatId
  ) {
    const migratedChatId = String(delivery.lastFailure.migrateToChatId).trim();
    if (groupDoc?._id && deliverySource === "dynamic_group") {
      await TelegramGroup.findByIdAndUpdate(groupDoc._id, {
        $set: {
          chatId: migratedChatId,
          chatType: "supergroup",
        },
      });
    } else if (deliverySource === "static_env") {
      logger.warn(
        {
          component: "notification",
          event: "telegram_static_group_migrated",
          requestId,
          referenceId: enquiry.referenceId,
        },
        "Static Telegram group was migrated to a supergroup; update TELEGRAM_GROUP_CHAT_ID in environment config"
      );
    }
    targetChatId = migratedChatId;
    delivery = await sendWithBoundedRetry({
      chatId: targetChatId,
      text: messageText,
      parseMode: "HTML",
      replyMarkup,
      startingAttempts: delivery.attemptsMade,
    });
  }

  logger.info(
    {
      component: "notification",
      event: "telegram_group_delivery_attempt",
      requestId,
      referenceId: enquiry.referenceId,
      deliverySource,
      groupId: groupDoc?._id ? String(groupDoc._id) : null,
      chatType: groupDoc?.chatType || "group",
      notificationId: String(logRecord._id),
      priorAttempts: logRecord.attempts || 0,
    },
    "Attempting Telegram group delivery for enquiry"
  );

  if (delivery.ok) {
    await TelegramGroupNotification.findByIdAndUpdate(logRecord._id, {
      $set: {
        telegramChatId: targetChatId,
        status: "sent",
        telegramMessageId: delivery.result.messageId,
        errorMessage: null,
        isPermanentFailure: false,
        attempts: delivery.attemptsMade,
        sentAt: new Date(),
      },
    });

    if (groupDoc?._id) {
      await TelegramGroup.findByIdAndUpdate(groupDoc._id, {
        $set: { lastVerifiedAt: new Date() },
      });
    }

    logger.info(
      {
        component: "notification",
        event: "telegram_group_delivery_sent",
        requestId,
        referenceId: enquiry.referenceId,
        deliverySource,
        groupId: groupDoc?._id ? String(groupDoc._id) : null,
        notificationId: String(logRecord._id),
        attempts: delivery.attemptsMade,
        hasMessageId: Boolean(delivery.result.messageId),
      },
      "Telegram group notification delivered successfully"
    );

    return {
      groupId: groupDoc?._id || null,
      deliverySource,
      status: "sent",
      telegramMessageId: delivery.result.messageId,
    };
  }

  const safeError = sanitizeTelegramError(
    delivery.lastFailure?.errorMessage || "Telegram group delivery failed"
  );

  await TelegramGroupNotification.findByIdAndUpdate(logRecord._id, {
    $set: {
      telegramChatId: targetChatId,
      status: "failed",
      errorMessage: safeError,
      isPermanentFailure: Boolean(delivery.lastFailure?.permanent),
      attempts: delivery.attemptsMade,
    },
  });

  if (groupDoc?._id && deliverySource === "dynamic_group") {
    if (delivery.lastFailure?.permanentReason === "bot_removed_or_blocked") {
      await TelegramGroup.findByIdAndUpdate(groupDoc._id, {
        $set: {
          status: "removed",
          notificationsEnabled: false,
          removedAt: new Date(),
        },
      });
    } else if (
      delivery.lastFailure?.permanentReason === "insufficient_permissions"
    ) {
      await TelegramGroup.findByIdAndUpdate(groupDoc._id, {
        $set: {
          status: "disabled",
          notificationsEnabled: false,
        },
      });
    }
  }

  logger.error(
    {
      component: "notification",
      event: "telegram_group_delivery_failed",
      requestId,
      referenceId: enquiry.referenceId,
      deliverySource,
      groupId: groupDoc?._id ? String(groupDoc._id) : null,
      notificationId: String(logRecord._id),
      statusCode: delivery.lastFailure?.statusCode ?? 0,
      errorCategory: delivery.lastFailure?.errorCategory || "unknown",
      permanent: Boolean(delivery.lastFailure?.permanent),
      permanentReason: delivery.lastFailure?.permanentReason || null,
      attempts: delivery.attemptsMade,
      errMessage: safeError,
    },
    `Telegram group delivery failed for ${enquiry.referenceId}`
  );

  return {
    groupId: groupDoc?._id || null,
    deliverySource,
    status: "failed",
    permanent: Boolean(delivery.lastFailure?.permanent),
    errorCategory: delivery.lastFailure?.errorCategory || null,
    errorMessage: safeError,
  };
};

/**
 * Fans out new-enquiry alerts across all channels:
 * 1. In-app portal notifications (`PortalNotification`) for all active admins.
 * 2. Private Telegram Bot messages for Telegram-connected active admins.
 * 3. Primary static Telegram group (`TELEGRAM_GROUP_CHAT_ID`) plus any active
 *    non-duplicate historical dynamic Telegram groups.
 */
export const notifyAdminsAboutNewEnquiry = async (
  enquiry,
  source = "website",
  options = {}
) => {
  const requestId = options?.requestId || null;

  if (!enquiry?._id || !enquiry?.referenceId) {
    return {
      sent: 0,
      failed: 0,
      skipped: 0,
      portalCreated: 0,
      groupSent: 0,
      groupFailed: 0,
      groupSkipped: 0,
    };
  }

  logger.info(
    {
      component: "notification",
      event: "enquiry_notification_started",
      requestId,
      referenceId: enquiry.referenceId,
      source,
    },
    "Starting new enquiry notification fan-out"
  );

  let portalCreated = 0;
  try {
    const portalSummary = await createPortalNotificationsForEnquiry(
      enquiry,
      source
    );
    portalCreated = portalSummary.created;
  } catch (error) {
    logger.error(
      {
        component: "notification",
        event: "portal_notification_failed",
        requestId,
        referenceId: enquiry.referenceId,
        errMessage: sanitizeTelegramError(error?.message),
      },
      "Portal notification insert failed"
    );
  }

  if (!isTelegramSendConfigured()) {
    warnIfTelegramUnconfigured();
    logger.warn(
      {
        component: "notification",
        event: "telegram_unconfigured",
        requestId,
        referenceId: enquiry.referenceId,
      },
      "Telegram bot token is not configured; skipping individual and group Telegram delivery"
    );
    return {
      sent: 0,
      failed: 0,
      skipped: 0,
      portalCreated,
      groupSent: 0,
      groupFailed: 0,
      groupSkipped: 0,
    };
  }

  if (mongoose.connection.readyState !== 1) {
    logger.warn(
      {
        component: "notification",
        event: "telegram_db_not_connected",
        requestId,
        referenceId: enquiry.referenceId,
        readyState: mongoose.connection.readyState,
      },
      "MongoDB not connected during Telegram fan-out; skipping delivery"
    );
    return {
      sent: 0,
      failed: 0,
      skipped: 0,
      portalCreated,
      groupSent: 0,
      groupFailed: 0,
      groupSkipped: 0,
    };
  }

  const { groupChatId: staticGroupChatId, groupChatIdInvalid } =
    getTelegramConfig();

  if (groupChatIdInvalid) {
    logger.warn(
      {
        component: "notification",
        event: "telegram_static_group_invalid",
        requestId,
        referenceId: enquiry.referenceId,
      },
      "TELEGRAM_GROUP_CHAT_ID is invalid; skipping static Telegram group delivery"
    );
  } else if (!staticGroupChatId) {
    logger.warn(
      {
        component: "notification",
        event: "telegram_static_group_missing",
        requestId,
        referenceId: enquiry.referenceId,
      },
      "TELEGRAM_GROUP_CHAT_ID is not configured; skipping static Telegram group delivery"
    );
  }

  const [adminsResult, groupsResult] = await Promise.allSettled([
    Promise.resolve().then(() =>
      User.find({
        role: { $in: ["dsa", "super_admin"] },
        status: "active",
        "telegram.isConnected": true,
        "telegram.notificationsEnabled": true,
        "telegram.chatId": { $nin: [null, ""] },
      }).select("_id role telegram.chatId")
    ),
    Promise.resolve().then(() =>
      TelegramGroup.find({
        status: "active",
        notificationsEnabled: true,
        chatId: { $nin: [null, ""] },
      }).select("_id chatId chatType groupName status notificationsEnabled")
    ),
  ]);

  let eligibleAdmins = [];
  if (adminsResult.status === "fulfilled") {
    eligibleAdmins = Array.isArray(adminsResult.value) ? adminsResult.value : [];
  } else {
    logger.error(
      {
        component: "notification",
        event: "telegram_admin_lookup_failed",
        requestId,
        referenceId: enquiry.referenceId,
        errMessage: sanitizeTelegramError(adminsResult.reason?.message),
      },
      "Failed to query Telegram-linked admins; continuing with available targets"
    );
  }

  let activeGroups = [];
  if (groupsResult.status === "fulfilled") {
    activeGroups = Array.isArray(groupsResult.value) ? groupsResult.value : [];
  } else {
    logger.error(
      {
        component: "notification",
        event: "telegram_group_lookup_failed",
        requestId,
        referenceId: enquiry.referenceId,
        errMessage: sanitizeTelegramError(groupsResult.reason?.message),
      },
      "Failed to query historical Telegram groups; continuing with static group target"
    );
  }

  const matchedHistoricalGroup = staticGroupChatId
    ? activeGroups.find(
        (grp) => String(grp?.chatId || "").trim() === staticGroupChatId
      ) || null
    : null;
  const remainingDynamicGroups = staticGroupChatId
    ? activeGroups.filter(
        (grp) => String(grp?.chatId || "").trim() !== staticGroupChatId
      )
    : activeGroups;

  const groupTargets = [];
  if (staticGroupChatId) {
    groupTargets.push({
      chatId: staticGroupChatId,
      groupDoc: matchedHistoricalGroup,
      deliverySource: "static_env",
    });
  }
  for (const dynGroup of remainingDynamicGroups) {
    groupTargets.push({
      chatId: dynGroup.chatId,
      groupDoc: dynGroup,
      deliverySource: "dynamic_group",
    });
  }

  logger.info(
    {
      component: "notification",
      event: "telegram_targets_resolved",
      requestId,
      referenceId: enquiry.referenceId,
      eligibleAdminCount: eligibleAdmins.length,
      staticGroupConfigured: Boolean(staticGroupChatId),
      activeDynamicGroupCount: remainingDynamicGroups.length,
      totalGroupTargets: groupTargets.length,
    },
    "Resolved eligible individual admins and Telegram group delivery targets"
  );

  const summary = {
    sent: 0,
    failed: 0,
    skipped: 0,
    portalCreated,
    groupSent: 0,
    groupFailed: 0,
    groupSkipped: 0,
  };

  const [settledAdmins, settledGroups] = await Promise.all([
    Promise.allSettled(
      eligibleAdmins.map((admin) => deliverToAdmin(enquiry, admin))
    ),
    Promise.allSettled(
      groupTargets.map((target) =>
        deliverGroupNotification({
          enquiry,
          source,
          chatId: target.chatId,
          groupDoc: target.groupDoc,
          deliverySource: target.deliverySource,
          requestId,
        })
      )
    ),
  ]);

  settledAdmins.forEach((entry) => {
    if (entry.status === "fulfilled") {
      if (entry.value.status === "sent") summary.sent += 1;
      else if (entry.value.status === "failed") summary.failed += 1;
      else summary.skipped += 1;
    } else {
      summary.failed += 1;
      logger.error(
        {
          component: "notification",
          event: "telegram_admin_unexpected_error",
          requestId,
          referenceId: enquiry.referenceId,
          errMessage: sanitizeTelegramError(
            entry.reason?.message || entry.reason
          ),
        },
        "Unexpected error notifying admin via Telegram"
      );
    }
  });

  settledGroups.forEach((entry) => {
    if (entry.status === "fulfilled") {
      if (entry.value.status === "sent") summary.groupSent += 1;
      else if (entry.value.status === "failed") summary.groupFailed += 1;
      else summary.groupSkipped += 1;
    } else {
      summary.groupFailed += 1;
      logger.error(
        {
          component: "notification",
          event: "telegram_group_unexpected_error",
          requestId,
          referenceId: enquiry.referenceId,
          errMessage: sanitizeTelegramError(
            entry.reason?.message || entry.reason
          ),
        },
        "Unexpected error notifying Telegram group"
      );
    }
  });

  logger.info(
    {
      component: "notification",
      event: "enquiry_notification_completed",
      requestId,
      referenceId: enquiry.referenceId,
      ...summary,
    },
    "Completed new enquiry notification fan-out"
  );

  return summary;
};

/**
 * Triggers notifications asynchronously in the background after an enquiry is saved
 * so notification latency or outages never delay or fail the customer's HTTP 201 response.
 */
export const triggerNewEnquiryNotifications = (
  enquiry,
  source = "website",
  options = {}
) => {
  setImmediate(() => {
    notifyAdminsAboutNewEnquiry(enquiry, source, options).catch((error) => {
      logger.error(
        {
          component: "notification",
          event: "background_notification_failed",
          requestId: options?.requestId || null,
          referenceId: enquiry?.referenceId || null,
          errMessage: sanitizeTelegramError(error?.message),
        },
        "Background notification trigger failed"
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
