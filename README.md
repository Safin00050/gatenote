# GateNote

**Live Demo:** https://gatenote75.vercel.app

Proof-gated note taking and decision logging built with [Primus zkTLS](https://docs.primuslabs.xyz/).

When an operator or agent writes a note, GateNote refuses to save it blindly. It runs a 4-stage verification pipeline against a live external data source, checks the Primus zkTLS cryptographic signature and policy rules, and binds the note to a verifiable SHA-256 receipt.

## How the Gate Works

1. **Observe:** Fetches a live external feed (Open-Meteo weather for Dhaka, OKX BTC/USDT spot, or Coinbase ETH/USD spot) through `@primuslabs/zktls-core-sdk` (`proxytls`).
2. **Verify:** Validates the Primus ECDSA signature against `PADO_ADDRESS` (`0x5Ed3176045F68617B0958a61ac1868875C98C14d`), verifies the request URL and response extractors, checks the `recipient` address, and confirms `additionParams.noteHash` binds the note text and author identity.
3. **Decide:** Evaluates observation freshness (`<= 600s`), optional live signature requirement, and numeric policy thresholds (temperature or spot price bounds). Invalid bounds or failed rules are rejected cleanly.
4. **Record:** Computes a SHA-256 `noteDigest` over all core immutable note fields (`text`, `author`, `authorAddress`, `recipient`, `feedId`, value, `evidenceDigest`, `observed_at`, `source`, `attested`, `policyOk`), checks replay protection, and persists the receipt for independent re-verification.

## Security, Quota Guardrails & Durable Storage

- **Quota Protection (`lib/quota.mjs`):** Live Primus attestations are gated behind per-IP cooldowns (`20s`), tiered per-IP daily limits (2/day for unverified guests, 5/day for verified wallet or OAuth users), a shared global daily budget (`25/day`), and a lightweight SHA-256 proof-of-work challenge for unverified sessions. Invalid policy inputs fail before any Primus quota is spent.
- **Durable Storage (`lib/store.mjs`):** Automatically uses **Vercel Blob** (`BLOB_READ_WRITE_TOKEN` via attached private Blob store `gatenote-storage`) or **Upstash Redis** on serverless deployments so saved notes, anti-replay records, and distributed rate-limit counters survive cold starts and scaling, with atomic JSON disk storage (`.data/`) for local runs.
- **Tamper & Replay Checks:** Attestation evidence digests are tracked to prevent duplicate replay, and missing or tampered Primus envelopes fail closed in `/api/notes/verify` and `/api/proof/verify`.

## Sign-In & Account Connections

- **Web3 Wallets (Bitget Wallet, MetaMask, Rabby Wallet):** Discovers installed browser providers via EIP-6963 and `window.ethereum`. Clicking a detected wallet triggers a gas-free `personal_sign` challenge verified on the server and binds `attestation.recipient` to your `0x` address.
- **Social Accounts (X, Discord, Gmail):** Supports OAuth 2.0 login when provider client credentials are configured, with local profile handle/email fallback.
- **Operator Name:** Name sign-in with an optional `0x` recipient address.

## Verification Modes

- **Auto (Primus Live):** Uses `PrimusCoreTLS` (`proxytls` in WASM, or `mpctls` when native C++ backend is present) when `PRIMUS_APP_ID` and `PRIMUS_APP_SECRET` are set.
- **Live Preview:** Queries the upstream HTTPS API directly without consuming Primus quota, useful for policy rule testing.
- **Fixture:** Runs offline against `fixtures/sample.json` for deterministic tests.

## Project Structure

```text
gatenote/
├── api/index.mjs             # Vercel serverless API entrypoint
├── fixtures/sample.json      # Archived offline sample observation
├── lib/
│   ├── app.mjs               # HTTP API router, wallet challenges, OAuth, PoW, and pipeline
│   ├── env.mjs               # Local .env / .env.local loader
│   ├── notes.mjs             # Tamper-evident receipt sealing and verification
│   ├── policy.mjs            # Policy bounds validation and deterministic gate evaluation
│   ├── proof.mjs             # PrimusCoreTLS integration and ECDSA + semantic verifiers
│   ├── quota.mjs             # Rate limits, cooldowns, daily budgets, and SHA-256 PoW guard
│   └── store.mjs             # Upstash Redis + atomic disk persistence layer
├── public/
│   ├── wallets/              # Bitget, MetaMask, and Rabby Wallet icons
│   ├── gatenote-logo.jpg     # GateNote brand icon
│   ├── primus-badge.png      # Primus Labs footer mark
│   ├── index.html            # Workspace UI
│   ├── styles.css            # Geometric light theme styling
│   └── app.js                # Client state, PoW solver, wallet discovery, and interactive canvas
├── scripts/
│   ├── verify.mjs            # Primus SDK readiness, live proof, and receipt verification
│   └── test.mjs              # Security, policy, quota, persistence, and HTTP API test suite
├── server.mjs                # Local Node.js HTTP server
└── vercel.json               # Function bundling and 60s timeout for api/index.mjs and server.mjs
```

## API Endpoints

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/status` | Reports Primus SDK status, storage backend durability, quota limits, and feeds |
| `GET` | `/api/quota` | Returns caller and global live Primus quota usage |
| `POST` | `/api/auth/pow` | Issues a lightweight SHA-256 challenge for unverified write requests |
| `POST` | `/api/auth/nonce` | Generates a short-lived HMAC challenge message for EVM wallet sign-in |
| `POST` | `/api/login/wallet` | Verifies an ECDSA `personal_sign` signature and issues a wallet-bound session |
| `GET` | `/api/auth/oauth/:provider` | Starts OAuth 2.0 flow for `x`, `discord`, or `gmail` when configured |
| `GET` | `/api/auth/callback/:provider` | Handles OAuth 2.0 token exchange and sets signed session cookie |
| `POST` | `/api/login` | Issues an HMAC-signed `HttpOnly` session cookie |
| `GET` | `/api/me` | Returns the current signed-in user and bound `0x` address |
| `POST` | `/api/logout` | Clears the session cookie |
| `GET` | `/api/notes` | Lists persistently stored notes and their SHA-256 seals |
| `POST` | `/api/write` | Enforces quota, then runs Observe, Verify, Decide, Record pipeline |
| `POST` | `/api/notes/verify` | Re-validates stored `noteDigest`, `evidenceDigest`, and Primus ECDSA signature |
| `POST` | `/api/proof/verify` | Standalone verifier for raw Primus attestations or exported note receipts |

## Local Setup

1. Install dependencies (on Windows without C++ build tools, WASM mode works automatically):

```bash
npm install --ignore-scripts
```

2. Configure `.env` from `.env.example` (`PRIMUS_APP_ID`, `PRIMUS_APP_SECRET`, `SESSION_SECRET`, optional `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`).

3. Run checks and start locally:

```bash
npm test
npm run verify
npm start
```

Open `http://127.0.0.1:8789`.

## Deploying to Vercel

1. Connect **Vercel Blob** (`BLOB_READ_WRITE_TOKEN`) or **Upstash Redis** so notes and quota counters persist durably across serverless instances.
2. Add `PRIMUS_APP_ID`, `PRIMUS_APP_SECRET`, and `SESSION_SECRET` in Vercel Environment Variables.
3. Deploy to production (`vercel --prod`). Both `api/index.mjs` and `server.mjs` bundle the Primus WASM runtime with a 60s timeout via `vercel.json`.
