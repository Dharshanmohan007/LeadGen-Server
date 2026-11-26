import express from "express";
import rateLimit from "express-rate-limit";
import { validateBody } from "../../middleware/validate.middleware.js";
import { submitEnquiry } from "./enquiry.controller.js";
import { createEnquirySchema } from "./enquiry.validator.js";

const router = express.Router();

/**
 * Rate limiter protecting the public enquiry submission endpoint from spam or
 * automated flooding without blocking legitimate customers or normal testing.
 */
const enquirySubmissionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 20, // Max 20 enquiry submissions per IP per 15-minute window
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message:
      "Too many enquiry submissions from this IP address. Please wait a few minutes before trying again.",
  },
});

// Public endpoint: customers submit enquiries without logging in
router.post(
  "/",
  enquirySubmissionLimiter,
  validateBody(createEnquirySchema),
  submitEnquiry
);

export default router;
