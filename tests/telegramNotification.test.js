import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import mongoose from "mongoose";

process.env.NODE_ENV = "test";

const {
  getTelegramConfig,
  sanitizeDashboardUrl,
} = await import("../src/config/telegram.config.js");
const {
  buildGroupLeadNotificationMessage,
  buildNewLeadNotificationMessage,
  escapeTelegramHtml,
  formatInrAmount,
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
const { default: TelegramGroup } = await import(
  "../src/models/telegramGroup.model.js"
);
const { default: User } = await import("../src/models/user.model.js");

const SAVED_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_READY_STATE_DESCRIPTOR = Object.getOwnPropertyDescriptor(
  mongoose.connection,
  "readyState"
);

const ORIGINAL_USER_FIND = User.find;
const ORIGINAL_GROUP_FIND = TelegramGroup.find;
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
  delete process.env.TELEGRAM_GROUP_CHAT_ID;
});

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  User.find = ORIGINAL_USER_FIND;
  TelegramGroup.find = ORIGINAL_GROUP_FIND;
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

describe("MUKTIVA Telegram Notification Structured Layout & Security", () => {
  it("1-7. renders exact requested MUKTIVA customer, loan, location, status, and footer sections", () => {
    const message = buildNewLeadNotificationMessage({
      name: "Deva",
      mobile: "9876543210",
      loanType: "Personal Loan",
      amount: 800000,
      income: 75000,
      emi: 30000,
      city: "Bangalore",
      referenceId: "LF-20261203-MUK4484",
      status: "new",
    });

    const expected = [
      "🏦 <b>MUKTIVA</b>",
      "<code>LEAD MANAGEMENT SYSTEM</code>",
      "",
      "━━━━━━━━━━━━━━━━━━━━",
      "",
      "🆕 <b>NEW LOAN APPLICATION</b>",
      "",
      "<b>👤 CUSTOMER DETAILS</b>",
      "",
      "▪️ Name: Deva",
      "▪️ Phone: 9876543210",
      "",
      "━━━━━━━━━━━━━━━━━━━━",
      "",
      "<b>💰 LOAN INFORMATION</b>",
      "",
      "▪️ Loan Type: Personal Loan",
      "▪️ Requested Amount: ₹8,00,000",
      "▪️ Monthly Salary: ₹75,000",
      "▪️ Existing EMI: ₹30,000",
      "",
      "━━━━━━━━━━━━━━━━━━━━",
      "",
      "<b>📍 LOCATION</b>",
      "",
      "▪️ Bangalore",
      "",
      "━━━━━━━━━━━━━━━━━━━━",
      "",
      "<b>📋 APPLICATION DETAILS</b>",
      "",
      "▪️ Application ID: <code>LF-20261203-MUK4484</code>",
      "▪️ Status: 🟡 Pending Review",
      "",
      "━━━━━━━━━━━━━━━━━━━━",
      "",
      "<i>Muktiva Lead Management System</i>",
      "<i>Because Every Lead Matters.</i>",
    ].join("\n");

    assert.equal(message, expected);
    assertValidTelegramHtml(message);
    assert.equal(formatInrAmount(0), "₹0");
    assert.equal(formatInrAmount(null), "Not specified");
  });

  it("8. safely escapes HTML injection payloads and preserves URL safety checks", () => {
    const message = buildNewLeadNotificationMessage({
      name: 'Deva <script>alert(1)</script> & "Son"',
      mobile: "9876543210",
      loanType: "Personal & <Express> 'Loan'",
      amount: 500000,
      income: 60000,
      emi: 0,
      city: "<b>Mumbai</b>\nWest & Suburban",
      referenceId: "LF-2026<bad>&id",
    });

    assert.equal(message.includes("<script>"), false);
    assert.ok(
      message.includes(
        "▪️ Name: Deva &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Son&quot;"
      )
    );
    assert.ok(
      message.includes("▪️ Loan Type: Personal &amp; &lt;Express&gt; &#39;Loan&#39;")
    );
    assert.ok(message.includes("▪️ Existing EMI: ₹0"));
    assert.ok(
      message.includes("▪️ &lt;b&gt;Mumbai&lt;/b&gt; West &amp; Suburban")
    );
    assert.ok(
      message.includes("▪️ Application ID: <code>LF-2026&lt;bad&gt;&amp;id</code>")
    );
    assertValidTelegramHtml(message);

    process.env.FRONTEND_URL = "https://lead-generation-clinet.vercel.app";
    process.env.CLIENT_URL =
      "https://lead-generation-clinet.vercel.app,http://localhost:5173";
    assert.equal(
      sanitizeDashboardUrl("javascript:alert(1)", "https://muktiva.app/dsa/dashboard"),
      "https://muktiva.app/dsa/dashboard"
    );
    assert.equal(
      getTelegramConfig().dsaDashboardUrl,
      "https://lead-generation-clinet.vercel.app/dsa/dashboard"
    );
    assert.equal(
      escapeTelegramHtml("A & B <C> \"D\" 'E'"),
      "A &amp; B &lt;C&gt; &quot;D&quot; &#39;E&#39;"
    );
  });

  it("9. never exposes unrelated identity or internal credential fields if present on objects", () => {
    const message = buildNewLeadNotificationMessage({
      name: "Anita Sharma",
      mobile: "9123456789",
      amount: 300000,
      income: 50000,
      emi: 2500,
      city: "Chennai",
      referenceId: "LF-20261203-CHK1",
      pan: "ABCDE1234F",
      aadhaar: "123456789012",
      otp: "991122",
      bankAccount: "ICICI00012345",
      company: "Private Employer",
    });

    for (const excluded of [
      "ABCDE1234F",
      "123456789012",
      "991122",
      "ICICI00012345",
      "Private Employer",
    ]) {
      assert.equal(message.includes(excluded), false);
    }

    assertValidTelegramHtml(message);
  });

  it("renders the detailed group card from saved enquiry fields and preserves INR decimals", () => {
    const message = buildGroupLeadNotificationMessage({
      name: "Synthetic Applicant",
      mobile: "9876543210",
      purpose: "Personal expenses",
      amount: 2000000,
      income: 50000,
      emi: 50,
      city: "Chennai",
      referenceId: "LF-20261205-GRP101",
    });

    assert.deepEqual(message.split("\n"), [
      "🏦 <b>MUKTIVA</b>",
      "<code>LEAD MANAGEMENT SYSTEM</code>",
      "",
      "🆕 <b>NEW LOAN APPLICATION</b>",
      "",
      "<b>👤 CUSTOMER DETAILS</b>",
      "",
      "▪️ Name: Synthetic Applicant",
      "▪️ Phone: 9876543210",
      "",
      "━━━━━━━━━━━━━━━━━━━━",
      "",
      "<b>💰 LOAN INFORMATION</b>",
      "",
      "▪️ Loan Type: Personal expenses",
      "▪️ Requested Amount: ₹20,00,000",
      "▪️ Monthly Salary: ₹50,000",
      "▪️ Existing EMI: ₹50",
      "",
      "━━━━━━━━━━━━━━━━━━━━",
      "",
      "<b>📍 LOCATION</b>",
      "",
      "▪️ Chennai",
      "",
      "━━━━━━━━━━━━━━━━━━━━",
      "",
      "<b>📋 APPLICATION DETAILS</b>",
      "",
      "▪️ Application ID: <code>LF-20261205-GRP101</code>",
      "▪️ Status: 🟡 Pending Review",
      "",
      "━━━━━━━━━━━━━━━━━━━━",
      "",
      "<i>Muktiva Lead Management System</i>",
      "<i>Because Every Lead Matters.</i>",
    ]);
    assertValidTelegramHtml(message);

    const decimalMessage = buildGroupLeadNotificationMessage({
      amount: 1234567.5,
      income: 50000.25,
      emi: 49.75,
    });
    assert.ok(decimalMessage.includes("▪️ Requested Amount: ₹12,34,567.5"));
    assert.ok(decimalMessage.includes("▪️ Monthly Salary: ₹50,000.25"));
    assert.ok(decimalMessage.includes("▪️ Existing EMI: ₹49.75"));
  });

  it("uses safe placeholders, escapes dynamic HTML, and excludes highly sensitive identifiers from group cards", () => {
    const missing = buildGroupLeadNotificationMessage({});
    for (const placeholder of [
      "▪️ Name: Not provided",
      "▪️ Phone: Not provided",
      "▪️ Loan Type: Not provided",
      "▪️ Requested Amount: Not provided",
      "▪️ Monthly Salary: Not provided",
      "▪️ Existing EMI: Not provided",
      "▪️ Not provided",
      "<code>Not provided</code>",
    ]) {
      assert.ok(missing.includes(placeholder));
    }

    const message = buildGroupLeadNotificationMessage({
      name: 'A <script>alert(1)</script> & "Applicant"',
      mobile: "98765<phone>&",
      purpose: "Education <b>VIP</b> & 'Other'",
      amount: 350000,
      income: 65000,
      emi: 0,
      city: "Chennai <img>\nNorth & West",
      referenceId: "LF-2026<bad>&id",
      pan: "SYNTHETIC_PAN_SECRET",
      aadhaar: "SYNTHETIC_AADHAAR_SECRET",
      otp: "SYNTHETIC_OTP_SECRET",
      password: "SYNTHETIC_PASSWORD_SECRET",
      bankAccount: "SYNTHETIC_BANK_SECRET",
    });

    assert.equal(message.includes("<script>"), false);
    assert.ok(message.includes("A &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Applicant&quot;"));
    assert.ok(message.includes("Education &lt;b&gt;VIP&lt;/b&gt; &amp; &#39;Other&#39;"));
    assert.ok(message.includes("Chennai &lt;img&gt; North &amp; West"));
    assert.ok(message.includes("<code>LF-2026&lt;bad&gt;&amp;id</code>"));
    for (const sensitiveValue of [
      "SYNTHETIC_PAN_SECRET",
      "SYNTHETIC_AADHAAR_SECRET",
      "SYNTHETIC_OTP_SECRET",
      "SYNTHETIC_PASSWORD_SECRET",
      "SYNTHETIC_BANK_SECRET",
    ]) {
      assert.equal(message.includes(sensitiveValue), false);
    }
    assertValidTelegramHtml(message);
  });

  it("10. preserves recipient selection, HTML parse_mode, notification logs, and delivery behavior", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "123456789:TEST_BOT_TOKEN_FOR_UNIT_TESTS";
    process.env.TELEGRAM_BOT_USERNAME = "MuktivaTestBot";
    process.env.TELEGRAM_WEBHOOK_SECRET = "super-strong-webhook-secret-123456";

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

    TelegramGroup.find = () => ({
      select: async () => [],
    });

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
      _id: "enquiry_obj_2",
      referenceId: "LF-20261203-FULL99",
      name: "Deva",
      mobile: "9876543210",
      city: "Bangalore",
      income: 75000,
      emi: 30000,
      amount: 800000,
      purpose: "Personal expenses",
      status: "new",
    };

    const result = await notifyAdminsAboutNewEnquiry(enquiry, "website");

    assert.deepEqual(result, {
      sent: 2,
      failed: 0,
      skipped: 0,
      portalCreated: 2,
      groupSent: 0,
      groupFailed: 0,
      groupSkipped: 0,
    });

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

    assert.equal(sentPayloads.length, 2);
    for (const payload of sentPayloads) {
      assert.equal(payload.parse_mode, "HTML");
      assert.equal(payload.disable_web_page_preview, true);
      assert.ok(payload.text.includes("▪️ Name: Deva"));
      assert.ok(payload.text.includes("▪️ Phone: 9876543210"));
      assert.ok(payload.text.includes("▪️ Loan Type: Personal Loan"));
      assert.ok(payload.text.includes("▪️ Requested Amount: ₹8,00,000"));
      assert.ok(payload.text.includes("▪️ Monthly Salary: ₹75,000"));
      assert.ok(payload.text.includes("▪️ Existing EMI: ₹30,000"));
      assert.ok(payload.text.includes("▪️ Bangalore"));
      assert.ok(payload.text.includes("<code>LF-20261203-FULL99</code>"));
      assertValidTelegramHtml(payload.text);
    }

    assert.equal(portalBulkOps.length, 2);
    assert.equal(createdLogs.length, 2);
    assert.equal(updatedLogs.length, 2);
    assert.equal(updatedLogs[0].update.$set.status, "sent");

    // Plain-text webhook calls omit parse_mode
    sentPayloads.length = 0;
    const plainRes = await sendTelegramMessage({
      chatId: "333333",
      text: "Plain webhook reply",
    });
    assert.equal(plainRes.ok, true);
    assert.equal(sentPayloads[0].parse_mode, undefined);
  });
});
