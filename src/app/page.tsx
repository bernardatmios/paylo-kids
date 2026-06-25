"use client";

import { useCallback, useEffect, useState } from "react";

interface Balance {
  value: string;
  currency: string;
}
interface Transaction {
  id: number;
  amount: Balance;
  description: string;
  counterparty: string;
  created: string;
}
interface AccountData {
  name: string;
  balance: Balance;
  transactions: Transaction[];
}

function formatMoney(b: Balance): string {
  const n = Number(b.value);
  try {
    return new Intl.NumberFormat("en-IE", {
      style: "currency",
      currency: b.currency || "EUR",
    }).format(n);
  } catch {
    return `${b.value} ${b.currency}`;
  }
}

function formatDate(iso: string): string {
  const d = new Date(iso.replace(" ", "T") + "Z");
  if (isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export default function Home() {
  const [data, setData] = useState<AccountData | null>(null);
  const [checking, setChecking] = useState(true);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // true = we have a valid login but the bunq data call failed (show retry, not login).
  const [loadFailed, setLoadFailed] = useState(false);

  const loadBalance = useCallback(async () => {
    const res = await fetch("/api/balance", { cache: "no-store" });
    if (res.ok) {
      setData(await res.json());
      setLoadFailed(false);
    } else if (res.status === 401) {
      // Not logged in → show the login screen.
      setData(null);
      setLoadFailed(false);
    } else {
      // Logged in, but bunq couldn't be reached → keep them "in" and offer retry.
      setData(null);
      setLoadFailed(true);
    }
    setChecking(false);
  }, []);

  useEffect(() => {
    loadBalance();
  }, [loadBalance]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        setError("That password didn't work. Try again.");
        setSubmitting(false);
        return;
      }
      setPassword("");
      await loadBalance();
    } catch {
      setError("Something went wrong. Try again.");
    }
    setSubmitting(false);
  }

  async function handleLogout() {
    await fetch("/api/login", { method: "DELETE" });
    setData(null);
    setLoadFailed(false);
  }

  if (checking) {
    return (
      <div className="screen">
        <div className="loading">Loading…</div>
      </div>
    );
  }

  if (loadFailed) {
    return (
      <div className="screen">
        <div className="login">
          <div className="emoji">😵‍💫</div>
          <h1>Couldn&apos;t load your money</h1>
          <div className="error" style={{ minHeight: 0 }}>
            The bank didn&apos;t answer. Try again in a moment.
          </div>
          <button onClick={() => { setChecking(true); loadBalance(); }}>Try again</button>
          <button className="logout" style={{ width: "100%" }} onClick={handleLogout}>
            Log out
          </button>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="screen">
        <form className="login" onSubmit={handleLogin}>
          <div className="emoji">🐷</div>
          <h1>My Money</h1>
          <input
            type="password"
            inputMode="text"
            placeholder="Your password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus
            autoComplete="off"
          />
          <button type="submit" disabled={submitting || !password}>
            {submitting ? "Checking…" : "Show my money"}
          </button>
          <div className="error">{error}</div>
        </form>
      </div>
    );
  }

  return (
    <div className="screen">
      <div className="topbar">
        <span className="hi">Hi {data.name} 👋</span>
        <button className="logout" onClick={handleLogout}>
          Log out
        </button>
      </div>

      <div className="balance-card">
        <div className="label">Balance</div>
        <div className="amount">{formatMoney(data.balance)}</div>
      </div>

      <div className="section-title">Recent activity</div>
      {data.transactions.length === 0 ? (
        <div className="empty">No transactions yet.</div>
      ) : (
        <div>
          {data.transactions.map((t) => {
            const positive = Number(t.amount.value) >= 0;
            return (
              <div className="tx" key={t.id}>
                <div style={{ minWidth: 0 }}>
                  <div className="who">
                    {t.counterparty || t.description || "Payment"}
                  </div>
                  <div className="when">{formatDate(t.created)}</div>
                </div>
                <div className={`amt ${positive ? "pos" : "neg"}`}>
                  {positive ? "+" : ""}
                  {formatMoney(t.amount)}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
