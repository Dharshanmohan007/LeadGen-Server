import express from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../../middleware/auth.middleware.js";
import { validateBody } from "../../middleware/validate.middleware.js";
import Session from "../../models/session.model.js";
import User from "../../models/user.model.js";
import { sanitizeUserForClient } from "../auth/auth.service.js";

const router = express.Router();

const updateAdminStatusSchema = z.object({
  status: z.enum(["pending", "active", "inactive"], {
    error: "Status must be pending, active, or inactive.",
  }),
});

router.use(requireAuth, requireRole("super_admin"));

/**
 * GET /api/super-admin/admins
 * Lists DSA and admin accounts for Super Admin review & approval.
 */
router.get("/admins", async (req, res) => {
  const filter = {};
  if (["dsa", "super_admin"].includes(req.query.role)) {
    filter.role = req.query.role;
  }
  if (["pending", "active", "inactive"].includes(req.query.status)) {
    filter.status = req.query.status;
  }

  const users = await User.find(filter)
    .sort({ createdAt: -1 })
    .select(
      "_id name email mobile city companyName role status approvedAt lastLoginAt createdAt telegram"
    );

  return res.status(200).json({
    success: true,
    data: { items: users.map(sanitizeUserForClient) },
  });
});

/**
 * PATCH /api/super-admin/admins/:id/status
 * Approves or deactivates a DSA account. Revokes sessions when deactivated.
 */
router.patch(
  "/admins/:id/status",
  validateBody(updateAdminStatusSchema),
  async (req, res) => {
    const { status } = req.validatedBody || req.body;
    const targetUser = await User.findById(req.params.id);

    if (!targetUser) {
      const notFound = new Error("Admin account not found.");
      notFound.statusCode = 404;
      throw notFound;
    }

    if (
      String(targetUser._id) === String(req.user._id || req.user.id) &&
      status !== "active"
    ) {
      const selfErr = new Error(
        "Super Admin cannot deactivate their own active account."
      );
      selfErr.statusCode = 400;
      throw selfErr;
    }

    targetUser.status = status;
    if (status === "active" && !targetUser.approvedAt) {
      targetUser.approvedAt = new Date();
    }
    await targetUser.save();

    if (status !== "active") {
      await Session.deleteMany({ userId: targetUser._id });
    }

    return res.status(200).json({
      success: true,
      message: `Account status updated to ${status}.`,
      data: { user: sanitizeUserForClient(targetUser) },
    });
  }
);

export default router;
