import mongoose from "mongoose";
import app from "../src/app.js";
import connectDB from "../src/config/db.js";

/**
 * Vercel Serverless Function entrypoint wrapping the Express application.
 * Ensures MongoDB Atlas is connected cleanly via cached connection reuse
 * before dispatching API requests while keeping /api/health lightweight.
 */
export default async function handler(req, res) {
  const url = req.url || "/";
  const isHealthCheck = url === "/api/health" || url.startsWith("/api/health?");

  if (!isHealthCheck && mongoose.connection.readyState !== 1) {
    try {
      await connectDB();
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: "Database connection unavailable. Verify MONGODB_URI and Atlas network access.",
      });
    }
  }

  return app(req, res);
}
