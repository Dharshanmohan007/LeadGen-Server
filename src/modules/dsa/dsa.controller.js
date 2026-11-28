import { extractRequestAuditContext } from "../audit/audit.service.js";
import {
  getUnreadCountForAdmin,
  listPortalNotificationsForAdmin,
  markAllPortalNotificationsRead,
  markPortalNotificationRead,
} from "../notification/notification.service.js";
import {
  getDsaDashboardStats,
  getDsaProfile,
  getEnquiryDetail,
  getRecentDsaEnquiries,
  listEnquiriesBySource,
  updateDsaProfile,
  updateEnquiryByDsa,
} from "./dsa.service.js";

const getAuthUserId = (req) => req.user._id || req.user.id;

export const getProfile = async (req, res) => {
  const profile = await getDsaProfile(getAuthUserId(req));
  return res.status(200).json({ success: true, data: { user: profile } });
};

export const patchProfile = async (req, res) => {
  const updated = await updateDsaProfile(
    getAuthUserId(req),
    req.validatedBody || req.body,
    extractRequestAuditContext(req)
  );
  return res.status(200).json({
    success: true,
    message: "Profile updated successfully.",
    data: { user: updated },
  });
};

export const getDashboardStats = async (req, res) => {
  const query = req.validatedQuery || req.query;
  const stats = await getDsaDashboardStats(query.period);
  return res.status(200).json({ success: true, data: stats });
};

export const getDashboardRecentEnquiries = async (req, res) => {
  const query = req.validatedQuery || req.query;
  const items = await getRecentDsaEnquiries(query.limit);
  return res.status(200).json({ success: true, data: { items } });
};

export const listWebsiteEnquiries = async (req, res) => {
  const data = await listEnquiriesBySource({
    source: "website",
    query: req.validatedQuery || req.query,
  });
  return res.status(200).json({ success: true, data });
};

export const listCibilEnquiries = async (req, res) => {
  const data = await listEnquiriesBySource({
    source: "cibil",
    query: req.validatedQuery || req.query,
  });
  return res.status(200).json({ success: true, data });
};

export const listBankRejectedEnquiries = async (req, res) => {
  const data = await listEnquiriesBySource({
    source: "bank_rejected",
    query: req.validatedQuery || req.query,
  });
  return res.status(200).json({ success: true, data });
};

export const getEnquiryBySourceAndId = (source) => async (req, res) => {
  const params = req.validatedParams || req.params;
  const query = req.validatedQuery || req.query;
  const enquiry = await getEnquiryDetail({
    id: params.id,
    source: source || query.source,
  });
  return res.status(200).json({ success: true, data: { enquiry } });
};

export const patchEnquiryBySourceAndId = (source) => async (req, res) => {
  const params = req.validatedParams || req.params;
  const query = req.validatedQuery || req.query;
  const enquiry = await updateEnquiryByDsa({
    id: params.id,
    source: source || query.source,
    payload: req.validatedBody || req.body,
    actor: req.user,
  });

  return res.status(200).json({
    success: true,
    message: "Enquiry updated successfully.",
    data: { enquiry },
  });
};

export const getNotifications = async (req, res) => {
  const query = req.validatedQuery || req.query;
  const result = await listPortalNotificationsForAdmin({
    adminId: getAuthUserId(req),
    readStatus: query.readStatus,
    source: query.source,
    page: query.page,
    limit: query.limit,
  });

  return res.status(200).json({ success: true, data: result });
};

export const getUnreadNotificationCount = async (req, res) => {
  const unreadCount = await getUnreadCountForAdmin(getAuthUserId(req));
  return res.status(200).json({ success: true, data: { unreadCount } });
};

export const markNotificationRead = async (req, res) => {
  const params = req.validatedParams || req.params;
  const data = await markPortalNotificationRead({
    adminId: getAuthUserId(req),
    notificationId: params.id,
  });
  return res.status(200).json({
    success: true,
    message: "Notification marked as read.",
    data,
  });
};

export const markAllNotificationsRead = async (req, res) => {
  const data = await markAllPortalNotificationsRead(getAuthUserId(req));
  return res.status(200).json({
    success: true,
    message: "All notifications marked as read.",
    data,
  });
};
