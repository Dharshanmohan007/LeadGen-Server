import express from "express";
import cors from "cors";
import helmet from "helmet";

import enquiryRoutes from "./modules/enquiry/enquiry.routes.js";
import {
  notFound,
  errorHandler,
} from "./middleware/error.middleware.js";

const app = express();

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

// Public customer enquiry submission routes
app.use("/api/enquiries", enquiryRoutes);

// Handle unknown routes
app.use(notFound);

// Centralized error handler
app.use(errorHandler);

export default app;
