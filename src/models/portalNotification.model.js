import mongoose from "mongoose";

/**
 * In-app dashboard notification records per authenticated DSA / Super Admin.
 * Kept separate from Telegram delivery logs (`Notification`) and stores zero
 * sensitive customer PII (only referenceId and source).
 */
const portalNotificationSchema = new mongoose.Schema(
  {
    recipientAdminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    enquiryId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    referenceId: {
      type: String,
      required: true,
      trim: true,
    },
    source: {
      type: String,
      enum: ["website", "cibil", "bank_rejected", "manual"],
      required: true,
    },
    type: {
      type: String,
      enum: ["new_enquiry"],
      default: "new_enquiry",
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    message: {
      type: String,
      required: true,
      trim: true,
    },
    isRead: {
      type: Boolean,
      default: false,
    },
    readAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Prevent duplicate portal notifications for the same recipient and enquiry
portalNotificationSchema.index(
  { recipientAdminId: 1, enquiryId: 1, source: 1, type: 1 },
  { unique: true }
);
portalNotificationSchema.index({
  recipientAdminId: 1,
  isRead: 1,
  createdAt: -1,
});

const PortalNotification = mongoose.model(
  "PortalNotification",
  portalNotificationSchema
);

export default PortalNotification;
