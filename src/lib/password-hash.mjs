// Password hashing for the admin login. Plain ESM so the server and
// `scripts/set-admin-password.mjs` share one implementation.
//
// Stored format: `scrypt:<salt hex>:<hash hex>`. Colons rather than the
// customary `$` because Next expands `$NAME` inside .env files.

import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);
const KEY_LENGTH = 32;

/** @param {string} password @returns {Promise<string>} */
export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = /** @type {Buffer} */ (await scryptAsync(password, salt, KEY_LENGTH));
  return `scrypt:${salt.toString("hex")}:${hash.toString("hex")}`;
}

/**
 * Constant-time check of `password` against a stored hash. A malformed hash
 * simply never matches.
 * @param {string} password @param {string} stored @returns {Promise<boolean>}
 */
export async function verifyPassword(password, stored) {
  const [scheme, saltHex, hashHex] = stored.split(":");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  if (expected.length !== KEY_LENGTH) return false;
  const actual = /** @type {Buffer} */ (
    await scryptAsync(password, Buffer.from(saltHex, "hex"), KEY_LENGTH)
  );
  return timingSafeEqual(actual, expected);
}
