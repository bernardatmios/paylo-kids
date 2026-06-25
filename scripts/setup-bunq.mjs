#!/usr/bin/env node
/**
 * One-time bunq setup.
 *
 *   npm run setup -- <API_KEY> [--sandbox]
 *
 * or run `npm run setup` and paste your API key when prompted.
 *
 * It performs the slow part of the bunq handshake (installation + device
 * registration), opens a session to discover your accounts, then writes the
 * resulting context + a KIDS_CONFIG template into `.env.local`.
 *
 * Self-contained (plain Node, no TypeScript / extra deps) so it can run before
 * the app is even built.
 */

import crypto from "node:crypto";
import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const SANDBOX = args.includes("--sandbox");
const apiKeyArg = args.find((a) => !a.startsWith("--"));

const BASE_URL = SANDBOX
  ? "https://public-api.sandbox.bunq.com"
  : "https://api.bunq.com";

const ENV_PATH = path.join(process.cwd(), ".env.local");

function sign(body, privateKeyPem) {
  const signer = crypto.createSign("sha256");
  signer.update(body, "utf8");
  signer.end();
  return signer.sign(privateKeyPem, "base64");
}

function headers(extra = {}) {
  return {
    "Cache-Control": "no-cache",
    "User-Agent": "paylo-kids-setup/1.0",
    "X-Bunq-Language": "en_US",
    "X-Bunq-Region": "en_US",
    "X-Bunq-Client-Request-Id": crypto.randomUUID(),
    "X-Bunq-Geolocation": "0 0 0 0 000",
    ...extra,
  };
}

async function call(method, pathName, { token, body, doSign = true, privateKey } = {}) {
  const bodyStr = body !== undefined ? JSON.stringify(body) : "";
  const h = headers();
  if (token) h["X-Bunq-Client-Authentication"] = token;
  if (doSign) h["X-Bunq-Client-Signature"] = sign(bodyStr, privateKey);

  const res = await fetch(`${BASE_URL}${pathName}`, {
    method,
    headers: h,
    body: method === "POST" ? bodyStr : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`bunq returned non-JSON (${res.status}): ${text.slice(0, 300)}`);
  }
  if (!res.ok) {
    const msg = json?.Error?.[0]?.error_description ?? text.slice(0, 300);
    throw new Error(`bunq ${method} ${pathName} failed (${res.status}): ${msg}`);
  }
  return json.Response ?? [];
}

const find = (items, key) => items.find((i) => key in i)?.[key];

function parseEnv(content) {
  const map = {};
  for (const line of content.split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) map[m[1]] = m[2];
  }
  return map;
}

function quote(v) {
  return `"${String(v).replace(/"/g, '\\"')}"`;
}

async function main() {
  console.log(`\n🐷  paylo-kids setup — bunq ${SANDBOX ? "SANDBOX" : "PRODUCTION"}\n`);

  const rl = readline.createInterface({ input: stdin, output: stdout });
  let apiKey = apiKeyArg;
  if (!apiKey) {
    apiKey = (await rl.question("Paste your bunq API key: ")).trim();
  }
  if (!apiKey) {
    console.error("No API key provided. Aborting.");
    process.exit(1);
  }

  console.log("→ Generating RSA key pair…");
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  console.log("→ Creating installation…");
  const inst = await call("POST", "/v1/installation", {
    body: { client_public_key: publicKey },
    doSign: false,
  });
  const installationToken = find(inst, "Token")?.token;
  if (!installationToken) throw new Error("No installation token returned");

  console.log("→ Registering device (permitted_ips: *)…");
  await call("POST", "/v1/device-server", {
    token: installationToken,
    privateKey,
    body: { description: "paylo-kids", secret: apiKey, permitted_ips: ["*"] },
  });

  console.log("→ Opening session…");
  const sess = await call("POST", "/v1/session-server", {
    token: installationToken,
    privateKey,
    body: { secret: apiKey },
  });
  const sessionToken = find(sess, "Token")?.token;
  const userWrapper = sess.find((i) =>
    ["UserPerson", "UserCompany", "UserApiKey", "UserPaymentServiceProvider"].some((k) => k in i),
  );
  const userId = userWrapper ? Object.values(userWrapper)[0].id : undefined;
  if (!sessionToken || !userId) throw new Error("Could not open session");

  console.log("→ Fetching your accounts…\n");
  const accts = await call("GET", `/v1/user/${userId}/monetary-account`, {
    token: sessionToken,
    privateKey,
  });
  const accounts = accts
    .map((i) => Object.values(i)[0])
    .filter((a) => a && typeof a.id === "number");

  console.log(`   Found ${accounts.length} account(s) for user ${userId}:`);
  for (const a of accounts) {
    const bal = a.balance ? `${a.balance.value} ${a.balance.currency}` : "?";
    console.log(`     • id ${a.id}  "${a.description}"  →  ${bal}  [${a.status}]`);
  }
  console.log("");

  // Merge with any existing .env.local so we don't clobber a KIDS_CONFIG you edited.
  const existing = fs.existsSync(ENV_PATH) ? parseEnv(fs.readFileSync(ENV_PATH, "utf8")) : {};

  const appSecret = existing.APP_SECRET || crypto.randomBytes(32).toString("base64url");

  // Build a KIDS_CONFIG template using the first account(s) if none set yet.
  let kidsConfig = existing.KIDS_CONFIG;
  if (!kidsConfig) {
    const template = accounts.slice(0, 3).map((a, idx) => ({
      name: a.description || `Kid ${idx + 1}`,
      password: `change-me-${idx + 1}`,
      accountId: a.id,
    }));
    kidsConfig = quote(JSON.stringify(template));
  }

  const out = {
    BUNQ_ENV: quote(SANDBOX ? "sandbox" : "production"),
    BUNQ_API_KEY: quote(apiKey),
    BUNQ_PRIVATE_KEY_B64: quote(Buffer.from(privateKey).toString("base64")),
    BUNQ_INSTALLATION_TOKEN: quote(installationToken),
    BUNQ_USER_ID: quote(userId),
    APP_SECRET: quote(appSecret),
    KIDS_CONFIG: kidsConfig.startsWith('"') ? kidsConfig : quote(kidsConfig),
  };

  const banner =
    "# Generated by `npm run setup`. NEVER commit this file.\n" +
    "# Edit KIDS_CONFIG below: one entry per kid, mapping a password to an accountId above.\n\n";
  const body = Object.entries(out)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  fs.writeFileSync(ENV_PATH, banner + body + "\n", { mode: 0o600 });

  rl.close();
  console.log(`✅  Wrote ${ENV_PATH}`);
  console.log("\nNext steps:");
  console.log("  1. Open .env.local and edit KIDS_CONFIG — set a real password + accountId per kid.");
  console.log("  2. npm run dev   (then open http://localhost:3000)\n");
}

main().catch((err) => {
  console.error("\n❌  Setup failed:", err.message);
  process.exit(1);
});
