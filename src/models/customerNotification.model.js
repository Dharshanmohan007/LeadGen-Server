import mongoose from "mongoose";

export const CUSTOMER_NOTIFICATION_EVENTS = [
  "enquiry_submitted",
  "documents_requested",
  "document_uploaded",
  "document_rejected",
  "document_accepted",
  "status_updated",
];

/**
 * Customer-facing application updates & notification log.
 * Stores non-sensitive status summaries only (never PAN, OTP, or file URLs).
 */
const customerNotificationSchema = new mongoose.Schema(
  {
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
    },
    enquiryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Enquiry",
      required: true,
    },
    referenceId: {
      type: String,
      required: true,
      trim: true,
    },
    eventType: {
      type: String,
      required: true,
      enum: CUSTOMER_NOTIFICATION_EVENTS,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 140,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500,
    },
    channel: {
      type: String,
      enum: ["in_app", "sms", "email"],
      default: "in_app",
    },
    deliveryStatus: {
      type: String,
      enum: ["recorded", "sent", "provider_not_configured", "failed"],
      default: "recorded",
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

customerNotificationSchema.index({ customerId: 1, createdAt: -1 });
customerNotificationSchema.index({ enquiryId: 1, createdAt: -1 });

const CustomerNotification = mongoose.model(
  "CustomerNotification",
  customerNotificationSchema
);

export default CustomerNotification;
