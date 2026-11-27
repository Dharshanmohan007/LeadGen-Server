import crypto from "node:crypto";

const SCRYPT_KEY_LENGTH = 64;
const SALT_BYTES = 16;

/**
 * Hashes a plaintext password using Node's memory-hard `scrypt` KDF with a
 * unique 16-byte random salt per password (`scrypt:<saltHex>:<hashHex>`).
 */
export const hashPassword = (plaintextPassword) =>
  new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(SALT_BYTES).toString("hex");
    crypto.scrypt(
      String(plaintextPassword),
      salt,
      SCRYPT_KEY_LENGTH,
      { N: 16384, r: 8, p: 1 },
      (err, derivedKey) => {
        if (err) return reject(err);
        return resolve(`scrypt:${salt}:${derivedKey.toString("hex")}`);
      }
    );
  });

/**
 * Verifies a plaintext password against a stored `scrypt` hash in constant time
 * to prevent timing side-channel leaks.
 */
export const verifyPassword = (plaintextPassword, storedHash) =>
  new Promise((resolve) => {
    if (typeof storedHash !== "string" || !storedHash.startsWith("scrypt:")) {
      return resolve(false);
    }

    const parts = storedHash.split(":");
    if (parts.length !== 3) {
      return resolve(false);
    }

    const [, salt, keyHex] = parts;
    const expectedBuffer = Buffer.from(keyHex, "hex");

    crypto.scrypt(
      String(plaintextPassword),
      salt,
      expectedBuffer.length,
      { N: 16384, r: 8, p: 1 },
      (err, derivedKey) => {
        if (err || derivedKey.length !== expectedBuffer.length) {
          return resolve(false);
        }
        return resolve(crypto.timingSafeEqual(expectedBuffer, derivedKey));
      }
    );
  });
