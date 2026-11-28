import assert from "node:assert/strict";
import express from "express";
import http from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";

process.env.NODE_ENV = "test";
delete process.env.MONGODB_URI;
delete process.env.VERCEL;
delete process.env.TRUST_PROXY;
process.env.CLIENT_URL = "http://localhost:5173";
process.env.TELEGRAM_BOT_TOKEN = "123456789:ABCDEFghijklmnopQRSTuvwxyz123456";
process.env.TELEGRAM_BOT_USERNAME = "muktiva_test_bot";
process.env.TELEGRAM_WEBHOOK_SECRET = "test_webhook_secret_at_least_16_chars";

const { default: app, resolveTrustProxy } = await import("../src/app.js");
const { validateEnv } = await import("../src/config/env.js");
const { errorHandler } = await import("../src/middleware/error.middleware.js");
const {
  createApiRateLimiter,
  loginLimiter,
  RATE_LIMIT_POLICIES,
  resetRateLimiterStoresForTest,
} = await import("../src/middleware/rateLimit.middleware.js");
const { hashSessionToken } = await import("../src/middleware/auth.middleware.js");
const { hashPassword } = await import("../src/utils/password.js");
const { default: logger } = await import("../src/utils/logger.js");

const { default: User } = await import("../src/models/user.model.js");
const { default: Session } = await import("../src/models/session.model.js");
const { default: PasswordResetToken } = await import(
  "../src/models/passwordResetToken.model.js"
);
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

const IDS = {
  dsa1: "507f1f77bcf86cd799439011",
  dsa2: "507f1f77bcf86cd799439012",
  dsaPending: "507f1f77bcf86cd799439013",
  superAdmin: "507f1f77bcf86cd799439014",
  enquiry1: "507f1f77bcf86cd799439021",
};

const TOKENS = {
  dsa1: "phase5-dsa1-valid-token-1234567890",
  dsa2: "phase5-dsa2-valid-token-1234567890",
  superAdmin: "phase5-super-valid-token-1234567890",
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
let seqCounter = 0;

before(async () => {
  const pwHash = await hashPassword("ValidPass@123");

  const makeUsers = () =>
    new Map([
      [
        IDS.dsa1,
        {
          _id: IDS.dsa1,
          name: "DSA One",
          email: "dsa1.phase5@example.com",
          mobile: "9876543210",
          city: "Bengaluru",
          companyName: "One Fin",
          passwordHash: pwHash,
          role: "dsa",
          status: "active",
          approvedAt: new Date("2026-01-01T00:00:00Z"),
          createdAt: new Date("2026-01-01T00:00:00Z"),
          telegram: { isConnected: true, chatId: "1001", notificationsEnabled: true },
          async save() {
            return this;
          },
        },
      ],
      [
        IDS.dsa2,
        {
          _id: IDS.dsa2,
          name: "DSA Two",
          email: "dsa2.phase5@example.com",
          mobile: "9876543211",
          city: "Chennai",
          companyName: "Two Fin",
          passwordHash: pwHash,
          role: "dsa",
          status: "active",
          approvedAt: new Date("2026-01-01T00:00:00Z"),
          createdAt: new Date("2026-01-01T00:00:00Z"),
          telegram: { isConnected: false, chatId: null, notificationsEnabled: true },
          async save() {
            return this;
          },
        },
      ],
      [
        IDS.dsaPending,
        {
          _id: IDS.dsaPending,
          name: "Pending DSA",
          email: "pending.phase5@example.com",
          mobile: "9876543212",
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
          name: "Super Admin",
          email: "super.phase5@example.com",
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

  usersMap = makeUsers();

  const makeSessions = () =>
    new Map([
      [
        hashSessionToken(TOKENS.dsa1),
        {
          _id: "607f1f77bcf86cd799439001",
          tokenHash: hashSessionToken(TOKENS.dsa1),
          userId: IDS.dsa1,
          role: "dsa",
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      ],
      [
        hashSessionToken(TOKENS.dsa2),
        {
          _id: "607f1f77bcf86cd799439002",
          tokenHash: hashSessionToken(TOKENS.dsa2),
          userId: IDS.dsa2,
          role: "dsa",
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      ],
      [
        hashSessionToken(TOKENS.superAdmin),
        {
          _id: "607f1f77bcf86cd799439003",
          tokenHash: hashSessionToken(TOKENS.superAdmin),
          userId: IDS.superAdmin,
          role: "super_admin",
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      ],
    ]);

  sessionMap = makeSessions();

  Session.findOne = async (filter = {}) => {
    const found = sessionMap.get(filter.tokenHash);
    if (!found) return null;
    if (filter.expiresAt?.$gt && !(found.expiresAt > filter.expiresAt.$gt)) {
      return null;
    }
    return found;
  };
  Session.deleteOne = async () => ({ deletedCount: 1 });
  Session.deleteMany = async () => ({ deletedCount: 0 });
  Session.create = async (doc) => ({
    _id: "607f1f77bcf86cd799439099",
    ...doc,
  });

  User.findById = (id) => wrapChain(usersMap.get(String(id)) || null);
  User.findOne = () => wrapChain(null);
  User.find = () => wrapChain(Array.from(usersMap.values()));
  User.create = async (doc) => ({
    _id: "507f1f77bcf86cd799439888",
    ...doc,
  });
  User.findByIdAndUpdate = (id) => wrapChain(usersMap.get(String(id)) || null);

  PasswordResetToken.deleteMany = async () => ({ deletedCount: 0 });
  PasswordResetToken.create = async (doc) => doc;
  PasswordResetToken.findOneAndUpdate = async () => null;

  sampleEnquiryDoc = {
    _id: IDS.enquiry1,
    referenceId: "LF-20261128-P5TEST01",
    name: "Kiran Rao",
    mobile: "9876500001",
    city: "Bengaluru",
    employment: "Salaried",
    income: 75000,
    company: "Acme Corp",
    experience: "2–5 years",
    amount: 400000,
    emi: 5000,
    purpose: "Personal expenses",
    status: "new",
    isArchived: false,
    statusHistory: [],
    notes: [],
    createdAt: new Date("2026-11-28T10:00:00Z"),
    async save() {
      return this;
    },
    toObject() {
      const { save, toObject, ...plain } = this;
      return plain;
    },
  };

  Enquiry.create = async (doc) => {
    seqCounter += 1;
    return {
      _id: `807f1f77bcf86cd79943${String(seqCounter).padStart(4, "0")}`,
      createdAt: new Date(),
      ...doc,
    };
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
  PortalNotification.insertMany = async () => [];

  TelegramLinkToken.deleteMany = async () => ({ deletedCount: 0 });
  TelegramLinkToken.create = async (doc) => doc;

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await resetRateLimiterStoresForTest();
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

beforeEach(async () => {
  await resetRateLimiterStoresForTest();
});

const requestApi = (path, { method = "GET", token = "", body, headers = {} } = {}) =>
  fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Origin: "http://localhost:5173",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Cookie: `muktiva_session=${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

const validEnquiryPayload = {
  name: "Kiran Rao",
  mobile: "9876543210",
  city: "Bengaluru",
  employment: "Salaried",
  income: 75000,
  company: "Acme Corp",
  experience: "2-5 years",
  amount: 400000,
  emi: 0,
  purpose: "Personal expenses",
  consent: true,
};

const assertRateLimited429 = async (res, expectedPolicy) => {
  assert.equal(res.status, 429, `Expected 429 for policy ${expectedPolicy}`);
  const body = await res.json();
  assert.equal(body.success, false);
  assert.equal(body.errorCode, "RATE_LIMITED");
  assert.equal(typeof body.message, "string");
  assert.ok(body.message.length > 0);
  assert.equal(body.stack, undefined);
  assert.ok(res.headers.get("retry-after"), "Retry-After header must be set");
  const rateLimitHeader = res.headers.get("ratelimit") || "";
  assert.ok(
    rateLimitHeader.includes(expectedPolicy),
    `Expected RateLimit header for ${expectedPolicy}, got ${rateLimitHeader}`
  );
};

describe("Phase 5: API Rate Limiting & Protection", () => {
  it("allows requests below limits and attaches Draft-8 RateLimit headers", async () => {
    const enquiryRes = await requestApi("/api/enquiries", {
      method: "POST",
      body: validEnquiryPayload,
    });
    assert.equal(enquiryRes.status, 201);
    assert.ok(
      (enquiryRes.headers.get("ratelimit") || "").includes(
        RATE_LIMIT_POLICIES.publicEnquiry.identifier
      )
    );

    const dsaRes = await requestApi("/api/dsa/dashboard/stats", {
      token: TOKENS.dsa1,
    });
    assert.equal(dsaRes.status, 200);
    assert.ok(
      (dsaRes.headers.get("ratelimit") || "").includes(
        RATE_LIMIT_POLICIES.dsaPortal.identifier
      )
    );

    const superRes = await requestApi("/api/super-admin/admins", {
      token: TOKENS.superAdmin,
    });
    assert.equal(superRes.status, 200);
    assert.ok(
      (superRes.headers.get("ratelimit") || "").includes(
        RATE_LIMIT_POLICIES.superAdminPortal.identifier
      )
    );

    const tgRes = await requestApi("/api/telegram/status", {
      token: TOKENS.dsa1,
    });
    assert.equal(tgRes.status, 200);
    assert.ok(
      (tgRes.headers.get("ratelimit") || "").includes(
        RATE_LIMIT_POLICIES.telegramAdmin.identifier
      )
    );
  });

  it("blocks requests exceeding limits across all endpoint categories with consistent 429 format", async () => {
    // 1. Password recovery (limit: 8)
    for (let i = 0; i < RATE_LIMIT_POLICIES.authPasswordRecovery.limit; i += 1) {
      const res = await requestApi("/api/auth/forgot-password", {
        method: "POST",
        body: { email: "nobody@example.com" },
      });
      assert.notEqual(res.status, 429);
    }
    await assertRateLimited429(
      await requestApi("/api/auth/forgot-password", {
        method: "POST",
        body: { email: "nobody@example.com" },
      }),
      RATE_LIMIT_POLICIES.authPasswordRecovery.identifier
    );

    // 2. Public enquiry submission (limit: 15)
    for (let i = 0; i < RATE_LIMIT_POLICIES.publicEnquiry.limit; i += 1) {
      const res = await requestApi("/api/enquiries", {
        method: "POST",
        body: validEnquiryPayload,
      });
      assert.equal(res.status, 201);
    }
    await assertRateLimited429(
      await requestApi("/api/enquiries", {
        method: "POST",
        body: validEnquiryPayload,
      }),
      RATE_LIMIT_POLICIES.publicEnquiry.identifier
    );

    // 3. DSA signup (limit: 10)
    for (let i = 0; i < RATE_LIMIT_POLICIES.authSignup.limit; i += 1) {
      const res = await requestApi("/api/auth/dsa/signup", {
        method: "POST",
        body: { email: "bad" }, // invalid body still counts against signup limit
      });
      assert.equal(res.status, 400);
    }
    await assertRateLimited429(
      await requestApi("/api/auth/dsa/signup", {
        method: "POST",
        body: { email: "bad" },
      }),
      RATE_LIMIT_POLICIES.authSignup.identifier
    );

    // 4. Auth login (limit: 20)
    for (let i = 0; i < RATE_LIMIT_POLICIES.authLogin.limit; i += 1) {
      const res = await requestApi("/api/auth/dsa/login", {
        method: "POST",
        body: {},
      });
      assert.equal(res.status, 400);
    }
    await assertRateLimited429(
      await requestApi("/api/auth/super-admin/login", {
        method: "POST",
        body: {},
      }),
      RATE_LIMIT_POLICIES.authLogin.identifier
    );

    // 5. Authenticated change-password (limit: 10)
    for (let i = 0; i < RATE_LIMIT_POLICIES.authChangePassword.limit; i += 1) {
      const res = await requestApi("/api/auth/change-password", {
        method: "POST",
        token: TOKENS.dsa1,
        body: {},
      });
      assert.equal(res.status, 400);
    }
    await assertRateLimited429(
      await requestApi("/api/auth/change-password", {
        method: "POST",
        token: TOKENS.dsa1,
        body: {},
      }),
      RATE_LIMIT_POLICIES.authChangePassword.identifier
    );

    // 6. Telegram link (limit: 15), admin endpoints (limit: 40), & webhook (limit: 120)
    for (let i = 0; i < RATE_LIMIT_POLICIES.telegramLink.limit; i += 1) {
      const res = await requestApi("/api/telegram/link", {
        method: "POST",
        token: TOKENS.dsa1,
      });
      assert.equal(res.status, 200);
    }
    await assertRateLimited429(
      await requestApi("/api/telegram/link", {
        method: "POST",
        token: TOKENS.dsa1,
      }),
      RATE_LIMIT_POLICIES.telegramLink.identifier
    );

    for (let i = 0; i < RATE_LIMIT_POLICIES.telegramAdmin.limit; i += 1) {
      const res = await requestApi("/api/telegram/status", {
        token: TOKENS.dsa1,
      });
      assert.equal(res.status, 200);
    }
    await assertRateLimited429(
      await requestApi("/api/telegram/status", {
        token: TOKENS.dsa1,
      }),
      RATE_LIMIT_POLICIES.telegramAdmin.identifier
    );

    for (let i = 0; i < RATE_LIMIT_POLICIES.telegramWebhook.limit; i += 1) {
      const res = await requestApi("/api/telegram/webhook", {
        method: "POST",
        body: {},
      });
      assert.equal(res.status, 401);
    }
    await assertRateLimited429(
      await requestApi("/api/telegram/webhook", {
        method: "POST",
        body: {},
      }),
      RATE_LIMIT_POLICIES.telegramWebhook.identifier
    );

    // 7. Super Admin portal (limit: 100) & DSA portal (limit: 200)
    for (let i = 0; i < RATE_LIMIT_POLICIES.superAdminPortal.limit; i += 1) {
      const res = await requestApi("/api/super-admin/admins", {
        token: TOKENS.superAdmin,
      });
      assert.equal(res.status, 200);
    }
    await assertRateLimited429(
      await requestApi("/api/super-admin/admins", {
        token: TOKENS.superAdmin,
      }),
      RATE_LIMIT_POLICIES.superAdminPortal.identifier
    );

    for (let i = 0; i < RATE_LIMIT_POLICIES.dsaPortal.limit; i += 1) {
      const res = await requestApi("/api/dsa/dashboard/stats", {
        token: TOKENS.dsa1,
      });
      assert.equal(res.status, 200);
    }
    await assertRateLimited429(
      await requestApi("/api/dsa/dashboard/stats", {
        token: TOKENS.dsa1,
      }),
      RATE_LIMIT_POLICIES.dsaPortal.identifier
    );
  });

  it("supports explicit key resets and automatic window-expiry resets", async () => {
    // 1. Explicit key reset on loginLimiter
    for (let i = 0; i < RATE_LIMIT_POLICIES.authLogin.limit; i += 1) {
      const res = await requestApi("/api/auth/dsa/login", {
        method: "POST",
        body: {},
      });
      assert.equal(res.status, 400);
    }
    const blocked = await requestApi("/api/auth/dsa/login", {
      method: "POST",
      body: {},
    });
    assert.equal(blocked.status, 429);

    await loginLimiter.resetKey("ip:127.0.0.1");

    const afterKeyReset = await requestApi("/api/auth/dsa/login", {
      method: "POST",
      body: {},
    });
    assert.equal(afterKeyReset.status, 400);

    // 2. Window-expiry reset using shared createApiRateLimiter factory + centralized errorHandler
    const miniApp = express();
    const shortLimiter = createApiRateLimiter({
      identifier: "window-reset-test",
      windowMs: 90,
      limit: 2,
      message: "Short window exceeded.",
    });
    miniApp.get("/probe", shortLimiter, (_req, res) =>
      res.status(200).json({ success: true })
    );
    miniApp.use(errorHandler);

    const miniServer = http.createServer(miniApp);
    await new Promise((resolve) => miniServer.listen(0, "127.0.0.1", resolve));
    const miniUrl = `http://127.0.0.1:${miniServer.address().port}`;

    try {
      assert.equal((await fetch(`${miniUrl}/probe`)).status, 200);
      assert.equal((await fetch(`${miniUrl}/probe`)).status, 200);
      await assertRateLimited429(
        await fetch(`${miniUrl}/probe`),
        "window-reset-test"
      );

      await new Promise((resolve) => setTimeout(resolve, 130));

      const afterExpiry = await fetch(`${miniUrl}/probe`);
      assert.equal(afterExpiry.status, 200);
    } finally {
      await new Promise((resolve) => miniServer.close(resolve));
    }
  });

  it("isolates limits across categories and isolates authenticated DSA users sharing one IP", async () => {
    // Exhaust password-recovery (8), confirm enquiry (15) & login (20) are untouched
    for (let i = 0; i < RATE_LIMIT_POLICIES.authPasswordRecovery.limit; i += 1) {
      await requestApi("/api/auth/forgot-password", {
        method: "POST",
        body: { email: "nobody@example.com" },
      });
    }
    assert.equal(
      (
        await requestApi("/api/auth/forgot-password", {
          method: "POST",
          body: { email: "nobody@example.com" },
        })
      ).status,
      429
    );
    assert.equal(
      (
        await requestApi("/api/enquiries", {
          method: "POST",
          body: validEnquiryPayload,
        })
      ).status,
      201
    );
    assert.equal(
      (
        await requestApi("/api/auth/dsa/login", {
          method: "POST",
          body: {},
        })
      ).status,
      400
    );

    // Exhaust DSA #1 quota on 127.0.0.1; DSA #2 on same IP must remain unblocked
    for (let i = 0; i < RATE_LIMIT_POLICIES.dsaPortal.limit; i += 1) {
      const res = await requestApi("/api/dsa/dashboard/stats", {
        token: TOKENS.dsa1,
      });
      assert.equal(res.status, 200);
    }
    assert.equal(
      (
        await requestApi("/api/dsa/dashboard/stats", {
          token: TOKENS.dsa1,
        })
      ).status,
      429
    );
    const dsa2Res = await requestApi("/api/dsa/dashboard/stats", {
      token: TOKENS.dsa2,
    });
    assert.equal(dsa2Res.status, 200);
  });

  it("blocks unauthenticated floods on protected routes while allowing legitimate DSA and Super Admin dashboard workflows", async () => {
    // Unauthenticated floods against protected routes stop at unauthAccessGuard.limit (60)
    for (let i = 0; i < RATE_LIMIT_POLICIES.unauthAccessGuard.limit; i += 1) {
      const res = await requestApi("/api/dsa/dashboard/stats");
      assert.equal(res.status, 401);
    }
    await assertRateLimited429(
      await requestApi("/api/dsa/dashboard/stats"),
      RATE_LIMIT_POLICIES.unauthAccessGuard.identifier
    );

    await resetRateLimiterStoresForTest();

    // Legitimate multi-step DSA dashboard workflow succeeds without throttling
    const dsaWorkflowPaths = [
      { path: "/api/auth/me" },
      { path: "/api/dsa/profile" },
      { path: "/api/dsa/dashboard/stats?period=daily" },
      { path: "/api/dsa/dashboard/recent-enquiries?limit=8" },
      { path: "/api/dsa/notifications/unread-count" },
      { path: "/api/dsa/notifications?page=1&limit=20" },
      { path: "/api/dsa/enquiries/website?page=1&limit=10" },
      { path: "/api/dsa/enquiries/website?status=new&page=1&limit=10" },
      { path: "/api/dsa/enquiries/cibil?page=1&limit=10" },
      { path: "/api/dsa/enquiries/bank-rejected?page=1&limit=10" },
      { path: `/api/dsa/enquiries/${IDS.enquiry1}` },
      {
        path: `/api/dsa/enquiries/website/${IDS.enquiry1}`,
        method: "PATCH",
        body: { status: "contacted" },
      },
    ];
    for (const call of dsaWorkflowPaths) {
      const res = await requestApi(call.path, {
        method: call.method || "GET",
        token: TOKENS.dsa1,
        body: call.body,
      });
      assert.equal(res.status, 200, `DSA workflow call ${call.path} must succeed`);
    }

    // Legitimate Super Admin review workflow succeeds without throttling
    for (const roleFilter of ["all", "dsa", "super_admin"]) {
      const listRes = await requestApi(
        `/api/super-admin/admins?role=${roleFilter}`,
        { token: TOKENS.superAdmin }
      );
      assert.equal(listRes.status, 200);
    }
    const approveRes = await requestApi(
      `/api/super-admin/admins/${IDS.dsaPending}/status`,
      {
        method: "PATCH",
        token: TOKENS.superAdmin,
        body: { status: "active" },
      }
    );
    assert.equal(approveRes.status, 200);
  });

  it("logs 429 rejections via Pino without PII/secrets and prevents trust-proxy X-Forwarded-For spoofing", async () => {
    const capturedWarnings = [];
    const origWarn = logger.warn;
    logger.warn = (meta, msg) => {
      capturedWarnings.push({ meta, msg });
      return origWarn.call(logger, meta, msg);
    };

    try {
      const secretPw = "SuperSecretCurrentPass@99";
      for (let i = 0; i <= RATE_LIMIT_POLICIES.authChangePassword.limit; i += 1) {
        await requestApi("/api/auth/change-password", {
          method: "POST",
          token: TOKENS.dsa1,
          body: {
            currentPassword: secretPw,
            newPassword: "AnotherSecretPass@100",
            confirmPassword: "AnotherSecretPass@100",
          },
        });
      }

      const rateLimitLog = capturedWarnings.find(
        (entry) => entry.meta?.errorCode === "RATE_LIMITED"
      );
      assert.ok(rateLimitLog, "Pino warning log must be recorded on 429");
      assert.equal(rateLimitLog.meta.statusCode, 429);
      assert.equal(
        rateLimitLog.meta.policy,
        RATE_LIMIT_POLICIES.authChangePassword.identifier
      );
      assert.equal(rateLimitLog.meta.path, "/api/auth/change-password");
      assert.equal(rateLimitLog.meta.actorRole, "dsa");
      assert.equal(typeof rateLimitLog.meta.retryAfterSeconds, "number");

      const serialized = JSON.stringify(rateLimitLog);
      assert.ok(!serialized.includes(secretPw));
      assert.ok(!serialized.includes(TOKENS.dsa1));
      assert.ok(!serialized.includes("dsa1.phase5@example.com"));
      assert.ok(!serialized.includes("9876543210"));
    } finally {
      logger.warn = origWarn;
    }

    // Verify trust proxy configuration prevents spoofing
    assert.equal(resolveTrustProxy({ VERCEL: "1" }), 1);
    assert.equal(resolveTrustProxy({ NODE_ENV: "production" }), 1);
    assert.equal(resolveTrustProxy({ NODE_ENV: "development" }), false);
    assert.equal(resolveTrustProxy({ TRUST_PROXY: "true" }), 1);
    assert.equal(resolveTrustProxy({ TRUST_PROXY: "2" }), 2);

    const badEnv = validateEnv({
      NODE_ENV: "production",
      MONGODB_URI: "mongodb+srv://u:p@cluster.example.net/db",
      CLIENT_URL: "https://lead-generation-clinet.vercel.app",
      TRUST_PROXY: "true",
    });
    assert.equal(badEnv.valid, false);
    assert.ok(
      badEnv.errors.some((msg) => msg.includes("TRUST_PROXY")),
      "TRUST_PROXY=true must be rejected by env validation"
    );

    // Confirm spoofed X-Forwarded-For cannot bypass local/direct IP limits
    for (let i = 0; i < RATE_LIMIT_POLICIES.authPasswordRecovery.limit; i += 1) {
      await requestApi("/api/auth/forgot-password", {
        method: "POST",
        body: { email: "nobody@example.com" },
      });
    }
    const spoofedAttempt = await requestApi("/api/auth/forgot-password", {
      method: "POST",
      headers: { "X-Forwarded-For": "203.0.113.250" },
      body: { email: "nobody@example.com" },
    });
    assert.equal(
      spoofedAttempt.status,
      429,
      "Forged X-Forwarded-For header must not bypass rate limits"
    );
  });
});
