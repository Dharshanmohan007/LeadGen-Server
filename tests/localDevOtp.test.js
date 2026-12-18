import assert from "node:assert/strict";
import http from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";
import mongoose from "mongoose";

process.env.NODE_ENV = "test";
delete process.env.MONGODB_URI;
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;
delete process.env.VERCEL_URL;
delete process.env.OTP_PROVIDER;
delete process.env.OTP_DEV_MODE;
process.env.CLIENT_URL = "http://localhost:5173";

const { default: app } = await import("../src/app.js");
const { resetRateLimiterStoresForTest } = await import(
  "../src/middleware/rateLimit.middleware.js"
);
const { default: Customer } = await import("../src/models/customer.model.js");
const { default: OtpVerification } = await import(
  "../src/models/otpVerification.model.js"
);
const { default: Session } = await import("../src/models/session.model.js");
const { default: AuditLog } = await import("../src/models/auditLog.model.js");
const {
  getOtpProviderConfigStatus,
  isDemoOtpBypassEnabled,
  isLocalDevelopmentOnly,
  maskMobileLast4,
  setSmsSenderForTest,
} = await import("../src/modules/customer/otp.service.js");
const { default: logger, isProductionRuntime } = await import(
  "../src/utils/logger.js"
);

const store = {
  customers: [],
  otps: [],
  sessions: [],
  auditLogs: [],
};

const matchesFilter = (doc, filter = {}) => {
  for (const [k, v] of Object.entries(filter)) {
    const val = doc[k];
    if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) {
      if (v.$gt !== undefined) {
        if (!(new Date(val) > new Date(v.$gt))) return false;
        continue;
      }
      if (v.$lt !== undefined) {
        if (!(new Date(val) < new Date(v.$lt))) return false;
        continue;
      }
    }
    if (v === null) {
      if (val !== null && val !== undefined) return false;
      continue;
    }
    if (val !== v && String(val) !== String(v)) return false;
  }
  return true;
};

const wrapDoc = (collection, data) => {
  const doc = { ...data };
  if (!doc._id) doc._id = new mongoose.Types.ObjectId();
  if (!doc.createdAt) doc.createdAt = new Date();
  if (!doc.updatedAt) doc.updatedAt = new Date();
  doc.save = async () => {
    doc.updatedAt = new Date();
    const arr = store[collection];
    const idx = arr.findIndex((item) => String(item._id) === String(doc._id));
    if (idx >= 0) arr[idx] = doc;
    else arr.push(doc);
    return doc;
  };
  return doc;
};

const makeChain = (rowsOrDoc, single = false) => {
  const resolveValue = () => (single ? rowsOrDoc || null : rowsOrDoc || []);
  const chain = {
    select() {
      return chain;
    },
    sort(sortObj = {}) {
      if (!single && Array.isArray(rowsOrDoc)) {
        const [field, dir] = Object.entries(sortObj)[0] || ["createdAt", -1];
        rowsOrDoc = [...rowsOrDoc].sort((a, b) => {
          const av = a[field] instanceof Date ? a[field].getTime() : a[field];
          const bv = b[field] instanceof Date ? b[field].getTime() : b[field];
          return dir >= 0 ? (av > bv ? 1 : -1) : av < bv ? 1 : -1;
        });
      }
      return chain;
    },
    then(res, rej) {
      return Promise.resolve(resolveValue()).then(res, rej);
    },
  };
  return chain;
};

describe("MUKTIVA — Local Development OTP Delivery & Production Guardrails", () => {
  let server;
  let baseUrl;
  let readyStateDescriptor;
  const savedEnv = { ...process.env };
  const orig = {};
  const capturedLogs = [];

  before(async () => {
    readyStateDescriptor = Object.getOwnPropertyDescriptor(
      mongoose.connection,
      "readyState"
    );
    Object.defineProperty(mongoose.connection, "readyState", {
      configurable: true,
      get: () => 1,
    });

    orig.OtpFindOne = OtpVerification.findOne;
    orig.OtpCreate = OtpVerification.create;
    orig.CustomerFindOne = Customer.findOne;
    orig.CustomerCreate = Customer.create;
    orig.SessionCreate = Session.create;
    orig.SessionFindOne = Session.findOne;
    orig.AuditCreate = AuditLog.create;
    orig.LoggerInfo = logger.info.bind(logger);

    logger.info = (meta, msg) => {
      capturedLogs.push({ meta, msg: String(msg || "") });
    };

    OtpVerification.findOne = (filter) => {
      const matches = store.otps.filter((o) => matchesFilter(o, filter));
      matches.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return makeChain(matches[0] || null, true);
    };
    OtpVerification.create = async (data) => {
      const doc = wrapDoc("otps", data);
      store.otps.push(doc);
      return doc;
    };

    Customer.findOne = (filter) =>
      makeChain(store.customers.find((c) => matchesFilter(c, filter)) || null, true);
    Customer.create = async (data) => {
      const doc = wrapDoc("customers", { status: "active", ...data });
      store.customers.push(doc);
      return doc;
    };

    Session.findOne = (filter) =>
      makeChain(store.sessions.find((s) => matchesFilter(s, filter)) || null, true);
    Session.create = async (data) => {
      const doc = wrapDoc("sessions", data);
      store.sessions.push(doc);
      return doc;
    };

    AuditLog.create = async (entry) => {
      store.auditLogs.push(entry);
      return entry;
    };

    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  beforeEach(async () => {
    process.env.NODE_ENV = "test";
    await resetRateLimiterStoresForTest();
    setSmsSenderForTest(null);
    Object.keys(store).forEach((k) => {
      store[k].length = 0;
    });
    capturedLogs.length = 0;
    for (const k of [
      "VERCEL",
      "VERCEL_ENV",
      "VERCEL_URL",
      "RENDER",
      "RAILWAY_ENVIRONMENT",
      "FLY_APP_NAME",
      "HEROKU_APP_NAME",
      "AWS_LAMBDA_FUNCTION_NAME",
      "NETLIFY",
      "APP_ENV",
      "ENVIRONMENT",
      "OTP_PROVIDER",
      "OTP_DEV_MODE",
      "OTP_DEMO_MODE",
      "OTP_DEMO_ALLOW_ANY_OTP",
      "OTP_STRICT_SMS",
      "OTP_SMS_WEBHOOK_URL",
      "OTP_SMS_API_KEY",
    ]) {
      delete process.env[k];
    }
  });

  after(async () => {
    process.env = savedEnv;
    logger.info = orig.LoggerInfo;
    OtpVerification.findOne = orig.OtpFindOne;
    OtpVerification.create = orig.OtpCreate;
    Customer.findOne = orig.CustomerFindOne;
    Customer.create = orig.CustomerCreate;
    Session.create = orig.SessionCreate;
    Session.findOne = orig.SessionFindOne;
    AuditLog.create = orig.AuditCreate;
    if (readyStateDescriptor) {
      Object.defineProperty(mongoose.connection, "readyState", readyStateDescriptor);
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  const reqJson = async (
    urlPath,
    { method = "POST", body, cookie, origin = "http://localhost:5173" } = {}
  ) => {
    const headers = {
      Origin: origin,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    };
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    return { status: res.status, headers: res.headers, json };
  };

  const withLocalDevEnv = async (fn) => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDemoMode = process.env.OTP_DEMO_MODE;
    process.env.NODE_ENV = "development";
    process.env.OTP_DEMO_MODE = "false";
    try {
      return await fn();
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevDemoMode === undefined) delete process.env.OTP_DEMO_MODE;
      else process.env.OTP_DEMO_MODE = prevDemoMode;
    }
  };

  const extractDevOtpFromLogs = (mobileLast4) => {
    const matchEntry = [...capturedLogs]
      .reverse()
      .find((entry) =>
        entry.msg.includes(`[DEV OTP] Mobile: ******${mobileLast4} | OTP: `)
      );
    assert.ok(matchEntry, "Expected [DEV OTP] structured terminal log line");
    const m = matchEntry.msg.match(
      /^\[DEV OTP\] Mobile: \*{6}\d{4} \| OTP: (\d{6}) \| Expires in: 5 minutes$/
    );
    assert.ok(m, `Unexpected log format: ${matchEntry.msg}`);
    return m[1];
  };

  it("1. blocks local dev OTP in production, Vercel Preview, deployed clouds, and missing/contradictory environments (fail closed)", async () => {
    assert.equal(isProductionRuntime({ NODE_ENV: "production" }), true);
    assert.equal(isProductionRuntime({ NODE_ENV: "development", VERCEL: "1" }), true);
    assert.equal(isProductionRuntime({ NODE_ENV: "development", VERCEL_ENV: "preview" }), true);
    assert.equal(isProductionRuntime({ NODE_ENV: "development" }), false);

    assert.equal(isLocalDevelopmentOnly({}), false);
    assert.equal(isLocalDevelopmentOnly({ NODE_ENV: "" }), false);
    assert.equal(isLocalDevelopmentOnly({ NODE_ENV: "production" }), false);
    assert.equal(isLocalDevelopmentOnly({ NODE_ENV: "test" }), false);
    assert.equal(isLocalDevelopmentOnly({ NODE_ENV: "staging" }), false);
    assert.equal(
      isLocalDevelopmentOnly({ NODE_ENV: "development", VERCEL: "1" }),
      false
    );
    assert.equal(
      isLocalDevelopmentOnly({ NODE_ENV: "development", VERCEL_ENV: "preview" }),
      false
    );
    assert.equal(
      isLocalDevelopmentOnly({ NODE_ENV: "development", VERCEL_ENV: "production" }),
      false
    );
    assert.equal(
      isLocalDevelopmentOnly({
        NODE_ENV: "development",
        VERCEL_URL: "muktiva-preview.vercel.app",
      }),
      false
    );
    assert.equal(
      isLocalDevelopmentOnly({ NODE_ENV: "development", RENDER: "true" }),
      false
    );
    assert.equal(
      isLocalDevelopmentOnly({ NODE_ENV: "development", APP_ENV: "production" }),
      false
    );
    assert.equal(
      isLocalDevelopmentOnly({ NODE_ENV: "development", OTP_DEV_MODE: "false" }),
      false
    );
    assert.equal(isLocalDevelopmentOnly({ NODE_ENV: "development" }), true);

    // Explicit future external provider name (without webhook creds) fails closed rather than falling back to console
    assert.equal(
      getOtpProviderConfigStatus({
        NODE_ENV: "development",
        OTP_PROVIDER: "fast2sms",
      }).configured,
      false
    );

    // Runtime HTTP blocking in production and Vercel Preview when strict/non-demo (even with query/body tampering)
    for (const envPatch of [
      { NODE_ENV: "production", OTP_DEMO_MODE: "false" },
      { NODE_ENV: "development", VERCEL: "1", VERCEL_ENV: "preview", OTP_DEMO_MODE: "false" },
      { NODE_ENV: "development", VERCEL_ENV: "preview", OTP_DEMO_MODE: "false" },
    ]) {
      const prev = {
        NODE_ENV: process.env.NODE_ENV,
        VERCEL: process.env.VERCEL,
        VERCEL_ENV: process.env.VERCEL_ENV,
        OTP_DEMO_MODE: process.env.OTP_DEMO_MODE,
      };
      try {
        Object.assign(process.env, envPatch);
        const queryTamper = await reqJson(
          "/api/customer/auth/otp/send?localDev=true&devOtp=1",
          {
            origin: "https://lead-generation-clinet.vercel.app",
            body: { mobile: "9876543210", purpose: "customer_login" },
          }
        );
        assert.equal(queryTamper.status, 503);
        assert.equal(queryTamper.json.errorCode, "OTP_PROVIDER_NOT_CONFIGURED");
        assert.equal(
          capturedLogs.some((l) => l.msg.includes("[DEV OTP]")),
          false
        );

        const bodyTamper = await reqJson("/api/customer/auth/otp/send", {
          origin: "https://lead-generation-clinet.vercel.app",
          body: { mobile: "9876543210", purpose: "customer_login", otpDevMode: true },
        });
        assert.equal(bodyTamper.status, 400);
      } finally {
        process.env.NODE_ENV = prev.NODE_ENV;
        if (prev.VERCEL === undefined) delete process.env.VERCEL;
        else process.env.VERCEL = prev.VERCEL;
        if (prev.VERCEL_ENV === undefined) delete process.env.VERCEL_ENV;
        else process.env.VERCEL_ENV = prev.VERCEL_ENV;
        if (prev.OTP_DEMO_MODE === undefined) delete process.env.OTP_DEMO_MODE;
        else process.env.OTP_DEMO_MODE = prev.OTP_DEMO_MODE;
      }
    }
  });

  it("2. generates cryptographically random 6-digit OTPs, hashes in DB, masks mobile & logs in local dev only, and never exposes OTP in API response", async () => {
    assert.equal(maskMobileLast4("9876543210"), "******3210");

    await withLocalDevEnv(async () => {
      const res1 = await reqJson("/api/customer/auth/otp/send", {
        body: { mobile: "9876543210", purpose: "customer_login" },
      });
      assert.equal(res1.status, 200);
      assert.equal(
        res1.json.message,
        "Development OTP generated. Check your local backend terminal."
      );
      assert.equal(res1.json.data.deliveryMode, "local_dev");
      assert.equal(res1.json.data.resendCooldownSeconds, 60);
      assert.equal(res1.json.data.expiresInSeconds, 300);

      const otp1 = extractDevOtpFromLogs("3210");
      assert.match(otp1, /^\d{6}$/);

      // API response, DB hash, logs, and audit logs must never expose raw OTP / unmasked mobile
      assert.equal(JSON.stringify(res1.json).includes(otp1), false);
      assert.equal(res1.json.data.otp, undefined);
      assert.equal(store.otps.length, 1);
      assert.notEqual(store.otps[0].otpHash, otp1);
      assert.equal(store.otps[0].provider, "local_dev");
      assert.equal(
        capturedLogs.some((l) => l.msg.includes("9876543210")),
        false
      );
      assert.equal(
        JSON.stringify(store.auditLogs).includes(otp1),
        false
      );

      // Customer record is NOT created until OTP is actually verified
      assert.equal(store.customers.length, 0);
      assert.equal(store.sessions.length, 0);

      // Second request for another mobile generates a fresh OTP
      const res2 = await reqJson("/api/customer/auth/otp/send", {
        body: { mobile: "9876543219", purpose: "customer_login" },
      });
      assert.equal(res2.status, 200);
      const otp2 = extractDevOtpFromLogs("3219");
      assert.match(otp2, /^\d{6}$/);
    });
  });

  it("3. verifies correct OTP once (single-use + race safe), creates customer only on success, and rejects wrong/expired/max-attempt/invalidated OTPs", async () => {
    await withLocalDevEnv(async () => {
      // A) Incorrect OTP rejection & 5 max-attempt lockout
      const s1 = await reqJson("/api/customer/auth/otp/send", {
        body: { mobile: "9876543211", purpose: "customer_login" },
      });
      assert.equal(s1.status, 200);
      const otpA = extractDevOtpFromLogs("3211");
      const wrongOtp = otpA === "111111" ? "222222" : "111111";

      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const failRes = await reqJson("/api/customer/auth/otp/verify", {
          body: { mobile: "9876543211", otp: wrongOtp, purpose: "customer_login" },
        });
        assert.equal(failRes.status, attempt === 5 ? 429 : 400);
      }
      assert.equal(store.customers.length, 0);

      // Real OTP must fail after lockout
      const afterLock = await reqJson("/api/customer/auth/otp/verify", {
        body: { mobile: "9876543211", otp: otpA, purpose: "customer_login" },
      });
      assert.equal(afterLock.status, 400);
      assert.equal(afterLock.json.errorCode, "OTP_EXPIRED");

      // B) Resend cooldown (60s) & Previous OTP invalidation
      const s2 = await reqJson("/api/customer/auth/otp/send", {
        body: { mobile: "9876543212", purpose: "customer_login" },
      });
      assert.equal(s2.status, 200);
      const firstChallenge = store.otps[store.otps.length - 1];
      const firstOtp = extractDevOtpFromLogs("3212");

      const earlyResend = await reqJson("/api/customer/auth/otp/send", {
        body: { mobile: "9876543212", purpose: "customer_login" },
      });
      assert.equal(earlyResend.status, 429);
      assert.equal(earlyResend.json.errorCode, "OTP_RESEND_COOLDOWN");
      assert.ok(earlyResend.json.retryAfterSeconds > 0);

      // Simulate 61s elapsed so resend succeeds and invalidates firstOtp
      firstChallenge.lastSentAt = new Date(Date.now() - 61 * 1000);
      const resendOk = await reqJson("/api/customer/auth/otp/send", {
        body: { mobile: "9876543212", purpose: "customer_login" },
      });
      assert.equal(resendOk.status, 200);
      assert.ok(firstChallenge.invalidatedAt instanceof Date);
      const secondOtp = extractDevOtpFromLogs("3212");

      // Old OTP rejected cleanly
      const oldVerify = await reqJson("/api/customer/auth/otp/verify", {
        body: { mobile: "9876543212", otp: firstOtp, purpose: "customer_login" },
      });
      assert.equal(oldVerify.status, 400);

      // C) Single-use + concurrent duplicate verification protection on new OTP
      const [race1, race2] = await Promise.all([
        reqJson("/api/customer/auth/otp/verify", {
          body: { mobile: "9876543212", otp: secondOtp, purpose: "customer_login" },
        }),
        reqJson("/api/customer/auth/otp/verify", {
          body: { mobile: "9876543212", otp: secondOtp, purpose: "customer_login" },
        }),
      ]);
      const statuses = [race1.status, race2.status].sort();
      assert.deepEqual(statuses, [200, 400]);
      assert.equal(store.customers.length, 1);
      assert.equal(store.sessions.length, 1);

      // Replaying verified OTP fails
      const replay = await reqJson("/api/customer/auth/otp/verify", {
        body: { mobile: "9876543212", otp: secondOtp, purpose: "customer_login" },
      });
      assert.equal(replay.status, 400);
      assert.equal(replay.json.errorCode, "OTP_EXPIRED");

      // D) Expired 5-minute OTP rejected
      const s3 = await reqJson("/api/customer/auth/otp/send", {
        body: { mobile: "9876543213", purpose: "enquiry_verification" },
      });
      assert.equal(s3.status, 200);
      const thirdOtp = extractDevOtpFromLogs("3213");
      store.otps[store.otps.length - 1].expiresAt = new Date(Date.now() - 1000);

      const expiredVerify = await reqJson("/api/customer/auth/otp/verify", {
        body: { mobile: "9876543213", otp: thirdOtp, purpose: "enquiry_verification" },
      });
      assert.equal(expiredVerify.status, 400);
      assert.equal(expiredVerify.json.errorCode, "OTP_EXPIRED");
    });
  });

  it("4. in client-demo live & local mode hides dev OTP prompts, allows any 6-digit OTP after send, issues session cookie, and enforces format/expiry/single-use", async () => {
    assert.equal(isDemoOtpBypassEnabled({ NODE_ENV: "production", VERCEL: "1" }), true);
    assert.equal(isDemoOtpBypassEnabled({ NODE_ENV: "development" }), true);
    assert.equal(isDemoOtpBypassEnabled({ NODE_ENV: "production", OTP_DEMO_MODE: "false" }), false);
    assert.equal(isDemoOtpBypassEnabled({ NODE_ENV: "production", OTP_STRICT_SMS: "true" }), false);

    for (const envPatch of [
      { NODE_ENV: "production", VERCEL: "1" },
      { NODE_ENV: "development" },
    ]) {
      const prevNodeEnv = process.env.NODE_ENV;
      const prevVercel = process.env.VERCEL;
      store.otps.length = 0;
      store.customers.length = 0;
      store.sessions.length = 0;
      capturedLogs.length = 0;
      try {
        process.env.NODE_ENV = envPatch.NODE_ENV;
        if (envPatch.VERCEL) process.env.VERCEL = envPatch.VERCEL;
        else delete process.env.VERCEL;

        const origin = envPatch.VERCEL
          ? "https://lead-generation-clinet.vercel.app"
          : "http://localhost:5173";

        // Cannot verify without sending an active challenge first
        const verifyWithoutSend = await reqJson("/api/customer/auth/otp/verify", {
          origin,
          body: { mobile: "9876543220", otp: "123456", purpose: "enquiry_verification" },
        });
        assert.equal(verifyWithoutSend.status, 400);
        assert.equal(verifyWithoutSend.json.errorCode, "OTP_EXPIRED");

        // Sending OTP returns normal client-ready response and emits zero dev logs
        const sendRes = await reqJson("/api/customer/auth/otp/send", {
          origin,
          body: { mobile: "9876543220", purpose: "enquiry_verification" },
        });
        assert.equal(sendRes.status, 200);
        assert.equal(sendRes.json.message, "Verification OTP sent to your mobile number.");
        assert.equal(sendRes.json.data.deliveryMode, "sms_provider");
        assert.equal(sendRes.json.data.otp, undefined);
        assert.equal(store.otps[0].provider, "demo_bypass");
        assert.equal(
          capturedLogs.some((l) => l.msg.includes("[DEV OTP]")),
          false
        );

        // Non-6-digit OTP still rejected cleanly
        const shortOtpRes = await reqJson("/api/customer/auth/otp/verify", {
          origin,
          body: { mobile: "9876543220", otp: "12345", purpose: "enquiry_verification" },
        });
        assert.equal(shortOtpRes.status, 400);

        // Any valid 6-digit OTP accepted and issues customer HttpOnly session
        const verifyOk = await reqJson("/api/customer/auth/otp/verify", {
          origin,
          body: { mobile: "9876543220", otp: "482913", purpose: "enquiry_verification" },
        });
        assert.equal(verifyOk.status, 200);
        assert.equal(verifyOk.json.data.customer.mobile, "9876543220");
        assert.ok(verifyOk.headers.get("set-cookie")?.includes("muktiva_customer_session="));

        // Single-use enforced: replaying cannot verify twice
        const replayRes = await reqJson("/api/customer/auth/otp/verify", {
          origin,
          body: { mobile: "9876543220", otp: "482913", purpose: "enquiry_verification" },
        });
        assert.equal(replayRes.status, 400);

        // Restarting demo immediately on same mobile invalidates prior active challenge cleanly without cooldown block
        const sendAgain1 = await reqJson("/api/customer/auth/otp/send", {
          origin,
          body: { mobile: "9876543221", purpose: "customer_login" },
        });
        assert.equal(sendAgain1.status, 200);
        const sendAgain2 = await reqJson("/api/customer/auth/otp/send", {
          origin,
          body: { mobile: "9876543221", purpose: "customer_login" },
        });
        assert.equal(sendAgain2.status, 200);
        assert.ok(store.otps[store.otps.length - 2].invalidatedAt instanceof Date);

        const verifyAny6 = await reqJson("/api/customer/auth/otp/verify", {
          origin,
          body: { mobile: "9876543221", otp: "999999", purpose: "customer_login" },
        });
        assert.equal(verifyAny6.status, 200);
      } finally {
        process.env.NODE_ENV = prevNodeEnv;
        if (prevVercel === undefined) delete process.env.VERCEL;
        else process.env.VERCEL = prevVercel;
      }
    }
  });
});
