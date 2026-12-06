import mongoose from "mongoose";

/**
 * Tracks individual Telegram group notification delivery attempts per enquiry
 * and registered group. Enforces idempotency via unique `idempotencyKey` and
 * compound `(enquiryId, telegramGroupId)` indexes without modifying legacy
 * individual notification collection indexes.
 */
const telegramGroupNotificationSchema = new mongoose.Schema(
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
    telegramGroupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "TelegramGroup",
      default: null,
    },
    deliverySource: {
      type: String,
      enum: ["static_env", "dynamic_group"],
      default: "dynamic_group",
      required: true,
    },
    telegramChatId: {
      type: String,
      required: true,
      trim: true,
    },
    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    channel: {
      type: String,
      enum: ["telegram_group"],
      default: "telegram_group",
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

telegramGroupNotificationSchema.index(
  { enquiryId: 1, telegramGroupId: 1 },
  {
    name: "enquiryId_telegramGroupId_partial_uidx",
    unique: true,
    partialFilterExpression: { telegramGroupId: { $type: "objectId" } },
  }
);
telegramGroupNotificationSchema.index({ referenceId: 1, createdAt: -1 });

const TelegramGroupNotification = mongoose.model(
  "TelegramGroupNotification",
  telegramGroupNotificationSchema
);

export default TelegramGroupNotification;
