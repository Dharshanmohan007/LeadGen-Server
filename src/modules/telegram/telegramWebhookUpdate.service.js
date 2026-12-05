import crypto from "node:crypto";
import TelegramWebhookUpdate from "../../models/telegramWebhookUpdate.model.js";
import { processWebhookUpdate } from "./telegram.service.js";

export const WEBHOOK_UPDATE_LEASE_MS = 2 * 60 * 1000;
export const WEBHOOK_UPDATE_LEASE_RENEWAL_MS = 30 * 1000;
// Terminal records are retained for 30 days; processing records use lease expiry only.
export const WEBHOOK_UPDATE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const indexPromises = new WeakMap();

const getUpdateType = (update) => {
  if (update.my_chat_member !== undefined) return "my_chat_member";
  if (update.message !== undefined) return "message";
  return "unsupported";
};

const makeInvalidUpdateError = () => {
  const error = new Error("Invalid Telegram webhook update.");
  error.statusCode = 400;
  error.errorCode = "INVALID_TELEGRAM_UPDATE";
  return error;
};

const ensureIndexes = async (model) => {
  if (typeof model.createIndexes !== "function") return;

  let promise = indexPromises.get(model);
  if (!promise) {
    promise = Promise.resolve()
      .then(() => model.createIndexes())
      .catch((error) => {
        indexPromises.delete(model);
        throw error;
      });
    indexPromises.set(model, promise);
  }

  await promise;
};

const isDuplicateKeyError = (error) => error?.code === 11000;

const createInitialClaim = async ({ model, updateId, updateType, leaseOwner, now }) => {
  try {
    await model.create({
      updateId,
      updateType,
      status: "processing",
      attempts: 1,
      leaseOwner,
      leaseExpiresAt: new Date(now.getTime() + WEBHOOK_UPDATE_LEASE_MS),
      receivedAt: now,
      expiresAt: null,
      lastErrorCode: null,
    });
    return "claimed";
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
  }

  const reclaimed = await model.findOneAndUpdate(
    {
      updateId,
      $or: [
        { status: "failed" },
        { status: "processing", leaseExpiresAt: { $lte: now } },
      ],
    },
    {
      $set: {
        status: "processing",
        updateType,
        leaseOwner,
        leaseExpiresAt: new Date(now.getTime() + WEBHOOK_UPDATE_LEASE_MS),
        expiresAt: null,
        lastErrorCode: null,
      },
      $inc: { attempts: 1 },
      $unset: { processedAt: 1 },
    },
    { new: true }
  );

  if (reclaimed) return "claimed";

  const existing = await model.findOne({ updateId });
  if (existing?.status === "processed") return "already_processed";
  return "in_progress";
};

const setTerminalState = async ({
  model,
  updateId,
  leaseOwner,
  status,
  now,
  lastErrorCode = null,
}) => {
  const isProcessed = status === "processed";
  return model.findOneAndUpdate(
    { updateId, status: "processing", leaseOwner },
    {
      $set: {
        status,
        leaseOwner: null,
        leaseExpiresAt: null,
        processedAt: isProcessed ? now : null,
        lastErrorCode,
        expiresAt: new Date(now.getTime() + WEBHOOK_UPDATE_RETENTION_MS),
      },
    },
    { new: true }
  );
};

export const processTelegramWebhookUpdate = async (
  update,
  {
    model = TelegramWebhookUpdate,
    handler = processWebhookUpdate,
    now = () => new Date(),
  } = {}
) => {
  if (
    !update ||
    typeof update !== "object" ||
    Array.isArray(update) ||
    !Number.isSafeInteger(update.update_id) ||
    update.update_id < 0
  ) {
    throw makeInvalidUpdateError();
  }

  await ensureIndexes(model);

  const updateId = update.update_id;
  const updateType = getUpdateType(update);
  const leaseOwner = crypto.randomUUID();
  const claimState = await createInitialClaim({
    model,
    updateId,
    updateType,
    leaseOwner,
    now: now(),
  });

  if (claimState !== "claimed") {
    return { state: claimState };
  }

  let leaseLost = false;
  let renewalPromise = Promise.resolve();
  let stopped = false;

  const renewalTimer = setInterval(() => {
    renewalPromise = renewalPromise
      .then(async () => {
        const renewed = await model.updateOne(
          { updateId, status: "processing", leaseOwner },
          {
            $set: {
              leaseExpiresAt: new Date(
                now().getTime() + WEBHOOK_UPDATE_LEASE_MS
              ),
            },
          }
        );
        if (renewed?.matchedCount !== 1) leaseLost = true;
      })
      .catch(() => {
        leaseLost = true;
      });
  }, WEBHOOK_UPDATE_LEASE_RENEWAL_MS);
  renewalTimer.unref?.();

  const stopRenewal = async () => {
    if (!stopped) {
      stopped = true;
      clearInterval(renewalTimer);
    }
    await renewalPromise;
  };

  try {
    const result = await handler(update);
    await stopRenewal();

    if (leaseLost) {
      const error = new Error("Telegram webhook processing lease was lost.");
      error.code = "WEBHOOK_LEASE_LOST";
      throw error;
    }

    const processed = await setTerminalState({
      model,
      updateId,
      leaseOwner,
      status: "processed",
      now: now(),
    });
    if (!processed) {
      const error = new Error("Telegram webhook processing lease was lost.");
      error.code = "WEBHOOK_LEASE_LOST";
      throw error;
    }

    return { state: "processed", result };
  } catch (error) {
    await stopRenewal();
    try {
      await setTerminalState({
        model,
        updateId,
        leaseOwner,
        status: "failed",
        now: now(),
        lastErrorCode:
          error?.code === "WEBHOOK_LEASE_LOST"
            ? "LEASE_LOST"
            : "HANDLER_FAILED",
      });
    } catch {
      // The lease will become reclaimable after its expiration if MongoDB is unavailable.
    }
    throw error;
  }
};