# paylo-kids 🐷

A tiny, mobile-first web app so your kids can check their **bunq** account
balance (and last 10 transactions) using their own password. Each kid's
password maps to one account — `alice-secret` shows Alice's money, never Bob's.

## How it works

The bunq API isn't a plain REST API — it needs a signed handshake
(`installation → device-server → session-server`) before any data call, and the
API key must stay on the server. So:

- **`npm run setup`** does the slow, one-time handshake on your machine, then
  lists your accounts and writes the context + secrets to `.env.local`.
- At runtime, a server route opens a bunq session (cached, auto-renewed) and the
  browser only ever talks to your own `/api/*` — the API key never reaches the kids.
- Login sets an **HMAC-signed, httpOnly cookie** holding only the kid's
  `accountId`, so it can't be edited to peek at a sibling's account.

## Setup

1. Get a bunq API key: bunq app → **Profile → Security & Settings → Developers →
   API keys** → add a key. (Use the same device/network you'll run setup from.)

2. Install deps and run setup with your key:

   ```bash
   npm install
   npm run setup -- YOUR_API_KEY
   # test against fake money first:  npm run setup -- YOUR_SANDBOX_KEY --sandbox
   ```

   It prints your accounts with their ids and balances.

3. Open `.env.local` and edit **`KIDS_CONFIG`** — one entry per kid:

   ```json
   [{"name":"Alice","password":"alice-secret","accountId":12345}]
   ```

4. Run it:

   ```bash
   npm run dev          # http://localhost:3000
   ```

## Deploy (Vercel)

The device is registered with `permitted_ips: ["*"]`, so it works from Vercel's
rotating IPs. Push to a **private** repo and add every variable from `.env.local`
to the Vercel project's Environment Variables (Production). Then deploy.

> Security note: `permitted_ips: ["*"]` means the API key works from any IP.
> Keep the repo private and the env vars secret. To lock it down, re-run setup
> with a fixed IP list instead of `*`.

## Project layout

| Path | What |
| --- | --- |
| `scripts/setup-bunq.mjs` | One-time handshake + account discovery + `.env.local` writer |
| `src/lib/bunq.ts` | Server-only bunq client (signing, installation, session, data calls) |
| `src/lib/session.ts` | Cached bunq session + balance/transactions fetch |
| `src/lib/auth.ts` | Per-kid password login + signed cookie |
| `src/app/api/login` | Login / logout |
| `src/app/api/balance` | Returns the logged-in kid's balance + last 10 transactions |
| `src/app/page.tsx` | The whole mobile UI (login + balance screen) |
