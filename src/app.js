import express from "express";
import cors from "cors";
import helmet from "helmet";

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

// Trust upstream reverse proxies (Vercel / load balancers) for accurate req.ip and HTTPS cookies
app.set("trust proxy", 1);

// Check Telegram env configuration after synchronous dotenv.config() runs in server.js
setImmediate(() => warnIfTelegramUnconfigured());

// Security headers
app.use(helmet());

// CORS configuration (read CLIENT_URL dynamically per request because ESM imports
// evaluate app.js before server.js executes dotenv.config())
app.use(
  cors({
    origin(requestOrigin, callback) {
      const allowedOrigins = (process.env.CLIENT_URL || "")
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean);

      if (!requestOrigin || allowedOrigins.includes(requestOrigin)) {
        return callback(null, true);
      }

      const corsError = new Error(`Origin ${requestOrigin} is not allowed by CORS.`);
      corsError.statusCode = 403;
      return callback(corsError);
    },
    credentials: true,
  })
);

// Parse incoming JSON
app.use(express.json({ limit: "10kb" }));

// Parse URL-encoded data
app.use(express.urlencoded({ extended: true }));

// Health check API
app.get("/api/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "LoanFlow API is running",
    environment: process.env.NODE_ENV,
  });
});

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
