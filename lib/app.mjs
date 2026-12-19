import crypto from 'node:crypto';
import { ethers } from 'ethers';
import { loadLocalEnv } from './env.mjs';
import {
  computeNoteInputHash,
  getPrimusStatus,
  loadProof,
  normalizeWalletAddress,
  verify,
  ZERO_ADDRESS
} from './proof.mjs';
import { evaluatePolicy } from './policy.mjs';
import { getNotes, verifyNoteReceipt, writeNote } from './notes.mjs';

loadLocalEnv();

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret() {
  return (
    process.env.SESSION_SECRET ||
    process.env.PRIMUS_APP_SECRET ||
    EPHEMERAL_SECRET
  );
}

function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const cookies = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) cookies[key] = val;
  }
  return cookies;
}

function signPayload(obj) {
  const payload = Buffer.from(JSON.stringify(obj)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyPayload(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed?.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function signSessionToken({ name, address = ZERO_ADDRESS, authType = 'operator' }) {
  return signPayload({
    name,
    address: normalizeWalletAddress(address),
    authType,
    exp: Date.now() + 86400 * 1000
  });
}

function verifySessionToken(token) {
  const parsed = verifyPayload(token);
  if (!parsed?.name) return null;
  return {
    name: String(parsed.name),
    address: normalizeWalletAddress(parsed.address),
    authType: parsed.authType === 'wallet' ? 'wallet' : 'operator'
  };
}

export function getSession(req) {
  const cookies = parseCookies(req);
  return verifySessionToken(cookies.sid);
}

function buildWalletChallengeMessage({ nonce, address, issuedAt }) {
  return [
    'GateNote Wallet Sign-In',
    '',
    'Sign this message to verify your EVM address and bind Primus zkTLS attestations to your wallet.',
    `Address: ${address}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt}`
  ].join('\n');
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object') return req.body;
    if (typeof req.body === 'string') {
      return req.body.trim() ? JSON.parse(req.body) : {};
    }
  }

  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 1024 * 64) {
      throw new Error('Request payload too large');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function formatSessionResponse(session) {
  if (!session) return { loggedIn: false };
  return {
    loggedIn: true,
    name: session.name,
    address: session.address !== ZERO_ADDRESS ? session.address : null,
    authType: session.authType
  };
}

export async function handleApiRequest(req, res) {
  res.setHeader('Access-Control-Allow-Origin', req.headers?.origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return true;
  }

  const pathname = new URL(req.url || '/', `http://${req.headers?.host || 'localhost'}`).pathname;
  const session = getSession(req);

  if (pathname === '/api/status' && req.method === 'GET') {
    const status = await getPrimusStatus();
    sendJson(res, 200, status);
    return true;
  }

  if (pathname === '/api/me' && req.method === 'GET') {
    sendJson(res, 200, formatSessionResponse(session));
    return true;
  }

  if (pathname === '/api/auth/nonce' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
      return true;
    }

    const rawAddr = String(body?.address || '').trim();
    if (!ethers.utils.isAddress(rawAddr)) {
      sendJson(res, 400, { ok: false, error: 'Valid 0x wallet address is required.' });
      return true;
    }

    const address = ethers.utils.getAddress(rawAddr);
    const nonce = crypto.randomBytes(12).toString('hex');
    const issuedAt = new Date().toISOString();
    const message = buildWalletChallengeMessage({ nonce, address, issuedAt });
    const challengeToken = signPayload({
      address,
      nonce,
      issuedAt,
      exp: Date.now() + 5 * 60 * 1000
    });

    sendJson(res, 200, { ok: true, address, message, challengeToken });
    return true;
  }

  if (pathname === '/api/login/wallet' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
      return true;
    }

    const challenge = verifyPayload(body?.challengeToken);
    if (!challenge?.address || !challenge?.nonce || !challenge?.issuedAt) {
      sendJson(res, 400, { ok: false, error: 'Wallet sign-in challenge expired. Please try again.' });
      return true;
    }

    const signature = String(body?.signature || '').trim();
    if (!signature) {
      sendJson(res, 400, { ok: false, error: 'Signature is required.' });
      return true;
    }

    const message = buildWalletChallengeMessage({
      nonce: challenge.nonce,
      address: challenge.address,
      issuedAt: challenge.issuedAt
    });

    let recovered;
    try {
      recovered = ethers.utils.getAddress(ethers.utils.verifyMessage(message, signature));
    } catch {
      sendJson(res, 401, { ok: false, error: 'Invalid wallet signature.' });
      return true;
    }

    if (recovered !== challenge.address) {
      sendJson(res, 401, { ok: false, error: 'Signature does not match the selected wallet address.' });
      return true;
    }

    const walletLabel = String(body?.walletName || '').trim();
    const shortAddr = `${recovered.slice(0, 6)}...${recovered.slice(-4)}`;
    const name = walletLabel ? `${walletLabel} (${shortAddr})` : shortAddr;
    const token = signSessionToken({
      name,
      address: recovered,
      authType: 'wallet'
    });

    sendJson(
      res,
      200,
      { ok: true, name, address: recovered, authType: 'wallet' },
      {
        'Set-Cookie': `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`
      }
    );
    return true;
  }

  if (pathname === '/api/login' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
      return true;
    }

    const name = String(body?.name || '').trim();
    if (name.length < 2 || name.length > 64) {
      sendJson(res, 400, {
        ok: false,
        error: 'Please enter a name between 2 and 64 characters.'
      });
      return true;
    }

    const rawAddr = String(body?.address || '').trim();
    if (rawAddr && !ethers.utils.isAddress(rawAddr)) {
      sendJson(res, 400, {
        ok: false,
        error: 'Optional recipient address must be a valid 0x EVM address.'
      });
      return true;
    }

    const address = rawAddr ? ethers.utils.getAddress(rawAddr) : ZERO_ADDRESS;
    const token = signSessionToken({ name, address, authType: 'operator' });
    sendJson(
      res,
      200,
      {
        ok: true,
        name,
        address: address !== ZERO_ADDRESS ? address : null,
        authType: 'operator'
      },
      {
        'Set-Cookie': `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`
      }
    );
    return true;
  }

  if (pathname === '/api/logout' && req.method === 'POST') {
    sendJson(
      res,
      200,
      { ok: true },
      {
        'Set-Cookie': 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'
      }
    );
    return true;
  }

  if (pathname === '/api/notes' && req.method === 'GET') {
    sendJson(res, 200, getNotes());
    return true;
  }

  if (pathname === '/api/notes/verify' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
      return true;
    }
    const result = await verifyNoteReceipt(body?.id);
    sendJson(res, result.ok ? 200 : 404, result);
    return true;
  }

  if (pathname === '/api/write' && req.method === 'POST') {
    if (!session) {
      sendJson(res, 401, { ok: false, reason: 'Please sign in first to write a gated note.' });
      return true;
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { ok: false, reason: 'Invalid JSON body' });
      return true;
    }

    const text = String(body?.text || '').trim() || 'Conditions verified. Proceeding with note.';
    if (text.length > 500) {
      sendJson(res, 400, { ok: false, reason: 'Note must be 500 characters or less.' });
      return true;
    }

    const allowedFeeds = new Set(['weather', 'btc', 'eth']);
    const feedId = allowedFeeds.has(body?.feedId) ? body.feedId : 'weather';
    const allowedModes = new Set(['auto', 'primus', 'live-preview', 'fixture']);
    const mode = allowedModes.has(body?.mode) ? body.mode : 'auto';
    const algorithmType = body?.algorithmType === 'mpctls' ? 'mpctls' : 'proxytls';
    const policyOptions = body?.policy && typeof body.policy === 'object' ? body.policy : {};
    const userAddress = session.address || ZERO_ADDRESS;
    const noteHash = computeNoteInputHash({
      text,
      author: session.name,
      authorAddress: userAddress,
      feedId
    });

    const stages = [];

    // Stage 1: Observe
    const t1 = Date.now();
    let proof;
    try {
      proof = await loadProof({ feedId, mode, algorithmType, noteHash, userAddress });
      stages.push({
        id: 'observe',
        label: 'Observe',
        ok: proof?.ok !== false,
        ms: Date.now() - t1,
        detail:
          proof?.source === 'primus-live'
            ? `Primus zkTLS (${algorithmType})`
            : proof?.source === 'live-preview'
              ? `Live HTTPS fetch (${proof.provider})`
              : 'Archived fixture (sample.json)'
      });
    } catch (err) {
      const msg = err?.message || 'Failed to observe external source';
      stages.push({
        id: 'observe',
        label: 'Observe',
        ok: false,
        ms: Date.now() - t1,
        detail: msg
      });
      sendJson(res, 200, {
        ok: false,
        reason: msg,
        source: mode,
        stages
      });
      return true;
    }

    // Stage 2: Verify
    const t2 = Date.now();
    const checked = await verify(proof);
    stages.push({
      id: 'verify',
      label: 'Verify',
      ok: checked.ok,
      ms: Date.now() - t2,
      detail: checked.ok
        ? checked.attested
          ? 'Primus ECDSA signature verified'
          : 'Payload integrity checked (non-attested mode)'
        : checked.reason
    });

    if (!checked.ok) {
      sendJson(res, 200, {
        ok: false,
        reason: checked.reason,
        source: proof?.source || mode,
        proof,
        stages
      });
      return true;
    }

    // Stage 3: Decide (Policy Gate)
    const t3 = Date.now();
    const policy = evaluatePolicy(checked, policyOptions);
    stages.push({
      id: 'decide',
      label: 'Decide',
      ok: policy.ok,
      ms: Date.now() - t3,
      detail: policy.ok ? `${policy.checks.length} policy gates passed` : policy.reason
    });

    if (!policy.ok) {
      sendJson(res, 200, {
        ok: false,
        reason: policy.reason,
        source: checked.source,
        proof: checked,
        policy,
        stages
      });
      return true;
    }

    // Stage 4: Record (Evidence-bound note)
    const t4 = Date.now();
    const note = writeNote(text, checked, session.name, policy, {
      authorAddress: userAddress,
      authType: session.authType
    });
    stages.push({
      id: 'record',
      label: 'Record',
      ok: true,
      ms: Date.now() - t4,
      detail: `Bound to SHA-256 ${note.noteDigest.slice(0, 12)}...`
    });

    sendJson(res, 200, {
      ok: true,
      note,
      source: checked.source,
      proof: checked,
      policy,
      stages
    });
    return true;
  }

  return false;
}
