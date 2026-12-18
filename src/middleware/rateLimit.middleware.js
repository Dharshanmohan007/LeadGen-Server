import rateLimit, { ipKeyGenerator, MemoryStore } from "express-rate-limit";
import logger, { redactSensitiveText } from "../utils/logger.js";

const ONE_MINUTE_MS = 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * ONE_MINUTE_MS;
const ONE_HOUR_MS = 60 * ONE_MINUTE_MS;

/**
 * Policy catalog for all rate-limited endpoint categories.
 * Exported for documentation, configuration consistency, and automated tests.
 */
export const RATE_LIMIT_POLICIES = Object.freeze({
  authLogin: {
    identifier: "auth-login",
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 20,
    keyType: "ip",
    message:
      "Too many sign-in attempts from this IP address. Please wait 15 minutes and try again.",
  },
  authSignup: {
    identifier: "auth-signup",
    windowMs: ONE_HOUR_MS,
    limit: 10,
    keyType: "ip",
    message:
      "Too many DSA registration attempts from this IP address. Please wait before trying again.",
  },
  authPasswordRecovery: {
    identifier: "auth-password-recovery",
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 8,
    keyType: "ip",
    message:
      "Too many password reset requests from this IP address. Please wait 15 minutes and try again.",
  },
  authChangePassword: {
    identifier: "auth-change-password",
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 10,
    keyType: "userOrIp",
    message:
      "Too many password change attempts. Please wait 15 minutes before trying again.",
  },
  authSession: {
    identifier: "auth-session",
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 120,
    keyType: "ip",
    message:
      "Too many session requests from this IP address. Please slow down and try again shortly.",
  },
  publicEnquiry: {
    identifier: "public-enquiry",
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 15,
    keyType: "ip",
    message:
      "Too many enquiry submissions from this IP address. Please wait a few minutes before trying again.",
  },
  dsaPortal: {
    identifier: "dsa-portal",
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 200,
    keyType: "userOrIp",
    message:
      "Too many DSA portal requests in a short period. Please wait a moment before continuing.",
  },
  superAdminPortal: {
    identifier: "super-admin-portal",
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 100,
    keyType: "userOrIp",
    message:
      "Too many Super Admin requests in a short period. Please wait a moment before continuing.",
  },
  telegramLink: {
    identifier: "telegram-link",
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 15,
    keyType: "userOrIp",
    message:
      "Too many Telegram linking requests. Please wait a few minutes and try again.",
  },
  telegramAdmin: {
    identifier: "telegram-admin",
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 40,
    keyType: "userOrIp",
    message:
      "Too many Telegram settings requests. Please wait a few minutes and try again.",
  },
  telegramWebhook: {
    identifier: "telegram-webhook",
    windowMs: ONE_MINUTE_MS,
    limit: 120,
    keyType: "ip",
    message: "Too many Telegram webhook requests.",
  },
  unauthAccessGuard: {
    identifier: "unauth-access-guard",
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 60,
    keyType: "ip",
    message:
      "Too many unauthorized requests from this IP address. Please sign in and try again later.",
  },
  otpSend: {
    identifier: "customer-otp-send",
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 30,
    keyType: "ip",
    message:
      "Too many OTP requests from this IP address. Please wait 15 minutes before requesting another code.",
  },
  otpVerify: {
    identifier: "customer-otp-verify",
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 60,
    keyType: "ip",
    message:
      "Too many OTP verification attempts from this IP address. Please wait 15 minutes and try again.",
  },
  customerPortal: {
    identifier: "customer-portal",
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 120,
    keyType: "customerOrIp",
    message:
      "Too many application requests in a short period. Please wait a moment and try again.",
  },
  documentUpload: {
    identifier: "customer-document-upload",
    windowMs: FIFTEEN_MINUTES_MS,
    limit: 30,
    keyType: "customerOrIp",
    message:
      "Too many document upload attempts in a short period. Please wait a few minutes and try again.",
  },
});

const registeredStores = [];

const expressRateLimitLogger = {
  warn(error, msg) {
    logger.warn(
      {
        component: "rate-limiter",
        errMessage: redactSensitiveText(error?.message || error),
      },
      msg || "Rate limiter warning"
    );
  },
  error(error, msg) {
    logger.error(
      {
        component: "rate-limiter",
        errMessage: redactSensitiveText(error?.message || error),
      },
      msg || "Rate limiter error"
    );
  },
};

const ipOnlyKeyGenerator = (req) => {
  const clientIp = req.ip || req.socket?.remoteAddress || "127.0.0.1";
  return `ip:${ipKeyGenerator(clientIp)}`;
};

const userOrIpKeyGenerator = (req) => {
  const userId = req.user?._id || req.user?.id || req.customer?._id || req.customer?.id;
  if (userId) {
    return `user:${String(userId)}`;
  }
  const clientIp = req.ip || req.socket?.remoteAddress || "127.0.0.1";
  return `ip:${ipKeyGenerator(clientIp)}`;
};

/**
 * Reusable factory built on `express-rate-limit`.
 *
 * Uses per-limiter `MemoryStore` instances by default (zero external cost/dependencies),
 * accepts a custom `store` for future distributed stores (e.g., Redis/MongoDB),
 * sets Draft-8 `RateLimit` / `RateLimit-Policy` headers, and delegates 429 errors
 * into Express's centralized `errorHandler` for uniform JSON responses and Pino logging.
 */
export const createApiRateLimiter = ({
  identifier,
  windowMs,
  limit,
  message,
  keyType = "ip",
  skipSuccessfulRequests = false,
  requestWasSuccessful,
  store,
}) => {
  const activeStore = store || new MemoryStore();
  if (!store) {
    registeredStores.push(activeStore);
  }

  return rateLimit({
    windowMs,
    limit,
    identifier,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    store: activeStore,
    logger: expressRateLimitLogger,
    skipSuccessfulRequests,
    ...(requestWasSuccessful ? { requestWasSuccessful } : {}),
    keyGenerator:
      keyType === "userOrIp" || keyType === "customerOrIp"
        ? userOrIpKeyGenerator
        : ipOnlyKeyGenerator,
    skip: (req) => req.method === "OPTIONS",
    handler: (req, res, next, optionsUsed) => {
      const retryAfterHeader = res.getHeader("Retry-After");
      const parsedRetryAfter =
        retryAfterHeader !== undefined && retryAfterHeader !== ""
          ? Number(retryAfterHeader)
          : NaN;
      const retryAfterSeconds = Number.isFinite(parsedRetryAfter)
        ? parsedRetryAfter
        : Math.ceil((optionsUsed.windowMs || ONE_MINUTE_MS) / 1000);

      const rateLimitError = new Error(message);
      rateLimitError.statusCode = 429;
      rateLimitError.errorCode = "RATE_LIMITED";
      rateLimitError.expose = true;
      rateLimitError.rateLimitPolicy = identifier;
      rateLimitError.retryAfterSeconds = retryAfterSeconds;

      return next(rateLimitError);
    },
  });
};

export const loginLimiter = createApiRateLimiter(RATE_LIMIT_POLICIES.authLogin);
export const signupLimiter = createApiRateLimiter(
  RATE_LIMIT_POLICIES.authSignup
);
export const passwordRecoveryLimiter = createApiRateLimiter(
  RATE_LIMIT_POLICIES.authPasswordRecovery
);
export const changePasswordLimiter = createApiRateLimiter(
  RATE_LIMIT_POLICIES.authChangePassword
);
export const sessionEndpointLimiter = createApiRateLimiter(
  RATE_LIMIT_POLICIES.authSession
);
export const publicEnquiryLimiter = createApiRateLimiter(
  RATE_LIMIT_POLICIES.publicEnquiry
);
export const dsaPortalLimiter = createApiRateLimiter(
  RATE_LIMIT_POLICIES.dsaPortal
);
export const superAdminLimiter = createApiRateLimiter(
  RATE_LIMIT_POLICIES.superAdminPortal
);
export const telegramLinkLimiter = createApiRateLimiter(
  RATE_LIMIT_POLICIES.telegramLink
);
export const telegramAdminLimiter = createApiRateLimiter(
  RATE_LIMIT_POLICIES.telegramAdmin
);
export const telegramWebhookLimiter = createApiRateLimiter(
  RATE_LIMIT_POLICIES.telegramWebhook
);
export const otpSendLimiter = createApiRateLimiter(RATE_LIMIT_POLICIES.otpSend);
export const otpVerifyLimiter = createApiRateLimiter(
  RATE_LIMIT_POLICIES.otpVerify
);
export const customerPortalLimiter = createApiRateLimiter(
  RATE_LIMIT_POLICIES.customerPortal
);
export const documentUploadLimiter = createApiRateLimiter(
  RATE_LIMIT_POLICIES.documentUpload
);

/**
 * Pre-authentication flood guard mounted before `requireAuth` on protected
 * admin/portal endpoints. Only unauthorized/forbidden (`401`/`403`) attempts stay
 * counted; successful or non-auth responses decrement via `skipSuccessfulRequests`.
 */
export const protectedUnauthIpLimiter = createApiRateLimiter({
  ...RATE_LIMIT_POLICIES.unauthAccessGuard,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) =>
    res.statusCode !== 401 && res.statusCode !== 403,
});

/**
 * Resets all in-memory rate-limit counters during automated test isolation.
 */
export const resetRateLimiterStoresForTest = async () => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error(
      "resetRateLimiterStoresForTest can only be called when NODE_ENV=test."
    );
  }
  await Promise.all(
    registeredStores.map((store) =>
      typeof store.resetAll === "function" ? store.resetAll() : Promise.resolve()
    )
  );
};
