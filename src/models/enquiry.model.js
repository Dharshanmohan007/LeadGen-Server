import mongoose from "mongoose";

export const ENQUIRY_STATUS_VALUES = [
  "new",
  "initial_review",
  "contacted",
  "in_progress",
  "follow_up_required",
  "qualified",
  "documents_requested",
  "documents_submitted",
  "documents_under_review",
  "reupload_required",
  "documents_verified",
  "referred_to_lender",
  "converted",
  "rejected",
  "closed",
];

export const PRODUCT_TYPE_VALUES = [
  "Personal Loan",
  "Loan Transfer",
  "Debt Consolidation",
  "Business Loan",
  "Property Loan",
];

export const CIBIL_STATUS_VALUES = [
  "CIBIL_INTEGRATION_NOT_CONFIGURED",
  "NOT_REQUESTED",
  "PENDING_CONSENT",
  "PROVIDER_ERROR",
  "REPORT_RETRIEVED",
];

/**
 * Sub-schema storing verifiable consent evidence alongside the enquiry.
 * Recording when consent was accepted, the policy version, purpose, and
 * recipient supports auditability and privacy compliance.
 */
export const consentEvidenceSchema = new mongoose.Schema(
  {
    accepted: {
      type: Boolean,
      required: true,
      validate: {
        validator: (value) => value === true,
        message: "Customer consent must be explicitly accepted.",
      },
    },
    acceptedAt: {
      type: Date,
      required: true,
    },
    policyVersion: {
      type: String,
      required: true,
      trim: true,
    },
    purpose: {
      type: String,
      required: true,
      trim: true,
    },
    recipient: {
      type: String,
      required: true,
      trim: true,
    },
  },
  { _id: false }
);

export const noteSchema = new mongoose.Schema(
  {
    text: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1000,
    },
    authorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    authorName: {
      type: String,
      required: true,
      trim: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true }
);

export const statusHistorySchema = new mongoose.Schema(
  {
    fromStatus: {
      type: String,
      default: null,
    },
    toStatus: {
      type: String,
      required: true,
    },
    changedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    changedByName: {
      type: String,
      required: true,
      trim: true,
    },
    note: {
      type: String,
      trim: true,
      default: "",
    },
    changedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true }
);

const enquirySchema = new mongoose.Schema(
  {
    // --- Verified Customer & Extended Profile Information ---
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      default: null,
    },
    mobileVerified: {
      type: Boolean,
      default: false,
    },
    mobileVerifiedAt: {
      type: Date,
      default: null,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 160,
      default: "",
    },
    pincode: {
      type: String,
      trim: true,
      default: "",
    },
    productType: {
      type: String,
      enum: PRODUCT_TYPE_VALUES,
      default: "Personal Loan",
    },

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
      enum: ["Salaried", "Self-employed", "Business owner", "Other"],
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
    workLocation: {
      type: String,
      trim: true,
      maxlength: 80,
      default: "",
    },
    hasActiveCreditCards: {
      type: String,
      enum: ["Yes", "No", ""],
      default: "",
    },
    existingLoanTypes: {
      type: [String],
      default: [],
    },
    existingLoanTypesSummary: {
      type: String,
      trim: true,
      maxlength: 200,
      default: "",
    },
    experience: {
      type: String,
      trim: true,
      default: "1–2 years",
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
      enum: ["website"],
      default: "website",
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

    // --- Consent Evidence ---
    consent: {
      type: consentEvidenceSchema,
      required: true,
    },

    // --- Separate CIBIL Bureau Consent & Masked PAN Metadata ---
    bureauConsent: {
      accepted: { type: Boolean, default: false },
      acceptedAt: { type: Date, default: null },
      policyVersion: { type: String, trim: true, default: "" },
      purpose: { type: String, trim: true, default: "" },
      recipient: { type: String, trim: true, default: "" },
    },
    panMasked: {
      type: String,
      trim: true,
      default: "",
    },
    panProvided: {
      type: Boolean,
      default: false,
    },
    panStorageMode: {
      type: String,
      default: "masked_only_pending_approval",
    },
    cibilStatus: {
      type: String,
      enum: CIBIL_STATUS_VALUES,
      default: "CIBIL_INTEGRATION_NOT_CONFIGURED",
    },
    cibilLastCheckedAt: {
      type: Date,
      default: null,
    },
    idempotencyKey: {
      type: String,
      trim: true,
      default: undefined,
    },
  },
  {
    // Automatically manage createdAt and updatedAt fields
    timestamps: true,
  }
);

enquirySchema.index({ customerId: 1, createdAt: -1 });
enquirySchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
enquirySchema.index({ mobile: 1 });
enquirySchema.index({ createdAt: -1 });
enquirySchema.index({ isArchived: 1, status: 1, createdAt: -1 });

const Enquiry = mongoose.model("Enquiry", enquirySchema);

export default Enquiry;
