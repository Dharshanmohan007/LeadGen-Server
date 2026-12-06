import { z } from "zod";
import logger, { isProductionRuntime, syncLogLevelFromEnv } from "../utils/logger.js";

const PLACEHOLDER_FRAGMENTS = [
  "your_username",
  "your_password",
  "your_cluster",
  "changeme",
  "replace_me",
  "example_secret",
  "test_secret",
];

const WEAK_SECRETS = new Set([
  "secret",
  "test",
  "dev",
  "development",
  "password",
  "123456",
  "changeme",
  "default",
]);

const containsPlaceholder = (value) => {
  const lower = String(value || "").toLowerCase();
  return PLACEHOLDER_FRAGMENTS.some((fragment) => lower.includes(fragment));
};

const splitCsvOrigins = (raw) =>
  String(raw || "")
    .split(",")
    .map((item) => item.trim().replace(/\/+$/, ""))
    .filter(Boolean);

const isValidHttpOrigin = (origin) => {
  if (!origin || origin.includes("*")) return false;
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      Boolean(parsed.host) &&
      parsed.pathname === "/" &&
      !parsed.search &&
      !parsed.hash
    );
  } catch {
    return false;
  }
};

const baseEnvSchema = z.object({
  NODE_ENV: z
    .enum(["development", "production", "test"], {
      error: "NODE_ENV must be one of: development, production, or test.",
    })
    .optional(),
  PORT: z
    .string()
    .trim()
    .optional()
    .refine(
      (val) => {
        if (!val) return true;
        const num = Number(val);
        return Number.isInteger(num) && num >= 1 && num <= 65535;
      },
      { message: "PORT must be an integer between 1 and 65535." }
    ),
  LOG_LEVEL: z
    .enum(["error", "warn", "info", "debug", "silent"], {
      error: "LOG_LEVEL must be one of: error, warn, info, debug, or silent.",
    })
    .optional(),
  COOKIE_SAME_SITE: z
    .enum(["lax", "strict", "none"], {
      error: "COOKIE_SAME_SITE must be one of: lax, strict, or none.",
    })
    .optional(),
  TRUST_PROXY: z
    .string()
    .trim()
    .optional()
    .refine(
      (val) => {
        if (!val) return true;
        const normalized = val.toLowerCase();
        if (normalized === "false" || normalized === "0") return true;
        const num = Number(val);
        return Number.isInteger(num) && num >= 1 && num <= 5;
      },
      {
        message:
          'TRUST_PROXY must be "false", "0", or an integer hop count between 1 and 5 (never "true").',
      }
    ),
});

/**
 * Validates required and optional backend environment variables without ever
 * exposing secret values in error messages or logs.
 */
export const validateEnv = (env = process.env) => {
  syncLogLevelFromEnv();

  const errors = [];
  const warnings = [];
  const isProd = isProductionRuntime();
  const isTest = env.NODE_ENV === "test";

  const baseResult = baseEnvSchema.safeParse(env);
  if (!baseResult.success) {
    baseResult.error.issues.forEach((issue) => {
      errors.push(`${issue.path.join(".") || "ENV"}: ${issue.message}`);
    });
  }

  if (env.VERCEL === "1" && env.NODE_ENV === "test") {
    errors.push("NODE_ENV cannot be set to 'test' in a Vercel deployment.");
  } else if (env.VERCEL === "1" && env.NODE_ENV !== "production") {
    warnings.push(
      "NODE_ENV is not set to 'production' on Vercel; set NODE_ENV=production in Vercel Environment Variables."
    );
  }

  // MONGODB_URI validation
  const mongoUri = env.MONGODB_URI?.trim() || "";
  if (!mongoUri) {
    if (!isTest) {
      errors.push("MONGODB_URI is required and cannot be empty.");
    }
  } else if (
    !/^mongodb(\+srv)?:\/\/\S+$/i.test(mongoUri) ||
    containsPlaceholder(mongoUri)
  ) {
    errors.push(
      "MONGODB_URI must be a valid mongodb:// or mongodb+srv:// connection string without placeholder values."
    );
  }

  // CORS / Frontend origin validation
  const originVars = ["CLIENT_URL", "FRONTEND_URL", "ALLOWED_ORIGINS"];
  const allConfiguredOrigins = [];

  for (const varName of originVars) {
    const rawVal = env[varName]?.trim();
    if (!rawVal) continue;
    const entries = splitCsvOrigins(rawVal);
    for (const entry of entries) {
      if (!isValidHttpOrigin(entry)) {
        errors.push(
          `${varName} contains an invalid origin entry (must be http(s)://host without paths or wildcards).`
        );
      } else {
        allConfiguredOrigins.push(entry);
      }
    }
  }

  if (isProd) {
    const hasHttpsOrigin = allConfiguredOrigins.some((o) =>
      o.startsWith("https://")
    );
    const hasLocalOrigin = allConfiguredOrigins.some((o) =>
      /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(o)
    );
    if (hasLocalOrigin) {
      warnings.push(
        "Localhost origins configured in production CORS environment variables are ignored in production mode."
      );
    }
    if (!env.CLIENT_URL?.trim() && !env.ALLOWED_ORIGINS?.trim()) {
      warnings.push(
        "CLIENT_URL is not explicitly set in production environment variables."
      );
    } else if (allConfiguredOrigins.length > 0 && !hasHttpsOrigin) {
      errors.push(
        "Production CORS configuration must include at least one https:// origin."
      );
    }
  }

  // Telegram credentials validation (optional feature; validate format if configured)
  const botToken = env.TELEGRAM_BOT_TOKEN?.trim() || "";
  const botUsername = env.TELEGRAM_BOT_USERNAME?.trim() || "";
  const webhookSecret = env.TELEGRAM_WEBHOOK_SECRET?.trim() || "";
  const groupChatId = env.TELEGRAM_GROUP_CHAT_ID?.trim() || "";
  const validGroupChatId = /^-[1-9]\d{0,31}$/.test(groupChatId);
  const hasAnyTelegram = Boolean(botToken || botUsername || webhookSecret || groupChatId);

  if (botToken) {
    if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(botToken) || containsPlaceholder(botToken)) {
      errors.push("TELEGRAM_BOT_TOKEN does not match expected Telegram Bot token format.");
    }
  }

  if (webhookSecret) {
    if (
      webhookSecret.length < 16 ||
      WEAK_SECRETS.has(webhookSecret.toLowerCase()) ||
      containsPlaceholder(webhookSecret)
    ) {
      errors.push(
        "TELEGRAM_WEBHOOK_SECRET must be a strong secret of at least 16 characters."
      );
    }
  }

  if (groupChatId && !validGroupChatId) {
    warnings.push(
      "TELEGRAM_GROUP_CHAT_ID is invalid (must be a negative numeric Telegram group chat ID); static group delivery will be skipped."
    );
  }

  if (hasAnyTelegram && (!botToken || !botUsername || !webhookSecret)) {
    const missingTelegram = [];
    if (!botToken) missingTelegram.push("TELEGRAM_BOT_TOKEN");
    if (!botUsername) missingTelegram.push("TELEGRAM_BOT_USERNAME");
    if (!webhookSecret) missingTelegram.push("TELEGRAM_WEBHOOK_SECRET");
    warnings.push(
      `Telegram configuration is partial (missing: ${missingTelegram.join(", ")}).`
    );
  }

  // SMTP credentials validation (optional feature; validate format if configured)
  const smtpHost = env.SMTP_HOST?.trim() || "";
  const smtpPort = env.SMTP_PORT?.trim() || "";
  if (smtpHost) {
    if (containsPlaceholder(smtpHost)) {
      errors.push("SMTP_HOST cannot use a placeholder value.");
    }
    if (smtpPort) {
      const portNum = Number(smtpPort);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        errors.push("SMTP_PORT must be an integer between 1 and 65535.");
      }
    }
    if (!env.SMTP_USER?.trim() || !env.SMTP_PASS?.trim() || !env.EMAIL_FROM?.trim()) {
      warnings.push(
        "SMTP_HOST is set, but SMTP_USER, SMTP_PASS, or EMAIL_FROM is missing."
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    summary: {
      nodeEnv: env.NODE_ENV || (env.VERCEL === "1" ? "production" : "development"),
      port: Number(env.PORT || 5000),
      isProduction: isProd,
      configuredOriginCount: allConfiguredOrigins.length,
      telegramConfigured: Boolean(botToken && botUsername && webhookSecret),
      staticTelegramGroupConfigured: Boolean(botToken && validGroupChatId),
      smtpConfigured: Boolean(smtpHost),
    },
  };
};

/**
 * Validates environment configuration on server startup, logging safe diagnostics
 * (never printing secret values) and stopping startup when critical config fails.
 */
export const assertValidEnv = (env = process.env) => {
  const result = validateEnv(env);

  result.warnings.forEach((warning) => {
    logger.warn({ warning }, "Environment configuration warning");
  });

  if (!result.valid) {
    logger.error(
      { validationErrors: result.errors },
      "Environment validation failed; refusing to start server"
    );
    const err = new Error(
      `Environment configuration invalid: ${result.errors.join(" | ")}`
    );
    err.code = "ENV_VALIDATION_FAILED";
    err.validationErrors = result.errors;
    throw err;
  }

  return result;
};
