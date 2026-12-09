import crypto from "node:crypto";
import Customer from "../models/customer.model.js";
import Session from "../models/session.model.js";
import User from "../models/user.model.js";
import {
  extractRequestAuditContext,
  recordAuditEvent,
} from "../modules/audit/audit.service.js";

export const SESSION_COOKIE_NAME = "muktiva_session";
export const CUSTOMER_SESSION_COOKIE_NAME = "muktiva_customer_session";

export const hashSessionToken = (rawToken) =>
  crypto.createHash("sha256").update(String(rawToken)).digest("hex");

/**
 * Parses HTTP Cookie header safely without adding external cookie dependencies.
 */
export const parseCookies = (cookieHeader = "") => {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== "string") {
    return cookies;
  }

  cookieHeader.split(";").forEach((pair) => {
    const idx = pair.indexOf("=");
    if (idx === -1) return;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  });

  return cookies;
};

/**
 * Verifies the HttpOnly session cookie against MongoDB `Session` and active
 * `User` records. Rejects unauthenticated, expired, role-mismatched, pending,
 * or inactive users across all environments (including tests and Vercel).
 */
export const requireAuth = async (req, res, next) => {
  const requestContext = extractRequestAuditContext(req);
  try {
    const cookies = parseCookies(req.headers?.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];

    if (!rawToken) {
      await recordAuditEvent({
        eventType: "security.unauthorized_access",
        category: "security",
        actorRole: "anonymous",
        action: "unauthorized_access",
        outcome: "failure",
        requestContext,
        metadata: { errorCode: "AUTH_REQUIRED", reason: "missing_cookie" },
      });
      const authError = new Error("Authentication required. Please sign in.");
      authError.statusCode = 401;
      authError.errorCode = "AUTH_REQUIRED";
      return next(authError);
    }

    const tokenHash = hashSessionToken(rawToken);
    const session = await Session.findOne({ tokenHash });

    if (!session || session.expiresAt <= new Date()) {
      if (session) {
        await Session.deleteOne({ _id: session._id });
        await recordAuditEvent({
          eventType: "auth.session_expired",
          category: "auth",
          actorUserId: session.userId,
          actorRole: session.role || "unknown",
          targetUserId: session.userId,
          action: "session_expired",
          outcome: "failure",
          requestContext,
          metadata: { errorCode: "SESSION_EXPIRED", reason: "expired" },
        });
      } else {
        await recordAuditEvent({
          eventType: "security.unauthorized_access",
          category: "security",
          actorRole: "anonymous",
          action: "unauthorized_access",
          outcome: "failure",
          requestContext,
          metadata: { errorCode: "SESSION_EXPIRED", reason: "session_not_found" },
        });
      }
      const expiredError = new Error(
        "Your session has expired or is invalid. Please sign in again."
      );
      expiredError.statusCode = 401;
      expiredError.errorCode = "SESSION_EXPIRED";
      return next(expiredError);
    }

    const user = await User.findById(session.userId).select(
      "_id name email mobile city companyName role status approvedAt lastLoginAt createdAt telegram"
    );

    if (!user) {
      await Session.deleteOne({ _id: session._id });
      await recordAuditEvent({
        eventType: "security.unauthorized_access",
        category: "security",
        actorUserId: session.userId,
        actorRole: session.role || "unknown",
        targetUserId: session.userId,
        action: "session_user_missing",
        outcome: "failure",
        requestContext,
        metadata: { errorCode: "SESSION_INVALID", reason: "user_not_found" },
      });
      const missingUserError = new Error("Account no longer exists.");
      missingUserError.statusCode = 401;
      missingUserError.errorCode = "SESSION_INVALID";
      return next(missingUserError);
    }

    if (session.role !== user.role) {
      await Session.deleteOne({ _id: session._id });
      await recordAuditEvent({
        eventType: "auth.session_revoked",
        category: "auth",
        actorUserId: user._id,
        actorRole: user.role,
        targetUserId: user._id,
        action: "session_revoked",
        outcome: "failure",
        requestContext,
        metadata: {
          errorCode: "SESSION_ROLE_MISMATCH",
          reason: "role_mismatch",
        },
      });
      const mismatchError = new Error(
        "Session role mismatch detected. Please sign in again."
      );
      mismatchError.statusCode = 401;
      mismatchError.errorCode = "SESSION_ROLE_MISMATCH";
      return next(mismatchError);
    }

    if (user.status !== "active") {
      await Session.deleteMany({ userId: user._id });
      const statusCodeError =
        user.status === "pending" ? "ACCOUNT_PENDING" : "ACCOUNT_INACTIVE";
      await recordAuditEvent({
        eventType: "auth.session_revoked",
        category: "auth",
        actorUserId: user._id,
        actorRole: user.role,
        targetUserId: user._id,
        action: "session_revoked",
        outcome: "failure",
        requestContext,
        metadata: {
          errorCode: statusCodeError,
          reason: user.status,
          sessionsRevoked: true,
        },
      });
      const statusError = new Error(
        user.status === "pending"
          ? "Your account is awaiting Super Admin approval."
          : "Your account has been deactivated."
      );
      statusError.statusCode = 403;
      statusError.errorCode = statusCodeError;
      return next(statusError);
    }

    req.user = user;
    req.sessionId = session._id;
    return next();
  } catch (error) {
    return next(error);
  }
};

/**
 * Verifies the customer-specific HttpOnly session cookie (`muktiva_customer_session`)
 * established via mobile OTP authentication. Strictly isolated from admin `User`
 * accounts so customers can only access their own enquiries and document requests.
 */
export const requireCustomerAuth = async (req, res, next) => {
  const requestContext = extractRequestAuditContext(req);
  try {
    const cookies = parseCookies(req.headers?.cookie);
    const rawToken = cookies[CUSTOMER_SESSION_COOKIE_NAME];

    if (!rawToken) {
      await recordAuditEvent({
        eventType: "security.unauthorized_access",
        category: "security",
        actorRole: "anonymous",
        action: "customer_unauthorized_access",
        outcome: "failure",
        requestContext,
        metadata: { errorCode: "AUTH_REQUIRED", reason: "missing_customer_cookie" },
      });
      const authError = new Error(
        "Please verify your mobile number via OTP to continue."
      );
      authError.statusCode = 401;
      authError.errorCode = "AUTH_REQUIRED";
      return next(authError);
    }

    const tokenHash = hashSessionToken(rawToken);
    const session = await Session.findOne({ tokenHash });

    if (!session || session.expiresAt <= new Date()) {
      if (session) {
        await Session.deleteOne({ _id: session._id });
        await recordAuditEvent({
          eventType: "auth.session_expired",
          category: "auth",
          actorUserId: session.customerId || null,
          actorRole: "customer",
          targetUserId: session.customerId || null,
          action: "customer_session_expired",
          outcome: "failure",
          requestContext,
          metadata: { errorCode: "SESSION_EXPIRED", reason: "expired" },
        });
      }
      const expiredError = new Error(
        "Your mobile verification session has expired. Please verify your mobile number again."
      );
      expiredError.statusCode = 401;
      expiredError.errorCode = "SESSION_EXPIRED";
      return next(expiredError);
    }

    if (session.role !== "customer" || !session.customerId) {
      await Session.deleteOne({ _id: session._id });
      const mismatchError = new Error(
        "Session role mismatch detected. Please verify via OTP again."
      );
      mismatchError.statusCode = 401;
      mismatchError.errorCode = "SESSION_ROLE_MISMATCH";
      return next(mismatchError);
    }

    const customer = await Customer.findById(session.customerId).select(
      "_id mobile mobileVerifiedAt name email city pincode status lastLoginAt createdAt"
    );

    if (!customer) {
      await Session.deleteOne({ _id: session._id });
      const missingErr = new Error("Customer profile no longer exists.");
      missingErr.statusCode = 401;
      missingErr.errorCode = "SESSION_INVALID";
      return next(missingErr);
    }

    if (customer.status !== "active") {
      await Session.deleteMany({ customerId: customer._id, role: "customer" });
      const blockedErr = new Error(
        "Access for this customer profile is currently restricted. Please contact support."
      );
      blockedErr.statusCode = 403;
      blockedErr.errorCode = "ACCOUNT_INACTIVE";
      return next(blockedErr);
    }

    req.customer = customer;
    req.customerSessionId = session._id;
    return next();
  } catch (error) {
    return next(error);
  }
};

export const requireRole = (...allowedRoles) => {
  return (req, res, next) => {
    const role = req.user?.role;

    if (!role || !allowedRoles.includes(role)) {
      void recordAuditEvent({
        eventType: "security.forbidden_role_access",
        category: "security",
        actorUserId: req.user?._id || req.user?.id || null,
        actorRole: role || "anonymous",
        action: "forbidden_role_access",
        outcome: "failure",
        requestContext: extractRequestAuditContext(req),
        metadata: {
          errorCode: "FORBIDDEN_ROLE",
          attemptedRoles: allowedRoles,
        },
      });
      const forbiddenError = new Error(
        "Forbidden: your account role does not permit access to this resource."
      );
      forbiddenError.statusCode = 403;
      forbiddenError.errorCode = "FORBIDDEN_ROLE";
      return next(forbiddenError);
    }

    return next();
  };
};
