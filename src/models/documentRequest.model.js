import mongoose from "mongoose";

export const DOCUMENT_TYPE_VALUES = [
  "pan_card",
  "identity_address_proof",
  "salary_slips",
  "bank_statements",
  "employment_proof",
  "business_proof",
  "other_supporting",
];

export const DOCUMENT_TYPE_LABELS = Object.freeze({
  pan_card: "PAN Document",
  identity_address_proof: "Identity / Address Proof (Masked Recommended)",
  salary_slips: "Recent Salary Slips",
  bank_statements: "Bank Statements",
  employment_proof: "Employment Proof",
  business_proof: "Business Proof",
  other_supporting: "Other Supporting Document",
});

export const DOCUMENT_REQUEST_STATUS_VALUES = [
  "requested",
  "uploaded",
  "under_review",
  "accepted",
  "reupload_required",
  "rejected",
];

/**
 * Admin-initiated request controlling exactly which documents a customer
 * may upload in their post-submission Document Centre.
 */
const documentRequestSchema = new mongoose.Schema(
  {
    enquiryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Enquiry",
      required: true,
    },
    enquirySource: {
      type: String,
      enum: ["website", "cibil", "bank_rejected"],
      default: "website",
    },
    referenceId: {
      type: String,
      required: true,
      trim: true,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      default: null,
    },
    documentType: {
      type: String,
      required: true,
      enum: DOCUMENT_TYPE_VALUES,
    },
    label: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    instructions: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: "",
    },
    dueDate: {
      type: Date,
      default: null,
    },
    isMandatory: {
      type: Boolean,
      default: true,
    },
    status: {
      type: String,
      enum: DOCUMENT_REQUEST_STATUS_VALUES,
      default: "requested",
    },
    activeDocumentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CustomerDocument",
      default: null,
    },
    rejectionReason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
    requestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    requestedByName: {
      type: String,
      trim: true,
      default: "",
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    reviewedByName: {
      type: String,
      trim: true,
      default: "",
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

documentRequestSchema.index({ enquiryId: 1, createdAt: 1 });
documentRequestSchema.index({ customerId: 1, status: 1, createdAt: -1 });
documentRequestSchema.index({ enquiryId: 1, documentType: 1 });

const DocumentRequest = mongoose.model("DocumentRequest", documentRequestSchema);

export default DocumentRequest;
