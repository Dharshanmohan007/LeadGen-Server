import mongoose from "mongoose";
import { ENQUIRY_STATUS_VALUES } from "./enquiry.model.js";

/**
 * Bank Rejected Enquiry model for leads redirected from bank rejection workflows.
 * Schema supports real bank & rejection metadata without inventing dummy records.
 */
const bankRejectedEnquirySchema = new mongoose.Schema(
  {
    referenceId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    source: {
      type: String,
      enum: ["bank_rejected"],
      default: "bank_rejected",
    },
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
      type: [
        {
          text: String,
          authorId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
          authorName: String,
          createdAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },
    statusHistory: {
      type: [
        {
          fromStatus: String,
          toStatus: String,
          changedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
          changedByName: String,
          note: String,
          changedAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },
  },
  { timestamps: true }
);

bankRejectedEnquirySchema.index({ isArchived: 1, status: 1, createdAt: -1 });
bankRejectedEnquirySchema.index({ mobile: 1 });

const BankRejectedEnquiry = mongoose.model(
  "BankRejectedEnquiry",
  bankRejectedEnquirySchema
);

export default BankRejectedEnquiry;
