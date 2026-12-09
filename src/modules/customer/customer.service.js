import ApplicationDraft from "../../models/applicationDraft.model.js";
import Enquiry from "../../models/enquiry.model.js";
import { generateReferenceId } from "../../utils/generateReference.js";
import logger from "../../utils/logger.js";
import { recordAuditEvent } from "../audit/audit.service.js";
import {
  evaluateCreditBureauStatus,
  maskPan,
} from "../credit-bureau/creditBureau.service.js";
import {
  notifyAdminsAboutNewEnquiry,
  triggerNewEnquiryNotifications,
} from "../notification/notification.service.js";
import { notifyCustomerApplicationEvent } from "./customerNotification.service.js";

const MAX_REFERENCE_GENERATION_ATTEMPTS = 5;

const isDuplicateIndexError = (error, fieldName) => {
  if (!error || error.code !== 11000) return false;
  if (error.keyPattern && error.keyPattern[fieldName]) return true;
  return String(error.message || "").includes(fieldName);
};

const getPolicyAndPartnerMeta = () => {
  const configuredPartner = process.env.LENDING_PARTNER_NAME?.trim();
  const policyVersion =
    process.env.PRIVACY_POLICY_VERSION?.trim() ||
    "2026-12-02-v1";

  return {
    policyVersion,
    partnerRecipient:
      configuredPartner ||
      "UNCONFIGURED — Partner identity must be configured via LENDING_PARTNER_NAME before production",
  };
};

export const getCustomerDraft = async (customerId) => {
  const draft = await ApplicationDraft.findOne({ customerId }).lean();
  if (!draft) {
    return null;
  }
  return {
    currentStep: draft.currentStep,
    draftData: draft.draftData || {},
    updatedAt: draft.updatedAt,
  };
};

export const saveCustomerDraft = async ({
  customerId,
  currentStep,
  draftData,
}) => {
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const updated = await ApplicationDraft.findOneAndUpdate(
    { customerId },
    {
      $set: {
        currentStep,
        draftData: draftData || {},
        expiresAt,
      },
    },
    { upsert: true, new: true }
  ).lean();

  return {
    currentStep: updated.currentStep,
    draftData: updated.draftData || {},
    updatedAt: updated.updatedAt,
  };
};

/**
 * Persists a validated OTP-authenticated customer application:
 * - Verifies session customer ownership
 * - Prevents accidental duplicate submission via idempotencyKey
 * - Masks PAN (never persists raw PAN without explicit approved encryption)
 * - Records separate general enquiry consent and CIBIL bureau consent
 * - Evaluates `creditBureau.service.js` honestly (CIBIL_INTEGRATION_NOT_CONFIGURED until API supplied)
 * - Triggers non-PII admin notifications cleanly after persistence
 */
export const submitCustomerEnquiry = async ({
  customer,
  payload,
  requestContext = {},
}) => {
  const requestId = requestContext?.requestId || null;

  if (!customer?._id || !customer.mobile || !customer.mobileVerifiedAt) {
    const authErr = new Error(
      "Verified mobile session is required before submitting an enquiry."
    );
    authErr.statusCode = 401;
    authErr.errorCode = "MOBILE_VERIFICATION_REQUIRED";
    throw authErr;
  }

  if (payload.idempotencyKey) {
    const existing = await Enquiry.findOne({
      idempotencyKey: payload.idempotencyKey,
      customerId: customer._id,
    }).lean();
    if (existing) {
      return {
        referenceId: existing.referenceId,
        status: existing.status,
        cibilStatus: existing.cibilStatus,
        panMasked: existing.panMasked,
        createdAt: existing.createdAt,
        deduplicated: true,
      };
    }
  }

  const now = new Date();
  const { policyVersion, partnerRecipient } = getPolicyAndPartnerMeta();
  const panMasked = maskPan(payload.pan);

  const bureauEvaluation = await evaluateCreditBureauStatus({
    customerId: customer._id,
    bureauConsentAccepted: payload.cibilConsent === true,
    panProvided: Boolean(panMasked),
  });

  const existingLoanSummary = Array.isArray(payload.existingLoanTypes)
    ? payload.existingLoanTypes.join(", ")
    : "";

  const baseEnquiryDoc = {
    customerId: customer._id,
    mobileVerified: true,
    mobileVerifiedAt: customer.mobileVerifiedAt || now,
    name: payload.name,
    mobile: customer.mobile,
    email: payload.email,
    city: payload.city,
    pincode: payload.pincode,
    productType: payload.productType || "Personal Loan",
    employment: payload.employment,
    income: payload.income,
    company: payload.company,
    workLocation: payload.workLocation,
    experience: payload.experience || "1–2 years",
    amount: payload.amount,
    emi: payload.emi,
    purpose: payload.purpose || "Personal expenses",
    hasActiveCreditCards: payload.hasActiveCreditCards || "",
    existingLoanTypes: payload.existingLoanTypes || [],
    existingLoanTypesSummary: existingLoanSummary,
    panMasked,
    panProvided: Boolean(panMasked),
    panStorageMode: "masked_only_pending_approval",
    cibilStatus: bureauEvaluation.status,
    cibilLastCheckedAt: bureauEvaluation.liveBureauFetch ? now : null,
    consent: {
      accepted: true,
      acceptedAt: now,
      policyVersion,
      purpose:
        "Personal loan enquiry processing and authorized lending/distribution partner follow-up",
      recipient: partnerRecipient,
    },
    bureauConsent: {
      accepted: true,
      acceptedAt: now,
      policyVersion,
      purpose:
        "Credit bureau evaluation consent for loan enquiry assessment",
      recipient:
        process.env.CREDIT_BUREAU_PROVIDER?.trim() ||
        "UNCONFIGURED — Authorised credit bureau provider pending setup",
    },
    status: "new",
    source: "website",
    statusHistory: [
      {
        fromStatus: null,
        toStatus: "new",
        changedBy: customer._id,
        changedByName: "Customer (OTP Verified)",
        note: "Customer application submitted via verified OTP flow.",
        changedAt: now,
      },
    ],
    ...(payload.idempotencyKey ? { idempotencyKey: payload.idempotencyKey } : {}),
  };

  for (let attempt = 1; attempt <= MAX_REFERENCE_GENERATION_ATTEMPTS; attempt += 1) {
    const referenceId = generateReferenceId();
    try {
      const saved = await Enquiry.create({
        ...baseEnquiryDoc,
        referenceId,
      });

      // Keep customer profile synchronized safely
      customer.name = payload.name;
      customer.email = payload.email;
      customer.city = payload.city;
      customer.pincode = payload.pincode;
      await customer.save?.().catch(() => {});

      await ApplicationDraft.deleteOne({ customerId: customer._id }).catch(
        () => {}
      );

      await recordAuditEvent({
        eventType: "customer.enquiry_submitted",
        category: "enquiry",
        actorUserId: customer._id,
        actorRole: "customer",
        targetUserId: customer._id,
        action: "customer_enquiry_submitted",
        outcome: "success",
        requestContext,
        metadata: {
          referenceId: saved.referenceId,
          cibilStatus: saved.cibilStatus,
        },
      });

      await recordAuditEvent({
        eventType: "customer.cibil_checked",
        category: "enquiry",
        actorUserId: customer._id,
        actorRole: "customer",
        targetUserId: customer._id,
        action: "cibil_evaluation_status",
        outcome: "success",
        requestContext,
        metadata: {
          referenceId: saved.referenceId,
          cibilStatus: bureauEvaluation.status,
          providerConfigured: bureauEvaluation.liveBureauFetch,
        },
      });

      await notifyCustomerApplicationEvent({
        customerId: customer._id,
        enquiryId: saved._id,
        referenceId: saved.referenceId,
        eventType: "enquiry_submitted",
        title: "Personal loan enquiry received",
        message: `Your enquiry (${saved.referenceId}) has been recorded cleanly. You can track status updates here anytime.`,
        requestId,
      });

      // Dispatch existing admin CRM & Telegram notifications (without PAN or OTP)
      if (process.env.VERCEL === "1") {
        await notifyAdminsAboutNewEnquiry(saved, "website", { requestId }).catch(
          (notifyErr) => {
            logger.error(
              {
                component: "enquiry",
                event: "serverless_notification_failed",
                requestId,
                referenceId: saved.referenceId,
                errMessage: notifyErr?.message || "Unknown error",
              },
              "Serverless admin notification dispatch failed after customer enquiry save"
            );
          }
        );
      } else {
        triggerNewEnquiryNotifications(saved, "website", { requestId });
      }

      return {
        referenceId: saved.referenceId,
        status: saved.status,
        cibilStatus: saved.cibilStatus,
        cibilMessage: bureauEvaluation.message,
        panMasked: saved.panMasked,
        createdAt: saved.createdAt,
      };
    } catch (err) {
      if (isDuplicateIndexError(err, "idempotencyKey") && payload.idempotencyKey) {
        const racedExisting = await Enquiry.findOne({
          idempotencyKey: payload.idempotencyKey,
          customerId: customer._id,
        }).lean();
        if (racedExisting) {
          return {
            referenceId: racedExisting.referenceId,
            status: racedExisting.status,
            cibilStatus: racedExisting.cibilStatus,
            panMasked: racedExisting.panMasked,
            createdAt: racedExisting.createdAt,
            deduplicated: true,
          };
        }
      }
      if (
        isDuplicateIndexError(err, "referenceId") &&
        attempt < MAX_REFERENCE_GENERATION_ATTEMPTS
      ) {
        continue;
      }
      throw err;
    }
  }

  const refErr = new Error(
    "Unable to generate a unique enquiry reference ID. Please try again."
  );
  refErr.statusCode = 500;
  throw refErr;
};
