import CustomerNotification from "../../models/customerNotification.model.js";
import logger from "../../utils/logger.js";

/**
 * Records non-sensitive application status and document workflow notifications
 * for the owning customer. Never writes OTPs, PANs, Aadhaar, or file URLs.
 */
export const notifyCustomerApplicationEvent = async ({
  customerId,
  enquiryId,
  referenceId,
  eventType,
  title,
  message,
  requestId = null,
}) => {
  if (!customerId || !enquiryId || !referenceId) {
    return null;
  }

  try {
    const record = await CustomerNotification.create({
      customerId,
      enquiryId,
      referenceId,
      eventType,
      title: String(title || "Application Update").slice(0, 140),
      message: String(message || "").slice(0, 500),
      channel: "in_app",
      deliveryStatus: "recorded",
    });

    logger.info(
      {
        component: "customer-notification",
        event: eventType,
        referenceId,
        requestId,
      },
      "Customer application notification recorded"
    );

    return record;
  } catch (err) {
    logger.error(
      {
        component: "customer-notification",
        event: "customer_notification_failed",
        referenceId,
        requestId,
        errMessage: err?.message || "Unknown error",
      },
      "Failed to persist customer application notification cleanly"
    );
    return null;
  }
};
