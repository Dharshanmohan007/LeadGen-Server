import mongoose from "mongoose";

export const AUDIT_EVENT_CATEGORIES = [
  "auth",
  "account",
  "security",
  "enquiry",
  "document",
];

export const AUDIT_EVENT_OUTCOMES = ["success", "failure"];

export const AUDIT_EVENT_TYPES = [
  // Authentication & session lifecycle
  "auth.login_success",
  "auth.login_failure",
  "auth.logout",
  "auth.password_change",
  "auth.password_reset_request",
  "auth.password_reset_complete",
  "auth.session_expired",
  "auth.session_revoked",
  // Customer OTP & application lifecycle
  "customer.otp_sent",
  "customer.otp_verified",
  "customer.otp_failed",
  "customer.logout",
  "customer.enquiry_submitted",
  "customer.cibil_checked",
  // Document request & review lifecycle
  "document.requested",
  "document.upload_initiated",
  "document.uploaded",
  "document.viewed",
  "document.reviewed",
  "document.deleted",
  // Account administration lifecycle
  "account.dsa_created",
  "account.dsa_approved",
  "account.dsa_rejected",
  "account.dsa_activated",
  "account.dsa_deactivated",
  "account.dsa_status_updated",
  "account.dsa_profile_updated",
  "account.telegram_group_updated",
  // Access-control & security protections
  "security.unauthorized_access",
  "security.forbidden_role_access",
  "security.admin_protection_blocked",
  "security.csrf_blocked",
];

export const LOGIN_HISTORY_EVENT_TYPES = [
  "auth.login_success",
  "auth.login_failure",
  "auth.logout",
  "auth.session_expired",
  "auth.session_revoked",
];

/**
 * Persistent security audit trail and login history model.
 * Stores strictly non-sensitive identifiers, event outcomes, timestamps, and
 * allowlisted diagnostic metadata (never secrets, tokens, passwords, or customer PII).
 */
const auditLogSchema = new mongoose.Schema(
  {
    eventType: {
      type: String,
      required: true,
      enum: AUDIT_EVENT_TYPES,
    },
    category: {
      type: String,
      required: true,
      enum: AUDIT_EVENT_CATEGORIES,
    },
    actorUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    actorRole: {
      type: String,
      enum: ["dsa", "super_admin", "customer", "anonymous", "unknown"],
      default: "anonymous",
    },
    targetUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    action: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },
    outcome: {
      type: String,
      required: true,
      enum: AUDIT_EVENT_OUTCOMES,
    },
    timestamp: {
      type: Date,
      required: true,
      default: Date.now,
    },
    requestId: {
      type: String,
      default: null,
      trim: true,
      maxlength: 64,
    },
    ipAddress: {
      type: String,
      default: null,
      trim: true,
      maxlength: 64,
    },
    userAgent: {
      type: String,
      default: "",
      trim: true,
      maxlength: 256,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
  },
  {
    versionKey: false,
  }
);

auditLogSchema.index({ timestamp: -1 });
auditLogSchema.index({ eventType: 1, timestamp: -1 });
auditLogSchema.index({ actorUserId: 1, timestamp: -1 });
auditLogSchema.index({ targetUserId: 1, timestamp: -1 });
auditLogSchema.index({ category: 1, outcome: 1, timestamp: -1 });

const AuditLog = mongoose.model("AuditLog", auditLogSchema);

export default AuditLog;
