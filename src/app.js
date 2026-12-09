import express from "express";
import mongoose from "mongoose";

import connectDB from "./config/db.js";
import { validateEnv } from "./config/env.js";
import authRoutes from "./modules/auth/auth.routes.js";
import customerRoutes from "./modules/customer/customer.routes.js";
import dsaRoutes from "./modules/dsa/dsa.routes.js";
import enquiryRoutes from "./modules/enquiry/enquiry.routes.js";
import superAdminRoutes from "./modules/super-admin/superAdmin.routes.js";
import telegramRoutes from "./modules/telegram/telegram.routes.js";
import { warnIfTelegramUnconfigured } from "./config/telegram.config.js";
import {
  notFound,
  errorHandler,
} from "./middleware/error.middleware.js";
import {
  additionalSecurityHeaders,
  configureHelmetMiddleware,
  createCorsMiddleware,
  csrfAndContentTypeProtection,
  getAllowedOrigins,
} from "./middleware/security.middleware.js";
import { attachRequestContext } from "./modules/audit/audit.service.js";

const app = express();

export { getAllowedOrigins };

const DB_STATE_LABELS = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

/**
 * Ensures MongoDB Atlas is connected before hitting DB-backed API routes,
 * while running AFTER CORS middleware so preflight OPTIONS never blocks on DB
 * and any DB outage returns a proper CORS-enabled JSON error response.
 */
const ensureDatabaseConnection = async (req, res, next) => {
  if (req.method === "OPTIONS") {
    return next();
  }

  if (process.env.NODE_ENV === "test" && !process.env.MONGODB_URI) {
    return next();
  }

  if (mongoose.connection.readyState === 1) {
    return next();
  }

  try {
    await connectDB();
    return next();
  } catch (error) {
    const dbError = new Error(
      error?.code === "DB_CONFIG_MISSING"
        ? "Server configuration error. Please contact support."
        : "Database connection unavailable. Please try again shortly."
    );
    dbError.statusCode = 503;
    dbError.errorCode = "DATABASE_UNAVAILABLE";
    dbError.expose = true;
    dbError.cause = error;
    return next(dbError);
  }
};

/**
 * Resolves Express `trust proxy` without ever allowing permissive `true`
 * (which would let clients spoof arbitrary X-Forwarded-For chains).
 * - On Vercel (`VERCEL=1`) or `NODE_ENV=production`: trusts 1 proxy hop by default.
 * - Directly hosted local dev / test: defaults to `false` unless `TRUST_PROXY` is configured.
 */
export const resolveTrustProxy = (env = process.env) => {
  const configured = env.TRUST_PROXY?.trim().toLowerCase();
  if (configured !== undefined && configured !== "") {
    if (configured === "false" || configured === "0") {
      return false;
    }
    const hops = Number(configured);
    if (Number.isInteger(hops) && hops >= 1 && hops <= 5) {
      return hops;
    }
    return 1;
  }

  if (env.VERCEL === "1" || env.NODE_ENV === "production") {
    return 1;
  }

  return false;
};

// Trust only the explicitly configured/platform proxy hops (never permissive `true`)
app.set("trust proxy", resolveTrustProxy());

// Check Telegram & environment configuration after synchronous dotenv.config() runs in server.js
setImmediate(() => {
  warnIfTelegramUnconfigured();
  if (process.env.VERCEL === "1") {
    validateEnv();
  }
});

// Assign correlation ID (`req.requestId` / `X-Request-Id`) across logs and audit trails
app.use(attachRequestContext);

// HTTP security headers (Helmet + Permissions-Policy + HTTPS-production-only HSTS)
// Applied before CORS so even preflight 204 and rejected 403 responses carry security headers.
app.use(configureHelmetMiddleware());
app.use(additionalSecurityHeaders);

// CORS must run before CSRF, route, and DB middleware so preflight OPTIONS and
// error responses carry the required Access-Control-Allow-* headers for allowed origins.
app.use(createCorsMiddleware());

// CSRF origin/referer and JSON Content-Type validation for state-changing API routes
app.use("/api", csrfAndContentTypeProtection);

// Parse incoming JSON
app.use(express.json({ limit: "10kb" }));

// Parse URL-encoded data with matching payload cap
app.use(express.urlencoded({ extended: true, limit: "10kb" }));

// Root probe route
app.get("/", (req, res) => {
  res.status(200).json({
    success: true,
    message: "MUKTIVA API server is running",
    health: "/api/health",
  });
});

// Health check API (non-blocking so uptime/CORS diagnostics stay fast)
app.get("/api/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "LoanFlow API is running",
    environment: process.env.NODE_ENV || "development",
    database: DB_STATE_LABELS[mongoose.connection.readyState] || "unknown",
  });
});

// Ensure MongoDB connection for all database-backed API routes
app.use("/api", ensureDatabaseConnection);

// Authentication routes (DSA & Super Admin login, signup, reset, session)
app.use("/api/auth", authRoutes);

// Public customer enquiry submission routes (legacy compatible)
app.use("/api/enquiries", enquiryRoutes);

// OTP-authenticated customer application, tracking, and document upload routes
app.use("/api/customer", customerRoutes);

// Protected DSA portal operations (dashboard, 3 enquiry modules, notifications, profile)
app.use("/api/dsa", dsaRoutes);

// Protected Super Admin approval foundation
app.use("/api/super-admin", superAdminRoutes);

// Telegram bot webhook and admin notification linking routes
app.use("/api/telegram", telegramRoutes);

// Handle unknown routes
app.use(notFound);

// Centralized error handler
app.use(errorHandler);

export default app;
