import {
  createSession,
  getAccount,
  getTransactions,
  type Balance,
  type Session,
  type Transaction,
  BunqError,
} from "./bunq";

/**
 * Caches a single bunq session across requests (module scope survives warm
 * lambda invocations) and transparently renews it when bunq rejects it.
 */

let cached: Session | null = null;
let inflight: Promise<Session> | null = null;

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var ${name}. Run \`npm run setup\`.`);
  return v;
}

async function getSession(force = false): Promise<Session> {
  if (!force && cached && cached.expiresAt > Date.now()) return cached;
  if (inflight) return inflight;

  inflight = createSession(env("BUNQ_INSTALLATION_TOKEN"), env("BUNQ_API_KEY"))
    .then((s) => {
      cached = s;
      return s;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Run a data call with the cached session, renewing once on a 401. */
async function withSession<T>(fn: (s: Session) => Promise<T>): Promise<T> {
  const session = await getSession();
  try {
    return await fn(session);
  } catch (err) {
    if (err instanceof BunqError && err.status === 401) {
      const fresh = await getSession(true);
      return fn(fresh);
    }
    throw err;
  }
}

export interface AccountView {
  balance: Balance;
  transactions: Transaction[];
}

export async function fetchAccountView(accountId: number): Promise<AccountView> {
  return withSession(async (session) => {
    const [account, transactions] = await Promise.all([
      getAccount(session, accountId),
      getTransactions(session, accountId, 10),
    ]);
    return { balance: account.balance, transactions };
  });
}
