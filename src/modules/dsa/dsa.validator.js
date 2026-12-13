import { z } from "zod";
import {
  enquiryIdentifierSchema,
  strictObjectIdSchema,
} from "../../middleware/validate.middleware.js";
import { ENQUIRY_STATUS_VALUES } from "../../models/enquiry.model.js";
import {
  createEnquirySchema,
  EMPLOYMENT_TYPES,
  LOAN_PURPOSE_OPTIONS,
  MAX_LOAN_AMOUNT,
  MIN_LOAN_AMOUNT,
  WORK_EXPERIENCE_OPTIONS,
} from "../enquiry/enquiry.validator.js";

export const createManualEnquirySchema = createEnquirySchema;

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

const ENQUIRY_SOURCES = ["website", "cibil", "bank_rejected", "manual"];
const DETAIL_ENQUIRY_SOURCES = [
  "",
  "website",
  "cibil",
  "bank_rejected",
  "manual",
  "deleted",
];
const MAX_SAFE_QUERY_AMOUNT = 100_000_000;
const ISO_DATE_PREFIX_REGEX = /^\d{4}-\d{2}-\d{2}/;

const boundedIntegerQuery = ({ field, min, max, defaultValue }) =>
  z.preprocess(
    (val) => {
      if (val === undefined || val === null || val === "") {
        return defaultValue;
      }
      if (typeof val === "number") return val;
      if (typeof val === "string" && /^-?\d+$/.test(val.trim())) {
        return Number(val.trim());
      }
      return NaN;
    },
    z
      .number({ error: `${field} must be a whole number.` })
      .int(`${field} must be an integer.`)
      .min(min, `${field} must be at least ${min}.`)
      .max(max, `${field} cannot exceed ${max}.`)
  );

const optionalQueryAmount = (field) =>
  z.preprocess(
    (val) => {
      if (val === undefined || val === null || val === "") return undefined;
      if (typeof val === "number") return val;
      if (typeof val === "string" && val.trim() !== "") return Number(val.trim());
      return NaN;
    },
    z
      .number({ error: `${field} must be a valid number.` })
      .finite(`${field} must be a valid number.`)
      .min(0, `${field} cannot be negative.`)
      .max(MAX_SAFE_QUERY_AMOUNT, `${field} exceeds maximum allowed filter value.`)
      .optional()
  );

const optionalQueryDate = (field) =>
  z
    .string({ error: `${field} must be a valid date string.` })
    .trim()
    .refine(
      (val) => {
        if (val === "") return true;
        if (!ISO_DATE_PREFIX_REGEX.test(val)) return false;
        return !Number.isNaN(new Date(val).getTime());
      },
      { message: `${field} must be a valid YYYY-MM-DD or ISO date.` }
    )
    .optional()
    .default("");

export const dsaObjectIdParamSchema = z
  .object({
    id: strictObjectIdSchema,
  })
  .strict();

export const dsaEnquiryIdParamSchema = z
  .object({
    id: enquiryIdentifierSchema,
  })
  .strict();

export const dsaDashboardStatsQuerySchema = z
  .object({
    period: z
      .enum(["daily", "weekly", "monthly"], {
        error: "period must be daily, weekly, or monthly.",
      })
      .optional()
      .default("daily"),
  })
  .strict();

export const dsaRecentEnquiriesQuerySchema = z
  .object({
    limit: boundedIntegerQuery({
      field: "limit",
      min: 1,
      max: 25,
      defaultValue: 8,
    }),
  })
  .strict();

export const dsaNotificationsQuerySchema = z
  .object({
    readStatus: z
      .enum(["all", "unread", "read"], {
        error: "readStatus must be all, unread, or read.",
      })
      .optional()
      .default("all"),
    source: z
      .enum(["all", ...ENQUIRY_SOURCES], {
        error: "source must be all, website, cibil, bank_rejected, or manual.",
      })
      .optional()
      .default("all"),
    page: boundedIntegerQuery({
      field: "page",
      min: 1,
      max: 10000,
      defaultValue: 1,
    }),
    limit: boundedIntegerQuery({
      field: "limit",
      min: 1,
      max: 100,
      defaultValue: 20,
    }),
  })
  .strict();

export const dsaEnquiryDetailQuerySchema = z
  .object({
    source: z
      .enum(DETAIL_ENQUIRY_SOURCES, {
        error: "source must be website, cibil, bank_rejected, manual, or deleted.",
      })
      .optional()
      .default(""),
  })
  .strict();

const buildEnquiryListQuerySchema = ({
  includeOriginalSource = false,
  defaultArchived = "false",
  sortFields = ["createdAt", "amount", "income", "name", "status"],
  defaultSortBy = "createdAt",
} = {}) =>
  z
    .object({
      search: z
        .string({ error: "search must be a text string." })
        .trim()
        .max(100, "search cannot exceed 100 characters.")
        .optional()
        .default(""),
      status: z
        .enum(["all", ...ENQUIRY_STATUS_VALUES], {
          error: "Invalid enquiry status filter.",
        })
        .optional()
        .default("all"),
      employment: z
        .enum(["all", ...EMPLOYMENT_TYPES], {
          error: "Invalid employment filter.",
        })
        .optional()
        .default("all"),
      city: z
        .string({ error: "city must be a text string." })
        .trim()
        .max(80, "city filter cannot exceed 80 characters.")
        .optional()
        .default(""),
      purpose: z
        .enum(["all", ...LOAN_PURPOSE_OPTIONS], {
          error: "Invalid loan purpose filter.",
        })
        .optional()
        .default("all"),
      ...(includeOriginalSource
        ? {
            originalSource: z
              .enum(["all", ...ENQUIRY_SOURCES], {
                error:
                  "originalSource must be all, website, cibil, bank_rejected, or manual.",
              })
              .optional()
              .default("all"),
          }
        : {}),
      minAmount: optionalQueryAmount("minAmount"),
      maxAmount: optionalQueryAmount("maxAmount"),
      dateFrom: optionalQueryDate("dateFrom"),
      dateTo: optionalQueryDate("dateTo"),
      archived: z
        .enum(["false", "true", "all"], {
          error: "archived must be false, true, or all.",
        })
        .optional()
        .default(defaultArchived),
      sortBy: z
        .enum(sortFields, {
          error: "Invalid sortBy field.",
        })
        .optional()
        .default(defaultSortBy),
      sortOrder: z
        .enum(["asc", "desc"], {
          error: "sortOrder must be asc or desc.",
        })
        .optional()
        .default("desc"),
      page: boundedIntegerQuery({
        field: "page",
        min: 1,
        max: 10000,
        defaultValue: 1,
      }),
      limit: boundedIntegerQuery({
        field: "limit",
        min: 1,
        max: 50,
        defaultValue: 10,
      }),
    })
    .strict()
    .refine(
      (data) =>
        data.minAmount === undefined ||
        data.maxAmount === undefined ||
        data.minAmount <= data.maxAmount,
      {
        path: ["minAmount"],
        message: "minAmount cannot exceed maxAmount.",
      }
    )
    .refine(
      (data) =>
        !data.dateFrom ||
        !data.dateTo ||
        new Date(data.dateFrom).getTime() <= new Date(data.dateTo).getTime(),
      {
        path: ["dateFrom"],
        message: "dateFrom cannot be later than dateTo.",
      }
    );

export const dsaEnquiryListQuerySchema = buildEnquiryListQuerySchema();

export const dsaDeletedEnquiryListQuerySchema = buildEnquiryListQuerySchema({
  includeOriginalSource: true,
  defaultArchived: "all",
  sortFields: ["deletedAt", "createdAt", "amount", "income", "name", "status"],
  defaultSortBy: "deletedAt",
});
