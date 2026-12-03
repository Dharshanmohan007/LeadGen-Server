import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import mongoose from "mongoose";

process.env.NODE_ENV = "test";

const {
  getDashboardUrlForRole,
  getTelegramConfig,
  sanitizeDashboardUrl,
} = await import("../src/config/telegram.config.js");
const {
  buildNewLeadNotificationMessage,
  escapeTelegramHtml,
  notifyAdminsAboutNewEnquiry,
} = await import("../src/modules/notification/notification.service.js");
const { sendTelegramMessage } = await import(
  "../src/modules/telegram/telegram.service.js"
);
const { default: Notification } = await import(
  "../src/models/notification.model.js"
);
const { default: PortalNotification } = await import(
  "../src/models/portalNotification.model.js"
);
const { default: User } = await import("../src/models/user.model.js");

const SAVED_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_READY_STATE_DESCRIPTOR = Object.getOwnPropertyDescriptor(
  mongoose.connection,
  "readyState"
);

const ORIGINAL_USER_FIND = User.find;
const ORIGINAL_NOTIFICATION_FIND_ONE = Notification.findOne;
const ORIGINAL_NOTIFICATION_CREATE = Notification.create;
const ORIGINAL_NOTIFICATION_UPDATE = Notification.findByIdAndUpdate;
const ORIGINAL_PORTAL_BULK_WRITE = PortalNotification.bulkWrite;

function setMockReadyState(state) {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => state,
  });
}

/**
 * Verifies balanced Telegram HTML formatting tags (`<b>`, `<code>`, `<i>`) and
 * ensures no raw unescaped `<` or `>` characters remain outside allowed tags.
 */
function assertValidTelegramHtml(html) {
  const withoutAllowedTags = html.replace(/<\/?(b|code|i)>/g, "");
  assert.equal(
    /[<>]/.test(withoutAllowedTags),
    false,
    `Unescaped angle bracket found outside allowed HTML tags: ${withoutAllowedTags}`
  );

  const stack = [];
  const tagRegex = /<\/?(b|code|i)>/g;
  let match;
  while ((match = tagRegex.exec(html)) !== null) {
    const token = match[0];
    const tag = match[1];
    if (token.startsWith("</")) {
      const top = stack.pop();
      assert.equal(top, tag, `Mismatched closing tag ${token}`);
    } else {
      stack.push(tag);
    }
  }
  assert.equal(stack.length, 0, `Unclosed Telegram HTML tags: ${stack.join(", ")}`);
}

beforeEach(() => {
  process.env = { ...SAVED_ENV, NODE_ENV: "test" };
});

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  User.find = ORIGINAL_USER_FIND;
  Notification.findOne = ORIGINAL_NOTIFICATION_FIND_ONE;
  Notification.create = ORIGINAL_NOTIFICATION_CREATE;
  Notification.findByIdAndUpdate = ORIGINAL_NOTIFICATION_UPDATE;
  PortalNotification.bulkWrite = ORIGINAL_PORTAL_BULK_WRITE;

  if (ORIGINAL_READY_STATE_DESCRIPTOR) {
    Object.defineProperty(
      mongoose.connection,
      "readyState",
      ORIGINAL_READY_STATE_DESCRIPTOR
    );
  }
});

after(() => {
  process.env = SAVED_ENV;
});

describe("MUKTIVA Telegram Notification Redesign & Security", () => {
  it("1-7. renders exact MUKTIVA branding, details, dashboard URL, footer, and valid Telegram HTML", () => {
    const message = buildNewLeadNotificationMessage({
      referenceId: "LF-20261203-MUK101",
      loanType: "Personal Loan",
      city: "Bengaluru",
      dashboardUrl: "https://lead-generation-clinet.vercel.app/dsa/dashboard",
    });

    const expected = [
      "🏦 <b>MUKTIVA</b>",
      "<code>LEAD MANAGEMENT SYSTEM</code>",
      "",
      "━━━━━━━━━━━━━━━━━━━━",
      "",
      "🆕 <b>NEW LOAN APPLICATION</b>",
      "",
      "<b>📋 APPLICATION DETAILS</b>",
      "",
      "▪️ Application ID: <code>LF-20261203-MUK101</code>",
      "▪️ Loan Type: Personal Loan",
      "▪️ Location: Bengaluru",
      "▪️ Status: 🟡 Pending Review",
      "",
      "━━━━━━━━━━━━━━━━━━━━",
      "",
      "<b>🔔 NEW LEAD RECEIVED</b>",
      "",
      "A new customer loan enquiry has been submitted successfully.",
      "",
      "👉 <b>Open MUKTIVA Dashboard:</b>",
      "https://lead-generation-clinet.vercel.app/dsa/dashboard",
      "",
      "━━━━━━━━━━━━━━━━━━━━",
      "",
      "<i>Muktiva Lead Management System</i>",
      "<i>Because Every Lead Matters.</i>",
    ].join("\n");

    assert.equal(message, expected);
    assertValidTelegramHtml(message);
  });

  it("8. escapes HTML injection payloads and blocks unsafe dashboard URLs", () => {
    process.env.FRONTEND_URL = "https://lead-generation-clinet.vercel.app";
    process.env.CLIENT_URL =
      "https://lead-generation-clinet.vercel.app,http://localhost:5173";

    const message = buildNewLeadNotificationMessage({
      referenceId: 'LF-2026<script>alert(1)</script>&"TEST"',
      loanType: "Personal & <Priority> 'Loan'",
      city: "<b>Mumbai</b>\nMalad & West",
      dashboardUrl: "javascript:alert('xss')",
    });

    assert.equal(message.includes("<script>"), false);
    assert.equal(message.includes("javascript:"), false);
    assert.ok(
      message.includes(
        "▪️ Application ID: <code>LF-2026&lt;script&gt;alert(1)&lt;/script&gt;&amp;&quot;TEST&quot;</code>"
      )
    );
    assert.ok(
      message.includes(
        "▪️ Loan Type: Personal &amp; &lt;Priority&gt; &#39;Loan&#39;"
      )
    );
    assert.ok(
      message.includes("▪️ Location: &lt;b&gt;Mumbai&lt;/b&gt; Malad &amp; West")
    );
    assert.ok(
      message.includes("https://lead-generation-clinet.vercel.app/dsa/dashboard")
    );
    assertValidTelegramHtml(message);

    // URL validation checks directly via telegram.config utilities
    assert.equal(
      sanitizeDashboardUrl("data:text/html,<script>", "https://muktiva.app/dsa/dashboard"),
      "https://muktiva.app/dsa/dashboard"
    );
    assert.equal(
      sanitizeDashboardUrl("https://user:secret@evil.test/dsa", "https://muktiva.app/dsa/dashboard"),
      "https://muktiva.app/dsa/dashboard"
    );

    const cfg = getTelegramConfig();
    assert.equal(
      cfg.dsaDashboardUrl,
      "https://lead-generation-clinet.vercel.app/dsa/dashboard"
    );
    assert.equal(
      cfg.adminDashboardUrl,
      "https://lead-generation-clinet.vercel.app/super-admin/dashboard"
    );
    assert.equal(
      escapeTelegramHtml("A & B <C> \"D\" 'E'"),
      "A &amp; B &lt;C&gt; &quot;D&quot; &#39;E&#39;"
    );
  });

  it("9. excludes all customer PII and financial/identity fields even from full Mongoose-style enquiries", () => {
    const fullEnquiryWithPii = {
      _id: "656f1234567890abcdef1234",
      referenceId: "LF-20261203-PII001",
      name: "Dharshan Kumar",
      mobile: "9876543210",
      city: "Hyderabad",
      employment: "Salaried",
      income: 95000,
      company: "Confidential Tech Pvt Ltd",
      experience: "2–5 years",
      amount: 750000,
      emi: 12500,
      purpose: "Medical expenses",
      pan: "ABCDE1234F",
      aadhaar: "123456789012",
      otp: "458912",
      bankAccount: "HDFC000998877",
      status: "new",
    };

    const message = buildNewLeadNotificationMessage(
      fullEnquiryWithPii,
      "https://lead-generation-clinet.vercel.app/super-admin/dashboard"
    );

    const forbiddenValues = [
      "Dharshan Kumar",
      "9876543210",
      "95000",
      "Confidential Tech Pvt Ltd",
      "2–5 years",
      "750000",
      "12500",
      "Medical expenses",
      "ABCDE1234F",
      "123456789012",
      "458912",
      "HDFC000998877",
    ];

    for (const sensitive of forbiddenValues) {
      assert.equal(
        message.includes(sensitive),
        false,
        `Forbidden sensitive field leaked in Telegram message: ${sensitive}`
      );
    }

    assert.ok(message.includes("<code>LF-20261203-PII001</code>"));
    assert.ok(message.includes("▪️ Loan Type: Personal Loan"));
    assert.ok(message.includes("▪️ Location: Hyderabad"));
    assert.ok(message.includes("▪️ Status: 🟡 Pending Review"));
  });

  it("10. preserves recipient selection, role dashboard URLs, HTML parse_mode, logging, and delivery behavior", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "123456789:TEST_BOT_TOKEN_FOR_UNIT_TESTS";
    process.env.TELEGRAM_BOT_USERNAME = "MuktivaTestBot";
    process.env.TELEGRAM_WEBHOOK_SECRET = "super-strong-webhook-secret-123456";
    process.env.FRONTEND_URL = "https://lead-generation-clinet.vercel.app";
    delete process.env.DSA_DASHBOARD_URL;
    delete process.env.ADMIN_DASHBOARD_URL;

    setMockReadyState(1);

    const queriesSeen = [];
    const portalBulkOps = [];
    const createdLogs = [];
    const updatedLogs = [];
    const sentPayloads = [];

    const mockEligibleAdmins = [
      {
        _id: "dsa_admin_1",
        role: "dsa",
        telegram: { chatId: "111111" },
      },
      {
        _id: "super_admin_1",
        role: "super_admin",
        telegram: { chatId: "222222" },
      },
    ];

    User.find = (filter) => {
      queriesSeen.push(filter);
      return {
        select: async () => mockEligibleAdmins,
      };
    };

    PortalNotification.bulkWrite = async (operations) => {
      portalBulkOps.push(...operations);
      return { upsertedCount: operations.length };
    };

    Notification.findOne = async () => null;
    Notification.create = async (doc) => {
      const created = { _id: `notif_${createdLogs.length + 1}`, ...doc };
      createdLogs.push(created);
      return created;
    };
    Notification.findByIdAndUpdate = async (id, update) => {
      updatedLogs.push({ id, update });
      return {};
    };

    globalThis.fetch = async (url, init) => {
      assert.ok(String(url).endsWith("/sendMessage"));
      const parsedBody = JSON.parse(init.body);
      sentPayloads.push(parsedBody);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          result: { message_id: 900 + sentPayloads.length },
        }),
      };
    };

    const enquiry = {
      _id: "enquiry_obj_1",
      referenceId: "LF-20261203-RECV99",
      name: "Secret Applicant",
      mobile: "9998887776",
      city: "Chennai",
      income: 120000,
      emi: 15000,
      amount: 500000,
      purpose: "Education",
      status: "new",
    };

    const result = await notifyAdminsAboutNewEnquiry(enquiry, "website");

    assert.deepEqual(result, {
      sent: 2,
      failed: 0,
      skipped: 0,
      portalCreated: 2,
    });

    // Verify existing recipient eligibility filter remains intact
    const telegramRecipientQuery = queriesSeen.find((q) =>
      Object.prototype.hasOwnProperty.call(q, "telegram.isConnected")
    );
    assert.deepEqual(telegramRecipientQuery, {
      role: { $in: ["dsa", "super_admin"] },
      status: "active",
      "telegram.isConnected": true,
      "telegram.notificationsEnabled": true,
      "telegram.chatId": { $nin: [null, ""] },
    });

    // Both DSA and Super Admin received role-specific HTML messages without PII
    assert.equal(sentPayloads.length, 2);

    const dsaPayload = sentPayloads.find((p) => p.chat_id === "111111");
    const adminPayload = sentPayloads.find((p) => p.chat_id === "222222");

    assert.ok(dsaPayload);
    assert.ok(adminPayload);
    assert.equal(dsaPayload.parse_mode, "HTML");
    assert.equal(adminPayload.parse_mode, "HTML");
    assert.equal(dsaPayload.disable_web_page_preview, true);
    assert.ok(
      dsaPayload.text.includes(
        "https://lead-generation-clinet.vercel.app/dsa/dashboard"
      )
    );
    assert.ok(
      adminPayload.text.includes(
        "https://lead-generation-clinet.vercel.app/super-admin/dashboard"
      )
    );
    assert.ok(dsaPayload.text.includes("<code>LF-20261203-RECV99</code>"));
    assert.ok(dsaPayload.text.includes("▪️ Location: Chennai"));
    assert.equal(dsaPayload.text.includes("Secret Applicant"), false);
    assert.equal(dsaPayload.text.includes("9998887776"), false);
    assert.equal(dsaPayload.text.includes("120000"), false);
    assert.equal(dsaPayload.text.includes("15000"), false);
    assert.equal(dsaPayload.text.includes("500000"), false);
    assertValidTelegramHtml(dsaPayload.text);
    assertValidTelegramHtml(adminPayload.text);

    // Portal notifications and Notification logs created for both recipients
    assert.equal(portalBulkOps.length, 2);
    assert.equal(createdLogs.length, 2);
    assert.equal(updatedLogs.length, 2);
    assert.equal(updatedLogs[0].update.$set.status, "sent");

    // Plain-text sendTelegramMessage calls without parseMode keep parse_mode omitted
    sentPayloads.length = 0;
    const plainRes = await sendTelegramMessage({
      chatId: "333333",
      text: "Plain webhook reply",
    });
    assert.equal(plainRes.ok, true);
    assert.equal(sentPayloads[0].parse_mode, undefined);
    assert.equal(
      getDashboardUrlForRole("super_admin"),
      "https://lead-generation-clinet.vercel.app/super-admin/dashboard"
    );
  });
});
