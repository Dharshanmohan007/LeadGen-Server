import { extractRequestAuditContext } from "../audit/audit.service.js";
import {
  createDocumentRequestByAdmin,
  getAdminDocumentDownloadLink,
  listDocumentRequestsByAdmin,
  reviewDocumentRequestByAdmin,
} from "../customer/document.service.js";
import {
  getUnreadCountForAdmin,
  listPortalNotificationsForAdmin,
  markAllPortalNotificationsRead,
  markPortalNotificationRead,
} from "../notification/notification.service.js";
import {
  createManualEnquiryByDsa,
  getDsaDashboardStats,
  getDsaProfile,
  getEnquiryDetail,
  getRecentDsaEnquiries,
  listDeletedEnquiries,
  listEnquiriesBySource,
  permanentlyDeleteEnquiryByDsa,
  recoverDeletedEnquiryByDsa,
  softDeleteEnquiryByDsa,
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

export const listManualEnquiries = async (req, res) => {
  const data = await listEnquiriesBySource({
    source: "manual",
    query: req.validatedQuery || req.query,
  });
  return res.status(200).json({ success: true, data });
};

export const postManualEnquiry = async (req, res) => {
  const enquiry = await createManualEnquiryByDsa({
    payload: req.validatedBody || req.body,
    actor: req.user,
  });
  return res.status(201).json({
    success: true,
    message: "Manual enquiry added successfully.",
    data: { enquiry },
  });
};

export const listDeletedEnquiriesHandler = async (req, res) => {
  const data = await listDeletedEnquiries({
    query: req.validatedQuery || req.query,
  });
  return res.status(200).json({ success: true, data });
};

export const deleteEnquiryBySourceAndId = (source) => async (req, res) => {
  const params = req.validatedParams || req.params;
  const query = req.validatedQuery || req.query;
  const data = await softDeleteEnquiryByDsa({
    id: params.id,
    source: source || query.source,
    actor: req.user,
  });
  return res.status(200).json({
    success: true,
    message: "Enquiry moved to Deleted Enquiries.",
    data,
  });
};

export const postRecoverDeletedEnquiry = async (req, res) => {
  const params = req.validatedParams || req.params;
  const data = await recoverDeletedEnquiryByDsa({
    id: params.id,
    actor: req.user,
  });
  return res.status(200).json({
    success: true,
    message: "Enquiry recovered successfully.",
    data,
  });
};

export const deleteDeletedEnquiryPermanently = async (req, res) => {
  const params = req.validatedParams || req.params;
  const data = await permanentlyDeleteEnquiryByDsa({ id: params.id });
  return res.status(200).json({
    success: true,
    message: "Enquiry permanently deleted.",
    data,
  });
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

export const listEnquiryDocumentRequestsHandler = async (req, res) => {
  const params = req.validatedParams || req.params;
  const query = req.validatedQuery || req.query;
  const data = await listDocumentRequestsByAdmin({
    id: params.id,
    source: query.source || null,
  });
  return res.status(200).json({ success: true, data });
};

export const createEnquiryDocumentRequestHandler = async (req, res) => {
  const params = req.validatedParams || req.params;
  const query = req.validatedQuery || req.query;
  const data = await createDocumentRequestByAdmin({
    id: params.id,
    source: query.source || null,
    payload: req.validatedBody || req.body,
    actor: req.user,
    requestContext: extractRequestAuditContext(req),
  });
  return res.status(201).json({
    success: true,
    message: "Document request added and customer notified.",
    data,
  });
};

export const reviewEnquiryDocumentRequestHandler = async (req, res) => {
  const params = req.validatedParams || req.params;
  const query = req.validatedQuery || req.query;
  const data = await reviewDocumentRequestByAdmin({
    id: params.id,
    source: query.source || null,
    requestId: params.requestId,
    payload: req.validatedBody || req.body,
    actor: req.user,
    requestContext: extractRequestAuditContext(req),
  });
  return res.status(200).json({
    success: true,
    message: "Document review recorded.",
    data,
  });
};

export const getAdminEnquiryDocumentDownloadHandler = async (req, res) => {
  const params = req.validatedParams || req.params;
  const query = req.validatedQuery || req.query;
  const data = await getAdminDocumentDownloadLink({
    id: params.id,
    source: query.source || null,
    documentId: params.docId,
    actor: req.user,
    requestContext: extractRequestAuditContext(req),
  });
  return res.status(200).json({ success: true, data });
};
