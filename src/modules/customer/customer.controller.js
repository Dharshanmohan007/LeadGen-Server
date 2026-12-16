import {
  CUSTOMER_SESSION_COOKIE_NAME,
  parseCookies,
} from "../../middleware/auth.middleware.js";
import CustomerNotification from "../../models/customerNotification.model.js";
import { extractRequestAuditContext } from "../audit/audit.service.js";
import {
  getCustomerDraft,
  saveCustomerDraft,
  submitCustomerEnquiry,
} from "./customer.service.js";
import {
  completeCustomerDocumentUpload,
  getCustomerApplicationDetail,
  getCustomerDocumentDownloadLink,
  initiateCustomerDocumentUpload,
  listCustomerApplications,
} from "./document.service.js";
import {
  logoutCustomerSession,
  sanitizeCustomerForClient,
  sendCustomerOtp,
  verifyCustomerOtp,
} from "./otp.service.js";

const getBaseCustomerCookieOptions = (req) => {
  const forwardedProto = req?.get?.("x-forwarded-proto");
  const isHttps =
    Boolean(req?.secure) ||
    (typeof forwardedProto === "string" &&
      forwardedProto.split(",")[0].trim() === "https");
  const isCrossSiteHttps =
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL === "1" ||
    isHttps;

  const sameSite =
    process.env.COOKIE_SAME_SITE || (isCrossSiteHttps ? "none" : "lax");

  return {
    httpOnly: true,
    sameSite,
    secure: sameSite === "none" ? true : isCrossSiteHttps,
    path: "/",
  };
};

const clearCustomerCookie = (res, req) => {
  res.clearCookie(
    CUSTOMER_SESSION_COOKIE_NAME,
    getBaseCustomerCookieOptions(req)
  );
};

export const sendOtp = async (req, res) => {
  const { mobile, purpose } = req.validatedBody || req.body;
  const data = await sendCustomerOtp({
    mobile,
    purpose,
    requestContext: extractRequestAuditContext(req),
  });

  return res.status(200).json({
    success: true,
    message:
      data?.deliveryMode === "local_dev"
        ? "Development OTP generated. Check your local backend terminal."
        : "Verification OTP sent to your mobile number.",
    data,
  });
};

export const verifyOtp = async (req, res) => {
  const { mobile, otp, purpose } = req.validatedBody || req.body;
  const result = await verifyCustomerOtp({
    mobile,
    otp,
    purpose,
    userAgent: req.get("user-agent") || "",
    requestContext: extractRequestAuditContext(req),
  });

  res.cookie(CUSTOMER_SESSION_COOKIE_NAME, result.rawSessionToken, {
    ...getBaseCustomerCookieOptions(req),
    maxAge: result.ttlMs,
  });

  return res.status(200).json({
    success: true,
    message: "Mobile number verified successfully.",
    data: {
      customer: result.customer,
    },
  });
};

export const logoutCustomer = async (req, res) => {
  const cookies = parseCookies(req.headers?.cookie || "");
  const rawToken = cookies[CUSTOMER_SESSION_COOKIE_NAME];

  await logoutCustomerSession(rawToken, extractRequestAuditContext(req));
  clearCustomerCookie(res, req);

  return res.status(200).json({
    success: true,
    message: "Signed out successfully.",
  });
};

export const getCustomerProfile = async (req, res) => {
  return res.status(200).json({
    success: true,
    data: {
      customer: sanitizeCustomerForClient(req.customer),
    },
  });
};

export const fetchCustomerDraft = async (req, res) => {
  const draft = await getCustomerDraft(req.customer._id);
  return res.status(200).json({
    success: true,
    data: { draft },
  });
};

export const upsertCustomerDraft = async (req, res) => {
  const { currentStep, draftData } = req.validatedBody || req.body;
  const draft = await saveCustomerDraft({
    customerId: req.customer._id,
    currentStep,
    draftData,
  });

  return res.status(200).json({
    success: true,
    message: "Draft saved safely.",
    data: { draft },
  });
};

export const submitEnquiry = async (req, res) => {
  const result = await submitCustomerEnquiry({
    customer: req.customer,
    payload: req.validatedBody || req.body,
    requestContext: extractRequestAuditContext(req),
  });

  return res.status(result.deduplicated ? 200 : 201).json({
    success: true,
    message:
      "Thank you. Your personal loan enquiry has been received by MUKTIVA.",
    data: result,
  });
};

export const listApplications = async (req, res) => {
  const applications = await listCustomerApplications(req.customer);
  return res.status(200).json({
    success: true,
    data: { applications },
  });
};

export const getApplicationDetail = async (req, res) => {
  const { id } = req.validatedParams || req.params;
  const data = await getCustomerApplicationDetail({
    customer: req.customer,
    enquiryIdentifier: id,
  });

  return res.status(200).json({
    success: true,
    data,
  });
};

export const initDocumentUpload = async (req, res) => {
  const { id } = req.validatedParams || req.params;
  const data = await initiateCustomerDocumentUpload({
    customer: req.customer,
    enquiryIdentifier: id,
    payload: req.validatedBody || req.body,
    requestContext: extractRequestAuditContext(req),
  });

  return res.status(201).json({
    success: true,
    message: "Signed upload target generated.",
    data,
  });
};

export const completeDocumentUpload = async (req, res) => {
  const { id, docId } = req.validatedParams || req.params;
  const data = await completeCustomerDocumentUpload({
    customer: req.customer,
    enquiryIdentifier: id,
    documentId: docId,
    requestContext: extractRequestAuditContext(req),
  });

  return res.status(200).json({
    success: true,
    message: "Document upload verified and queued for admin review.",
    data,
  });
};

export const getDocumentDownloadLink = async (req, res) => {
  const { id, docId } = req.validatedParams || req.params;
  const data = await getCustomerDocumentDownloadLink({
    customer: req.customer,
    enquiryIdentifier: id,
    documentId: docId,
    requestContext: extractRequestAuditContext(req),
  });

  return res.status(200).json({
    success: true,
    data,
  });
};

export const listNotifications = async (req, res) => {
  const notifications = await CustomerNotification.find({
    customerId: req.customer._id,
  })
    .sort({ createdAt: -1 })
    .limit(30)
    .lean();

  const unreadCount = notifications.reduce(
    (sum, item) => sum + (item.isRead ? 0 : 1),
    0
  );

  return res.status(200).json({
    success: true,
    data: {
      unreadCount,
      notifications: notifications.map((n) => ({
        id: String(n._id),
        enquiryId: String(n.enquiryId),
        referenceId: n.referenceId,
        eventType: n.eventType,
        title: n.title,
        message: n.message,
        isRead: Boolean(n.isRead),
        createdAt: n.createdAt,
      })),
    },
  });
};

export const markNotificationRead = async (req, res) => {
  const { id } = req.validatedParams || req.params;
  const updated = await CustomerNotification.findOneAndUpdate(
    { _id: id, customerId: req.customer._id },
    { $set: { isRead: true, readAt: new Date() } },
    { new: true }
  ).lean();

  if (!updated) {
    const err = new Error("Notification not found.");
    err.statusCode = 404;
    err.errorCode = "NOT_FOUND";
    throw err;
  }

  return res.status(200).json({
    success: true,
    message: "Notification marked as read.",
    data: { id: String(updated._id), isRead: true },
  });
};
