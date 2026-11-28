import {
  parseCookies,
  SESSION_COOKIE_NAME,
} from "../../middleware/auth.middleware.js";
import { extractRequestAuditContext } from "../audit/audit.service.js";
import {
  changeAuthenticatedPassword,
  loginPortalUser,
  registerDsaAccount,
  requestDsaPasswordReset,
  resetPasswordWithToken,
  revokeSessionByToken,
  sanitizeUserForClient,
} from "./auth.service.js";

const getBaseSessionCookieOptions = (req) => {
  const forwardedProto = req?.get?.("x-forwarded-proto");
  const isHttps =
    Boolean(req?.secure) ||
    (typeof forwardedProto === "string" &&
      forwardedProto.split(",")[0].trim() === "https");
  const isCrossSiteHttps =
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL === "1" ||
    isHttps;

  const sameSite =
    process.env.COOKIE_SAME_SITE || (isCrossSiteHttps ? "none" : "lax");

  return {
    httpOnly: true,
    sameSite,
    // SameSite=None cookies require Secure=true in modern browsers
    secure: sameSite === "none" ? true : isCrossSiteHttps,
    path: "/",
  };
};

const buildSessionCookieOptions = ({ rememberMe, ttlMs, req }) => ({
  ...getBaseSessionCookieOptions(req),
  ...(rememberMe ? { maxAge: ttlMs } : {}),
});

const clearSessionCookie = (res, req) => {
  res.clearCookie(SESSION_COOKIE_NAME, getBaseSessionCookieOptions(req));
};

export const signupDsa = async (req, res) => {
  const user = await registerDsaAccount(
    req.validatedBody || req.body,
    extractRequestAuditContext(req)
  );

  return res.status(201).json({
    success: true,
    message:
      "Your DSA registration has been submitted successfully. Your account will be available after approval by the MUKTIVA administration team.",
    data: { user },
  });
};

export const loginDsa = async (req, res) => {
  const { email, password, rememberMe } = req.validatedBody || req.body;
  const result = await loginPortalUser({
    email,
    password,
    expectedRole: "dsa",
    rememberMe,
    userAgent: req.get("user-agent"),
    requestContext: extractRequestAuditContext(req),
  });

  res.cookie(
    SESSION_COOKIE_NAME,
    result.rawSessionToken,
    buildSessionCookieOptions({ ...result, req })
  );

  return res.status(200).json({
    success: true,
    message: "Signed in to the MUKTIVA DSA portal.",
    data: { user: result.user },
  });
};

export const loginSuperAdmin = async (req, res) => {
  const { email, password, rememberMe } = req.validatedBody || req.body;
  const result = await loginPortalUser({
    email,
    password,
    expectedRole: "super_admin",
    rememberMe,
    userAgent: req.get("user-agent"),
    requestContext: extractRequestAuditContext(req),
  });

  res.cookie(
    SESSION_COOKIE_NAME,
    result.rawSessionToken,
    buildSessionCookieOptions({ ...result, req })
  );

  return res.status(200).json({
    success: true,
    message: "Signed in to the MUKTIVA Super Admin portal.",
    data: { user: result.user },
  });
};

export const logout = async (req, res) => {
  const cookies = parseCookies(req.headers?.cookie);
  await revokeSessionByToken(
    cookies[SESSION_COOKIE_NAME],
    extractRequestAuditContext(req)
  );
  clearSessionCookie(res, req);

  return res.status(200).json({
    success: true,
    message: "Signed out successfully.",
  });
};

export const getCurrentUser = async (req, res) => {
  return res.status(200).json({
    success: true,
    data: {
      user: sanitizeUserForClient(req.user),
    },
  });
};

export const forgotPassword = async (req, res) => {
  const { email } = req.validatedBody || req.body;
  const resetResult = await requestDsaPasswordReset(
    email,
    extractRequestAuditContext(req)
  );

  // Always return a generic non-enumerating response so account existence is never exposed
  return res.status(200).json({
    success: true,
    message: resetResult.providerConfigured
      ? "If an active DSA account exists for that email address, a password reset link has been sent."
      : "Reset request recorded. Automated email delivery is not configured on this server yet; please contact your MUKTIVA Super Admin or configure SMTP settings.",
  });
};

export const resetPassword = async (req, res) => {
  const { token, password } = req.validatedBody || req.body;
  await resetPasswordWithToken({
    token,
    password,
    requestContext: extractRequestAuditContext(req),
  });

  clearSessionCookie(res, req);

  return res.status(200).json({
    success: true,
    message:
      "Your password has been reset successfully. You can now sign in with your new password.",
  });
};

export const changePassword = async (req, res) => {
  const { currentPassword, newPassword } = req.validatedBody || req.body;
  await changeAuthenticatedPassword({
    userId: req.user._id || req.user.id,
    currentSessionId: req.sessionId,
    currentPassword,
    newPassword,
    requestContext: extractRequestAuditContext(req),
  });

  return res.status(200).json({
    success: true,
    message:
      "Password updated successfully. Any other active sessions have been signed out.",
  });
};
