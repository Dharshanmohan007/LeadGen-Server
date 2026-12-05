import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

process.env.NODE_ENV = "test";
delete process.env.MONGODB_URI;
delete process.env.VERCEL;
process.env.CLIENT_URL = "http://localhost:5173";
process.env.TELEGRAM_BOT_TOKEN = "123456789:ABCDEFghijklmnopQRSTuvwxyz123456";
process.env.TELEGRAM_BOT_USERNAME = "muktiva_test_bot";
process.env.TELEGRAM_WEBHOOK_SECRET = "test_webhook_secret_at_least_16_chars";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, "../../LeadGenerationClinet");

const { default: app, getAllowedOrigins } = await import("../src/app.js");
const { resetRateLimiterStoresForTest } = await import(
  "../src/middleware/rateLimit.middleware.js"
);
const { hashSessionToken } = await import("../src/middleware/auth.middleware.js");
const { hashPassword } = await import("../src/utils/password.js");

const { default: User } = await import("../src/models/user.model.js");
const { default: Session } = await import("../src/models/session.model.js");
const { default: Enquiry } = await import("../src/models/enquiry.model.js");
const { default: CibilEnquiry } = await import(
  "../src/models/cibilEnquiry.model.js"
);
const { default: BankRejectedEnquiry } = await import(
  "../src/models/bankRejectedEnquiry.model.js"
);
const { default: PortalNotification } = await import(
  "../src/models/portalNotification.model.js"
);
const { default: TelegramLinkToken } = await import(
  "../src/models/telegramLinkToken.model.js"
);
const { default: TelegramWebhookUpdate } = await import(
  "../src/models/telegramWebhookUpdate.model.js"
);

const originalWebhookUpdateMethods = {
  createIndexes: TelegramWebhookUpdate.createIndexes,
  create: TelegramWebhookUpdate.create,
  findOne: TelegramWebhookUpdate.findOne,
  findOneAndUpdate: TelegramWebhookUpdate.findOneAndUpdate,
  updateOne: TelegramWebhookUpdate.updateOne,
};
const webhookUpdateRecords = [];

const IDS = {
  dsa: "507f1f77bcf86cd799439011",
  dsaTarget: "507f1f77bcf86cd799439012",
  superAdmin: "507f1f77bcf86cd799439014",
  enquiry1: "507f1f77bcf86cd799439021",
  notif1: "507f1f77bcf86cd799439031",
};

const TOKENS = {
  dsa: "phase6-dsa-valid-session-token-123456",
  superAdmin: "phase6-super-valid-session-token-123456",
};

const wrapChain = (result) => {
  const chain = {
    select() {
      return chain;
    },
    sort() {
      return chain;
    },
    skip() {
      return chain;
    },
    limit() {
      return chain;
    },
    lean() {
      return Promise.resolve(result);
    },
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return chain;
};

let server;
let baseUrl;
let usersMap;
let sessionMap;
let sampleEnquiryDoc;
let dsaMutationCount = 0;

before(async () => {
  const pwHash = await hashPassword("ValidPass@123");

  usersMap = new Map([
    [
      IDS.dsa,
      {
        _id: IDS.dsa,
        name: "DSA Phase6",
        email: "dsa.phase6@example.com",
        mobile: "9876543210",
        city: "Bengaluru",
        companyName: "Phase6 Partners",
        passwordHash: pwHash,
        role: "dsa",
        status: "active",
        approvedAt: new Date("2026-01-01T00:00:00Z"),
        createdAt: new Date("2026-01-01T00:00:00Z"),
        telegram: {
          isConnected: true,
          chatId: "555111",
          notificationsEnabled: true,
        },
        async save() {
          return this;
        },
      },
    ],
    [
      IDS.dsaTarget,
      {
        _id: IDS.dsaTarget,
        name: "Target DSA",
        email: "target.phase6@example.com",
        mobile: "9876543211",
        city: "Pune",
        passwordHash: pwHash,
        role: "dsa",
        status: "pending",
        createdAt: new Date("2026-01-02T00:00:00Z"),
        telegram: { isConnected: false, chatId: null },
        async save() {
          return this;
        },
      },
    ],
    [
      IDS.superAdmin,
      {
        _id: IDS.superAdmin,
        name: "Super Phase6",
        email: "super.phase6@example.com",
        mobile: "9876543219",
        city: "Mumbai",
        passwordHash: pwHash,
        role: "super_admin",
        status: "active",
        createdAt: new Date("2026-01-01T00:00:00Z"),
        telegram: { isConnected: false, chatId: null },
        async save() {
          return this;
        },
      },
    ],
  ]);

  sampleEnquiryDoc = {
    _id: IDS.enquiry1,
    referenceId: "LF-20261128-P6TEST01",
    name: "Asha Mehta",
    mobile: "9876500001",
    city: "Bengaluru",
    employment: "Salaried",
    income: 80000,
    company: "Acme Corp",
    experience: "2–5 years",
    amount: 500000,
    emi: 0,
    purpose: "Personal expenses",
    status: "new",
    isArchived: false,
    statusHistory: [],
    notes: [],
    createdAt: new Date("2026-11-28T10:00:00Z"),
    async save() {
      dsaMutationCount += 1;
      return this;
    },
    toObject() {
      const { save, toObject, ...plain } = this;
      return plain;
    },
  };

  sessionMap = new Map();

  Session.findOne = async (filter = {}) => {
    const found = sessionMap.get(filter.tokenHash);
    if (!found) return null;
    if (filter.expiresAt?.$gt && !(found.expiresAt > filter.expiresAt.$gt)) {
      return null;
    }
    return found;
  };
  Session.deleteOne = async (filter = {}) => {
    if (filter.tokenHash) sessionMap.delete(filter.tokenHash);
    return { deletedCount: 1 };
  };
  Session.deleteMany = async () => ({ deletedCount: 0 });
  Session.create = async (doc) => ({
    _id: "607f1f77bcf86cd799439099",
    ...doc,
  });

  User.findById = (id) => wrapChain(usersMap.get(String(id)) || null);
  User.findOne = () => wrapChain(null);
  User.find = () => wrapChain(Array.from(usersMap.values()));
  User.findByIdAndUpdate = (id, update) => {
    const user = usersMap.get(String(id));
    if (user && update?.$set) {
      for (const [k, v] of Object.entries(update.$set)) {
        if (k.startsWith("telegram.")) {
          const subKey = k.slice("telegram.".length);
          user.telegram = { ...(user.telegram || {}), [subKey]: v };
        } else {
          user[k] = v;
        }
      }
    }
    return wrapChain(user || null);
  };

  Enquiry.find = () => wrapChain([sampleEnquiryDoc.toObject()]);
  Enquiry.findOne = async () => sampleEnquiryDoc;
  Enquiry.countDocuments = async () => 1;
  Enquiry.aggregate = async () => [{ _id: "new", count: 1 }];

  for (const Model of [CibilEnquiry, BankRejectedEnquiry]) {
    Model.find = () => wrapChain([]);
    Model.findOne = async () => null;
    Model.countDocuments = async () => 0;
    Model.aggregate = async () => [];
  }

  PortalNotification.find = () => wrapChain([]);
  PortalNotification.countDocuments = async () => 0;
  PortalNotification.findOneAndUpdate = () =>
    wrapChain({ _id: IDS.notif1, recipientAdminId: IDS.dsa, isRead: true });
  PortalNotification.updateMany = async () => ({ modifiedCount: 1 });

  TelegramLinkToken.deleteMany = async () => ({ deletedCount: 0 });
  TelegramLinkToken.create = async (doc) => doc;

  webhookUpdateRecords.length = 0;
  TelegramWebhookUpdate.createIndexes = async () => [];
  TelegramWebhookUpdate.create = async (doc) => {
    if (webhookUpdateRecords.some((entry) => entry.updateId === doc.updateId)) {
      const duplicateError = new Error("E11000 duplicate updateId");
      duplicateError.code = 11000;
      throw duplicateError;
    }
    const record = { ...doc };
    webhookUpdateRecords.push(record);
    return record;
  };
  TelegramWebhookUpdate.findOne = async (filter = {}) =>
    webhookUpdateRecords.find((entry) => entry.updateId === filter.updateId) || null;
  TelegramWebhookUpdate.findOneAndUpdate = async (filter = {}, update = {}) => {
    const record = webhookUpdateRecords.find(
      (entry) =>
        entry.updateId === filter.updateId &&
        (!filter.status || entry.status === filter.status) &&
        (!filter.leaseOwner || entry.leaseOwner === filter.leaseOwner)
    );
    if (!record) return null;
    if (update.$set) Object.assign(record, update.$set);
    return record;
  };
  TelegramWebhookUpdate.updateOne = async (filter = {}, update = {}) => {
    const record = webhookUpdateRecords.find(
      (entry) =>
        entry.updateId === filter.updateId &&
        (!filter.status || entry.status === filter.status) &&
        (!filter.leaseOwner || entry.leaseOwner === filter.leaseOwner)
    );
    if (!record) return { matchedCount: 0, modifiedCount: 0 };
    if (update.$set) Object.assign(record, update.$set);
    return { matchedCount: 1, modifiedCount: 1 };
  };

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await resetRateLimiterStoresForTest();
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  TelegramWebhookUpdate.createIndexes = originalWebhookUpdateMethods.createIndexes;
  TelegramWebhookUpdate.create = originalWebhookUpdateMethods.create;
  TelegramWebhookUpdate.findOne = originalWebhookUpdateMethods.findOne;
  TelegramWebhookUpdate.findOneAndUpdate =
    originalWebhookUpdateMethods.findOneAndUpdate;
  TelegramWebhookUpdate.updateOne = originalWebhookUpdateMethods.updateOne;
});

beforeEach(async () => {
  await resetRateLimiterStoresForTest();
  dsaMutationCount = 0;
  sampleEnquiryDoc.status = "new";
  usersMap.get(IDS.dsa).passwordHash = await hashPassword("ValidPass@123");
  usersMap.get(IDS.dsa).telegram = {
    isConnected: true,
    chatId: "555111",
    notificationsEnabled: true,
  };
  usersMap.get(IDS.dsaTarget).status = "pending";

  sessionMap.clear();
  sessionMap.set(hashSessionToken(TOKENS.dsa), {
    _id: "607f1f77bcf86cd799439001",
    tokenHash: hashSessionToken(TOKENS.dsa),
    userId: IDS.dsa,
    role: "dsa",
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  sessionMap.set(hashSessionToken(TOKENS.superAdmin), {
    _id: "607f1f77bcf86cd799439002",
    tokenHash: hashSessionToken(TOKENS.superAdmin),
    userId: IDS.superAdmin,
    role: "super_admin",
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
});

describe("Phase 6: CORS, CSRF Protection & HTTP Security Headers", () => {
  it("enforces allowed and rejected CORS origins cleanly and strips localhost/wildcards in production", async () => {
    // Production origin resolution allows ONLY exact HTTPS origins and strips localhost/wildcards
    const prodOrigins = getAllowedOrigins({
      NODE_ENV: "production",
      VERCEL: "1",
      CLIENT_URL: "http://localhost:5173,https://lead-generation-clinet.vercel.app,*",
      FRONTEND_URL: "http://127.0.0.1:5173",
      ALLOWED_ORIGINS: "https://*.vercel.app,http://insecure.example.com",
    });
    assert.deepEqual(prodOrigins, ["https://lead-generation-clinet.vercel.app"]);

    // Local dev allows localhost:5173, 127.0.0.1:5173, and exact deployed origin
    const localOrigins = getAllowedOrigins({
      NODE_ENV: "development",
      CLIENT_URL: "http://localhost:5173",
    });
    assert.ok(localOrigins.includes("http://localhost:5173"));
    assert.ok(localOrigins.includes("http://127.0.0.1:5173"));
    assert.ok(localOrigins.includes("https://lead-generation-clinet.vercel.app"));

    // Allowed credentialed CORS GET requests
    for (const allowedOrigin of [
      "http://localhost:5173",
      "https://lead-generation-clinet.vercel.app",
    ]) {
      const res = await fetch(`${baseUrl}/api/dsa/dashboard/stats`, {
        headers: {
          Origin: allowedOrigin,
          Cookie: `muktiva_session=${TOKENS.dsa}`,
        },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("access-control-allow-origin"), allowedOrigin);
      assert.equal(res.headers.get("access-control-allow-credentials"), "true");
      assert.ok((res.headers.get("vary") || "").includes("Origin"));
    }

    // Rejected CORS origins cannot read protected APIs
    for (const badOrigin of [
      "https://evil.example.com",
      "https://lead-generation-clinet.vercel.app.evil.com",
      "null",
      "https://*.vercel.app",
    ]) {
      const res = await fetch(`${baseUrl}/api/dsa/dashboard/stats`, {
        headers: {
          Origin: badOrigin,
          Cookie: `muktiva_session=${TOKENS.dsa}`,
        },
      });
      assert.equal(res.status, 403);
      const body = await res.json();
      assert.equal(body.errorCode, "CORS_ORIGIN_DENIED");
      assert.equal(res.headers.get("access-control-allow-origin"), null);
      assert.equal(res.headers.get("access-control-allow-credentials"), null);
    }
  });

  it("handles preflight OPTIONS requests accurately for trusted and untrusted origins", async () => {
    const validPreflight = await fetch(`${baseUrl}/api/dsa/profile`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://lead-generation-clinet.vercel.app",
        "Access-Control-Request-Method": "PATCH",
        "Access-Control-Request-Headers": "Content-Type",
      },
    });
    assert.equal(validPreflight.status, 204);
    assert.equal(
      validPreflight.headers.get("access-control-allow-origin"),
      "https://lead-generation-clinet.vercel.app"
    );
    assert.equal(
      validPreflight.headers.get("access-control-allow-credentials"),
      "true"
    );
    assert.ok(
      (validPreflight.headers.get("access-control-allow-methods") || "").includes(
        "PATCH"
      )
    );
    assert.equal(
      validPreflight.headers.get("x-content-type-options"),
      "nosniff"
    );

    const badPreflight = await fetch(`${baseUrl}/api/dsa/profile`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://attacker.example.com",
        "Access-Control-Request-Method": "PATCH",
      },
    });
    assert.equal(badPreflight.status, 403);
    assert.equal(badPreflight.headers.get("access-control-allow-origin"), null);
  });

  it("blocks missing, null, or untrusted Origin/Referer headers on protected mutations (CSRF defense)", async () => {
    // Missing Origin and Referer on cookie-authenticated mutation -> 403 CSRF_ORIGIN_REQUIRED
    const missingHeadersRes = await fetch(`${baseUrl}/api/dsa/enquiries/${IDS.enquiry1}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: `muktiva_session=${TOKENS.dsa}`,
      },
      body: JSON.stringify({ status: "contacted" }),
    });
    assert.equal(missingHeadersRes.status, 403);
    assert.equal((await missingHeadersRes.json()).errorCode, "CSRF_ORIGIN_REQUIRED");
    assert.equal(dsaMutationCount, 0);

    // Missing Origin on logout, telegram link, and change-password -> 403
    for (const [method, urlPath] of [
      ["POST", "/api/auth/logout"],
      ["POST", "/api/telegram/link"],
      ["POST", "/api/auth/change-password"],
      ["PATCH", `/api/super-admin/admins/${IDS.dsaTarget}/status`],
    ]) {
      const token = urlPath.includes("super-admin")
        ? TOKENS.superAdmin
        : TOKENS.dsa;
      const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          Cookie: `muktiva_session=${token}`,
        },
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 403, `Expected CSRF block on ${method} ${urlPath}`);
      assert.equal((await res.json()).errorCode, "CSRF_ORIGIN_REQUIRED");
    }

    // Sandboxed/null Origin -> 403
    const nullOriginRes = await fetch(`${baseUrl}/api/dsa/profile`, {
      method: "PATCH",
      headers: {
        Origin: "null",
        "Content-Type": "application/json",
        Cookie: `muktiva_session=${TOKENS.dsa}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(nullOriginRes.status, 403);

    // Untrusted Origin (including cross-site attack with valid Referer spoof attempt) -> 403
    const evilOriginRes = await fetch(`${baseUrl}/api/dsa/profile`, {
      method: "PATCH",
      headers: {
        Origin: "https://evil.com",
        Referer: "http://localhost:5173/dsa/profile",
        "Content-Type": "application/json",
        Cookie: `muktiva_session=${TOKENS.dsa}`,
      },
      body: JSON.stringify({
        name: "DSA Phase6",
        mobile: "9876543210",
        city: "Bengaluru",
        companyName: "Co",
      }),
    });
    assert.equal(evilOriginRes.status, 403);
    assert.equal(dsaMutationCount, 0);

    // Prefix-attack Referer when Origin is absent -> 403 CSRF_ORIGIN_DENIED
    const prefixRefererRes = await fetch(`${baseUrl}/api/dsa/profile`, {
      method: "PATCH",
      headers: {
        Referer: "https://lead-generation-clinet.vercel.app.evil.com/pwn",
        "Content-Type": "application/json",
        Cookie: `muktiva_session=${TOKENS.dsa}`,
      },
      body: JSON.stringify({
        name: "DSA Phase6",
        mobile: "9876543210",
        city: "Bengaluru",
        companyName: "Co",
      }),
    });
    assert.equal(prefixRefererRes.status, 403);
    assert.equal((await prefixRefererRes.json()).errorCode, "CSRF_ORIGIN_DENIED");

    // Valid Referer fallback when Origin is absent -> 200 OK
    const validRefererFallback = await fetch(
      `${baseUrl}/api/dsa/enquiries/website/${IDS.enquiry1}`,
      {
        method: "PATCH",
        headers: {
          Referer: "https://lead-generation-clinet.vercel.app/dsa/enquiries",
          "Content-Type": "application/json",
          Cookie: `muktiva_session=${TOKENS.dsa}`,
        },
        body: JSON.stringify({ status: "contacted" }),
      }
    );
    assert.equal(validRefererFallback.status, 200);
    assert.equal(dsaMutationCount, 1);
  });

  it("enforces application/json Content-Type on payload mutations while permitting valid bodyless Axios calls", async () => {
    for (const contentType of [
      "text/plain",
      "application/x-www-form-urlencoded",
      "multipart/form-data; boundary=----abc",
    ]) {
      const badCtRes = await fetch(`${baseUrl}/api/dsa/profile`, {
        method: "PATCH",
        headers: {
          Origin: "http://localhost:5173",
          "Content-Type": contentType,
          Cookie: `muktiva_session=${TOKENS.dsa}`,
        },
        body: "name=Hacker",
      });
      assert.equal(badCtRes.status, 415);
      assert.equal((await badCtRes.json()).errorCode, "UNSUPPORTED_MEDIA_TYPE");
    }

    // Missing Content-Type on payload route -> 415
    const missingCtPayload = await fetch(`${baseUrl}/api/dsa/profile`, {
      method: "PATCH",
      headers: {
        Origin: "http://localhost:5173",
        Cookie: `muktiva_session=${TOKENS.dsa}`,
      },
      body: JSON.stringify({ name: "Test" }),
    });
    assert.equal(missingCtPayload.status, 415);

    // Bodyless Axios actions (logout, telegram link/disconnect, notifications read) succeed without Content-Type
    for (const [method, urlPath] of [
      ["PATCH", `/api/dsa/notifications/${IDS.notif1}/read`],
      ["PATCH", "/api/dsa/notifications/read-all"],
      ["POST", "/api/telegram/link"],
      ["DELETE", "/api/telegram/disconnect"],
      ["POST", "/api/auth/logout"],
    ]) {
      const okBodyless = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers: {
          Origin: "https://lead-generation-clinet.vercel.app",
          Cookie: `muktiva_session=${TOKENS.dsa}`,
        },
      });
      assert.equal(okBodyless.status, 200, `${method} ${urlPath} should allow bodyless Axios request`);
    }
  });

  it("preserves all valid authenticated mutations and Telegram webhook compatibility", async () => {
    // Valid authenticated JSON mutations across DSA, Super Admin, Telegram, and Password Change
    const profileUpdateRes = await fetch(`${baseUrl}/api/dsa/profile`, {
      method: "PATCH",
      headers: {
        Origin: "https://lead-generation-clinet.vercel.app",
        "Content-Type": "application/json",
        Cookie: `muktiva_session=${TOKENS.dsa}`,
      },
      body: JSON.stringify({
        name: "DSA Phase6 Updated",
        mobile: "9876543210",
        city: "Bengaluru",
        companyName: "Phase6 Partners",
      }),
    });
    assert.equal(profileUpdateRes.status, 200);

    const changePwRes = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: "POST",
      headers: {
        Origin: "https://lead-generation-clinet.vercel.app",
        "Content-Type": "application/json",
        Cookie: `muktiva_session=${TOKENS.dsa}`,
      },
      body: JSON.stringify({
        currentPassword: "ValidPass@123",
        newPassword: "NewValidPass@456",
        confirmPassword: "NewValidPass@456",
      }),
    });
    assert.equal(changePwRes.status, 200);

    const updateEnquiryRes = await fetch(
      `${baseUrl}/api/dsa/enquiries/website/${IDS.enquiry1}`,
      {
        method: "PATCH",
        headers: {
          Origin: "https://lead-generation-clinet.vercel.app",
          "Content-Type": "application/json; charset=utf-8",
          Cookie: `muktiva_session=${TOKENS.dsa}`,
        },
        body: JSON.stringify({ status: "in_progress" }),
      }
    );
    assert.equal(updateEnquiryRes.status, 200);

    const tgPrefsRes = await fetch(`${baseUrl}/api/telegram/notifications`, {
      method: "PATCH",
      headers: {
        Origin: "http://localhost:5173",
        "Content-Type": "application/json",
        Cookie: `muktiva_session=${TOKENS.dsa}`,
      },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(tgPrefsRes.status, 200);

    const approveDsaRes = await fetch(
      `${baseUrl}/api/super-admin/admins/${IDS.dsaTarget}/status`,
      {
        method: "PATCH",
        headers: {
          Origin: "https://lead-generation-clinet.vercel.app",
          "Content-Type": "application/json",
          Cookie: `muktiva_session=${TOKENS.superAdmin}`,
        },
        body: JSON.stringify({ status: "active" }),
      }
    );
    assert.equal(approveDsaRes.status, 200);

    // Telegram server-to-server webhook works WITHOUT Origin or Referer headers
    const webhookRes = await fetch(`${baseUrl}/api/telegram/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token":
          process.env.TELEGRAM_WEBHOOK_SECRET,
      },
      body: JSON.stringify({ update_id: 9001 }),
    });
    assert.equal(webhookRes.status, 200);
    assert.deepEqual(await webhookRes.json(), { ok: true });

    // Invalid webhook secret still rejected with 401
    const badWebhookRes = await fetch(`${baseUrl}/api/telegram/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": "wrong-secret",
      },
      body: JSON.stringify({ update_id: 9002 }),
    });
    assert.equal(badWebhookRes.status, 401);
  });

  it("sets required backend security headers (including HTTPS-production-only HSTS) and verifies frontend Vercel headers", async () => {
    const httpRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: "http://localhost:5173" },
    });
    assert.equal(httpRes.status, 200);
    assert.equal(httpRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(httpRes.headers.get("x-frame-options"), "DENY");
    assert.equal(httpRes.headers.get("referrer-policy"), "no-referrer");
    assert.ok(
      (httpRes.headers.get("permissions-policy") || "").includes("camera=()")
    );
    assert.ok(
      (httpRes.headers.get("content-security-policy") || "").includes(
        "default-src 'none'"
      )
    );
    assert.equal(httpRes.headers.get("x-xss-protection"), null);
    assert.equal(httpRes.headers.get("feature-policy"), null);
    assert.equal(
      httpRes.headers.get("strict-transport-security"),
      null,
      "HSTS must not be emitted on local HTTP responses"
    );

    // Simulate HTTPS behind Vercel proxy in production
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVercel = process.env.VERCEL;
    process.env.NODE_ENV = "production";
    process.env.VERCEL = "1";
    try {
      const httpsRes = await fetch(`${baseUrl}/api/health`, {
        headers: {
          "X-Forwarded-Proto": "https",
          Origin: "https://lead-generation-clinet.vercel.app",
        },
      });
      assert.equal(httpsRes.status, 200);
      assert.equal(
        httpsRes.headers.get("strict-transport-security"),
        "max-age=31536000; includeSubDomains"
      );
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
    }

    // Verify Frontend Vercel security headers configuration
    const vercelConfigPath = path.join(FRONTEND_DIR, "vercel.json");
    const vercelConfig = JSON.parse(fs.readFileSync(vercelConfigPath, "utf8"));
    assert.ok(Array.isArray(vercelConfig.headers) && vercelConfig.headers.length > 0);
    const globalRule = vercelConfig.headers.find((h) => h.source === "/(.*)");
    assert.ok(globalRule);

    const headerMap = Object.fromEntries(
      globalRule.headers.map((entry) => [entry.key, entry.value])
    );
    assert.equal(headerMap["X-Content-Type-Options"], "nosniff");
    assert.equal(headerMap["X-Frame-Options"], "DENY");
    assert.equal(
      headerMap["Referrer-Policy"],
      "strict-origin-when-cross-origin"
    );
    assert.equal(
      headerMap["Strict-Transport-Security"],
      "max-age=31536000; includeSubDomains"
    );
    assert.ok(headerMap["Permissions-Policy"].includes("camera=()"));
    assert.equal(headerMap["X-XSS-Protection"], undefined);
    assert.equal(headerMap["Feature-Policy"], undefined);

    const csp = headerMap["Content-Security-Policy-Report-Only"];
    assert.ok(csp, "Frontend should start with Content-Security-Policy-Report-Only");
    assert.ok(csp.includes("default-src 'self'"));
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.ok(csp.includes("https://www.googletagmanager.com"));
    assert.ok(csp.includes("https://lead-gen-server-beta.vercel.app"));

    // Verify compiled frontend bundle never leaks backend secret names/strings
    const distAssetsDir = path.join(FRONTEND_DIR, "dist", "assets");
    if (fs.existsSync(distAssetsDir)) {
      const bundleFiles = fs
        .readdirSync(distAssetsDir)
        .filter((f) => f.endsWith(".js"));
      assert.ok(bundleFiles.length > 0);
      for (const file of bundleFiles) {
        const content = fs.readFileSync(path.join(distAssetsDir, file), "utf8");
        assert.ok(!content.includes("MONGODB_URI"));
        assert.ok(!content.includes("TELEGRAM_BOT_TOKEN"));
        assert.ok(!content.includes("TELEGRAM_WEBHOOK_SECRET"));
        assert.ok(!content.includes("SMTP_PASS"));
        assert.ok(!content.includes("mongodb+srv://"));
      }
    }
  });
});
