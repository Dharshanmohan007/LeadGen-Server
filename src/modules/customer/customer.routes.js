import express from "express";
import { requireCustomerAuth } from "../../middleware/auth.middleware.js";
import {
  customerPortalLimiter,
  documentUploadLimiter,
  otpSendLimiter,
  otpVerifyLimiter,
  protectedUnauthIpLimiter,
  publicEnquiryLimiter,
  sessionEndpointLimiter,
} from "../../middleware/rateLimit.middleware.js";
import {
  validateBody,
  validateParams,
} from "../../middleware/validate.middleware.js";
import {
  completeDocumentUpload,
  fetchCustomerDraft,
  getApplicationDetail,
  getCustomerProfile,
  getDocumentDownloadLink,
  initDocumentUpload,
  listApplications,
  listNotifications,
  logoutCustomer,
  markNotificationRead,
  sendOtp,
  submitEnquiry,
  upsertCustomerDraft,
  verifyOtp,
} from "./customer.controller.js";
import {
  createCustomerEnquirySchema,
  customerApplicationParamSchema,
  customerDocumentParamSchema,
  customerNotificationParamSchema,
  saveDraftSchema,
  sendOtpSchema,
  uploadInitSchema,
  verifyOtpSchema,
} from "./customer.validator.js";

const router = express.Router();

// Public OTP challenge & verification endpoints (strictly rate-limited)
router.post(
  "/auth/otp/send",
  otpSendLimiter,
  validateBody(sendOtpSchema),
  sendOtp
);
router.post(
  "/auth/otp/verify",
  otpVerifyLimiter,
  validateBody(verifyOtpSchema),
  verifyOtp
);
router.post("/auth/logout", sessionEndpointLimiter, logoutCustomer);

// All subsequent customer endpoints require a verified HttpOnly customer session
router.use(
  protectedUnauthIpLimiter,
  requireCustomerAuth,
  customerPortalLimiter
);

router.get("/auth/me", getCustomerProfile);

router.get("/draft", fetchCustomerDraft);
router.put("/draft", validateBody(saveDraftSchema), upsertCustomerDraft);

router.post(
  "/enquiries",
  publicEnquiryLimiter,
  validateBody(createCustomerEnquirySchema),
  submitEnquiry
);

router.get("/applications", listApplications);
router.get(
  "/applications/:id",
  validateParams(customerApplicationParamSchema),
  getApplicationDetail
);

router.post(
  "/applications/:id/documents/upload-init",
  documentUploadLimiter,
  validateParams(customerApplicationParamSchema),
  validateBody(uploadInitSchema),
  initDocumentUpload
);

router.post(
  "/applications/:id/documents/:docId/complete",
  documentUploadLimiter,
  validateParams(customerDocumentParamSchema),
  completeDocumentUpload
);

router.get(
  "/applications/:id/documents/:docId/download-url",
  validateParams(customerDocumentParamSchema),
  getDocumentDownloadLink
);

router.get("/notifications", listNotifications);
router.patch(
  "/notifications/:id/read",
  validateParams(customerNotificationParamSchema),
  markNotificationRead
);

export default router;
