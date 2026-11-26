import mongoose from "mongoose";

/**
 * Sub-schema storing verifiable consent evidence alongside the enquiry.
 * Recording when consent was accepted, the policy version, purpose, and
 * recipient supports auditability and privacy compliance.
 */
const consentEvidenceSchema = new mongoose.Schema(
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

const enquirySchema = new mongoose.Schema(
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

    // --- Enquiry Tracking & Status ---
    referenceId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    status: {
      type: String,
      required: true,
      enum: ["new", "contacted", "qualified", "closed"],
      default: "new",
    },

    // --- Consent Evidence ---
    consent: {
      type: consentEvidenceSchema,
      required: true,
    },
  },
  {
    // Automatically manage createdAt and updatedAt fields
    timestamps: true,
  }
);

// Indexes for fast enquiry lookup by customer phone and chronological listing
enquirySchema.index({ mobile: 1 });
enquirySchema.index({ createdAt: -1 });

const Enquiry = mongoose.model("Enquiry", enquirySchema);

export default Enquiry;
