import crypto from 'node:crypto';
import { loadLocalEnv } from './env.mjs';
import {
  computeNoteInputHash,
  getPrimusStatus,
  loadProof,
  verify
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

function signSessionToken(name) {
  const payload = Buffer.from(
    JSON.stringify({
      name,
      exp: Date.now() + 86400 * 1000
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token) {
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
    if (!parsed?.name || !parsed?.exp || Date.now() > parsed.exp) return null;
    return { name: String(parsed.name) };
  } catch {
    return null;
  }
}

export function getSession(req) {
  const cookies = parseCookies(req);
  return verifySessionToken(cookies.sid);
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
    sendJson(
      res,
      200,
      session ? { loggedIn: true, name: session.name } : { loggedIn: false }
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

    const token = signSessionToken(name);
    sendJson(
      res,
      200,
      { ok: true, name },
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

    const feedId = body?.feedId === 'btc' ? 'btc' : 'weather';
    const allowedModes = new Set(['auto', 'primus', 'live-preview', 'fixture']);
    const mode = allowedModes.has(body?.mode) ? body.mode : 'auto';
    const algorithmType = body?.algorithmType === 'mpctls' ? 'mpctls' : 'proxytls';
    const policyOptions = body?.policy && typeof body.policy === 'object' ? body.policy : {};
    const noteHash = computeNoteInputHash({ text, author: session.name, feedId });

    const stages = [];

    // Stage 1: Observe
    const t1 = Date.now();
    let proof;
    try {
      proof = await loadProof({ feedId, mode, algorithmType, noteHash });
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
    const note = writeNote(text, checked, session.name, policy);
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
