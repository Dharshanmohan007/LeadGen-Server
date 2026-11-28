import express from "express";
import { requireAuth } from "../../middleware/auth.middleware.js";
import {
  changePasswordLimiter,
  loginLimiter,
  passwordRecoveryLimiter,
  protectedUnauthIpLimiter,
  sessionEndpointLimiter,
  signupLimiter,
} from "../../middleware/rateLimit.middleware.js";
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

router.post(
  "/dsa/signup",
  signupLimiter,
  validateBody(dsaSignupSchema),
  signupDsa
);

router.post(
  "/dsa/login",
  loginLimiter,
  validateBody(loginSchema),
  loginDsa
);

router.post(
  "/super-admin/login",
  loginLimiter,
  validateBody(loginSchema),
  loginSuperAdmin
);

router.post("/logout", sessionEndpointLimiter, logout);
router.get("/me", sessionEndpointLimiter, requireAuth, getCurrentUser);

router.post(
  "/forgot-password",
  passwordRecoveryLimiter,
  validateBody(forgotPasswordSchema),
  forgotPassword
);

router.post(
  "/reset-password",
  passwordRecoveryLimiter,
  validateBody(resetPasswordSchema),
  resetPassword
);

router.post(
  "/change-password",
  protectedUnauthIpLimiter,
  requireAuth,
  changePasswordLimiter,
  validateBody(changePasswordSchema),
  changePassword
);

export default router;
