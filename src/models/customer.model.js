import mongoose from "mongoose";

/**
 * Customer identity model established strictly via verified mobile OTP.
 * Separate from admin `User` accounts so customers never receive staff roles.
 */
const customerSchema = new mongoose.Schema(
  {
    mobile: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      match: [/^[6-9]\d{9}$/, "Invalid 10-digit Indian mobile number."],
    },
    mobileVerifiedAt: {
      type: Date,
      default: null,
    },
    name: {
      type: String,
      trim: true,
      maxlength: 100,
      default: "",
    },
    email: {
      type: String,
      lowercase: true,
      trim: true,
      maxlength: 160,
      default: "",
    },
    city: {
      type: String,
      trim: true,
      maxlength: 80,
      default: "",
    },
    pincode: {
      type: String,
      trim: true,
      default: "",
      validate: {
        validator: (val) => val === "" || /^[1-9]\d{5}$/.test(val),
        message: "Invalid 6-digit Indian PIN code.",
      },
    },
    status: {
      type: String,
      enum: ["active", "blocked"],
      default: "active",
    },
    lastLoginAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

customerSchema.index({ status: 1, createdAt: -1 });

const Customer = mongoose.model("Customer", customerSchema);

export default Customer;
