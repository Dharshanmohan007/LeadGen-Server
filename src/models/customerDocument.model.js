import mongoose from "mongoose";

export const ALLOWED_DOCUMENT_MIME_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
];

export const MAX_DOCUMENT_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB strict cap

export const DOCUMENT_UPLOAD_STATUS_VALUES = [
  "initiated",
  "uploaded",
  "failed",
  "superseded",
  "deleted",
];

export const DOCUMENT_REVIEW_STATUS_VALUES = [
  "pending_upload",
  "uploaded",
  "under_review",
  "accepted",
  "reupload_required",
  "rejected",
];

export const MALWARE_SCAN_STATUS_VALUES = [
  "pending_scan",
  "clean",
  "infected",
  "scanner_not_configured",
];

/**
 * Private document metadata model. Binary file contents and Base64 blobs are
 * never stored in MongoDB, and `storageKey` is excluded from default projections.
 */
const customerDocumentSchema = new mongoose.Schema(
  {
    enquiryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Enquiry",
      required: true,
    },
    requestId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "DocumentRequest",
      required: true,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      default: null,
    },
    documentType: {
      type: String,
      required: true,
    },
    storageProvider: {
      type: String,
      enum: ["s3_compatible", "mock_test"],
      required: true,
    },
    storageKey: {
      type: String,
      required: true,
      select: false,
      trim: true,
    },
    originalFilename: {
      type: String,
      required: true,
      trim: true,
      maxlength: 180,
    },
    mimeType: {
      type: String,
      required: true,
      enum: ALLOWED_DOCUMENT_MIME_TYPES,
    },
    size: {
      type: Number,
      required: true,
      min: 1,
      max: MAX_DOCUMENT_SIZE_BYTES,
    },
    checksum: {
      type: String,
      required: true,
      trim: true,
      match: [/^[a-fA-F0-9]{64}$/, "Invalid SHA-256 checksum."],
    },
    version: {
      type: Number,
      required: true,
      min: 1,
      default: 1,
    },
    signatureVerified: {
      type: Boolean,
      default: false,
    },
    malwareScanStatus: {
      type: String,
      enum: MALWARE_SCAN_STATUS_VALUES,
      default: "pending_scan",
    },
    uploadStatus: {
      type: String,
      enum: DOCUMENT_UPLOAD_STATUS_VALUES,
      default: "initiated",
    },
    reviewStatus: {
      type: String,
      enum: DOCUMENT_REVIEW_STATUS_VALUES,
      default: "pending_upload",
    },
    requestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    rejectionReason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
    uploadedAt: {
      type: Date,
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    retentionUntil: {
      type: Date,
      default: null,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

customerDocumentSchema.index({ requestId: 1, version: -1 });
customerDocumentSchema.index({ enquiryId: 1, createdAt: -1 });
customerDocumentSchema.index({ customerId: 1, uploadStatus: 1 });

const CustomerDocument = mongoose.model(
  "CustomerDocument",
  customerDocumentSchema
);

export default CustomerDocument;
