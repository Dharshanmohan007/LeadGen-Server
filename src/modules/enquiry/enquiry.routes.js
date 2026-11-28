import express from "express";
import { publicEnquiryLimiter } from "../../middleware/rateLimit.middleware.js";
import { validateBody } from "../../middleware/validate.middleware.js";
import { submitEnquiry } from "./enquiry.controller.js";
import { createEnquirySchema } from "./enquiry.validator.js";

const router = express.Router();

// Public endpoint: customers submit enquiries without logging in
router.post(
  "/",
  publicEnquiryLimiter,
  validateBody(createEnquirySchema),
  submitEnquiry
);

export default router;
