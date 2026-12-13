import mongoose from "mongoose";
import {
  consentEvidenceSchema,
  ENQUIRY_STATUS_VALUES,
  noteSchema,
  statusHistorySchema,
} from "./enquiry.model.js";

/**
 * Manual Enquiry model for personal loan enquiries entered directly by an
 * authenticated DSA partner through the DSA portal.
 */
const manualEnquirySchema = new mongoose.Schema(
  {
    // --- Customer Personal Information ---
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    mobile: {
      type: String,
      required: true,
      trim: true,
      match: [/^[6-9]\d{9}$/, "Invalid 10-digit Indian mobile number."],
    },
    city: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 80,
    },
    employment: {
      type: String,
      required: true,
      enum: ["Salaried", "Self-employed"],
    },

    // --- Employment & Income Information ---
    income: {
      type: Number,
      required: true,
      min: 1,
    },
    company: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 120,
    },
    experience: {
      type: String,
      required: true,
      enum: [
        "Below 6 months",
        "6–12 months",
        "1–2 years",
        "2–5 years",
        "Above 5 years",
      ],
    },

    // --- Loan Requirements ---
    amount: {
      type: Number,
      required: true,
      min: 100000,
      max: 2000000,
    },
    emi: {
      type: Number,
      required: true,
      min: 0,
    },
    purpose: {
      type: String,
      required: true,
      enum: [
        "Personal expenses",
        "Medical expenses",
        "Education",
        "Debt consolidation",
        "Home renovation",
        "Other",
      ],
    },

    // --- Enquiry Tracking & CRM Management ---
    referenceId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    source: {
      type: String,
      enum: ["manual"],
      default: "manual",
    },
    status: {
      type: String,
      required: true,
      enum: ENQUIRY_STATUS_VALUES,
      default: "new",
    },
    isArchived: {
      type: Boolean,
      default: false,
    },
    archivedAt: {
      type: Date,
      default: null,
    },
    notes: {
      type: [noteSchema],
      default: [],
    },
    statusHistory: {
      type: [statusHistorySchema],
      default: [],
    },

    // --- DSA Creator Attribution ---
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    createdByName: {
      type: String,
      trim: true,
      default: "",
    },

    // --- Consent Evidence ---
    consent: {
      type: consentEvidenceSchema,
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

manualEnquirySchema.index({ mobile: 1 });
manualEnquirySchema.index({ createdAt: -1 });
manualEnquirySchema.index({ isArchived: 1, status: 1, createdAt: -1 });
manualEnquirySchema.index({ createdBy: 1, createdAt: -1 });

const ManualEnquiry = mongoose.model("ManualEnquiry", manualEnquirySchema);

export default ManualEnquiry;
