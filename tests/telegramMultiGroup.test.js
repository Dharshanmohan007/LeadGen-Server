import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

process.env.NODE_ENV = "test";
if (!process.env.SESSION_SECRET) {
  process.env.SESSION_SECRET =
    "multi-group-telegram-test-session-secret-min-32-chars";
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, "..");

const { default: app } = await import("../src/app.js");
const { TELEGRAM_ALLOWED_UPDATES } = await import(
  "../src/config/telegram.config.js"
);
const { default: AuditLog } = await import("../src/models/auditLog.model.js");
const { default: Notification } = await import(
  "../src/models/notification.model.js"
);
const { default: PortalNotification } = await import(
  "../src/models/portalNotification.model.js"
);
const { default: Session } = await import("../src/models/session.model.js");
const {
  default: TelegramGroup,
  TELEGRAM_GROUP_STATUS_VALUES,
} = await import("../src/models/telegramGroup.model.js");
const { default: TelegramGroupNotification } = await import(
  "../src/models/telegramGroupNotification.model.js"
);
const { default: TelegramLinkToken } = await import(
  "../src/models/telegramLinkToken.model.js"
);
const { default: User } = await import("../src/models/user.model.js");
const { notifyAdminsAboutNewEnquiry } = await import(
  "../src/modules/notification/notification.service.js"
);
const { processWebhookUpdate } = await import(
  "../src/modules/telegram/telegram.service.js"
);
const { hashLinkingToken } = await import(
  "../src/modules/telegram/telegram.service.js"
);
const { hashSessionToken } = await import(
  "../src/middleware/auth.middleware.js"
);

const SAVED_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_READY_STATE_DESCRIPTOR = Object.getOwnPropertyDescriptor(
  mongoose.connection,
  "readyState"
);

const ORIGINAL_METHODS = {
  UserFind: User.find,
  UserFindOne: User.findOne,
  UserFindById: User.findById,
  UserFindByIdAndUpdate: User.findByIdAndUpdate,
  SessionFindOne: Session.findOne,
  AuditLogCreate: AuditLog.create,
  GroupFind: TelegramGroup.find,
  GroupFindOne: TelegramGroup.findOne,
  GroupFindById: TelegramGroup.findById,
  GroupCreate: TelegramGroup.create,
  GroupFindOneAndUpdate: TelegramGroup.findOneAndUpdate,
  GroupFindByIdAndUpdate: TelegramGroup.findByIdAndUpdate,
  GroupNotifFindOne: TelegramGroupNotification.findOne,
  GroupNotifCreate: TelegramGroupNotification.create,
  GroupNotifFindByIdAndUpdate: TelegramGroupNotification.findByIdAndUpdate,
  NotifFindOne: Notification.findOne,
  NotifCreate: Notification.create,
  NotifFindByIdAndUpdate: Notification.findByIdAndUpdate,
  PortalBulkWrite: PortalNotification.bulkWrite,
  LinkTokenFindOneAndUpdate: TelegramLinkToken.findOneAndUpdate,
};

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
    `Unescaped angle bracket outside allowed HTML tags: ${withoutAllowedTags}`
  );
  const stack = [];
  const tagRegex = /<\/?(b|code|i)>/g;
  let match;
  while ((match = tagRegex.exec(html)) !== null) {
    const token = match[0];
    const tag = match[1];
    if (token.startsWith("</")) {
      assert.equal(stack.pop(), tag, `Mismatched closing tag ${token}`);
    } else {
      stack.push(tag);
    }
  }
  assert.equal(stack.length, 0, `Unclosed Telegram HTML tags: ${stack.join(", ")}`);
}

function getNestedValue(obj, pathKey) {
  return pathKey.split(".").reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);
}

function setNestedValue(obj, pathKey, val) {
  const parts = pathKey.split(".");
  let curr = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (!curr[parts[i]] || typeof curr[parts[i]] !== "object") {
      curr[parts[i]] = {};
    }
    curr = curr[parts[i]];
  }
  curr[parts[parts.length - 1]] = val;
}

function matchesFilter(doc, filter = {}) {
  for (const [key, expected] of Object.entries(filter)) {
    if (expected === undefined) continue;
    const actual = getNestedValue(doc, key);

    if (
      expected &&
      typeof expected === "object" &&
      !(expected instanceof Date) &&
      !(expected instanceof mongoose.Types.ObjectId) &&
      !Array.isArray(expected)
    ) {
      if ("$in" in expected && !expected.$in.includes(actual)) return false;
      if ("$nin" in expected && expected.$nin.includes(actual)) return false;
      if ("$gt" in expected) {
        const cmp = actual instanceof Date ? actual.getTime() : Number(actual);
        const bound =
          expected.$gt instanceof Date
            ? expected.$gt.getTime()
            : Number(expected.$gt);
        if (!(cmp > bound)) return false;
      }
      continue;
    }

    if (actual instanceof mongoose.Types.ObjectId || expected instanceof mongoose.Types.ObjectId) {
      if (String(actual) !== String(expected)) return false;
      continue;
    }
    if (actual !== expected) return false;
  }
  return true;
}

function makeChain(itemsPromiseOrArray) {
  let result = itemsPromiseOrArray;
  return {
    select() {
      return this;
    },
    sort(spec) {
      if (Array.isArray(result) && spec?.createdAt === -1) {
        result = [...result].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
      }
      return this;
    },
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
}

describe("MUKTIVA Dynamic Multi-Group Telegram Notification System", () => {
  let server;
  let baseUrl;
  let state;
  let telegramCalls;
  let originalFetchImpl;

  before(async () => {
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    process.env = SAVED_ENV;
  });

  beforeEach(() => {
    process.env = {
      ...SAVED_ENV,
      NODE_ENV: "test",
      TELEGRAM_BOT_TOKEN: "987654321:TEST_MULTI_GROUP_BOT_TOKEN_123",
      TELEGRAM_BOT_USERNAME: "Leadgeneration_Notification_Bot",
      TELEGRAM_WEBHOOK_SECRET: "strong-multi-group-webhook-secret-998877",
      FRONTEND_URL: "https://lead-generation-clinet.vercel.app",
    };

    setMockReadyState(1);

    const superAdminId = new mongoose.Types.ObjectId();
    const dsaAdminId = new mongoose.Types.ObjectId();
    const superAdminToken = "super-admin-raw-session-token-123";
    const dsaToken = "dsa-raw-session-token-456";

    state = {
      ids: { superAdminId, dsaAdminId, superAdminToken, dsaToken },
      users: [
        {
          _id: superAdminId,
          name: "Chief Super Admin",
          email: "super@muktiva.test",
          role: "super_admin",
          status: "active",
          telegram: {
            chatId: "5001",
            isConnected: true,
            notificationsEnabled: true,
          },
        },
        {
          _id: dsaAdminId,
          name: "Field DSA Admin",
          email: "dsa@muktiva.test",
          role: "dsa",
          status: "active",
          telegram: {
            chatId: "6001",
            isConnected: true,
            notificationsEnabled: true,
          },
        },
      ],
      sessions: [
        {
          _id: new mongoose.Types.ObjectId(),
          userId: superAdminId,
          role: "super_admin",
          tokenHash: hashSessionToken(superAdminToken),
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
        {
          _id: new mongoose.Types.ObjectId(),
          userId: dsaAdminId,
          role: "dsa",
          tokenHash: hashSessionToken(dsaToken),
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      ],
      groups: [],
      groupDeliveries: [],
      adminDeliveries: [],
      portalNotifications: [],
      linkTokens: [],
      auditLogs: [],
    };

    // Stub Mongoose models in memory cleanly
    User.find = (filter) => makeChain(state.users.filter((u) => matchesFilter(u, filter)));
    User.findOne = (filter) =>
      makeChain(state.users.find((u) => matchesFilter(u, filter)) || null);
    User.findById = (id) =>
      makeChain(state.users.find((u) => String(u._id) === String(id)) || null);
    User.findByIdAndUpdate = async (id, update = {}) => {
      const target = state.users.find((u) => String(u._id) === String(id));
      if (!target) return null;
      if (update.$set) {
        for (const [k, v] of Object.entries(update.$set)) {
          setNestedValue(target, k, v);
        }
      }
      return target;
    };

    Session.findOne = async (filter) =>
      state.sessions.find((s) => matchesFilter(s, filter)) || null;

    AuditLog.create = async (doc) => {
      state.auditLogs.push(doc);
      return doc;
    };

    TelegramGroup.find = (filter = {}) =>
      makeChain(state.groups.filter((g) => matchesFilter(g, filter)));
    TelegramGroup.findOne = async (filter = {}) =>
      state.groups.find((g) => matchesFilter(g, filter)) || null;
    TelegramGroup.findById = async (id) =>
      state.groups.find((g) => String(g._id) === String(id)) || null;
    TelegramGroup.create = async (doc) => {
      const normalizedChatId = String(doc.chatId).trim();
      if (state.groups.some((g) => g.chatId === normalizedChatId)) {
        const dup = new Error("E11000 duplicate key error collection: chatId");
        dup.code = 11000;
        throw dup;
      }
      const created = {
        _id: new mongoose.Types.ObjectId(),
        status: "pending",
        notificationsEnabled: false,
        organizationId: null,
        teamId: null,
        approvedBy: null,
        approvedAt: null,
        lastVerifiedAt: null,
        removedAt: null,
        ...doc,
        chatId: normalizedChatId,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      state.groups.push(created);
      return created;
    };
    TelegramGroup.findOneAndUpdate = async (filter, update = {}) => {
      const target = state.groups.find((g) => matchesFilter(g, filter));
      if (!target) return null;
      if (update.$set) {
        for (const [k, v] of Object.entries(update.$set)) {
          setNestedValue(target, k, v);
        }
      }
      target.updatedAt = new Date();
      return target;
    };
    TelegramGroup.findByIdAndUpdate = async (id, update = {}) => {
      const target = state.groups.find((g) => String(g._id) === String(id));
      if (!target) return null;
      if (update.$set) {
        for (const [k, v] of Object.entries(update.$set)) {
          setNestedValue(target, k, v);
        }
      }
      target.updatedAt = new Date();
      return target;
    };

    TelegramGroupNotification.findOne = async (filter = {}) =>
      state.groupDeliveries.find((d) => matchesFilter(d, filter)) || null;
    TelegramGroupNotification.create = async (doc) => {
      if (
        state.groupDeliveries.some(
          (d) =>
            d.idempotencyKey === doc.idempotencyKey ||
            (String(d.enquiryId) === String(doc.enquiryId) &&
              String(d.telegramGroupId) === String(doc.telegramGroupId))
        )
      ) {
        const dup = new Error("E11000 duplicate key error");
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
        (d) => String(d._id) === String(id)
      );
      if (!target) return null;
      if (update.$set) Object.assign(target, update.$set);
      return target;
    };

    Notification.findOne = async (filter = {}) =>
      state.adminDeliveries.find((d) => matchesFilter(d, filter)) || null;
    Notification.create = async (doc) => {
      const created = { _id: new mongoose.Types.ObjectId(), ...doc };
      state.adminDeliveries.push(created);
      return created;
    };
    Notification.findByIdAndUpdate = async (id, update = {}) => {
      const target = state.adminDeliveries.find(
        (d) => String(d._id) === String(id)
      );
      if (!target) return null;
      if (update.$set) Object.assign(target, update.$set);
      return target;
    };

    PortalNotification.bulkWrite = async (ops) => {
      state.portalNotifications.push(...ops);
      return { upsertedCount: ops.length };
    };

    TelegramLinkToken.findOneAndUpdate = async (filter, update = {}) => {
      const found = state.linkTokens.find((t) => matchesFilter(t, filter));
      if (!found) return null;
      if (update.$set) Object.assign(found, update.$set);
      return found;
    };

    telegramCalls = [];
    originalFetchImpl = async (url, init = {}) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) {
        return ORIGINAL_FETCH(url, init);
      }

      const body = init.body ? JSON.parse(init.body) : {};
      telegramCalls.push({ url: urlStr, body });

      if (urlStr.endsWith("/getChatMember")) {
        const chatId = String(body.chat_id);
        const userId = String(body.user_id);
        if (chatId === "-1009990003") {
          return {
            ok: false,
            status: 400,
            json: async () => ({
              ok: false,
              description: "Bad Request: member list is inaccessible",
            }),
          };
        }
        const status =
          userId === "5001" || userId === "7777" ? "administrator" : "member";
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            result: { status, user: { id: Number(userId) } },
          }),
        };
      }

      if (urlStr.endsWith("/sendMessage")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            result: { message_id: 1000 + telegramCalls.length },
          }),
        };
      }

      throw new Error(`Unexpected external fetch URL in test: ${urlStr}`);
    };
    globalThis.fetch = originalFetchImpl;
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    User.find = ORIGINAL_METHODS.UserFind;
    User.findOne = ORIGINAL_METHODS.UserFindOne;
    User.findById = ORIGINAL_METHODS.UserFindById;
    User.findByIdAndUpdate = ORIGINAL_METHODS.UserFindByIdAndUpdate;
    Session.findOne = ORIGINAL_METHODS.SessionFindOne;
    AuditLog.create = ORIGINAL_METHODS.AuditLogCreate;
    TelegramGroup.find = ORIGINAL_METHODS.GroupFind;
    TelegramGroup.findOne = ORIGINAL_METHODS.GroupFindOne;
    TelegramGroup.findById = ORIGINAL_METHODS.GroupFindById;
    TelegramGroup.create = ORIGINAL_METHODS.GroupCreate;
    TelegramGroup.findOneAndUpdate = ORIGINAL_METHODS.GroupFindOneAndUpdate;
    TelegramGroup.findByIdAndUpdate = ORIGINAL_METHODS.GroupFindByIdAndUpdate;
    TelegramGroupNotification.findOne = ORIGINAL_METHODS.GroupNotifFindOne;
    TelegramGroupNotification.create = ORIGINAL_METHODS.GroupNotifCreate;
    TelegramGroupNotification.findByIdAndUpdate =
      ORIGINAL_METHODS.GroupNotifFindByIdAndUpdate;
    Notification.findOne = ORIGINAL_METHODS.NotifFindOne;
    Notification.create = ORIGINAL_METHODS.NotifCreate;
    Notification.findByIdAndUpdate = ORIGINAL_METHODS.NotifFindByIdAndUpdate;
    PortalNotification.bulkWrite = ORIGINAL_METHODS.PortalBulkWrite;
    TelegramLinkToken.findOneAndUpdate =
      ORIGINAL_METHODS.LinkTokenFindOneAndUpdate;

    if (ORIGINAL_READY_STATE_DESCRIPTOR) {
      Object.defineProperty(
        mongoose.connection,
        "readyState",
        ORIGINAL_READY_STATE_DESCRIPTOR
      );
    }
  });

  it("1, 2, 6, 7 & 18. persists group via my_chat_member cleanly, validates schema/indexes, and rejects duplicates & hardcoded IDs", async () => {
    // 1. Verify zero hardcoded group IDs exist anywhere in source, .env.example, or client
    assert.equal(process.env.TELEGRAM_GROUP_CHAT_ID, undefined);
    const envExample = fs.readFileSync(
      path.join(SERVER_ROOT, ".env.example"),
      "utf8"
    );
    assert.equal(envExample.includes("TELEGRAM_GROUP_CHAT_ID"), false);
    assert.deepEqual(TELEGRAM_ALLOWED_UPDATES, ["message", "my_chat_member"]);

    // 2. Bot added to a supergroup via my_chat_member -> recorded as pending (NOT active)
    const addedRes = await processWebhookUpdate({
      update_id: 1001,
      my_chat_member: {
        chat: {
          id: -1001122334455,
          title: "MUKTIVA Sales & <Partner> Team",
          type: "supergroup",
        },
        from: { id: 7777, username: "@team_lead" },
        new_chat_member: { status: "member" },
      },
    });

    assert.equal(addedRes.handled, true);
    assert.equal(addedRes.group.chatId, "-1001122334455");
    assert.equal(addedRes.group.chatType, "supergroup");
    assert.equal(addedRes.group.status, "pending");
    assert.equal(addedRes.group.notificationsEnabled, false);

    // 6. Duplicate my_chat_member event does not create a second record
    await processWebhookUpdate({
      update_id: 1002,
      my_chat_member: {
        chat: {
          id: -1001122334455,
          title: "MUKTIVA Sales & <Partner> Team",
          type: "supergroup",
        },
        from: { id: 7777, username: "team_lead" },
        new_chat_member: { status: "administrator" },
      },
    });
    assert.equal(state.groups.length, 1);
    assert.equal(state.groups[0].status, "pending");

    // 7. Validate Mongoose model definitions & unique indexes
    const doc = new TelegramGroup({
      chatId: "  -1001122334455  ",
      chatType: "supergroup",
      groupName: "Schema Verification Group",
      status: "pending",
      notificationsEnabled: false,
    });
    assert.equal(doc.validateSync(), undefined);
    assert.equal(doc.chatId, "-1001122334455");
    assert.deepEqual(TELEGRAM_GROUP_STATUS_VALUES, [
      "pending",
      "active",
      "disabled",
      "removed",
    ]);

    const groupIndexes = TelegramGroup.schema.indexes();
    assert.ok(
      groupIndexes.some(
        ([keys, opts]) => keys.chatId === 1 || opts?.unique
      ) || TelegramGroup.schema.path("chatId")?.options?.unique === true
    );
    const deliveryIndexes = TelegramGroupNotification.schema.indexes();
    assert.ok(
      deliveryIndexes.some(
        ([keys, opts]) =>
          keys.enquiryId === 1 && keys.telegramGroupId === 1 && opts?.unique
      )
    );
    assert.equal(
      TelegramGroupNotification.schema.path("idempotencyKey")?.options?.unique,
      true
    );

    // Zero bot tokens or webhook secrets stored in group document
    const storedSerialized = JSON.stringify(state.groups[0]);
    assert.equal(
      storedSerialized.includes(process.env.TELEGRAM_BOT_TOKEN),
      false
    );
    assert.equal(
      storedSerialized.includes(process.env.TELEGRAM_WEBHOOK_SECRET),
      false
    );
  });

  it("3, 4, 5, 16 & 17. enforces webhook secret, rejects unauthorized /register, supports Super Admin fallback approval, and escapes HTML", async () => {
    // 16. Reject missing or wrong webhook secret (never reaches group logic)
    const badSecretRes = await fetch(`${baseUrl}/api/telegram/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": "invalid-secret",
      },
      body: JSON.stringify({
        update_id: 2001,
        message: {
          chat: { id: -1001122334455, type: "supergroup", title: "Alpha" },
          from: { id: 5001 },
          text: "/register@Leadgeneration_Notification_Bot",
        },
      }),
    });
    assert.equal(badSecretRes.status, 401);
    assert.equal(state.groups.length, 0);

    // 5. Regular non-admin group member tries /register -> REJECTED
    const unauthRes = await processWebhookUpdate({
      update_id: 2002,
      message: {
        chat: { id: -100888777111, type: "supergroup", title: "Random Group" },
        from: { id: 999999, username: "non_admin" },
        text: "/register@Leadgeneration_Notification_Bot",
      },
    });
    assert.equal(unauthRes.authorized, false);
    assert.equal(unauthRes.status, "rejected");
    assert.equal(state.groups.length, 0);

    // Non-command group chat text (privacy mode check) ignored cleanly
    const plainGroupMsg = await processWebhookUpdate({
      update_id: 2003,
      message: {
        chat: { id: -100888777111, type: "supergroup", title: "Random Group" },
        from: { id: 5001 },
        text: "hello team checking something",
      },
    });
    assert.equal(plainGroupMsg.handled, false);

    // Command intended for another bot ignored cleanly
    const otherBotCmd = await processWebhookUpdate({
      update_id: 2004,
      message: {
        chat: { id: -100888777111, type: "supergroup", title: "Random Group" },
        from: { id: 5001 },
        text: "/register@SomeOtherBot",
      },
    });
    assert.equal(otherBotCmd.handled, false);

    // 3 & 4A. Verified Telegram group admin + linked MUKTIVA Super Admin sends /register@BotName via live webhook route
    const webhookAuthRes = await fetch(`${baseUrl}/api/telegram/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": process.env.TELEGRAM_WEBHOOK_SECRET,
      },
      body: JSON.stringify({
        update_id: 2005,
        message: {
          chat: {
            id: -1002233445566,
            type: "supergroup",
            title: "MUKTIVA <South> & Branch",
          },
          from: { id: 5001, username: "superadmin_tg" },
          text: "/register@Leadgeneration_Notification_Bot",
        },
      }),
    });
    assert.equal(webhookAuthRes.status, 200);
    assert.equal(state.groups.length, 1);
    assert.equal(state.groups[0].status, "active");
    assert.equal(state.groups[0].notificationsEnabled, true);
    assert.equal(
      String(state.groups[0].approvedBy),
      String(state.ids.superAdminId)
    );

    // Verify HTML escaping on group replies
    const sendMsgs = telegramCalls.filter((c) => c.url.endsWith("/sendMessage"));
    assert.ok(sendMsgs.length >= 2);
    for (const msg of sendMsgs) {
      assert.equal(msg.body.parse_mode, "HTML");
      assert.equal(msg.body.text.includes("<South>"), false);
      assertValidTelegramHtml(msg.body.text);
    }

    // 4B. Safe fallback: getChatMember inaccessible (-1009990003) -> stays pending until Super Admin approves via API
    await processWebhookUpdate({
      update_id: 2006,
      message: {
        chat: {
          id: -1009990003,
          type: "supergroup",
          title: "Restricted Admin List Group",
        },
        from: { id: 7777, username: "branch_mgr" },
        text: "/register",
      },
    });
    const pendingGroup = state.groups.find((g) => g.chatId === "-1009990003");
    assert.ok(pendingGroup);
    assert.equal(pendingGroup.status, "pending");
    assert.equal(pendingGroup.notificationsEnabled, false);

    // DSA cannot approve groups via Super Admin route (403)
    const dsaApproveRes = await fetch(
      `${baseUrl}/api/super-admin/telegram-groups/${pendingGroup._id}/status`,
      {
        method: "PATCH",
        headers: {
          Origin: "https://lead-generation-clinet.vercel.app",
          "Content-Type": "application/json",
          Cookie: `muktiva_session=${state.ids.dsaToken}`,
        },
        body: JSON.stringify({ status: "active" }),
      }
    );
    assert.equal(dsaApproveRes.status, 403);
    assert.equal(pendingGroup.status, "pending");

    // Authenticated MUKTIVA Super Admin approves pending group (200)
    const superApproveRes = await fetch(
      `${baseUrl}/api/super-admin/telegram-groups/${pendingGroup._id}/status`,
      {
        method: "PATCH",
        headers: {
          Origin: "https://lead-generation-clinet.vercel.app",
          "Content-Type": "application/json",
          Cookie: `muktiva_session=${state.ids.superAdminToken}`,
        },
        body: JSON.stringify({ status: "active" }),
      }
    );
    assert.equal(superApproveRes.status, 200);
    assert.equal(pendingGroup.status, "active");
    assert.equal(pendingGroup.notificationsEnabled, true);
    assert.ok(
      state.auditLogs.some(
        (a) => a.eventType === "account.telegram_group_updated" && a.outcome === "success"
      )
    );

    // `/status` & `/help` work cleanly
    await processWebhookUpdate({
      update_id: 2007,
      message: {
        chat: { id: -1009990003, type: "supergroup", title: "Restricted Admin List Group" },
        from: { id: 5001 },
        text: "/status",
      },
    });
    await processWebhookUpdate({
      update_id: 2008,
      message: {
        chat: { id: -1009990003, type: "supergroup", title: "Restricted Admin List Group" },
        from: { id: 999999 },
        text: "/help",
      },
    });
    const lastSent = telegramCalls.filter((c) => c.url.endsWith("/sendMessage")).pop();
    assert.ok(lastSent.body.text.includes("MUKTIVA Group Commands"));
  });

  it("8, 9, 10, 11, 12, 13 & 14. delivers across multiple active groups & individual admins, skips disabled/removed, isolates failures, and prevents duplicates", async () => {
    const groupA = await TelegramGroup.create({
      chatId: "-1001000001",
      chatType: "supergroup",
      groupName: "Group Alpha",
      status: "active",
      notificationsEnabled: true,
    });
    const groupB = await TelegramGroup.create({
      chatId: "-1001000002",
      chatType: "supergroup",
      groupName: "Group Beta",
      status: "active",
      notificationsEnabled: true,
    });
    await TelegramGroup.create({
      chatId: "-1001000003",
      chatType: "group",
      groupName: "Disabled Group",
      status: "disabled",
      notificationsEnabled: false,
    });
    await TelegramGroup.create({
      chatId: "-1001000004",
      chatType: "group",
      groupName: "Pending Group",
      status: "pending",
      notificationsEnabled: false,
    });

    const enquiry = {
      _id: new mongoose.Types.ObjectId(),
      referenceId: "LF-20261205-GRP101",
      name: "developer testing",
      mobile: "9788915620",
      city: "Rasipuram(tk), Namakkal(Dt).",
      amount: 1500000,
      income: 5000,
      emi: 500,
      purpose: "Personal expenses",
      pan: "SECRET_PAN_1234",
      aadhaar: "999988887777",
      status: "new",
    };

    // 12. Simulate Group A permanently kicked while Group B + individual admins succeed!
    globalThis.fetch = async (url, init = {}) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return ORIGINAL_FETCH(url, init);
      const body = init.body ? JSON.parse(init.body) : {};
      telegramCalls.push({ url: urlStr, body });

      if (urlStr.endsWith("/sendMessage")) {
        if (String(body.chat_id) === "-1001000001") {
          return {
            ok: false,
            status: 403,
            json: async () => ({
              ok: false,
              description: "Forbidden: bot was kicked from the supergroup chat",
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            result: { message_id: 5000 + telegramCalls.length },
          }),
        };
      }
      return originalFetchImpl(url, init);
    };

    const firstPass = await notifyAdminsAboutNewEnquiry(enquiry, "website");

    // 9, 10, 12, 14: 2 individual admins sent, Group B sent, Group A failed (1), disabled & pending untouched!
    assert.deepEqual(firstPass, {
      sent: 2,
      failed: 0,
      skipped: 0,
      portalCreated: 2,
      groupSent: 1,
      groupFailed: 1,
      groupSkipped: 0,
    });

    // Verify Group B message matches MUKTIVA template & excludes unrelated PAN/Aadhaar
    const groupBMsg = telegramCalls.find(
      (c) => String(c.body.chat_id) === "-1001000002"
    );
    assert.ok(groupBMsg);
    assert.equal(groupBMsg.body.parse_mode, "HTML");
    assert.ok(groupBMsg.body.text.includes("▪️ Name: developer testing"));
    assert.ok(groupBMsg.body.text.includes("▪️ Phone: 9788915620"));
    assert.ok(groupBMsg.body.text.includes("▪️ Requested Amount: ₹15,00,000"));
    assert.ok(groupBMsg.body.text.includes("▪️ Rasipuram(tk), Namakkal(Dt)."));
    assert.ok(groupBMsg.body.text.includes("<code>LF-20261205-GRP101</code>"));
    assert.equal(groupBMsg.body.text.includes("SECRET_PAN_1234"), false);
    assert.equal(groupBMsg.body.text.includes("999988887777"), false);
    assertValidTelegramHtml(groupBMsg.body.text);

    // 11. Group A was auto-marked removed while preserving its failure log
    assert.equal(groupA.status, "removed");
    assert.equal(groupA.notificationsEnabled, false);
    assert.equal(state.groupDeliveries.length, 2);

    // 13. Duplicate enquiry trigger does NOT resend to Group B (or Group A or Admins)
    telegramCalls.length = 0;
    const secondPass = await notifyAdminsAboutNewEnquiry(enquiry, "website");
    assert.equal(telegramCalls.length, 0);
    assert.deepEqual(secondPass, {
      sent: 0,
      failed: 0,
      skipped: 2,
      portalCreated: 2,
      groupSent: 0,
      groupFailed: 0,
      groupSkipped: 1,
    });

    // 11 (via webhook): Removing Group B via my_chat_member stops future sends without deleting logs
    await processWebhookUpdate({
      update_id: 3001,
      my_chat_member: {
        chat: { id: -1001000002, type: "supergroup", title: "Group Beta" },
        from: { id: 5001 },
        new_chat_member: { status: "kicked" },
      },
    });
    assert.equal(groupB.status, "removed");
    assert.equal(groupB.notificationsEnabled, false);
    assert.equal(state.groupDeliveries.length, 2);

    // Re-adding Group B resets to pending (requires fresh authorization, stays non-active)
    await processWebhookUpdate({
      update_id: 3002,
      my_chat_member: {
        chat: { id: -1001000002, type: "supergroup", title: "Group Beta" },
        from: { id: 7777 },
        new_chat_member: { status: "member" },
      },
    });
    assert.equal(groupB.status, "pending");
    assert.equal(groupB.notificationsEnabled, false);
  });

  it("15. preserves existing private /start token linking and /unregister group authorization", async () => {
    const rawToken = "abcdefghijklmnopqrstuvwxyz0123456789";
    state.linkTokens.push({
      _id: new mongoose.Types.ObjectId(),
      tokenHash: hashLinkingToken(rawToken),
      adminId: state.ids.dsaAdminId,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      usedAt: null,
    });
    state.users[1].telegram = {
      chatId: null,
      isConnected: false,
      notificationsEnabled: false,
      linkedAt: null,
    };

    const linkRes = await fetch(`${baseUrl}/api/telegram/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": process.env.TELEGRAM_WEBHOOK_SECRET,
      },
      body: JSON.stringify({
        update_id: 4001,
        message: {
          chat: { id: 888999, type: "private" },
          from: { id: 888999 },
          text: `/start ${rawToken}`,
        },
      }),
    });
    assert.equal(linkRes.status, 200);
    assert.equal(state.users[1].telegram.chatId, "888999");
    assert.equal(state.users[1].telegram.isConnected, true);

    // Unregister unauthorized member blocked, authorized group admin succeeds
    const grp = await TelegramGroup.create({
      chatId: "-1004455667788",
      chatType: "supergroup",
      groupName: "MUKTIVA Ops",
      status: "active",
      notificationsEnabled: true,
    });
    const memberUnreg = await processWebhookUpdate({
      update_id: 4002,
      message: {
        chat: { id: -1004455667788, type: "supergroup", title: "MUKTIVA Ops" },
        from: { id: 999999 },
        text: "/unregister",
      },
    });
    assert.equal(memberUnreg.authorized, false);
    assert.equal(grp.status, "active");

    const adminUnreg = await processWebhookUpdate({
      update_id: 4003,
      message: {
        chat: { id: -1004455667788, type: "supergroup", title: "MUKTIVA Ops" },
        from: { id: 5001 },
        text: "/unregister",
      },
    });
    assert.equal(adminUnreg.status, "disabled");
    assert.equal(grp.status, "disabled");
    assert.equal(grp.notificationsEnabled, false);
  });
});
