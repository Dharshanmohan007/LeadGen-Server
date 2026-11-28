import express from "express";
import { requireAuth, requireRole } from "../../middleware/auth.middleware.js";
import {
  protectedUnauthIpLimiter,
  telegramAdminLimiter,
  telegramLinkLimiter,
  telegramWebhookLimiter,
} from "../../middleware/rateLimit.middleware.js";
import { validateBody } from "../../middleware/validate.middleware.js";
import {
  disconnectTelegram,
  getTelegramStatus,
  handleTelegramWebhook,
  requestTelegramLink,
  updateTelegramNotifications,
} from "./telegram.controller.js";
import { updateTelegramNotificationsSchema } from "./telegram.validator.js";

const router = express.Router();

// Authenticated admin endpoints (scoped strictly to req.user)
router.post(
  "/link",
  protectedUnauthIpLimiter,
  requireAuth,
  requireRole("dsa", "super_admin"),
  telegramLinkLimiter,
  requestTelegramLink
);

router.get(
  "/status",
  protectedUnauthIpLimiter,
  requireAuth,
  requireRole("dsa", "super_admin"),
  telegramAdminLimiter,
  getTelegramStatus
);

router.patch(
  "/notifications",
  protectedUnauthIpLimiter,
  requireAuth,
  requireRole("dsa", "super_admin"),
  telegramAdminLimiter,
  validateBody(updateTelegramNotificationsSchema),
  updateTelegramNotifications
);

router.delete(
  "/disconnect",
  protectedUnauthIpLimiter,
  requireAuth,
  requireRole("dsa", "super_admin"),
  telegramAdminLimiter,
  disconnectTelegram
);

// Public webhook endpoint protected via X-Telegram-Bot-Api-Secret-Token verification
router.post("/webhook", telegramWebhookLimiter, handleTelegramWebhook);

export default router;
