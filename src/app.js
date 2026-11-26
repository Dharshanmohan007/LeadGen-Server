import express from "express";
import cors from "cors";
import helmet from "helmet";

import {
  notFound,
  errorHandler,
} from "./middleware/error.middleware.js";

const app = express();

// Security headers
app.use(helmet());

// CORS configuration
app.use(
  cors({
    origin: process.env.CLIENT_URL,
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

// API routes will be registered here later.
// Example: app.use("/api/enquiries", enquiryRoutes);

// Handle unknown routes
app.use(notFound);

// Centralized error handler
app.use(errorHandler);

export default app;