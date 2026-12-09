import crypto from "node:crypto";
import { hashSessionToken } from "../../middleware/auth.middleware.js";
import Customer from "../../models/customer.model.js";
import OtpVerification from "../../models/otpVerification.model.js";
import Session from "../../models/session.model.js";
import logger from "../../utils/logger.js";
import { recordAuditEvent } from "../audit/audit.service.js";

export const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes strict validity
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds cooldown
export const MAX_OTP_RESENDS = 3;
export const MAX_OTP_ATTEMPTS = 5;
export const CUSTOMER_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

let customSmsSenderForTest = null;

export const setSmsSenderForTest = (sender) => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("SMS test sender can only be configured when NODE_ENV=test.");
  }
  customSmsSenderForTest = sender;
};

const isProductionDeployment = () =>
  process.env.NODE_ENV === "production" || process.env.VERCEL === "1";

const getOtpHmacSecret = () =>
  process.env.OTP_HMAC_SECRET?.trim() ||
  process.env.SESSION_SECRET?.trim() ||
  "muktiva-ephemeral-dev-otp-hmac-key";

export const hashOtpCode = (otp, salt) =>
  crypto
    .createHmac("sha256", getOtpHmacSecret())
    .update(`${String(salt)}:${String(otp)}`)
    .digest("hex");

const verifyOtpHashSafe = (candidateOtp, salt, expectedHash) => {
  const actualBuf = Buffer.from(hashOtpCode(candidateOtp, salt), "hex");
  const expectedBuf = Buffer.from(String(expectedHash || ""), "hex");
  if (actualBuf.length === 0 || actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
};

export const maskMobileNumber = (mobile = "") => {
  const digits = String(mobile).trim();
  if (digits.length !== 10) return "******";
  return `${digits.slice(0, 2)}XXXX${digits.slice(6)}`;
};

export const getOtpProviderConfigStatus = (env = process.env) => {
  if (customSmsSenderForTest) {
    return { configured: true, provider: "webhook", isDevMode: false };
  }

  const provider = env.OTP_PROVIDER?.trim().toLowerCase() || "none";
  const webhookUrl = env.OTP_SMS_WEBHOOK_URL?.trim() || "";
  const apiKey = env.OTP_SMS_API_KEY?.trim() || "";

  if (provider === "webhook" && webhookUrl.startsWith("https://") && apiKey) {
    return { configured: true, provider: "webhook", isDevMode: false };
  }

  const allowDevStub =
    !isProductionDeployment() &&
    env.NODE_ENV === "development" &&
    env.OTP_DEV_MODE?.trim().toLowerCase() === "true" &&
    /^\d{6}$/.test(env.OTP_DEV_TEST_CODE?.trim() || "");

  return {
    configured: allowDevStub,
    provider: allowDevStub ? "development_stub" : "none",
    isDevMode: allowDevStub,
  };
};

const generateNumericOtp = () =>
  String(crypto.randomInt(100000, 1000000)).padStart(6, "0");

const dispatchOtpViaConfiguredProvider = async ({ mobile, otp, purpose }) => {
  if (customSmsSenderForTest) {
    return customSmsSenderForTest({ mobile, otp, purpose });
  }

  const cfg = getOtpProviderConfigStatus();
  if (!cfg.configured) {
    const configErr = new Error(
      "SMS OTP provider is not configured on this server. Configure OTP_PROVIDER and SMS credentials before verifying customer numbers."
    );
    configErr.statusCode = 503;
    configErr.errorCode = "OTP_PROVIDER_NOT_CONFIGURED";
    configErr.expose = true;
    throw configErr;
  }

  if (cfg.isDevMode) {
    // Controlled development mode never logs or returns OTP codes and is blocked in production.
    return { delivered: true, provider: "development_stub" };
  }

  const res = await fetch(process.env.OTP_SMS_WEBHOOK_URL.trim(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.OTP_SMS_API_KEY.trim()}`,
    },
    body: JSON.stringify({
      mobile,
      message: `Your MUKTIVA verification code is ${otp}. Valid for 5 minutes. Do not share this OTP with anyone.`,
      purpose,
    }),
  });

  if (!res.ok) {
    const providerErr = new Error(
      "Unable to send OTP via SMS provider right now. Please try again shortly."
    );
    providerErr.statusCode = 502;
    providerErr.errorCode = "SMS_PROVIDER_ERROR";
    providerErr.expose = true;
    throw providerErr;
  }

  return { delivered: true, provider: "webhook" };
};

export const sanitizeCustomerForClient = (customer) => ({
  id: String(customer._id),
  role: "customer",
  mobile: customer.mobile,
  mobileMasked: maskMobileNumber(customer.mobile),
  mobileVerified: Boolean(customer.mobileVerifiedAt),
  name: customer.name || "",
  email: customer.email || "",
  city: customer.city || "",
  pincode: customer.pincode || "",
  lastLoginAt: customer.lastLoginAt || null,
});

/**
 * Generates, hashes, rate/cooldown-checks, and dispatches a time-limited OTP.
 * Never logs or returns the OTP value.
 */
export const sendCustomerOtp = async ({
  mobile,
  purpose = "customer_login",
  requestContext = {},
}) => {
  const cfg = getOtpProviderConfigStatus();
  if (!cfg.configured) {
    await recordAuditEvent({
      eventType: "customer.otp_sent",
      category: "auth",
      actorRole: "anonymous",
      action: "customer_otp_send",
      outcome: "failure",
      requestContext,
      metadata: {
        providerConfigured: false,
        errorCode: "OTP_PROVIDER_NOT_CONFIGURED",
      },
    });
    const configErr = new Error(
      "SMS OTP delivery is not configured on this server. Real SMS verification requires an approved SMS provider."
    );
    configErr.statusCode = 503;
    configErr.errorCode = "OTP_PROVIDER_NOT_CONFIGURED";
    configErr.expose = true;
    throw configErr;
  }

  const now = new Date();
  const latestActive = await OtpVerification.findOne({
    mobile,
    purpose,
    verifiedAt: null,
    invalidatedAt: null,
    expiresAt: { $gt: now },
  }).sort({ createdAt: -1 });

  let resendCount = 0;
  if (latestActive) {
    const msSinceLast = now.getTime() - new Date(latestActive.lastSentAt).getTime();
    if (msSinceLast < OTP_RESEND_COOLDOWN_MS) {
      const waitSeconds = Math.ceil((OTP_RESEND_COOLDOWN_MS - msSinceLast) / 1000);
      const cooldownErr = new Error(
        `Please wait ${waitSeconds} seconds before requesting another OTP.`
      );
      cooldownErr.statusCode = 429;
      cooldownErr.errorCode = "OTP_RESEND_COOLDOWN";
      cooldownErr.retryAfterSeconds = waitSeconds;
      cooldownErr.expose = true;
      throw cooldownErr;
    }

    resendCount = Number(latestActive.resendCount || 0) + 1;
    if (resendCount > MAX_OTP_RESENDS) {
      const resendLimitErr = new Error(
        "Maximum OTP resend limit reached for this verification window. Please try again after 5 minutes."
      );
      resendLimitErr.statusCode = 429;
      resendLimitErr.errorCode = "OTP_RESEND_LIMIT";
      resendLimitErr.expose = true;
      throw resendLimitErr;
    }

    latestActive.invalidatedAt = now;
    await latestActive.save();
  }

  const otp = cfg.isDevMode
    ? process.env.OTP_DEV_TEST_CODE.trim()
    : generateNumericOtp();

  // Dispatch through configured provider BEFORE persisting as active
  const delivery = await dispatchOtpViaConfiguredProvider({
    mobile,
    otp,
    purpose,
  });

  const salt = crypto.randomBytes(16).toString("hex");
  const otpHash = hashOtpCode(otp, salt);
  const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

  await OtpVerification.create({
    mobile,
    purpose,
    otpHash,
    otpSalt: salt,
    expiresAt,
    attempts: 0,
    resendCount,
    lastSentAt: now,
    provider: delivery?.provider || cfg.provider,
  });

  await recordAuditEvent({
    eventType: "customer.otp_sent",
    category: "auth",
    actorRole: "anonymous",
    action: "customer_otp_send",
    outcome: "success",
    requestContext,
    metadata: {
      providerConfigured: true,
      channel: delivery?.provider || cfg.provider,
    },
  });

  logger.info(
    {
      component: "customer-otp",
      event: "otp_dispatched",
      provider: delivery?.provider || cfg.provider,
      requestId: requestContext.requestId || null,
    },
    "Customer verification OTP dispatched"
  );

  return {
    mobileMasked: maskMobileNumber(mobile),
    expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
    resendCooldownSeconds: Math.floor(OTP_RESEND_COOLDOWN_MS / 1000),
    remainingResends: Math.max(MAX_OTP_RESENDS - resendCount, 0),
    deliveryMode: cfg.isDevMode ? "development_stub" : "sms_provider",
  };
};

/**
 * Verifies a 6-digit OTP on the backend, enforces attempt limits, creates/updates
 * the verified `Customer` profile, and issues a MongoDB-backed HttpOnly session.
 */
export const verifyCustomerOtp = async ({
  mobile,
  otp,
  purpose = "customer_login",
  userAgent = "",
  requestContext = {},
}) => {
  const now = new Date();
  const challenge = await OtpVerification.findOne({
    mobile,
    purpose,
    verifiedAt: null,
    invalidatedAt: null,
    expiresAt: { $gt: now },
  }).sort({ createdAt: -1 });

  if (!challenge) {
    await recordAuditEvent({
      eventType: "customer.otp_failed",
      category: "auth",
      actorRole: "anonymous",
      action: "customer_otp_verify",
      outcome: "failure",
      requestContext,
      metadata: { reason: "otp_missing_or_expired", errorCode: "OTP_EXPIRED" },
    });
    const expiredErr = new Error(
      "OTP is invalid or has expired. Please request a new OTP."
    );
    expiredErr.statusCode = 400;
    expiredErr.errorCode = "OTP_EXPIRED";
    throw expiredErr;
  }

  if (challenge.attempts >= MAX_OTP_ATTEMPTS) {
    challenge.invalidatedAt = now;
    await challenge.save();
    const lockErr = new Error(
      "Too many incorrect OTP attempts. Please request a fresh OTP."
    );
    lockErr.statusCode = 429;
    lockErr.errorCode = "OTP_MAX_ATTEMPTS";
    throw lockErr;
  }

  const isValid = verifyOtpHashSafe(otp, challenge.otpSalt, challenge.otpHash);
  if (!isValid) {
    challenge.attempts += 1;
    if (challenge.attempts >= MAX_OTP_ATTEMPTS) {
      challenge.invalidatedAt = now;
    }
    await challenge.save();

    await recordAuditEvent({
      eventType: "customer.otp_failed",
      category: "auth",
      actorRole: "anonymous",
      action: "customer_otp_verify",
      outcome: "failure",
      requestContext,
      metadata: {
        reason: "invalid_otp_code",
        errorCode:
          challenge.attempts >= MAX_OTP_ATTEMPTS
            ? "OTP_MAX_ATTEMPTS"
            : "INVALID_OTP",
      },
    });

    const invalidErr = new Error(
      challenge.attempts >= MAX_OTP_ATTEMPTS
        ? "Maximum verification attempts exceeded. Please request a new OTP."
        : `Incorrect OTP. ${MAX_OTP_ATTEMPTS - challenge.attempts} attempt(s) remaining.`
    );
    invalidErr.statusCode =
      challenge.attempts >= MAX_OTP_ATTEMPTS ? 429 : 400;
    invalidErr.errorCode =
      challenge.attempts >= MAX_OTP_ATTEMPTS
        ? "OTP_MAX_ATTEMPTS"
        : "INVALID_OTP";
    throw invalidErr;
  }

  challenge.verifiedAt = now;
  await challenge.save();

  let customer = await Customer.findOne({ mobile });
  if (!customer) {
    customer = await Customer.create({
      mobile,
      mobileVerifiedAt: now,
      lastLoginAt: now,
      status: "active",
    });
  } else {
    if (customer.status !== "active") {
      const blockedErr = new Error(
        "Your profile cannot be accessed right now. Please contact support."
      );
      blockedErr.statusCode = 403;
      blockedErr.errorCode = "ACCOUNT_INACTIVE";
      throw blockedErr;
    }
    customer.mobileVerifiedAt = customer.mobileVerifiedAt || now;
    customer.lastLoginAt = now;
    await customer.save();
  }

  const rawSessionToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashSessionToken(rawSessionToken);
  const expiresAt = new Date(now.getTime() + CUSTOMER_SESSION_TTL_MS);

  await Session.create({
    tokenHash,
    userId: null,
    customerId: customer._id,
    role: "customer",
    rememberMe: false,
    userAgent: String(userAgent || "").slice(0, 256),
    expiresAt,
  });

  await recordAuditEvent({
    eventType: "customer.otp_verified",
    category: "auth",
    actorUserId: customer._id,
    actorRole: "customer",
    targetUserId: customer._id,
    action: "customer_otp_verify",
    outcome: "success",
    requestContext,
    metadata: { portal: "customer" },
  });

  return {
    customer: sanitizeCustomerForClient(customer),
    rawSessionToken,
    expiresAt,
    ttlMs: CUSTOMER_SESSION_TTL_MS,
  };
};

export const logoutCustomerSession = async (rawToken, requestContext = {}) => {
  if (!rawToken) return;
  const tokenHash = hashSessionToken(rawToken);
  const existing = await Session.findOne({ tokenHash, role: "customer" });
  await Session.deleteOne({ tokenHash, role: "customer" });

  await recordAuditEvent({
    eventType: "customer.logout",
    category: "auth",
    actorUserId: existing?.customerId || null,
    actorRole: existing ? "customer" : "anonymous",
    targetUserId: existing?.customerId || null,
    action: "customer_logout",
    outcome: "success",
    requestContext,
    metadata: { hadActiveSession: Boolean(existing) },
  });
};
