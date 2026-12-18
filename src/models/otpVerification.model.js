import mongoose from "mongoose";

export const OTP_PURPOSE_VALUES = ["customer_login", "enquiry_verification"];

/**
 * Salted HMAC-SHA256 OTP challenge records with TTL auto-expiry and
 * brute-force / resend tracking. Plaintext OTPs are never persisted.
 */
const otpVerificationSchema = new mongoose.Schema(
  {
    mobile: {
      type: String,
      required: true,
      trim: true,
      match: [/^[6-9]\d{9}$/, "Invalid 10-digit Indian mobile number."],
    },
    purpose: {
      type: String,
      enum: OTP_PURPOSE_VALUES,
      default: "customer_login",
    },
    otpHash: {
      type: String,
      required: true,
    },
    otpSalt: {
      type: String,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    resendCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastSentAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    invalidatedAt: {
      type: Date,
      default: null,
    },
    provider: {
      type: String,
      enum: ["none", "webhook", "local_dev", "development_stub", "demo_bypass"],
      default: "none",
    },
  },
  {
    timestamps: true,
  }
);

otpVerificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
otpVerificationSchema.index({ mobile: 1, purpose: 1, createdAt: -1 });

const OtpVerification = mongoose.model("OtpVerification", otpVerificationSchema);

export default OtpVerification;
