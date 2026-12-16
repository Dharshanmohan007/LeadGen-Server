import logger, {
  isProductionRuntime,
  redactSensitiveText,
} from "../utils/logger.js";

const DEFAULT_ERROR_CODES = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "CONFLICT",
  413: "PAYLOAD_TOO_LARGE",
  415: "UNSUPPORTED_MEDIA_TYPE",
  422: "UNPROCESSABLE_ENTITY",
  429: "RATE_LIMITED",
  500: "INTERNAL_SERVER_ERROR",
  503: "SERVICE_UNAVAILABLE",
};

const isDatabaseConnectivityError = (err) => {
  if (!err) return false;
  if (err.code === "DB_CONFIG_MISSING") return true;
  return [
    "MongoServerSelectionError",
    "MongoNetworkError",
    "MongoTimeoutError",
    "MongooseServerSelectionError",
  ].includes(err.name);
};

/**
 * Fallback middleware for any route that does not match registered endpoints.
 * Forwards a 404 error to the centralized error handler below.
 */
const notFound = (req, res, next) => {
  const safePath = String(req.originalUrl || "/").split("?")[0];
  const error = new Error(`Route not found: ${safePath}`);
  error.statusCode = 404;
  error.errorCode = "ROUTE_NOT_FOUND";
  next(error);
};

/**
 * Centralized Express error handler.
 * Sanitizes errors, enforces consistent error codes, logs redacted diagnostics
 * via Pino, and prevents stack trace or credential leakage in production.
 */
const errorHandler = (err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  const isProd = isProductionRuntime();

  let statusCode =
    err.statusCode ||
    err.status ||
    (res.statusCode && res.statusCode !== 200 ? res.statusCode : 500);

  let errorCode =
    err.errorCode || DEFAULT_ERROR_CODES[statusCode] || "INTERNAL_SERVER_ERROR";
  let message = err.message || "Something went wrong. Please try again.";
  let errors = Array.isArray(err.errors) ? err.errors : undefined;

  // Handle malformed JSON request bodies
  if (err.type === "entity.parse.failed") {
    statusCode = 400;
    errorCode = "INVALID_JSON";
    message = "Invalid JSON request body. Please verify your payload syntax.";
  }

  // Handle oversized request payloads
  if (err.type === "entity.too.large" || statusCode === 413) {
    statusCode = 413;
    errorCode = "PAYLOAD_TOO_LARGE";
    message = "Request payload exceeds the maximum allowed size.";
  }

  // Handle invalid MongoDB ObjectId cast errors cleanly without exposing internals
  if (err.name === "CastError") {
    statusCode = 400;
    errorCode = "INVALID_ID";
    message = "Invalid identifier format.";
    errors = undefined;
  }

  // Sanitize Mongoose schema validation / strict-mode errors
  if (err.name === "ValidationError" || err.name === "StrictModeError") {
    statusCode = 400;
    errorCode = "VALIDATION_ERROR";
    message = "Submitted data failed validation.";
  }

  // Handle MongoDB duplicate-key errors without exposing collection or index names
  if (err.code === 11000) {
    statusCode = 409;
    errorCode = "DUPLICATE_RESOURCE";
    message = "A conflicting record already exists. Please try submitting again.";
  }

  // Handle MongoDB connection / timeout failures safely without clobbering
  // explicit non-DB 503 error codes (e.g., OTP_PROVIDER_NOT_CONFIGURED, STORAGE_NOT_CONFIGURED)
  if (isDatabaseConnectivityError(err) || (statusCode === 503 && !err.errorCode)) {
    statusCode = 503;
    errorCode = "DATABASE_UNAVAILABLE";
    message =
      err.expose && err.message
        ? err.message
        : "Database connection unavailable. Please try again shortly.";
  }

  if (statusCode === 400 && !err.errorCode && errors?.length) {
    errorCode = "VALIDATION_ERROR";
  } else if (statusCode === 401) {
    errorCode = err.errorCode || "UNAUTHORIZED";
  } else if (statusCode === 403) {
    errorCode = err.errorCode || "FORBIDDEN";
  } else if (statusCode === 429) {
    errorCode = err.errorCode || "RATE_LIMITED";
  }

  const requestMeta = {
    errorCode,
    statusCode,
    method: req.method,
    path: String(req.originalUrl || "/").split("?")[0],
    errMessage: redactSensitiveText(err.message),
    ...(err.rateLimitPolicy && { policy: err.rateLimitPolicy }),
    ...(err.retryAfterSeconds !== undefined && {
      retryAfterSeconds: err.retryAfterSeconds,
    }),
    ...(statusCode === 429 && {
      actorRole: req.user?.role || "anonymous",
    }),
  };

  if (statusCode >= 500) {
    logger.error(
      {
        ...requestMeta,
        errName: err.name,
        stack: redactSensitiveText(err.stack),
      },
      "Unhandled server error"
    );
  } else if (
    statusCode === 401 ||
    statusCode === 403 ||
    statusCode === 415 ||
    statusCode === 429
  ) {
    logger.warn(requestMeta, "Security-relevant HTTP rejection");
  } else {
    logger.info(requestMeta, "Client request rejected");
  }

  // Never expose raw internal 500 error messages or stack traces in production
  const safeClientMessage =
    statusCode >= 500 && statusCode !== 503 && isProd && !err.expose
      ? "Something went wrong. Please try again."
      : redactSensitiveText(message);

  return res.status(statusCode).json({
    success: false,
    message: safeClientMessage,
    errorCode,
    ...(err.retryAfterSeconds !== undefined && {
      retryAfterSeconds: err.retryAfterSeconds,
    }),
    ...(errors && errors.length > 0 && { errors }),
    ...(!isProd &&
      process.env.NODE_ENV === "development" &&
      statusCode >= 500 && {
        stack: redactSensitiveText(err.stack),
      }),
  });
};

export { notFound, errorHandler };
