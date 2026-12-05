import assert from "node:assert/strict";
import { describe, it } from "node:test";

process.env.NODE_ENV = "test";

const { default: TelegramWebhookUpdate } = await import(
  "../src/models/telegramWebhookUpdate.model.js"
);
const {
  processTelegramWebhookUpdate,
  WEBHOOK_UPDATE_LEASE_MS,
  WEBHOOK_UPDATE_RETENTION_MS,
} = await import("../src/modules/telegram/telegramWebhookUpdate.service.js");

const createMemoryModel = () => {
  const records = new Map();
  let createIndexesCalls = 0;

  const matches = (record, filter) => {
    if (!record || record.updateId !== filter.updateId) return false;
    if (filter.status && record.status !== filter.status) return false;
    if (filter.leaseOwner && record.leaseOwner !== filter.leaseOwner) return false;

    if (filter.$or) {
      return filter.$or.some((condition) => {
        if (condition.status === "failed") {
          return record.status === "failed";
        }
        if (condition.status === "processing") {
          const leaseLimit = condition.leaseExpiresAt?.$lte;
          return (
            record.status === "processing" &&
            record.leaseExpiresAt instanceof Date &&
            record.leaseExpiresAt <= leaseLimit
          );
        }
        return false;
      });
    }

    return true;
  };

  const applyUpdate = (record, update) => {
    Object.assign(record, update.$set || {});
    for (const [field, increment] of Object.entries(update.$inc || {})) {
      record[field] = (record[field] || 0) + increment;
    }
    for (const field of Object.keys(update.$unset || {})) {
      delete record[field];
    }
  };

  return {
    records,
    get createIndexesCalls() {
      return createIndexesCalls;
    },
    async createIndexes() {
      createIndexesCalls += 1;
      return [];
    },
    async create(document) {
      if (records.has(document.updateId)) {
        const duplicateError = new Error("duplicate key");
        duplicateError.code = 11000;
        throw duplicateError;
      }
      const record = { ...document };
      records.set(document.updateId, record);
      return record;
    },
    async findOne(filter) {
      return records.get(filter.updateId) || null;
    },
    async findOneAndUpdate(filter, update) {
      const record = records.get(filter.updateId);
      if (!matches(record, filter)) return null;
      applyUpdate(record, update);
      return record;
    },
    async updateOne(filter, update) {
      const record = records.get(filter.updateId);
      if (!matches(record, filter)) return { matchedCount: 0, modifiedCount: 0 };
      applyUpdate(record, update);
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
};

const makeUpdate = (updateId, text = "/help") => ({
  update_id: updateId,
  message: {
    chat: { id: -1000001, type: "supergroup", title: "Synthetic Test Group" },
    from: { id: 7001 },
    text,
  },
});

describe("Telegram webhook update-ID idempotency", () => {
  it("processes new IDs once and ignores replayed IDs even with changed payloads", async () => {
    const model = createMemoryModel();
    const dispatched = [];
    const handler = async (update) => {
      dispatched.push(update.message.text);
      return { handled: true };
    };

    const first = await processTelegramWebhookUpdate(makeUpdate(101), {
      model,
      handler,
    });
    const replay = await processTelegramWebhookUpdate(
      makeUpdate(101, "/unregister"),
      { model, handler }
    );
    const independent = await processTelegramWebhookUpdate(makeUpdate(102), {
      model,
      handler,
    });

    assert.equal(first.state, "processed");
    assert.equal(replay.state, "already_processed");
    assert.equal(independent.state, "processed");
    assert.deepEqual(dispatched, ["/help", "/help"]);
    assert.equal(model.records.size, 2);
    assert.equal(model.records.get(101).status, "processed");
    assert.equal(model.records.get(101).updateType, "message");
    assert.ok(model.records.get(101).expiresAt instanceof Date);
    assert.ok(
      model.records.get(101).expiresAt.getTime() >=
        Date.now() + WEBHOOK_UPDATE_RETENTION_MS - 1000
    );
    assert.equal(model.records.get(101).message, undefined);
  });

  it("allows only one concurrent handler and leaves an active lease unexpired", async () => {
    const model = createMemoryModel();
    let dispatchCount = 0;
    let notifyStarted;
    const started = new Promise((resolve) => {
      notifyStarted = resolve;
    });
    let releaseHandler;
    const gate = new Promise((resolve) => {
      releaseHandler = resolve;
    });
    const handler = async () => {
      dispatchCount += 1;
      notifyStarted();
      await gate;
      return { handled: true };
    };

    const firstPromise = processTelegramWebhookUpdate(makeUpdate(201), {
      model,
      handler,
    });
    await started;

    const activeRecord = model.records.get(201);
    assert.equal(activeRecord.status, "processing");
    assert.equal(activeRecord.expiresAt, null);
    assert.ok(activeRecord.leaseExpiresAt.getTime() > Date.now());

    const concurrent = await processTelegramWebhookUpdate(makeUpdate(201), {
      model,
      handler,
    });
    assert.equal(concurrent.state, "in_progress");

    releaseHandler();
    const first = await firstPromise;
    assert.equal(first.state, "processed");
    assert.equal(dispatchCount, 1);
    assert.equal(model.records.size, 1);
  });

  it("records handler failures safely and permits a retry without storing raw errors", async () => {
    const model = createMemoryModel();
    const sensitiveLikeError = new Error(
      "Synthetic private message content and token-like error detail"
    );

    await assert.rejects(
      processTelegramWebhookUpdate(makeUpdate(301), {
        model,
        handler: async () => {
          throw sensitiveLikeError;
        },
      }),
      sensitiveLikeError
    );

    const failed = model.records.get(301);
    assert.equal(failed.status, "failed");
    assert.equal(failed.lastErrorCode, "HANDLER_FAILED");
    assert.equal(JSON.stringify(failed).includes(sensitiveLikeError.message), false);
    assert.ok(failed.expiresAt instanceof Date);

    const retry = await processTelegramWebhookUpdate(makeUpdate(301), {
      model,
      handler: async () => ({ handled: true }),
    });

    assert.equal(retry.state, "processed");
    assert.equal(model.records.get(301).status, "processed");
    assert.equal(model.records.get(301).attempts, 2);
  });

  it("reclaims expired leases but does not replace active or processed records", async () => {
    const model = createMemoryModel();
    const now = new Date();
    model.records.set(401, {
      updateId: 401,
      updateType: "message",
      status: "processing",
      attempts: 1,
      leaseOwner: "expired-owner",
      leaseExpiresAt: new Date(now.getTime() - 1),
      expiresAt: null,
    });
    model.records.set(402, {
      updateId: 402,
      updateType: "message",
      status: "processing",
      attempts: 1,
      leaseOwner: "active-owner",
      leaseExpiresAt: new Date(now.getTime() + WEBHOOK_UPDATE_LEASE_MS),
      expiresAt: null,
    });
    model.records.set(403, {
      updateId: 403,
      updateType: "message",
      status: "processed",
      attempts: 1,
      leaseOwner: null,
      leaseExpiresAt: null,
      expiresAt: new Date(now.getTime() + WEBHOOK_UPDATE_RETENTION_MS),
    });

    const calls = [];
    const handler = async (update) => {
      calls.push(update.update_id);
      return { handled: true };
    };

    const recovered = await processTelegramWebhookUpdate(makeUpdate(401), {
      model,
      handler,
    });
    const active = await processTelegramWebhookUpdate(makeUpdate(402), {
      model,
      handler,
    });
    const processed = await processTelegramWebhookUpdate(makeUpdate(403), {
      model,
      handler,
    });

    assert.equal(recovered.state, "processed");
    assert.equal(model.records.get(401).attempts, 2);
    assert.equal(active.state, "in_progress");
    assert.equal(processed.state, "already_processed");
    assert.deepEqual(calls, [401]);
    assert.equal(model.records.get(403).status, "processed");
  });

  it("rejects missing and unsafe update IDs without creating records", async () => {
    const model = createMemoryModel();
    for (const update of [
      {},
      { update_id: "501" },
      { update_id: -1 },
      { update_id: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      await assert.rejects(
        processTelegramWebhookUpdate(update, { model }),
        (error) => error.statusCode === 400
      );
    }
    assert.equal(model.records.size, 0);
    assert.equal(model.createIndexesCalls, 0);
  });

  it("marks unsupported update kinds processed without retaining their payload", async () => {
    const model = createMemoryModel();
    let calls = 0;
    const result = await processTelegramWebhookUpdate(
      { update_id: 601, channel_post: { text: "private synthetic content" } },
      {
        model,
        handler: async () => {
          calls += 1;
          return { handled: false };
        },
      }
    );

    assert.equal(result.state, "processed");
    assert.equal(calls, 1);
    assert.equal(model.records.get(601).updateType, "unsupported");
    assert.equal(JSON.stringify(model.records.get(601)).includes("private synthetic content"), false);
  });

  it("declares an actual unique update-ID index and terminal-record TTL index", () => {
    const indexes = TelegramWebhookUpdate.schema.indexes();
    assert.ok(
      indexes.some(([keys, options]) => keys.updateId === 1 && options.unique)
    );
    assert.ok(
      indexes.some(
        ([keys, options]) => keys.expiresAt === 1 && options.expireAfterSeconds === 0
      )
    );
  });
});
