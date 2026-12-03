import crypto from "node:crypto";
import {
  getTelegramConfig,
  isTelegramConfigured,
  isWebhookSecretConfigured,
} from "../../config/telegram.config.js";
import TelegramLinkToken from "../../models/telegramLinkToken.model.js";
import User from "../../models/user.model.js";

const LINK_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes
const TELEGRAM_REQUEST_TIMEOUT_MS = 10000;
const ELIGIBLE_ADMIN_ROLES = ["dsa", "super_admin"];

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
}) => {
  if (!isTelegramConfigured()) {
    return {
      ok: false,
      permanent: false,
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
      const lowerDesc = description.toLowerCase();

      // 403 (blocked/deactivated) and 400 chat-not-found errors cannot succeed on retry
      const isPermanent =
        response.status === 403 ||
        (response.status === 400 &&
          (lowerDesc.includes("chat not found") ||
            lowerDesc.includes("bot can't initiate conversation") ||
            lowerDesc.includes("user is deactivated")));

      return {
        ok: false,
        permanent: isPermanent,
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
    return {
      ok: false,
      permanent: false,
      statusCode: 0,
      errorMessage: sanitizeTelegramError(error?.message || "Network timeout"),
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
 * Processes incoming Telegram webhook updates safely.
 * Only private `/start <token>` commands carrying a valid, unexpired,
 * single-use token can bind a chat ID to an active admin record.
 */
export const processWebhookUpdate = async (update) => {
  const message = update?.message;
  const chat = message?.chat;
  const text = typeof message?.text === "string" ? message.text.trim() : "";

  if (!chat?.id || !text) {
    return { handled: false, reason: "Ignored non-text update" };
  }

  // Only allow private 1-on-1 chats with the bot (never group chats)
  if (chat.type !== "private") {
    return { handled: false, reason: "Ignored non-private chat" };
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
