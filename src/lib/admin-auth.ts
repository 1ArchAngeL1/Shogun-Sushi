import "server-only";
import { cookies } from "next/headers";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { verifyPassword } from "./password-hash.mjs";

/**
 * Admin authentication for the single restaurant operator.
 *
 * Nothing secret lives in the source. Three environment variables configure it
 * (`npm run admin:password` writes them — see the README):
 *
 *   ADMIN_USERNAME        login name; defaults to "admin"
 *   ADMIN_PASSWORD_HASH   scrypt hash of the password
 *   ADMIN_SESSION_SECRET  random key used to sign session cookies
 *
 * A successful login sets an httpOnly cookie holding an expiry time signed with
 * the session secret. The server keeps no session state: a cookie is valid if
 * its signature checks out and it hasn't expired. Changing the secret signs
 * everyone out.
 *
 * If the variables are missing, nobody can log in — there is no built-in
 * fallback account.
 */

export const SESSION_COOKIE = "shogun_admin_session";
const MAX_AGE = 60 * 60 * 24 * 7; // 7 days

function settings() {
  return {
    username: process.env.ADMIN_USERNAME?.trim() || "admin",
    passwordHash: process.env.ADMIN_PASSWORD_HASH?.trim() ?? "",
    secret: process.env.ADMIN_SESSION_SECRET?.trim() ?? "",
  };
}

/** Whether the login has been set up on this server at all. */
export function isAuthConfigured(): boolean {
  const { passwordHash, secret } = settings();
  return passwordHash.startsWith("scrypt:") && secret.length >= 32;
}

/** Compare two strings without leaking, through timing, where they differ. */
function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

export async function verifyCredentials(
  username: string,
  password: string,
): Promise<boolean> {
  if (!isAuthConfigured()) return false;
  const { username: expectedUser, passwordHash } = settings();
  // Check the password even when the username is wrong, so a response's timing
  // doesn't reveal which of the two was right.
  const passwordOk = await verifyPassword(password, passwordHash);
  return safeEqual(username, expectedUser) && passwordOk;
}

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

/** Set the session cookie (call from a Route Handler / Server Function). */
export async function createSession(): Promise<void> {
  const { secret } = settings();
  const payload = `${Date.now() + MAX_AGE * 1000}.${randomBytes(9).toString("base64url")}`;
  const store = await cookies();
  store.set(SESSION_COOKIE, `${payload}.${sign(payload, secret)}`, {
    httpOnly: true,
    sameSite: "lax",
    // Production is only reachable over HTTPS; never send the cookie in clear.
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE,
  });
}

/** Clear the session cookie. */
export async function destroySession(): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

/** Whether the current request carries a valid admin session. */
export async function isAuthed(): Promise<boolean> {
  if (!isAuthConfigured()) return false;
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return false;

  const cut = token.lastIndexOf(".");
  if (cut < 0) return false;
  const payload = token.slice(0, cut);
  if (!safeEqual(token.slice(cut + 1), sign(payload, settings().secret))) {
    return false;
  }

  const expires = Number(payload.split(".")[0]);
  return Number.isFinite(expires) && expires > Date.now();
}
