import crypto from "node:crypto";
import { cookies } from "next/headers";

/**
 * Per-kid login. Each kid has their own password mapping to one bunq account.
 *
 * Config lives in the KIDS_CONFIG env var as a JSON array, e.g.:
 *   KIDS_CONFIG=[{"name":"Alice","password":"alice-secret","accountId":12345}]
 *
 * On login we set an httpOnly cookie holding the chosen accountId, signed with
 * an HMAC so a kid cannot edit the cookie to view a sibling's account.
 */

export interface Kid {
  name: string;
  password: string;
  accountId: number;
}

export const COOKIE_NAME = "paylo_kid";
const MAX_AGE = 60 * 60 * 24 * 7; // 7 days

export function getKids(): Kid[] {
  const raw = process.env.KIDS_CONFIG;
  if (!raw) throw new Error("Missing KIDS_CONFIG env var. See README / run `npm run setup`.");
  let parsed: Kid[];
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("KIDS_CONFIG is not valid JSON.");
  }
  return parsed;
}

function appSecret(): string {
  const s = process.env.APP_SECRET;
  if (!s) throw new Error("Missing APP_SECRET env var. Run `npm run setup`.");
  return s;
}

/** Constant-time compare to avoid leaking timing info on passwords/signatures. */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export function findKidByPassword(password: string): Kid | null {
  for (const kid of getKids()) {
    if (safeEqual(password, kid.password)) return kid;
  }
  return null;
}

function signPayload(payload: string): string {
  return crypto.createHmac("sha256", appSecret()).update(payload).digest("base64url");
}

/** Build the signed cookie value: "<accountId>.<name-b64>.<hmac>". */
export function makeCookieValue(kid: Kid): string {
  const payload = `${kid.accountId}.${Buffer.from(kid.name).toString("base64url")}`;
  return `${payload}.${signPayload(payload)}`;
}

export interface SessionKid {
  accountId: number;
  name: string;
}

export function verifyCookieValue(value: string | undefined): SessionKid | null {
  if (!value) return null;
  const idx = value.lastIndexOf(".");
  if (idx < 0) return null;
  const payload = value.slice(0, idx);
  const sig = value.slice(idx + 1);
  if (!safeEqual(sig, signPayload(payload))) return null;

  const [accountIdStr, nameB64] = payload.split(".");
  const accountId = Number(accountIdStr);
  if (!Number.isInteger(accountId)) return null;
  return { accountId, name: Buffer.from(nameB64, "base64url").toString("utf8") };
}

export async function setLoginCookie(kid: Kid): Promise<void> {
  const store = await cookies();
  store.set(COOKIE_NAME, makeCookieValue(kid), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export async function getLoggedInKid(): Promise<SessionKid | null> {
  const store = await cookies();
  return verifyCookieValue(store.get(COOKIE_NAME)?.value);
}

export async function clearLoginCookie(): Promise<void> {
  const store = await cookies();
  store.delete(COOKIE_NAME);
}
