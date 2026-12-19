# GateNote

**Live Demo:** https://gatenote75.vercel.app

Proof-gated note taking and decision logging built with [Primus zkTLS](https://docs.primuslabs.xyz/).

When an operator or agent writes a note, GateNote refuses to save it blindly. It runs a 4-stage verification pipeline against a live external data source, checks the Primus zkTLS cryptographic signature and policy rules, and binds the note to a verifiable SHA-256 receipt.

## How the Gate Works

1. **Observe:** Fetches a live external feed (Open-Meteo weather for Dhaka, OKX BTC/USDT spot, or Coinbase ETH/USD spot) through `@primuslabs/zktls-core-sdk`.
2. **Verify:** Validates the cryptographic attestation against Primus's verifier address (`PADO_ADDRESS`: `0x5Ed3176045F68617B0958a61ac1868875C98C14d`) or validates payload integrity in preview/fixture mode.
3. **Decide:** Evaluates observation freshness (`<= 600s`) and numeric policy thresholds (temperature or spot price bounds). If any rule fails, the note is rejected.
4. **Record:** Computes a SHA-256 `noteDigest` binding the note text, author, source evidence digest, and policy result, then stores the receipt so anyone can re-verify it later.

## Sign-In & Account Connections

- **Web3 Wallets (Bitget Wallet, MetaMask, Rabby Wallet):** Discovers installed browser providers via EIP-6963 and `window.ethereum`. Clicking a detected wallet triggers a gas-free `personal_sign` challenge verified on the server and binds `attestation.recipient` to your `0x` address. If a wallet is not installed, clicking directs you to its official download or mobile app link.
- **Social Accounts (X, Discord, Gmail):** Supports full OAuth 2.0 login when `X_CLIENT_ID`/`SECRET`, `DISCORD_CLIENT_ID`/`SECRET`, or `GOOGLE_CLIENT_ID`/`SECRET` are configured, with local profile handle/email fallback.
- **Operator Name:** Fast name sign-in with an optional `0x` recipient address for testing without a wallet extension.

## Verification Modes

- **Auto (Primus Live):** Uses `PrimusCoreTLS` (`proxytls` or `mpctls` in WASM or native mode) when `PRIMUS_APP_ID` and `PRIMUS_APP_SECRET` are set.
- **Live Preview:** Queries the upstream HTTPS API directly without generating a zkTLS signature, useful for testing policy rules locally.
- **Fixture:** Runs offline against `fixtures/sample.json` for deterministic tests.

## Project Structure

```text
gatenote/
├── api/index.mjs             # Serverless compatibility handler
├── fixtures/sample.json      # Archived offline sample observation
├── lib/
│   ├── app.mjs               # HTTP API router, OAuth, wallet challenge, and sessions
│   ├── env.mjs               # Local .env / .env.local loader
│   ├── notes.mjs             # SHA-256 receipt binding and note store
│   ├── policy.mjs            # Freshness, mode, and threshold policy engine
│   └── proof.mjs             # PrimusCoreTLS integration and feed adapters
├── public/
│   ├── wallets/              # Official Bitget, MetaMask, and Rabby Wallet icons
│   ├── gatenote-logo.jpg     # GateNote brand icon
│   ├── primus-badge.png      # Primus Labs footer mark
│   ├── index.html            # Workspace UI
│   ├── styles.css            # Primus-inspired geometric light theme and styling
│   └── app.js                # Client state, wallet discovery, and interactive canvas
├── scripts/
│   ├── verify.mjs            # Primus SDK readiness and live proof check
│   └── test.mjs              # End-to-end backend and API test suite
├── server.mjs                # Node.js HTTP server (local and Vercel entrypoint)
└── vercel.json               # Vercel function bundling and timeout config
```

## API Endpoints

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/status` | Reports Primus SDK version, backend (`wasm`/`native`), OAuth status, and feeds |
| `POST` | `/api/auth/nonce` | Generates a short-lived HMAC challenge message for EVM wallet sign-in |
| `POST` | `/api/login/wallet` | Verifies an ECDSA `personal_sign` signature and issues a wallet-bound session |
| `GET` | `/api/auth/oauth/:provider` | Starts OAuth 2.0 flow for `x`, `discord`, or `gmail` when configured |
| `GET` | `/api/auth/callback/:provider` | Handles OAuth 2.0 token exchange and sets signed session cookie |
| `POST` | `/api/login` | Issues an HMAC-signed `HttpOnly` session cookie (operator name or profile) |
| `GET` | `/api/me` | Returns the current signed-in user and bound `0x` address |
| `POST` | `/api/logout` | Clears the session cookie |
| `GET` | `/api/notes` | Lists recorded notes with their SHA-256 seals and metadata |
| `POST` | `/api/write` | Executes the 4-stage Observe, Verify, Decide, Record pipeline |
| `POST` | `/api/notes/verify` | Re-computes SHA-256 seal and verifies Primus ECDSA signature if attested |

## Local Setup

### 1. Install dependencies

On Linux/macOS or systems with Python and C++ build tools:

```bash
npm install
```

On Windows without Python/MSVC build tools (the Primus SDK automatically uses WASM mode):

```bash
npm install --ignore-scripts
```

### 2. Configure environment variables

Create an app in the [Primus Developer Hub](https://dev.primuslabs.xyz/myDevelopment/myProjects), then copy `.env.example` to `.env`:

```env
PRIMUS_APP_ID=0x...
PRIMUS_APP_SECRET=0x...
PRIMUS_ALGORITHM_TYPE=proxytls
SESSION_SECRET=change-this-to-a-random-string
```

Optional OAuth credentials (`X_CLIENT_ID`/`X_CLIENT_SECRET`, `DISCORD_CLIENT_ID`/`DISCORD_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`) can also be added for real social OAuth login.

### 3. Run and verify

```bash
npm start
```

Open `http://127.0.0.1:8789`.

Run checks:

```bash
npm run verify
npm test
```

## Deploying to Vercel

`vercel.json` bundles the Primus WASM runtime (`client_plugin.wasm` and worker files), `public/`, and `fixtures/sample.json` with a 60s function timeout on `server.mjs`.

1. Import the repository in Vercel (Node.js framework auto-detected via `server.mjs`).
2. Add **Environment Variables** in Project Settings:
   - `PRIMUS_APP_ID`
   - `PRIMUS_APP_SECRET`
   - `SESSION_SECRET`
   - `PRIMUS_ALGORITHM_TYPE` (optional, `proxytls` or `mpctls`)
3. Redeploy after saving variables.

Note: Vercel serverless filesystems are read-only, so saved notes persist per warm serverless instance in memory. Connect an external database (such as Postgres or Redis) if durable cross-restart storage is needed in production.
