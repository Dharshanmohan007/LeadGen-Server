import { z } from "zod";
import {
  enquiryIdentifierSchema,
  strictObjectIdSchema,
} from "../../middleware/validate.middleware.js";
import {
  ALLOWED_DOCUMENT_MIME_TYPES,
  MAX_DOCUMENT_SIZE_BYTES,
} from "../../models/customerDocument.model.js";
import { DOCUMENT_TYPE_VALUES } from "../../models/documentRequest.model.js";
import { PRODUCT_TYPE_VALUES } from "../../models/enquiry.model.js";
import { OTP_PURPOSE_VALUES } from "../../models/otpVerification.model.js";
import {
  LOAN_PURPOSE_OPTIONS,
  MAX_LOAN_AMOUNT,
  MIN_LOAN_AMOUNT,
  WORK_EXPERIENCE_OPTIONS,
} from "../enquiry/enquiry.validator.js";

const INDIAN_MOBILE_REGEX = /^[6-9]\d{9}$/;
const REPEATED_DIGIT_REGEX = /^(\d)\1{9}$/;
const PINCODE_REGEX = /^[1-9]\d{5}$/;
const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const OTP_REGEX = /^\d{6}$/;
const SHA256_REGEX = /^[a-fA-F0-9]{64}$/;

export const CUSTOMER_EMPLOYMENT_TYPES = [
  "Salaried",
  "Self-employed",
  "Business owner",
  "Other",
];

export const EXISTING_LOAN_TYPE_OPTIONS = [
  "Personal loan",
  "Credit card",
  "Vehicle loan",
  "Home / property loan",
  "Business loan",
  "Education loan",
  "None",
];

const parseNumericInput = (value) => {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return NaN;
};

const normalizeExperienceValue = (value) => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  const hyphenToEnDashMap = {
    "6-12 months": "6–12 months",
    "1-2 years": "1–2 years",
    "2-5 years": "2–5 years",
  };
  return hyphenToEnDashMap[trimmed] || trimmed;
};

const mobileField = z
  .string({ error: "Please enter your 10-digit mobile number." })
  .trim()
  .regex(/^\d+$/, "Mobile number must contain digits only.")
  .length(10, "Mobile number must be exactly 10 digits.")
  .refine(
    (digits) =>
      INDIAN_MOBILE_REGEX.test(digits) && !REPEATED_DIGIT_REGEX.test(digits),
    {
      message:
        "Enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.",
    }
  );

export const sendOtpSchema = z
  .object({
    mobile: mobileField,
    purpose: z.enum(OTP_PURPOSE_VALUES).optional().default("customer_login"),
  })
  .strict();

export const verifyOtpSchema = z
  .object({
    mobile: mobileField,
    otp: z
      .string({ error: "Please enter the 6-digit OTP." })
      .trim()
      .regex(OTP_REGEX, "OTP must be a 6-digit number."),
    purpose: z.enum(OTP_PURPOSE_VALUES).optional().default("customer_login"),
  })
  .strict();

export const saveDraftSchema = z
  .object({
    currentStep: z.number().int().min(2).max(5).optional().default(2),
    draftData: z
      .object({
        name: z.string().trim().max(100).optional(),
        email: z.string().trim().max(160).optional(),
        city: z.string().trim().max(80).optional(),
        pincode: z.string().trim().max(6).optional(),
        productType: z.string().trim().max(60).optional(),
        purpose: z.string().trim().max(60).optional(),
        employment: z.string().trim().max(40).optional(),
        company: z.string().trim().max(120).optional(),
        workLocation: z.string().trim().max(80).optional(),
        experience: z.string().trim().max(40).optional(),
        income: z.union([z.string().max(20), z.number()]).optional(),
        emi: z.union([z.string().max(20), z.number()]).optional(),
        amount: z.union([z.string().max(20), z.number()]).optional(),
        hasActiveCreditCards: z.enum(["Yes", "No", ""]).optional(),
        existingLoanTypes: z.array(z.string().trim().max(60)).max(10).optional(),
      })
      .strict(),
  })
  .strict();

export const createCustomerEnquirySchema = z
  .object({
    name: z
      .string({ error: "Please enter your full legal name." })
      .trim()
      .min(2, "Full legal name must be at least 2 characters.")
      .max(100, "Full legal name cannot exceed 100 characters."),

    email: z
      .string({ error: "Please enter your email address." })
      .trim()
      .toLowerCase()
      .email("Please enter a valid email address.")
      .max(160, "Email address is too long."),

    city: z
      .string({ error: "Please enter your city." })
      .trim()
      .min(2, "City name must be at least 2 characters.")
      .max(80, "City name cannot exceed 80 characters."),

    pincode: z
      .string({ error: "Please enter your 6-digit PIN code." })
      .trim()
      .regex(PINCODE_REGEX, "Enter a valid 6-digit Indian PIN code."),

    productType: z
      .enum(PRODUCT_TYPE_VALUES, {
        error: "Please select a valid loan product type.",
      })
      .default("Personal Loan"),

    purpose: z
      .enum(LOAN_PURPOSE_OPTIONS, {
        error: "Please select a valid loan purpose.",
      })
      .default("Personal expenses"),

    employment: z.enum(CUSTOMER_EMPLOYMENT_TYPES, {
      error: "Please select a valid employment type.",
    }),

    company: z
      .string({ error: "Please enter your employer or business name." })
      .trim()
      .min(2, "Company or business name must be at least 2 characters.")
      .max(120, "Company or business name cannot exceed 120 characters."),

    workLocation: z
      .string({ error: "Please enter your work location." })
      .trim()
      .min(2, "Work location must be at least 2 characters.")
      .max(80, "Work location cannot exceed 80 characters."),

    experience: z
      .preprocess(
        normalizeExperienceValue,
        z.enum(WORK_EXPERIENCE_OPTIONS, {
          error: "Please select your work experience bracket.",
        })
      )
      .optional()
      .default("1–2 years"),

    income: z.preprocess(
      parseNumericInput,
      z
        .number({ error: "Please enter your monthly take-home income." })
        .finite("Monthly take-home income must be a valid number.")
        .positive("Monthly take-home income must be greater than ₹0.")
    ),

    emi: z.preprocess(
      parseNumericInput,
      z
        .number({ error: "Please enter your existing monthly EMI (0 if none)." })
        .finite("Existing EMI must be a valid number.")
        .min(0, "Existing EMI cannot be negative.")
    ),

    amount: z.preprocess(
      parseNumericInput,
      z
        .number({ error: "Please enter your requested loan amount." })
        .finite("Requested loan amount must be a valid number.")
        .min(
          MIN_LOAN_AMOUNT,
          "Requested loan amount must be between ₹1,00,000 and ₹20,00,000."
        )
        .max(
          MAX_LOAN_AMOUNT,
          "Requested loan amount must be between ₹1,00,000 and ₹20,00,000."
        )
    ),

    hasActiveCreditCards: z.enum(["Yes", "No", ""]).optional().default(""),

    existingLoanTypes: z
      .array(z.enum(EXISTING_LOAN_TYPE_OPTIONS))
      .max(10)
      .optional()
      .default([]),

    cibilConsent: z.literal(true, {
      error:
        "Please provide separate consent for credit bureau evaluation before entering PAN.",
    }),

    pan: z
      .string({ error: "Please enter your 10-character PAN number." })
      .trim()
      .toUpperCase()
      .regex(PAN_REGEX, "Enter a valid PAN number (e.g., ABCDE1234F)."),

    consent: z.literal(true, {
      error:
        "You must review and accept the general enquiry & privacy consent before submitting.",
    }),

    idempotencyKey: z
      .string()
      .trim()
      .min(12)
      .max(80)
      .regex(/^[a-zA-Z0-9_-]+$/)
      .optional(),
  })
  .strict();

export const customerApplicationParamSchema = z
  .object({
    id: enquiryIdentifierSchema,
  })
  .strict();

export const customerDocumentParamSchema = z
  .object({
    id: enquiryIdentifierSchema,
    docId: strictObjectIdSchema,
  })
  .strict();

export const adminDocumentReviewParamSchema = z
  .object({
    id: enquiryIdentifierSchema,
    requestId: strictObjectIdSchema,
  })
  .strict();

export const customerNotificationParamSchema = z
  .object({
    id: strictObjectIdSchema,
  })
  .strict();

export const uploadInitSchema = z
  .object({
    requestId: strictObjectIdSchema,
    filename: z
      .string({ error: "Filename is required." })
      .trim()
      .min(1)
      .max(180),
    mimeType: z.enum(ALLOWED_DOCUMENT_MIME_TYPES, {
      error: "Only PDF, JPEG, and PNG files are allowed.",
    }),
    size: z
      .number({ error: "File size in bytes is required." })
      .int()
      .min(1, "Uploaded file cannot be empty.")
      .max(MAX_DOCUMENT_SIZE_BYTES, "Uploaded file cannot exceed 5 MB."),
    checksum: z
      .string({ error: "SHA-256 checksum is required." })
      .trim()
      .regex(SHA256_REGEX, "Checksum must be a valid 64-character SHA-256 hex digest."),
    magicBytesHex: z
      .string()
      .trim()
      .regex(/^[0-9a-fA-F]{6,64}$/, "Invalid file header signature.")
      .optional(),
  })
  .strict();

export const createAdminDocumentRequestSchema = z
  .object({
    documentType: z.enum(DOCUMENT_TYPE_VALUES, {
      error: "Please select a valid document type.",
    }),
    label: z.string().trim().min(2).max(120).optional(),
    instructions: z.string().trim().max(1000).optional().default(""),
    dueDate: z
      .string()
      .trim()
      .refine((v) => !v || !Number.isNaN(new Date(v).getTime()), {
        message: "Due date must be a valid ISO date.",
      })
      .optional(),
    isMandatory: z.boolean().optional().default(true),
  })
  .strict();

export const reviewAdminDocumentSchema = z
  .object({
    action: z.enum(["accept", "reupload_required", "reject"], {
      error: "Action must be accept, reupload_required, or reject.",
    }),
    rejectionReason: z.string().trim().max(500).optional().default(""),
  })
  .strict()
  .refine(
    (data) =>
      data.action === "accept" ||
      (typeof data.rejectionReason === "string" &&
        data.rejectionReason.trim().length >= 5),
    {
      path: ["rejectionReason"],
      message:
        "Please provide a clear reason (at least 5 characters) when rejecting or requesting re-upload.",
    }
  );
