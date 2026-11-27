import express from "express";
import cors from "cors";
import helmet from "helmet";
import mongoose from "mongoose";

import connectDB from "./config/db.js";
import authRoutes from "./modules/auth/auth.routes.js";
import dsaRoutes from "./modules/dsa/dsa.routes.js";
import enquiryRoutes from "./modules/enquiry/enquiry.routes.js";
import superAdminRoutes from "./modules/super-admin/superAdmin.routes.js";
import telegramRoutes from "./modules/telegram/telegram.routes.js";
import { warnIfTelegramUnconfigured } from "./config/telegram.config.js";
import {
  notFound,
  errorHandler,
} from "./middleware/error.middleware.js";

const app = express();

const DB_STATE_LABELS = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

const normalizeOrigin = (origin) =>
  typeof origin === "string" ? origin.trim().replace(/\/+$/, "") : "";

const DEPLOYED_FRONTEND_ORIGINS = ["https://lead-generation-clinet.vercel.app"];

/**
 * Collects allowed CORS origins dynamically per request so ESM import order
 * (before dotenv.config() runs in server.js) never misses env vars, and supports
 * comma-separated origins across CLIENT_URL, FRONTEND_URL, and ALLOWED_ORIGINS.
 */
export const getAllowedOrigins = () => {
  const configured = [
    process.env.CLIENT_URL,
    process.env.FRONTEND_URL,
    process.env.ALLOWED_ORIGINS,
  ]
    .filter(Boolean)
    .flatMap((entry) => String(entry).split(","))
    .map(normalizeOrigin)
    .filter(Boolean);

  if (
    configured.length === 0 &&
    process.env.NODE_ENV !== "production" &&
    process.env.VERCEL !== "1"
  ) {
    return [
      "http://localhost:5173",
      "http://127.0.0.1:5173",
      ...DEPLOYED_FRONTEND_ORIGINS,
    ];
  }

  return Array.from(new Set([...configured, ...DEPLOYED_FRONTEND_ORIGINS]));
};

const corsOptions = {
  origin(requestOrigin, callback) {
    if (!requestOrigin) {
      return callback(null, true);
    }

    const normalizedRequestOrigin = normalizeOrigin(requestOrigin);
    const allowedOrigins = getAllowedOrigins();

    if (allowedOrigins.includes(normalizedRequestOrigin)) {
      return callback(null, true);
    }

    const corsError = new Error(
      `Origin ${requestOrigin} is not allowed by CORS.`
    );
    corsError.statusCode = 403;
    return callback(corsError);
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
  optionsSuccessStatus: 204,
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
        ? "Database configuration missing: MONGODB_URI is not set on the server."
        : "Database connection unavailable. Verify MONGODB_URI and MongoDB Atlas Network Access."
    );
    dbError.statusCode = 503;
    dbError.cause = error;
    return next(dbError);
  }
};

// Trust upstream reverse proxies (Vercel / load balancers) for accurate req.ip and HTTPS cookies
app.set("trust proxy", 1);

// Check Telegram env configuration after synchronous dotenv.config() runs in server.js
setImmediate(() => warnIfTelegramUnconfigured());

// CORS must run before Helmet and route/DB middleware so preflight OPTIONS and
// error responses always carry the required Access-Control-Allow-* headers.
app.use(cors(corsOptions));

// Security headers (allow cross-origin API responses for separated frontend deployment)
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
);

// Parse incoming JSON
app.use(express.json({ limit: "10kb" }));

// Parse URL-encoded data
app.use(express.urlencoded({ extended: true }));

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

// Public customer enquiry submission routes
app.use("/api/enquiries", enquiryRoutes);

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
