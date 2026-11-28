import assert from "node:assert/strict";
import http from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";

process.env.NODE_ENV = "test";
delete process.env.MONGODB_URI;
delete process.env.VERCEL;
process.env.CLIENT_URL = "http://localhost:5173";

const { default: app } = await import("../src/app.js");
const { hashPassword } = await import("../src/utils/password.js");
const { hashSessionToken } = await import("../src/middleware/auth.middleware.js");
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

const IDS = {
  dsa: "507f1f77bcf86cd799439011",
  superAdmin: "507f1f77bcf86cd799439014",
  enquiry1: "507f1f77bcf86cd799439021",
  notif1: "507f1f77bcf86cd799439031",
};

const DSA_TOKEN = "dsa-valid-session-token-1234567890";
const SUPER_TOKEN = "super-valid-session-token-1234567890";

let lastWebsiteFilter = null;
let lastAdminFilter = null;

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
let sampleEnquiryDoc;

before(async () => {
  const pwHash = await hashPassword("ValidPass@123");

  const dsaUser = {
    _id: IDS.dsa,
    name: "DSA Tester",
    email: "dsa.phase4@example.com",
    mobile: "9876543210",
    city: "Bengaluru",
    companyName: "Test Co",
    passwordHash: pwHash,
    role: "dsa",
    status: "active",
    approvedAt: new Date(),
    createdAt: new Date(),
    telegram: { isConnected: false, chatId: null },
  };

  const superUser = {
    _id: IDS.superAdmin,
    name: "Super Tester",
    email: "super.phase4@example.com",
    mobile: "9876543219",
    city: "Mumbai",
    passwordHash: pwHash,
    role: "super_admin",
    status: "active",
    createdAt: new Date(),
    telegram: { isConnected: false, chatId: null },
  };

  const sessionMap = new Map([
    [
      hashSessionToken(DSA_TOKEN),
      {
        _id: "607f1f77bcf86cd799439011",
        tokenHash: hashSessionToken(DSA_TOKEN),
        userId: IDS.dsa,
        role: "dsa",
        expiresAt: new Date(Date.now() + 3600_000),
      },
    ],
    [
      hashSessionToken(SUPER_TOKEN),
      {
        _id: "607f1f77bcf86cd799439014",
        tokenHash: hashSessionToken(SUPER_TOKEN),
        userId: IDS.superAdmin,
        role: "super_admin",
        expiresAt: new Date(Date.now() + 3600_000),
      },
    ],
  ]);

  Session.findOne = async ({ tokenHash }) => sessionMap.get(tokenHash) || null;
  User.findById = (id) =>
    wrapChain(
      String(id) === IDS.dsa
        ? dsaUser
        : String(id) === IDS.superAdmin
          ? superUser
          : null
    );
  User.find = (filter = {}) => {
    lastAdminFilter = filter;
    return wrapChain([dsaUser]);
  };

  sampleEnquiryDoc = {
    _id: IDS.enquiry1,
    referenceId: "LF-20261128-A1B2C3D4",
    source: "website",
    name: "Aarav Sharma",
    mobile: "9876543210",
    city: "Bengaluru",
    employment: "Salaried",
    income: 65000,
    company: "Acme Tech",
    experience: "1–2 years",
    amount: 500000,
    emi: 0,
    purpose: "Personal expenses",
    status: "new",
    isArchived: false,
    notes: [],
    statusHistory: [],
    createdAt: new Date("2026-11-28T00:00:00Z"),
    updatedAt: new Date("2026-11-28T00:00:00Z"),
    toObject() {
      const { toObject, save, ...plain } = this;
      return plain;
    },
    async save() {
      return this;
    },
  };

  Enquiry.find = (filter = {}) => {
    lastWebsiteFilter = filter;
    return wrapChain([sampleEnquiryDoc.toObject()]);
  };
  Enquiry.countDocuments = async () => 1;
  Enquiry.aggregate = async () => [];
  Enquiry.findOne = async (query = {}) => {
    if (
      query._id === IDS.enquiry1 ||
      query.referenceId === "LF-20261128-A1B2C3D4"
    ) {
      return sampleEnquiryDoc;
    }
    return null;
  };

  for (const Model of [CibilEnquiry, BankRejectedEnquiry]) {
    Model.find = () => wrapChain([]);
    Model.countDocuments = async () => 0;
    Model.aggregate = async () => [];
    Model.findOne = async () => null;
  }

  PortalNotification.find = () => wrapChain([]);
  PortalNotification.countDocuments = async () => 0;
  PortalNotification.findOneAndUpdate = () =>
    wrapChain({
      _id: IDS.notif1,
      recipientAdminId: IDS.dsa,
      isRead: true,
    });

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
  lastWebsiteFilter = null;
  lastAdminFilter = null;
  sampleEnquiryDoc.status = "new";
});

const apiGet = (path, token = DSA_TOKEN) =>
  fetch(`${baseUrl}${path}`, {
    headers: token ? { Cookie: `muktiva_session=${token}` } : {},
  });

const apiPatch = (path, body, token = DSA_TOKEN) =>
  fetch(`${baseUrl}${path}`, {
    method: "PATCH",
    headers: {
      Origin: "http://localhost:5173",
      "Content-Type": "application/json",
      ...(token ? { Cookie: `muktiva_session=${token}` } : {}),
    },
    body: JSON.stringify(body),
  });

describe("Phase 4: Middleware Validation, ID Sanitization & NoSQL Injection Prevention", () => {
  it("accepts valid frontend DSA enquiry listing, filtering, sorting, pagination, dashboard, notifications, and detail requests", async () => {
    // Exact query payload sent by EnquiryTableModule.jsx on initial mount
    const defaultListRes = await apiGet(
      "/api/dsa/enquiries/website?search=&status=all&employment=all&city=&purpose=all&minAmount=&maxAmount=&dateFrom=&dateTo=&archived=false&sortBy=createdAt&sortOrder=desc&page=1&limit=10"
    );
    assert.equal(defaultListRes.status, 200);
    const defaultBody = await defaultListRes.json();
    assert.equal(defaultBody.success, true);
    assert.equal(defaultBody.data.items.length, 1);

    // Full filtered query
    const filteredRes = await apiGet(
      "/api/dsa/enquiries/website?search=Aarav&status=new&employment=Salaried&city=Bengaluru&purpose=Personal%20expenses&minAmount=100000&maxAmount=1000000&dateFrom=2026-01-01&dateTo=2026-12-31&archived=false&sortBy=amount&sortOrder=asc&page=2&limit=25"
    );
    assert.equal(filteredRes.status, 200);
    assert.equal(lastWebsiteFilter.status, "new");
    assert.equal(lastWebsiteFilter.employment, "Salaried");
    assert.equal(lastWebsiteFilter.amount.$gte, 100000);
    assert.equal(lastWebsiteFilter.amount.$lte, 1000000);

    // Dashboard stats & recent enquiries
    const statsRes = await apiGet("/api/dsa/dashboard/stats?period=weekly");
    assert.equal(statsRes.status, 200);
    const recentRes = await apiGet("/api/dsa/dashboard/recent-enquiries?limit=8");
    assert.equal(recentRes.status, 200);

    // Notifications list & mark read
    const notifListRes = await apiGet(
      "/api/dsa/notifications?readStatus=unread&source=website&page=1&limit=15"
    );
    assert.equal(notifListRes.status, 200);
    const notifReadRes = await apiPatch(`/api/dsa/notifications/${IDS.notif1}/read`, {});
    assert.equal(notifReadRes.status, 200);

    // Enquiry detail & patch by ObjectId and by referenceId
    const detailById = await apiGet(`/api/dsa/enquiries/${IDS.enquiry1}?source=website`);
    assert.equal(detailById.status, 200);

    const detailByRef = await apiGet("/api/dsa/enquiries/LF-20261128-A1B2C3D4");
    assert.equal(detailByRef.status, 200);

    const patchRes = await apiPatch(`/api/dsa/enquiries/website/${IDS.enquiry1}`, {
      status: "contacted",
    });
    assert.equal(patchRes.status, 200);
    assert.equal((await patchRes.json()).data.enquiry.status, "contacted");

    // Super Admin valid filter
    const adminsRes = await apiGet(
      "/api/super-admin/admins?role=dsa&status=pending",
      SUPER_TOKEN
    );
    assert.equal(adminsRes.status, 200);
    assert.deepEqual(lastAdminFilter, { role: "dsa", status: "pending" });
  });

  it("rejects malformed ObjectIds and 12-char pseudo-ObjectIds with 400 INVALID_ID", async () => {
    for (const invalidCall of [
      () => apiGet("/api/dsa/enquiries/not-an-id"),
      () => apiGet("/api/dsa/enquiries/abcdefghijkl"), // 12-char trap
      () => apiPatch("/api/dsa/enquiries/website/bad-id", { status: "contacted" }),
      () => apiPatch("/api/dsa/notifications/invalid-notif/read", {}),
      () => apiPatch("/api/dsa/notifications/abcdefghijkl/read", {}),
      () => apiPatch("/api/super-admin/admins/not-valid/status", { status: "active" }, SUPER_TOKEN),
      () => apiPatch("/api/super-admin/admins/abcdefghijkl/status", { status: "active" }, SUPER_TOKEN),
    ]) {
      const res = await invalidCall();
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.equal(body.success, false);
      assert.equal(body.errorCode, "INVALID_ID");
    }
  });

  it("blocks NoSQL operator injection, prototype/unknown query keys, and unexpected array/object query types", async () => {
    const maliciousQueries = [
      "/api/dsa/enquiries/website?status[$ne]=converted",
      "/api/dsa/enquiries/website?employment[$gt]=",
      "/api/dsa/enquiries/website?search[$regex]=.*",
      "/api/dsa/enquiries/website?city[$exists]=true",
      "/api/dsa/enquiries/website?minAmount[$gte]=0",
      "/api/dsa/enquiries/website?$where=1%3D%3D1",
      "/api/dsa/enquiries/website?unknownField=injected",
      "/api/dsa/enquiries/website?status=new&status=closed",
      "/api/dsa/enquiries/website?search=foo&search=bar",
      "/api/dsa/notifications?source[$ne]=website",
      "/api/dsa/notifications?readStatus=read&readStatus=unread",
      "/api/dsa/dashboard/stats?period[$ne]=daily",
      "/api/super-admin/admins?role[$ne]=dsa",
      "/api/super-admin/admins?status=active&status=inactive",
      "/api/super-admin/admins?extraKey=1",
    ];

    for (const path of maliciousQueries) {
      const token = path.startsWith("/api/super-admin") ? SUPER_TOKEN : DSA_TOKEN;
      const res = await apiGet(path, token);
      assert.equal(res.status, 400, `Expected 400 for malicious query: ${path}`);
      const body = await res.json();
      assert.equal(body.success, false);
      assert.equal(body.errorCode, "VALIDATION_ERROR");
      assert.equal(lastWebsiteFilter, null, "DB must never be queried for rejected requests");
    }

    // Body NoSQL operator injection
    const bodyInjectRes = await apiPatch(`/api/dsa/enquiries/${IDS.enquiry1}`, {
      status: { $ne: "new" },
    });
    assert.equal(bodyInjectRes.status, 400);
    assert.equal((await bodyInjectRes.json()).errorCode, "VALIDATION_ERROR");
  });

  it("enforces strict pagination, sort, date, amount range, and string length boundaries", async () => {
    const boundaryCases = [
      "/api/dsa/enquiries/website?page=0",
      "/api/dsa/enquiries/website?page=-1",
      "/api/dsa/enquiries/website?page=1.5",
      "/api/dsa/enquiries/website?page=10001",
      "/api/dsa/enquiries/website?page=abc",
      "/api/dsa/enquiries/website?limit=0",
      "/api/dsa/enquiries/website?limit=-5",
      "/api/dsa/enquiries/website?limit=51",
      "/api/dsa/enquiries/website?limit=999",
      "/api/dsa/enquiries/website?sortBy=passwordHash",
      "/api/dsa/enquiries/website?sortOrder=random",
      "/api/dsa/enquiries/website?minAmount=-10",
      "/api/dsa/enquiries/website?minAmount=abc",
      "/api/dsa/enquiries/website?minAmount=1000000&maxAmount=500000",
      "/api/dsa/enquiries/website?dateFrom=not-a-date",
      "/api/dsa/enquiries/website?dateFrom=2026-12-31&dateTo=2026-01-01",
      `/api/dsa/enquiries/website?search=${"a".repeat(101)}`,
      "/api/dsa/dashboard/stats?period=yearly",
      "/api/dsa/dashboard/recent-enquiries?limit=0",
      "/api/dsa/dashboard/recent-enquiries?limit=26",
      "/api/dsa/notifications?limit=101",
      "/api/dsa/notifications?readStatus=deleted",
      `/api/dsa/enquiries/${IDS.enquiry1}?source=unknown`,
    ];

    for (const path of boundaryCases) {
      const res = await apiGet(path);
      assert.equal(res.status, 400, `Expected 400 for out-of-bounds query: ${path}`);
      const body = await res.json();
      assert.equal(body.errorCode, "VALIDATION_ERROR");
    }
  });

  it("enforces authentication and role-based access control on validated endpoints", async () => {
    // Unauthenticated
    assert.equal((await apiGet("/api/dsa/enquiries/website", "")).status, 401);
    assert.equal((await apiGet("/api/super-admin/admins", "")).status, 401);

    // Wrong role (Super Admin -> DSA, DSA -> Super Admin)
    assert.equal((await apiGet("/api/dsa/enquiries/website", SUPER_TOKEN)).status, 403);
    assert.equal((await apiGet("/api/super-admin/admins", DSA_TOKEN)).status, 403);
  });
});
