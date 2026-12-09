const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/**
 * Clean backend integration boundary for authorised credit bureau (CIBIL) APIs.
 *
 * Configuration requirements (must remain unset until an approved bureau agreement
 * and credentials are supplied by the owner):
 * - CREDIT_BUREAU_PROVIDER: "transunion_cibil" | "crif" | "experian" (default unconfigured)
 * - CREDIT_BUREAU_API_BASE_URL: Official HTTPS bureau endpoint supplied by provider
 * - CREDIT_BUREAU_CLIENT_ID: Provider-issued client identifier
 * - CREDIT_BUREAU_API_KEY: Provider-issued credential secret (never committed)
 * - PAN_ENCRYPTION_KEY: 32-byte key if approved persistent encrypted PAN storage is required
 */
export const CREDIT_BUREAU_REQUIRED_ENV = Object.freeze([
  "CREDIT_BUREAU_PROVIDER",
  "CREDIT_BUREAU_API_BASE_URL",
  "CREDIT_BUREAU_CLIENT_ID",
  "CREDIT_BUREAU_API_KEY",
]);

export const normalizePan = (rawPan) =>
  typeof rawPan === "string" ? rawPan.trim().toUpperCase() : "";

export const isValidPanFormat = (rawPan) => PAN_REGEX.test(normalizePan(rawPan));

/**
 * Masks a valid PAN for UI/admin display and non-sensitive audit views (`ABXXXXX23F`).
 * Never returns raw PAN.
 */
export const maskPan = (rawPan) => {
  const normalized = normalizePan(rawPan);
  if (!PAN_REGEX.test(normalized)) {
    return "";
  }
  return `${normalized.slice(0, 2)}XXXXXX${normalized.slice(8)}`;
};

export const getCreditBureauConfigStatus = (env = process.env) => {
  const provider = env.CREDIT_BUREAU_PROVIDER?.trim() || "";
  const apiBaseUrl = env.CREDIT_BUREAU_API_BASE_URL?.trim() || "";
  const clientId = env.CREDIT_BUREAU_CLIENT_ID?.trim() || "";
  const apiKey = env.CREDIT_BUREAU_API_KEY?.trim() || "";

  const isConfigured = Boolean(
    provider &&
      provider.toLowerCase() !== "none" &&
      apiBaseUrl.startsWith("https://") &&
      clientId &&
      apiKey
  );

  return {
    configured: isConfigured,
    provider: isConfigured ? provider : "unconfigured",
    requiredConfig: [...CREDIT_BUREAU_REQUIRED_ENV],
  };
};

let customBureauAdapterForTest = null;

export const setCreditBureauAdapterForTest = (adapter) => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Credit bureau test adapter can only be set in NODE_ENV=test.");
  }
  customBureauAdapterForTest = adapter;
};

/**
 * Evaluates bureau readiness for a consented customer enquiry without ever
 * fabricating CIBIL scores, report payloads, or fake bureau successes.
 */
export const evaluateCreditBureauStatus = async ({
  enquiryId = null,
  customerId = null,
  bureauConsentAccepted = false,
  panProvided = false,
} = {}) => {
  if (!bureauConsentAccepted || !panProvided) {
    return {
      status: "PENDING_CONSENT",
      reportRetrieved: false,
      liveBureauFetch: false,
      score: null,
      provider: "unconfigured",
      message:
        "Separate credit bureau consent and valid PAN input are required before bureau evaluation.",
    };
  }

  if (customBureauAdapterForTest) {
    return customBureauAdapterForTest({
      enquiryId,
      customerId,
      bureauConsentAccepted,
      panProvided,
    });
  }

  const configStatus = getCreditBureauConfigStatus();
  if (!configStatus.configured) {
    return {
      status: "CIBIL_INTEGRATION_NOT_CONFIGURED",
      reportRetrieved: false,
      liveBureauFetch: false,
      score: null,
      provider: "unconfigured",
      message:
        "Credit bureau API integration is not configured yet. No live CIBIL report was fetched or scored.",
      requiredConfig: configStatus.requiredConfig,
    };
  }

  // Authorised HTTPS provider transport hook must be implemented once provider
  // API contract, WSDL/REST schema, and mTLS/IP allowlist are supplied.
  return {
    status: "CIBIL_INTEGRATION_NOT_CONFIGURED",
    reportRetrieved: false,
    liveBureauFetch: false,
    score: null,
    provider: configStatus.provider,
    message:
      "Authorised credit bureau client adapter awaits final provider API endpoint mapping. No live report retrieved.",
    requiredConfig: configStatus.requiredConfig,
  };
};
