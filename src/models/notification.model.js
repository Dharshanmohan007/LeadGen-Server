import mongoose from "mongoose";

/**
 * Tracks individual Telegram notification delivery attempts per admin for each
 * customer enquiry. Never stores bot tokens or customer personal information.
 */
const notificationSchema = new mongoose.Schema(
  {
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
    adminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    telegramChatId: {
      type: String,
      required: true,
      trim: true,
    },
    channel: {
      type: String,
      enum: ["telegram"],
      default: "telegram",
      required: true,
    },
    status: {
      type: String,
      enum: ["pending", "sent", "failed"],
      default: "pending",
      required: true,
    },
    telegramMessageId: {
      type: String,
      default: null,
    },
    errorMessage: {
      type: String,
      default: null,
      trim: true,
    },
    isPermanentFailure: {
      type: Boolean,
      default: false,
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    sentAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Prevents duplicate notification sends to the same admin for the same enquiry
notificationSchema.index(
  { enquiryId: 1, adminId: 1, channel: 1 },
  { unique: true }
);
notificationSchema.index({ referenceId: 1, createdAt: -1 });

const Notification = mongoose.model("Notification", notificationSchema);

export default Notification;
