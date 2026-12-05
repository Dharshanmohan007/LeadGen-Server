import assert from "node:assert/strict";
import http from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";

process.env.NODE_ENV = "test";
delete process.env.MONGODB_URI;
delete process.env.VERCEL;
process.env.CLIENT_URL = "http://localhost:5173";

const { default: app } = await import("../src/app.js");
const { hashPassword } = await import("../src/utils/password.js");
const { hashSessionToken, requireAuth, requireRole } = await import(
  "../src/middleware/auth.middleware.js"
);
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

// In-memory store backing Mongoose models so live MongoDB records are untouched
const users = [];
const sessions = [];
const resetTokens = [];

const IDS = {
  dsaActive: "507f1f77bcf86cd799439011",
  dsaPending: "507f1f77bcf86cd799439012",
  dsaInactive: "507f1f77bcf86cd799439013",
  superAdmin1: "507f1f77bcf86cd799439014",
  superAdmin2: "507f1f77bcf86cd799439015",
};

const makeUserDoc = (data) => ({
  ...data,
  telegram: data.telegram || { isConnected: false, chatId: null },
  approvedAt: data.approvedAt || null,
  lastLoginAt: data.lastLoginAt || null,
  createdAt: data.createdAt || new Date("2026-01-01T00:00:00Z"),
  async save() {
    const idx = users.findIndex((u) => String(u._id) === String(this._id));
    if (idx >= 0) users[idx] = this;
    return this;
  },
});

const wrapQueryResult = (docOrList) => {
  const obj = {
    select() {
      return obj;
    },
    sort() {
      return obj;
    },
    skip() {
      return obj;
    },
    limit() {
      return obj;
    },
    lean() {
      return Promise.resolve(docOrList);
    },
    then(resolve, reject) {
      return Promise.resolve(docOrList).then(resolve, reject);
    },
  };
  return obj;
};

const extractCookieValue = (setCookieHeader, name = "muktiva_session") => {
  if (!setCookieHeader) return "";
  const match = String(setCookieHeader).match(new RegExp(`${name}=([^;]+)`));
  return match ? match[1] : "";
};

let server;
let baseUrl;
let activeDsaPasswordHash;
let superAdminPasswordHash;

before(async () => {
  activeDsaPasswordHash = await hashPassword("DsaPass@123");
  superAdminPasswordHash = await hashPassword("AdminPass@123");

  User.findOne = (filter = {}) => {
    const found = users.find((u) => {
      if (filter._id?.$ne && String(u._id) === String(filter._id.$ne)) return false;
      if (filter.email && u.email !== filter.email) return false;
      if (filter.mobile && u.mobile !== filter.mobile) return false;
      if (filter.role && u.role !== filter.role) return false;
      if (filter.status && u.status !== filter.status) return false;
      return true;
    });
    return wrapQueryResult(found || null);
  };

  User.findById = (id) => {
    const found = users.find((u) => String(u._id) === String(id));
    return wrapQueryResult(found || null);
  };

  User.find = (filter = {}) => {
    const list = users.filter((u) => {
      if (filter.role && u.role !== filter.role) return false;
      if (filter.status && u.status !== filter.status) return false;
      return true;
    });
    return wrapQueryResult(list);
  };

  User.create = async (doc) => {
    const created = makeUserDoc({
      _id: `507f1f77bcf86cd7994399${String(users.length + 1).padStart(2, "0")}`,
      ...doc,
    });
    users.push(created);
    return created;
  };

  User.findByIdAndUpdate = (id, update) => {
    const found = users.find((u) => String(u._id) === String(id));
    if (found && update?.$set) {
      Object.assign(found, update.$set);
    }
    return wrapQueryResult(found || null);
  };

  Session.create = async (doc) => {
    const created = {
      _id: `607f1f77bcf86cd7994399${String(sessions.length + 1).padStart(2, "0")}`,
      ...doc,
    };
    sessions.push(created);
    return created;
  };

  Session.findOne = async (filter = {}) => {
    const found = sessions.find((s) => {
      if (filter.tokenHash && s.tokenHash !== filter.tokenHash) return false;
      if (filter.expiresAt?.$gt && !(s.expiresAt > filter.expiresAt.$gt)) {
        return false;
      }
      return true;
    });
    return found || null;
  };

  Session.deleteOne = async (filter = {}) => {
    const idx = sessions.findIndex(
      (s) =>
        (filter._id && String(s._id) === String(filter._id)) ||
        (filter.tokenHash && s.tokenHash === filter.tokenHash)
    );
    if (idx >= 0) {
      sessions.splice(idx, 1);
      return { deletedCount: 1 };
    }
    return { deletedCount: 0 };
  };

  Session.deleteMany = async (filter = {}) => {
    let deletedCount = 0;
    for (let i = sessions.length - 1; i >= 0; i -= 1) {
      const s = sessions[i];
      const matchesUser =
        !filter.userId || String(s.userId) === String(filter.userId);
      const matchesNe =
        !filter._id?.$ne || String(s._id) !== String(filter._id.$ne);
      if (matchesUser && matchesNe) {
        sessions.splice(i, 1);
        deletedCount += 1;
      }
    }
    return { deletedCount };
  };

  PasswordResetToken.deleteMany = async (filter = {}) => {
    for (let i = resetTokens.length - 1; i >= 0; i -= 1) {
      if (String(resetTokens[i].userId) === String(filter.userId)) {
        resetTokens.splice(i, 1);
      }
    }
    return { deletedCount: 1 };
  };

  PasswordResetToken.create = async (doc) => {
    const created = { _id: `707f1f77bcf86cd799439901`, usedAt: null, ...doc };
    resetTokens.push(created);
    return created;
  };

  PasswordResetToken.findOneAndUpdate = async (filter, update) => {
    const found = resetTokens.find(
      (t) =>
        t.tokenHash === filter.tokenHash &&
        t.usedAt === null &&
        t.expiresAt > filter.expiresAt.$gt
    );
    if (!found) return null;
    Object.assign(found, update.$set);
    return found;
  };

  // Safe empty aggregations for DSA dashboard stats RBAC checks
  for (const Model of [Enquiry, CibilEnquiry, BankRejectedEnquiry]) {
    Model.aggregate = async () => [];
    Model.find = () => wrapQueryResult([]);
  }

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

beforeEach(() => {
  users.length = 0;
  sessions.length = 0;
  resetTokens.length = 0;

  users.push(
    makeUserDoc({
      _id: IDS.dsaActive,
      name: "Active DSA",
      email: "dsa.active@example.com",
      mobile: "9876543210",
      city: "Bengaluru",
      companyName: "Active Partners",
      passwordHash: activeDsaPasswordHash,
      role: "dsa",
      status: "active",
      approvedAt: new Date("2026-01-01T00:00:00Z"),
    }),
    makeUserDoc({
      _id: IDS.dsaPending,
      name: "Pending DSA",
      email: "dsa.pending@example.com",
      mobile: "9876543211",
      city: "Pune",
      passwordHash: activeDsaPasswordHash,
      role: "dsa",
      status: "pending",
    }),
    makeUserDoc({
      _id: IDS.dsaInactive,
      name: "Blocked DSA",
      email: "dsa.blocked@example.com",
      mobile: "9876543212",
      city: "Delhi",
      passwordHash: activeDsaPasswordHash,
      role: "dsa",
      status: "inactive",
    }),
    makeUserDoc({
      _id: IDS.superAdmin1,
      name: "Primary Super Admin",
      email: "super1@example.com",
      mobile: "9876543213",
      city: "Mumbai",
      passwordHash: superAdminPasswordHash,
      role: "super_admin",
      status: "active",
    }),
    makeUserDoc({
      _id: IDS.superAdmin2,
      name: "Secondary Super Admin",
      email: "super2@example.com",
      mobile: "9876543214",
      city: "Chennai",
      passwordHash: superAdminPasswordHash,
      role: "super_admin",
      status: "active",
    })
  );
});

async function loginAs(path, email, password, extraHeaders = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      Origin: "http://localhost:5173",
      "Content-Type": "application/json",
      ...extraHeaders,
    },
    body: JSON.stringify({ email, password, rememberMe: false }),
  });
  const body = await res.json();
  const cookieHeader = res.headers.get("set-cookie") || "";
  const token = extractCookieValue(cookieHeader);
  return { res, body, cookieHeader, token };
}

describe("Phase 3: Authentication, Session Lifecycle & RBAC", () => {
  it("blocks unauthenticated access to DSA and Super Admin protected endpoints", async () => {
    for (const endpoint of [
      { method: "GET", path: "/api/auth/me" },
      { method: "GET", path: "/api/dsa/dashboard/stats" },
      { method: "GET", path: "/api/dsa/profile" },
      {
        method: "GET",
        path: `/api/dsa/enquiries/${IDS.enquiry1}?source=website`,
      },
      { method: "GET", path: "/api/super-admin/admins" },
      {
        method: "PATCH",
        path: `/api/super-admin/admins/${IDS.dsaPending}/status`,
        body: { status: "active" },
      },
    ]) {
      const res = await fetch(`${baseUrl}${endpoint.path}`, {
        method: endpoint.method,
        headers: {
          Origin: "http://localhost:5173",
          ...(endpoint.body ? { "Content-Type": "application/json" } : {}),
        },
        body: endpoint.body ? JSON.stringify(endpoint.body) : undefined,
      });
      assert.equal(res.status, 401, `${endpoint.method} ${endpoint.path} must require auth`);
    }
  });

  it("never activates NODE_ENV=test auth bypass when req.user is pre-populated", async () => {
    const req = {
      headers: {},
      user: { _id: IDS.superAdmin1, role: "super_admin", status: "active" },
    };
    let nextErr = null;
    await requireAuth(req, {}, (err) => {
      nextErr = err;
    });
    assert.ok(nextErr, "requireAuth must fail even with pre-populated req.user in NODE_ENV=test");
    assert.equal(nextErr.statusCode, 401);
    assert.equal(nextErr.errorCode, "AUTH_REQUIRED");
  });

  it("rejects invalid credentials, wrong-role logins, pending accounts, and blocked accounts", async () => {
    const badPw = await loginAs("/api/auth/dsa/login", "dsa.active@example.com", "WrongPass@1");
    assert.equal(badPw.res.status, 401);
    assert.equal(badPw.token, "");

    const dsaOnAdmin = await loginAs(
      "/api/auth/super-admin/login",
      "dsa.active@example.com",
      "DsaPass@123"
    );
    assert.equal(dsaOnAdmin.res.status, 401);
    assert.equal(dsaOnAdmin.token, "");

    const adminOnDsa = await loginAs(
      "/api/auth/dsa/login",
      "super1@example.com",
      "AdminPass@123"
    );
    assert.equal(adminOnDsa.res.status, 401);
    assert.equal(adminOnDsa.token, "");

    const pendingLogin = await loginAs(
      "/api/auth/dsa/login",
      "dsa.pending@example.com",
      "DsaPass@123"
    );
    assert.equal(pendingLogin.res.status, 403);
    assert.equal(pendingLogin.body.errorCode, "ACCOUNT_PENDING");
    assert.equal(pendingLogin.token, "");

    const blockedLogin = await loginAs(
      "/api/auth/dsa/login",
      "dsa.blocked@example.com",
      "DsaPass@123"
    );
    assert.equal(blockedLogin.res.status, 403);
    assert.equal(blockedLogin.body.errorCode, "ACCOUNT_INACTIVE");
    assert.equal(blockedLogin.token, "");
  });

  it("issues secure HttpOnly cookies (SameSite=Lax locally, SameSite=None; Secure behind HTTPS) and never leaks passwordHash", async () => {
    const local = await loginAs("/api/auth/dsa/login", "dsa.active@example.com", "DsaPass@123");
    assert.equal(local.res.status, 200);
    assert.ok(local.token.length >= 32);
    assert.ok(local.cookieHeader.includes("HttpOnly"));
    assert.ok(local.cookieHeader.includes("SameSite=Lax"));
    assert.ok(!local.cookieHeader.includes("Secure"));
    assert.equal(local.body.data.user.passwordHash, undefined);

    const https = await loginAs("/api/auth/dsa/login", "dsa.active@example.com", "DsaPass@123", {
      "X-Forwarded-Proto": "https",
    });
    assert.equal(https.res.status, 200);
    assert.ok(https.cookieHeader.includes("HttpOnly"));
    assert.ok(https.cookieHeader.includes("SameSite=None"));
    assert.ok(https.cookieHeader.includes("Secure"));
  });

  it("rejects expired sessions, role-mismatched sessions, and revokes session on logout", async () => {
    const { token } = await loginAs(
      "/api/auth/dsa/login",
      "dsa.active@example.com",
      "DsaPass@123"
    );

    // Force session expiration and verify rejection + cleanup
    sessions[0].expiresAt = new Date(Date.now() - 5000);
    const expiredRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `muktiva_session=${token}` },
    });
    assert.equal(expiredRes.status, 401);
    assert.equal(sessions.length, 0, "Expired session must be purged");

    // Re-login and test logout revocation
    const fresh = await loginAs("/api/auth/dsa/login", "dsa.active@example.com", "DsaPass@123");
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Cookie: `muktiva_session=${fresh.token}`,
      },
    });
    assert.equal(logoutRes.status, 200);
    assert.equal(sessions.length, 0, "Session must be deleted on logout");

    const reuseRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `muktiva_session=${fresh.token}` },
    });
    assert.equal(reuseRes.status, 401);

    // Test session role mismatch detection
    const mismatchRaw = "mismatch-token-1234567890";
    sessions.push({
      _id: "607f1f77bcf86cd799439988",
      tokenHash: hashSessionToken(mismatchRaw),
      userId: IDS.dsaActive,
      role: "super_admin",
      expiresAt: new Date(Date.now() + 60000),
    });
    const mismatchRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `muktiva_session=${mismatchRaw}` },
    });
    assert.equal(mismatchRes.status, 401);
    assert.equal(sessions.length, 0, "Mismatched session must be revoked");
  });

  it("enforces strict RBAC between DSA and Super Admin and blocks role/status escalation", async () => {
    const dsa = await loginAs("/api/auth/dsa/login", "dsa.active@example.com", "DsaPass@123");

    // DSA can access DSA dashboard
    const dsaDash = await fetch(`${baseUrl}/api/dsa/dashboard/stats`, {
      headers: { Cookie: `muktiva_session=${dsa.token}` },
    });
    assert.equal(dsaDash.status, 200);

    // DSA cannot access Super Admin endpoints
    const dsaToAdminList = await fetch(`${baseUrl}/api/super-admin/admins`, {
      headers: { Cookie: `muktiva_session=${dsa.token}` },
    });
    assert.equal(dsaToAdminList.status, 403);

    const dsaToAdminPatch = await fetch(
      `${baseUrl}/api/super-admin/admins/${IDS.dsaPending}/status`,
      {
        method: "PATCH",
        headers: {
          Origin: "http://localhost:5173",
          "Content-Type": "application/json",
          Cookie: `muktiva_session=${dsa.token}`,
        },
        body: JSON.stringify({ status: "active" }),
      }
    );
    assert.equal(dsaToAdminPatch.status, 403);

    // DSA cannot escalate own role/status via profile PATCH
    const profilePatch = await fetch(`${baseUrl}/api/dsa/profile`, {
      method: "PATCH",
      headers: {
        Origin: "http://localhost:5173",
        "Content-Type": "application/json",
        Cookie: `muktiva_session=${dsa.token}`,
      },
      body: JSON.stringify({
        name: "Updated DSA",
        mobile: "9876543210",
        city: "Bengaluru",
        companyName: "Updated Co",
        role: "super_admin",
        status: "inactive",
      }),
    });
    assert.equal(profilePatch.status, 200);
    const profileBody = await profilePatch.json();
    assert.equal(profileBody.data.user.role, "dsa");
    assert.equal(profileBody.data.user.status, "active");

    // DSA cannot self-register as active super_admin
    const signupRes = await fetch(`${baseUrl}/api/auth/dsa/signup`, {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "New Partner",
        email: "new.dsa@example.com",
        mobile: "9876543299",
        city: "Pune",
        password: "StrongPassword@123",
        confirmPassword: "StrongPassword@123",
        acceptTerms: true,
        role: "super_admin",
        status: "active",
      }),
    });
    assert.equal(signupRes.status, 201);
    const signupBody = await signupRes.json();
    assert.equal(signupBody.data.user.role, "dsa");
    assert.equal(signupBody.data.user.status, "pending");

    // Super Admin cannot access DSA-only routes
    const admin = await loginAs(
      "/api/auth/super-admin/login",
      "super1@example.com",
      "AdminPass@123"
    );
    assert.equal(admin.res.status, 200);

    const adminToDsa = await fetch(`${baseUrl}/api/dsa/dashboard/stats`, {
      headers: { Cookie: `muktiva_session=${admin.token}` },
    });
    assert.equal(adminToDsa.status, 403);
  });

  it("prevents Super Admin self-modification, peer Super Admin modification, and invalid ObjectIds, while revoking deactivated DSA sessions", async () => {
    const admin = await loginAs(
      "/api/auth/super-admin/login",
      "super1@example.com",
      "AdminPass@123"
    );
    const dsa = await loginAs("/api/auth/dsa/login", "dsa.active@example.com", "DsaPass@123");

    // Invalid ID -> 400 INVALID_ID
    const invalidIdRes = await fetch(
      `${baseUrl}/api/super-admin/admins/not-a-valid-id/status`,
      {
        method: "PATCH",
        headers: {
          Origin: "http://localhost:5173",
          "Content-Type": "application/json",
          Cookie: `muktiva_session=${admin.token}`,
        },
        body: JSON.stringify({ status: "inactive" }),
      }
    );
    assert.equal(invalidIdRes.status, 400);
    const invalidIdBody = await invalidIdRes.json();
    assert.equal(invalidIdBody.errorCode, "INVALID_ID");

    // Self-modification -> 403
    const selfModRes = await fetch(
      `${baseUrl}/api/super-admin/admins/${IDS.superAdmin1}/status`,
      {
        method: "PATCH",
        headers: {
          Origin: "http://localhost:5173",
          "Content-Type": "application/json",
          Cookie: `muktiva_session=${admin.token}`,
        },
        body: JSON.stringify({ status: "inactive" }),
      }
    );
    assert.equal(selfModRes.status, 403);

    // Modifying another Super Admin -> 403
    const peerModRes = await fetch(
      `${baseUrl}/api/super-admin/admins/${IDS.superAdmin2}/status`,
      {
        method: "PATCH",
        headers: {
          Origin: "http://localhost:5173",
          "Content-Type": "application/json",
          Cookie: `muktiva_session=${admin.token}`,
        },
        body: JSON.stringify({ status: "inactive" }),
      }
    );
    assert.equal(peerModRes.status, 403);

    // Deactivating active DSA revokes their session immediately
    const deactivateDsaRes = await fetch(
      `${baseUrl}/api/super-admin/admins/${IDS.dsaActive}/status`,
      {
        method: "PATCH",
        headers: {
          Origin: "http://localhost:5173",
          "Content-Type": "application/json",
          Cookie: `muktiva_session=${admin.token}`,
        },
        body: JSON.stringify({ status: "inactive" }),
      }
    );
    assert.equal(deactivateDsaRes.status, 200);

    const deactivatedDsaAttempt = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `muktiva_session=${dsa.token}` },
    });
    assert.equal(deactivatedDsaAttempt.status, 401);
  });

  it("revokes other sessions on change-password and enforces single-use active-only reset-password", async () => {
    const session1 = await loginAs(
      "/api/auth/dsa/login",
      "dsa.active@example.com",
      "DsaPass@123"
    );
    const session2 = await loginAs(
      "/api/auth/dsa/login",
      "dsa.active@example.com",
      "DsaPass@123"
    );

    const changeRes = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        "Content-Type": "application/json",
        Cookie: `muktiva_session=${session1.token}`,
      },
      body: JSON.stringify({
        currentPassword: "DsaPass@123",
        newPassword: "NewDsaPass@123",
        confirmPassword: "NewDsaPass@123",
      }),
    });
    assert.equal(changeRes.status, 200);

    // Current session stays valid; other session is revoked
    const s1Me = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `muktiva_session=${session1.token}` },
    });
    assert.equal(s1Me.status, 200);

    const s2Me = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `muktiva_session=${session2.token}` },
    });
    assert.equal(s2Me.status, 401);

    // Password reset token works once and revokes remaining sessions
    const rawReset = "a".repeat(64);
    resetTokens.push({
      _id: "707f1f77bcf86cd799439902",
      tokenHash: hashSessionToken(rawReset),
      userId: IDS.dsaActive,
      expiresAt: new Date(Date.now() + 60000),
      usedAt: null,
    });

    const resetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        token: rawReset,
        password: "ResetDsaPass@123",
        confirmPassword: "ResetDsaPass@123",
      }),
    });
    assert.equal(resetRes.status, 200);

    // Previous active session revoked on reset
    const afterResetMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `muktiva_session=${session1.token}` },
    });
    assert.equal(afterResetMe.status, 401);

    // Replay of reset token rejected
    const replayRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        token: rawReset,
        password: "AnotherPass@123",
        confirmPassword: "AnotherPass@123",
      }),
    });
    assert.equal(replayRes.status, 400);
  });

  it("enforces requireRole directly for empty or mismatched roles", () => {
    const middleware = requireRole("super_admin");
    let errCaptured = null;
    middleware({ user: { role: "dsa" } }, {}, (err) => {
      errCaptured = err;
    });
    assert.equal(errCaptured.statusCode, 403);
    assert.equal(errCaptured.errorCode, "FORBIDDEN_ROLE");
  });
});
