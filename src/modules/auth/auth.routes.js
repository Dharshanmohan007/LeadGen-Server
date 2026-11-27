import express from "express";
import rateLimit from "express-rate-limit";
import { requireAuth } from "../../middleware/auth.middleware.js";
import { validateBody } from "../../middleware/validate.middleware.js";
import {
  changePassword,
  forgotPassword,
  getCurrentUser,
  loginDsa,
  loginSuperAdmin,
  logout,
  resetPassword,
  signupDsa,
} from "./auth.controller.js";
import {
  changePasswordSchema,
  dsaSignupSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
} from "./auth.validator.js";

const router = express.Router();

const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 25,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message:
      "Too many authentication attempts from this IP. Please wait a few minutes and try again.",
  },
});

router.post(
  "/dsa/signup",
  authRateLimiter,
  validateBody(dsaSignupSchema),
  signupDsa
);

router.post(
  "/dsa/login",
  authRateLimiter,
  validateBody(loginSchema),
  loginDsa
);

router.post(
  "/super-admin/login",
  authRateLimiter,
  validateBody(loginSchema),
  loginSuperAdmin
);

router.post("/logout", logout);
router.get("/me", requireAuth, getCurrentUser);

router.post(
  "/forgot-password",
  authRateLimiter,
  validateBody(forgotPasswordSchema),
  forgotPassword
);

router.post(
  "/reset-password",
  authRateLimiter,
  validateBody(resetPasswordSchema),
  resetPassword
);

router.post(
  "/change-password",
  requireAuth,
  validateBody(changePasswordSchema),
  changePassword
);

export default router;
