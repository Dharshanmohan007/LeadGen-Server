import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import mongoose from "mongoose";

process.env.NODE_ENV = "test";

const { createEnquiry } = await import(
  "../src/modules/enquiry/enquiry.service.js"
);
const { default: Enquiry } = await import("../src/models/enquiry.model.js");
const { default: PortalNotification } = await import(
  "../src/models/portalNotification.model.js"
);
const { default: TelegramGroup } = await import(
  "../src/models/telegramGroup.model.js"
);
const { default: User } = await import("../src/models/user.model.js");

const SAVED_ENV = { ...process.env };
const ORIGINAL_ENQUIRY_CREATE = Enquiry.create;
const ORIGINAL_PORTAL_BULK_WRITE = PortalNotification.bulkWrite;
const ORIGINAL_GROUP_FIND = TelegramGroup.find;
const ORIGINAL_USER_FIND = User.find;
const ORIGINAL_READY_STATE_DESCRIPTOR = Object.getOwnPropertyDescriptor(
  mongoose.connection,
  "readyState"
);

beforeEach(() => {
  process.env = {
    ...SAVED_ENV,
    NODE_ENV: "test",
    VERCEL: "1",
    TELEGRAM_BOT_TOKEN: "123456789:TEST_TOKEN",
    TELEGRAM_BOT_USERNAME: "MuktivaTestBot",
  };
  delete process.env.TELEGRAM_GROUP_CHAT_ID;
});

after(() => {
  Enquiry.create = ORIGINAL_ENQUIRY_CREATE;
  PortalNotification.bulkWrite = ORIGINAL_PORTAL_BULK_WRITE;
  TelegramGroup.find = ORIGINAL_GROUP_FIND;
  User.find = ORIGINAL_USER_FIND;
  if (ORIGINAL_READY_STATE_DESCRIPTOR) {
    Object.defineProperty(
      mongoose.connection,
      "readyState",
      ORIGINAL_READY_STATE_DESCRIPTOR
    );
  }
  process.env = SAVED_ENV;
});

describe("Customer enquiry persistence and notification isolation", () => {
  it("saves first, returns the generated reference, and succeeds when notification delivery fails", async () => {
    const events = [];
    const enquiryId = new mongoose.Types.ObjectId();

    Object.defineProperty(mongoose.connection, "readyState", {
      configurable: true,
      get: () => 1,
    });

    Enquiry.create = async (document) => {
      events.push("saved");
      return {
        ...document,
        _id: enquiryId,
        createdAt: new Date("2026-12-05T12:00:00.000Z"),
      };
    };
    PortalNotification.bulkWrite = async () => ({ upsertedCount: 0 });
    TelegramGroup.find = () => ({ select: async () => [] });
    User.find = () => {
      events.push("notification");
      throw new Error("Synthetic Telegram notification failure");
    };

    const result = await createEnquiry({
      name: "Synthetic Applicant",
      mobile: "9876543210",
      city: "Chennai",
      employment: "Salaried",
      income: 65000,
      company: "Example Services",
      experience: "2-5 years",
      amount: 350000,
      emi: 0,
      purpose: "Education",
      consent: true,
    });

    assert.equal(events[0], "saved");
    assert.ok(events.includes("notification"));
    assert.match(result.referenceId, /^LF-\d{8}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/);
    assert.equal(result.status, "new");
    assert.ok(result.createdAt instanceof Date);
  });
});
