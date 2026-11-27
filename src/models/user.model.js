import mongoose from "mongoose";

/**
 * Admin / DSA user account model.
 * Reuses the single `users` collection for both DSA Admins (`dsa`) and
 * Super Admins (`super_admin`) with account approval lifecycle and Telegram settings.
 */
const telegramSettingsSchema = new mongoose.Schema(
  {
    chatId: {
      type: String,
      default: null,
      trim: true,
    },
    isConnected: {
      type: Boolean,
      default: false,
    },
    notificationsEnabled: {
      type: Boolean,
      default: true,
    },
    linkedAt: {
      type: Date,
      default: null,
    },
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    mobile: {
      type: String,
      trim: true,
      match: [/^[6-9]\d{9}$/, "Invalid 10-digit Indian mobile number."],
      unique: true,
      sparse: true,
    },
    city: {
      type: String,
      trim: true,
      maxlength: 80,
      default: "",
    },
    companyName: {
      type: String,
      trim: true,
      maxlength: 120,
      default: "",
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    role: {
      type: String,
      required: true,
      enum: ["dsa", "super_admin"],
    },
    status: {
      type: String,
      required: true,
      enum: ["pending", "active", "inactive"],
      default: "pending",
    },
    approvedAt: {
      type: Date,
      default: null,
    },
    lastLoginAt: {
      type: Date,
      default: null,
    },
    telegram: {
      type: telegramSettingsSchema,
      default: () => ({}),
    },
  },
  {
    timestamps: true,
  }
);

// Supports fast querying of all eligible active admins with Telegram enabled
userSchema.index({
  role: 1,
  status: 1,
  "telegram.isConnected": 1,
  "telegram.notificationsEnabled": 1,
});

const User = mongoose.model("User", userSchema);

export default User;
