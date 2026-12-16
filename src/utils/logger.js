import pino from "pino";

const VALID_LOG_LEVELS = new Set(["error", "warn", "info", "debug", "silent"]);

export const isProductionRuntime = (env = process.env) =>
  env?.NODE_ENV === "production" ||
  env?.VERCEL === "1" ||
  env?.VERCEL_ENV === "production" ||
  env?.VERCEL_ENV === "preview";

export const resolveLogLevel = () => {
  const configured = process.env.LOG_LEVEL?.trim().toLowerCase();
  if (configured && VALID_LOG_LEVELS.has(configured)) {
    return configured;
  }
  if (process.env.NODE_ENV === "test") {
    return "silent";
  }
  return "info";
};

/**
 * Redacts connection strings, bearer tokens, bot tokens, and long secrets from
 * arbitrary log strings before they reach stdout or error logs.
 */
export const redactSensitiveText = (input) => {
  if (input === undefined || input === null) return "";
  return String(input)
    .replace(/mongodb(\+srv)?:\/\/[^/\s@]+@/gi, "mongodb$1://[REDACTED]@")
    .replace(/bot[0-9]+:[A-Za-z0-9_-]+/gi, "bot[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/(muktiva_(?:customer_)?session=)[^;\s]+/gi, "$1[REDACTED]")
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, "[REDACTED_PAN]")
    .slice(0, 1000);
};

const SENSITIVE_META_KEYS = new Set([
  "password",
  "passwordhash",
  "currentpassword",
  "newpassword",
  "confirmpassword",
  "token",
  "rawtoken",
  "rawsessiontoken",
  "tokenhash",
  "authorization",
  "cookie",
  "cookies",
  "secret",
  "webhooksecret",
  "bottoken",
  "mongodb_uri",
  "telegram_bot_token",
  "telegram_webhook_secret",
  "telegram_group_chat_id",
  "groupchatid",
  "telegramchatid",
  "chatid",
  "smtp_pass",
  "mobile",
  "email",
  "income",
  "amount",
  "emi",
  "name",
  "pan",
  "aadhaar",
  "otp",
  "otpcode",
  "signedurl",
  "uploadurl",
  "downloadurl",
  "storagekey",
  "filecontent",
  "magicbyteshex",
]);

/**
 * Strips sensitive customer, credential, and secret fields from metadata objects.
 */
export const sanitizeLogMeta = (meta = {}) => {
  if (!meta || typeof meta !== "object") return {};
  const clean = {};

  for (const [key, value] of Object.entries(meta)) {
    if (SENSITIVE_META_KEYS.has(key.toLowerCase())) {
      clean[key] = "[REDACTED]";
      continue;
    }
    if (typeof value === "string") {
      clean[key] = redactSensitiveText(value);
    } else if (Array.isArray(value)) {
      clean[key] = value.slice(0, 20);
    } else if (value && typeof value === "object") {
      clean[key] = sanitizeLogMeta(value);
    } else {
      clean[key] = value;
    }
  }

  return clean;
};

const logger = pino({
  level: resolveLogLevel(),
  base: {
    service: "leadgen-server",
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: {
    level(label) {
      return { level: label };
    },
  },
  redact: {
    paths: [
      "password",
      "passwordHash",
      "currentPassword",
      "newPassword",
      "confirmPassword",
      "token",
      "rawSessionToken",
      "resetToken",
      "tokenHash",
      "authorization",
      "cookie",
      "cookies",
      "secret",
      "webhookSecret",
      "botToken",
      "MONGODB_URI",
      "TELEGRAM_BOT_TOKEN",
      "TELEGRAM_WEBHOOK_SECRET",
      "TELEGRAM_GROUP_CHAT_ID",
      "groupChatId",
      "telegramChatId",
      "chatId",
      "SMTP_PASS",
      "*.password",
      "*.passwordHash",
      "*.token",
      "*.authorization",
      "*.cookie",
      "req.headers.authorization",
      "req.headers.cookie",
      "req.headers[\"x-telegram-bot-api-secret-token\"]",
      "headers.authorization",
      "headers.cookie",
      "body.password",
      "body.currentPassword",
      "body.newPassword",
      "body.confirmPassword",
      "body.token",
      "body.mobile",
      "body.email",
      "body.income",
      "body.amount",
      "body.name",
      "body.pan",
      "body.otp",
      "body.magicBytesHex",
      "*.otp",
      "*.pan",
      "*.signedUrl",
      "*.storageKey",
    ],
    censor: "[REDACTED]",
  },
});

export const syncLogLevelFromEnv = () => {
  logger.level = resolveLogLevel();
};

export default logger;