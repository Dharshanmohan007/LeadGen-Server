import mongoose from "mongoose";
import { z } from "zod";

const OBJECT_ID_HEX_REGEX = /^[a-fA-F0-9]{24}$/;
const REFERENCE_ID_REGEX = /^LF-\d{8}-[A-Z0-9]{8}$/;

export const isStrictObjectId = (value) =>
  typeof value === "string" &&
  OBJECT_ID_HEX_REGEX.test(value) &&
  mongoose.Types.ObjectId.isValid(value);

export const isEnquiryIdentifier = (value) =>
  typeof value === "string" &&
  (isStrictObjectId(value) || REFERENCE_ID_REGEX.test(value));

export const strictObjectIdSchema = z
  .string({ error: "Identifier must be a string." })
  .trim()
  .refine((val) => isStrictObjectId(val), {
    message: "Invalid identifier format.",
  });

export const enquiryIdentifierSchema = z
  .string({ error: "Enquiry identifier must be a string." })
  .trim()
  .refine((val) => isEnquiryIdentifier(val), {
    message: "Invalid enquiry identifier format.",
  });

/**
 * Recursively detects MongoDB operator keys (starting with `$`) or dotted path
 * keys inside untrusted request payloads, query objects, or params.
 */
export const findUnsafeMongoOperatorPath = (value, currentPath = "") => {
  if (!value || typeof value !== "object") {
    return null;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const nested = findUnsafeMongoOperatorPath(
        value[i],
        `${currentPath}[${i}]`
      );
      if (nested) return nested;
    }
    return null;
  }

  for (const key of Object.keys(value)) {
    if (key.startsWith("$") || key.includes(".")) {
      return currentPath ? `${currentPath}.${key}` : key;
    }
    const nestedPath = currentPath ? `${currentPath}.${key}` : key;
    const nested = findUnsafeMongoOperatorPath(value[key], nestedPath);
    if (nested) return nested;
  }

  return null;
};

const createValidationError = ({
  issues,
  defaultField,
  errorCode = "VALIDATION_ERROR",
}) => {
  const formattedErrors = issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join(".") : defaultField,
    message: issue.message,
  }));

  const primaryMessage =
    formattedErrors.length === 1
      ? formattedErrors[0].message
      : `Validation failed: ${formattedErrors[0].message}`;

  const validationError = new Error(primaryMessage);
  validationError.statusCode = 400;
  validationError.errorCode = errorCode;
  validationError.errors = formattedErrors;
  return validationError;
};

/**
 * Reusable Zod request-body validation middleware.
 * Rejects MongoDB operator keys and ensures only allowlisted fields reach controllers.
 */
export const validateBody = (schema) => {
  return (req, res, next) => {
    const rawBody = req.body ?? {};
    const unsafePath = findUnsafeMongoOperatorPath(rawBody);
    if (unsafePath) {
      return next(
        createValidationError({
          issues: [
            {
              path: [unsafePath],
              message: "Invalid or disallowed request field.",
            },
          ],
          defaultField: "body",
        })
      );
    }

    const result = schema.safeParse(rawBody);
    if (!result.success) {
      return next(
        createValidationError({
          issues: result.error.issues,
          defaultField: "body",
        })
      );
    }

    req.validatedBody = result.data;
    req.body = result.data;
    return next();
  };
};

/**
 * Reusable Zod URL-parameter validation middleware (e.g., :id routes).
 * Flags invalid identifier formats cleanly with 400 INVALID_ID.
 */
export const validateParams = (schema) => {
  return (req, res, next) => {
    const rawParams = req.params ?? {};
    const unsafePath = findUnsafeMongoOperatorPath(rawParams);
    if (unsafePath) {
      return next(
        createValidationError({
          issues: [
            {
              path: [unsafePath],
              message: "Invalid URL parameter.",
            },
          ],
          defaultField: "params",
          errorCode: "INVALID_ID",
        })
      );
    }

    const result = schema.safeParse(rawParams);
    if (!result.success) {
      const hasIdIssue = result.error.issues.some((issue) =>
        issue.path.some((p) => String(p).toLowerCase().includes("id"))
      );
      return next(
        createValidationError({
          issues: result.error.issues,
          defaultField: "params",
          errorCode: hasIdIssue ? "INVALID_ID" : "VALIDATION_ERROR",
        })
      );
    }

    req.validatedParams = result.data;
    req.params = result.data;
    return next();
  };
};

/**
 * Reusable Zod query-parameter validation middleware.
 * Note: Express 5 exposes `req.query` as a getter, so validated data is stored
 * on `req.validatedQuery` without mutating `req.query`.
 */
export const validateQuery = (schema) => {
  return (req, res, next) => {
    const rawQuery = req.query ?? {};
    const unsafePath = findUnsafeMongoOperatorPath(rawQuery);
    if (unsafePath) {
      return next(
        createValidationError({
          issues: [
            {
              path: [unsafePath],
              message: "Unsupported or unsafe query parameter.",
            },
          ],
          defaultField: "query",
        })
      );
    }

    const result = schema.safeParse(rawQuery);
    if (!result.success) {
      return next(
        createValidationError({
          issues: result.error.issues,
          defaultField: "query",
        })
      );
    }

    req.validatedQuery = result.data;
    return next();
  };
};
