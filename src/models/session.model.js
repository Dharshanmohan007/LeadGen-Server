import mongoose from "mongoose";

/**
 * Server-side authenticated sessions backed by HttpOnly cookies.
 * Storing only the SHA-256 hash of each session token allows instant session
 * revocation on logout, password reset, or password change.
 */
const sessionSchema = new mongoose.Schema(
  {
    tokenHash: {
      type: String,
      required: true,
      unique: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      default: null,
    },
    role: {
      type: String,
      enum: ["dsa", "super_admin", "customer"],
      required: true,
    },
    rememberMe: {
      type: Boolean,
      default: false,
    },
    userAgent: {
      type: String,
      default: "",
      maxlength: 256,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
sessionSchema.index({ userId: 1 });
sessionSchema.index({ customerId: 1 });

const Session = mongoose.model("Session", sessionSchema);

export default Session;
