import crypto from "node:crypto";
import Session from "../models/session.model.js";
import User from "../models/user.model.js";

export const SESSION_COOKIE_NAME = "muktiva_session";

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
 * `User` records. Rejects unauthenticated, expired, pending, or inactive users.
 */
export const requireAuth = async (req, res, next) => {
  try {
    // Allow unit tests to inject a mock user only when explicitly passed in req.user during test harness runs
    if (process.env.NODE_ENV === "test" && req.user && (req.user._id || req.user.id)) {
      if (req.user.status && req.user.status !== "active") {
        const err = new Error("Your admin account is not active.");
        err.statusCode = 403;
        return next(err);
      }
      return next();
    }

    const cookies = parseCookies(req.headers?.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];

    if (!rawToken) {
      const authError = new Error("Authentication required. Please sign in.");
      authError.statusCode = 401;
      return next(authError);
    }

    const tokenHash = hashSessionToken(rawToken);
    const session = await Session.findOne({
      tokenHash,
      expiresAt: { $gt: new Date() },
    });

    if (!session) {
      const expiredError = new Error(
        "Your session has expired or is invalid. Please sign in again."
      );
      expiredError.statusCode = 401;
      return next(expiredError);
    }

    const user = await User.findById(session.userId).select(
      "_id name email mobile city companyName role status approvedAt lastLoginAt createdAt telegram"
    );

    if (!user) {
      await Session.deleteOne({ _id: session._id });
      const missingUserError = new Error("Account no longer exists.");
      missingUserError.statusCode = 401;
      return next(missingUserError);
    }

    if (user.status !== "active") {
      const statusError = new Error(
        user.status === "pending"
          ? "Your account is awaiting Super Admin approval."
          : "Your account has been deactivated."
      );
      statusError.statusCode = 403;
      return next(statusError);
    }

    req.user = user;
    req.sessionId = session._id;
    return next();
  } catch (error) {
    return next(error);
  }
};

export const requireRole = (...allowedRoles) => {
  return (req, res, next) => {
    const role = req.user?.role;

    if (!role || !allowedRoles.includes(role)) {
      const forbiddenError = new Error(
        "Forbidden: your account role does not permit access to this resource."
      );
      forbiddenError.statusCode = 403;
      return next(forbiddenError);
    }

    return next();
  };
};
