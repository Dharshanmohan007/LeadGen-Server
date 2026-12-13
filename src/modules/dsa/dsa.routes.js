import express from "express";
import { requireAuth, requireRole } from "../../middleware/auth.middleware.js";
import {
  dsaPortalLimiter,
  protectedUnauthIpLimiter,
} from "../../middleware/rateLimit.middleware.js";
import {
  validateBody,
  validateParams,
  validateQuery,
} from "../../middleware/validate.middleware.js";
import {
  createEnquiryDocumentRequestHandler,
  getAdminEnquiryDocumentDownloadHandler,
  deleteDeletedEnquiryPermanently,
  deleteEnquiryBySourceAndId,
  getDashboardRecentEnquiries,
  getDashboardStats,
  getEnquiryBySourceAndId,
  getNotifications,
  getProfile,
  getUnreadNotificationCount,
  listBankRejectedEnquiries,
  listCibilEnquiries,
  listDeletedEnquiriesHandler,
  listManualEnquiries,
  listEnquiryDocumentRequestsHandler,
  listWebsiteEnquiries,
  markAllNotificationsRead,
  markNotificationRead,
  patchEnquiryBySourceAndId,
  patchProfile,
  postManualEnquiry,
  postRecoverDeletedEnquiry,
  reviewEnquiryDocumentRequestHandler,
} from "./dsa.controller.js";
import {
  adminDocumentReviewParamSchema,
  createAdminDocumentRequestSchema,
  customerDocumentParamSchema,
  reviewAdminDocumentSchema,
} from "../customer/customer.validator.js";
import {
  createManualEnquirySchema,
  dsaDashboardStatsQuerySchema,
  dsaDeletedEnquiryListQuerySchema,
  dsaEnquiryDetailQuerySchema,
  dsaEnquiryIdParamSchema,
  dsaEnquiryListQuerySchema,
  dsaNotificationsQuerySchema,
  dsaObjectIdParamSchema,
  dsaRecentEnquiriesQuerySchema,
  updateDsaEnquirySchema,
  updateDsaProfileSchema,
} from "./dsa.validator.js";

const router = express.Router();

// Every DSA endpoint strictly requires an active authenticated DSA session
router.use(
  protectedUnauthIpLimiter,
  requireAuth,
  requireRole("dsa"),
  dsaPortalLimiter
);

// Profile
router.get("/profile", getProfile);
router.patch("/profile", validateBody(updateDsaProfileSchema), patchProfile);

// Dashboard
router.get(
  "/dashboard/stats",
  validateQuery(dsaDashboardStatsQuerySchema),
  getDashboardStats
);
router.get(
  "/dashboard/recent-enquiries",
  validateQuery(dsaRecentEnquiriesQuerySchema),
  getDashboardRecentEnquiries
);

// Notifications (scoped strictly to authenticated DSA)
router.get(
  "/notifications",
  validateQuery(dsaNotificationsQuerySchema),
  getNotifications
);
router.get("/notifications/unread-count", getUnreadNotificationCount);
router.patch("/notifications/read-all", markAllNotificationsRead);
router.patch(
  "/notifications/:id/read",
  validateParams(dsaObjectIdParamSchema),
  markNotificationRead
);

// Enquiry Sources (Website, CIBIL, Bank Rejected, Manual, and Deleted)
router.get(
  "/enquiries/website",
  validateQuery(dsaEnquiryListQuerySchema),
  listWebsiteEnquiries
);
router.get(
  "/enquiries/website/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  getEnquiryBySourceAndId("website")
);
router.patch(
  "/enquiries/website/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  validateBody(updateDsaEnquirySchema),
  patchEnquiryBySourceAndId("website")
);
router.delete(
  "/enquiries/website/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  deleteEnquiryBySourceAndId("website")
);

router.get(
  "/enquiries/cibil",
  validateQuery(dsaEnquiryListQuerySchema),
  listCibilEnquiries
);
router.get(
  "/enquiries/cibil/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  getEnquiryBySourceAndId("cibil")
);
router.patch(
  "/enquiries/cibil/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  validateBody(updateDsaEnquirySchema),
  patchEnquiryBySourceAndId("cibil")
);
router.delete(
  "/enquiries/cibil/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  deleteEnquiryBySourceAndId("cibil")
);

router.get(
  "/enquiries/bank-rejected",
  validateQuery(dsaEnquiryListQuerySchema),
  listBankRejectedEnquiries
);
router.get(
  "/enquiries/bank-rejected/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  getEnquiryBySourceAndId("bank_rejected")
);
router.patch(
  "/enquiries/bank-rejected/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  validateBody(updateDsaEnquirySchema),
  patchEnquiryBySourceAndId("bank_rejected")
);
router.delete(
  "/enquiries/bank-rejected/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  deleteEnquiryBySourceAndId("bank_rejected")
);

router.get(
  "/enquiries/manual",
  validateQuery(dsaEnquiryListQuerySchema),
  listManualEnquiries
);
router.post(
  "/enquiries/manual",
  validateBody(createManualEnquirySchema),
  postManualEnquiry
);
router.get(
  "/enquiries/manual/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  getEnquiryBySourceAndId("manual")
);
router.patch(
  "/enquiries/manual/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  validateBody(updateDsaEnquirySchema),
  patchEnquiryBySourceAndId("manual")
);
router.delete(
  "/enquiries/manual/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  deleteEnquiryBySourceAndId("manual")
);

router.get(
  "/enquiries/deleted",
  validateQuery(dsaDeletedEnquiryListQuerySchema),
  listDeletedEnquiriesHandler
);
router.get(
  "/enquiries/deleted/:id",
  validateParams(dsaEnquiryIdParamSchema),
  getEnquiryBySourceAndId("deleted")
);
router.post(
  "/enquiries/deleted/:id/recover",
  validateParams(dsaEnquiryIdParamSchema),
  postRecoverDeletedEnquiry
);
router.delete(
  "/enquiries/deleted/:id",
  validateParams(dsaEnquiryIdParamSchema),
  deleteDeletedEnquiryPermanently
);

// Unified Enquiry Details / Update / Soft-Delete lookup across active sources
router.get(
  "/enquiries/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  getEnquiryBySourceAndId(null)
);
router.patch(
  "/enquiries/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  validateBody(updateDsaEnquirySchema),
  patchEnquiryBySourceAndId(null)
);
router.delete(
  "/enquiries/:id",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  deleteEnquiryBySourceAndId(null)
);

// Post-review document request, review & signed download workflows
router.get(
  "/enquiries/:id/document-requests",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  listEnquiryDocumentRequestsHandler
);
router.post(
  "/enquiries/:id/document-requests",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  validateBody(createAdminDocumentRequestSchema),
  createEnquiryDocumentRequestHandler
);
router.patch(
  "/enquiries/:id/document-requests/:requestId/review",
  validateParams(adminDocumentReviewParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  validateBody(reviewAdminDocumentSchema),
  reviewEnquiryDocumentRequestHandler
);
router.get(
  "/enquiries/:id/documents/:docId/download-url",
  validateParams(customerDocumentParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  getAdminEnquiryDocumentDownloadHandler
);

export default router;
