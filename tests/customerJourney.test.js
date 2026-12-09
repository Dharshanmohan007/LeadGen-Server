import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";
import mongoose from "mongoose";

process.env.NODE_ENV = "test";
delete process.env.MONGODB_URI;
delete process.env.VERCEL;
process.env.CLIENT_URL = "http://localhost:5173";
process.env.OTP_DEV_MODE = "false";
delete process.env.OTP_PROVIDER;
delete process.env.STORAGE_PROVIDER;
delete process.env.CREDIT_BUREAU_ENABLED;

const { default: app } = await import("../src/app.js");
const { hashSessionToken } = await import("../src/middleware/auth.middleware.js");
const { resetRateLimiterStoresForTest } = await import(
  "../src/middleware/rateLimit.middleware.js"
);
const { default: User } = await import("../src/models/user.model.js");
const { default: Session } = await import("../src/models/session.model.js");
const { default: Customer } = await import("../src/models/customer.model.js");
const { default: OtpVerification } = await import(
  "../src/models/otpVerification.model.js"
);
const { default: ApplicationDraft } = await import(
  "../src/models/applicationDraft.model.js"
);
const { default: Enquiry } = await import("../src/models/enquiry.model.js");
const { default: CibilEnquiry } = await import(
  "../src/models/cibilEnquiry.model.js"
);
const { default: BankRejectedEnquiry } = await import(
  "../src/models/bankRejectedEnquiry.model.js"
);
const { default: DocumentRequest } = await import(
  "../src/models/documentRequest.model.js"
);
const { default: CustomerDocument } = await import(
  "../src/models/customerDocument.model.js"
);
const { default: CustomerNotification } = await import(
  "../src/models/customerNotification.model.js"
);
const { default: AuditLog } = await import("../src/models/auditLog.model.js");
const { default: PortalNotification } = await import(
  "../src/models/portalNotification.model.js"
);
const { default: TelegramGroup } = await import(
  "../src/models/telegramGroup.model.js"
);
const { setSmsSenderForTest } = await import(
  "../src/modules/customer/otp.service.js"
);
const { setStorageProviderForTest } = await import(
  "../src/modules/storage/storage.service.js"
);
const { setCreditBureauAdapterForTest } = await import(
  "../src/modules/credit-bureau/creditBureau.service.js"
);

// In-memory store backing Mongoose operations cleanly in tests
const store = {
  users: [],
  sessions: [],
  customers: [],
  otps: [],
  drafts: [],
  enquiries: [],
  documentRequests: [],
  documents: [],
  notifications: [],
  auditLogs: [],
  sentSms: [],
  deletedStorageKeys: [],
};

const DSA_USER_ID = new mongoose.Types.ObjectId("507f1f77bcf86cd799439051");

const matchesFilter = (doc, filter = {}) => {
  if (!filter || Object.keys(filter).length === 0) return true;
  if (filter.$or) {
    const anyOr = filter.$or.some((sub) => matchesFilter(doc, sub));
    if (!anyOr) return false;
  }
  for (const [k, v] of Object.entries(filter)) {
    if (k === "$or") continue;
    const val = doc[k];
    if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) {
      if (v.$ne !== undefined) {
        if (String(val) === String(v.$ne)) return false;
        continue;
      }
      if (Array.isArray(v.$in)) {
        if (!v.$in.some((item) => String(item) === String(val))) return false;
        continue;
      }
      if (v.$gt !== undefined) {
        if (!(new Date(val) > new Date(v.$gt))) return false;
        continue;
      }
      if (v.$gte !== undefined) {
        if (!(new Date(val) >= new Date(v.$gte))) return false;
        continue;
      }
      if (String(val) !== String(v)) return false;
      continue;
    }
    if (v === null) {
      if (val !== null && val !== undefined) return false;
      continue;
    }
    if (val instanceof mongoose.Types.ObjectId || v instanceof mongoose.Types.ObjectId) {
      if (String(val) !== String(v)) return false;
      continue;
    }
    if (val !== v && String(val) !== String(v)) return false;
  }
  return true;
};

const wrapDoc = (collectionName, data) => {
  if (!data) return null;
  const doc = { ...data };
  if (doc._id === undefined) doc._id = new mongoose.Types.ObjectId();
  if (doc.createdAt === undefined) doc.createdAt = new Date();
  if (doc.updatedAt === undefined) doc.updatedAt = new Date();
  doc.toObject = () => {
    const copy = { ...doc };
    delete copy.toObject;
    delete copy.save;
    return copy;
  };
  doc.save = async () => {
    doc.updatedAt = new Date();
    const arr = store[collectionName];
    const idx = arr.findIndex((item) => String(item._id) === String(doc._id));
    if (idx >= 0) arr[idx] = doc;
    else arr.push(doc);
    return doc;
  };
  return doc;
};

const makeChain = (rowsOrDoc, single = false) => {
  const resolveValue = () => {
    if (single) return rowsOrDoc ? rowsOrDoc : null;
    return Array.isArray(rowsOrDoc) ? rowsOrDoc : [];
  };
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
    limit(n) {
      if (!single && Array.isArray(rowsOrDoc)) rowsOrDoc = rowsOrDoc.slice(0, n);
      return chain;
    },
    lean() {
      const v = resolveValue();
      if (Array.isArray(v)) return Promise.resolve(v.map((d) => (d.toObject ? d.toObject() : d)));
      return Promise.resolve(v && v.toObject ? v.toObject() : v);
    },
    then(res, rej) {
      return Promise.resolve(resolveValue()).then(res, rej);
    },
  };
  return chain;
};

const extractCookie = (setCookieHeader, name) => {
  if (!setCookieHeader) return "";
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const raw of list) {
    const m = String(raw).match(new RegExp(`${name}=([^;]+)`));
    if (m) return `${name}=${m[1]}`;
  }
  return "";
};

describe("MUKTIVA Phase 12 — Customer OTP Auth, Multi-Step Enquiry, CIBIL Boundary & Document Workflow", () => {
  let server;
  let baseUrl;
  let readyStateDescriptor;
  const savedEnv = { ...process.env };
  const orig = {};

  before(async () => {
    readyStateDescriptor = Object.getOwnPropertyDescriptor(
      mongoose.connection,
      "readyState"
    );
    Object.defineProperty(mongoose.connection, "readyState", {
      configurable: true,
      get: () => 1,
    });

    orig.UserFindById = User.findById;
    orig.UserFind = User.find;
    orig.SessionFindOne = Session.findOne;
    orig.SessionCreate = Session.create;
    orig.SessionDeleteOne = Session.deleteOne;
    orig.CustomerFindById = Customer.findById;
    orig.CustomerFindOne = Customer.findOne;
    orig.CustomerCreate = Customer.create;
    orig.OtpFindOne = OtpVerification.findOne;
    orig.OtpCreate = OtpVerification.create;
    orig.DraftFindOne = ApplicationDraft.findOne;
    orig.DraftFindOneAndUpdate = ApplicationDraft.findOneAndUpdate;
    orig.DraftDeleteOne = ApplicationDraft.deleteOne;
    orig.EnquiryFind = Enquiry.find;
    orig.EnquiryFindOne = Enquiry.findOne;
    orig.EnquiryCreate = Enquiry.create;
    orig.CibilFindOne = CibilEnquiry.findOne;
    orig.BankFindOne = BankRejectedEnquiry.findOne;
    orig.ReqFind = DocumentRequest.find;
    orig.ReqFindOne = DocumentRequest.findOne;
    orig.ReqCreate = DocumentRequest.create;
    orig.ReqFindOneAndUpdate = DocumentRequest.findOneAndUpdate;
    orig.DocFind = CustomerDocument.find;
    orig.DocFindOne = CustomerDocument.findOne;
    orig.DocCreate = CustomerDocument.create;
    orig.DocFindOneAndUpdate = CustomerDocument.findOneAndUpdate;
    orig.DocCountDocuments = CustomerDocument.countDocuments;
    orig.DocUpdateOne = CustomerDocument.updateOne;
    orig.DocUpdateMany = CustomerDocument.updateMany;
    orig.NotifFind = CustomerNotification.find;
    orig.NotifCreate = CustomerNotification.create;
    orig.NotifFindOneAndUpdate = CustomerNotification.findOneAndUpdate;
    orig.AuditCreate = AuditLog.create;
    orig.PortalBulkWrite = PortalNotification.bulkWrite;
    orig.TelegramFind = TelegramGroup.find;

    User.findById = (id) =>
      makeChain(store.users.find((u) => String(u._id) === String(id)) || null, true);
    User.find = () => makeChain([], false);

    Session.findOne = (filter) =>
      makeChain(store.sessions.find((s) => matchesFilter(s, filter)) || null, true);
    Session.create = async (data) => {
      const doc = wrapDoc("sessions", data);
      store.sessions.push(doc);
      return doc;
    };
    Session.deleteOne = async (filter) => {
      const idx = store.sessions.findIndex((s) => matchesFilter(s, filter));
      if (idx >= 0) store.sessions.splice(idx, 1);
      return { deletedCount: idx >= 0 ? 1 : 0 };
    };

    Customer.findById = (id) =>
      makeChain(store.customers.find((c) => String(c._id) === String(id)) || null, true);
    Customer.findOne = (filter) =>
      makeChain(store.customers.find((c) => matchesFilter(c, filter)) || null, true);
    Customer.create = async (data) => {
      const doc = wrapDoc("customers", { status: "active", ...data });
      store.customers.push(doc);
      return doc;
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

    ApplicationDraft.findOne = (filter) =>
      makeChain(store.drafts.find((d) => matchesFilter(d, filter)) || null, true);
    ApplicationDraft.findOneAndUpdate = (filter, update) => {
      let existing = store.drafts.find((d) => matchesFilter(d, filter));
      if (!existing) {
        existing = wrapDoc("drafts", { ...filter, ...(update.$set || {}) });
        store.drafts.push(existing);
      } else {
        Object.assign(existing, update.$set || {});
        existing.updatedAt = new Date();
      }
      return makeChain(existing, true);
    };
    ApplicationDraft.deleteOne = async (filter) => {
      const idx = store.drafts.findIndex((d) => matchesFilter(d, filter));
      if (idx >= 0) store.drafts.splice(idx, 1);
      return { deletedCount: idx >= 0 ? 1 : 0 };
    };

    Enquiry.find = (filter) =>
      makeChain(store.enquiries.filter((e) => matchesFilter(e, filter)), false);
    Enquiry.findOne = (filter) =>
      makeChain(store.enquiries.find((e) => matchesFilter(e, filter)) || null, true);
    Enquiry.create = async (data) => {
      if (
        data.idempotencyKey &&
        store.enquiries.some(
          (e) =>
            e.idempotencyKey === data.idempotencyKey &&
            String(e.customerId) === String(data.customerId)
        )
      ) {
        const dup = new Error("Duplicate idempotencyKey");
        dup.code = 11000;
        dup.keyPattern = { idempotencyKey: 1 };
        throw dup;
      }
      const doc = wrapDoc("enquiries", data);
      store.enquiries.push(doc);
      return doc;
    };

    CibilEnquiry.findOne = () => makeChain(null, true);
    BankRejectedEnquiry.findOne = () => makeChain(null, true);

    DocumentRequest.find = (filter) =>
      makeChain(store.documentRequests.filter((r) => matchesFilter(r, filter)), false);
    DocumentRequest.findOne = (filter) =>
      makeChain(
        store.documentRequests.find((r) => matchesFilter(r, filter)) || null,
        true
      );
    DocumentRequest.create = async (data) => {
      const doc = wrapDoc("documentRequests", data);
      store.documentRequests.push(doc);
      return doc;
    };
    DocumentRequest.findOneAndUpdate = (filter, update) => {
      const found = store.documentRequests.find((r) => matchesFilter(r, filter));
      if (!found) return makeChain(null, true);
      Object.assign(found, update.$set || {});
      return makeChain(found, true);
    };

    CustomerDocument.find = (filter) =>
      makeChain(store.documents.filter((d) => matchesFilter(d, filter)), false);
    CustomerDocument.findOne = (filter) => {
      const filtered = store.documents.filter((d) => matchesFilter(d, filter));
      const holder = {
        sort(sortObj) {
          const [field, dir] = Object.entries(sortObj)[0] || ["createdAt", -1];
          filtered.sort((a, b) => (dir >= 0 ? a[field] - b[field] : b[field] - a[field]));
          return holder;
        },
        select() {
          return holder;
        },
        lean() {
          return Promise.resolve(filtered[0] ? filtered[0].toObject() : null);
        },
        then(res, rej) {
          return Promise.resolve(filtered[0] || null).then(res, rej);
        },
      };
      return holder;
    };
    CustomerDocument.create = async (data) => {
      const doc = wrapDoc("documents", data);
      store.documents.push(doc);
      return doc;
    };
    CustomerDocument.countDocuments = async (filter) =>
      store.documents.filter((d) => matchesFilter(d, filter)).length;
    CustomerDocument.updateOne = async (filter, update) => {
      const target = store.documents.find((d) => matchesFilter(d, filter));
      if (target) Object.assign(target, update.$set || {});
      return { modifiedCount: target ? 1 : 0 };
    };
    CustomerDocument.updateMany = async (filter, update) => {
      let modified = 0;
      store.documents.forEach((d) => {
        if (matchesFilter(d, filter)) {
          Object.assign(d, update.$set || {});
          modified += 1;
        }
      });
      return { modifiedCount: modified };
    };
    CustomerDocument.findOneAndUpdate = () => makeChain(null, true);

    CustomerNotification.find = (filter) =>
      makeChain(store.notifications.filter((n) => matchesFilter(n, filter)), false);
    CustomerNotification.create = async (data) => {
      const doc = wrapDoc("notifications", data);
      store.notifications.push(doc);
      return doc;
    };
    CustomerNotification.findOneAndUpdate = (filter, update) => {
      const found = store.notifications.find((n) => matchesFilter(n, filter));
      if (!found) return makeChain(null, true);
      Object.assign(found, update.$set || {});
      return makeChain(found, true);
    };

    AuditLog.create = async (entry) => {
      store.auditLogs.push(entry);
      return entry;
    };
    PortalNotification.bulkWrite = async () => ({ upsertedCount: 0 });
    TelegramGroup.find = () => ({ select: async () => [] });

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
    await resetRateLimiterStoresForTest();
    Object.keys(store).forEach((k) => {
      store[k].length = 0;
    });
    store.users.push(
      wrapDoc("users", {
        _id: DSA_USER_ID,
        name: "Verified DSA Reviewer",
        email: "dsa@muktiva.example",
        role: "dsa",
        status: "active",
      })
    );
    setSmsSenderForTest(null);
    setStorageProviderForTest(null);
    setCreditBureauAdapterForTest(null);
    delete process.env.OTP_PROVIDER;
    delete process.env.OTP_DEV_MODE;
    delete process.env.OTP_DEV_TEST_CODE;
    delete process.env.STORAGE_PROVIDER;
    delete process.env.CREDIT_BUREAU_ENABLED;
  });

  after(async () => {
    setSmsSenderForTest(null);
    setStorageProviderForTest(null);
    setCreditBureauAdapterForTest(null);
    process.env = savedEnv;

    User.findById = orig.UserFindById;
    User.find = orig.UserFind;
    Session.findOne = orig.SessionFindOne;
    Session.create = orig.SessionCreate;
    Session.deleteOne = orig.SessionDeleteOne;
    Customer.findById = orig.CustomerFindById;
    Customer.findOne = orig.CustomerFindOne;
    Customer.create = orig.CustomerCreate;
    OtpVerification.findOne = orig.OtpFindOne;
    OtpVerification.create = orig.OtpCreate;
    ApplicationDraft.findOne = orig.DraftFindOne;
    ApplicationDraft.findOneAndUpdate = orig.DraftFindOneAndUpdate;
    ApplicationDraft.deleteOne = orig.DraftDeleteOne;
    Enquiry.find = orig.EnquiryFind;
    Enquiry.findOne = orig.EnquiryFindOne;
    Enquiry.create = orig.EnquiryCreate;
    CibilEnquiry.findOne = orig.CibilFindOne;
    BankRejectedEnquiry.findOne = orig.BankFindOne;
    DocumentRequest.find = orig.ReqFind;
    DocumentRequest.findOne = orig.ReqFindOne;
    DocumentRequest.create = orig.ReqCreate;
    DocumentRequest.findOneAndUpdate = orig.ReqFindOneAndUpdate;
    CustomerDocument.find = orig.DocFind;
    CustomerDocument.findOne = orig.DocFindOne;
    CustomerDocument.create = orig.DocCreate;
    CustomerDocument.findOneAndUpdate = orig.DocFindOneAndUpdate;
    CustomerDocument.countDocuments = orig.DocCountDocuments;
    CustomerDocument.updateOne = orig.DocUpdateOne;
    CustomerDocument.updateMany = orig.DocUpdateMany;
    CustomerNotification.find = orig.NotifFind;
    CustomerNotification.create = orig.NotifCreate;
    CustomerNotification.findOneAndUpdate = orig.NotifFindOneAndUpdate;
    AuditLog.create = orig.AuditCreate;
    PortalNotification.bulkWrite = orig.PortalBulkWrite;
    TelegramGroup.find = orig.TelegramFind;

    if (readyStateDescriptor) {
      Object.defineProperty(
        mongoose.connection,
        "readyState",
        readyStateDescriptor
      );
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  const reqJson = async (path, { method = "GET", body, cookie } = {}) => {
    const headers = {
      Origin: "http://localhost:5173",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    };
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, headers: res.headers, json };
  };

  const issueCustomerSession = async (mobile = "9876543210") => {
    let capturedOtp = "";
    setSmsSenderForTest(async ({ otp }) => {
      capturedOtp = otp;
      return { delivered: true, provider: "mock_sms" };
    });
    const sendRes = await reqJson("/api/customer/auth/otp/send", {
      method: "POST",
      body: { mobile, purpose: "customer_login" },
    });
    assert.equal(sendRes.status, 200);
    assert.equal(JSON.stringify(sendRes.json).includes(capturedOtp), false);

    const verifyRes = await reqJson("/api/customer/auth/otp/verify", {
      method: "POST",
      body: { mobile, otp: capturedOtp, purpose: "customer_login" },
    });
    assert.equal(verifyRes.status, 200);
    return extractCookie(verifyRes.headers.get("set-cookie"), "muktiva_customer_session");
  };

  const issueDsaSession = async () => {
    const raw = crypto.randomBytes(24).toString("hex");
    await Session.create({
      tokenHash: hashSessionToken(raw),
      userId: DSA_USER_ID,
      customerId: null,
      role: "dsa",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    return `muktiva_session=${raw}`;
  };

  it("1. refuses unconfigured SMS OTP cleanly and enforces resend cooldown, attempt limit, expiry & hashed storage", async () => {
    const unconf = await reqJson("/api/customer/auth/otp/send", {
      method: "POST",
      body: { mobile: "9876543210", purpose: "customer_login" },
    });
    assert.equal(unconf.status, 503);
    assert.equal(unconf.json.errorCode, "OTP_PROVIDER_NOT_CONFIGURED");

    let sentOtp = "";
    setSmsSenderForTest(async ({ otp }) => {
      sentOtp = otp;
      return { delivered: true, provider: "mock_sms" };
    });

    const first = await reqJson("/api/customer/auth/otp/send", {
      method: "POST",
      body: { mobile: "9876543211", purpose: "customer_login" },
    });
    assert.equal(first.status, 200);
    assert.match(sentOtp, /^\d{6}$/);
    assert.notEqual(store.otps[0].otpHash, sentOtp);

    // Resend within cooldown window rejected
    const cooldownRes = await reqJson("/api/customer/auth/otp/send", {
      method: "POST",
      body: { mobile: "9876543211", purpose: "customer_login" },
    });
    assert.equal(cooldownRes.status, 429);
    assert.equal(cooldownRes.json.errorCode, "OTP_RESEND_COOLDOWN");

    // Wrong OTP locks after 5 attempts
    for (let i = 1; i <= 5; i += 1) {
      const bad = await reqJson("/api/customer/auth/otp/verify", {
        method: "POST",
        body: { mobile: "9876543211", otp: "000000", purpose: "customer_login" },
      });
      assert.equal(bad.status, i === 5 ? 429 : 400);
    }

    // Even using the real OTP fails now that challenge is invalidated
    const locked = await reqJson("/api/customer/auth/otp/verify", {
      method: "POST",
      body: { mobile: "9876543211", otp: sentOtp, purpose: "customer_login" },
    });
    assert.equal(locked.status, 400);

    // Expired OTP cannot verify
    const expiredChallenge = await reqJson("/api/customer/auth/otp/send", {
      method: "POST",
      body: { mobile: "9876543212", purpose: "customer_login" },
    });
    assert.equal(expiredChallenge.status, 200);
    store.otps[store.otps.length - 1].expiresAt = new Date(Date.now() - 1000);
    const expiredVerify = await reqJson("/api/customer/auth/otp/verify", {
      method: "POST",
      body: { mobile: "9876543212", otp: sentOtp, purpose: "customer_login" },
    });
    assert.equal(expiredVerify.status, 400);
  });

  it("2. isolates customer session cookies strictly from admin portals and enforces auth boundaries", async () => {
    const unauth = await reqJson("/api/customer/applications");
    assert.equal(unauth.status, 401);

    const customerCookie = await issueCustomerSession("9876543213");
    assert.ok(customerCookie.startsWith("muktiva_customer_session="));

    // Customer cannot access DSA or Super Admin endpoints
    const dsaRes = await reqJson("/api/dsa/enquiries/website", { cookie: customerCookie });
    assert.equal(dsaRes.status, 401);
    const superRes = await reqJson("/api/super-admin/admins", { cookie: customerCookie });
    assert.equal(superRes.status, 401);

    // DSA session cannot access customer portal endpoints
    const dsaCookie = await issueDsaSession();
    const custResWithDsa = await reqJson("/api/customer/applications", {
      cookie: dsaCookie,
    });
    assert.equal(custResWithDsa.status, 401);

    // Logout clears session cleanly
    const logoutRes = await reqJson("/api/customer/auth/logout", {
      method: "POST",
      cookie: customerCookie,
    });
    assert.equal(logoutRes.status, 200);
    const afterLogout = await reqJson("/api/customer/auth/me", {
      cookie: customerCookie,
    });
    assert.equal(afterLogout.status, 401);
  });

  it("3. enforces drafts, separate CIBIL & general consents, PAN masking, honest CIBIL unconfigured state & idempotency", async () => {
    const cookie = await issueCustomerSession("9876543214");

    // Draft strictly blocks raw PAN fields
    const badDraft = await reqJson("/api/customer/draft", {
      method: "PUT",
      cookie,
      body: { currentStep: 3, draftData: { name: "Asha", pan: "ABCDE1234F" } },
    });
    assert.equal(badDraft.status, 400);

    const savedDraft = await reqJson("/api/customer/draft", {
      method: "PUT",
      cookie,
      body: {
        currentStep: 3,
        draftData: { name: "Asha Nair", city: "Kochi", pincode: "682001" },
      },
    });
    assert.equal(savedDraft.status, 200);

    const basePayload = {
      name: "Asha Nair",
      email: "asha@example.com",
      city: "Kochi",
      pincode: "682001",
      productType: "Personal Loan",
      purpose: "Medical expenses",
      employment: "Salaried",
      company: "Kochi Tech Pvt Ltd",
      workLocation: "Kochi",
      experience: "2–5 years",
      income: 75000,
      emi: 5000,
      amount: 400000,
      hasActiveCreditCards: "Yes",
      existingLoanTypes: ["Credit card"],
      cibilConsent: true,
      pan: "ABCDE1234F",
      consent: true,
      idempotencyKey: "cust_idem_key_0001",
    };

    // Missing separate CIBIL consent rejected
    const noBureau = await reqJson("/api/customer/enquiries", {
      method: "POST",
      cookie,
      body: { ...basePayload, cibilConsent: false },
    });
    assert.equal(noBureau.status, 400);

    const submitRes = await reqJson("/api/customer/enquiries", {
      method: "POST",
      cookie,
      body: basePayload,
    });
    assert.equal(submitRes.status, 201);
    assert.equal(submitRes.json.data.cibilStatus, "CIBIL_INTEGRATION_NOT_CONFIGURED");
    assert.equal(submitRes.json.data.panMasked, "ABXXXXXX4F");
    assert.equal(JSON.stringify(submitRes.json).includes("ABCDE1234F"), false);

    // Persisted record has NO raw PAN and zero PAN leaked to audit logs
    assert.equal(store.enquiries[0].panMasked, "ABXXXXXX4F");
    assert.equal(store.enquiries[0].pan, undefined);
    assert.equal(
      JSON.stringify(store.auditLogs).includes("ABCDE1234F"),
      false
    );

    // Duplicate idempotencyKey deduplicates safely
    const dupRes = await reqJson("/api/customer/enquiries", {
      method: "POST",
      cookie,
      body: basePayload,
    });
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.json.data.deduplicated, true);
    assert.equal(store.enquiries.length, 1);
  });

  it("4. gates Document Centre to post-review admin requests, validates magic bytes/malware, isolates customer ownership, & supports versioned re-upload", async () => {
    const customerACookie = await issueCustomerSession("9876543215");
    const customerBCookie = await issueCustomerSession("9876543216");
    const dsaCookie = await issueDsaSession();

    const submitRes = await reqJson("/api/customer/enquiries", {
      method: "POST",
      cookie: customerACookie,
      body: {
        name: "Karthik Rao",
        email: "karthik@example.com",
        city: "Bengaluru",
        pincode: "560001",
        productType: "Personal Loan",
        purpose: "Home renovation",
        employment: "Salaried",
        company: "BLR Digital",
        workLocation: "Bengaluru",
        income: 85000,
        emi: 0,
        amount: 500000,
        cibilConsent: true,
        pan: "FGHIJ5678K",
        consent: true,
      },
    });
    assert.equal(submitRes.status, 201);
    const refId = submitRes.json.data.referenceId;

    // Document Centre disabled before admin request
    const detailBefore = await reqJson(`/api/customer/applications/${refId}`, {
      cookie: customerACookie,
    });
    assert.equal(detailBefore.status, 200);
    assert.equal(detailBefore.json.data.documentCentre.enabled, false);

    // Customer cannot request documents on admin endpoint
    const custAdminAttempt = await reqJson(
      `/api/dsa/enquiries/${refId}/document-requests`,
      {
        method: "POST",
        cookie: customerACookie,
        body: { documentType: "salary_slips" },
      }
    );
    assert.equal(custAdminAttempt.status, 401);

    // Admin requests Salary Slips
    const reqCreate = await reqJson(`/api/dsa/enquiries/${refId}/document-requests`, {
      method: "POST",
      cookie: dsaCookie,
      body: {
        documentType: "salary_slips",
        instructions: "Last 3 months PDF salary slips",
      },
    });
    assert.equal(reqCreate.status, 201);
    const requestId = reqCreate.json.data.request.id;
    assert.equal(store.enquiries[0].status, "documents_requested");

    // Ownership isolation: Customer B cannot view Customer A's application
    const bViewA = await reqJson(`/api/customer/applications/${refId}`, {
      cookie: customerBCookie,
    });
    assert.equal(bViewA.status, 403);
    assert.equal(bViewA.json.errorCode, "FORBIDDEN_OWNERSHIP");

    // Storage unconfigured fails loudly
    const checksum = crypto.createHash("sha256").update("pdf-bytes").digest("hex");
    const noStorage = await reqJson(
      `/api/customer/applications/${refId}/documents/upload-init`,
      {
        method: "POST",
        cookie: customerACookie,
        body: {
          requestId,
          filename: "payslips.pdf",
          mimeType: "application/pdf",
          size: 1024,
          checksum,
          magicBytesHex: "255044462d",
        },
      }
    );
    assert.equal(noStorage.status, 503);
    assert.equal(noStorage.json.errorCode, "STORAGE_NOT_CONFIGURED");

    // Configure mock private storage provider
    let nextScanVerdict = "clean";
    setStorageProviderForTest({
      providerName: "mock_r2_private",
      async createSignedUploadTarget({ storageKey, mimeType }) {
        return {
          provider: "mock_r2_private",
          uploadUrl: `https://mock-private-bucket.example.com/upload?k=${encodeURIComponent(storageKey)}`,
          method: "PUT",
          expiresInSeconds: 180,
          requiredHeaders: { "Content-Type": mimeType },
        };
      },
      async verifyUploadedObject() {
        return { exists: true, storedSize: 1024, signatureVerified: true };
      },
      async scanObject() {
        return { status: nextScanVerdict, provider: "mock_av" };
      },
      async createSignedDownloadUrl({ storageKey }) {
        return {
          downloadUrl: `https://mock-private-bucket.example.com/get?k=${encodeURIComponent(storageKey)}`,
          expiresInSeconds: 120,
        };
      },
      async deleteObject({ storageKey }) {
        store.deletedStorageKeys.push(storageKey);
        return true;
      },
    });

    // Reject spoofed EXE magic bytes masquerading as PDF
    const badMagic = await reqJson(
      `/api/customer/applications/${refId}/documents/upload-init`,
      {
        method: "POST",
        cookie: customerACookie,
        body: {
          requestId,
          filename: "trojan.pdf",
          mimeType: "application/pdf",
          size: 1024,
          checksum,
          magicBytesHex: "4d5a9000",
        },
      }
    );
    assert.equal(badMagic.status, 400);
    assert.equal(badMagic.json.errorCode, "INVALID_FILE_SIGNATURE");

    // Malware-infected upload gets rejected and deleted
    nextScanVerdict = "infected";
    const infInit = await reqJson(
      `/api/customer/applications/${refId}/documents/upload-init`,
      {
        method: "POST",
        cookie: customerACookie,
        body: {
          requestId,
          filename: "infected.pdf",
          mimeType: "application/pdf",
          size: 1024,
          checksum,
          magicBytesHex: "255044462d",
        },
      }
    );
    assert.equal(infInit.status, 201);
    const infComplete = await reqJson(
      `/api/customer/applications/${refId}/documents/${infInit.json.data.documentId}/complete`,
      { method: "POST", cookie: customerACookie }
    );
    assert.equal(infComplete.status, 400);
    assert.equal(infComplete.json.errorCode, "MALWARE_DETECTED");
    assert.equal(store.deletedStorageKeys.length, 1);

    // Clean v1 upload succeeds without exposing storageKey in API responses
    nextScanVerdict = "clean";
    const cleanInit = await reqJson(
      `/api/customer/applications/${refId}/documents/upload-init`,
      {
        method: "POST",
        cookie: customerACookie,
        body: {
          requestId,
          filename: "salary-slips-v1.pdf",
          mimeType: "application/pdf",
          size: 1024,
          checksum,
          magicBytesHex: "255044462d",
        },
      }
    );
    assert.equal(cleanInit.status, 201);
    const docIdV1 = cleanInit.json.data.documentId;

    const cleanComplete = await reqJson(
      `/api/customer/applications/${refId}/documents/${docIdV1}/complete`,
      { method: "POST", cookie: customerACookie }
    );
    assert.equal(cleanComplete.status, 200);
    assert.equal(cleanComplete.json.data.document.version, 2);
    assert.equal(cleanComplete.json.data.document.storageKey, undefined);

    // Admin requests re-upload with reason
    const reuploadReview = await reqJson(
      `/api/dsa/enquiries/${refId}/document-requests/${requestId}/review`,
      {
        method: "PATCH",
        cookie: dsaCookie,
        body: {
          action: "reupload_required",
          rejectionReason: "Month 3 slip is cropped; please upload clear PDF.",
        },
      }
    );
    assert.equal(reuploadReview.status, 200);
    assert.equal(store.enquiries[0].status, "reupload_required");

    // Customer uploads replacement (v3) and completes
    const v3Init = await reqJson(
      `/api/customer/applications/${refId}/documents/upload-init`,
      {
        method: "POST",
        cookie: customerACookie,
        body: {
          requestId,
          filename: "salary-slips-clear.pdf",
          mimeType: "application/pdf",
          size: 1024,
          checksum,
          magicBytesHex: "255044462d",
        },
      }
    );
    assert.equal(v3Init.status, 201);
    assert.equal(v3Init.json.data.version, 3);
    const docIdV3 = v3Init.json.data.documentId;
    await reqJson(
      `/api/customer/applications/${refId}/documents/${docIdV3}/complete`,
      { method: "POST", cookie: customerACookie }
    );

    // Admin signs short-lived download URL and marks accepted -> documents_verified
    const dlUrlRes = await reqJson(
      `/api/dsa/enquiries/${refId}/documents/${docIdV3}/download-url`,
      { cookie: dsaCookie }
    );
    assert.equal(dlUrlRes.status, 200);
    assert.ok(dlUrlRes.json.data.downloadUrl.startsWith("https://"));

    const acceptRes = await reqJson(
      `/api/dsa/enquiries/${refId}/document-requests/${requestId}/review`,
      {
        method: "PATCH",
        cookie: dsaCookie,
        body: { action: "accept" },
      }
    );
    assert.equal(acceptRes.status, 200);
    assert.equal(store.enquiries[0].status, "documents_verified");
    assert.ok(store.auditLogs.some((a) => a.eventType === "document.viewed"));
    assert.ok(
      store.auditLogs.some(
        (a) =>
          a.eventType === "document.reviewed" &&
          a.metadata?.reviewStatus === "accepted"
      )
    );
    assert.ok(
      store.notifications.some((n) => n.eventType === "document_accepted")
    );
  });
});
