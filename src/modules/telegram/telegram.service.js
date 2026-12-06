import crypto from "node:crypto";
import {
  getTelegramConfig,
  isTelegramConfigured,
  isTelegramSendConfigured,
  isWebhookSecretConfigured,
  TELEGRAM_ALLOWED_UPDATES,
} from "../../config/telegram.config.js";
import { isStrictObjectId } from "../../middleware/validate.middleware.js";
import TelegramGroup, {
  TELEGRAM_GROUP_CHAT_TYPES,
} from "../../models/telegramGroup.model.js";
import TelegramGroupNotification from "../../models/telegramGroupNotification.model.js";
import TelegramLinkToken from "../../models/telegramLinkToken.model.js";
import User from "../../models/user.model.js";
import logger from "../../utils/logger.js";

const LINK_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes
const TELEGRAM_REQUEST_TIMEOUT_MS = 10000;
const ELIGIBLE_ADMIN_ROLES = ["dsa", "super_admin"];
const GROUP_ADMIN_STATUSES = new Set(["creator", "administrator"]);
const GROUP_PRESENT_STATUSES = new Set(["member", "administrator"]);
const GROUP_REMOVED_STATUSES = new Set(["left", "kicked"]);

/**
 * Escapes dynamic text for safe rendering under Telegram HTML parse mode
 * (`<b>`, `<code>`, `<i>`), neutralizing HTML injection and entity parse errors.
 */
export const escapeTelegramHtml = (value) =>
  String(value ?? "")
    .replace(/[\r\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const normalizeGroupTitle = (title) => {
  if (typeof title !== "string") return "MUKTIVA Group";
  const cleaned = title
    .replace(/[\r\n\x00-\x1F\x7F]+/g, " ")
    .trim()
    .slice(0, 256);
  return cleaned || "MUKTIVA Group";
};

const normalizeTelegramUsername = (username) => {
  if (typeof username !== "string") return null;
  const cleaned = username.replace(/^@+/, "").trim().slice(0, 64);
  return cleaned || null;
};

const sanitizeTelegramGroupForClient = (groupDoc) => {
  if (!groupDoc) return null;
  return {
    id: groupDoc._id,
    chatId: groupDoc.chatId,
    chatType: groupDoc.chatType,
    groupName: groupDoc.groupName,
    organizationId: groupDoc.organizationId || null,
    teamId: groupDoc.teamId || null,
    status: groupDoc.status,
    notificationsEnabled: Boolean(groupDoc.notificationsEnabled),
    registeredBy: groupDoc.registeredBy || null,
    approvedBy: groupDoc.approvedBy || null,
    approvedAt: groupDoc.approvedAt || null,
    lastVerifiedAt: groupDoc.lastVerifiedAt || null,
    removedAt: groupDoc.removedAt || null,
    createdAt: groupDoc.createdAt || null,
    updatedAt: groupDoc.updatedAt || null,
  };
};

export const classifyTelegramApiFailure = (
  statusCode,
  description = "",
  parameters = {}
) => {
  const lowerDesc = String(description).toLowerCase();

  if (parameters?.migrate_to_chat_id) {
    return {
      isPermanent: true,
      stopRetrying: true,
      errorCategory: "chat_migrated",
      permanentReason: "chat_migrated",
      migrateToChatId: String(parameters.migrate_to_chat_id),
    };
  }

  if (
    statusCode === 401 ||
    (statusCode === 404 && !lowerDesc.includes("chat not found"))
  ) {
    return {
      isPermanent: false,
      stopRetrying: true,
      errorCategory: "invalid_bot_token",
      permanentReason: "invalid_bot_token",
      migrateToChatId: null,
    };
  }

  if (statusCode === 429) {
    return {
      isPermanent: false,
      stopRetrying: false,
      errorCategory: "rate_limited",
      permanentReason: null,
      migrateToChatId: null,
    };
  }

  if (
    lowerDesc.includes("not enough rights") ||
    lowerDesc.includes("have no rights to send a message") ||
    lowerDesc.includes("need administrator rights") ||
    lowerDesc.includes("chat_write_forbidden")
  ) {
    return {
      isPermanent: true,
      stopRetrying: true,
      errorCategory: "not_enough_rights",
      permanentReason: "insufficient_permissions",
      migrateToChatId: null,
    };
  }

  if (
    lowerDesc.includes("bot is not a member") ||
    lowerDesc.includes("not a member of")
  ) {
    return {
      isPermanent: true,
      stopRetrying: true,
      errorCategory: "bot_not_a_member",
      permanentReason: "bot_removed_or_blocked",
      migrateToChatId: null,
    };
  }

  if (statusCode === 403) {
    return {
      isPermanent: true,
      stopRetrying: true,
      errorCategory: "bot_kicked_or_blocked",
      permanentReason: "bot_removed_or_blocked",
      migrateToChatId: null,
    };
  }

  if (statusCode === 400 && lowerDesc.includes("chat not found")) {
    return {
      isPermanent: true,
      stopRetrying: true,
      errorCategory: "chat_not_found",
      permanentReason: "bot_removed_or_blocked",
      migrateToChatId: null,
    };
  }

  if (
    statusCode === 400 &&
    (lowerDesc.includes("group chat was deactivated") ||
      lowerDesc.includes("group chat was deleted") ||
      lowerDesc.includes("bot was kicked") ||
      lowerDesc.includes("bot can't initiate conversation") ||
      lowerDesc.includes("user is deactivated"))
  ) {
    return {
      isPermanent: true,
      stopRetrying: true,
      errorCategory: "bot_kicked_or_blocked",
      permanentReason: "bot_removed_or_blocked",
      migrateToChatId: null,
    };
  }

  if (
    statusCode === 400 &&
    (lowerDesc.includes("can't parse entities") ||
      lowerDesc.includes("parse entities") ||
      lowerDesc.includes("unsupported start tag") ||
      lowerDesc.includes("unclosed start tag") ||
      lowerDesc.includes("wrong entity"))
  ) {
    return {
      isPermanent: true,
      stopRetrying: true,
      errorCategory: "invalid_message_html",
      permanentReason: "invalid_message_html",
      migrateToChatId: null,
    };
  }

  if (
    statusCode === 400 &&
    (lowerDesc.includes("chat_id is empty") ||
      lowerDesc.includes("invalid chat_id") ||
      lowerDesc.includes("chat_id is invalid") ||
      lowerDesc.includes("invalid peer"))
  ) {
    return {
      isPermanent: true,
      stopRetrying: true,
      errorCategory: "invalid_chat_id",
      permanentReason: "invalid_chat_id",
      migrateToChatId: null,
    };
  }

  if (statusCode === 400) {
    return {
      isPermanent: true,
      stopRetrying: true,
      errorCategory: "telegram_bad_request",
      permanentReason: "telegram_bad_request",
      migrateToChatId: null,
    };
  }

  return {
    isPermanent: false,
    stopRetrying: false,
    errorCategory: "telegram_api_error",
    permanentReason: null,
    migrateToChatId: null,
  };
};

/**
 * Strips any bot token substrings from error messages before logging or storing
 * in MongoDB notification logs.
 */
export const sanitizeTelegramError = (message) => {
  const safeText = String(message || "Unknown Telegram error").replace(
    /bot[0-9]+:[A-Za-z0-9_-]+/gi,
    "bot[REDACTED]"
  );
  return safeText.slice(0, 240);
};

export const hashLinkingToken = (rawToken) =>
  crypto.createHash("sha256").update(String(rawToken)).digest("hex");

/**
 * Performs a constant-time check on Telegram's `X-Telegram-Bot-Api-Secret-Token`
 * webhook header so unauthorized callers cannot spoof /start updates.
 */
export const validateWebhookSecret = (providedHeader) => {
  if (!isWebhookSecretConfigured() || typeof providedHeader !== "string") {
    return false;
  }

  const { webhookSecret } = getTelegramConfig();
  const expectedDigest = crypto
    .createHash("sha256")
    .update(webhookSecret)
    .digest();
  const actualDigest = crypto
    .createHash("sha256")
    .update(providedHeader.trim())
    .digest();

  return crypto.timingSafeEqual(expectedDigest, actualDigest);
};

/**
 * Sends a private Telegram message using the official Bot API `sendMessage`
 * endpoint and classifies failures into permanent vs retryable errors.
 */
export const sendTelegramMessage = async ({
  chatId,
  text,
  parseMode = null,
  replyMarkup = null,
}) => {
  if (!isTelegramSendConfigured()) {
    return {
      ok: false,
      permanent: false,
      stopRetrying: true,
      errorCategory: "missing_bot_token",
      permanentReason: "missing_bot_token",
      statusCode: 0,
      errorMessage: "Telegram bot configuration is missing.",
    };
  }

  const { apiBaseUrl } = getTelegramConfig();

  try {
    const payload = {
      chat_id: String(chatId),
      text,
      disable_web_page_preview: true,
    };
    if (parseMode) {
      payload.parse_mode = parseMode;
    }
    if (replyMarkup) {
      payload.reply_markup = replyMarkup;
    }

    const response = await fetch(`${apiBaseUrl}/sendMessage`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TELEGRAM_REQUEST_TIMEOUT_MS),
    });

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok || data?.ok === false) {
      const description = sanitizeTelegramError(
        data?.description || `Telegram API responded with HTTP ${response.status}`
      );
      const failureInfo = classifyTelegramApiFailure(
        response.status,
        description,
        data?.parameters
      );

      logger.warn(
        {
          component: "telegram",
          event: "send_message_failed",
          statusCode: response.status,
          errorCategory: failureInfo.errorCategory,
          permanent: failureInfo.isPermanent,
          permanentReason: failureInfo.permanentReason,
          retryAfterSeconds: data?.parameters?.retry_after || null,
          isGroupChat: String(chatId).startsWith("-"),
        },
        description
      );

      return {
        ok: false,
        permanent: failureInfo.isPermanent,
        stopRetrying: Boolean(failureInfo.stopRetrying || failureInfo.isPermanent),
        errorCategory: failureInfo.errorCategory,
        permanentReason: failureInfo.permanentReason,
        migrateToChatId: failureInfo.migrateToChatId,
        statusCode: response.status,
        retryAfterSeconds: data?.parameters?.retry_after || null,
        errorMessage: description,
      };
    }

    return {
      ok: true,
      messageId: data?.result?.message_id
        ? String(data.result.message_id)
        : null,
    };
  } catch (error) {
    const rawMsg = error?.message || "Network timeout";
    const isTimeout =
      error?.name === "TimeoutError" ||
      error?.name === "AbortError" ||
      /timeout|aborted/i.test(String(rawMsg));
    const safeError = sanitizeTelegramError(rawMsg);

    logger.warn(
      {
        component: "telegram",
        event: "send_message_network_error",
        errorCategory: isTimeout ? "network_timeout" : "network_error",
        isGroupChat: String(chatId).startsWith("-"),
        errMessage: safeError,
      },
      safeError
    );

    return {
      ok: false,
      permanent: false,
      stopRetrying: false,
      errorCategory: isTimeout ? "network_timeout" : "network_error",
      permanentReason: null,
      statusCode: 0,
      errorMessage: safeError,
    };
  }
};

/**
 * Generates a cryptographically secure, single-use, 10-minute Telegram deep link
 * bound strictly to the authenticated admin requesting it.
 */
export const createLinkingTokenForAdmin = async (adminId) => {
  if (!isTelegramConfigured()) {
    const configError = new Error(
      "Telegram bot configuration is not set on the server."
    );
    configError.statusCode = 503;
    throw configError;
  }

  const admin = await User.findById(adminId).select("_id role status");
  if (!admin) {
    const notFoundError = new Error("Admin account not found.");
    notFoundError.statusCode = 404;
    throw notFoundError;
  }

  if (
    admin.status !== "active" ||
    !ELIGIBLE_ADMIN_ROLES.includes(admin.role)
  ) {
    const forbiddenError = new Error(
      "Only active DSA or Super Admin accounts can connect Telegram."
    );
    forbiddenError.statusCode = 403;
    throw forbiddenError;
  }

  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashLinkingToken(rawToken);
  const expiresAt = new Date(Date.now() + LINK_TOKEN_TTL_MS);

  // Invalidate any previous unused linking tokens for this admin before issuing a new one
  await TelegramLinkToken.deleteMany({ adminId: admin._id, usedAt: null });

  await TelegramLinkToken.create({
    tokenHash,
    adminId: admin._id,
    expiresAt,
  });

  const { botUsername } = getTelegramConfig();

  return {
    linkingUrl: `https://t.me/${botUsername}?start=${rawToken}`,
    expiresAt,
  };
};

/**
 * Returns Telegram connection & preference state for the authenticated admin.
 * Never returns bot tokens or other admins' chat IDs.
 */
export const getTelegramStatusForAdmin = async (adminId) => {
  const admin = await User.findById(adminId).select("telegram status role");
  if (!admin) {
    const notFoundError = new Error("Admin account not found.");
    notFoundError.statusCode = 404;
    throw notFoundError;
  }

  const { botUsername } = getTelegramConfig();

  return {
    botConfigured: isTelegramConfigured(),
    botUsername: botUsername || null,
    isConnected: Boolean(admin.telegram?.isConnected && admin.telegram?.chatId),
    notificationsEnabled: admin.telegram?.notificationsEnabled ?? true,
    linkedAt: admin.telegram?.linkedAt || null,
  };
};

/**
 * Enables or disables Telegram lead alerts strictly for the authenticated admin.
 */
export const updateTelegramNotificationsForAdmin = async (adminId, enabled) => {
  const admin = await User.findById(adminId).select("telegram");
  if (!admin) {
    const notFoundError = new Error("Admin account not found.");
    notFoundError.statusCode = 404;
    throw notFoundError;
  }

  if (!admin.telegram?.isConnected || !admin.telegram?.chatId) {
    const badReq = new Error(
      "Connect your Telegram account before changing notification preferences."
    );
    badReq.statusCode = 400;
    throw badReq;
  }

  admin.telegram.notificationsEnabled = Boolean(enabled);
  await admin.save();

  return {
    isConnected: true,
    notificationsEnabled: admin.telegram.notificationsEnabled,
    linkedAt: admin.telegram.linkedAt || null,
  };
};

/**
 * Disconnects Telegram notifications for the authenticated admin and removes
 * any pending linking tokens.
 */
export const disconnectTelegramForAdmin = async (adminId) => {
  const updated = await User.findByIdAndUpdate(
    adminId,
    {
      $set: {
        "telegram.chatId": null,
        "telegram.isConnected": false,
        "telegram.linkedAt": null,
      },
    },
    { new: true }
  ).select("telegram");

  if (!updated) {
    const notFoundError = new Error("Admin account not found.");
    notFoundError.statusCode = 404;
    throw notFoundError;
  }

  await TelegramLinkToken.deleteMany({ adminId, usedAt: null });

  return {
    isConnected: false,
    notificationsEnabled: updated.telegram?.notificationsEnabled ?? true,
    linkedAt: null,
  };
};

/**
 * Queries Telegram's `getChatMember` API to inspect whether a Telegram user holds
 * creator/administrator status in the target group.
 * Fails safely when the Bot API lacks permission or is unavailable so the backend
 * can require explicit MUKTIVA Super Admin approval instead of auto-activating.
 */
export const getChatMemberFromTelegram = async ({ chatId, userId }) => {
  if (!isTelegramSendConfigured()) {
    return {
      ok: false,
      requiresSuperAdminFallback: true,
      statusCode: 0,
      errorMessage: "Telegram bot configuration is missing.",
    };
  }

  if (!chatId || !userId) {
    return {
      ok: false,
      requiresSuperAdminFallback: true,
      statusCode: 0,
      errorMessage: "Missing chatId or userId for getChatMember.",
    };
  }

  const { apiBaseUrl } = getTelegramConfig();

  try {
    const parsedNumericUser = Number(userId);
    const response = await fetch(`${apiBaseUrl}/getChatMember`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        chat_id: String(chatId),
        user_id: Number.isSafeInteger(parsedNumericUser)
          ? parsedNumericUser
          : String(userId),
      }),
      signal: AbortSignal.timeout(TELEGRAM_REQUEST_TIMEOUT_MS),
    });

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok || data?.ok === false || !data?.result?.status) {
      return {
        ok: false,
        requiresSuperAdminFallback: true,
        statusCode: response.status,
        errorMessage: sanitizeTelegramError(
          data?.description || `getChatMember failed with HTTP ${response.status}`
        ),
      };
    }

    return {
      ok: true,
      status: String(data.result.status),
      member: data.result,
    };
  } catch (error) {
    return {
      ok: false,
      requiresSuperAdminFallback: true,
      statusCode: 0,
      errorMessage: sanitizeTelegramError(error?.message || "Network timeout"),
    };
  }
};

const parseGroupSlashCommand = (text) => {
  if (typeof text !== "string" || !text.startsWith("/")) {
    return null;
  }

  const match = text.match(
    /^\/(register|status|unregister|help)(?:@([A-Za-z0-9_]+))?(?:\s+.*)?$/i
  );
  if (!match) {
    return null;
  }

  return {
    command: match[1].toLowerCase(),
    botMention: match[2] || null,
  };
};

const isCommandAddressedToCurrentBot = (botMention) => {
  if (!botMention) return true;
  const { botUsername } = getTelegramConfig();
  if (!botUsername) return true;
  return botMention.toLowerCase() === botUsername.toLowerCase();
};

const ensurePendingGroupRecord = async ({
  chatId,
  chatType,
  groupName,
  telegramUserId = null,
  telegramUsername = null,
  source = "my_chat_member",
}) => {
  const existing = await TelegramGroup.findOne({ chatId });

  if (existing) {
    const updateSet = {
      chatType,
      groupName,
    };

    if (existing.status === "removed") {
      updateSet.status = "pending";
      updateSet.notificationsEnabled = false;
      updateSet.removedAt = null;
      updateSet.approvedBy = null;
      updateSet.approvedAt = null;
      updateSet.registeredBy = {
        adminUserId: null,
        telegramUserId,
        telegramUsername,
        source,
      };
    }

    const updated = await TelegramGroup.findOneAndUpdate(
      { _id: existing._id },
      { $set: updateSet },
      { new: true }
    );
    return { group: updated || existing, created: false };
  }

  try {
    const created = await TelegramGroup.create({
      chatId,
      chatType,
      groupName,
      status: "pending",
      notificationsEnabled: false,
      registeredBy: {
        adminUserId: null,
        telegramUserId,
        telegramUsername,
        source,
      },
    });
    return { group: created, created: true };
  } catch (error) {
    if (error?.code === 11000) {
      const raced = await TelegramGroup.findOne({ chatId });
      return { group: raced, created: false };
    }
    throw error;
  }
};

/**
 * Verifies whether the Telegram group command sender is authorized via:
 * 1. Telegram `getChatMember` proving `"creator"` or `"administrator"` in that group.
 * 2. Optional linked MUKTIVA `super_admin` binding (authenticated via private `/start` token).
 * Never trusts group titles, usernames, or command text as authorization proof.
 */
const authorizeGroupCommandActor = async ({ chatId, message }) => {
  const fromUser = message?.from;
  if (!fromUser?.id || fromUser.is_bot || message?.sender_chat) {
    return {
      isGroupAdminVerified: false,
      explicitlyDenied: false,
      isAnonymousOrBot: true,
      linkedAdmin: null,
      canAutoActivate: false,
      canManageStatusOrDisable: false,
      requiresSuperAdminFallback: true,
    };
  }

  const fromTelegramUserId = String(fromUser.id).trim();
  const [memberCheck, linkedAdmin] = await Promise.all([
    getChatMemberFromTelegram({ chatId, userId: fromTelegramUserId }),
    User.findOne({
      "telegram.chatId": fromTelegramUserId,
      "telegram.isConnected": true,
      status: "active",
      role: { $in: ELIGIBLE_ADMIN_ROLES },
    }).select("_id role"),
  ]);

  if (memberCheck.ok) {
    const isGroupAdmin = GROUP_ADMIN_STATUSES.has(memberCheck.status);
    if (!isGroupAdmin) {
      return {
        isGroupAdminVerified: false,
        explicitlyDenied: true,
        isAnonymousOrBot: false,
        linkedAdmin,
        canAutoActivate: false,
        canManageStatusOrDisable: false,
        requiresSuperAdminFallback: false,
        telegramRole: memberCheck.status,
      };
    }

    const isLinkedSuperAdmin = linkedAdmin?.role === "super_admin";
    return {
      isGroupAdminVerified: true,
      explicitlyDenied: false,
      isAnonymousOrBot: false,
      linkedAdmin,
      canAutoActivate: isLinkedSuperAdmin,
      canManageStatusOrDisable: true,
      requiresSuperAdminFallback: !isLinkedSuperAdmin,
      telegramRole: memberCheck.status,
    };
  }

  // `getChatMember` unavailable / requires elevated bot permissions:
  // Fall back safely—never auto-activate from untrusted commands; allow linked
  // MUKTIVA Super Admin to manage disable/status, otherwise require portal approval.
  const isLinkedSuperAdmin = linkedAdmin?.role === "super_admin";
  return {
    isGroupAdminVerified: false,
    explicitlyDenied: false,
    isAnonymousOrBot: false,
    linkedAdmin,
    canAutoActivate: false,
    canManageStatusOrDisable: Boolean(linkedAdmin),
    requiresSuperAdminFallback: true,
    telegramRole: null,
    memberCheckError: memberCheck.errorMessage,
  };
};

/**
 * Handles Telegram `my_chat_member` updates to discover group additions and
 * detect bot removal / loss of access without storing secrets or deleting logs.
 */
export const handleMyChatMemberUpdate = async (myChatMember) => {
  const chat = myChatMember?.chat;
  if (!chat?.id || !TELEGRAM_GROUP_CHAT_TYPES.includes(chat.type)) {
    return { handled: false, reason: "Ignored non-group my_chat_member update" };
  }

  const chatId = String(chat.id).trim();
  const chatType = chat.type;
  const groupName = normalizeGroupTitle(chat.title);
  const newStatus = myChatMember?.new_chat_member?.status;
  const isMember = myChatMember?.new_chat_member?.is_member;
  const fromUser = myChatMember?.from;
  const telegramUserId = fromUser?.id ? String(fromUser.id).trim() : null;
  const telegramUsername = normalizeTelegramUsername(fromUser?.username);

  const isRemoved =
    GROUP_REMOVED_STATUSES.has(newStatus) ||
    (newStatus === "restricted" && isMember === false);

  if (isRemoved) {
    const existing = await TelegramGroup.findOne({ chatId });
    if (!existing) {
      return {
        handled: true,
        action: "ignored_untracked_removal",
        chatId,
      };
    }

    const updated = await TelegramGroup.findOneAndUpdate(
      { _id: existing._id },
      {
        $set: {
          chatType,
          groupName,
          status: "removed",
          notificationsEnabled: false,
          removedAt: new Date(),
        },
      },
      { new: true }
    );

    logger.info(
      {
        component: "telegram",
        event: "my_chat_member",
        action: "marked_removed",
        groupId: String(existing._id),
        chatType,
        newStatus,
      },
      "Marked Telegram group as removed via my_chat_member webhook update"
    );

    return {
      handled: true,
      action: "marked_removed",
      group: sanitizeTelegramGroupForClient(updated || existing),
    };
  }

  const isPresent =
    GROUP_PRESENT_STATUSES.has(newStatus) ||
    (newStatus === "restricted" && isMember !== false);

  if (isPresent) {
    const { group } = await ensurePendingGroupRecord({
      chatId,
      chatType,
      groupName,
      telegramUserId,
      telegramUsername,
      source: "my_chat_member",
    });

    logger.info(
      {
        component: "telegram",
        event: "my_chat_member",
        action: "recorded_membership",
        groupId: group?._id ? String(group._id) : null,
        chatType,
        groupStatus: group?.status || null,
        newStatus,
      },
      "Recorded Telegram group membership via my_chat_member webhook update"
    );

    return {
      handled: true,
      action: "recorded_membership",
      group: sanitizeTelegramGroupForClient(group),
    };
  }

  return { handled: false, reason: "Ignored unrecognized member status" };
};

const handleGroupMessageCommand = async (message) => {
  const chat = message?.chat;
  const chatId = String(chat.id).trim();
  const chatType = chat.type;
  const groupName = normalizeGroupTitle(chat.title);
  const safeGroupName = escapeTelegramHtml(groupName);

  // If Telegram reports a legacy group upgraded to a supergroup, preserve linkage cleanly
  if (message?.migrate_to_chat_id) {
    const targetChatId = String(message.migrate_to_chat_id).trim();
    if (targetChatId) {
      await TelegramGroup.findOneAndUpdate(
        { chatId },
        { $set: { chatId: targetChatId, chatType: "supergroup", groupName } },
        { new: true }
      );
      logger.info(
        {
          component: "telegram",
          event: "group_migrated",
          fromChatType: chatType,
        },
        "Migrated Telegram group to supergroup via migrate_to_chat_id"
      );
      return { handled: true, action: "migrated_supergroup", chatId: targetChatId };
    }
  }

  if (message?.migrate_from_chat_id) {
    const previousChatId = String(message.migrate_from_chat_id).trim();
    if (previousChatId) {
      const existingTarget = await TelegramGroup.findOne({ chatId });
      if (!existingTarget) {
        await TelegramGroup.findOneAndUpdate(
          { chatId: previousChatId },
          { $set: { chatId, chatType: "supergroup", groupName } },
          { new: true }
        );
      }
      return { handled: true, action: "migrated_supergroup", chatId };
    }
  }

  // Fallback service-message discovery when Telegram delivers new_chat_members
  // specifically for the configured MUKTIVA bot (stays pending until approved).
  if (Array.isArray(message?.new_chat_members) && message.new_chat_members.length > 0) {
    const { botUsername } = getTelegramConfig();
    const botAdded = botUsername
      ? message.new_chat_members.some(
          (member) =>
            member?.is_bot === true &&
            typeof member?.username === "string" &&
            member.username.toLowerCase() === botUsername.toLowerCase()
        )
      : false;

    if (botAdded) {
      const fromUser = message?.from;
      const { group } = await ensurePendingGroupRecord({
        chatId,
        chatType,
        groupName,
        telegramUserId: fromUser?.id ? String(fromUser.id).trim() : null,
        telegramUsername: normalizeTelegramUsername(fromUser?.username),
        source: "new_chat_members",
      });
      logger.info(
        {
          component: "telegram",
          event: "new_chat_members",
          groupId: group?._id ? String(group._id) : null,
          chatType,
          groupStatus: group?.status || null,
        },
        "Discovered Telegram bot addition via new_chat_members service message"
      );
      return {
        handled: true,
        action: "recorded_membership_service_message",
        group: sanitizeTelegramGroupForClient(group),
      };
    }
  }

  const text =
    typeof message?.text === "string"
      ? message.text.replace(/^[\u200B-\u200D\uFEFF]+/, "").trim()
      : "";
  const parsed = parseGroupSlashCommand(text);
  if (!parsed) {
    return { handled: false, reason: "Ignored non-command group message" };
  }

  if (!isCommandAddressedToCurrentBot(parsed.botMention)) {
    return { handled: false, reason: "Command intended for another bot" };
  }

  if (parsed.command === "help") {
    await sendTelegramMessage({
      chatId,
      parseMode: "HTML",
      text: [
        "<b>🏦 MUKTIVA Group Commands</b>",
        "",
        "<code>/register</code> — Request MUKTIVA lead notifications for this group",
        "<code>/status</code> — View group registration &amp; notification status",
        "<code>/unregister</code> — Disable MUKTIVA notifications for this group",
        "<code>/help</code> — Show this command list",
        "",
        "<i>Group activation requires authorized admin verification.</i>",
      ].join("\n"),
    });
    return { handled: true, command: "help", chatId };
  }

  const auth = await authorizeGroupCommandActor({ chatId, message });

  if (parsed.command === "status") {
    if (!auth.canManageStatusOrDisable) {
      await sendTelegramMessage({
        chatId,
        parseMode: "HTML",
        text: "⛔ <b>Authorization Required</b>\n\nOnly an authorized group administrator or linked MUKTIVA admin can view group registration status.",
      });
      return { handled: true, command: "status", authorized: false, chatId };
    }

    const group = await TelegramGroup.findOne({ chatId });
    if (!group) {
      await sendTelegramMessage({
        chatId,
        parseMode: "HTML",
        text: `ℹ️ <b>${safeGroupName}</b> is not registered with MUKTIVA yet.\n\nSend <code>/register</code> as a group administrator to request registration.`,
      });
      return { handled: true, command: "status", status: "unregistered", chatId };
    }

    const statusBadgeMap = {
      pending: "🟡 Pending Approval",
      active: "🟢 Active",
      disabled: "⚪ Disabled",
      removed: "🔴 Removed",
    };

    await sendTelegramMessage({
      chatId,
      parseMode: "HTML",
      text: [
        "<b>📋 MUKTIVA Group Status</b>",
        "",
        `▪️ Group: <b>${escapeTelegramHtml(group.groupName)}</b>`,
        `▪️ Registration: ${statusBadgeMap[group.status] || escapeTelegramHtml(group.status)}`,
        `▪️ Lead Alerts: ${group.notificationsEnabled ? "Enabled" : "Disabled"}`,
      ].join("\n"),
    });
    return { handled: true, command: "status", status: group.status, chatId };
  }

  if (parsed.command === "unregister") {
    if (!auth.canManageStatusOrDisable || auth.explicitlyDenied) {
      await sendTelegramMessage({
        chatId,
        parseMode: "HTML",
        text: "⛔ <b>Authorization Required</b>\n\nOnly an authorized group administrator or MUKTIVA Super Admin can disable notifications for this group.",
      });
      return {
        handled: true,
        command: "unregister",
        authorized: false,
        chatId,
      };
    }

    const updated = await TelegramGroup.findOneAndUpdate(
      { chatId },
      {
        $set: {
          groupName,
          chatType,
          status: "disabled",
          notificationsEnabled: false,
        },
      },
      { new: true }
    );

    if (!updated) {
      await sendTelegramMessage({
        chatId,
        parseMode: "HTML",
        text: `ℹ️ Group <b>${safeGroupName}</b> does not have an active MUKTIVA registration.`,
      });
      return { handled: true, command: "unregister", status: "not_found", chatId };
    }

    await sendTelegramMessage({
      chatId,
      parseMode: "HTML",
      text: `🔕 MUKTIVA lead notifications have been disabled for <b>${safeGroupName}</b>.\n\nHistorical delivery logs are preserved. Use <code>/register</code> or Super Admin approval to re-enable.`,
    });
    return { handled: true, command: "unregister", status: "disabled", chatId };
  }

  // `/register` flow
  if (auth.explicitlyDenied) {
    await sendTelegramMessage({
      chatId,
      parseMode: "HTML",
      text: "⛔ <b>Authorization Required</b>\n\nOnly a verified Telegram group administrator can submit a MUKTIVA group registration request.",
    });
    return {
      handled: true,
      command: "register",
      authorized: false,
      status: "rejected",
      chatId,
    };
  }

  const fromTelegramUserId = message?.from?.id
    ? String(message.from.id).trim()
    : null;
  const fromTelegramUsername = normalizeTelegramUsername(
    message?.from?.username
  );

  const { group } = await ensurePendingGroupRecord({
    chatId,
    chatType,
    groupName,
    telegramUserId: fromTelegramUserId,
    telegramUsername: fromTelegramUsername,
    source: "telegram_command",
  });

  if (group?.status === "active" && group?.notificationsEnabled) {
    if (!auth.isGroupAdminVerified && !auth.linkedAdmin) {
      await sendTelegramMessage({
        chatId,
        parseMode: "HTML",
        text: "⛔ <b>Authorization Required</b>\n\nOnly an authorized administrator can manage this group.",
      });
      return { handled: true, command: "register", authorized: false, chatId };
    }

    await sendTelegramMessage({
      chatId,
      parseMode: "HTML",
      text: `✅ Group <b>${safeGroupName}</b> is already registered and active for MUKTIVA notifications.`,
    });
    return {
      handled: true,
      command: "register",
      status: "active",
      alreadyActive: true,
      chatId,
    };
  }

  // Step 5: registration-pending confirmation
  await sendTelegramMessage({
    chatId,
    parseMode: "HTML",
    text: [
      "🕒 <b>MUKTIVA Group Registration Pending</b>",
      "",
      `Registration request recorded for <b>${safeGroupName}</b>.`,
      "Verifying administrator authorization before enabling lead notifications...",
    ].join("\n"),
  });

  const now = new Date();

  // Step 6 & 7: Auto-activate ONLY if BOTH Telegram group admin (`getChatMember`)
  // AND cryptographically linked active MUKTIVA `super_admin` are verified.
  if (auth.canAutoActivate && auth.linkedAdmin?._id) {
    const activated = await TelegramGroup.findOneAndUpdate(
      { _id: group._id },
      {
        $set: {
          chatType,
          groupName,
          status: "active",
          notificationsEnabled: true,
          approvedBy: auth.linkedAdmin._id,
          approvedAt: now,
          lastVerifiedAt: now,
          removedAt: null,
          "registeredBy.adminUserId": auth.linkedAdmin._id,
          "registeredBy.telegramUserId": fromTelegramUserId,
          "registeredBy.telegramUsername": fromTelegramUsername,
          "registeredBy.source": "telegram_command",
        },
      },
      { new: true }
    );

    await sendTelegramMessage({
      chatId,
      parseMode: "HTML",
      text: `✅ <b>Group Authorized &amp; Active</b>\n\n<b>${safeGroupName}</b> will now receive MUKTIVA new loan application notifications.`,
    });

    logger.info(
      {
        component: "telegram",
        event: "group_command",
        command: "register",
        outcome: "activated",
        groupId: String((activated || group)?._id || ""),
        chatType,
      },
      "Activated Telegram group via verified admin and linked Super Admin /register"
    );

    return {
      handled: true,
      command: "register",
      authorized: true,
      status: "active",
      group: sanitizeTelegramGroupForClient(activated || group),
      chatId,
    };
  }

  // Safe fallback: if `getChatMember` could not verify or requester is not a linked
  // MUKTIVA Super Admin, require explicit Super Admin approval in MUKTIVA.
  const pendingUpdate = {
    chatType,
    groupName,
    status: "pending",
    notificationsEnabled: false,
    "registeredBy.telegramUserId": fromTelegramUserId,
    "registeredBy.telegramUsername": fromTelegramUsername,
    "registeredBy.source": "telegram_command",
  };
  if (auth.linkedAdmin?._id) {
    pendingUpdate["registeredBy.adminUserId"] = auth.linkedAdmin._id;
  }
  if (auth.isGroupAdminVerified) {
    pendingUpdate.lastVerifiedAt = now;
  }

  const pendingGroup = await TelegramGroup.findOneAndUpdate(
    { _id: group._id },
    { $set: pendingUpdate },
    { new: true }
  );

  logger.info(
    {
      component: "telegram",
      event: "group_command",
      command: "register",
      outcome: "pending_super_admin_approval",
      groupId: String((pendingGroup || group)?._id || ""),
      chatType,
      groupAdminVerified: Boolean(auth.isGroupAdminVerified),
      hasLinkedAdmin: Boolean(auth.linkedAdmin?._id),
    },
    "Telegram group /register recorded in pending state awaiting Super Admin approval"
  );

  await sendTelegramMessage({
    chatId,
    parseMode: "HTML",
    text: [
      "⏳ <b>Awaiting MUKTIVA Super Admin Approval</b>",
      "",
      `Group <b>${safeGroupName}</b> stays in <code>pending</code> status.`,
      "An authenticated MUKTIVA Super Admin must approve this group before lead notifications begin.",
    ].join("\n"),
  });

  return {
    handled: true,
    command: "register",
    authorized: false,
    status: "pending",
    requiresSuperAdminApproval: true,
    group: sanitizeTelegramGroupForClient(pendingGroup || group),
    chatId,
  };
};

const handlePrivateChatCommand = async (message) => {
  const chat = message?.chat;
  const text = typeof message?.text === "string" ? message.text.trim() : "";

  if (!chat?.id || !text) {
    return { handled: false, reason: "Ignored non-text update" };
  }

  const startMatch = text.match(
    /^\/start(?:@[A-Za-z0-9_]+)?(?:\s+([A-Za-z0-9_-]{16,128}))?$/i
  );

  if (!startMatch) {
    return { handled: false, reason: "Ignored non-start command" };
  }

  const rawToken = startMatch[1];

  if (!rawToken) {
    await sendTelegramMessage({
      chatId: chat.id,
      text: "Welcome to LoanFlow Notifications!\n\nTo connect your admin account, please open your LoanFlow dashboard Profile page and click 'Connect Telegram' to generate your personal linking URL.",
    });
    return { handled: true, linked: false, reason: "Missing linking token" };
  }

  const tokenHash = hashLinkingToken(rawToken);
  const now = new Date();

  // Atomically consume the single-use, non-expired token so replay is impossible
  const consumedToken = await TelegramLinkToken.findOneAndUpdate(
    {
      tokenHash,
      usedAt: null,
      expiresAt: { $gt: now },
    },
    {
      $set: { usedAt: now },
    },
    { new: true }
  );

  if (!consumedToken) {
    await sendTelegramMessage({
      chatId: chat.id,
      text: "This Telegram linking link is invalid, expired, or has already been used.\n\nPlease return to your LoanFlow dashboard and click 'Connect Telegram' to generate a fresh link.",
    });
    return { handled: true, linked: false, reason: "Invalid or expired token" };
  }

  const admin = await User.findById(consumedToken.adminId).select(
    "_id role status"
  );

  if (
    !admin ||
    admin.status !== "active" ||
    !ELIGIBLE_ADMIN_ROLES.includes(admin.role)
  ) {
    await sendTelegramMessage({
      chatId: chat.id,
      text: "This admin account is not active or not eligible for Telegram notifications.",
    });
    return { handled: true, linked: false, reason: "Ineligible admin account" };
  }

  await User.findByIdAndUpdate(admin._id, {
    $set: {
      "telegram.chatId": String(chat.id),
      "telegram.isConnected": true,
      "telegram.notificationsEnabled": true,
      "telegram.linkedAt": now,
    },
  });

  await sendTelegramMessage({
    chatId: chat.id,
    text: "✅ Telegram connected successfully!\n\nYour LoanFlow admin account will now receive private lead alerts whenever new customer enquiries are submitted.",
  });

  return { handled: true, linked: true, adminId: admin._id };
};

/**
 * Processes incoming Telegram webhook updates safely across both:
 * - `my_chat_member` updates for dynamic group discovery / removal detection.
 * - `message` updates for private `/start <token>` linking and group slash commands.
 */
export const processWebhookUpdate = async (update) => {
  if (update?.my_chat_member) {
    return handleMyChatMemberUpdate(update.my_chat_member);
  }

  const message = update?.message;
  const chat = message?.chat;

  if (!chat?.id) {
    return { handled: false, reason: "Ignored update without chat context" };
  }

  if (chat.type === "private") {
    return handlePrivateChatCommand(message);
  }

  if (TELEGRAM_GROUP_CHAT_TYPES.includes(chat.type)) {
    return handleGroupMessageCommand(message);
  }

  return { handled: false, reason: "Ignored unsupported chat type" };
};

/**
 * Lists dynamically registered Telegram groups for authenticated Super Admin review.
 */
export const listTelegramGroupsForSuperAdmin = async ({ status = "all" } = {}) => {
  const filter = {};
  if (["pending", "active", "disabled", "removed"].includes(status)) {
    filter.status = status;
  }

  const groups = await TelegramGroup.find(filter).sort({ createdAt: -1 });
  return {
    items: groups.map(sanitizeTelegramGroupForClient),
  };
};

/**
 * Allows an authenticated MUKTIVA Super Admin to approve (`active`), disable,
 * or mark `removed` a dynamically discovered Telegram group.
 */
export const updateTelegramGroupStatusBySuperAdmin = async ({
  groupId,
  status,
  notificationsEnabled,
  actorUserId,
}) => {
  if (!isStrictObjectId(groupId)) {
    const err = new Error("Invalid Telegram group ID.");
    err.statusCode = 400;
    err.errorCode = "INVALID_ID";
    throw err;
  }

  const group = await TelegramGroup.findById(groupId);
  if (!group) {
    const err = new Error("Telegram group registration not found.");
    err.statusCode = 404;
    err.errorCode = "NOT_FOUND";
    throw err;
  }

  const previousStatus = group.status;
  const now = new Date();
  const nextNotificationsEnabled =
    status === "active"
      ? typeof notificationsEnabled === "boolean"
        ? notificationsEnabled
        : true
      : false;

  const updateFields = {
    status,
    notificationsEnabled: nextNotificationsEnabled,
  };

  if (status === "active") {
    updateFields.approvedBy = actorUserId;
    updateFields.approvedAt = now;
    updateFields.lastVerifiedAt = now;
    updateFields.removedAt = null;
  } else if (status === "removed") {
    updateFields.removedAt = now;
  }

  const updated = await TelegramGroup.findByIdAndUpdate(
    group._id,
    { $set: updateFields },
    { new: true }
  );

  return {
    previousStatus,
    group: sanitizeTelegramGroupForClient(updated || group),
  };
};

/**
 * Returns sanitized Super Admin diagnostics covering Telegram bot config status
 * (without exposing secrets), discovered group status counts, and recent
 * group delivery attempt summaries (without exposing customer PII).
 */
export const getTelegramGroupsDiagnosticsForSuperAdmin = async () => {
  const { botUsername, groupChatIdConfigured, groupChatIdInvalid } =
    getTelegramConfig();

  const [groups, recentDeliveries, deliveryAggregates] = await Promise.all([
    TelegramGroup.find({}).sort({ createdAt: -1 }),
    TelegramGroupNotification.find({})
      .sort({ createdAt: -1 })
      .limit(20)
      .select(
        "_id enquiryId referenceId telegramGroupId deliverySource status errorMessage isPermanentFailure attempts sentAt createdAt"
      ),
    TelegramGroupNotification.aggregate([
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 },
        },
      },
    ]),
  ]);

  const groupSummary = {
    total: groups.length,
    active: 0,
    activeEnabled: 0,
    pending: 0,
    disabled: 0,
    removed: 0,
  };

  for (const grp of groups) {
    if (grp.status === "active") {
      groupSummary.active += 1;
      if (grp.notificationsEnabled) groupSummary.activeEnabled += 1;
    } else if (grp.status === "pending") {
      groupSummary.pending += 1;
    } else if (grp.status === "disabled") {
      groupSummary.disabled += 1;
    } else if (grp.status === "removed") {
      groupSummary.removed += 1;
    }
  }

  const deliverySummary = {
    total: 0,
    sent: 0,
    failed: 0,
    pending: 0,
  };

  for (const entry of deliveryAggregates || []) {
    const count = Number(entry?.count) || 0;
    deliverySummary.total += count;
    if (entry?._id === "sent") deliverySummary.sent = count;
    else if (entry?._id === "failed") deliverySummary.failed = count;
    else if (entry?._id === "pending") deliverySummary.pending = count;
  }

  return {
    config: {
      botConfigured: isTelegramConfigured(),
      webhookSecretConfigured: isWebhookSecretConfigured(),
      staticGroupConfigured: Boolean(groupChatIdConfigured),
      staticGroupInvalid: Boolean(groupChatIdInvalid),
      botUsername: botUsername || null,
      expectedAllowedUpdates: [...TELEGRAM_ALLOWED_UPDATES],
    },
    groups: {
      summary: groupSummary,
      items: groups.map(sanitizeTelegramGroupForClient),
    },
    deliveries: {
      summary: deliverySummary,
      recent: recentDeliveries.map((item) => ({
        id: item._id,
        referenceId: item.referenceId,
        telegramGroupId: item.telegramGroupId || null,
        deliverySource: item.deliverySource || "dynamic_group",
        status: item.status,
        errorMessage: item.errorMessage || null,
        isPermanentFailure: Boolean(item.isPermanentFailure),
        attempts: item.attempts || 0,
        sentAt: item.sentAt || null,
        createdAt: item.createdAt || null,
      })),
    },
  };
};
