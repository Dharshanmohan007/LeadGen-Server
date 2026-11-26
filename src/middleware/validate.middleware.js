/**
 * Reusable Zod request-body validation middleware.
 *
 * Why validate on the backend even though React validates on the client:
 * Browser checks can be bypassed via curl, Postman, or modified requests.
 * Running Zod here guarantees only cleanly typed, allowlisted fields reach
 * the controller and database service layer.
 */
export const validateBody = (schema) => {
  return (req, res, next) => {
    const result = schema.safeParse(req.body ?? {});

    if (!result.success) {
      const formattedErrors = result.error.issues.map((issue) => ({
        field: issue.path.length > 0 ? issue.path.join(".") : "body",
        message: issue.message,
      }));

      const primaryMessage =
        formattedErrors.length === 1
          ? formattedErrors[0].message
          : `Validation failed: ${formattedErrors[0].message}`;

      const validationError = new Error(primaryMessage);
      validationError.statusCode = 400;
      validationError.errors = formattedErrors;

      return next(validationError);
    }

    // Replace req.body with Zod's validated, allowlisted output (extra keys stripped)
    req.validatedBody = result.data;
    req.body = result.data;

    return next();
  };
};
