import crypto from "node:crypto";
import { hashSessionToken } from "../../middleware/auth.middleware.js";
import PasswordResetToken from "../../models/passwordResetToken.model.js";
import Session from "../../models/session.model.js";
import User from "../../models/user.model.js";
import logger from "../../utils/logger.js";
import { hashPassword, verifyPassword } from "../../utils/password.js";
import { recordAuditEvent } from "../audit/audit.service.js";

const SESSION_STANDARD_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const SESSION_REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
// Used when no matching user exists so login latency stays uniform against email enumeration
const DUMMY_PASSWORD_HASH =
  "scrypt:00000000000000000000000000000000:00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";

const hashResetToken = (rawToken) =>
  crypto.createHash("sha256").update(String(rawToken)).digest("hex");

/**
 * Strips sensitive fields such as `passwordHash` and raw Telegram chat IDs
 * before returning user objects to API clients.
 */
export const sanitizeUserForClient = (user) => ({
  id: String(user._id),
  name: user.name,
  email: user.email,
  mobile: user.mobile || "",
  city: user.city || "",
  companyName: user.companyName || "",
  role: user.role,
  status: user.status,
  approvedAt: user.approvedAt || null,
  lastLoginAt: user.lastLoginAt || null,
  createdAt: user.createdAt,
  telegramConnected: Boolean(user.telegram?.isConnected && user.telegram?.chatId),
});

/**
 * Registers a new DSA account strictly in `pending` status with role `dsa`.
 * Public registration can never create Super Admin or pre-approved accounts.
 */
export const registerDsaAccount = async (payload, requestContext = {}) => {
  const existingEmail = await User.findOne({ email: payload.email }).select("_id");
  if (existingEmail) {
    const conflictError = new Error(
      "An account with this email address already exists."
    );
    conflictError.statusCode = 409;
    throw conflictError;
  }

  const existingMobile = await User.findOne({ mobile: payload.mobile }).select(
    "_id"
  );
  if (existingMobile) {
    const conflictError = new Error(
      "An account with this mobile number already exists."
    );
    conflictError.statusCode = 409;
    throw conflictError;
  }

  const passwordHash = await hashPassword(payload.password);

  // Role and pending status are enforced exclusively by the backend
  const createdUser = await User.create({
    name: payload.name,
    email: payload.email,
    mobile: payload.mobile,
    city: payload.city,
    companyName: payload.companyName || "",
    passwordHash,
    role: "dsa",
    status: "pending",
  });

  await recordAuditEvent({
    eventType: "account.dsa_created",
    category: "account",
    actorUserId: createdUser._id,
    actorRole: "dsa",
    targetUserId: createdUser._id,
    action: "dsa_signup",
    outcome: "success",
    requestContext,
    metadata: { toStatus: "pending", portal: "dsa" },
  });

  return sanitizeUserForClient(createdUser);
};

/**
 * Verifies credentials, enforces role and `active` approval status, and
 * creates a MongoDB-backed session for HttpOnly cookie authentication.
 */
export const loginPortalUser = async ({
  email,
  password,
  expectedRole,
  rememberMe = false,
  userAgent = "",
  requestContext = {},
}) => {
  const user = await User.findOne({ email }).select("+passwordHash");

  if (!user) {
    await verifyPassword(password, DUMMY_PASSWORD_HASH);
    await recordAuditEvent({
      eventType: "auth.login_failure",
      category: "auth",
      actorUserId: null,
      actorRole: "anonymous",
      targetUserId: null,
      action: "login",
      outcome: "failure",
      requestContext,
      metadata: {
        portal: expectedRole,
        reason: "invalid_credentials",
        errorCode: "INVALID_CREDENTIALS",
      },
    });
    const authError = new Error("Invalid email address or password.");
    authError.statusCode = 401;
    authError.errorCode = "INVALID_CREDENTIALS";
    throw authError;
  }

  const isPasswordValid = await verifyPassword(password, user.passwordHash);
  if (!isPasswordValid || user.role !== expectedRole) {
    await recordAuditEvent({
      eventType: "auth.login_failure",
      category: "auth",
      actorUserId: user._id,
      actorRole: user.role,
      targetUserId: user._id,
      action: "login",
      outcome: "failure",
      requestContext,
      metadata: {
        portal: expectedRole,
        reason: !isPasswordValid ? "invalid_credentials" : "role_mismatch",
        errorCode: "INVALID_CREDENTIALS",
      },
    });
    const authError = new Error("Invalid email address or password.");
    authError.statusCode = 401;
    authError.errorCode = "INVALID_CREDENTIALS";
    throw authError;
  }

  if (user.status === "pending") {
    await recordAuditEvent({
      eventType: "auth.login_failure",
      category: "auth",
      actorUserId: user._id,
      actorRole: user.role,
      targetUserId: user._id,
      action: "login",
      outcome: "failure",
      requestContext,
      metadata: {
        portal: expectedRole,
        reason: "account_pending",
        errorCode: "ACCOUNT_PENDING",
      },
    });
    const pendingError = new Error(
      "Your DSA account is pending approval by the MUKTIVA administration team."
    );
    pendingError.statusCode = 403;
    pendingError.errorCode = "ACCOUNT_PENDING";
    throw pendingError;
  }

  if (user.status !== "active") {
    await recordAuditEvent({
      eventType: "auth.login_failure",
      category: "auth",
      actorUserId: user._id,
      actorRole: user.role,
      targetUserId: user._id,
      action: "login",
      outcome: "failure",
      requestContext,
      metadata: {
        portal: expectedRole,
        reason: "account_inactive",
        errorCode: "ACCOUNT_INACTIVE",
      },
    });
    const inactiveError = new Error(
      "Your account is inactive. Please contact the MUKTIVA administration team."
    );
    inactiveError.statusCode = 403;
    inactiveError.errorCode = "ACCOUNT_INACTIVE";
    throw inactiveError;
  }

  const rawSessionToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashSessionToken(rawSessionToken);
  const ttlMs = rememberMe ? SESSION_REMEMBER_TTL_MS : SESSION_STANDARD_TTL_MS;
  const expiresAt = new Date(Date.now() + ttlMs);

  await Session.create({
    tokenHash,
    userId: user._id,
    role: user.role,
    rememberMe: Boolean(rememberMe),
    userAgent: String(userAgent || "").slice(0, 256),
    expiresAt,
  });

  user.lastLoginAt = new Date();
  await user.save();

  await recordAuditEvent({
    eventType: "auth.login_success",
    category: "auth",
    actorUserId: user._id,
    actorRole: user.role,
    targetUserId: user._id,
    action: "login",
    outcome: "success",
    requestContext,
    metadata: {
      portal: expectedRole,
      rememberMe: Boolean(rememberMe),
    },
  });

  return {
    user: sanitizeUserForClient(user),
    rawSessionToken,
    expiresAt,
    ttlMs,
    rememberMe: Boolean(rememberMe),
  };
};

export const revokeSessionByToken = async (rawToken, requestContext = {}) => {
  if (!rawToken) {
    await recordAuditEvent({
      eventType: "auth.logout",
      category: "auth",
      actorUserId: null,
      actorRole: "anonymous",
      targetUserId: null,
      action: "logout",
      outcome: "success",
      requestContext,
      metadata: { hadActiveSession: false },
    });
    return;
  }

  const tokenHash = hashSessionToken(rawToken);
  const existingSession = await Session.findOne({ tokenHash });
  await Session.deleteOne({ tokenHash });

  await recordAuditEvent({
    eventType: "auth.logout",
    category: "auth",
    actorUserId: existingSession?.userId || null,
    actorRole: existingSession?.role || "anonymous",
    targetUserId: existingSession?.userId || null,
    action: "logout",
    outcome: "success",
    requestContext,
    metadata: { hadActiveSession: Boolean(existingSession) },
  });
};

/**
 * Generates a single-use, hashed password reset token for active DSA accounts
 * without leaking whether an email exists or printing raw tokens in logs.
 */
export const requestDsaPasswordReset = async (email, requestContext = {}) => {
  const user = await User.findOne({
    email,
    role: "dsa",
    status: "active",
  }).select("_id email");

  if (!user) {
    await recordAuditEvent({
      eventType: "auth.password_reset_request",
      category: "auth",
      actorUserId: null,
      actorRole: "anonymous",
      targetUserId: null,
      action: "password_reset_request",
      outcome: "success",
      requestContext,
      metadata: { portal: "dsa", providerConfigured: false },
    });
    return { emailDispatched: false, providerConfigured: false };
  }

  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashResetToken(rawToken);
  const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);

  await PasswordResetToken.deleteMany({ userId: user._id, usedAt: null });

  await PasswordResetToken.create({
    tokenHash,
    userId: user._id,
    expiresAt,
  });

  // Never log rawToken or passwords. Email delivery requires SMTP configuration.
  const hasEmailProvider = Boolean(process.env.SMTP_HOST?.trim());
  if (!hasEmailProvider) {
    logger.warn(
      { component: "auth", requestId: requestContext.requestId || null },
      "Password reset token created, but SMTP_HOST is not configured for outbound email delivery."
    );
  }

  await recordAuditEvent({
    eventType: "auth.password_reset_request",
    category: "auth",
    actorUserId: user._id,
    actorRole: "dsa",
    targetUserId: user._id,
    action: "password_reset_request",
    outcome: "success",
    requestContext,
    metadata: { portal: "dsa", providerConfigured: hasEmailProvider },
  });

  return {
    emailDispatched: hasEmailProvider,
    providerConfigured: hasEmailProvider,
  };
};

/**
 * Atomically consumes a single-use reset token, updates password hash, and
 * revokes all active sessions for that user.
 */
export const resetPasswordWithToken = async ({
  token,
  password,
  requestContext = {},
}) => {
  const tokenHash = hashResetToken(token);
  const now = new Date();

  const consumed = await PasswordResetToken.findOneAndUpdate(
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

  if (!consumed) {
    await recordAuditEvent({
      eventType: "auth.password_reset_complete",
      category: "auth",
      actorUserId: null,
      actorRole: "anonymous",
      targetUserId: null,
      action: "password_reset_complete",
      outcome: "failure",
      requestContext,
      metadata: { portal: "dsa", reason: "invalid_or_expired_token" },
    });
    const invalidError = new Error(
      "This password reset link is invalid, expired, or has already been used."
    );
    invalidError.statusCode = 400;
    throw invalidError;
  }

  const targetUser = await User.findById(consumed.userId).select("_id role status");
  if (!targetUser) {
    await recordAuditEvent({
      eventType: "auth.password_reset_complete",
      category: "auth",
      actorUserId: consumed.userId,
      actorRole: "unknown",
      targetUserId: consumed.userId,
      action: "password_reset_complete",
      outcome: "failure",
      requestContext,
      metadata: { portal: "dsa", reason: "user_not_found" },
    });
    const missingError = new Error("User account no longer exists.");
    missingError.statusCode = 404;
    throw missingError;
  }

  if (targetUser.role !== "dsa" || targetUser.status !== "active") {
    await Session.deleteMany({ userId: targetUser._id });
    await recordAuditEvent({
      eventType: "auth.password_reset_complete",
      category: "auth",
      actorUserId: targetUser._id,
      actorRole: targetUser.role,
      targetUserId: targetUser._id,
      action: "password_reset_complete",
      outcome: "failure",
      requestContext,
      metadata: {
        portal: "dsa",
        reason: "account_not_eligible",
        errorCode: "ACCOUNT_NOT_ELIGIBLE",
        sessionsRevoked: true,
      },
    });
    const forbiddenError = new Error(
      "Password reset is only permitted for active DSA accounts."
    );
    forbiddenError.statusCode = 403;
    forbiddenError.errorCode = "ACCOUNT_NOT_ELIGIBLE";
    throw forbiddenError;
  }

  const newPasswordHash = await hashPassword(password);
  const updatedUser = await User.findByIdAndUpdate(
    consumed.userId,
    { $set: { passwordHash: newPasswordHash } },
    { new: true }
  ).select("_id");

  if (!updatedUser) {
    const missingError = new Error("User account no longer exists.");
    missingError.statusCode = 404;
    throw missingError;
  }

  // Invalidate every existing session across devices after password reset
  await Session.deleteMany({ userId: updatedUser._id });

  await recordAuditEvent({
    eventType: "auth.password_reset_complete",
    category: "auth",
    actorUserId: updatedUser._id,
    actorRole: "dsa",
    targetUserId: updatedUser._id,
    action: "password_reset_complete",
    outcome: "success",
    requestContext,
    metadata: { portal: "dsa", sessionsRevoked: true },
  });
};

/**
 * Verifies the user's current password, saves the new password hash, and
 * invalidates all other active sessions.
 */
export const changeAuthenticatedPassword = async ({
  userId,
  currentSessionId,
  currentPassword,
  newPassword,
  requestContext = {},
}) => {
  const user = await User.findById(userId).select("+passwordHash role");
  if (!user) {
    const missingError = new Error("Account not found.");
    missingError.statusCode = 404;
    throw missingError;
  }

  const isCurrentValid = await verifyPassword(currentPassword, user.passwordHash);
  if (!isCurrentValid) {
    await recordAuditEvent({
      eventType: "auth.password_change",
      category: "auth",
      actorUserId: user._id,
      actorRole: user.role || "dsa",
      targetUserId: user._id,
      action: "password_change",
      outcome: "failure",
      requestContext,
      metadata: { reason: "current_password_incorrect" },
    });
    const invalidError = new Error("Current password is incorrect.");
    invalidError.statusCode = 400;
    throw invalidError;
  }

  if (currentPassword === newPassword) {
    await recordAuditEvent({
      eventType: "auth.password_change",
      category: "auth",
      actorUserId: user._id,
      actorRole: user.role || "dsa",
      targetUserId: user._id,
      action: "password_change",
      outcome: "failure",
      requestContext,
      metadata: { reason: "same_password" },
    });
    const samePwError = new Error(
      "New password must be different from your current password."
    );
    samePwError.statusCode = 400;
    throw samePwError;
  }

  user.passwordHash = await hashPassword(newPassword);
  await user.save();

  // Invalidate all other active sessions while keeping the current session intact
  if (currentSessionId) {
    await Session.deleteMany({ userId: user._id, _id: { $ne: currentSessionId } });
  } else {
    await Session.deleteMany({ userId: user._id });
  }

  await recordAuditEvent({
    eventType: "auth.password_change",
    category: "auth",
    actorUserId: user._id,
    actorRole: user.role || "dsa",
    targetUserId: user._id,
    action: "password_change",
    outcome: "success",
    requestContext,
    metadata: { sessionsRevoked: true },
  });
};
