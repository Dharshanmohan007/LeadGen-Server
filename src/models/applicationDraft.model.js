import mongoose from "mongoose";

/**
 * Safe customer application draft supporting cross-session save & resume
 * for OTP-verified customers. Deliberately excludes PAN and OTP fields.
 */
const applicationDraftSchema = new mongoose.Schema(
  {
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
      unique: true,
    },
    currentStep: {
      type: Number,
      min: 2,
      max: 5,
      default: 2,
    },
    draftData: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
    expiresAt: {
      type: Date,
      required: true,
      default: () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    },
  },
  {
    timestamps: true,
  }
);

applicationDraftSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const ApplicationDraft = mongoose.model(
  "ApplicationDraft",
  applicationDraftSchema
);

export default ApplicationDraft;
