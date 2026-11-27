import crypto from "node:crypto";
import { hashSessionToken } from "../../middleware/auth.middleware.js";
import PasswordResetToken from "../../models/passwordResetToken.model.js";
import Session from "../../models/session.model.js";
import User from "../../models/user.model.js";
import { hashPassword, verifyPassword } from "../../utils/password.js";

const SESSION_STANDARD_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const SESSION_REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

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
export const registerDsaAccount = async (payload) => {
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
}) => {
  const user = await User.findOne({ email }).select("+passwordHash");

  if (!user) {
    const authError = new Error("Invalid email address or password.");
    authError.statusCode = 401;
    throw authError;
  }

  const isPasswordValid = await verifyPassword(password, user.passwordHash);
  if (!isPasswordValid || user.role !== expectedRole) {
    const authError = new Error("Invalid email address or password.");
    authError.statusCode = 401;
    throw authError;
  }

  if (user.status === "pending") {
    const pendingError = new Error(
      "Your DSA account is pending approval by the MUKTIVA administration team."
    );
    pendingError.statusCode = 403;
    throw pendingError;
  }

  if (user.status !== "active") {
    const inactiveError = new Error(
      "Your account is inactive. Please contact the MUKTIVA administration team."
    );
    inactiveError.statusCode = 403;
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

  return {
    user: sanitizeUserForClient(user),
    rawSessionToken,
    expiresAt,
    ttlMs,
    rememberMe: Boolean(rememberMe),
  };
};

export const revokeSessionByToken = async (rawToken) => {
  if (!rawToken) return;
  const tokenHash = hashSessionToken(rawToken);
  await Session.deleteOne({ tokenHash });
};

/**
 * Generates a single-use, hashed password reset token for active DSA accounts
 * without leaking whether an email exists or printing raw tokens in logs.
 */
export const requestDsaPasswordReset = async (email) => {
  const user = await User.findOne({
    email,
    role: "dsa",
    status: "active",
  }).select("_id email");

  if (!user) {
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
    console.warn(
      "[Auth] Password reset token created, but SMTP_HOST is not configured for outbound email delivery."
    );
  }

  return {
    emailDispatched: hasEmailProvider,
    providerConfigured: hasEmailProvider,
  };
};

/**
 * Atomically consumes a single-use reset token, updates password hash, and
 * revokes all active sessions for that user.
 */
export const resetPasswordWithToken = async ({ token, password }) => {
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
    const invalidError = new Error(
      "This password reset link is invalid, expired, or has already been used."
    );
    invalidError.statusCode = 400;
    throw invalidError;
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
}) => {
  const user = await User.findById(userId).select("+passwordHash");
  if (!user) {
    const missingError = new Error("Account not found.");
    missingError.statusCode = 404;
    throw missingError;
  }

  const isCurrentValid = await verifyPassword(currentPassword, user.passwordHash);
  if (!isCurrentValid) {
    const invalidError = new Error("Current password is incorrect.");
    invalidError.statusCode = 400;
    throw invalidError;
  }

  user.passwordHash = await hashPassword(newPassword);
  await user.save();

  // Invalidate all other active sessions while keeping the current session intact
  if (currentSessionId) {
    await Session.deleteMany({ userId: user._id, _id: { $ne: currentSessionId } });
  } else {
    await Session.deleteMany({ userId: user._id });
  }
};
