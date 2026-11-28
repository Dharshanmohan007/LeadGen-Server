import crypto from "node:crypto";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import mongoose from "mongoose";

process.env.NODE_ENV = "test";
if (!process.env.SESSION_SECRET) {
  process.env.SESSION_SECRET =
    "phase8-test-session-secret-with-at-least-32-chars";
}

const { default: app } = await import("../src/app.js");
const { default: AuditLog, AUDIT_EVENT_CATEGORIES, AUDIT_EVENT_OUTCOMES, AUDIT_EVENT_TYPES, LOGIN_HISTORY_EVENT_TYPES } =
  await import("../src/models/auditLog.model.js");
const { default: PasswordResetToken } = await import(
  "../src/models/passwordResetToken.model.js"
);
const { default: Session } = await import("../src/models/session.model.js");
const { default: User } = await import("../src/models/user.model.js");
const {
  ALLOWED_AUDIT_META_KEYS,
  buildSafeAuditDocument,
  normalizeAuditIp,
  queryAuditLogs,
  recordAuditEvent,
  sanitizeAuditMetadata,
} = await import("../src/modules/audit/audit.service.js");
const { requireRole, SESSION_COOKIE_NAME } = await import(
  "../src/middleware/auth.middleware.js"
);
const { resetRateLimiterStoresForTest } = await import(
  "../src/middleware/rateLimit.middleware.js"
);
const { resetCorsAuditThrottleForTest } = await import(
  "../src/middleware/security.middleware.js"
);
const { hashPassword } = await import("../src/utils/password.js");
const { default: logger } = await import("../src/utils/logger.js");

const TRUSTED_ORIGIN = "http://localhost:5173";
const hashToken = (token) =>
  crypto.createHash("sha256").update(String(token)).digest("hex");

const extractSessionTokenFromSetCookie = (setCookieHeader) => {
  const cookies = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const cookieStr of cookies) {
    const match = cookieStr.match(
      new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`)
    );
    if (match?.[1]) {
      return decodeURIComponent(match[1]);
    }
  }
  return "";
};

const wrapChain = (initialResult) => {
  let result = initialResult;
  const chain = {
    sort(sortSpec) {
      if (Array.isArray(result) && sortSpec?.timestamp) {
        const dir = sortSpec.timestamp;
        result = [...result].sort(
          (a, b) =>
            (new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()) *
            dir
        );
      }
      return chain;
    },
    skip(n) {
      if (Array.isArray(result)) {
        result = result.slice(n);
      }
      return chain;
    },
    limit(n) {
      if (Array.isArray(result)) {
        result = result.slice(0, n);
      }
      return chain;
    },
    select() {
      return chain;
    },
    populate() {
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

const matchesFilter = (doc, filter = {}) => {
  for (const [key, expected] of Object.entries(filter)) {
    if (expected === undefined) continue;
    if (key === "$or" && Array.isArray(expected)) {
      const anyMatch = expected.some((sub) => matchesFilter(doc, sub));
      if (!anyMatch) return false;
      continue;
    }

    const actual = doc[key];
    const isOperatorObject =
      expected &&
      typeof expected === "object" &&
      !(expected instanceof Date) &&
      !Array.isArray(expected) &&
      Object.keys(expected).some((k) => k.startsWith("$"));

    if (isOperatorObject) {
      if ("$ne" in expected) {
        const actualStr = actual == null ? null : String(actual);
        const neStr = expected.$ne == null ? null : String(expected.$ne);
        if (actualStr === neStr) return false;
      }
      if ("$in" in expected && Array.isArray(expected.$in)) {
        if (!expected.$in.includes(actual)) return false;
      }
      if ("$gt" in expected) {
        const cmp =
          actual instanceof Date ? actual.getTime() : Number(actual);
        const bound =
          expected.$gt instanceof Date
            ? expected.$gt.getTime()
            : Number(expected.$gt);
        if (!(cmp > bound)) return false;
      }
      if ("$gte" in expected) {
        const cmp =
          actual instanceof Date ? actual.getTime() : Number(actual);
        const bound =
          expected.$gte instanceof Date
            ? expected.$gte.getTime()
            : Number(expected.$gte);
        if (!(cmp >= bound)) return false;
      }
      if ("$lte" in expected) {
        const cmp =
          actual instanceof Date ? actual.getTime() : Number(actual);
        const bound =
          expected.$lte instanceof Date
            ? expected.$lte.getTime()
            : Number(expected.$lte);
        if (!(cmp <= bound)) return false;
      }
      continue;
    }

    const actualStr = actual == null ? null : String(actual);
    const expectedStr = expected == null ? null : String(expected);
    if (actualStr !== expectedStr) return false;
  }
  return true;
};

describe("Phase 8 — Persistent Security Audit Logging & Login History (Mocked Models + Schema Tests)", () => {
  const origUserFindOne = User.findOne;
  const origUserFindById = User.findById;
  const origUserFind = User.find;
  const origUserCreate = User.create;
  const origUserUpdateOne = User.updateOne;
  const origUserFindByIdAndUpdate = User.findByIdAndUpdate;

  const origSessionCreate = Session.create;
  const origSessionFindOne = Session.findOne;
  const origSessionDeleteOne = Session.deleteOne;
  const origSessionDeleteMany = Session.deleteMany;

  const origResetCreate = PasswordResetToken.create;
  const origResetFindOne = PasswordResetToken.findOne;
  const origResetFindOneAndUpdate = PasswordResetToken.findOneAndUpdate;
  const origResetUpdateMany = PasswordResetToken.updateMany;
  const origResetDeleteMany = PasswordResetToken.deleteMany;

  const origAuditCreate = AuditLog.create;
  const origAuditFind = AuditLog.find;
  const origAuditCountDocuments = AuditLog.countDocuments;
  const origLoggerError = logger.error;

  const inMemory = {
    users: [],
    sessions: [],
    resetTokens: [],
    auditLogs: [],
  };

  let server;
  let baseUrl;
  let activeDsaUser;
  let pendingDsaUser;
  let inactiveDsaUser;
  let superAdminUser;
  let peerSuperAdminUser;

  const requestJson = async (
    path,
    { method = "GET", body, cookie, origin = TRUSTED_ORIGIN, omitOrigin = false, headers = {} } = {}
  ) => {
    const reqHeaders = { ...headers };
    if (cookie) {
      reqHeaders.cookie = cookie;
    }
    if (method !== "GET" && method !== "HEAD" && !omitOrigin && origin !== undefined) {
      reqHeaders.origin = origin;
    }
    if (body !== undefined) {
      reqHeaders["content-type"] = "application/json";
    }

    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return {
      status: response.status,
      headers: response.headers,
      json,
      text,
      setCookies: response.headers.getSetCookie
        ? response.headers.getSetCookie()
        : response.headers.get("set-cookie"),
    };
  };

  const attachSave = (userObj) => {
    userObj.save = async () => {
      const idx = inMemory.users.findIndex(
        (u) => String(u._id) === String(userObj._id)
      );
      if (idx >= 0) {
        inMemory.users[idx] = userObj;
      }
      return userObj;
    };
    return userObj;
  };

  const makeUserRecord = async ({
    id = new mongoose.Types.ObjectId(),
    name,
    email,
    mobile,
    city = "Bengaluru",
    companyName = "Muktiva Partner",
    role = "dsa",
    status = "active",
    password = "StrongPass@123",
  }) =>
    attachSave({
      _id: id,
      name,
      email,
      mobile,
      city,
      companyName,
      role,
      status,
      passwordHash: await hashPassword(password),
      approvedAt: status === "active" ? new Date() : null,
      lastLoginAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      telegram: {
        connected: false,
        enabled: true,
        chatId: "9988776655",
      },
    });

  const installModelStubs = () => {
    User.findOne = (filter) => {
      const found = inMemory.users.find((u) => matchesFilter(u, filter)) || null;
      return wrapChain(found);
    };
    User.findById = (id) => {
      const found =
        inMemory.users.find((u) => String(u._id) === String(id)) || null;
      return wrapChain(found);
    };
    User.find = (filter = {}) => {
      const list = inMemory.users.filter((u) => matchesFilter(u, filter));
      return wrapChain(list);
    };
    User.create = async (payload) => {
      const created = attachSave({
        _id: new mongoose.Types.ObjectId(),
        ...payload,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      inMemory.users.push(created);
      return created;
    };
    User.updateOne = async (filter, update) => {
      const target = inMemory.users.find((u) => matchesFilter(u, filter));
      if (!target) return { matchedCount: 0, modifiedCount: 0 };
      if (update?.$set) Object.assign(target, update.$set);
      return { matchedCount: 1, modifiedCount: 1 };
    };
    User.findByIdAndUpdate = (id, update = {}) => {
      const target =
        inMemory.users.find((u) => String(u._id) === String(id)) || null;
      if (target) {
        const setFields = update.$set ? update.$set : update;
        Object.assign(target, setFields, { updatedAt: new Date() });
      }
      return wrapChain(target);
    };

    Session.create = async (payload) => {
      const created = {
        _id: new mongoose.Types.ObjectId(),
        ...payload,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      inMemory.sessions.push(created);
      return created;
    };
    Session.findOne = (filter) => {
      const found =
        inMemory.sessions.find((s) => matchesFilter(s, filter)) || null;
      return wrapChain(found);
    };
    Session.deleteOne = async (filter) => {
      const beforeCount = inMemory.sessions.length;
      inMemory.sessions = inMemory.sessions.filter(
        (s) => !matchesFilter(s, filter)
      );
      return { deletedCount: beforeCount - inMemory.sessions.length };
    };
    Session.deleteMany = async (filter) => {
      const beforeCount = inMemory.sessions.length;
      inMemory.sessions = inMemory.sessions.filter(
        (s) => !matchesFilter(s, filter)
      );
      return { deletedCount: beforeCount - inMemory.sessions.length };
    };

    PasswordResetToken.create = async (payload) => {
      const created = {
        _id: new mongoose.Types.ObjectId(),
        ...payload,
        save: async function () {
          return this;
        },
      };
      inMemory.resetTokens.push(created);
      return created;
    };
    PasswordResetToken.findOne = (filter) => {
      const found =
        inMemory.resetTokens.find((t) => matchesFilter(t, filter)) || null;
      return wrapChain(found);
    };
    PasswordResetToken.findOneAndUpdate = (filter, update = {}) => {
      const found =
        inMemory.resetTokens.find((t) => matchesFilter(t, filter)) || null;
      if (found) {
        const setFields = update.$set ? update.$set : update;
        Object.assign(found, setFields);
      }
      return wrapChain(found);
    };
    PasswordResetToken.updateMany = async (filter, update) => {
      let modifiedCount = 0;
      for (const tok of inMemory.resetTokens) {
        if (matchesFilter(tok, filter)) {
          if (update?.$set) Object.assign(tok, update.$set);
          modifiedCount += 1;
        }
      }
      return { matchedCount: modifiedCount, modifiedCount };
    };
    PasswordResetToken.deleteMany = async (filter = {}) => {
      const beforeCount = inMemory.resetTokens.length;
      inMemory.resetTokens = inMemory.resetTokens.filter(
        (t) => !matchesFilter(t, filter)
      );
      return { deletedCount: beforeCount - inMemory.resetTokens.length };
    };

    AuditLog.create = async (doc) => {
      const stored = {
        _id: new mongoose.Types.ObjectId(),
        ...structuredClone(doc),
        timestamp: doc.timestamp ? new Date(doc.timestamp) : new Date(),
      };
      inMemory.auditLogs.push(stored);
      return stored;
    };
    AuditLog.find = (filter = {}) => {
      const matched = inMemory.auditLogs.filter((entry) =>
        matchesFilter(entry, filter)
      );
      return wrapChain(matched);
    };
    AuditLog.countDocuments = async (filter = {}) =>
      inMemory.auditLogs.filter((entry) => matchesFilter(entry, filter)).length;
  };

  before(async () => {
    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", resolve);
    });
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    User.findOne = origUserFindOne;
    User.findById = origUserFindById;
    User.find = origUserFind;
    User.create = origUserCreate;
    User.updateOne = origUserUpdateOne;
    User.findByIdAndUpdate = origUserFindByIdAndUpdate;

    Session.create = origSessionCreate;
    Session.findOne = origSessionFindOne;
    Session.deleteOne = origSessionDeleteOne;
    Session.deleteMany = origSessionDeleteMany;

    PasswordResetToken.create = origResetCreate;
    PasswordResetToken.findOne = origResetFindOne;
    PasswordResetToken.findOneAndUpdate = origResetFindOneAndUpdate;
    PasswordResetToken.updateMany = origResetUpdateMany;
    PasswordResetToken.deleteMany = origResetDeleteMany;

    AuditLog.create = origAuditCreate;
    AuditLog.find = origAuditFind;
    AuditLog.countDocuments = origAuditCountDocuments;
    logger.error = origLoggerError;

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  beforeEach(async () => {
    await resetRateLimiterStoresForTest();
    resetCorsAuditThrottleForTest();
    inMemory.users = [];
    inMemory.sessions = [];
    inMemory.resetTokens = [];
    inMemory.auditLogs = [];
    logger.error = origLoggerError;
    installModelStubs();

    activeDsaUser = await makeUserRecord({
      name: "Active DSA",
      email: "active-dsa@example.com",
      mobile: "9876543210",
      role: "dsa",
      status: "active",
    });
    pendingDsaUser = await makeUserRecord({
      name: "Pending DSA",
      email: "pending-dsa@example.com",
      mobile: "9876543211",
      role: "dsa",
      status: "pending",
    });
    inactiveDsaUser = await makeUserRecord({
      name: "Inactive DSA",
      email: "inactive-dsa@example.com",
      mobile: "9876543212",
      role: "dsa",
      status: "inactive",
    });
    superAdminUser = await makeUserRecord({
      name: "Primary Super Admin",
      email: "superadmin@example.com",
      mobile: "9876543213",
      role: "super_admin",
      status: "active",
    });
    peerSuperAdminUser = await makeUserRecord({
      name: "Peer Super Admin",
      email: "peer-superadmin@example.com",
      mobile: "9876543214",
      role: "super_admin",
      status: "active",
    });

    inMemory.users.push(
      activeDsaUser,
      pendingDsaUser,
      inactiveDsaUser,
      superAdminUser,
      peerSuperAdminUser
    );
  });

  const loginAs = async (portal, email, password = "StrongPass@123") => {
    const endpoint =
      portal === "super_admin"
        ? "/api/auth/super-admin/login"
        : "/api/auth/dsa/login";
    const res = await requestJson(endpoint, {
      method: "POST",
      body: { email, password, rememberMe: false },
    });
    const token = extractSessionTokenFromSetCookie(res.setCookies);
    return {
      res,
      token,
      cookie: token ? `${SESSION_COOKIE_NAME}=${token}` : "",
    };
  };

  describe("1. Schema, Indexes & Privacy Sanitization", () => {
    it("defines AuditLog schema indexes, categories, and event enums", () => {
      const schemaIndexes = AuditLog.schema.indexes().map(([spec]) => spec);
      assert.ok(schemaIndexes.some((idx) => idx.timestamp === -1));
      assert.ok(
        schemaIndexes.some((idx) => idx.eventType === 1 && idx.timestamp === -1)
      );
      assert.ok(
        schemaIndexes.some(
          (idx) => idx.actorUserId === 1 && idx.timestamp === -1
        )
      );
      assert.ok(
        schemaIndexes.some(
          (idx) => idx.targetUserId === 1 && idx.timestamp === -1
        )
      );
      assert.ok(
        schemaIndexes.some(
          (idx) =>
            idx.category === 1 && idx.outcome === 1 && idx.timestamp === -1
        )
      );

      assert.ok(AUDIT_EVENT_CATEGORIES.includes("auth"));
      assert.ok(AUDIT_EVENT_CATEGORIES.includes("account"));
      assert.ok(AUDIT_EVENT_CATEGORIES.includes("security"));
      assert.ok(AUDIT_EVENT_OUTCOMES.includes("success"));
      assert.ok(AUDIT_EVENT_OUTCOMES.includes("failure"));
      assert.ok(LOGIN_HISTORY_EVENT_TYPES.includes("auth.login_success"));
      assert.ok(LOGIN_HISTORY_EVENT_TYPES.includes("auth.login_failure"));

      const validDoc = new AuditLog(
        buildSafeAuditDocument({
          eventType: "auth.login_success",
          category: "auth",
          actorUserId: activeDsaUser._id,
          actorRole: "dsa",
          targetUserId: activeDsaUser._id,
          action: "login_success",
          outcome: "success",
        })
      );
      assert.equal(validDoc.validateSync(), undefined);

      const badDoc = new AuditLog({
        eventType: "unknown.invalid",
        category: "bogus",
        action: "test",
        outcome: "maybe",
      });
      assert.ok(badDoc.validateSync());
    });

    it("strips secret/PII keys and redacts embedded credentials or phone/email patterns", () => {
      const cleaned = sanitizeAuditMetadata({
        portal: "dsa",
        reason: "Bearer secret-jwt-token-xyz",
        errorCode: "LOGIN_FAILED",
        httpStatus: 401,
        method: "POST",
        path: "/api/auth/dsa/login",
        updatedFields: ["name", "city"],
        // Forbidden secret / PII fields
        password: "StrongPass@123",
        currentPassword: "OldPass@123",
        newPassword: "NewPass@123",
        resetToken: "abcd1234abcd1234abcd1234abcd1234",
        token: "raw-session-token",
        cookie: "muktiva_session=raw",
        botToken: "123456:ABC-DEF",
        telegramChatId: "99887766",
        mongoUri: "mongodb+srv://user:pass@cluster.mongodb.net/db",
        email: "victim@example.com",
        mobile: "9876543210",
        pan: "ABCDE1234F",
      });

      for (const forbiddenKey of [
        "password",
        "currentPassword",
        "newPassword",
        "resetToken",
        "token",
        "cookie",
        "botToken",
        "telegramChatId",
        "mongoUri",
        "email",
        "mobile",
        "pan",
      ]) {
        assert.equal(cleaned[forbiddenKey], undefined);
      }

      assert.equal(cleaned.portal, "dsa");
      assert.equal(cleaned.reason, "[REDACTED]");
      assert.ok(ALLOWED_AUDIT_META_KEYS.has("portal"));
      assert.deepEqual(cleaned.updatedFields, ["name", "city"]);

      const redactingEmail = sanitizeAuditMetadata({
        reason: "tried user@example.com with mobile 9876543210",
      });
      assert.equal(redactingEmail.reason, "[REDACTED]");

      const uriRedacted = sanitizeAuditMetadata({
        reason: "mongodb+srv://admin:secret@atlas.example.net/prod",
      });
      assert.equal(uriRedacted.reason, "[REDACTED]");
    });

    it("normalizes IPv4, mapped IPv6, and rejects invalid IP strings", () => {
      assert.equal(normalizeAuditIp("::ffff:127.0.0.1"), "127.0.0.1");
      assert.equal(normalizeAuditIp("203.0.113.10"), "203.0.113.10");
      assert.equal(normalizeAuditIp("2001:db8::1"), "2001:db8::1");
      assert.equal(normalizeAuditIp("not-an-ip<script>"), null);
    });
  });

  describe("2. Authentication & Session Lifecycle Audit Events", () => {
    it("records account.dsa_created on DSA signup without storing password/email/mobile", async () => {
      const res = await requestJson("/api/auth/dsa/signup", {
        method: "POST",
        body: {
          name: "New Partner",
          email: "newpartner@example.com",
          mobile: "9876501234",
          city: "Chennai",
          companyName: "Partner Co",
          password: "StrongPass@123",
          confirmPassword: "StrongPass@123",
          acceptTerms: true,
        },
      });
      assert.equal(res.status, 201);

      const entry = inMemory.auditLogs.find(
        (e) => e.eventType === "account.dsa_created"
      );
      assert.ok(entry);
      assert.equal(entry.category, "account");
      assert.equal(entry.outcome, "success");
      assert.equal(entry.metadata.toStatus, "pending");

      const serialized = JSON.stringify(entry);
      assert.ok(!serialized.includes("StrongPass@123"));
      assert.ok(!serialized.includes("newpartner@example.com"));
      assert.ok(!serialized.includes("9876501234"));
    });

    it("records auth.login_failure for bad password, unknown email, pending, inactive, and role mismatch without email leakage", async () => {
      await requestJson("/api/auth/dsa/login", {
        method: "POST",
        body: {
          email: activeDsaUser.email,
          password: "WrongPassword!99",
        },
      });
      await requestJson("/api/auth/dsa/login", {
        method: "POST",
        body: {
          email: "does-not-exist-SecretPassword1@example.com",
          password: "WrongPassword!99",
        },
      });
      await requestJson("/api/auth/dsa/login", {
        method: "POST",
        body: {
          email: pendingDsaUser.email,
          password: "StrongPass@123",
        },
      });
      await requestJson("/api/auth/dsa/login", {
        method: "POST",
        body: {
          email: inactiveDsaUser.email,
          password: "StrongPass@123",
        },
      });
      await requestJson("/api/auth/super-admin/login", {
        method: "POST",
        body: {
          email: activeDsaUser.email,
          password: "StrongPass@123",
        },
      });

      const failures = inMemory.auditLogs.filter(
        (e) => e.eventType === "auth.login_failure"
      );
      assert.equal(failures.length, 5);

      const reasons = failures.map((e) => e.metadata.reason);
      assert.deepEqual(reasons, [
        "invalid_credentials",
        "invalid_credentials",
        "account_pending",
        "account_inactive",
        "role_mismatch",
      ]);
      assert.equal(String(failures[0].actorUserId), String(activeDsaUser._id));
      assert.equal(failures[1].actorUserId, null);

      const serialized = JSON.stringify(failures);
      assert.ok(!serialized.includes("WrongPassword!99"));
      assert.ok(!serialized.includes("SecretPassword1"));
      assert.ok(!serialized.includes(activeDsaUser.email));
    });

    it("records auth.login_success, auth.password_change, auth.logout, and session_expired/session_revoked", async () => {
      const { res: loginRes, cookie, token } = await loginAs(
        "dsa",
        activeDsaUser.email
      );
      assert.equal(loginRes.status, 200);
      assert.ok(cookie);

      const loginAudit = inMemory.auditLogs.find(
        (e) => e.eventType === "auth.login_success"
      );
      assert.ok(loginAudit);
      assert.equal(loginAudit.category, "auth");
      assert.equal(loginAudit.outcome, "success");
      assert.equal(String(loginAudit.actorUserId), String(activeDsaUser._id));
      assert.equal(loginAudit.actorRole, "dsa");
      assert.ok(!JSON.stringify(loginAudit).includes(token));

      // Failed password change
      const badPwdRes = await requestJson("/api/auth/change-password", {
        method: "POST",
        cookie,
        body: {
          currentPassword: "NotCurrentPass@1",
          newPassword: "NewStrongPass@123",
          confirmPassword: "NewStrongPass@123",
        },
      });
      assert.equal(badPwdRes.status, 400);

      // Successful password change
      const goodPwdRes = await requestJson("/api/auth/change-password", {
        method: "POST",
        cookie,
        body: {
          currentPassword: "StrongPass@123",
          newPassword: "NewStrongPass@123",
          confirmPassword: "NewStrongPass@123",
        },
      });
      assert.equal(goodPwdRes.status, 200);

      const pwdAudits = inMemory.auditLogs.filter(
        (e) => e.eventType === "auth.password_change"
      );
      assert.equal(pwdAudits.length, 2);
      assert.equal(pwdAudits[0].outcome, "failure");
      assert.equal(pwdAudits[1].outcome, "success");
      assert.ok(!JSON.stringify(pwdAudits).includes("NewStrongPass@123"));

      // Re-login with new password and logout
      const relogin = await loginAs(
        "dsa",
        activeDsaUser.email,
        "NewStrongPass@123"
      );
      assert.equal(relogin.res.status, 200);

      const logoutRes = await requestJson("/api/auth/logout", {
        method: "POST",
        cookie: relogin.cookie,
      });
      assert.equal(logoutRes.status, 200);

      const logoutAudit = inMemory.auditLogs.find(
        (e) => e.eventType === "auth.logout"
      );
      assert.ok(logoutAudit);
      assert.equal(logoutAudit.metadata.hadActiveSession, true);

      // Expired session access
      const expiredRawToken = crypto.randomBytes(24).toString("hex");
      inMemory.sessions.push({
        _id: new mongoose.Types.ObjectId(),
        tokenHash: hashToken(expiredRawToken),
        userId: activeDsaUser._id,
        role: "dsa",
        rememberMe: false,
        expiresAt: new Date(Date.now() - 60_000),
      });
      const expiredRes = await requestJson("/api/dsa/profile", {
        cookie: `${SESSION_COOKIE_NAME}=${expiredRawToken}`,
      });
      assert.equal(expiredRes.status, 401);
      assert.ok(
        inMemory.auditLogs.some((e) => e.eventType === "auth.session_expired")
      );

      // Revoked / deleted session access vs role-mismatched / blocked-user session
      const missingCookieRes = await requestJson("/api/dsa/profile", {
        cookie: `${SESSION_COOKIE_NAME}=${crypto.randomBytes(24).toString("hex")}`,
      });
      assert.equal(missingCookieRes.status, 401);
      assert.ok(
        inMemory.auditLogs.some(
          (e) =>
            e.eventType === "security.unauthorized_access" &&
            e.metadata?.reason === "session_not_found"
        )
      );

      // Session whose user was deactivated -> auth.session_revoked
      const userBlockedToken = crypto.randomBytes(24).toString("hex");
      inMemory.sessions.push({
        _id: new mongoose.Types.ObjectId(),
        tokenHash: hashToken(userBlockedToken),
        userId: inactiveDsaUser._id,
        role: "dsa",
        rememberMe: false,
        expiresAt: new Date(Date.now() + 60 * 60_000),
      });
      const revokedRes = await requestJson("/api/dsa/profile", {
        cookie: `${SESSION_COOKIE_NAME}=${userBlockedToken}`,
      });
      assert.equal(revokedRes.status, 403);
      assert.ok(
        inMemory.auditLogs.some((e) => e.eventType === "auth.session_revoked"),
        `Expected auth.session_revoked; recorded events: ${JSON.stringify(
          inMemory.auditLogs.map((e) => [e.eventType, e.metadata])
        )}`
      );
    });

    it("records auth.password_reset_request and auth.password_reset_complete without leaking reset token", async () => {
      const reqRes = await requestJson("/api/auth/forgot-password", {
        method: "POST",
        body: { email: activeDsaUser.email },
      });
      assert.equal(reqRes.status, 200);

      const reqAudit = inMemory.auditLogs.find(
        (e) => e.eventType === "auth.password_reset_request"
      );
      assert.ok(reqAudit);
      assert.equal(reqAudit.outcome, "success");

      // Invalid token failure
      const rawInvalidToken = "x".repeat(40);
      const badReset = await requestJson("/api/auth/reset-password", {
        method: "POST",
        body: {
          token: rawInvalidToken,
          password: "ResetStrongPass@123",
          confirmPassword: "ResetStrongPass@123",
        },
      });
      assert.equal(badReset.status, 400);

      // Seed valid reset token and complete
      const rawValidToken = crypto.randomBytes(32).toString("hex");
      inMemory.resetTokens.push({
        _id: new mongoose.Types.ObjectId(),
        tokenHash: hashToken(rawValidToken),
        userId: activeDsaUser._id,
        usedAt: null,
        expiresAt: new Date(Date.now() + 15 * 60_000),
        save: async function () {
          return this;
        },
      });

      const goodReset = await requestJson("/api/auth/reset-password", {
        method: "POST",
        body: {
          token: rawValidToken,
          password: "ResetStrongPass@123",
          confirmPassword: "ResetStrongPass@123",
        },
      });
      assert.equal(goodReset.status, 200);

      const resetAudits = inMemory.auditLogs.filter(
        (e) => e.eventType === "auth.password_reset_complete"
      );
      assert.equal(resetAudits.length, 2);
      assert.equal(resetAudits[0].outcome, "failure");
      assert.equal(resetAudits[1].outcome, "success");
      const serialized = JSON.stringify(resetAudits);
      assert.ok(!serialized.includes(rawValidToken));
      assert.ok(!serialized.includes(rawInvalidToken));
      assert.ok(!serialized.includes("ResetStrongPass@123"));
    });
  });

  describe("3. Account Administration, Profile Updates & Security Protection Audit Events", () => {
    it("records account.dsa_profile_updated with updated field names only (zero PII values)", async () => {
      const { cookie } = await loginAs("dsa", activeDsaUser.email);
      const res = await requestJson("/api/dsa/profile", {
        method: "PATCH",
        cookie,
        body: {
          name: "Updated DSA Partner",
          mobile: "9988776655",
          city: "Mumbai",
          companyName: "SecretFin LLC",
        },
      });
      assert.equal(res.status, 200);

      const profileAudit = inMemory.auditLogs.find(
        (e) => e.eventType === "account.dsa_profile_updated"
      );
      assert.ok(profileAudit);
      assert.deepEqual(profileAudit.metadata.updatedFields, [
        "name",
        "mobile",
        "city",
        "companyName",
      ]);
      const serialized = JSON.stringify(profileAudit);
      assert.ok(!serialized.includes("Updated DSA Partner"));
      assert.ok(!serialized.includes("9988776655"));
      assert.ok(!serialized.includes("SecretFin LLC"));
    });

    it("records unauthorized_access, forbidden_role_access, admin_protection_blocked, and account status changes", async () => {
      // Unauthenticated protected access
      const unauth = await requestJson("/api/dsa/profile");
      assert.equal(unauth.status, 401);
      assert.ok(
        inMemory.auditLogs.some(
          (e) => e.eventType === "security.unauthorized_access"
        )
      );

      // DSA attempting Super Admin endpoint -> forbidden_role_access
      const dsaAuth = await loginAs("dsa", activeDsaUser.email);
      const crossRole = await requestJson("/api/super-admin/admins", {
        cookie: dsaAuth.cookie,
      });
      assert.equal(crossRole.status, 403);
      await new Promise((r) => setTimeout(r, 15));
      assert.ok(
        inMemory.auditLogs.some(
          (e) =>
            e.eventType === "security.forbidden_role_access" &&
            e.actorRole === "dsa"
        )
      );

      // Super Admin protections + account lifecycle transitions
      const adminAuth = await loginAs("super_admin", superAdminUser.email);
      assert.equal(adminAuth.res.status, 200);

      // Self-modification blocked
      const selfMod = await requestJson(
        `/api/super-admin/admins/${superAdminUser._id}/status`,
        {
          method: "PATCH",
          cookie: adminAuth.cookie,
          body: { status: "inactive" },
        }
      );
      assert.equal(selfMod.status, 403);

      // Peer Super Admin modification blocked
      const peerMod = await requestJson(
        `/api/super-admin/admins/${peerSuperAdminUser._id}/status`,
        {
          method: "PATCH",
          cookie: adminAuth.cookie,
          body: { status: "inactive" },
        }
      );
      assert.equal(peerMod.status, 403);

      const protectionBlocks = inMemory.auditLogs.filter(
        (e) => e.eventType === "security.admin_protection_blocked"
      );
      assert.equal(protectionBlocks.length, 2);
      assert.deepEqual(
        protectionBlocks.map((e) => e.metadata.reason),
        ["self_modification_forbidden", "peer_super_admin_protected"]
      );

      // Approve pending DSA
      const approveRes = await requestJson(
        `/api/super-admin/admins/${pendingDsaUser._id}/status`,
        {
          method: "PATCH",
          cookie: adminAuth.cookie,
          body: { status: "active" },
        }
      );
      assert.equal(approveRes.status, 200);

      // Deactivate active DSA
      const deactivateRes = await requestJson(
        `/api/super-admin/admins/${activeDsaUser._id}/status`,
        {
          method: "PATCH",
          cookie: adminAuth.cookie,
          body: { status: "inactive" },
        }
      );
      assert.equal(deactivateRes.status, 200);

      // Re-activate inactive DSA
      const activateRes = await requestJson(
        `/api/super-admin/admins/${activeDsaUser._id}/status`,
        {
          method: "PATCH",
          cookie: adminAuth.cookie,
          body: { status: "active" },
        }
      );
      assert.equal(activateRes.status, 200);

      // Reject second pending DSA
      const pendingDsa2 = await makeUserRecord({
        name: "Pending Two",
        email: "pending2@example.com",
        mobile: "9876543299",
        role: "dsa",
        status: "pending",
      });
      inMemory.users.push(pendingDsa2);

      const rejectRes = await requestJson(
        `/api/super-admin/admins/${pendingDsa2._id}/status`,
        {
          method: "PATCH",
          cookie: adminAuth.cookie,
          body: { status: "inactive" },
        }
      );
      assert.equal(rejectRes.status, 200);

      const recordedTypes = inMemory.auditLogs.map((e) => e.eventType);
      assert.ok(recordedTypes.includes("account.dsa_approved"));
      assert.ok(recordedTypes.includes("account.dsa_deactivated"));
      assert.ok(recordedTypes.includes("account.dsa_activated"));
      assert.ok(recordedTypes.includes("account.dsa_rejected"));
    });

    it("records security.csrf_blocked for untrusted Referer and missing Origin/Referer", async () => {
      const dsaAuth = await loginAs("dsa", activeDsaUser.email);

      const untrustedReferer = await requestJson(
        "/api/dsa/notifications/read-all",
        {
          method: "PATCH",
          cookie: dsaAuth.cookie,
          omitOrigin: true,
          headers: { referer: "https://evil-attacker.example/csrf" },
        }
      );
      assert.equal(untrustedReferer.status, 403);
      assert.equal(untrustedReferer.json?.errorCode, "CSRF_ORIGIN_DENIED");

      const missingOrigin = await requestJson(
        "/api/dsa/notifications/read-all",
        {
          method: "PATCH",
          cookie: dsaAuth.cookie,
          omitOrigin: true,
        }
      );
      assert.equal(missingOrigin.status, 403);
      assert.equal(missingOrigin.json?.errorCode, "CSRF_ORIGIN_REQUIRED");
      await new Promise((r) => setTimeout(r, 15));

      const csrfLogs = inMemory.auditLogs.filter(
        (e) => e.eventType === "security.csrf_blocked"
      );
      assert.equal(csrfLogs.length, 2);
      assert.deepEqual(
        csrfLogs.map((e) => e.metadata.reason),
        ["untrusted_referer", "missing_origin_and_referer"]
      );
    });

    it("preserves synchronous requireRole invocation behavior while logging audit event", () => {
      const guard = requireRole("super_admin");
      let capturedErr = null;
      guard(
        {
          user: { _id: activeDsaUser._id, role: "dsa" },
          method: "GET",
          originalUrl: "/api/super-admin/audit-logs",
        },
        {},
        (err) => {
          capturedErr = err;
        }
      );
      assert.equal(capturedErr?.statusCode, 403);
    });

    it("audits throttled state-changing CORS blocks without storing attacker Origin or auditing GET/OPTIONS", async () => {
      // Safe GET / OPTIONS CORS denials must NOT write AuditLog rows
      const getDenied = await requestJson("/api/dsa/profile", {
        method: "GET",
        headers: { origin: "https://evil-cors-scan.example" },
      });
      assert.equal(getDenied.status, 403);
      assert.equal(getDenied.json?.errorCode, "CORS_ORIGIN_DENIED");

      const optionsDenied = await fetch(`${baseUrl}/api/auth/dsa/login`, {
        method: "OPTIONS",
        headers: {
          origin: "https://evil-cors-scan.example",
          "access-control-request-method": "POST",
        },
      });
      assert.equal(optionsDenied.status, 403);
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(
        inMemory.auditLogs.filter((e) => e.action === "cors_origin_blocked").length,
        0
      );

      // State-changing CORS rejection logs 1 sanitized audit event and throttles repeats from same IP
      const postDenied1 = await requestJson("/api/auth/dsa/login", {
        method: "POST",
        origin: "https://evil-cors-attacker.example",
        body: { email: activeDsaUser.email, password: "StrongPass@123" },
      });
      assert.equal(postDenied1.status, 403);
      assert.equal(postDenied1.json?.errorCode, "CORS_ORIGIN_DENIED");

      const postDenied2 = await requestJson("/api/auth/dsa/login", {
        method: "POST",
        origin: "https://evil-cors-attacker-2.example",
        body: { email: activeDsaUser.email, password: "StrongPass@123" },
      });
      assert.equal(postDenied2.status, 403);
      assert.equal(postDenied2.json?.errorCode, "CORS_ORIGIN_DENIED");

      await new Promise((r) => setTimeout(r, 15));
      const corsLogs = inMemory.auditLogs.filter(
        (e) => e.action === "cors_origin_blocked"
      );
      assert.equal(corsLogs.length, 1);
      assert.equal(corsLogs[0].eventType, "security.csrf_blocked");
      assert.equal(corsLogs[0].metadata.errorCode, "CORS_ORIGIN_DENIED");
      assert.equal(corsLogs[0].metadata.reason, "untrusted_origin");
      assert.ok(!JSON.stringify(corsLogs[0]).includes("evil-cors-attacker"));
    });
  });

  describe("4. Protected Audit Query & Login History APIs", () => {
    it("restricts GET /api/super-admin/audit-logs and /login-history strictly to Super Admin", async () => {
      assert.equal(
        (await requestJson("/api/super-admin/audit-logs")).status,
        401
      );
      assert.equal(
        (await requestJson("/api/super-admin/login-history")).status,
        401
      );

      const dsaAuth = await loginAs("dsa", activeDsaUser.email);
      assert.equal(
        (
          await requestJson("/api/super-admin/audit-logs", {
            cookie: dsaAuth.cookie,
          })
        ).status,
        403
      );
      assert.equal(
        (
          await requestJson("/api/super-admin/login-history", {
            cookie: dsaAuth.cookie,
          })
        ).status,
        403
      );
    });

    it("supports filtered, paginated queries and validates parameters strictly", async () => {
      const dsaAuth = await loginAs("dsa", activeDsaUser.email);
      assert.equal(dsaAuth.res.status, 200, `dsaAuth failed: ${dsaAuth.res.text}`);
      const profileRes = await requestJson("/api/dsa/profile", {
        method: "PATCH",
        cookie: dsaAuth.cookie,
        body: {
          name: "Updated DSA",
          mobile: "9876543210",
          city: "Pune",
          companyName: "FinCo",
        },
      });
      assert.equal(
        profileRes.status,
        200,
        `profileRes failed: ${profileRes.status} ${profileRes.text}`
      );
      const logoutRes = await requestJson("/api/auth/logout", {
        method: "POST",
        cookie: dsaAuth.cookie,
      });
      assert.equal(logoutRes.status, 200, `logoutRes failed: ${logoutRes.status}`);

      const adminAuth = await loginAs("super_admin", superAdminUser.email);
      assert.equal(adminAuth.res.status, 200, `adminAuth failed: ${adminAuth.res.text}`);

      const todayUtc = new Date().toISOString().slice(0, 10);

      // Filtered audit logs with date range & asc ordering
      const filteredRes = await requestJson(
        `/api/super-admin/audit-logs?category=account&actorUserId=${activeDsaUser._id}&dateFrom=${todayUtc}&dateTo=${todayUtc}&sortOrder=asc&limit=10&page=1`,
        { cookie: adminAuth.cookie }
      );
      assert.equal(filteredRes.status, 200);
      assert.equal(filteredRes.json.success, true);
      assert.equal(filteredRes.json.data.items.length, 1);
      assert.equal(
        filteredRes.json.data.items[0].eventType,
        "account.dsa_profile_updated"
      );
      assert.ok(!filteredRes.text.includes("StrongPass@123"));
      assert.ok(!filteredRes.text.includes("Updated DSA"));
      assert.ok(!filteredRes.text.includes("9876543210"));
      assert.ok(!filteredRes.text.includes("FinCo"));

      // Login history returns only auth login/session lifecycle events
      const historyRes = await requestJson(
        "/api/super-admin/login-history?limit=50",
        { cookie: adminAuth.cookie }
      );
      assert.equal(historyRes.status, 200);
      const historyTypes = historyRes.json.data.items.map((i) => i.eventType);
      assert.ok(historyTypes.includes("auth.login_success"));
      assert.ok(historyTypes.includes("auth.logout"));
      assert.ok(!historyTypes.includes("account.dsa_profile_updated"));
      assert.ok(!historyRes.text.includes("StrongPass@123"));
      assert.ok(!historyRes.text.includes(activeDsaUser.email));

      // Validation rejections (limit > 50, invalid ObjectId, dateFrom > dateTo, invalid login-history eventType, unknown key)
      for (const badQuery of [
        "/api/super-admin/audit-logs?limit=100",
        "/api/super-admin/audit-logs?actorUserId=not-valid-objectid",
        "/api/super-admin/audit-logs?dateFrom=2026-12-10&dateTo=2026-12-01",
        "/api/super-admin/audit-logs?$where=1==1",
        "/api/super-admin/login-history?eventType=account.dsa_approved",
      ]) {
        const badRes = await requestJson(badQuery, {
          cookie: adminAuth.cookie,
        });
        assert.equal(badRes.status, 400);
        assert.equal(badRes.json.errorCode, "VALIDATION_ERROR");
      }
    });
  });

  describe("5. Non-Blocking Reliability Under Database Write Failure", () => {
    it("completes login, failed-login response, and DSA approval even if AuditLog.create rejects", async () => {
      const adminAuth = await loginAs("super_admin", superAdminUser.email);
      assert.equal(adminAuth.res.status, 200);

      const errorCalls = [];
      logger.error = (...args) => {
        errorCalls.push(args);
      };
      AuditLog.create = async () => {
        throw new Error(
          "Simulated MongoDB write outage mongodb+srv://u:p@host/db"
        );
      };

      // Login success still returns 200 + session cookie
      const dsaLoginOk = await loginAs("dsa", activeDsaUser.email);
      assert.equal(dsaLoginOk.res.status, 200);
      assert.ok(dsaLoginOk.token);

      // Login failure still returns 401 (never crashes to 500)
      const dsaLoginBad = await loginAs(
        "dsa",
        activeDsaUser.email,
        "WrongPassword!99"
      );
      assert.equal(dsaLoginBad.res.status, 401);

      // Super Admin DSA approval still returns 200
      const approveRes = await requestJson(
        `/api/super-admin/admins/${pendingDsaUser._id}/status`,
        {
          method: "PATCH",
          cookie: adminAuth.cookie,
          body: { status: "active" },
        }
      );
      assert.equal(approveRes.status, 200);
      assert.equal(pendingDsaUser.status, "active");

      // queryAuditLogs direct read still respects pagination limit <= 50 even if called with high limit
      const safeDirectQuery = await queryAuditLogs({ query: { limit: 500 } });
      assert.equal(safeDirectQuery.pagination.limit, 50);

      assert.ok(
        errorCalls.some(
          (call) =>
            call[0]?.component === "audit" &&
            !String(call[0]?.errMessage || "").includes("u:p@host")
        )
      );

      // Direct recordAuditEvent returns persisted:false without throwing
      const directResult = await recordAuditEvent({
        eventType: "auth.login_success",
        category: "auth",
        action: "test_resilience",
        outcome: "success",
      });
      assert.equal(directResult.persisted, false);
      assert.ok(directResult.error);
    });
  });
});
