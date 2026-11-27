/**
 * Centralized Telegram Bot API and dashboard URL configuration.
 *
 * All values are read dynamically via getter functions so ES Module import
 * order (before dotenv.config() runs in server.js) never leaves config empty.
 * Secrets such as TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET stay strictly
 * on the backend and are never exposed to the React client.
 */

const TELEGRAM_API_BASE = "https://api.telegram.org";

export const getTelegramConfig = () => {
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || "";
  const botUsername = process.env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "") || "";
  const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim() || "";
  const frontendUrl = (
    process.env.FRONTEND_URL ||
    process.env.CLIENT_URL ||
    "http://localhost:5173"
  )
    .trim()
    .replace(/\/+$/, "");

  const dsaDashboardUrl =
    process.env.DSA_DASHBOARD_URL?.trim() || `${frontendUrl}/dsa/dashboard`;
  const adminDashboardUrl =
    process.env.ADMIN_DASHBOARD_URL?.trim() ||
    `${frontendUrl}/super-admin/dashboard`;

  return {
    botToken,
    botUsername,
    webhookSecret,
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
