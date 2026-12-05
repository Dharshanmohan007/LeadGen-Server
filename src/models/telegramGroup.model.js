import mongoose from "mongoose";

export const TELEGRAM_GROUP_STATUS_VALUES = [
  "pending",
  "active",
  "disabled",
  "removed",
];

export const TELEGRAM_GROUP_CHAT_TYPES = ["group", "supergroup"];

const registeredBySchema = new mongoose.Schema(
  {
    adminUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    telegramUserId: {
      type: String,
      trim: true,
      default: null,
    },
    telegramUsername: {
      type: String,
      trim: true,
      maxlength: 64,
      default: null,
    },
    source: {
      type: String,
      enum: ["my_chat_member", "telegram_command", "super_admin"],
      default: "my_chat_member",
    },
  },
  { _id: false }
);

/**
 * Stores dynamically discovered Telegram group registrations.
 * Chat IDs are populated strictly from authenticated Telegram webhook events
 * and activated only after explicit authorization.
 * Never stores bot tokens, webhook secrets, or customer PII.
 */
const telegramGroupSchema = new mongoose.Schema(
  {
    chatId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    chatType: {
      type: String,
      required: true,
      enum: TELEGRAM_GROUP_CHAT_TYPES,
    },
    groupName: {
      type: String,
      trim: true,
      maxlength: 256,
      default: "MUKTIVA Group",
    },
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    teamId: {
      type: String,
      trim: true,
      maxlength: 120,
      default: null,
    },
    status: {
      type: String,
      required: true,
      enum: TELEGRAM_GROUP_STATUS_VALUES,
      default: "pending",
    },
    notificationsEnabled: {
      type: Boolean,
      default: false,
    },
    registeredBy: {
      type: registeredBySchema,
      default: () => ({}),
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    approvedAt: {
      type: Date,
      default: null,
    },
    lastVerifiedAt: {
      type: Date,
      default: null,
    },
    removedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

telegramGroupSchema.index({ status: 1, notificationsEnabled: 1 });
telegramGroupSchema.index({ status: 1, createdAt: -1 });

const TelegramGroup = mongoose.model("TelegramGroup", telegramGroupSchema);

export default TelegramGroup;
