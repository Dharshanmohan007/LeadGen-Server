/**
 * Centralized Telegram Bot API and dashboard URL configuration.
 *
 * All values are read dynamically via getter functions so ES Module import
 * order (before dotenv.config() runs in server.js) never leaves config empty.
 * Secrets such as TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET stay strictly
 * on the backend and are never exposed to the React client.
 */

const TELEGRAM_API_BASE = "https://api.telegram.org";
const DEFAULT_FRONTEND_ORIGIN = "http://localhost:5173";
const TELEGRAM_GROUP_CHAT_ID_REGEX = /^-[1-9]\d{0,31}$/;

export const TELEGRAM_ALLOWED_UPDATES = Object.freeze([
  "message",
  "my_chat_member",
]);

/**
 * Validates and normalizes an external/dashboard http(s) URL for safe use in
 * notifications, rejecting non-HTTP schemes, embedded credentials, and HTML characters.
 */
export const sanitizeDashboardUrl = (rawUrl, fallbackUrl = `${DEFAULT_FRONTEND_ORIGIN}/dsa/dashboard`) => {
  const candidates = [rawUrl, fallbackUrl, `${DEFAULT_FRONTEND_ORIGIN}/dsa/dashboard`];

  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (!trimmed || /[<>"'\s]/.test(trimmed)) continue;

    try {
      const parsed = new URL(trimmed);
      if (
        (parsed.protocol === "https:" || parsed.protocol === "http:") &&
        parsed.host &&
        !parsed.username &&
        !parsed.password
      ) {
        return parsed.toString().replace(/\/+$/, "");
      }
    } catch {
      // Try next fallback candidate
    }
  }

  return `${DEFAULT_FRONTEND_ORIGIN}/dsa/dashboard`;
};

const resolveSafeFrontendBaseUrl = (rawOriginList) => {
  if (typeof rawOriginList !== "string") return DEFAULT_FRONTEND_ORIGIN;

  const entries = rawOriginList
    .split(",")
    .map((entry) => entry.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  const validOrigins = [];
  for (const entry of entries) {
    if (/[<>"'\s]/.test(entry)) continue;
    try {
      const parsed = new URL(entry);
      if (
        (parsed.protocol === "https:" || parsed.protocol === "http:") &&
        parsed.host &&
        !parsed.username &&
        !parsed.password
      ) {
        validOrigins.push({
          origin: parsed.origin,
          isPublicHttps:
            parsed.protocol === "https:" &&
            !/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(parsed.hostname),
        });
      }
    } catch {
      // Skip invalid entries
    }
  }

  const preferredPublicHttps = validOrigins.find((item) => item.isPublicHttps);
  if (preferredPublicHttps) return preferredPublicHttps.origin;
  if (validOrigins.length > 0) return validOrigins[0].origin;

  return DEFAULT_FRONTEND_ORIGIN;
};

/**
 * Validates and normalizes `TELEGRAM_GROUP_CHAT_ID` from environment configuration.
 * Telegram groups and supergroups always use negative numeric chat IDs.
 * Never logs or echoes raw group IDs in error strings.
 */
export const resolveStaticGroupChatId = (
  rawGroupChatId = process.env.TELEGRAM_GROUP_CHAT_ID
) => {
  if (typeof rawGroupChatId !== "string") {
    return {
      groupChatId: "",
      groupChatIdConfigured: false,
      groupChatIdInvalid: false,
    };
  }

  const trimmed = rawGroupChatId.trim();
  if (!trimmed) {
    return {
      groupChatId: "",
      groupChatIdConfigured: false,
      groupChatIdInvalid: false,
    };
  }

  if (!TELEGRAM_GROUP_CHAT_ID_REGEX.test(trimmed)) {
    return {
      groupChatId: "",
      groupChatIdConfigured: false,
      groupChatIdInvalid: true,
    };
  }

  return {
    groupChatId: trimmed,
    groupChatIdConfigured: true,
    groupChatIdInvalid: false,
  };
};

export const getTelegramConfig = () => {
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || "";
  const botUsername = process.env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "") || "";
  const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim() || "";
  const { groupChatId, groupChatIdConfigured, groupChatIdInvalid } =
    resolveStaticGroupChatId(process.env.TELEGRAM_GROUP_CHAT_ID);
  const frontendUrl = resolveSafeFrontendBaseUrl(
    process.env.FRONTEND_URL || process.env.CLIENT_URL || DEFAULT_FRONTEND_ORIGIN
  );

  const dsaFallback = `${frontendUrl}/dsa/dashboard`;
  const adminFallback = `${frontendUrl}/super-admin/dashboard`;

  const dsaDashboardUrl = sanitizeDashboardUrl(
    process.env.DSA_DASHBOARD_URL,
    dsaFallback
  );
  const adminDashboardUrl = sanitizeDashboardUrl(
    process.env.ADMIN_DASHBOARD_URL,
    adminFallback
  );

  return {
    botToken,
    botUsername,
    webhookSecret,
    groupChatId,
    groupChatIdConfigured,
    groupChatIdInvalid,
    frontendUrl,
    dsaDashboardUrl,
    adminDashboardUrl,
    apiBaseUrl: botToken ? `${TELEGRAM_API_BASE}/bot${botToken}` : "",
  };
};

export const isTelegramConfigured = () => {
  const { botToken, botUsername } = getTelegramConfig();
  return Boolean(botToken && botUsername);
};

export const isTelegramSendConfigured = () => {
  const { botToken } = getTelegramConfig();
  return Boolean(botToken);
};

export const isStaticGroupConfigured = () => {
  const { botToken, groupChatIdConfigured } = getTelegramConfig();
  return Boolean(botToken && groupChatIdConfigured);
};

export const isWebhookSecretConfigured = () => {
  const { webhookSecret } = getTelegramConfig();
  return Boolean(webhookSecret);
};

/**
 * Resolves the exact frontend dashboard URL for the recipient's role so
 * DSA Admins go to /dsa/dashboard and Super Admins go to /super-admin/dashboard.
 */
export const getDashboardUrlForRole = (role) => {
  const { dsaDashboardUrl, adminDashboardUrl } = getTelegramConfig();
  if (role === "dsa") {
    return dsaDashboardUrl;
  }
  return adminDashboardUrl;
};

let warningLogged = false;

/**
 * Logs a clear, secret-free startup/runtime warning if Telegram credentials
 * are not configured yet, without crashing the server.
 */
export const warnIfTelegramUnconfigured = () => {
  if (warningLogged) return;
  const { botToken, botUsername, webhookSecret } = getTelegramConfig();

  const missing = [];
  if (!botToken) missing.push("TELEGRAM_BOT_TOKEN");
  if (!botUsername) missing.push("TELEGRAM_BOT_USERNAME");
  if (!webhookSecret) missing.push("TELEGRAM_WEBHOOK_SECRET");

  if (missing.length > 0) {
    warningLogged = true;
    console.warn(
      `[Telegram] Configuration incomplete (missing: ${missing.join(", ")}). Notifications and webhook linking are paused until configured.`
    );
  }
};
