import { z } from "zod";
import { strictObjectIdSchema } from "../../middleware/validate.middleware.js";
import {
  AUDIT_EVENT_CATEGORIES,
  AUDIT_EVENT_OUTCOMES,
  AUDIT_EVENT_TYPES,
  LOGIN_HISTORY_EVENT_TYPES,
} from "../../models/auditLog.model.js";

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

const optionalObjectIdQuery = z.preprocess(
  (val) => (val === undefined || val === null || val === "" ? undefined : val),
  strictObjectIdSchema.optional()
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

const validateDateRange = (data) =>
  !data.dateFrom ||
  !data.dateTo ||
  new Date(data.dateFrom).getTime() <= new Date(data.dateTo).getTime();

export const listAuditLogsQuerySchema = z
  .object({
    category: z
      .enum(["", "all", ...AUDIT_EVENT_CATEGORIES], {
        error: "Invalid audit category filter.",
      })
      .optional()
      .default(""),
    eventType: z
      .enum(["", "all", ...AUDIT_EVENT_TYPES], {
        error: "Invalid audit eventType filter.",
      })
      .optional()
      .default(""),
    outcome: z
      .enum(["", "all", ...AUDIT_EVENT_OUTCOMES], {
        error: "outcome must be success, failure, or all.",
      })
      .optional()
      .default(""),
    actorUserId: optionalObjectIdQuery,
    targetUserId: optionalObjectIdQuery,
    dateFrom: optionalQueryDate("dateFrom"),
    dateTo: optionalQueryDate("dateTo"),
    sortOrder: z
      .enum(["desc", "asc"], {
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
      defaultValue: 20,
    }),
  })
  .strict()
  .refine(validateDateRange, {
    path: ["dateFrom"],
    message: "dateFrom cannot be later than dateTo.",
  });

export const listLoginHistoryQuerySchema = z
  .object({
    eventType: z
      .enum(["", "all", ...LOGIN_HISTORY_EVENT_TYPES], {
        error: "Invalid login-history eventType filter.",
      })
      .optional()
      .default(""),
    outcome: z
      .enum(["", "all", ...AUDIT_EVENT_OUTCOMES], {
        error: "outcome must be success, failure, or all.",
      })
      .optional()
      .default(""),
    actorUserId: optionalObjectIdQuery,
    targetUserId: optionalObjectIdQuery,
    dateFrom: optionalQueryDate("dateFrom"),
    dateTo: optionalQueryDate("dateTo"),
    sortOrder: z
      .enum(["desc", "asc"], {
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
      defaultValue: 20,
    }),
  })
  .strict()
  .refine(validateDateRange, {
    path: ["dateFrom"],
    message: "dateFrom cannot be later than dateTo.",
  });
