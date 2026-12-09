import crypto from "node:crypto";
import path from "node:path";

/**
 * Private object-storage abstraction supporting AWS S3 / Cloudflare R2 / MinIO
 * using AWS Signature V4 pre-signed HTTPS URLs with pure Node `node:crypto`.
 *
 * Required production configuration:
 * - STORAGE_PROVIDER=s3_compatible
 * - STORAGE_BUCKET=<private-bucket-name>
 * - STORAGE_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com (or S3 regional endpoint)
 * - STORAGE_REGION=auto (or ap-south-1)
 * - STORAGE_ACCESS_KEY_ID=<key>
 * - STORAGE_SECRET_ACCESS_KEY=<secret>
 *
 * Optional malware scanner hook:
 * - MALWARE_SCANNER_PROVIDER=webhook
 * - MALWARE_SCANNER_URL=https://...
 * - MALWARE_SCANNER_API_KEY=<secret>
 */
export const SIGNED_UPLOAD_TTL_SECONDS = 180; // 3 minutes
export const SIGNED_DOWNLOAD_TTL_SECONDS = 120; // 2 minutes

const MIME_MAGIC_PREFIXES = Object.freeze({
  "application/pdf": [{ offset: 0, bytes: [0x25, 0x50, 0x44, 0x46, 0x2d] }], // %PDF-
  "image/jpeg": [{ offset: 0, bytes: [0xff, 0xd8, 0xff] }],
  "image/png": [
    { offset: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  ],
});

const MIME_TO_EXTENSION = Object.freeze({
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
});

let customStorageProviderForTest = null;

export const setStorageProviderForTest = (provider) => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Storage test provider can only be set inside NODE_ENV=test.");
  }
  customStorageProviderForTest = provider;
};

export const getStorageConfigurationStatus = (env = process.env) => {
  if (customStorageProviderForTest) {
    return {
      configured: true,
      provider: customStorageProviderForTest.providerName || "mock_test",
      encryptionAtRest: "provider_managed_kms_sse",
      malwareScannerConfigured: Boolean(customStorageProviderForTest.scanObject),
    };
  }

  const provider = env.STORAGE_PROVIDER?.trim().toLowerCase() || "none";
  const bucket = env.STORAGE_BUCKET?.trim() || "";
  const endpoint = env.STORAGE_ENDPOINT?.trim() || "";
  const region = env.STORAGE_REGION?.trim() || "auto";
  const accessKeyId = env.STORAGE_ACCESS_KEY_ID?.trim() || "";
  const secretAccessKey = env.STORAGE_SECRET_ACCESS_KEY?.trim() || "";

  const isConfigured = Boolean(
    provider === "s3_compatible" &&
      bucket &&
      endpoint.startsWith("https://") &&
      region &&
      accessKeyId &&
      secretAccessKey
  );

  return {
    configured: isConfigured,
    provider: isConfigured ? "s3_compatible" : "none",
    bucket: isConfigured ? bucket : null,
    endpoint: isConfigured ? endpoint.replace(/\/+$/, "") : null,
    region: isConfigured ? region : null,
    accessKeyId: isConfigured ? accessKeyId : null,
    secretAccessKey: isConfigured ? secretAccessKey : null,
    encryptionAtRest: env.STORAGE_SSE_ALGORITHM?.trim() || "AES256",
    malwareScannerConfigured: Boolean(
      env.MALWARE_SCANNER_PROVIDER?.trim() === "webhook" &&
        env.MALWARE_SCANNER_URL?.trim()?.startsWith("https://")
    ),
  };
};

export const sanitizeOriginalFilename = (filename) => {
  const base = path.basename(String(filename || "document"));
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 140);
  return cleaned || "document";
};

export const buildRandomObjectKey = ({ enquiryId, requestId, version, mimeType }) => {
  const ext = MIME_TO_EXTENSION[mimeType] || "bin";
  const rand = crypto.randomBytes(16).toString("hex");
  return `private/enquiries/${String(enquiryId)}/requests/${String(requestId)}/v${Number(version)}/${rand}.${ext}`;
};

export const verifyBufferMatchesMimeSignature = (bufferOrBytes, mimeType) => {
  const rules = MIME_MAGIC_PREFIXES[mimeType];
  if (!rules || !bufferOrBytes) return false;
  const buf = Buffer.isBuffer(bufferOrBytes)
    ? bufferOrBytes
    : Buffer.from(bufferOrBytes);

  return rules.some((rule) => {
    if (buf.length < rule.offset + rule.bytes.length) return false;
    return rule.bytes.every((byte, idx) => buf[rule.offset + idx] === byte);
  });
};

export const verifyHexHeaderMatchesMime = (magicBytesHex, mimeType) => {
  if (typeof magicBytesHex !== "string" || !/^[0-9a-fA-F]{6,64}$/.test(magicBytesHex)) {
    return false;
  }
  const buf = Buffer.from(magicBytesHex, "hex");
  return verifyBufferMatchesMimeSignature(buf, mimeType);
};

const hmacSha256 = (key, msg) =>
  crypto.createHmac("sha256", key).update(msg).digest();

const encodeRfc3986Path = (keyPath) =>
  keyPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");

/**
 * Generates an AWS S3 / Cloudflare R2 SigV4 pre-signed HTTPS URL cleanly
 * using zero external SDK dependencies.
 */
export const createS3CompatibleSignedUrl = ({
  method = "GET",
  endpoint,
  bucket,
  region,
  accessKeyId,
  secretAccessKey,
  objectKey,
  expiresInSeconds = 120,
}) => {
  const parsed = new URL(endpoint);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const service = "s3";
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const canonicalUri = `/${encodeURIComponent(bucket)}/${encodeRfc3986Path(objectKey)}`;

  const queryParams = new URLSearchParams([
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${accessKeyId}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expiresInSeconds)],
    ["X-Amz-SignedHeaders", "host"],
  ]);
  queryParams.sort();
  const canonicalQuery = queryParams.toString().replace(/\+/g, "%20");
  const canonicalHeaders = `host:${parsed.host}\n`;
  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    crypto.createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = crypto
    .createHmac("sha256", kSigning)
    .update(stringToSign)
    .digest("hex");

  return `${parsed.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
};

const createStorageNotConfiguredError = () => {
  const err = new Error(
    "Private document storage is not configured on this server yet. Configure an S3-compatible private bucket (Cloudflare R2 / AWS S3) before handling files."
  );
  err.statusCode = 503;
  err.errorCode = "STORAGE_NOT_CONFIGURED";
  err.expose = true;
  return err;
};

export const createSignedUploadTarget = async ({
  storageKey,
  mimeType,
  size,
  checksum,
}) => {
  if (customStorageProviderForTest) {
    return customStorageProviderForTest.createSignedUploadTarget({
      storageKey,
      mimeType,
      size,
      checksum,
      expiresInSeconds: SIGNED_UPLOAD_TTL_SECONDS,
    });
  }

  const cfg = getStorageConfigurationStatus();
  if (!cfg.configured) {
    throw createStorageNotConfiguredError();
  }

  const uploadUrl = createS3CompatibleSignedUrl({
    method: "PUT",
    endpoint: cfg.endpoint,
    bucket: cfg.bucket,
    region: cfg.region,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    objectKey: storageKey,
    expiresInSeconds: SIGNED_UPLOAD_TTL_SECONDS,
  });

  return {
    provider: "s3_compatible",
    uploadUrl,
    method: "PUT",
    expiresInSeconds: SIGNED_UPLOAD_TTL_SECONDS,
    requiredHeaders: {
      "Content-Type": mimeType,
    },
  };
};

export const verifyUploadedObjectInStorage = async ({
  storageKey,
  expectedMimeType,
  maxSizeBytes,
}) => {
  if (customStorageProviderForTest) {
    return customStorageProviderForTest.verifyUploadedObject({
      storageKey,
      expectedMimeType,
      maxSizeBytes,
    });
  }

  const cfg = getStorageConfigurationStatus();
  if (!cfg.configured) {
    throw createStorageNotConfiguredError();
  }

  const headUrl = createS3CompatibleSignedUrl({
    method: "HEAD",
    endpoint: cfg.endpoint,
    bucket: cfg.bucket,
    region: cfg.region,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    objectKey: storageKey,
    expiresInSeconds: 60,
  });

  const headRes = await fetch(headUrl, { method: "HEAD" });
  if (!headRes.ok) {
    const missingErr = new Error("Uploaded file could not be verified in private storage.");
    missingErr.statusCode = 400;
    missingErr.errorCode = "UPLOAD_OBJECT_NOT_FOUND";
    throw missingErr;
  }

  const storedLength = Number(headRes.headers.get("content-length") || 0);
  if (!Number.isFinite(storedLength) || storedLength <= 0 || storedLength > maxSizeBytes) {
    const sizeErr = new Error("Uploaded document violates allowed file size bounds.");
    sizeErr.statusCode = 400;
    sizeErr.errorCode = "INVALID_FILE_SIZE";
    throw sizeErr;
  }

  const readUrl = createS3CompatibleSignedUrl({
    method: "GET",
    endpoint: cfg.endpoint,
    bucket: cfg.bucket,
    region: cfg.region,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    objectKey: storageKey,
    expiresInSeconds: 60,
  });

  const rangeRes = await fetch(readUrl, {
    method: "GET",
    headers: { Range: "bytes=0-15" },
  });
  if (!rangeRes.ok) {
    const readErr = new Error("Unable to inspect uploaded file signature.");
    readErr.statusCode = 400;
    readErr.errorCode = "SIGNATURE_CHECK_FAILED";
    throw readErr;
  }
  const headBytes = Buffer.from(await rangeRes.arrayBuffer());
  const signatureVerified = verifyBufferMatchesMimeSignature(
    headBytes,
    expectedMimeType
  );

  return {
    exists: true,
    storedSize: storedLength,
    signatureVerified,
  };
};

export const scanUploadedObject = async ({ storageKey, mimeType, size }) => {
  if (customStorageProviderForTest?.scanObject) {
    return customStorageProviderForTest.scanObject({ storageKey, mimeType, size });
  }

  const cfg = getStorageConfigurationStatus();
  if (!cfg.malwareScannerConfigured) {
    return {
      status: "scanner_not_configured",
      provider: "unconfigured",
    };
  }

  const scanRes = await fetch(process.env.MALWARE_SCANNER_URL.trim(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.MALWARE_SCANNER_API_KEY?.trim() || ""}`,
    },
    body: JSON.stringify({ storageKey, mimeType, size }),
  });

  if (!scanRes.ok) {
    return { status: "pending_scan", provider: "webhook" };
  }

  const body = await scanRes.json();
  const verdict = body?.status === "infected" ? "infected" : body?.status === "clean" ? "clean" : "pending_scan";
  return { status: verdict, provider: "webhook" };
};

export const createSignedDownloadUrl = async ({ storageKey }) => {
  if (customStorageProviderForTest) {
    return customStorageProviderForTest.createSignedDownloadUrl({
      storageKey,
      expiresInSeconds: SIGNED_DOWNLOAD_TTL_SECONDS,
    });
  }

  const cfg = getStorageConfigurationStatus();
  if (!cfg.configured) {
    throw createStorageNotConfiguredError();
  }

  const downloadUrl = createS3CompatibleSignedUrl({
    method: "GET",
    endpoint: cfg.endpoint,
    bucket: cfg.bucket,
    region: cfg.region,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    objectKey: storageKey,
    expiresInSeconds: SIGNED_DOWNLOAD_TTL_SECONDS,
  });

  return {
    downloadUrl,
    expiresInSeconds: SIGNED_DOWNLOAD_TTL_SECONDS,
  };
};

export const deleteStoredObject = async ({ storageKey }) => {
  if (customStorageProviderForTest?.deleteObject) {
    return customStorageProviderForTest.deleteObject({ storageKey });
  }
  const cfg = getStorageConfigurationStatus();
  if (!cfg.configured || !storageKey) return false;
  const deleteUrl = createS3CompatibleSignedUrl({
    method: "DELETE",
    endpoint: cfg.endpoint,
    bucket: cfg.bucket,
    region: cfg.region,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    objectKey: storageKey,
    expiresInSeconds: 60,
  });
  const res = await fetch(deleteUrl, { method: "DELETE" });
  return res.ok;
};
