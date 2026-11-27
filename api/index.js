import app from "../src/app.js";

/**
 * Vercel Serverless Function entrypoint wrapping the Express application.
 * CORS, health checks, and cached MongoDB connection initialization are handled
 * inside Express middleware so preflight OPTIONS and error responses preserve
 * proper CORS headers.
 */
export default function handler(req, res) {
  return app(req, res);
}
