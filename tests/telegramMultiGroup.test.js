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
const { default: TelegramWebhookUpdate } = await import(
  "../src/models/telegramWebhookUpdate.model.js"
);
const { default: User } = await import("../src/models/user.model.js");
const { notifyAdminsAboutNewEnquiry } = await import(
  "../src/modules/notification/notification.service.js"
);
const {
  classifyTelegramApiFailure,
  hashLinkingToken,
  processWebhookUpdate,
} = await import("../src/modules/telegram/telegram.service.js");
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
  LinkTokenFindOneAndUpdate: TelegramLinkToken.findOneAndUpdate,
  WebhookUpdateCreateIndexes: TelegramWebhookUpdate.createIndexes,
  WebhookUpdateCreate: TelegramWebhookUpdate.create,
  WebhookUpdateFindOne: TelegramWebhookUpdate.findOne,
  WebhookUpdateFindOneAndUpdate: TelegramWebhookUpdate.findOneAndUpdate,
  WebhookUpdateUpdateOne: TelegramWebhookUpdate.updateOne,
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

const matchesWebhookUpdateFilter = (doc, filter = {}) => {
  if (!doc || doc.updateId !== filter.updateId) return false;
  if (filter.status && doc.status !== filter.status) return false;
  if (filter.leaseOwner && doc.leaseOwner !== filter.leaseOwner) return false;

  if (filter.$or) {
    return filter.$or.some((condition) => {
      if (condition.status === "failed") return doc.status === "failed";
      if (condition.status === "processing") {
        const leaseLimit = condition.leaseExpiresAt?.$lte;
        return (
          doc.status === "processing" &&
          doc.leaseExpiresAt instanceof Date &&
          doc.leaseExpiresAt <= leaseLimit
        );
      }
      return false;
    });
  }

  return true;
};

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
    limit(count) {
      if (Array.isArray(result) && Number.isFinite(count) && count >= 0) {
        result = result.slice(0, count);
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
    delete process.env.TELEGRAM_GROUP_CHAT_ID;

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
      webhookUpdates: [],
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

    TelegramGroupNotification.find = (filter = {}) =>
      makeChain(state.groupDeliveries.filter((d) => matchesFilter(d, filter)));
    TelegramGroupNotification.findOne = async (filter = {}) =>
      state.groupDeliveries.find((d) => matchesFilter(d, filter)) || null;
    TelegramGroupNotification.aggregate = async () => {
      const counts = new Map();
      for (const item of state.groupDeliveries) {
        const key = item.status || "unknown";
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      return Array.from(counts.entries()).map(([_id, count]) => ({ _id, count }));
    };
    TelegramGroupNotification.create = async (doc) => {
      if (
        state.groupDeliveries.some(
          (d) =>
            d.idempotencyKey === doc.idempotencyKey ||
            (doc.telegramGroupId != null &&
              d.telegramGroupId != null &&
              String(d.enquiryId) === String(doc.enquiryId) &&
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
    TelegramGroupNotification.findOneAndUpdate = async (
      filter = {},
      update = {}
    ) => {
      const target = state.groupDeliveries.find((d) => matchesFilter(d, filter));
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

    TelegramWebhookUpdate.createIndexes = async () => [];
    TelegramWebhookUpdate.create = async (doc) => {
      if (state.webhookUpdates.some((entry) => entry.updateId === doc.updateId)) {
        const duplicateError = new Error("E11000 duplicate updateId");
        duplicateError.code = 11000;
        throw duplicateError;
      }
      const created = { _id: new mongoose.Types.ObjectId(), ...doc };
      state.webhookUpdates.push(created);
      return created;
    };
    TelegramWebhookUpdate.findOne = async (filter = {}) =>
      state.webhookUpdates.find((entry) => entry.updateId === filter.updateId) || null;
    TelegramWebhookUpdate.findOneAndUpdate = async (filter = {}, update = {}) => {
      const found = state.webhookUpdates.find((entry) =>
        matchesWebhookUpdateFilter(entry, filter)
      );
      if (!found) return null;
      if (update.$set) Object.assign(found, update.$set);
      for (const [field, increment] of Object.entries(update.$inc || {})) {
        found[field] = (found[field] || 0) + increment;
      }
      for (const field of Object.keys(update.$unset || {})) {
        delete found[field];
      }
      return found;
    };
    TelegramWebhookUpdate.updateOne = async (filter = {}, update = {}) => {
      const found = state.webhookUpdates.find((entry) =>
        matchesWebhookUpdateFilter(entry, filter)
      );
      if (!found) return { matchedCount: 0, modifiedCount: 0 };
      if (update.$set) Object.assign(found, update.$set);
      return { matchedCount: 1, modifiedCount: 1 };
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
    TelegramGroupNotification.find = ORIGINAL_METHODS.GroupNotifFind;
    TelegramGroupNotification.findOne = ORIGINAL_METHODS.GroupNotifFindOne;
    TelegramGroupNotification.create = ORIGINAL_METHODS.GroupNotifCreate;
    TelegramGroupNotification.findOneAndUpdate =
      ORIGINAL_METHODS.GroupNotifFindOneAndUpdate;
    TelegramGroupNotification.findByIdAndUpdate =
      ORIGINAL_METHODS.GroupNotifFindByIdAndUpdate;
    TelegramGroupNotification.aggregate = ORIGINAL_METHODS.GroupNotifAggregate;
    Notification.findOne = ORIGINAL_METHODS.NotifFindOne;
    Notification.create = ORIGINAL_METHODS.NotifCreate;
    Notification.findByIdAndUpdate = ORIGINAL_METHODS.NotifFindByIdAndUpdate;
    PortalNotification.bulkWrite = ORIGINAL_METHODS.PortalBulkWrite;
    TelegramLinkToken.findOneAndUpdate =
      ORIGINAL_METHODS.LinkTokenFindOneAndUpdate;
    TelegramWebhookUpdate.createIndexes = ORIGINAL_METHODS.WebhookUpdateCreateIndexes;
    TelegramWebhookUpdate.create = ORIGINAL_METHODS.WebhookUpdateCreate;
    TelegramWebhookUpdate.findOne = ORIGINAL_METHODS.WebhookUpdateFindOne;
    TelegramWebhookUpdate.findOneAndUpdate =
      ORIGINAL_METHODS.WebhookUpdateFindOneAndUpdate;
    TelegramWebhookUpdate.updateOne = ORIGINAL_METHODS.WebhookUpdateUpdateOne;

    if (ORIGINAL_READY_STATE_DESCRIPTOR) {
      Object.defineProperty(
        mongoose.connection,
        "readyState",
        ORIGINAL_READY_STATE_DESCRIPTOR
      );
    }
  });

  it("1, 2, 6, 7 & 18. persists group via my_chat_member cleanly, validates schema/indexes, and rejects duplicates & hardcoded IDs", async () => {
    // 1. Verify zero hardcoded group IDs exist anywhere in environment defaults or .env.example
    assert.equal(process.env.TELEGRAM_GROUP_CHAT_ID, undefined);
    const envExample = fs.readFileSync(
      path.join(SERVER_ROOT, ".env.example"),
      "utf8"
    );
    assert.equal(/TELEGRAM_GROUP_CHAT_ID\s*=\s*-?\d+/.test(envExample), false);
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
      update_id: 1001,
      my_chat_member: {
        chat: {
          id: -1001122334455,
          title: "MUKTIVA Sales & <Partner> Team",
          type: "supergroup",
        },
        from: { id: 7777, username: "team_lead" },
        new_chat_member: { status: "member" },
      },
    });
    assert.equal(state.groups.length, 1);
    assert.equal(state.groups[0].status, "pending");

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

    await processWebhookUpdate({
      update_id: 1003,
      my_chat_member: {
        chat: {
          id: -1001122334455,
          title: "MUKTIVA Sales & <Partner> Team",
          type: "supergroup",
        },
        from: { id: 7777, username: "team_lead" },
        new_chat_member: { status: "restricted", is_member: false },
      },
    });
    assert.equal(state.groups[0].status, "removed");
    assert.equal(state.groups[0].notificationsEnabled, false);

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
    const missingSecretRes = await fetch(`${baseUrl}/api/telegram/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ update_id: 2000 }),
    });
    assert.equal(missingSecretRes.status, 401);
    assert.equal(state.groups.length, 0);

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

    const malformedUpdateRes = await fetch(`${baseUrl}/api/telegram/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": process.env.TELEGRAM_WEBHOOK_SECRET,
      },
      body: "null",
    });
    assert.equal(malformedUpdateRes.status, 400);
    assert.equal(state.groups.length, 0);

    const unsupportedUpdate = await processWebhookUpdate({
      update_id: 2000,
      channel_post: { text: "/register" },
    });
    assert.equal(unsupportedUpdate.handled, false);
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

    const unauthenticatedGroupList = await fetch(
      `${baseUrl}/api/super-admin/telegram-groups?status=pending`
    );
    assert.equal(unauthenticatedGroupList.status, 401);
    const dsaGroupList = await fetch(
      `${baseUrl}/api/super-admin/telegram-groups?status=pending`,
      { headers: { Cookie: `muktiva_session=${state.ids.dsaToken}` } }
    );
    assert.equal(dsaGroupList.status, 403);
    const superAdminGroupList = await fetch(
      `${baseUrl}/api/super-admin/telegram-groups?status=pending`,
      { headers: { Cookie: `muktiva_session=${state.ids.superAdminToken}` } }
    );
    assert.equal(superAdminGroupList.status, 200);
    const groupListBody = await superAdminGroupList.json();
    assert.ok(
      groupListBody.data.items.some((item) => String(item.id) === String(pendingGroup._id))
    );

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
    assert.equal(String(pendingGroup.approvedBy), String(state.ids.superAdminId));
    assert.ok(pendingGroup.approvedAt instanceof Date);
    assert.ok(
      state.auditLogs.some(
        (a) => a.eventType === "account.telegram_group_updated" && a.outcome === "success"
      )
    );

    // `/status` & `/help` work cleanly
    const statusCommandResult = await processWebhookUpdate({
      update_id: 2007,
      message: {
        chat: { id: -1009990003, type: "supergroup", title: "Restricted Admin List Group" },
        from: { id: 5001 },
        text: "/status",
      },
    });
    assert.equal(statusCommandResult.status, "active");
    const statusMessage = telegramCalls
      .filter((call) => call.url.endsWith("/sendMessage"))
      .find((call) => call.body.text.includes("MUKTIVA Group Status"));
    assert.ok(statusMessage);
    assert.ok(statusMessage.body.text.includes("Registration: 🟢 Active"));
    assert.ok(statusMessage.body.text.includes("Lead Alerts: Enabled"));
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

    const invalidGroupId = await fetch(
      `${baseUrl}/api/super-admin/telegram-groups/not-an-id/status`,
      {
        method: "PATCH",
        headers: {
          Origin: "https://lead-generation-clinet.vercel.app",
          "Content-Type": "application/json",
          Cookie: `muktiva_session=${state.ids.superAdminToken}`,
        },
        body: JSON.stringify({ status: "disabled" }),
      }
    );
    assert.equal(invalidGroupId.status, 400);

    const invalidGroupStatus = await fetch(
      `${baseUrl}/api/super-admin/telegram-groups/${pendingGroup._id}/status`,
      {
        method: "PATCH",
        headers: {
          Origin: "https://lead-generation-clinet.vercel.app",
          "Content-Type": "application/json",
          Cookie: `muktiva_session=${state.ids.superAdminToken}`,
        },
        body: JSON.stringify({ status: "pending" }),
      }
    );
    assert.equal(invalidGroupStatus.status, 400);
    assert.equal(pendingGroup.status, "active");

    const disableGroup = await fetch(
      `${baseUrl}/api/super-admin/telegram-groups/${pendingGroup._id}/status`,
      {
        method: "PATCH",
        headers: {
          Origin: "https://lead-generation-clinet.vercel.app",
          "Content-Type": "application/json",
          Cookie: `muktiva_session=${state.ids.superAdminToken}`,
        },
        body: JSON.stringify({ status: "disabled" }),
      }
    );
    assert.equal(disableGroup.status, 200);
    assert.equal(pendingGroup.status, "disabled");
    assert.equal(pendingGroup.notificationsEnabled, false);
  });

  it("deduplicates authenticated webhook update IDs at the HTTP boundary", async () => {
    const sendCount = () =>
      telegramCalls.filter((call) => call.url.endsWith("/sendMessage")).length;
    const postWebhook = (update) =>
      fetch(`${baseUrl}/api/telegram/webhook`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Telegram-Bot-Api-Secret-Token": process.env.TELEGRAM_WEBHOOK_SECRET,
        },
        body: JSON.stringify(update),
      });

    const firstPayload = {
      update_id: 81001,
      message: {
        chat: { id: -1008800100, type: "supergroup", title: "Synthetic Commands" },
        from: { id: 7001 },
        text: "/help",
      },
    };
    const sendsBefore = sendCount();
    const first = await postWebhook(firstPayload);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { ok: true });
    assert.equal(sendCount(), sendsBefore + 1);

    const repeated = await postWebhook(firstPayload);
    assert.equal(repeated.status, 200);
    assert.deepEqual(await repeated.json(), { ok: true });
    assert.equal(sendCount(), sendsBefore + 1);

    const changedPayload = await postWebhook({
      ...firstPayload,
      message: { ...firstPayload.message, text: "/register" },
    });
    assert.equal(changedPayload.status, 200);
    assert.equal(sendCount(), sendsBefore + 1);
    assert.equal(state.groups.length, 0);

    const independent = await postWebhook({
      ...firstPayload,
      update_id: 81002,
    });
    assert.equal(independent.status, 200);
    assert.equal(sendCount(), sendsBefore + 2);

    const missingId = await postWebhook({ message: firstPayload.message });
    assert.equal(missingId.status, 400);
    const invalidId = await postWebhook({ ...firstPayload, update_id: "81003" });
    assert.equal(invalidId.status, 400);

    state.webhookUpdates.push({
      updateId: 81004,
      updateType: "message",
      status: "processing",
      attempts: 1,
      leaseOwner: "active-test-lease",
      leaseExpiresAt: new Date(Date.now() + 60_000),
      expiresAt: null,
    });
    const inProgress = await postWebhook({ ...firstPayload, update_id: 81004 });
    assert.equal(inProgress.status, 503);
    assert.deepEqual(await inProgress.json(), { ok: false });
    assert.equal(inProgress.headers.get("retry-after"), "1");

    const unsupported = await postWebhook({
      update_id: 81005,
      channel_post: { text: "synthetic unsupported payload" },
    });
    assert.equal(unsupported.status, 200);
    assert.deepEqual(await unsupported.json(), { ok: true });
    assert.equal(sendCount(), sendsBefore + 2);

    const originalUserFindOne = User.findOne;
    User.findOne = () => {
      throw new Error("Synthetic private webhook failure detail");
    };
    const failingUpdate = {
      update_id: 81006,
      message: {
        chat: { id: -1008800101, type: "supergroup", title: "Synthetic Failure" },
        from: { id: 5001 },
        text: "/status",
      },
    };
    const failedResponse = await postWebhook(failingUpdate);
    User.findOne = originalUserFindOne;
    assert.equal(failedResponse.status, 500);
    assert.deepEqual(await failedResponse.json(), { ok: false });
    const failedRecord = state.webhookUpdates.find(
      (record) => record.updateId === failingUpdate.update_id
    );
    assert.equal(failedRecord.status, "failed");
    assert.equal(failedRecord.lastErrorCode, "HANDLER_FAILED");
    assert.equal(
      JSON.stringify(failedRecord).includes("Synthetic private webhook failure detail"),
      false
    );

    const retryResponse = await postWebhook(failingUpdate);
    assert.equal(retryResponse.status, 200);
    assert.deepEqual(await retryResponse.json(), { ok: true });
    assert.equal(failedRecord.status, "processed");
    assert.equal(failedRecord.attempts, 2);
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
      otp: "SYNTHETIC_OTP_SECRET",
      password: "SYNTHETIC_PASSWORD_SECRET",
      bankAccount: "SYNTHETIC_BANK_SECRET",
      company: "Private Employer",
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

    // Group broadcasts expose only the reference and a protected application link.
    const groupBMsg = telegramCalls.find(
      (c) => String(c.body.chat_id) === "-1001000002"
    );
    assert.ok(groupBMsg);
    assert.equal(groupBMsg.body.parse_mode, "HTML");
    assert.ok(groupBMsg.body.text.includes("<b>MUKTIVA</b>"));
    assert.ok(groupBMsg.body.text.includes("<code>LEAD MANAGEMENT SYSTEM</code>"));
    assert.ok(groupBMsg.body.text.includes("<b>NEW LOAN APPLICATION</b>"));
    assert.ok(groupBMsg.body.text.includes("<b>👤 CUSTOMER DETAILS</b>"));
    assert.ok(groupBMsg.body.text.includes("▪️ Name: developer testing"));
    assert.ok(groupBMsg.body.text.includes("▪️ Phone: 9788915620"));
    assert.ok(groupBMsg.body.text.includes("<b>💰 LOAN INFORMATION</b>"));
    assert.ok(groupBMsg.body.text.includes("▪️ Loan Type: Personal expenses"));
    assert.ok(groupBMsg.body.text.includes("▪️ Requested Amount: ₹15,00,000"));
    assert.ok(groupBMsg.body.text.includes("▪️ Monthly Salary: ₹5,000"));
    assert.ok(groupBMsg.body.text.includes("▪️ Existing EMI: ₹500"));
    assert.ok(groupBMsg.body.text.includes("<b>📍 LOCATION</b>"));
    assert.ok(groupBMsg.body.text.includes("▪️ Rasipuram(tk), Namakkal(Dt)."));
    assert.ok(groupBMsg.body.text.includes("<b>📋 APPLICATION DETAILS</b>"));
    assert.ok(groupBMsg.body.text.includes("<code>LF-20261205-GRP101</code>"));
    assert.ok(groupBMsg.body.text.includes("▪️ Status: 🟡 Pending Review"));
    for (const privateValue of [
      "SECRET_PAN_1234",
      "999988887777",
      "SYNTHETIC_OTP_SECRET",
      "SYNTHETIC_PASSWORD_SECRET",
      "SYNTHETIC_BANK_SECRET",
      "Private Employer",
    ]) {
      assert.equal(groupBMsg.body.text.includes(privateValue), false);
    }
    assert.deepEqual(groupBMsg.body.reply_markup, {
      inline_keyboard: [
        [
          {
            text: "View Application",
            url: `https://lead-generation-clinet.vercel.app/dsa/enquiries/${enquiry._id}?source=website`,
          },
        ],
      ],
    });
    assertValidTelegramHtml(groupBMsg.body.text);

    const groupADelivery = state.groupDeliveries.find(
      (delivery) => String(delivery.telegramGroupId) === String(groupA._id)
    );
    const groupBDelivery = state.groupDeliveries.find(
      (delivery) => String(delivery.telegramGroupId) === String(groupB._id)
    );
    assert.equal(String(groupADelivery.enquiryId), String(enquiry._id));
    assert.equal(groupADelivery.referenceId, enquiry.referenceId);
    assert.equal(groupADelivery.status, "failed");
    assert.equal(String(groupBDelivery.enquiryId), String(enquiry._id));
    assert.equal(groupBDelivery.referenceId, enquiry.referenceId);
    assert.equal(groupBDelivery.status, "sent");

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

  it("ignores callback queries so group members cannot change enquiry status", async () => {
    telegramCalls.length = 0;

    const result = await processWebhookUpdate({
      update_id: 3999,
      callback_query: {
        id: "synthetic-callback",
        from: { id: 999999 },
        message: {
          message_id: 123,
          chat: { id: -1001000002, type: "supergroup" },
        },
        data: "status:rejected:LF-20261205-GRP101",
      },
    });

    assert.deepEqual(result, {
      handled: false,
      reason: "Ignored update without chat context",
    });
    assert.equal(telegramCalls.length, 0);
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
    state.groupDeliveries.push({
      _id: new mongoose.Types.ObjectId(),
      telegramGroupId: grp._id,
      referenceId: "LF-20261206-UNREG01",
      status: "sent",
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
    assert.equal(state.groupDeliveries.length, 1);

    const repeatedUnregister = await processWebhookUpdate({
      update_id: 4004,
      message: {
        chat: { id: -1004455667788, type: "supergroup", title: "MUKTIVA Ops" },
        from: { id: 5001 },
        text: "/unregister",
      },
    });
    assert.equal(repeatedUnregister.status, "disabled");
    assert.equal(grp.status, "disabled");
    assert.equal(grp.notificationsEnabled, false);
    assert.equal(state.groupDeliveries.length, 1);
  });

  it("16. explicitly classifies all Telegram API error categories and never marks HTTP 400 parse/chat_id/401 errors as bot removal", async () => {
    assert.equal(
      classifyTelegramApiFailure(400, "Bad Request: chat not found").errorCategory,
      "chat_not_found"
    );
    const notMember = classifyTelegramApiFailure(
      400,
      "Bad Request: bot is not a member of the supergroup chat"
    );
    assert.equal(notMember.errorCategory, "bot_not_a_member");
    assert.equal(notMember.permanentReason, "bot_removed_or_blocked");

    const noRights = classifyTelegramApiFailure(
      400,
      "Bad Request: have no rights to send a message"
    );
    assert.equal(noRights.errorCategory, "not_enough_rights");
    assert.equal(noRights.permanentReason, "insufficient_permissions");

    const kicked = classifyTelegramApiFailure(
      403,
      "Forbidden: bot was kicked from the group chat"
    );
    assert.equal(kicked.errorCategory, "bot_kicked_or_blocked");
    assert.equal(kicked.permanentReason, "bot_removed_or_blocked");

    const rateLimit = classifyTelegramApiFailure(
      429,
      "Too Many Requests: retry after 2",
      { retry_after: 2 }
    );
    assert.equal(rateLimit.errorCategory, "rate_limited");
    assert.equal(rateLimit.isPermanent, false);
    assert.equal(rateLimit.stopRetrying, false);

    const badHtml = classifyTelegramApiFailure(
      400,
      "Bad Request: can't parse entities: Can't find end tag corresponding to start tag"
    );
    assert.equal(badHtml.errorCategory, "invalid_message_html");
    assert.equal(badHtml.permanentReason, "invalid_message_html");
    assert.equal(badHtml.stopRetrying, true);

    const invalidChat = classifyTelegramApiFailure(
      400,
      "Bad Request: chat_id is empty"
    );
    assert.equal(invalidChat.errorCategory, "invalid_chat_id");
    assert.equal(invalidChat.permanentReason, "invalid_chat_id");

    const badToken = classifyTelegramApiFailure(401, "Unauthorized");
    assert.equal(badToken.errorCategory, "invalid_bot_token");
    assert.equal(badToken.isPermanent, false);
    assert.equal(badToken.stopRetrying, true);

    const groupHtml = await TelegramGroup.create({
      chatId: "-100222333444",
      chatType: "supergroup",
      groupName: "HTML Err Group",
      status: "active",
      notificationsEnabled: true,
    });
    const groupRateLimit = await TelegramGroup.create({
      chatId: "-100222333555",
      chatType: "supergroup",
      groupName: "RateLimit Recover Group",
      status: "active",
      notificationsEnabled: true,
    });
    state.users.forEach((u) => {
      u.telegram.isConnected = false;
    });

    const attemptsPerChat = new Map();
    globalThis.fetch = async (url, init = {}) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return ORIGINAL_FETCH(url, init);
      const body = init.body ? JSON.parse(init.body) : {};
      const cid = String(body.chat_id || "");
      const count = (attemptsPerChat.get(cid) || 0) + 1;
      attemptsPerChat.set(cid, count);

      if (cid === "-100222333444") {
        return {
          ok: false,
          status: 400,
          json: async () => ({
            ok: false,
            description: "Bad Request: can't parse entities: wrong tag",
          }),
        };
      }
      if (cid === "-100222333555" && count === 1) {
        return {
          ok: false,
          status: 429,
          json: async () => ({
            ok: false,
            description: "Too Many Requests: retry after 1",
            parameters: { retry_after: 0 },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 9100 } }),
      };
    };

    const result = await notifyAdminsAboutNewEnquiry(
      {
        _id: new mongoose.Types.ObjectId(),
        referenceId: "LF-20261205-CLS400",
        name: "Test User",
        mobile: "9988776655",
        city: "Chennai",
        amount: 200000,
        income: 50000,
        emi: 0,
        purpose: "Personal expenses",
        status: "new",
      },
      "website",
      { requestId: "req-diag-test-1" }
    );

    assert.equal(result.sent, 0);
    assert.equal(result.groupSent, 1);
    assert.equal(result.groupFailed, 1);
    assert.equal(attemptsPerChat.get("-100222333444"), 1);
    assert.equal(attemptsPerChat.get("-100222333555"), 2);
    assert.equal(groupHtml.status, "active");
    assert.equal(groupHtml.notificationsEnabled, true);
    assert.equal(groupRateLimit.status, "active");

    delete process.env.TELEGRAM_BOT_TOKEN;
    const { sendTelegramMessage } = await import(
      "../src/modules/telegram/telegram.service.js"
    );
    const missingTok = await sendTelegramMessage({ chatId: "-1001", text: "hi" });
    assert.equal(missingTok.errorCategory, "missing_bot_token");
    assert.equal(missingTok.stopRetrying, true);
  });

  it("17. discovers new_chat_members bot additions, migrates supergroups, and protects Super Admin diagnostics endpoint", async () => {
    const otherBot = await processWebhookUpdate({
      update_id: 5001,
      message: {
        chat: { id: -100555111, type: "group", title: "Random Group" },
        from: { id: 7777 },
        new_chat_members: [{ id: 1, is_bot: true, username: "AnotherBot" }],
      },
    });
    assert.equal(otherBot.handled, false);
    assert.equal(state.groups.length, 0);

    const addedOwnBot = await processWebhookUpdate({
      update_id: 5002,
      message: {
        chat: { id: -100555222, type: "group", title: "Sales Alerts" },
        from: { id: 7777, username: "group_owner" },
        new_chat_members: [
          {
            id: 99,
            is_bot: true,
            username: "Leadgeneration_Notification_Bot",
          },
        ],
      },
    });
    assert.equal(addedOwnBot.handled, true);
    assert.equal(addedOwnBot.group.status, "pending");
    assert.equal(addedOwnBot.group.notificationsEnabled, false);

    const migrated = await processWebhookUpdate({
      update_id: 5003,
      message: {
        chat: { id: -10099555222, type: "supergroup", title: "Sales Alerts" },
        migrate_from_chat_id: -100555222,
      },
    });
    assert.equal(migrated.handled, true);
    assert.equal(migrated.action, "migrated_supergroup");
    assert.equal(state.groups[0].chatId, "-10099555222");
    assert.equal(state.groups[0].chatType, "supergroup");

    const migratedTo = await processWebhookUpdate({
      update_id: 5004,
      message: {
        chat: { id: -10099555222, type: "group", title: "Sales Alerts" },
        migrate_to_chat_id: -10099555333,
      },
    });
    assert.equal(migratedTo.handled, true);
    assert.equal(migratedTo.action, "migrated_supergroup");
    assert.equal(state.groups[0].chatId, "-10099555333");
    assert.equal(state.groups[0].chatType, "supergroup");

    // Seed a group notification without any PII
    await TelegramGroupNotification.create({
      enquiryId: new mongoose.Types.ObjectId(),
      referenceId: "LF-20261205-DIAG01",
      telegramGroupId: state.groups[0]._id,
      telegramChatId: "-10099555222",
      idempotencyKey: "eid:chat",
      status: "sent",
      telegramMessageId: "4455",
      attempts: 1,
      sentAt: new Date(),
    });

    const unauth = await fetch(
      `${baseUrl}/api/super-admin/telegram-groups/diagnostics`
    );
    assert.equal(unauth.status, 401);

    const dsaRes = await fetch(
      `${baseUrl}/api/super-admin/telegram-groups/diagnostics`,
      {
        headers: { Cookie: `muktiva_session=${state.ids.dsaToken}` },
      }
    );
    assert.equal(dsaRes.status, 403);

    const saRes = await fetch(
      `${baseUrl}/api/super-admin/telegram-groups/diagnostics`,
      {
        headers: { Cookie: `muktiva_session=${state.ids.superAdminToken}` },
      }
    );
    assert.equal(saRes.status, 200);
    const body = await saRes.json();
    assert.equal(body.success, true);
    assert.equal(body.data.config.botConfigured, true);
    assert.equal(body.data.config.webhookSecretConfigured, true);
    assert.deepEqual(body.data.config.expectedAllowedUpdates, [
      "message",
      "my_chat_member",
    ]);
    assert.equal(body.data.groups.summary.pending, 1);
    assert.equal(body.data.deliveries.summary.sent, 1);
    assert.equal(body.data.deliveries.recent[0].referenceId, "LF-20261205-DIAG01");
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes(process.env.TELEGRAM_BOT_TOKEN), false);
    assert.equal(
      serialized.includes(process.env.TELEGRAM_WEBHOOK_SECRET),
      false
    );
  });
});
