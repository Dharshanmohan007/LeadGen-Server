import { z } from "zod";
import { ENQUIRY_STATUS_VALUES } from "../../models/enquiry.model.js";
import {
  EMPLOYMENT_TYPES,
  LOAN_PURPOSE_OPTIONS,
  MAX_LOAN_AMOUNT,
  MIN_LOAN_AMOUNT,
  WORK_EXPERIENCE_OPTIONS,
} from "../enquiry/enquiry.validator.js";

const INDIAN_MOBILE_REGEX = /^[6-9]\d{9}$/;
const REPEATED_DIGIT_REGEX = /^(\d)\1{9}$/;

const normalizeExperience = (value) => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  const map = {
    "6-12 months": "6–12 months",
    "1-2 years": "1–2 years",
    "2-5 years": "2–5 years",
  };
  return map[trimmed] || trimmed;
};

export const updateDsaProfileSchema = z.object({
  name: z
    .string({ error: "Please enter your full name." })
    .trim()
    .min(2, "Full name must be at least 2 characters.")
    .max(100, "Full name cannot exceed 100 characters."),

  mobile: z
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
    ),

  city: z
    .string({ error: "Please enter your city." })
    .trim()
    .min(2, "City must be at least 2 characters.")
    .max(80, "City cannot exceed 80 characters."),

  companyName: z
    .string()
    .trim()
    .max(120, "Company or business name cannot exceed 120 characters.")
    .optional()
    .default(""),
});

export const updateDsaEnquirySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Customer name must be at least 2 characters.")
      .max(100, "Customer name cannot exceed 100 characters.")
      .optional(),

    mobile: z
      .string()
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
      )
      .optional(),

    city: z
      .string()
      .trim()
      .min(2, "City must be at least 2 characters.")
      .max(80, "City cannot exceed 80 characters.")
      .optional(),

    employment: z.enum(EMPLOYMENT_TYPES).optional(),

    income: z.number().finite().positive("Income must be greater than 0.").optional(),

    company: z
      .string()
      .trim()
      .min(2, "Company/business must be at least 2 characters.")
      .max(120)
      .optional(),

    experience: z
      .preprocess(normalizeExperience, z.enum(WORK_EXPERIENCE_OPTIONS))
      .optional(),

    amount: z
      .number()
      .finite()
      .min(MIN_LOAN_AMOUNT, "Loan amount must be at least ₹1,00,000.")
      .max(MAX_LOAN_AMOUNT, "Loan amount cannot exceed ₹20,00,000.")
      .optional(),

    emi: z.number().finite().min(0, "Existing EMI cannot be negative.").optional(),

    purpose: z.enum(LOAN_PURPOSE_OPTIONS).optional(),

    status: z.enum(ENQUIRY_STATUS_VALUES).optional(),

    note: z
      .string()
      .trim()
      .min(1, "Follow-up note cannot be empty.")
      .max(1000, "Follow-up note cannot exceed 1000 characters.")
      .optional(),

    isArchived: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Please provide at least one field to update.",
  });
