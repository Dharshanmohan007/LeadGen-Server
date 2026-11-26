/**
 * Fallback middleware for any route that does not match registered endpoints.
 * Forwards a 404 error to the centralized error handler below.
 */
const notFound = (req, res, next) => {
  const error = new Error(`Route not found: ${req.originalUrl}`);
  error.statusCode = 404;
  next(error);
};

/**
 * Centralized Express error handler.
 * Keeping error formatting in one place prevents leaking MongoDB internals,
 * credentials, or inconsistent JSON structures across routes.
 */
const errorHandler = (err, req, res, next) => {
  let statusCode =
    err.statusCode ||
    err.status ||
    (res.statusCode && res.statusCode !== 200 ? res.statusCode : 500);

  let message = err.message || "Internal Server Error";
  const errors = Array.isArray(err.errors) ? err.errors : undefined;

  // Handle malformed JSON bodies sent by clients before reaching route handlers
  if (err.type === "entity.parse.failed") {
    statusCode = 400;
    message = "Invalid JSON request body. Please verify your payload syntax.";
  }

  // Sanitize Mongoose schema validation errors so internal field paths stay clean
  if (err.name === "ValidationError") {
    statusCode = 400;
    message = "Submitted enquiry data failed database validation.";
  }

  // Handle any unhandled MongoDB duplicate-key errors without exposing index details
  if (err.code === 11000) {
    statusCode = 409;
    message = "A conflicting record already exists. Please try submitting again.";
  }

  res.status(statusCode).json({
    success: false,
    message,
    ...(errors && errors.length > 0 && { errors }),
    // Never expose internal stack traces on 4xx client errors or in production
    ...(process.env.NODE_ENV === "development" &&
      statusCode >= 500 && {
        stack: err.stack,
      }),
  });
};

export { notFound, errorHandler };
