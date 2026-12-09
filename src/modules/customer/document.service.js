import { isEnquiryIdentifier, isStrictObjectId } from "../../middleware/validate.middleware.js";
import Customer from "../../models/customer.model.js";
import CustomerDocument, {
  MAX_DOCUMENT_SIZE_BYTES,
} from "../../models/customerDocument.model.js";
import CustomerNotification from "../../models/customerNotification.model.js";
import DocumentRequest, {
  DOCUMENT_TYPE_LABELS,
} from "../../models/documentRequest.model.js";
import Enquiry from "../../models/enquiry.model.js";
import CibilEnquiry from "../../models/cibilEnquiry.model.js";
import BankRejectedEnquiry from "../../models/bankRejectedEnquiry.model.js";
import { recordAuditEvent } from "../audit/audit.service.js";
import {
  buildRandomObjectKey,
  createSignedDownloadUrl,
  createSignedUploadTarget,
  deleteStoredObject,
  getStorageConfigurationStatus,
  sanitizeOriginalFilename,
  scanUploadedObject,
  verifyHexHeaderMatchesMime,
  verifyUploadedObjectInStorage,
} from "../storage/storage.service.js";
import { notifyCustomerApplicationEvent } from "./customerNotification.service.js";

const SOURCE_MODEL_MAP = {
  website: Enquiry,
  cibil: CibilEnquiry,
  bank_rejected: BankRejectedEnquiry,
};

const CUSTOMER_STAGE_ORDER = [
  { key: "new", label: "Enquiry received", statuses: ["new"] },
  {
    key: "initial_review",
    label: "Initial review",
    statuses: ["initial_review", "contacted", "in_progress", "follow_up_required", "qualified"],
  },
  {
    key: "documents_requested",
    label: "Documents requested",
    statuses: ["documents_requested", "reupload_required"],
  },
  {
    key: "document_verification",
    label: "Document verification",
    statuses: ["documents_submitted", "documents_under_review", "documents_verified"],
  },
  {
    key: "lender_assessment",
    label: "Lender assessment",
    statuses: ["referred_to_lender"],
  },
  {
    key: "final_decision",
    label: "Final decision by lender",
    statuses: ["converted", "rejected", "closed"],
  },
];

const sanitizeDocumentForClient = (doc) => {
  if (!doc) return null;
  const plain = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  // Never leak storageKey to clients
  delete plain.storageKey;
  return {
    id: String(plain._id),
    requestId: String(plain.requestId),
    documentType: plain.documentType,
    originalFilename: plain.originalFilename,
    mimeType: plain.mimeType,
    size: plain.size,
    checksum: plain.checksum,
    version: plain.version,
    signatureVerified: Boolean(plain.signatureVerified),
    malwareScanStatus: plain.malwareScanStatus,
    uploadStatus: plain.uploadStatus,
    reviewStatus: plain.reviewStatus,
    rejectionReason: plain.rejectionReason || "",
    uploadedAt: plain.uploadedAt || null,
    reviewedAt: plain.reviewedAt || null,
    createdAt: plain.createdAt,
  };
};

const sanitizeDocumentRequestForClient = (reqDoc, docByIdMap = new Map()) => {
  const plain =
    typeof reqDoc.toObject === "function" ? reqDoc.toObject() : { ...reqDoc };
  const activeDoc = plain.activeDocumentId
    ? docByIdMap.get(String(plain.activeDocumentId)) || null
    : null;

  return {
    id: String(plain._id),
    enquiryId: String(plain.enquiryId),
    referenceId: plain.referenceId,
    documentType: plain.documentType,
    label: plain.label,
    instructions: plain.instructions || "",
    dueDate: plain.dueDate || null,
    isMandatory: Boolean(plain.isMandatory),
    status: plain.status,
    rejectionReason: plain.rejectionReason || "",
    reviewedAt: plain.reviewedAt || null,
    createdAt: plain.createdAt,
    updatedAt: plain.updatedAt,
    activeDocument: activeDoc ? sanitizeDocumentForClient(activeDoc) : null,
  };
};

const findOwnedEnquiryOrThrow = async (customer, enquiryIdentifier) => {
  if (!customer?._id || !customer.mobileVerifiedAt) {
    const err = new Error("Verified customer authentication required.");
    err.statusCode = 401;
    err.errorCode = "AUTH_REQUIRED";
    throw err;
  }
  if (!isEnquiryIdentifier(enquiryIdentifier)) {
    const err = new Error("Invalid application reference format.");
    err.statusCode = 400;
    err.errorCode = "INVALID_ID";
    throw err;
  }

  const filter = isStrictObjectId(enquiryIdentifier)
    ? { _id: enquiryIdentifier }
    : { referenceId: enquiryIdentifier };

  const enquiry = await Enquiry.findOne(filter);
  if (!enquiry) {
    const notFound = new Error("Application not found.");
    notFound.statusCode = 404;
    notFound.errorCode = "NOT_FOUND";
    throw notFound;
  }

  const ownsByCustomerId =
    enquiry.customerId && String(enquiry.customerId) === String(customer._id);
  const ownsByVerifiedMobile =
    enquiry.mobile &&
    customer.mobile &&
    enquiry.mobile === customer.mobile;

  if (!ownsByCustomerId && !ownsByVerifiedMobile) {
    const forbidden = new Error(
      "You do not have permission to access this application."
    );
    forbidden.statusCode = 403;
    forbidden.errorCode = "FORBIDDEN_OWNERSHIP";
    throw forbidden;
  }

  // Safely link legacy/matching verified-mobile enquiry to customerId once verified
  if (!enquiry.customerId && ownsByVerifiedMobile) {
    enquiry.customerId = customer._id;
    await enquiry.save?.().catch(() => {});
  }

  return enquiry;
};

const buildTruthfulTrackingTimeline = (enquiry) => {
  const currentStatus = enquiry.status || "new";
  const stageIdxByStatus = {
    new: 0,
    initial_review: 1,
    contacted: 1,
    in_progress: 1,
    follow_up_required: 1,
    qualified: 1,
    documents_requested: 2,
    reupload_required: 2,
    documents_submitted: 3,
    documents_under_review: 3,
    documents_verified: 3,
    referred_to_lender: 4,
    converted: 5,
    rejected: 5,
    closed: 5,
  };

  const activeIndex = stageIdxByStatus[currentStatus] ?? 0;

  return CUSTOMER_STAGE_ORDER.map((stage, idx) => {
    let state = "pending";
    if (idx < activeIndex) {
      state = "completed";
    } else if (idx === activeIndex) {
      if (currentStatus === "rejected" || currentStatus === "closed") {
        state = currentStatus;
      } else if (idx === 0 && currentStatus === "new") {
        state = "completed";
      } else {
        state = "current";
      }
    }

    return {
      key: stage.key,
      label: stage.label,
      state,
    };
  });
};

export const listCustomerApplications = async (customer) => {
  const filter = {
    $or: [
      { customerId: customer._id },
      { mobile: customer.mobile },
    ],
    isArchived: { $ne: true },
  };

  const enquiries = await Enquiry.find(filter)
    .sort({ createdAt: -1 })
    .select(
      "_id referenceId productType amount status cibilStatus panMasked city purpose createdAt updatedAt"
    )
    .lean();

  const enquiryIds = enquiries.map((e) => e._id);
  const requests = enquiryIds.length
    ? await DocumentRequest.find({ enquiryId: { $in: enquiryIds } })
        .select("enquiryId status")
        .lean()
    : [];

  const countsByEnquiry = new Map();
  for (const reqDoc of requests) {
    const key = String(reqDoc.enquiryId);
    const current = countsByEnquiry.get(key) || {
      totalRequested: 0,
      actionRequired: 0,
    };
    current.totalRequested += 1;
    if (["requested", "reupload_required"].includes(reqDoc.status)) {
      current.actionRequired += 1;
    }
    countsByEnquiry.set(key, current);
  }

  return enquiries.map((enq) => {
    const docStats = countsByEnquiry.get(String(enq._id)) || {
      totalRequested: 0,
      actionRequired: 0,
    };
    return {
      id: String(enq._id),
      referenceId: enq.referenceId,
      productType: enq.productType || "Personal Loan",
      purpose: enq.purpose || "Personal expenses",
      amount: enq.amount,
      city: enq.city,
      status: enq.status,
      cibilStatus: enq.cibilStatus || "CIBIL_INTEGRATION_NOT_CONFIGURED",
      panMasked: enq.panMasked || "",
      documentRequestsCount: docStats.totalRequested,
      documentsActionRequired: docStats.actionRequired,
      createdAt: enq.createdAt,
      updatedAt: enq.updatedAt,
    };
  });
};

export const getCustomerApplicationDetail = async ({
  customer,
  enquiryIdentifier,
}) => {
  const enquiry = await findOwnedEnquiryOrThrow(customer, enquiryIdentifier);
  const [requests, docs, notifications] = await Promise.all([
    DocumentRequest.find({ enquiryId: enquiry._id })
      .sort({ createdAt: 1 })
      .lean(),
    CustomerDocument.find({ enquiryId: enquiry._id })
      .sort({ createdAt: -1 })
      .lean(),
    CustomerNotification.find({
      enquiryId: enquiry._id,
      customerId: customer._id,
    })
      .sort({ createdAt: -1 })
      .limit(25)
      .lean(),
  ]);

  const docById = new Map(docs.map((d) => [String(d._id), d]));
  const storageStatus = getStorageConfigurationStatus();

  return {
    application: {
      id: String(enquiry._id),
      referenceId: enquiry.referenceId,
      productType: enquiry.productType || "Personal Loan",
      purpose: enquiry.purpose,
      name: enquiry.name,
      email: enquiry.email || "",
      city: enquiry.city,
      pincode: enquiry.pincode || "",
      employment: enquiry.employment,
      company: enquiry.company,
      workLocation: enquiry.workLocation || "",
      income: enquiry.income,
      emi: enquiry.emi,
      amount: enquiry.amount,
      status: enquiry.status,
      cibilStatus: enquiry.cibilStatus || "CIBIL_INTEGRATION_NOT_CONFIGURED",
      panMasked: enquiry.panMasked || "",
      createdAt: enquiry.createdAt,
      updatedAt: enquiry.updatedAt,
    },
    timeline: buildTruthfulTrackingTimeline(enquiry),
    statusHistory: (enquiry.statusHistory || []).map((entry) => ({
      fromStatus: entry.fromStatus,
      toStatus: entry.toStatus,
      changedAt: entry.changedAt,
      note: entry.note || "",
    })),
    documentCentre: {
      enabled: requests.length > 0,
      storageConfigured: storageStatus.configured,
      requests: requests.map((r) => sanitizeDocumentRequestForClient(r, docById)),
    },
    notifications: notifications.map((n) => ({
      id: String(n._id),
      eventType: n.eventType,
      title: n.title,
      message: n.message,
      isRead: Boolean(n.isRead),
      createdAt: n.createdAt,
    })),
  };
};

export const initiateCustomerDocumentUpload = async ({
  customer,
  enquiryIdentifier,
  payload,
  requestContext = {},
}) => {
  const enquiry = await findOwnedEnquiryOrThrow(customer, enquiryIdentifier);
  const docRequest = await DocumentRequest.findOne({
    _id: payload.requestId,
    enquiryId: enquiry._id,
  });

  if (!docRequest) {
    const err = new Error(
      "Document request not found or not authorized for this application."
    );
    err.statusCode = 404;
    err.errorCode = "DOCUMENT_REQUEST_NOT_FOUND";
    throw err;
  }

  if (!["requested", "reupload_required"].includes(docRequest.status)) {
    const stateErr = new Error(
      "Uploads are currently only allowed when a document is requested or requires re-upload."
    );
    stateErr.statusCode = 400;
    stateErr.errorCode = "UPLOAD_NOT_PERMITTED_FOR_STATUS";
    throw stateErr;
  }

  if (
    payload.magicBytesHex &&
    !verifyHexHeaderMatchesMime(payload.magicBytesHex, payload.mimeType)
  ) {
    const sigErr = new Error(
      "File content signature does not match the declared file type (PDF, JPEG, or PNG)."
    );
    sigErr.statusCode = 400;
    sigErr.errorCode = "INVALID_FILE_SIGNATURE";
    throw sigErr;
  }

  const latestExistingDoc = await CustomerDocument.findOne({
    requestId: docRequest._id,
  })
    .sort({ version: -1 })
    .select("version")
    .lean();

  const nextVersion = Number(latestExistingDoc?.version || 0) + 1;
  const storageKey = buildRandomObjectKey({
    enquiryId: enquiry._id,
    requestId: docRequest._id,
    version: nextVersion,
    mimeType: payload.mimeType,
  });

  const signedTarget = await createSignedUploadTarget({
    storageKey,
    mimeType: payload.mimeType,
    size: payload.size,
    checksum: payload.checksum.toLowerCase(),
  });

  const createdDoc = await CustomerDocument.create({
    enquiryId: enquiry._id,
    requestId: docRequest._id,
    customerId: customer._id,
    documentType: docRequest.documentType,
    storageProvider: signedTarget.provider || "s3_compatible",
    storageKey,
    originalFilename: sanitizeOriginalFilename(payload.filename),
    mimeType: payload.mimeType,
    size: payload.size,
    checksum: payload.checksum.toLowerCase(),
    version: nextVersion,
    signatureVerified: Boolean(payload.magicBytesHex),
    uploadStatus: "initiated",
    reviewStatus: "pending_upload",
    requestedBy: docRequest.requestedBy,
  });

  await recordAuditEvent({
    eventType: "document.upload_initiated",
    category: "document",
    actorUserId: customer._id,
    actorRole: "customer",
    targetUserId: customer._id,
    action: "document_upload_initiated",
    outcome: "success",
    requestContext,
    metadata: {
      referenceId: enquiry.referenceId,
      documentType: docRequest.documentType,
      version: nextVersion,
      mimeType: payload.mimeType,
      size: payload.size,
    },
  });

  return {
    documentId: String(createdDoc._id),
    version: nextVersion,
    uploadUrl: signedTarget.uploadUrl,
    method: signedTarget.method || "PUT",
    expiresInSeconds: signedTarget.expiresInSeconds,
    requiredHeaders: signedTarget.requiredHeaders || {
      "Content-Type": payload.mimeType,
    },
  };
};

export const completeCustomerDocumentUpload = async ({
  customer,
  enquiryIdentifier,
  documentId,
  requestContext = {},
}) => {
  const enquiry = await findOwnedEnquiryOrThrow(customer, enquiryIdentifier);
  const docRecord = await CustomerDocument.findOne({
    _id: documentId,
    enquiryId: enquiry._id,
    customerId: customer._id,
  }).select("+storageKey");

  if (!docRecord) {
    const err = new Error("Pending document upload record not found.");
    err.statusCode = 404;
    err.errorCode = "DOCUMENT_NOT_FOUND";
    throw err;
  }

  if (docRecord.uploadStatus !== "initiated") {
    const dupErr = new Error("This document upload has already been finalized.");
    dupErr.statusCode = 400;
    dupErr.errorCode = "UPLOAD_ALREADY_COMPLETED";
    throw dupErr;
  }

  const verified = await verifyUploadedObjectInStorage({
    storageKey: docRecord.storageKey,
    expectedMimeType: docRecord.mimeType,
    maxSizeBytes: MAX_DOCUMENT_SIZE_BYTES,
  });

  if (!verified.signatureVerified) {
    docRecord.uploadStatus = "failed";
    docRecord.signatureVerified = false;
    await docRecord.save();
    await deleteStoredObject({ storageKey: docRecord.storageKey }).catch(
      () => {}
    );
    const sigErr = new Error(
      "Uploaded file failed content signature inspection and was rejected."
    );
    sigErr.statusCode = 400;
    sigErr.errorCode = "INVALID_FILE_SIGNATURE";
    throw sigErr;
  }

  const scan = await scanUploadedObject({
    storageKey: docRecord.storageKey,
    mimeType: docRecord.mimeType,
    size: docRecord.size,
  });

  if (scan.status === "infected") {
    docRecord.uploadStatus = "failed";
    docRecord.malwareScanStatus = "infected";
    docRecord.reviewStatus = "rejected";
    docRecord.rejectionReason = "Blocked by automated security scan.";
    await docRecord.save();
    await deleteStoredObject({ storageKey: docRecord.storageKey }).catch(
      () => {}
    );
    const infErr = new Error(
      "Uploaded file failed security screening and was rejected."
    );
    infErr.statusCode = 400;
    infErr.errorCode = "MALWARE_DETECTED";
    throw infErr;
  }

  const now = new Date();
  await CustomerDocument.updateMany(
    {
      requestId: docRecord.requestId,
      _id: { $ne: docRecord._id },
      uploadStatus: "uploaded",
    },
    { $set: { uploadStatus: "superseded" } }
  );

  docRecord.signatureVerified = true;
  docRecord.malwareScanStatus = scan.status;
  docRecord.uploadStatus = "uploaded";
  docRecord.reviewStatus = "under_review";
  docRecord.uploadedAt = now;
  await docRecord.save();

  const updatedReq = await DocumentRequest.findOneAndUpdate(
    { _id: docRecord.requestId },
    {
      $set: {
        activeDocumentId: docRecord._id,
        status: "under_review",
        rejectionReason: "",
      },
    },
    { new: true }
  );

  if (
    ["new", "initial_review", "contacted", "qualified", "documents_requested", "reupload_required", "documents_submitted"].includes(
      enquiry.status
    )
  ) {
    enquiry.statusHistory.push({
      fromStatus: enquiry.status,
      toStatus: "documents_submitted",
      changedBy: customer._id,
      changedByName: "Customer (OTP Verified)",
      note: `Uploaded ${DOCUMENT_TYPE_LABELS[docRecord.documentType] || docRecord.documentType} (v${docRecord.version}).`,
      changedAt: now,
    });
    enquiry.status = "documents_submitted";
    await enquiry.save();
  }

  await recordAuditEvent({
    eventType: "document.uploaded",
    category: "document",
    actorUserId: customer._id,
    actorRole: "customer",
    targetUserId: customer._id,
    action: "document_uploaded",
    outcome: "success",
    requestContext,
    metadata: {
      referenceId: enquiry.referenceId,
      documentType: docRecord.documentType,
      version: docRecord.version,
      reviewStatus: "under_review",
    },
  });

  await notifyCustomerApplicationEvent({
    customerId: customer._id,
    enquiryId: enquiry._id,
    referenceId: enquiry.referenceId,
    eventType: "document_uploaded",
    title: "Document received for review",
    message: `${updatedReq?.label || docRecord.documentType} (v${docRecord.version}) was uploaded safely and queued for review.`,
    requestId: requestContext?.requestId || null,
  });

  return {
    document: sanitizeDocumentForClient(docRecord),
    enquiryStatus: enquiry.status,
  };
};

export const getCustomerDocumentDownloadLink = async ({
  customer,
  enquiryIdentifier,
  documentId,
  requestContext = {},
}) => {
  const enquiry = await findOwnedEnquiryOrThrow(customer, enquiryIdentifier);
  const docRecord = await CustomerDocument.findOne({
    _id: documentId,
    enquiryId: enquiry._id,
    customerId: customer._id,
  }).select("+storageKey");

  if (!docRecord || docRecord.uploadStatus !== "uploaded") {
    const err = new Error("Document not available for download.");
    err.statusCode = 404;
    err.errorCode = "DOCUMENT_NOT_FOUND";
    throw err;
  }

  if (docRecord.malwareScanStatus === "infected") {
    const blocked = new Error("Document cannot be downloaded due to security scan flag.");
    blocked.statusCode = 403;
    blocked.errorCode = "INFECTED_FILE_BLOCKED";
    throw blocked;
  }

  const link = await createSignedDownloadUrl({
    storageKey: docRecord.storageKey,
  });

  await recordAuditEvent({
    eventType: "document.viewed",
    category: "document",
    actorUserId: customer._id,
    actorRole: "customer",
    targetUserId: customer._id,
    action: "customer_document_download_url",
    outcome: "success",
    requestContext,
    metadata: {
      referenceId: enquiry.referenceId,
      documentType: docRecord.documentType,
      version: docRecord.version,
    },
  });

  return link;
};

const findAdminEnquiryOrThrow = async ({ id, source }) => {
  if (!isEnquiryIdentifier(id)) {
    const err = new Error("Invalid enquiry identifier format.");
    err.statusCode = 400;
    err.errorCode = "INVALID_ID";
    throw err;
  }
  const candidates =
    source && SOURCE_MODEL_MAP[source] ? [source] : ["website", "cibil", "bank_rejected"];
  const query = isStrictObjectId(id) ? { _id: id } : { referenceId: id };

  for (const s of candidates) {
    const Model = SOURCE_MODEL_MAP[s];
    const doc = await Model.findOne(query);
    if (doc) return { doc, source: s };
  }
  const err = new Error("Enquiry record not found.");
  err.statusCode = 404;
  err.errorCode = "NOT_FOUND";
  throw err;
};

export const listDocumentRequestsByAdmin = async ({ id, source }) => {
  const { doc: enquiry } = await findAdminEnquiryOrThrow({ id, source });
  const [requests, docs] = await Promise.all([
    DocumentRequest.find({ enquiryId: enquiry._id }).sort({ createdAt: 1 }).lean(),
    CustomerDocument.find({ enquiryId: enquiry._id }).sort({ version: -1 }).lean(),
  ]);

  const docById = new Map(docs.map((d) => [String(d._id), d]));
  const storageStatus = getStorageConfigurationStatus();

  return {
    storageConfigured: storageStatus.configured,
    requests: requests.map((r) => ({
      ...sanitizeDocumentRequestForClient(r, docById),
      versions: docs
        .filter((d) => String(d.requestId) === String(r._id))
        .map(sanitizeDocumentForClient),
    })),
  };
};

export const createDocumentRequestByAdmin = async ({
  id,
  source,
  payload,
  actor,
  requestContext = {},
}) => {
  const { doc: enquiry, source: resolvedSource } = await findAdminEnquiryOrThrow({
    id,
    source,
  });

  let linkedCustomerId = enquiry.customerId || null;
  if (!linkedCustomerId && enquiry.mobile) {
    const matchedCustomer = await Customer.findOne({ mobile: enquiry.mobile }).select(
      "_id"
    );
    if (matchedCustomer) {
      linkedCustomerId = matchedCustomer._id;
      enquiry.customerId = linkedCustomerId;
    }
  }

  const label =
    payload.label?.trim() ||
    DOCUMENT_TYPE_LABELS[payload.documentType] ||
    payload.documentType;

  const createdReq = await DocumentRequest.create({
    enquiryId: enquiry._id,
    enquirySource: resolvedSource,
    referenceId: enquiry.referenceId,
    customerId: linkedCustomerId,
    documentType: payload.documentType,
    label,
    instructions: payload.instructions || "",
    dueDate: payload.dueDate ? new Date(payload.dueDate) : null,
    isMandatory: payload.isMandatory !== false,
    status: "requested",
    requestedBy: actor._id || actor.id,
    requestedByName: actor.name || "MUKTIVA Team",
  });

  const now = new Date();
  if (
    ["new", "initial_review", "contacted", "in_progress", "follow_up_required", "qualified"].includes(
      enquiry.status
    )
  ) {
    enquiry.statusHistory.push({
      fromStatus: enquiry.status,
      toStatus: "documents_requested",
      changedBy: actor._id || actor.id,
      changedByName: actor.name || "MUKTIVA Team",
      note: `Requested document: ${label}`,
      changedAt: now,
    });
    enquiry.status = "documents_requested";
  }
  await enquiry.save();

  await recordAuditEvent({
    eventType: "document.requested",
    category: "document",
    actorUserId: actor._id || actor.id,
    actorRole: actor.role || "dsa",
    targetUserId: linkedCustomerId,
    action: "admin_document_requested",
    outcome: "success",
    requestContext,
    metadata: {
      referenceId: enquiry.referenceId,
      documentType: payload.documentType,
      stage: enquiry.status,
    },
  });

  if (linkedCustomerId) {
    await notifyCustomerApplicationEvent({
      customerId: linkedCustomerId,
      enquiryId: enquiry._id,
      referenceId: enquiry.referenceId,
      eventType: "documents_requested",
      title: `Document requested: ${label}`,
      message: payload.instructions
        ? `Please upload ${label}: ${payload.instructions}`
        : `Please upload ${label} in your MUKTIVA Document Centre.`,
      requestId: requestContext?.requestId || null,
    });
  }

  return {
    request: sanitizeDocumentRequestForClient(createdReq, new Map()),
    enquiryStatus: enquiry.status,
  };
};

export const reviewDocumentRequestByAdmin = async ({
  id,
  source,
  requestId,
  payload,
  actor,
  requestContext = {},
}) => {
  const { doc: enquiry } = await findAdminEnquiryOrThrow({ id, source });
  const docReq = await DocumentRequest.findOne({
    _id: requestId,
    enquiryId: enquiry._id,
  });

  if (!docReq) {
    const err = new Error("Document request not found for this enquiry.");
    err.statusCode = 404;
    err.errorCode = "DOCUMENT_REQUEST_NOT_FOUND";
    throw err;
  }

  const now = new Date();
  const nextStatus =
    payload.action === "accept"
      ? "accepted"
      : payload.action === "reupload_required"
        ? "reupload_required"
        : "rejected";

  docReq.status = nextStatus;
  docReq.reviewedBy = actor._id || actor.id;
  docReq.reviewedByName = actor.name || "MUKTIVA Team";
  docReq.reviewedAt = now;
  docReq.rejectionReason =
    nextStatus === "accepted" ? "" : payload.rejectionReason.trim();
  await docReq.save();

  if (docReq.activeDocumentId) {
    await CustomerDocument.updateOne(
      { _id: docReq.activeDocumentId },
      {
        $set: {
          reviewStatus: nextStatus,
          reviewedBy: actor._id || actor.id,
          reviewedAt: now,
          rejectionReason: docReq.rejectionReason,
        },
      }
    );
  }

  const allRequests = await DocumentRequest.find({
    enquiryId: enquiry._id,
  }).lean();

  let targetEnquiryStatus = enquiry.status;
  if (allRequests.some((r) => r.status === "reupload_required" || r.status === "rejected")) {
    targetEnquiryStatus = "reupload_required";
  } else if (
    allRequests.length > 0 &&
    allRequests.every((r) => r.status === "accepted")
  ) {
    targetEnquiryStatus = "documents_verified";
  } else if (allRequests.some((r) => r.status === "under_review" || r.status === "uploaded")) {
    targetEnquiryStatus = "documents_under_review";
  }

  if (targetEnquiryStatus !== enquiry.status) {
    enquiry.statusHistory.push({
      fromStatus: enquiry.status,
      toStatus: targetEnquiryStatus,
      changedBy: actor._id || actor.id,
      changedByName: actor.name || "MUKTIVA Team",
      note:
        nextStatus === "accepted"
          ? `Verified document: ${docReq.label}`
          : `Document ${nextStatus.replace("_", " ")}: ${docReq.label} (${docReq.rejectionReason})`,
      changedAt: now,
    });
    enquiry.status = targetEnquiryStatus;
    await enquiry.save();
  }

  await recordAuditEvent({
    eventType: "document.reviewed",
    category: "document",
    actorUserId: actor._id || actor.id,
    actorRole: actor.role || "dsa",
    targetUserId: docReq.customerId || null,
    action: "admin_document_reviewed",
    outcome: "success",
    requestContext,
    metadata: {
      referenceId: enquiry.referenceId,
      documentType: docReq.documentType,
      reviewStatus: nextStatus,
      stage: enquiry.status,
    },
  });

  if (docReq.customerId) {
    await notifyCustomerApplicationEvent({
      customerId: docReq.customerId,
      enquiryId: enquiry._id,
      referenceId: enquiry.referenceId,
      eventType:
        nextStatus === "accepted" ? "document_accepted" : "document_rejected",
      title:
        nextStatus === "accepted"
          ? `Document accepted: ${docReq.label}`
          : `Action needed for ${docReq.label}`,
      message:
        nextStatus === "accepted"
          ? `Your uploaded ${docReq.label} was reviewed and accepted.`
          : `Reason: ${docReq.rejectionReason}. Please open your Document Centre to upload a replacement.`,
      requestId: requestContext?.requestId || null,
    });
  }

  return {
    request: sanitizeDocumentRequestForClient(docReq, new Map()),
    enquiryStatus: enquiry.status,
  };
};

export const getAdminDocumentDownloadLink = async ({
  id,
  source,
  documentId,
  actor,
  requestContext = {},
}) => {
  const { doc: enquiry } = await findAdminEnquiryOrThrow({ id, source });
  const docRecord = await CustomerDocument.findOne({
    _id: documentId,
    enquiryId: enquiry._id,
  }).select("+storageKey");

  if (!docRecord || docRecord.uploadStatus !== "uploaded") {
    const err = new Error("Uploaded document not found for this enquiry.");
    err.statusCode = 404;
    err.errorCode = "DOCUMENT_NOT_FOUND";
    throw err;
  }

  if (docRecord.malwareScanStatus === "infected") {
    const blocked = new Error(
      "Access blocked: document failed malware security screening."
    );
    blocked.statusCode = 403;
    blocked.errorCode = "INFECTED_FILE_BLOCKED";
    throw blocked;
  }

  const link = await createSignedDownloadUrl({
    storageKey: docRecord.storageKey,
  });

  await recordAuditEvent({
    eventType: "document.viewed",
    category: "document",
    actorUserId: actor._id || actor.id,
    actorRole: actor.role || "dsa",
    targetUserId: docRecord.customerId || null,
    action: "admin_document_download_url",
    outcome: "success",
    requestContext,
    metadata: {
      referenceId: enquiry.referenceId,
      documentType: docRecord.documentType,
      version: docRecord.version,
    },
  });

  return link;
};
