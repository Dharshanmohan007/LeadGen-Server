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
const { resetRateLimiterStoresForTest } = await import(
  "../src/middleware/rateLimit.middleware.js"
);
const { default: User } = await import("../src/models/user.model.js");
const { default: Session } = await import("../src/models/session.model.js");
const { default: Enquiry } = await import("../src/models/enquiry.model.js");
const { default: CibilEnquiry } = await import(
  "../src/models/cibilEnquiry.model.js"
);
const { default: BankRejectedEnquiry } = await import(
  "../src/models/bankRejectedEnquiry.model.js"
);
const { default: ManualEnquiry } = await import(
  "../src/models/manualEnquiry.model.js"
);
const { default: DeletedEnquiry } = await import(
  "../src/models/deletedEnquiry.model.js"
);

const IDS = {
  dsa: "507f1f77bcf86cd799439011",
  superAdmin: "507f1f77bcf86cd799439014",
  website1: "507f1f77bcf86cd799439101",
  cibil1: "507f1f77bcf86cd799439102",
  bank1: "507f1f77bcf86cd799439103",
};

const DSA_TOKEN = "manual-deleted-dsa-session-token-12345";
const SUPER_TOKEN = "manual-deleted-super-session-token-12345";

const stores = {
  website: [],
  cibil: [],
  bank_rejected: [],
  manual: [],
  deleted: [],
};

let idCounter = 200;

const matchesQuery = (doc, filter = {}) => {
  for (const [key, expected] of Object.entries(filter)) {
    if (expected === undefined) continue;
    if (key === "$or" && Array.isArray(expected)) {
      if (!expected.some((sub) => matchesQuery(doc, sub))) return false;
      continue;
    }
    if (key === "$and" && Array.isArray(expected)) {
      if (!expected.every((sub) => matchesQuery(doc, sub))) return false;
      continue;
    }

    const actual = doc[key];
    if (expected instanceof RegExp) {
      if (!expected.test(String(actual ?? ""))) return false;
      continue;
    }

    if (
      expected &&
      typeof expected === "object" &&
      !(expected instanceof Date) &&
      !Array.isArray(expected)
    ) {
      if ("$ne" in expected && actual === expected.$ne) return false;
      if ("$in" in expected && !expected.$in.includes(actual)) return false;
      if ("$gte" in expected) {
        const cmpActual =
          expected.$gte instanceof Date ? new Date(actual).getTime() : actual;
        const cmpExpected =
          expected.$gte instanceof Date
            ? expected.$gte.getTime()
            : expected.$gte;
        if (!(cmpActual >= cmpExpected)) return false;
      }
      if ("$lte" in expected) {
        const cmpActual =
          expected.$lte instanceof Date ? new Date(actual).getTime() : actual;
        const cmpExpected =
          expected.$lte instanceof Date
            ? expected.$lte.getTime()
            : expected.$lte;
        if (!(cmpActual <= cmpExpected)) return false;
      }
      continue;
    }

    if (String(actual ?? "") !== String(expected ?? "")) return false;
  }
  return true;
};

const wrapCollectionQuery = (list, filter) => {
  let result = list.filter((doc) => matchesQuery(doc, filter));
  const chain = {
    select() {
      return chain;
    },
    sort(sortSpec = {}) {
      const entries = Object.entries(sortSpec);
      if (entries.length > 0) {
        const [field, dir] = entries[0];
        result = [...result].sort((a, b) => {
          const av = a[field];
          const bv = b[field];
          if (av instanceof Date || bv instanceof Date || field.endsWith("At")) {
            return (new Date(av || 0).getTime() - new Date(bv || 0).getTime()) * dir;
          }
          if (typeof av === "number" && typeof bv === "number") {
            return (av - bv) * dir;
          }
          return String(av ?? "").localeCompare(String(bv ?? "")) * dir;
        });
      }
      return chain;
    },
    skip(n) {
      result = result.slice(n);
      return chain;
    },
    limit(n) {
      result = result.slice(0, n);
      return chain;
    },
    lean() {
      return Promise.resolve(result.map((d) => ({ ...d })));
    },
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return chain;
};

const bindModelStore = (Model, key) => {
  const wrapDoc = (raw) => ({
    ...raw,
    toObject() {
      const { toObject, save, ...plain } = this;
      return { ...plain };
    },
    async save() {
      const arr = stores[key];
      const idx = arr.findIndex((d) => String(d._id) === String(this._id));
      const next = this.toObject();
      next.updatedAt = new Date();
      if (idx >= 0) arr[idx] = next;
      return wrapDoc(next);
    },
  });

  Model.find = (filter = {}) => wrapCollectionQuery(stores[key], filter);
  Model.countDocuments = async (filter = {}) =>
    stores[key].filter((doc) => matchesQuery(doc, filter)).length;
  Model.aggregate = async (pipeline = []) => {
    const matchStage = pipeline.find((s) => s.$match)?.$match || {};
    const matched = stores[key].filter((doc) => matchesQuery(doc, matchStage));
    const counts = new Map();
    for (const doc of matched) {
      counts.set(doc.status, (counts.get(doc.status) || 0) + 1);
    }
    return Array.from(counts.entries()).map(([status, count]) => ({
      _id: status,
      count,
    }));
  };
  Model.findOne = async (filter = {}) => {
    const found = stores[key].find((doc) => matchesQuery(doc, filter));
    return found ? wrapDoc(found) : null;
  };
  Model.create = async (payload) => {
    const arr = stores[key];
    if (
      arr.some(
        (d) =>
          (payload._id && String(d._id) === String(payload._id)) ||
          (payload.referenceId && d.referenceId === payload.referenceId)
      )
    ) {
      const dupErr = new Error("Duplicate key");
      dupErr.code = 11000;
      dupErr.keyPattern = { referenceId: 1 };
      throw dupErr;
    }
    idCounter += 1;
    const now = new Date();
    const record = {
      _id: payload._id || `507f1f77bcf86cd799439${String(idCounter).padStart(3, "0")}`,
      isArchived: false,
      notes: [],
      statusHistory: [],
      ...payload,
      createdAt: payload.createdAt || now,
      updatedAt: now,
    };
    arr.push(record);
    return wrapDoc(record);
  };
  Model.deleteOne = async (filter = {}) => {
    const arr = stores[key];
    const idx = arr.findIndex((doc) => matchesQuery(doc, filter));
    if (idx >= 0) {
      arr.splice(idx, 1);
      return { deletedCount: 1 };
    }
    return { deletedCount: 0 };
  };
};

let server;
let baseUrl;

before(async () => {
  const pwHash = await hashPassword("ValidPass@123");

  const dsaUser = {
    _id: IDS.dsa,
    name: "DSA Operator",
    email: "dsa.manual@example.com",
    mobile: "9876543210",
    city: "Bengaluru",
    companyName: "Muktiva Partner",
    passwordHash: pwHash,
    role: "dsa",
    status: "active",
    approvedAt: new Date(),
    createdAt: new Date(),
    telegram: { isConnected: false, chatId: null },
  };

  const superUser = {
    _id: IDS.superAdmin,
    name: "Super Operator",
    email: "super.manual@example.com",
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
  User.findById = (id) => {
    const user =
      String(id) === IDS.dsa
        ? dsaUser
        : String(id) === IDS.superAdmin
          ? superUser
          : null;
    return {
      select() {
        return this;
      },
      lean() {
        return Promise.resolve(user);
      },
      then(resolve, reject) {
        return Promise.resolve(user).then(resolve, reject);
      },
    };
  };

  bindModelStore(Enquiry, "website");
  bindModelStore(CibilEnquiry, "cibil");
  bindModelStore(BankRejectedEnquiry, "bank_rejected");
  bindModelStore(ManualEnquiry, "manual");
  bindModelStore(DeletedEnquiry, "deleted");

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
  resetRateLimiterStoresForTest();
  stores.website = [
    {
      _id: IDS.website1,
      referenceId: "LF-20261213-WEB00001",
      source: "website",
      name: "Website Lead",
      mobile: "9876543210",
      city: "Bengaluru",
      employment: "Salaried",
      income: 65000,
      company: "Acme Corp",
      experience: "2–5 years",
      amount: 500000,
      emi: 2000,
      purpose: "Personal expenses",
      status: "new",
      isArchived: false,
      notes: [],
      statusHistory: [],
      consent: {
        accepted: true,
        acceptedAt: new Date("2026-12-01T10:00:00Z"),
        policyVersion: "v1.0",
        purpose: "Enquiry",
        recipient: "Partner",
      },
      createdAt: new Date("2026-12-01T10:00:00Z"),
      updatedAt: new Date("2026-12-01T10:00:00Z"),
    },
  ];
  stores.cibil = [
    {
      _id: IDS.cibil1,
      referenceId: "LF-20261213-CIB00001",
      source: "cibil",
      name: "Cibil Lead",
      mobile: "9876543211",
      city: "Pune",
      employment: "Self-employed",
      income: 80000,
      company: "Cibil Traders",
      experience: "Above 5 years",
      amount: 700000,
      emi: 0,
      purpose: "Debt consolidation",
      cibilScore: 710,
      bureauStatus: "verified",
      status: "contacted",
      isArchived: false,
      notes: [],
      statusHistory: [],
      createdAt: new Date("2026-12-02T10:00:00Z"),
      updatedAt: new Date("2026-12-02T10:00:00Z"),
    },
  ];
  stores.bank_rejected = [
    {
      _id: IDS.bank1,
      referenceId: "LF-20261213-BNK00001",
      source: "bank_rejected",
      name: "Bank Rejected Lead",
      mobile: "9876543212",
      city: "Chennai",
      employment: "Salaried",
      income: 55000,
      company: "South Tech",
      experience: "1–2 years",
      amount: 300000,
      emi: 5000,
      purpose: "Medical expenses",
      bankName: "Example Bank",
      rejectionReason: "Low score",
      enquiryDate: new Date("2026-12-03T10:00:00Z"),
      status: "in_progress",
      isArchived: false,
      notes: [],
      statusHistory: [],
      createdAt: new Date("2026-12-03T10:00:00Z"),
      updatedAt: new Date("2026-12-03T10:00:00Z"),
    },
  ];
  stores.manual = [];
  stores.deleted = [];
});

const request = (path, { method = "GET", body, token = DSA_TOKEN, contentType = "application/json" } = {}) => {
  const headers = {
    Origin: "http://localhost:5173",
    ...(token ? { Cookie: `muktiva_session=${token}` } : {}),
  };
  if (body !== undefined && contentType) {
    headers["Content-Type"] = contentType;
  }
  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
};

const VALID_MANUAL_PAYLOAD = {
  name: "Kiran Rao",
  mobile: "9876501234",
  city: "Hyderabad",
  employment: "Salaried",
  income: 75000,
  company: "Hyderabad FinTech",
  experience: "2–5 years",
  amount: 500000,
  emi: 3500,
  purpose: "Home renovation",
  consent: true,
};

describe("Manual Enquiries & Deleted Enquiry Recovery/Permanent Delete APIs", () => {
  it("enforces DSA authentication & RBAC on manual and deleted enquiry endpoints", async () => {
    assert.equal((await request("/api/dsa/enquiries/manual", { token: "" })).status, 401);
    assert.equal((await request("/api/dsa/enquiries/deleted", { token: "" })).status, 401);
    assert.equal(
      (await request("/api/dsa/enquiries/manual", { method: "POST", body: VALID_MANUAL_PAYLOAD, token: SUPER_TOKEN })).status,
      403
    );
    assert.equal(
      (await request(`/api/dsa/enquiries/website/${IDS.website1}`, { method: "DELETE", token: SUPER_TOKEN })).status,
      403
    );
    assert.equal(
      (await request(`/api/dsa/enquiries/deleted/${IDS.website1}/recover`, { method: "POST", token: SUPER_TOKEN })).status,
      403
    );
  });

  it("creates, validates, lists, filters, and aggregates manual enquiries into dashboard stats", async () => {
    // Reject invalid payload (consent false / invalid mobile)
    const invalidRes = await request("/api/dsa/enquiries/manual", {
      method: "POST",
      body: { ...VALID_MANUAL_PAYLOAD, consent: false },
    });
    assert.equal(invalidRes.status, 400);

    // Valid manual creation
    const createRes = await request("/api/dsa/enquiries/manual", {
      method: "POST",
      body: VALID_MANUAL_PAYLOAD,
    });
    assert.equal(createRes.status, 201);
    const createdBody = await createRes.json();
    assert.equal(createdBody.success, true);
    assert.equal(createdBody.data.enquiry.source, "manual");
    assert.equal(createdBody.data.enquiry.name, "Kiran Rao");
    assert.equal(createdBody.data.enquiry.createdByName, "DSA Operator");
    assert.match(createdBody.data.enquiry.referenceId, /^LF-\d{8}-[A-Z0-9]{8}$/);
    assert.equal(stores.manual.length, 1);

    // List & filter manual enquiries
    const listRes = await request(
      "/api/dsa/enquiries/manual?search=Kiran&employment=Salaried&city=Hyderabad&purpose=Home%20renovation&minAmount=100000&maxAmount=1000000"
    );
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.data.items.length, 1);
    assert.equal(listBody.data.summary.totalActive, 1);
    assert.equal(listBody.data.summary.newCount, 1);

    // Dashboard stats & recent enquiries include manual enquiry
    const statsRes = await request("/api/dsa/dashboard/stats?period=daily");
    assert.equal(statsRes.status, 200);
    const statsBody = await statsRes.json();
    assert.equal(statsBody.data.kpis.manualEnquiries, 1);
    assert.equal(statsBody.data.kpis.totalEnquiries, 4);
    assert.ok(
      statsBody.data.sourceDistribution.some(
        (entry) => entry.source === "manual" && entry.count === 1
      )
    );

    const recentRes = await request("/api/dsa/dashboard/recent-enquiries?limit=8");
    const recentBody = await recentRes.json();
    assert.ok(
      recentBody.data.items.some((item) => item.source === "manual" && item.name === "Kiran Rao")
    );
  });

  it("soft-deletes from website, cibil, bank_rejected, and manual tables into deleted enquiries and recovers back accurately", async () => {
    const manualRes = await request("/api/dsa/enquiries/manual", {
      method: "POST",
      body: VALID_MANUAL_PAYLOAD,
    });
    const manualId = (await manualRes.json()).data.enquiry._id;

    // Delete one record from each of the 4 modules (bodyless DELETE requests)
    for (const [sourcePath, id] of [
      ["website", IDS.website1],
      ["cibil", IDS.cibil1],
      ["bank-rejected", IDS.bank1],
      ["manual", manualId],
    ]) {
      const delRes = await request(`/api/dsa/enquiries/${sourcePath}/${id}`, {
        method: "DELETE",
      });
      assert.equal(delRes.status, 200, `Soft delete failed for ${sourcePath}`);
    }

    assert.equal(stores.website.length, 0);
    assert.equal(stores.cibil.length, 0);
    assert.equal(stores.bank_rejected.length, 0);
    assert.equal(stores.manual.length, 0);
    assert.equal(stores.deleted.length, 4);

    // List deleted enquiries & filter by originalSource
    const allDeletedRes = await request("/api/dsa/enquiries/deleted");
    assert.equal(allDeletedRes.status, 200);
    const allDeletedBody = await allDeletedRes.json();
    assert.equal(allDeletedBody.data.items.length, 4);
    assert.equal(allDeletedBody.data.summary.totalDeleted, 4);
    assert.equal(allDeletedBody.data.summary.websiteCount, 1);
    assert.equal(allDeletedBody.data.summary.cibilCount, 1);
    assert.equal(allDeletedBody.data.summary.bankRejectedCount, 1);
    assert.equal(allDeletedBody.data.summary.manualCount, 1);

    const bankDeletedRes = await request(
      "/api/dsa/enquiries/deleted?originalSource=bank_rejected"
    );
    const bankDeletedBody = await bankDeletedRes.json();
    assert.equal(bankDeletedBody.data.items.length, 1);
    assert.equal(bankDeletedBody.data.items[0].bankName, "Example Bank");

    // Recover all 4 back to their original collections (including bodyless POST)
    for (const id of [IDS.website1, IDS.cibil1, IDS.bank1, manualId]) {
      const recRes = await request(`/api/dsa/enquiries/deleted/${id}/recover`, {
        method: "POST",
      });
      assert.equal(recRes.status, 200, `Recover failed for ${id}`);
    }

    assert.equal(stores.deleted.length, 0);
    assert.equal(stores.website.length, 1);
    assert.equal(stores.cibil.length, 1);
    assert.equal(stores.bank_rejected.length, 1);
    assert.equal(stores.manual.length, 1);
    assert.equal(stores.cibil[0].cibilScore, 710);
    assert.equal(stores.bank_rejected[0].bankName, "Example Bank");
    assert.equal(
      new Date(stores.website[0].createdAt).toISOString(),
      "2026-12-01T10:00:00.000Z"
    );
  });

  it("permanently deletes an enquiry from Deleted Enquiries and returns 404 thereafter", async () => {
    const softDelRes = await request(`/api/dsa/enquiries/website/${IDS.website1}`, {
      method: "DELETE",
    });
    assert.equal(softDelRes.status, 200);
    assert.equal(stores.deleted.length, 1);

    const permDelRes = await request(`/api/dsa/enquiries/deleted/${IDS.website1}`, {
      method: "DELETE",
    });
    assert.equal(permDelRes.status, 200);
    assert.equal(stores.deleted.length, 0);
    assert.equal(stores.website.length, 0);

    // Subsequent recover or permanent delete returns 404
    const recoverAfter = await request(
      `/api/dsa/enquiries/deleted/${IDS.website1}/recover`,
      { method: "POST" }
    );
    assert.equal(recoverAfter.status, 404);
  });
});
