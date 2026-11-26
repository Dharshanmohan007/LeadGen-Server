import crypto from "node:crypto";

// Unambiguous uppercase alphanumeric characters (excludes 0/O and 1/I to avoid misreading)
const REFERENCE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const RANDOM_SUFFIX_LENGTH = 8;

/**
 * Generates a unique, human-readable enquiry reference ID (e.g. LF-20261126-A8K92P4X).
 *
 * Why generated on the backend:
 * 1. The backend is the single source of truth after database confirmation.
 * 2. Prevents client spoofing or duplicate reference collisions.
 * 3. Uses cryptographically random characters rather than personal data
 *    (like mobile numbers) so reference IDs never leak customer PII.
 */
export const generateReferenceId = (date = new Date()) => {
  const datePart = date.toISOString().slice(0, 10).replace(/-/g, "");

  let randomPart = "";
  for (let i = 0; i < RANDOM_SUFFIX_LENGTH; i += 1) {
    const randomIndex = crypto.randomInt(0, REFERENCE_ALPHABET.length);
    randomPart += REFERENCE_ALPHABET[randomIndex];
  }

  return `LF-${datePart}-${randomPart}`;
};
