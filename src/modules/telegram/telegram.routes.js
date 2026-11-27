import express from "express";
import rateLimit from "express-rate-limit";
import { requireAuth, requireRole } from "../../middleware/auth.middleware.js";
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

const linkGenerationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message:
      "Too many Telegram link requests. Please wait a few minutes and try again.",
  },
});

// Authenticated admin endpoints (scoped strictly to req.user)
router.post(
  "/link",
  requireAuth,
  requireRole("dsa", "super_admin"),
  linkGenerationLimiter,
  requestTelegramLink
);

router.get(
  "/status",
  requireAuth,
  requireRole("dsa", "super_admin"),
  getTelegramStatus
);

router.patch(
  "/notifications",
  requireAuth,
  requireRole("dsa", "super_admin"),
  validateBody(updateTelegramNotificationsSchema),
  updateTelegramNotifications
);

router.delete(
  "/disconnect",
  requireAuth,
  requireRole("dsa", "super_admin"),
  disconnectTelegram
);

// Public webhook endpoint protected via X-Telegram-Bot-Api-Secret-Token verification
router.post("/webhook", handleTelegramWebhook);

export default router;
