import Enquiry from "../../models/enquiry.model.js";
import { generateReferenceId } from "../../utils/generateReference.js";
import logger from "../../utils/logger.js";
import {
  notifyAdminsAboutNewEnquiry,
  triggerNewEnquiryNotifications,
} from "../notification/notification.service.js";

const MAX_REFERENCE_GENERATION_ATTEMPTS = 5;

/**
 * Checks whether a Mongoose/MongoDB error is specifically a duplicate-key
 * collision on the `referenceId` unique index.
 */
export const isDuplicateReferenceError = (error) => {
  if (!error || error.code !== 11000) return false;
  if (error.keyPattern && error.keyPattern.referenceId) return true;
  return String(error.message || "").includes("referenceId");
};

/**
 * Builds the consent evidence object stored alongside each enquiry.
 * Partner identity is read from environment config so no fictional lender
 * name is ever fabricated in database records.
 */
export const buildConsentEvidence = (acceptedAt, customPurpose) => {
  const configuredPartner = process.env.LENDING_PARTNER_NAME?.trim();
  const policyVersion =
    process.env.PRIVACY_POLICY_VERSION?.trim() ||
    "v1.0-pending-partner-config";

  return {
    accepted: true,
    acceptedAt,
    policyVersion,
    purpose:
      customPurpose ||
      "Personal loan enquiry processing and authorized partner follow-up",
    recipient:
      configuredPartner ||
      "UNCONFIGURED — Partner identity must be configured via LENDING_PARTNER_NAME before production",
  };
};

/**
 * Persists a validated customer enquiry inside MongoDB.
 *
 * Why database operations belong in the service layer:
 * Separating business rules (allowlisting, reference ID generation, collision
 * retries, and consent evidence) from HTTP request/response handling keeps the
 * controller thin, easier to test, and simple to reuse across future workflows.
 */
export const createEnquiry = async (enquiryData, options = {}) => {
  const requestId = options?.requestId || null;
  if (enquiryData?.consent !== true) {
    const consentError = new Error(
      "Customer consent must be accepted before creating an enquiry."
    );
    consentError.statusCode = 400;
    throw consentError;
  }

  // Explicitly allowlist customer-submitted fields; never forward raw req.body,
  // client-supplied reference IDs, status overrides, or internal assignments.
  const allowlistedFields = {
    name: enquiryData.name,
    mobile: enquiryData.mobile,
    city: enquiryData.city,
    employment: enquiryData.employment,
    income: enquiryData.income,
    company: enquiryData.company,
    experience: enquiryData.experience,
    amount: enquiryData.amount,
    emi: enquiryData.emi,
    purpose: enquiryData.purpose,
  };

  const consentEvidence = buildConsentEvidence(new Date());

  // Retry only if the randomly generated referenceId collides with an existing record
  for (
    let attempt = 1;
    attempt <= MAX_REFERENCE_GENERATION_ATTEMPTS;
    attempt += 1
  ) {
    const referenceId = generateReferenceId();

    try {
      const savedEnquiry = await Enquiry.create({
        ...allowlistedFields,
        referenceId,
        status: "new",
        consent: consentEvidence,
      });

      // Trigger notifications only after MongoDB confirms the enquiry save.
      // On serverless Vercel, await safely before responding so Lambda doesn't freeze background I/O.
      if (process.env.VERCEL === "1") {
        await notifyAdminsAboutNewEnquiry(savedEnquiry, "website", {
          requestId,
        }).catch((notifyError) => {
          logger.error(
            {
              component: "enquiry",
              event: "serverless_notification_failed",
              requestId,
              referenceId: savedEnquiry?.referenceId || null,
              errMessage: notifyError?.message || "Unknown error",
            },
            "Serverless notification dispatch failed after enquiry save"
          );
        });
      } else {
        triggerNewEnquiryNotifications(savedEnquiry, "website", { requestId });
      }

      return {
        referenceId: savedEnquiry.referenceId,
        status: savedEnquiry.status,
        createdAt: savedEnquiry.createdAt,
      };
    } catch (error) {
      if (
        isDuplicateReferenceError(error) &&
        attempt < MAX_REFERENCE_GENERATION_ATTEMPTS
      ) {
        continue;
      }

      if (isDuplicateReferenceError(error)) {
        const collisionError = new Error(
          "Unable to allocate a unique enquiry reference ID. Please try again."
        );
        collisionError.statusCode = 500;
        throw collisionError;
      }

      throw error;
    }
  }
};
