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
  getDashboardRecentEnquiries,
  getDashboardStats,
  getEnquiryBySourceAndId,
  getNotifications,
  getProfile,
  getUnreadNotificationCount,
  listBankRejectedEnquiries,
  listCibilEnquiries,
  listWebsiteEnquiries,
  markAllNotificationsRead,
  markNotificationRead,
  patchEnquiryBySourceAndId,
  patchProfile,
} from "./dsa.controller.js";
import {
  dsaDashboardStatsQuerySchema,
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

// Three Independent Enquiry Sources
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

// Unified Enquiry Details / Update lookup across sources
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

export default router;
