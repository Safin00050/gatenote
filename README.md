# GateNote

Proof-gated note taking and decision logging built on [Primus zkTLS](https://docs.primuslabs.xyz/).

When an operator or agent writes a note, GateNote refuses to save it blindly. Instead, it runs a 4-step pipeline against a live external data source, checks the Primus zkTLS signature and policy thresholds, and binds the final note to a SHA-256 receipt.

## How the Gate Works

1. **Observe:** Fetches a live external feed (Open-Meteo weather for Dhaka, OKX BTC/USDT spot, or Coinbase ETH/USD spot) using `@primuslabs/zktls-core-sdk`.
2. **Verify:** Validates the cryptographic attestation against Primus's verifier address (`PADO_ADDRESS`) or checks payload integrity in preview/fixture mode.
3. **Decide:** Evaluates freshness (`<= 600s`) and numeric policy thresholds (temperature or spot price bounds). If a rule fails, the write is rejected.
4. **Record:** Computes a SHA-256 `noteDigest` linking the note text, author, source evidence digest, and policy outcome, then saves the receipt so it can be re-verified at any time.

## Sign-In & Account Connections

- **Web3 Wallets (Bitget Wallet, MetaMask, Rabby Wallet):** Always displayed with EIP-6963 and injected provider detection. When installed, clicking prompts wallet permission and a gas-free `personal_sign` challenge verified on the server, binding `attestation.recipient` to your `0x` address. When not installed, clicking directs you to the official wallet download or mobile app link.
- **Social Accounts (X, Discord, Gmail):** Redirects through OAuth 2.0 when `X_CLIENT_ID`/`SECRET`, `DISCORD_CLIENT_ID`/`SECRET`, or `GOOGLE_CLIENT_ID`/`SECRET` are configured, or falls back to profile handle/email sign-in locally.
- **Operator Name:** Instant name sign-in with an optional `0x` recipient address for fast testing without a wallet extension.

## Verification Modes

- **Auto (Primus Live):** Uses `PrimusCoreTLS` (`proxytls` or `mpctls`) automatically when `PRIMUS_APP_ID` and `PRIMUS_APP_SECRET` are configured.
- **Live Preview:** Queries the upstream HTTPS endpoint directly without generating a zkTLS signature, useful for testing policy rules locally.
- **Fixture:** Runs offline against `fixtures/sample.json` for deterministic checks.

## Project Structure

```text
gatenote/
├── api/index.mjs        # Vercel serverless entrypoint
├── fixtures/sample.json # Archived offline sample observation
├── lib/
│   ├── app.mjs          # Shared HTTP API router and signed cookie sessions
│   ├── env.mjs          # Local .env / .env.local loader
│   ├── notes.mjs        # SHA-256 receipt binding and note store
│   ├── policy.mjs       # Freshness, mode, and threshold policy engine
│   └── proof.mjs        # PrimusCoreTLS integration and feed adapters
├── public/
│   ├── index.html       # Workspace UI
│   ├── styles.css       # Dark theme and interactive styling
│   └── app.js           # Client state, pipeline telemetry, and canvas backdrop
├── scripts/
│   ├── verify.mjs       # Primus readiness and proof check
│   └── test.mjs         # End-to-end backend and API test suite
├── server.mjs           # Local Node.js HTTP server
└── vercel.json          # Vercel routing and WASM bundle config
```

## API Endpoints

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/status` | Reports Primus SDK version, backend (`wasm`/`native`), and credential readiness |
| `POST` | `/api/auth/nonce` | Generates a short-lived HMAC challenge message for EVM wallet sign-in |
| `POST` | `/api/login/wallet` | Verifies an ECDSA `personal_sign` signature and issues a wallet-bound session |
| `POST` | `/api/login` | Issues an HMAC-signed `HttpOnly` session cookie (with optional `0x` address) |
| `GET` | `/api/me` | Returns the current signed-in operator |
| `POST` | `/api/logout` | Clears the session cookie |
| `GET` | `/api/notes` | Lists recorded notes with their digests and metadata |
| `POST` | `/api/write` | Executes the 4-stage Observe, Verify, Decide, Record pipeline |
| `POST` | `/api/notes/verify` | Re-computes SHA-256 seal and verifies Primus ECDSA signature if attested |

## Local Setup

### 1. Install dependencies

On Linux/macOS or systems with Python + C++ build tools:

```bash
npm install
```

On Windows without Python/MSVC build tools (the Primus SDK automatically runs in WASM mode):

```bash
npm install --ignore-scripts
```

### 2. Configure Primus credentials

Create an app in the [Primus Developer Hub](https://dev.primuslabs.xyz/myDevelopment/myProjects), then copy `.env.example` to `.env`:

```env
PRIMUS_APP_ID=0x...
PRIMUS_APP_SECRET=0x...
PRIMUS_ALGORITHM_TYPE=proxytls
SESSION_SECRET=change-this-to-a-random-string
```

### 3. Run and test

```bash
npm start
```

Open `http://127.0.0.1:8789`.

Run verification checks:

```bash
npm run verify
npm test
```

## Deploying to Vercel

`vercel.json` bundles the Primus WASM runtime (`client_plugin.wasm` and worker files), `public/`, and `fixtures/sample.json` with a 60s function timeout on `server.mjs`.

1. Connect the repository in Vercel (Node.js framework auto-detected via `server.mjs`).
2. Add the following **Environment Variables** in Project Settings:
   - `PRIMUS_APP_ID`
   - `PRIMUS_APP_SECRET`
   - `SESSION_SECRET`
   - `PRIMUS_ALGORITHM_TYPE` (optional, `proxytls` or `mpctls`)
3. Redeploy so the environment variables take effect.

Note: Vercel serverless filesystems are read-only, so saved notes persist per warm serverless instance in memory. Add an external database (such as Postgres or Redis) if cross-restart persistence is needed in production.
