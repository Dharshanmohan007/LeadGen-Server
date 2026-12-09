import express from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../../middleware/auth.middleware.js";
import {
  protectedUnauthIpLimiter,
  superAdminLimiter,
} from "../../middleware/rateLimit.middleware.js";
import {
  strictObjectIdSchema,
  validateBody,
  validateParams,
  validateQuery,
} from "../../middleware/validate.middleware.js";
import Session from "../../models/session.model.js";
import User from "../../models/user.model.js";
import {
  extractRequestAuditContext,
  queryAuditLogs,
  recordAuditEvent,
} from "../audit/audit.service.js";
import {
  listAuditLogsQuerySchema,
  listLoginHistoryQuerySchema,
} from "../audit/audit.validator.js";
import { sanitizeUserForClient } from "../auth/auth.service.js";
import {
  adminDocumentReviewParamSchema,
  createAdminDocumentRequestSchema,
  customerDocumentParamSchema,
  reviewAdminDocumentSchema,
} from "../customer/customer.validator.js";
import {
  createEnquiryDocumentRequestHandler,
  getAdminEnquiryDocumentDownloadHandler,
  listEnquiryDocumentRequestsHandler,
  reviewEnquiryDocumentRequestHandler,
} from "../dsa/dsa.controller.js";
import {
  dsaEnquiryDetailQuerySchema,
  dsaEnquiryIdParamSchema,
} from "../dsa/dsa.validator.js";
import {
  getTelegramGroupsDiagnosticsForSuperAdmin,
  listTelegramGroupsForSuperAdmin,
  updateTelegramGroupStatusBySuperAdmin,
} from "../telegram/telegram.service.js";

const router = express.Router();

const listAdminsQuerySchema = z
  .object({
    role: z
      .enum(["", "all", "dsa", "super_admin"], {
        error: "role must be dsa, super_admin, or all.",
      })
      .optional()
      .default(""),
    status: z
      .enum(["", "all", "pending", "active", "inactive"], {
        error: "status must be pending, active, inactive, or all.",
      })
      .optional()
      .default(""),
  })
  .strict();

const adminIdParamSchema = z
  .object({
    id: strictObjectIdSchema,
  })
  .strict();

const updateAdminStatusSchema = z.object({
  status: z.enum(["pending", "active", "inactive"], {
    error: "Status must be pending, active, or inactive.",
  }),
});

const listTelegramGroupsQuerySchema = z
  .object({
    status: z
      .enum(["", "all", "pending", "active", "disabled", "removed"], {
        error: "status must be pending, active, disabled, removed, or all.",
      })
      .optional()
      .default(""),
  })
  .strict();

const updateTelegramGroupStatusSchema = z
  .object({
    status: z.enum(["active", "disabled", "removed"], {
      error: "Status must be active, disabled, or removed.",
    }),
    notificationsEnabled: z.boolean().optional(),
  })
  .strict();

router.use(
  protectedUnauthIpLimiter,
  requireAuth,
  requireRole("super_admin"),
  superAdminLimiter
);

/**
 * GET /api/super-admin/admins
 * Lists DSA and admin accounts for Super Admin review & approval.
 */
router.get(
  "/admins",
  validateQuery(listAdminsQuerySchema),
  async (req, res) => {
    const query = req.validatedQuery || {};
    const filter = {};
    if (["dsa", "super_admin"].includes(query.role)) {
      filter.role = query.role;
    }
    if (["pending", "active", "inactive"].includes(query.status)) {
      filter.status = query.status;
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
  }
);

/**
 * PATCH /api/super-admin/admins/:id/status
 * Approves or deactivates a DSA account. Prevents self-modification and
 * unauthorized changes to other Super Admin accounts, and revokes sessions
 * whenever an account leaves active status.
 */
router.patch(
  "/admins/:id/status",
  validateParams(adminIdParamSchema),
  validateBody(updateAdminStatusSchema),
  async (req, res) => {
    const { id: targetId } = req.validatedParams || req.params;
    const { status } = req.validatedBody || req.body;
    const targetUser = await User.findById(targetId);

    if (!targetUser) {
      const notFound = new Error("Admin account not found.");
      notFound.statusCode = 404;
      notFound.errorCode = "NOT_FOUND";
      throw notFound;
    }

    const requestContext = extractRequestAuditContext(req);
    const actorId = String(req.user._id || req.user.id);
    if (String(targetUser._id) === actorId) {
      await recordAuditEvent({
        eventType: "security.admin_protection_blocked",
        category: "security",
        actorUserId: actorId,
        actorRole: "super_admin",
        targetUserId: targetUser._id,
        action: "update_admin_status",
        outcome: "failure",
        requestContext,
        metadata: {
          errorCode: "SELF_MODIFICATION_FORBIDDEN",
          reason: "self_modification_forbidden",
        },
      });
      const selfErr = new Error(
        "Super Admin cannot modify their own account status."
      );
      selfErr.statusCode = 403;
      selfErr.errorCode = "SELF_MODIFICATION_FORBIDDEN";
      throw selfErr;
    }

    if (targetUser.role !== "dsa") {
      await recordAuditEvent({
        eventType: "security.admin_protection_blocked",
        category: "security",
        actorUserId: actorId,
        actorRole: "super_admin",
        targetUserId: targetUser._id,
        action: "update_admin_status",
        outcome: "failure",
        requestContext,
        metadata: {
          errorCode: "SUPER_ADMIN_PROTECTED",
          reason: "peer_super_admin_protected",
        },
      });
      const peerProtectErr = new Error(
        "Forbidden: Super Admin accounts cannot be modified through this endpoint."
      );
      peerProtectErr.statusCode = 403;
      peerProtectErr.errorCode = "SUPER_ADMIN_PROTECTED";
      throw peerProtectErr;
    }

    const previousStatus = targetUser.status;
    targetUser.status = status;
    if (status === "active" && !targetUser.approvedAt) {
      targetUser.approvedAt = new Date();
    }
    await targetUser.save();

    if (status !== "active") {
      await Session.deleteMany({ userId: targetUser._id });
    }

    let statusEventType = "account.dsa_status_updated";
    if (previousStatus === "pending" && status === "active") {
      statusEventType = "account.dsa_approved";
    } else if (previousStatus === "pending" && status === "inactive") {
      statusEventType = "account.dsa_rejected";
    } else if (status === "inactive" && previousStatus !== "inactive") {
      statusEventType = "account.dsa_deactivated";
    } else if (previousStatus === "inactive" && status === "active") {
      statusEventType = "account.dsa_activated";
    }

    await recordAuditEvent({
      eventType: statusEventType,
      category: "account",
      actorUserId: actorId,
      actorRole: "super_admin",
      targetUserId: targetUser._id,
      action: statusEventType.replace("account.", ""),
      outcome: "success",
      requestContext,
      metadata: {
        fromStatus: previousStatus,
        toStatus: status,
        sessionsRevoked: status !== "active",
      },
    });

    return res.status(200).json({
      success: true,
      message: `Account status updated to ${status}.`,
      data: { user: sanitizeUserForClient(targetUser) },
    });
  }
);

/**
 * GET /api/super-admin/audit-logs
 * Strictly restricted to active Super Admin sessions with Zod-validated filters & bounds.
 */
router.get(
  "/audit-logs",
  validateQuery(listAuditLogsQuerySchema),
  async (req, res) => {
    const data = await queryAuditLogs({
      query: req.validatedQuery || {},
      loginHistoryOnly: false,
    });
    return res.status(200).json({
      success: true,
      data,
    });
  }
);

/**
 * GET /api/super-admin/login-history
 * Reuses AuditLog records to expose authentication/session history without duplication.
 */
router.get(
  "/login-history",
  validateQuery(listLoginHistoryQuerySchema),
  async (req, res) => {
    const data = await queryAuditLogs({
      query: req.validatedQuery || {},
      loginHistoryOnly: true,
    });
    return res.status(200).json({
      success: true,
      data,
    });
  }
);

/**
 * GET /api/super-admin/telegram-groups
 * Lists dynamically registered Telegram groups for Super Admin approval/management.
 */
router.get(
  "/telegram-groups",
  validateQuery(listTelegramGroupsQuerySchema),
  async (req, res) => {
    const query = req.validatedQuery || {};
    const data = await listTelegramGroupsForSuperAdmin({
      status: query.status || "all",
    });

    return res.status(200).json({
      success: true,
      data,
    });
  }
);

/**
 * GET /api/super-admin/telegram-groups/diagnostics
 * Returns sanitized Telegram group discovery counts, bot/webhook config booleans,
 * and recent group delivery attempt logs (never exposes tokens or PII).
 */
router.get("/telegram-groups/diagnostics", async (req, res) => {
  const data = await getTelegramGroupsDiagnosticsForSuperAdmin();

  return res.status(200).json({
    success: true,
    data,
  });
});

/**
 * PATCH /api/super-admin/telegram-groups/:id/status
 * Authorizes (`active`), disables, or removes a discovered Telegram group.
 */
router.patch(
  "/telegram-groups/:id/status",
  validateParams(adminIdParamSchema),
  validateBody(updateTelegramGroupStatusSchema),
  async (req, res) => {
    const { id: groupId } = req.validatedParams || req.params;
    const { status, notificationsEnabled } = req.validatedBody || req.body;
    const actorId = req.user?._id || req.user?.id;

    const result = await updateTelegramGroupStatusBySuperAdmin({
      groupId,
      status,
      notificationsEnabled,
      actorUserId: actorId,
    });

    await recordAuditEvent({
      eventType: "account.telegram_group_updated",
      category: "account",
      actorUserId: actorId,
      actorRole: "super_admin",
      action: "telegram_group_updated",
      outcome: "success",
      requestContext: extractRequestAuditContext(req),
      metadata: {
        groupId: String(groupId),
        fromStatus: result.previousStatus,
        toStatus: result.group?.status,
        notificationsEnabled: result.group?.notificationsEnabled,
      },
    });

    return res.status(200).json({
      success: true,
      message: `Telegram group status updated to ${status}.`,
      data: { group: result.group },
    });
  }
);

// Super Admin document workflow access & signed inspection routes
router.get(
  "/enquiries/:id/document-requests",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  listEnquiryDocumentRequestsHandler
);
router.post(
  "/enquiries/:id/document-requests",
  validateParams(dsaEnquiryIdParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  validateBody(createAdminDocumentRequestSchema),
  createEnquiryDocumentRequestHandler
);
router.patch(
  "/enquiries/:id/document-requests/:requestId/review",
  validateParams(adminDocumentReviewParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  validateBody(reviewAdminDocumentSchema),
  reviewEnquiryDocumentRequestHandler
);
router.get(
  "/enquiries/:id/documents/:docId/download-url",
  validateParams(customerDocumentParamSchema),
  validateQuery(dsaEnquiryDetailQuerySchema),
  getAdminEnquiryDocumentDownloadHandler
);

export default router;
