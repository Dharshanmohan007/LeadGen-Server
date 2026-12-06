import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import mongoose from "mongoose";

process.env.NODE_ENV = "test";

const {
  getTelegramConfig,
  isStaticGroupConfigured,
  isTelegramSendConfigured,
  resolveStaticGroupChatId,
} = await import("../src/config/telegram.config.js");
const { validateEnv } = await import("../src/config/env.js");
const { createEnquiry } = await import(
  "../src/modules/enquiry/enquiry.service.js"
);
const {
  buildGroupLeadNotificationMessage,
  notifyAdminsAboutNewEnquiry,
} = await import("../src/modules/notification/notification.service.js");
const {
  getTelegramGroupsDiagnosticsForSuperAdmin,
} = await import("../src/modules/telegram/telegram.service.js");
const { default: logger, sanitizeLogMeta } = await import(
  "../src/utils/logger.js"
);
const { default: Enquiry } = await import("../src/models/enquiry.model.js");
const { default: Notification } = await import(
  "../src/models/notification.model.js"
);
const { default: PortalNotification } = await import(
  "../src/models/portalNotification.model.js"
);
const { default: TelegramGroup } = await import(
  "../src/models/telegramGroup.model.js"
);
const { default: TelegramGroupNotification } = await import(
  "../src/models/telegramGroupNotification.model.js"
);
const { default: User } = await import("../src/models/user.model.js");

const SAVED_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_READY_STATE_DESCRIPTOR = Object.getOwnPropertyDescriptor(
  mongoose.connection,
  "readyState"
);

const ORIGINAL = {
  EnquiryCreate: Enquiry.create,
  UserFind: User.find,
  GroupFind: TelegramGroup.find,
  GroupFindByIdAndUpdate: TelegramGroup.findByIdAndUpdate,
  GroupNotifFind: TelegramGroupNotification.find,
  GroupNotifFindOne: TelegramGroupNotification.findOne,
  GroupNotifCreate: TelegramGroupNotification.create,
  GroupNotifFindOneAndUpdate: TelegramGroupNotification.findOneAndUpdate,
  GroupNotifFindByIdAndUpdate: TelegramGroupNotification.findByIdAndUpdate,
  GroupNotifAggregate: TelegramGroupNotification.aggregate,
  NotifFindOne: Notification.findOne,
  NotifCreate: Notification.create,
  NotifFindByIdAndUpdate: Notification.findByIdAndUpdate,
  PortalBulkWrite: PortalNotification.bulkWrite,
  LoggerWarn: logger.warn,
  LoggerInfo: logger.info,
  LoggerError: logger.error,
};

function setMockReadyState(state) {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => state,
  });
}

function makeChain(items) {
  let result = items;
  return {
    select() {
      return this;
    },
    sort() {
      return this;
    },
    limit(n) {
      if (Array.isArray(result)) result = result.slice(0, n);
      return this;
    },
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
}

describe("MUKTIVA Static Telegram Group Notifications", () => {
  let state;
  let capturedWarnings;

  beforeEach(() => {
    process.env = {
      ...SAVED_ENV,
      NODE_ENV: "test",
      VERCEL: "1",
      TELEGRAM_BOT_TOKEN: "111222333:SYNTHETIC_STATIC_GROUP_TOKEN_987654321",
      TELEGRAM_GROUP_CHAT_ID: "  -1009876543210  ",
      FRONTEND_URL: "https://lead-generation-clinet.vercel.app",
    };
    delete process.env.TELEGRAM_BOT_USERNAME;
    delete process.env.TELEGRAM_WEBHOOK_SECRET;

    setMockReadyState(1);

    state = {
      enquiries: [],
      users: [],
      groups: [],
      groupDeliveries: [],
      adminDeliveries: [],
      portalOps: [],
      fetchCalls: [],
      events: [],
    };
    capturedWarnings = [];

    logger.warn = (meta, msg) => {
      capturedWarnings.push({ meta, msg });
    };

    Enquiry.create = async (doc) => {
      state.events.push("enquiry_saved");
      const saved = {
        ...doc,
        _id: new mongoose.Types.ObjectId(),
        createdAt: new Date("2026-12-06T12:00:00.000Z"),
      };
      state.enquiries.push(saved);
      return saved;
    };

    User.find = () => makeChain(state.users);
    TelegramGroup.find = () => makeChain(state.groups);
    TelegramGroup.findByIdAndUpdate = async (id, update) => ({
      _id: id,
      ...update?.$set,
    });

    TelegramGroupNotification.find = () => makeChain(state.groupDeliveries);
    TelegramGroupNotification.findOne = async (filter = {}) =>
      state.groupDeliveries.find(
        (item) => item.idempotencyKey === filter.idempotencyKey
      ) || null;
    TelegramGroupNotification.create = async (doc) => {
      if (
        state.groupDeliveries.some(
          (item) => item.idempotencyKey === doc.idempotencyKey
        )
      ) {
        const dup = new Error("E11000 duplicate key");
        dup.code = 11000;
        throw dup;
      }
      const created = {
        _id: new mongoose.Types.ObjectId(),
        ...doc,
        createdAt: new Date(),
      };
      state.groupDeliveries.push(created);
      return created;
    };
    TelegramGroupNotification.findByIdAndUpdate = async (id, update = {}) => {
      const target = state.groupDeliveries.find(
        (item) => String(item._id) === String(id)
      );
      if (!target) return null;
      if (update.$set) Object.assign(target, update.$set);
      return target;
    };
    TelegramGroupNotification.findOneAndUpdate = async (
      filter = {},
      update = {}
    ) => {
      const target = state.groupDeliveries.find((item) => {
        if (
          filter._id !== undefined &&
          String(item._id) !== String(filter._id)
        ) {
          return false;
        }
        if (filter.status !== undefined && item.status !== filter.status) {
          return false;
        }
        if (
          filter.isPermanentFailure !== undefined &&
          item.isPermanentFailure !== filter.isPermanentFailure
        ) {
          return false;
        }
        return true;
      });
      if (!target) return null;
      if (update.$set) Object.assign(target, update.$set);
      return target;
    };
    TelegramGroupNotification.aggregate = async () => [];

    Notification.findOne = async (filter = {}) =>
      state.adminDeliveries.find(
        (item) =>
          String(item.enquiryId) === String(filter.enquiryId) &&
          String(item.adminId) === String(filter.adminId) &&
          item.channel === filter.channel
      ) || null;
    Notification.create = async (doc) => {
      const created = { _id: new mongoose.Types.ObjectId(), ...doc };
      state.adminDeliveries.push(created);
      return created;
    };
    Notification.findByIdAndUpdate = async (id, update = {}) => {
      const target = state.adminDeliveries.find(
        (item) => String(item._id) === String(id)
      );
      if (!target) return null;
      if (update.$set) Object.assign(target, update.$set);
      return target;
    };

    PortalNotification.bulkWrite = async (ops) => {
      state.portalOps.push(...ops);
      return { upsertedCount: ops.length };
    };

    globalThis.fetch = async (url, init = {}) => {
      state.events.push("telegram_send");
      const body = init.body ? JSON.parse(init.body) : {};
      state.fetchCalls.push({ url: String(url), body });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          result: { message_id: 7700 + state.fetchCalls.length },
        }),
      };
    };
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    Enquiry.create = ORIGINAL.EnquiryCreate;
    User.find = ORIGINAL.UserFind;
    TelegramGroup.find = ORIGINAL.GroupFind;
    TelegramGroup.findByIdAndUpdate = ORIGINAL.GroupFindByIdAndUpdate;
    TelegramGroupNotification.find = ORIGINAL.GroupNotifFind;
    TelegramGroupNotification.findOne = ORIGINAL.GroupNotifFindOne;
    TelegramGroupNotification.create = ORIGINAL.GroupNotifCreate;
    TelegramGroupNotification.findOneAndUpdate =
      ORIGINAL.GroupNotifFindOneAndUpdate;
    TelegramGroupNotification.findByIdAndUpdate =
      ORIGINAL.GroupNotifFindByIdAndUpdate;
    TelegramGroupNotification.aggregate = ORIGINAL.GroupNotifAggregate;
    Notification.findOne = ORIGINAL.NotifFindOne;
    Notification.create = ORIGINAL.NotifCreate;
    Notification.findByIdAndUpdate = ORIGINAL.NotifFindByIdAndUpdate;
    PortalNotification.bulkWrite = ORIGINAL.PortalBulkWrite;
    logger.warn = ORIGINAL.LoggerWarn;
    logger.info = ORIGINAL.LoggerInfo;
    logger.error = ORIGINAL.LoggerError;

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

  it("1, 2, 3, 4 & 15. delivers to configured TELEGRAM_GROUP_CHAT_ID without linked DSAs, Super Admins, TelegramGroup records, or bot username, and tracks delivery", async () => {
    const cfg = getTelegramConfig();
    assert.equal(cfg.groupChatId, "-1009876543210");
    assert.equal(cfg.groupChatIdConfigured, true);
    assert.equal(cfg.groupChatIdInvalid, false);
    assert.equal(isTelegramSendConfigured(), true);
    assert.equal(isStaticGroupConfigured(), true);

    // Schema permits static group logs with telegramGroupId=null
    const docValidation = new TelegramGroupNotification({
      enquiryId: new mongoose.Types.ObjectId(),
      referenceId: "LF-20261206-SCHEMA1",
      telegramGroupId: null,
      deliverySource: "static_env",
      telegramChatId: "-1009876543210",
      idempotencyKey: "eid:static",
    });
    assert.equal(docValidation.validateSync(), undefined);

    const enquiry = {
      _id: new mongoose.Types.ObjectId(),
      referenceId: "LF-20261206-STAT01",
      name: "Deva",
      mobile: "9876543210",
      purpose: "Personal Loan",
      amount: 800000,
      income: 75000,
      emi: 30000,
      city: "Bangalore",
      status: "new",
    };

    const result = await notifyAdminsAboutNewEnquiry(enquiry, "website");

    assert.deepEqual(result, {
      sent: 0,
      failed: 0,
      skipped: 0,
      portalCreated: 0,
      groupSent: 1,
      groupFailed: 0,
      groupSkipped: 0,
    });

    assert.equal(state.fetchCalls.length, 1);
    assert.equal(state.fetchCalls[0].body.chat_id, "-1009876543210");
    assert.equal(state.fetchCalls[0].body.parse_mode, "HTML");
    assert.deepEqual(state.fetchCalls[0].body.reply_markup, {
      inline_keyboard: [
        [
          {
            text: "View Application",
            url: `https://lead-generation-clinet.vercel.app/dsa/enquiries/${enquiry._id}?source=website`,
          },
        ],
      ],
    });

    assert.equal(state.groupDeliveries.length, 1);
    assert.equal(state.groupDeliveries[0].telegramGroupId, null);
    assert.equal(state.groupDeliveries[0].deliverySource, "static_env");
    assert.equal(state.groupDeliveries[0].status, "sent");
    assert.equal(state.groupDeliveries[0].telegramMessageId, "7701");
    assert.equal(state.groupDeliveries[0].attempts, 1);
    assert.ok(state.groupDeliveries[0].sentAt instanceof Date);

    // Super Admin diagnostics exposes staticGroupConfigured boolean only, never chat ID
    const diag = await getTelegramGroupsDiagnosticsForSuperAdmin();
    assert.equal(diag.config.staticGroupConfigured, true);
    assert.equal(diag.config.staticGroupInvalid, false);
    assert.equal(JSON.stringify(diag).includes("-1009876543210"), false);
  });

  it("5. skips static group safely when TELEGRAM_GROUP_CHAT_ID is missing or invalid and logs sanitized warning", async () => {
    delete process.env.TELEGRAM_GROUP_CHAT_ID;
    assert.deepEqual(resolveStaticGroupChatId(), {
      groupChatId: "",
      groupChatIdConfigured: false,
      groupChatIdInvalid: false,
    });

    const missingResult = await notifyAdminsAboutNewEnquiry({
      _id: new mongoose.Types.ObjectId(),
      referenceId: "LF-20261206-MISS01",
      name: "No Group",
      mobile: "9876543210",
    });
    assert.equal(missingResult.groupSent, 0);
    assert.equal(state.fetchCalls.length, 0);
    assert.ok(
      capturedWarnings.some(
        (entry) => entry.meta?.event === "telegram_static_group_missing"
      )
    );

    capturedWarnings.length = 0;
    process.env.TELEGRAM_GROUP_CHAT_ID = "not_a_valid_group_id";
    assert.deepEqual(resolveStaticGroupChatId(), {
      groupChatId: "",
      groupChatIdConfigured: false,
      groupChatIdInvalid: true,
    });

    const invalidResult = await notifyAdminsAboutNewEnquiry({
      _id: new mongoose.Types.ObjectId(),
      referenceId: "LF-20261206-INV01",
      name: "Invalid Group",
      mobile: "9876543210",
    });
    assert.equal(invalidResult.groupSent, 0);
    assert.equal(state.fetchCalls.length, 0);
    assert.ok(
      capturedWarnings.some(
        (entry) => entry.meta?.event === "telegram_static_group_invalid"
      )
    );
    assert.equal(
      JSON.stringify(capturedWarnings).includes("not_a_valid_group_id"),
      false
    );

    const envCheck = validateEnv({
      NODE_ENV: "development",
      MONGODB_URI: "mongodb://localhost:27017/testdb",
      TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
      TELEGRAM_GROUP_CHAT_ID: "bad_value",
    });
    assert.equal(envCheck.valid, true);
    assert.ok(
      envCheck.warnings.some((w) => w.includes("TELEGRAM_GROUP_CHAT_ID is invalid"))
    );
    assert.equal(JSON.stringify(envCheck).includes("bad_value"), false);

    // Pino log metadata sanitizer redacts any accidental chatId/group ID keys
    const sanitized = sanitizeLogMeta({
      telegram_group_chat_id: "-1009876543210",
      groupChatId: "-1009876543210",
      telegramChatId: "-1009876543210",
      chatId: "-1009876543210",
    });
    assert.equal(sanitized.telegram_group_chat_id, "[REDACTED]");
    assert.equal(sanitized.groupChatId, "[REDACTED]");
    assert.equal(sanitized.telegramChatId, "[REDACTED]");
    assert.equal(sanitized.chatId, "[REDACTED]");
  });

  it("6 & 7. saves enquiry in MongoDB before triggering notification and succeeds even when static group Telegram API fails", async () => {
    globalThis.fetch = async () => {
      state.events.push("telegram_failed");
      return {
        ok: false,
        status: 403,
        json: async () => ({
          ok: false,
          description: "Forbidden: bot was kicked from the supergroup chat",
        }),
      };
    };

    const savedSummary = await createEnquiry({
      name: "Enquiry First",
      mobile: "9876543210",
      city: "Coimbatore",
      employment: "Salaried",
      income: 60000,
      company: "Acme Corp",
      experience: "2-5 years",
      amount: 500000,
      emi: 0,
      purpose: "Personal expenses",
      consent: true,
    });

    assert.equal(state.events[0], "enquiry_saved");
    assert.equal(state.events[1], "telegram_failed");
    assert.ok(savedSummary.referenceId.startsWith("LF-"));
    assert.equal(savedSummary.status, "new");
    assert.equal(state.groupDeliveries.length, 1);
    assert.equal(state.groupDeliveries[0].status, "failed");
    assert.equal(state.groupDeliveries[0].isPermanentFailure, true);
  });

  it("8 & 14. prevents duplicate static-group delivery for repeated triggers or overlapping historical TelegramGroup records while preserving DSA alerts", async () => {
    state.users = [
      {
        _id: new mongoose.Types.ObjectId(),
        role: "dsa",
        status: "active",
        telegram: { chatId: "555111222" },
      },
    ];
    // Same group ID also exists as an active historical dynamic TelegramGroup record
    state.groups = [
      {
        _id: new mongoose.Types.ObjectId(),
        chatId: "-1009876543210",
        chatType: "supergroup",
        groupName: "Historical MUKTIVA Group",
        status: "active",
        notificationsEnabled: true,
      },
    ];

    const enquiry = {
      _id: new mongoose.Types.ObjectId(),
      referenceId: "LF-20261206-DUP01",
      name: "Repeat Guard",
      mobile: "9123456789",
      purpose: "Business Expansion",
      amount: 1250000,
      income: 95000,
      emi: 15000,
      city: "Salem",
      status: "new",
    };

    const first = await notifyAdminsAboutNewEnquiry(enquiry, "website");
    assert.deepEqual(first, {
      sent: 1,
      failed: 0,
      skipped: 0,
      portalCreated: 1,
      groupSent: 1,
      groupFailed: 0,
      groupSkipped: 0,
    });
    assert.equal(
      state.fetchCalls.filter((c) => c.body.chat_id === "-1009876543210").length,
      1
    );
    assert.equal(
      state.fetchCalls.filter((c) => c.body.chat_id === "555111222").length,
      1
    );

    state.fetchCalls.length = 0;
    const second = await notifyAdminsAboutNewEnquiry(enquiry, "website");
    assert.equal(state.fetchCalls.length, 0);
    assert.deepEqual(second, {
      sent: 0,
      failed: 0,
      skipped: 1,
      portalCreated: 1,
      groupSent: 0,
      groupFailed: 0,
      groupSkipped: 1,
    });
    assert.equal(state.groupDeliveries.length, 1);
  });

  it("9, 10, 11, 12 & 13. formats MUKTIVA group card, Indian currency, placeholders, HTML escaping, and excludes sensitive identifiers", () => {
    const formatted = buildGroupLeadNotificationMessage({
      name: 'Deva <Admin> & "Co"',
      mobile: "9876543210",
      loanType: "Home & Renovation",
      requestedAmount: 800000,
      monthlySalary: 75000,
      existingEmi: 30000,
      city: "Bangalore <South>\nStage 2",
      referenceId: "LF-20261206-FMT1",
      pan: "SYNTH_PAN_VALUE",
      aadhaar: "SYNTH_AADHAAR_VALUE",
      otp: "998877",
      password: "SYNTH_PASSWORD_VALUE",
      bankAccount: "SYNTH_BANK_ACCT",
    });

    assert.ok(formatted.includes("▪️ Name: Deva &lt;Admin&gt; &amp; &quot;Co&quot;"));
    assert.ok(formatted.includes("▪️ Phone: 9876543210"));
    assert.ok(formatted.includes("▪️ Loan Type: Home &amp; Renovation"));
    assert.ok(formatted.includes("▪️ Requested Amount: ₹8,00,000"));
    assert.ok(formatted.includes("▪️ Monthly Salary: ₹75,000"));
    assert.ok(formatted.includes("▪️ Existing EMI: ₹30,000"));
    assert.ok(formatted.includes("▪️ Bangalore &lt;South&gt; Stage 2"));
    assert.ok(formatted.includes("<code>LF-20261206-FMT1</code>"));
    assert.ok(formatted.includes("▪️ Status: 🟡 Pending Review"));

    for (const secretVal of [
      "SYNTH_PAN_VALUE",
      "SYNTH_AADHAAR_VALUE",
      "998877",
      "SYNTH_PASSWORD_VALUE",
      "SYNTH_BANK_ACCT",
    ]) {
      assert.equal(formatted.includes(secretVal), false);
    }

    const fallbackCard = buildGroupLeadNotificationMessage({});
    assert.ok(fallbackCard.includes("▪️ Name: Not provided"));
    assert.ok(fallbackCard.includes("▪️ Phone: Not provided"));
    assert.ok(fallbackCard.includes("▪️ Loan Type: Not provided"));
    assert.ok(fallbackCard.includes("▪️ Requested Amount: Not provided"));
    assert.ok(fallbackCard.includes("▪️ Monthly Salary: Not provided"));
    assert.ok(fallbackCard.includes("▪️ Existing EMI: Not provided"));
    assert.ok(fallbackCard.includes("▪️ Not provided"));
    assert.ok(fallbackCard.includes("<code>Not provided</code>"));
  });

  it("Phase 3 (1 & 6). deduplicates overlapping concurrent static group deliveries including E11000 race with exactly one HTTP send", async () => {
    const enquiry = {
      _id: new mongoose.Types.ObjectId(),
      referenceId: "LF-20261206-RACE01",
      name: "Concurrent Applicant",
      mobile: "9876543210",
      purpose: "Personal Loan",
      amount: 500000,
      income: 75000,
      emi: 0,
      city: "Bangalore",
      status: "new",
    };

    // Force two concurrent workers to both pass initial findOne() cleanly and collide on create() E11000
    let initialFindCalls = 0;
    let releaseFirstFind;
    const bothFoundNull = new Promise((resolve) => {
      releaseFirstFind = resolve;
    });
    const baseFindOne = TelegramGroupNotification.findOne;
    TelegramGroupNotification.findOne = async (filter) => {
      initialFindCalls += 1;
      const doc = await baseFindOne(filter);
      if (initialFindCalls === 1) {
        await bothFoundNull;
      } else if (initialFindCalls === 2) {
        releaseFirstFind();
      }
      return doc;
    };

    globalThis.fetch = async (url, init = {}) => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      state.fetchCalls.push({
        url: String(url),
        body: init.body ? JSON.parse(init.body) : {},
      });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          result: { message_id: 8801 },
        }),
      };
    };

    const [resA, resB] = await Promise.all([
      notifyAdminsAboutNewEnquiry(enquiry, "website"),
      notifyAdminsAboutNewEnquiry(enquiry, "website"),
    ]);

    assert.equal(state.fetchCalls.length, 1);
    assert.equal(state.groupDeliveries.length, 1);
    assert.equal(state.groupDeliveries[0].status, "sent");
    assert.equal(resA.groupSent + resB.groupSent, 1);
    assert.equal(resA.groupSkipped + resB.groupSkipped, 1);
  });

  it("Phase 3 (2 & 4). skips existing pending records and permanently failed records without triggering HTTP sends or claims", async () => {
    const pendingEnquiry = {
      _id: new mongoose.Types.ObjectId(),
      referenceId: "LF-20261206-PEND01",
      name: "Pending Row",
      mobile: "9876543210",
      status: "new",
    };
    state.groupDeliveries.push({
      _id: new mongoose.Types.ObjectId(),
      enquiryId: pendingEnquiry._id,
      referenceId: pendingEnquiry.referenceId,
      telegramGroupId: null,
      deliverySource: "static_env",
      telegramChatId: "-1009876543210",
      idempotencyKey: `${String(pendingEnquiry._id)}:-1009876543210`,
      status: "pending",
      isPermanentFailure: false,
      attempts: 0,
    });

    const pendingRes = await notifyAdminsAboutNewEnquiry(
      pendingEnquiry,
      "website"
    );
    assert.equal(state.fetchCalls.length, 0);
    assert.equal(pendingRes.groupSent, 0);
    assert.equal(pendingRes.groupSkipped, 1);
    assert.equal(state.groupDeliveries[0].status, "pending");

    const permFailedEnquiry = {
      _id: new mongoose.Types.ObjectId(),
      referenceId: "LF-20261206-PERM01",
      name: "Perm Fail",
      mobile: "9876543210",
      status: "new",
    };
    let findOneAndUpdateCalls = 0;
    const baseFindOneAndUpdate = TelegramGroupNotification.findOneAndUpdate;
    TelegramGroupNotification.findOneAndUpdate = async (...args) => {
      findOneAndUpdateCalls += 1;
      return baseFindOneAndUpdate(...args);
    };

    state.groupDeliveries.push({
      _id: new mongoose.Types.ObjectId(),
      enquiryId: permFailedEnquiry._id,
      referenceId: permFailedEnquiry.referenceId,
      telegramGroupId: null,
      deliverySource: "static_env",
      telegramChatId: "-1009876543210",
      idempotencyKey: `${String(permFailedEnquiry._id)}:-1009876543210`,
      status: "failed",
      isPermanentFailure: true,
      attempts: 1,
    });

    const permRes = await notifyAdminsAboutNewEnquiry(
      permFailedEnquiry,
      "website"
    );
    assert.equal(state.fetchCalls.length, 0);
    assert.equal(findOneAndUpdateCalls, 0);
    assert.equal(permRes.groupSent, 0);
    assert.equal(permRes.groupSkipped, 1);
  });

  it("Phase 3 (3 & 5). atomically claims a transiently failed record for retry by exactly one concurrent worker", async () => {
    const retryEnquiry = {
      _id: new mongoose.Types.ObjectId(),
      referenceId: "LF-20261206-RTRY01",
      name: "Transient Retry",
      mobile: "9876543210",
      purpose: "Personal Loan",
      amount: 400000,
      income: 60000,
      emi: 0,
      city: "Chennai",
      status: "new",
    };
    const recordId = new mongoose.Types.ObjectId();
    state.groupDeliveries.push({
      _id: recordId,
      enquiryId: retryEnquiry._id,
      referenceId: retryEnquiry.referenceId,
      telegramGroupId: null,
      deliverySource: "static_env",
      telegramChatId: "-1009876543210",
      idempotencyKey: `${String(retryEnquiry._id)}:-1009876543210`,
      status: "failed",
      isPermanentFailure: false,
      attempts: 2,
    });

    // Force both concurrent workers to observe the transient failure concurrently
    // before racing into atomic findOneAndUpdate
    let retryFindCalls = 0;
    let releaseRetryFind;
    const bothSawFailed = new Promise((resolve) => {
      releaseRetryFind = resolve;
    });
    const baseFindOne = TelegramGroupNotification.findOne;
    TelegramGroupNotification.findOne = async (filter) => {
      retryFindCalls += 1;
      const doc = await baseFindOne(filter);
      const snapshot = doc ? { ...doc } : null;
      if (retryFindCalls === 1) {
        await bothSawFailed;
      } else if (retryFindCalls === 2) {
        releaseRetryFind();
      }
      return snapshot;
    };

    const seenClaims = [];
    const baseFindOneAndUpdate = TelegramGroupNotification.findOneAndUpdate;
    TelegramGroupNotification.findOneAndUpdate = async (filter, update) => {
      const claimed = await baseFindOneAndUpdate(filter, update);
      seenClaims.push(Boolean(claimed));
      return claimed;
    };

    const [worker1, worker2] = await Promise.all([
      notifyAdminsAboutNewEnquiry(retryEnquiry, "website"),
      notifyAdminsAboutNewEnquiry(retryEnquiry, "website"),
    ]);

    assert.equal(retryFindCalls, 2);
    assert.equal(state.fetchCalls.length, 1);
    assert.deepEqual(seenClaims, [true, false]);
    assert.equal(worker1.groupSent + worker2.groupSent, 1);
    assert.equal(worker1.groupSkipped + worker2.groupSkipped, 1);
    assert.equal(state.groupDeliveries[0].status, "sent");
    assert.equal(state.groupDeliveries[0].attempts, 3);
    assert.equal(state.groupDeliveries[0].isPermanentFailure, false);
  });

  it("Phase 3 (6 & 7). E11000 fallback never double-sends and TelegramGroupNotification declares explicit partial index name & filter", async () => {
    // 6. Simulate E11000 collision when idempotencyKey exists as pending OR returns null
    const collidingEnquiry = {
      _id: new mongoose.Types.ObjectId(),
      referenceId: "LF-20261206-DUP11000",
      name: "Dup Guard",
      mobile: "9876543210",
      status: "new",
    };
    let findCalls = 0;
    TelegramGroupNotification.findOne = async () => {
      findCalls += 1;
      return findCalls === 1
        ? null
        : {
            _id: new mongoose.Types.ObjectId(),
            status: "pending",
            isPermanentFailure: false,
          };
    };
    TelegramGroupNotification.create = async () => {
      const dup = new Error("E11000 duplicate key error");
      dup.code = 11000;
      throw dup;
    };

    const raceRes = await notifyAdminsAboutNewEnquiry(
      collidingEnquiry,
      "website"
    );
    assert.equal(state.fetchCalls.length, 0);
    assert.equal(raceRes.groupSent, 0);
    assert.equal(raceRes.groupSkipped, 1);

    // When idempotencyKey returns null on E11000 (legacy index edge case), still never sends twice
    TelegramGroupNotification.findOne = async () => null;
    const nullFallbackRes = await notifyAdminsAboutNewEnquiry(
      collidingEnquiry,
      "website"
    );
    assert.equal(state.fetchCalls.length, 0);
    assert.equal(nullFallbackRes.groupSkipped, 1);

    // 7. Schema index definition verification
    const indexes = TelegramGroupNotification.schema.indexes();
    const partialGroupIdx = indexes.find(
      ([keys]) => keys.enquiryId === 1 && keys.telegramGroupId === 1
    );
    assert.ok(partialGroupIdx, "Expected (enquiryId, telegramGroupId) index");
    assert.equal(
      partialGroupIdx[1].name,
      "enquiryId_telegramGroupId_partial_uidx"
    );
    assert.equal(partialGroupIdx[1].unique, true);
    assert.deepEqual(partialGroupIdx[1].partialFilterExpression, {
      telegramGroupId: { $type: "objectId" },
    });

    assert.equal(
      TelegramGroupNotification.schema.path("idempotencyKey")?.options?.unique,
      true
    );
    const refIdx = indexes.find(
      ([keys]) => keys.referenceId === 1 && keys.createdAt === -1
    );
    assert.ok(refIdx, "Expected (referenceId, createdAt) index preserved");
  });
});
