import mongoose from "mongoose";

const telegramWebhookUpdateSchema = new mongoose.Schema(
  {
    updateId: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    updateType: {
      type: String,
      enum: ["message", "my_chat_member", "unsupported"],
      required: true,
    },
    status: {
      type: String,
      enum: ["processing", "processed", "failed"],
      required: true,
    },
    attempts: {
      type: Number,
      min: 1,
      default: 1,
    },
    leaseOwner: {
      type: String,
      default: null,
    },
    leaseExpiresAt: {
      type: Date,
      default: null,
    },
    receivedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    processedAt: {
      type: Date,
      default: null,
    },
    lastErrorCode: {
      type: String,
      default: null,
      maxlength: 40,
    },
    expiresAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

telegramWebhookUpdateSchema.index(
  { updateId: 1 },
  { unique: true, name: "telegram_webhook_update_id_unique" }
);
telegramWebhookUpdateSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: "telegram_webhook_update_expiry" }
);

const TelegramWebhookUpdate = mongoose.model(
  "TelegramWebhookUpdate",
  telegramWebhookUpdateSchema
);

export default TelegramWebhookUpdate;