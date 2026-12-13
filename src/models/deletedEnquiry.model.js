import mongoose from "mongoose";
import {
  ENQUIRY_STATUS_VALUES,
  noteSchema,
  statusHistorySchema,
} from "./enquiry.model.js";

export const RECOVERABLE_ENQUIRY_SOURCES = [
  "website",
  "cibil",
  "bank_rejected",
  "manual",
];

/**
 * Trash/recycle-bin collection holding enquiries soft-deleted by a DSA partner.
 * Retains full original payload and metadata so a record can be recovered cleanly
 * back into its original collection or deleted permanently.
 */
const deletedEnquirySchema = new mongoose.Schema(
  {
    originalId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    originalSource: {
      type: String,
      enum: RECOVERABLE_ENQUIRY_SOURCES,
      required: true,
    },
    source: {
      type: String,
      enum: ["deleted"],
      default: "deleted",
    },
    referenceId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    // --- Core Enquiry Fields ---
    name: {
      type: String,
      required: true,
      trim: true,
    },
    mobile: {
      type: String,
      required: true,
      trim: true,
      match: [/^[6-9]\d{9}$/, "Invalid 10-digit Indian mobile number."],
    },
    city: {
      type: String,
      trim: true,
      default: "",
    },
    employment: {
      type: String,
      enum: ["Salaried", "Self-employed", ""],
      default: "",
    },
    income: {
      type: Number,
      default: null,
    },
    company: {
      type: String,
      trim: true,
      default: "",
    },
    experience: {
      type: String,
      trim: true,
      default: "",
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    emi: {
      type: Number,
      default: null,
    },
    purpose: {
      type: String,
      trim: true,
      default: "",
    },

    // --- Source-Specific Preserved Fields ---
    cibilScore: {
      type: Number,
      default: null,
    },
    bureauStatus: {
      type: String,
      trim: true,
      default: "",
    },
    bankName: {
      type: String,
      trim: true,
      default: "",
    },
    rejectionReason: {
      type: String,
      trim: true,
      default: "",
    },
    enquiryDate: {
      type: Date,
      default: null,
    },
    consent: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    createdByName: {
      type: String,
      trim: true,
      default: "",
    },

    // --- CRM Tracking ---
    status: {
      type: String,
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

    // --- Original & Deletion Timestamps ---
    originalCreatedAt: {
      type: Date,
      default: null,
    },
    originalUpdatedAt: {
      type: Date,
      default: null,
    },
    deletedAt: {
      type: Date,
      default: Date.now,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    deletedByName: {
      type: String,
      trim: true,
      default: "",
    },
  },
  { timestamps: true }
);

deletedEnquirySchema.index({ originalSource: 1, deletedAt: -1 });
deletedEnquirySchema.index({ deletedAt: -1 });
deletedEnquirySchema.index({ status: 1, deletedAt: -1 });
deletedEnquirySchema.index({ mobile: 1 });

const DeletedEnquiry = mongoose.model("DeletedEnquiry", deletedEnquirySchema);

export default DeletedEnquiry;
