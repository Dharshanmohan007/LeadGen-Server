import express from "express";
import { requireAuth, requireRole } from "../../middleware/auth.middleware.js";
import { validateBody } from "../../middleware/validate.middleware.js";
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
  updateDsaEnquirySchema,
  updateDsaProfileSchema,
} from "./dsa.validator.js";

const router = express.Router();

// Every DSA endpoint strictly requires an active authenticated DSA session
router.use(requireAuth, requireRole("dsa"));

// Profile
router.get("/profile", getProfile);
router.patch("/profile", validateBody(updateDsaProfileSchema), patchProfile);

// Dashboard
router.get("/dashboard/stats", getDashboardStats);
router.get("/dashboard/recent-enquiries", getDashboardRecentEnquiries);

// Notifications (scoped strictly to authenticated DSA)
router.get("/notifications", getNotifications);
router.get("/notifications/unread-count", getUnreadNotificationCount);
router.patch("/notifications/read-all", markAllNotificationsRead);
router.patch("/notifications/:id/read", markNotificationRead);

// Three Independent Enquiry Sources
router.get("/enquiries/website", listWebsiteEnquiries);
router.get("/enquiries/website/:id", getEnquiryBySourceAndId("website"));
router.patch(
  "/enquiries/website/:id",
  validateBody(updateDsaEnquirySchema),
  patchEnquiryBySourceAndId("website")
);

router.get("/enquiries/cibil", listCibilEnquiries);
router.get("/enquiries/cibil/:id", getEnquiryBySourceAndId("cibil"));
router.patch(
  "/enquiries/cibil/:id",
  validateBody(updateDsaEnquirySchema),
  patchEnquiryBySourceAndId("cibil")
);

router.get("/enquiries/bank-rejected", listBankRejectedEnquiries);
router.get(
  "/enquiries/bank-rejected/:id",
  getEnquiryBySourceAndId("bank_rejected")
);
router.patch(
  "/enquiries/bank-rejected/:id",
  validateBody(updateDsaEnquirySchema),
  patchEnquiryBySourceAndId("bank_rejected")
);

// Unified Enquiry Details / Update lookup across sources
router.get("/enquiries/:id", getEnquiryBySourceAndId(null));
router.patch(
  "/enquiries/:id",
  validateBody(updateDsaEnquirySchema),
  patchEnquiryBySourceAndId(null)
);

export default router;
