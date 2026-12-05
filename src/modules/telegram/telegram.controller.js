import {
  createLinkingTokenForAdmin,
  disconnectTelegramForAdmin,
  getTelegramStatusForAdmin,
  updateTelegramNotificationsForAdmin,
  validateWebhookSecret,
} from "./telegram.service.js";
import logger from "../../utils/logger.js";
import { processTelegramWebhookUpdate } from "./telegramWebhookUpdate.service.js";

const getAuthenticatedAdminId = (req) => req.user?._id || req.user?.id;

/**
 * POST /api/telegram/link
 * Issues a single-use 10-minute Telegram deep link bound to the signed-in admin.
 */
export const requestTelegramLink = async (req, res) => {
  const adminId = getAuthenticatedAdminId(req);
  const linkData = await createLinkingTokenForAdmin(adminId);

  return res.status(200).json({
    success: true,
    message: "Telegram linking URL generated successfully.",
    data: linkData,
  });
};

/**
 * GET /api/telegram/status
 * Returns Telegram connection and notification state for the signed-in admin.
 */
export const getTelegramStatus = async (req, res) => {
  const adminId = getAuthenticatedAdminId(req);
  const statusData = await getTelegramStatusForAdmin(adminId);

  return res.status(200).json({
    success: true,
    data: statusData,
  });
};

/**
 * PATCH /api/telegram/notifications
 * Enables or disables lead notifications strictly for the signed-in admin.
 */
export const updateTelegramNotifications = async (req, res) => {
  const adminId = getAuthenticatedAdminId(req);
  const { enabled } = req.validatedBody || req.body;
  const updated = await updateTelegramNotificationsForAdmin(adminId, enabled);

  return res.status(200).json({
    success: true,
    message: updated.notificationsEnabled
      ? "Telegram notifications enabled."
      : "Telegram notifications disabled.",
    data: updated,
  });
};

/**
 * DELETE /api/telegram/disconnect
 * Unlinks the signed-in admin's Telegram chat ID.
 */
export const disconnectTelegram = async (req, res) => {
  const adminId = getAuthenticatedAdminId(req);
  const updated = await disconnectTelegramForAdmin(adminId);

  return res.status(200).json({
    success: true,
    message: "Telegram account disconnected.",
    data: updated,
  });
};

/**
 * POST /api/telegram/webhook
 * Receives Bot API webhook updates authenticated via Telegram's secret header.
 */
export const handleTelegramWebhook = async (req, res) => {
  const secretHeader = req.get("x-telegram-bot-api-secret-token");

  if (!validateWebhookSecret(secretHeader)) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized webhook request.",
    });
  }

  let result;
  try {
    result = await processTelegramWebhookUpdate(req.body);
  } catch (error) {
    if (error?.statusCode === 400) {
      return res.status(400).json({
        success: false,
        message: "Invalid Telegram webhook payload.",
      });
    }

    logger.error(
      {
        component: "telegram",
        event: "webhook_update_failed",
        requestId: req.requestId || null,
        errorCode: error?.code === "WEBHOOK_LEASE_LOST"
          ? "WEBHOOK_LEASE_LOST"
          : "WEBHOOK_PROCESSING_FAILED",
      },
      "Telegram webhook update processing failed"
    );
    return res.status(500).json({ ok: false });
  }

  if (result.state === "in_progress") {
    res.setHeader("Retry-After", "1");
    return res.status(503).json({ ok: false });
  }

  // Processed updates and already-processed duplicates use the same acknowledgement.
  return res.status(200).json({ ok: true });
};
