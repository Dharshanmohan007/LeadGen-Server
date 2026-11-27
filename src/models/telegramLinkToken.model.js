import mongoose from "mongoose";

/**
 * Stores SHA-256 hashes of short-lived, single-use Telegram deep-link tokens
 * bound to a specific authenticated admin account. Raw tokens are never stored.
 */
const telegramLinkTokenSchema = new mongoose.Schema(
  {
    tokenHash: {
      type: String,
      required: true,
      unique: true,
    },
    adminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    usedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Automatically purge expired link tokens from MongoDB
telegramLinkTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
telegramLinkTokenSchema.index({ adminId: 1, usedAt: 1 });

const TelegramLinkToken = mongoose.model(
  "TelegramLinkToken",
  telegramLinkTokenSchema
);

export default TelegramLinkToken;
