import crypto from "node:crypto";

/**
 * Minimal server-only bunq API client.
 *
 * The bunq API requires a three-step handshake before any data call:
 *   1. installation    — exchange our RSA public key for an installation token + the server's public key
 *   2. device-server   — register this "device" (our API key) against the installation
 *   3. session-server  — open a session, returning a session token + the user id
 *
 * Steps 1 & 2 are slow and only need to happen ONCE — they are done by
 * `scripts/setup-bunq.mjs`, which stores the installation token + private key
 * in `.env.local`. At runtime we only open sessions (step 3) and make data calls.
 *
 * Every authenticated request must be signed: we sign ONLY the raw request body
 * (empty string for GETs) with our RSA private key using SHA256 / PKCS#1 v1.5,
 * base64-encode it, and send it in `X-Bunq-Client-Signature`.
 */

const ENV = process.env.BUNQ_ENV === "sandbox" ? "sandbox" : "production";
export const BUNQ_BASE_URL =
  ENV === "sandbox"
    ? "https://public-api.sandbox.bunq.com"
    : "https://api.bunq.com";

const USER_AGENT = "paylo-kids/1.0";

/** Decode the PEM private key that the setup script stored (base64) in the env. */
function getPrivateKey(): string {
  const b64 = process.env.BUNQ_PRIVATE_KEY_B64;
  if (!b64) {
    throw new Error(
      "BUNQ_PRIVATE_KEY_B64 is not set. Run `npm run setup` first.",
    );
  }
  return Buffer.from(b64, "base64").toString("utf8");
}

/** Sign the raw request body (or "") with our RSA private key, SHA256, base64. */
function sign(body: string): string {
  const signer = crypto.createSign("sha256");
  signer.update(body, "utf8");
  signer.end();
  return signer.sign(getPrivateKey(), "base64");
}

function baseHeaders(): Record<string, string> {
  return {
    "Cache-Control": "no-cache",
    "User-Agent": USER_AGENT,
    "X-Bunq-Language": "en_US",
    "X-Bunq-Region": "en_US",
    "X-Bunq-Client-Request-Id": crypto.randomUUID(),
    "X-Bunq-Geolocation": "0 0 0 0 000",
  };
}

type BunqResponseItem = Record<string, unknown>;

async function call(
  method: "GET" | "POST",
  path: string,
  opts: { token?: string; body?: unknown; sign?: boolean } = {},
): Promise<BunqResponseItem[]> {
  const bodyStr = opts.body !== undefined ? JSON.stringify(opts.body) : "";
  const headers = baseHeaders();
  if (opts.token) headers["X-Bunq-Client-Authentication"] = opts.token;
  if (opts.sign !== false) headers["X-Bunq-Client-Signature"] = sign(bodyStr);

  const res = await fetch(`${BUNQ_BASE_URL}${path}`, {
    method,
    headers,
    body: method === "POST" ? bodyStr : undefined,
    cache: "no-store",
  });

  const text = await res.text();
  let json: { Response?: BunqResponseItem[]; Error?: { error_description: string }[] };
  try {
    json = JSON.parse(text);
  } catch {
    throw new BunqError(res.status, `bunq returned non-JSON (${res.status}): ${text.slice(0, 200)}`);
  }

  if (!res.ok) {
    const msg = json.Error?.[0]?.error_description ?? text.slice(0, 300);
    throw new BunqError(res.status, `bunq ${method} ${path} failed (${res.status}): ${msg}`);
  }
  return json.Response ?? [];
}

export class BunqError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "BunqError";
    this.status = status;
  }
}

/** Pull a nested value out of bunq's array-of-single-key-objects response shape. */
function find<T = unknown>(items: BunqResponseItem[], key: string): T | undefined {
  const hit = items.find((i) => key in i);
  return hit ? (hit[key] as T) : undefined;
}

// ---------------------------------------------------------------------------
// Setup-time handshake helpers (used by scripts/setup-bunq.mjs via dynamic import)
// ---------------------------------------------------------------------------

export interface Installation {
  installationToken: string;
  serverPublicKey: string;
}

/** Step 1: register our public key. No auth, no signature required. */
export async function createInstallation(publicKeyPem: string): Promise<Installation> {
  const items = await call("POST", "/v1/installation", {
    body: { client_public_key: publicKeyPem },
    sign: false,
  });
  const token = find<{ token: string }>(items, "Token");
  const serverKey = find<{ server_public_key: string }>(items, "ServerPublicKey");
  if (!token?.token || !serverKey?.server_public_key) {
    throw new Error("Unexpected installation response from bunq");
  }
  return {
    installationToken: token.token,
    serverPublicKey: serverKey.server_public_key,
  };
}

/** Step 2: register this device (our API key) against the installation. */
export async function registerDevice(
  installationToken: string,
  apiKey: string,
  description = "paylo-kids",
): Promise<void> {
  await call("POST", "/v1/device-server", {
    token: installationToken,
    // "*" lets the key work from any IP (e.g. Vercel's rotating IPs).
    body: { description, secret: apiKey, permitted_ips: ["*"] },
  });
}

// ---------------------------------------------------------------------------
// Runtime session + data calls
// ---------------------------------------------------------------------------

export interface Session {
  sessionToken: string;
  userId: number;
  expiresAt: number;
}

/** Step 3: open a session. Returns the session token + the bunq user id. */
export async function createSession(
  installationToken: string,
  apiKey: string,
): Promise<Session> {
  const items = await call("POST", "/v1/session-server", {
    token: installationToken,
    body: { secret: apiKey },
  });
  const token = find<{ token: string }>(items, "Token");
  if (!token?.token) throw new Error("No session token in bunq response");

  // The user object is one of several possible keys.
  const userWrapper = items.find((i) =>
    ["UserPerson", "UserCompany", "UserApiKey", "UserPaymentServiceProvider"].some((k) => k in i),
  );
  const user = userWrapper ? (Object.values(userWrapper)[0] as { id: number }) : undefined;
  if (!user?.id) throw new Error("No user id in bunq session response");

  // Sessions live a while; cache conservatively and renew on 401.
  return {
    sessionToken: token.token,
    userId: user.id,
    expiresAt: Date.now() + 50 * 60 * 1000,
  };
}

export interface Balance {
  value: string;
  currency: string;
}

export interface Transaction {
  id: number;
  amount: Balance;
  description: string;
  counterparty: string;
  created: string;
}

interface MonetaryAccount {
  id: number;
  description: string;
  balance: Balance;
  status: string;
}

/** Read a single monetary account (type-agnostic — bunq wraps it by account type). */
export async function getAccount(
  session: Session,
  accountId: number,
): Promise<MonetaryAccount> {
  const items = await call(
    "GET",
    `/v1/user/${session.userId}/monetary-account/${accountId}`,
    { token: session.sessionToken },
  );
  const wrapper = items[0];
  if (!wrapper) throw new Error(`Account ${accountId} not found`);
  const acct = Object.values(wrapper)[0] as MonetaryAccount;
  return acct;
}

/** Fetch the most recent payments for an account. */
export async function getTransactions(
  session: Session,
  accountId: number,
  count = 10,
): Promise<Transaction[]> {
  const items = await call(
    "GET",
    `/v1/user/${session.userId}/monetary-account/${accountId}/payment?count=${count}`,
    { token: session.sessionToken },
  );
  return items
    .map((i) => find<Record<string, unknown>>([i], "Payment"))
    .filter((p): p is Record<string, unknown> => !!p)
    .map((p) => {
      const counterparty = p.counterparty_alias as { display_name?: string } | undefined;
      return {
        id: p.id as number,
        amount: p.amount as Balance,
        description: (p.description as string) || "",
        counterparty: counterparty?.display_name || "",
        created: p.created as string,
      };
    });
}

/** List all monetary accounts (used by the setup script to print ids + balances). */
export async function listAccounts(session: Session): Promise<MonetaryAccount[]> {
  const items = await call("GET", `/v1/user/${session.userId}/monetary-account`, {
    token: session.sessionToken,
  });
  return items
    .map((i) => Object.values(i)[0] as MonetaryAccount)
    .filter((a) => a && typeof a.id === "number");
}
