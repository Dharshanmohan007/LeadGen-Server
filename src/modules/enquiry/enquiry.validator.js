import { z } from "zod";

/**
 * Option constants mirrored directly from the React frontend form
 * (LeadGenerationClinet/src/utils/enquiryValidation.js) so client and server
 * share an identical validation contract.
 */
export const EMPLOYMENT_TYPES = ["Salaried", "Self-employed"];

export const WORK_EXPERIENCE_OPTIONS = [
  "Below 6 months",
  "6–12 months",
  "1–2 years",
  "2–5 years",
  "Above 5 years",
];

export const LOAN_PURPOSE_OPTIONS = [
  "Personal expenses",
  "Medical expenses",
  "Education",
  "Debt consolidation",
  "Home renovation",
  "Other",
];

export const MIN_LOAN_AMOUNT = 100000; // ₹1 Lakh
export const MAX_LOAN_AMOUNT = 2000000; // ₹20 Lakhs

const INDIAN_MOBILE_REGEX = /^[6-9]\d{9}$/;
const REPEATED_DIGIT_REGEX = /^(\d)\1{9}$/;

/**
 * Converts valid numbers or non-empty numeric strings to a JavaScript number,
 * while rejecting blank strings, booleans, null, or objects as NaN so required
 * numeric fields like `emi: 0` are checked explicitly.
 */
const parseNumericInput = (value) => {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return NaN;
};

/**
 * Normalizes ASCII hyphens in experience brackets (e.g. "1-2 years") to the
 * canonical en-dash used by the frontend dropdown ("1–2 years") without allowing
 * unrecognized arbitrary values.
 */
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

export const createEnquirySchema = z.object({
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
    .string({ error: "Please enter your current city." })
    .trim()
    .min(2, "City name must be at least 2 characters.")
    .max(80, "City name cannot exceed 80 characters."),

  employment: z.enum(EMPLOYMENT_TYPES, {
    error: "Please select a valid employment type (Salaried or Self-employed).",
  }),

  income: z.preprocess(
    parseNumericInput,
    z
      .number({ error: "Please enter a valid monthly in-hand income." })
      .finite("Monthly in-hand income must be a valid number.")
      .positive("Monthly in-hand income must be greater than ₹0.")
  ),

  company: z
    .string({ error: "Please enter your company name or business type." })
    .trim()
    .min(2, "Company name or business type must be at least 2 characters.")
    .max(120, "Company name or business type cannot exceed 120 characters."),

  experience: z.preprocess(
    normalizeExperienceValue,
    z.enum(WORK_EXPERIENCE_OPTIONS, {
      error: "Please select a valid work experience option.",
    })
  ),

  amount: z.preprocess(
    parseNumericInput,
    z
      .number({ error: "Please select or enter a valid loan amount." })
      .finite("Loan amount must be a valid number.")
      .min(
        MIN_LOAN_AMOUNT,
        "Loan amount must be between ₹1,00,000 (₹1 Lakh) and ₹20,00,000 (₹20 Lakhs)."
      )
      .max(
        MAX_LOAN_AMOUNT,
        "Loan amount must be between ₹1,00,000 (₹1 Lakh) and ₹20,00,000 (₹20 Lakhs)."
      )
  ),

  emi: z.preprocess(
    parseNumericInput,
    z
      .number({
        error: "Please enter your existing monthly EMI (enter 0 if none).",
      })
      .finite("Existing EMI must be a valid number.")
      .min(0, "Existing EMI must be ₹0 or a positive amount.")
  ),

  purpose: z.enum(LOAN_PURPOSE_OPTIONS, {
    error: "Please select a valid loan purpose.",
  }),

  consent: z.literal(true, {
    error: "You must review and accept the consent statement before submitting.",
  }),
});
