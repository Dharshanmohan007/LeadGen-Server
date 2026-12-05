import { createEnquiry } from "./enquiry.service.js";

/**
 * Handles public customer enquiry submission requests (POST /api/enquiries).
 *
 * Express 5 automatically forwards any rejected promise from this async handler
 * to the centralized error middleware, so no manual try/catch boilerplate is needed.
 */
export const submitEnquiry = async (req, res) => {
  const validatedData = req.validatedBody || req.body;

  // Wait for MongoDB persistence and official reference ID generation before responding
  const savedSummary = await createEnquiry(validatedData, {
    requestId: req.requestId || null,
  });

  return res.status(201).json({
    success: true,
    message: "Your enquiry has been submitted successfully.",
    data: {
      referenceId: savedSummary.referenceId,
      status: savedSummary.status,
      createdAt: savedSummary.createdAt,
    },
  });
};
