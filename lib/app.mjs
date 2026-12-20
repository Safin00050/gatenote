import crypto from 'node:crypto';
import { ethers } from 'ethers';
import { loadLocalEnv } from './env.mjs';
import {
  computeNoteInputHash,
  FEEDS,
  getPrimusStatus,
  hasNativeAddon,
  loadProof,
  normalizeWalletAddress,
  verify,
  verifyStandaloneProofPayload,
  ZERO_ADDRESS
} from './proof.mjs';
import { evaluatePolicy, validatePolicyOptions } from './policy.mjs';
import { getNotes, verifyNoteReceipt, writeNote } from './notes.mjs';
import { getStorageInfo } from './store.mjs';
import {
  getClientFingerprint,
  getQuotaStatusForRequest,
  guardPrimusLiveRequest,
  issuePowChallenge
} from './quota.mjs';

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

function signSessionToken({
  name,
  address = ZERO_ADDRESS,
  authType = 'operator',
  provider = 'name',
  verifiedAuth = false
}) {
  return signPayload({
    name,
    address: normalizeWalletAddress(address),
    authType,
    provider,
    verifiedAuth: Boolean(verifiedAuth),
    exp: Date.now() + 86400 * 1000
  });
}

function verifySessionToken(token) {
  const parsed = verifyPayload(token);
  if (!parsed?.name) return null;
  const allowedProviders = new Set(['wallet', 'name', 'x', 'discord', 'gmail']);
  return {
    name: String(parsed.name),
    address: normalizeWalletAddress(parsed.address),
    authType: parsed.authType === 'wallet' ? 'wallet' : parsed.authType === 'social' ? 'social' : 'operator',
    provider: allowedProviders.has(parsed.provider) ? parsed.provider : 'name',
    verifiedAuth: Boolean(parsed.verifiedAuth)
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
    authType: session.authType,
    provider: session.provider,
    verifiedAuth: Boolean(session.verifiedAuth)
  };
}

function getBaseOrigin(req) {
  const proto = req.headers?.['x-forwarded-proto'] || 'http';
  const host = req.headers?.['x-forwarded-host'] || req.headers?.host || '127.0.0.1:8789';
  return `${proto}://${host}`;
}

function sanitizeOAuthRedirect(res, path = '/') {
  res.writeHead(302, { Location: path });
  res.end();
}

export async function handleApiRequest(req, res) {
  res.setHeader('Access-Control-Allow-Origin', req.headers?.origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-gatenote-owner-key');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return true;
  }

  const pathname = new URL(req.url || '/', `http://${req.headers?.host || 'localhost'}`).pathname;
  const session = getSession(req);

  if (pathname === '/api/status' && req.method === 'GET') {
    const [status, quota] = await Promise.all([
      getPrimusStatus(),
      getQuotaStatusForRequest(req, session, EPHEMERAL_SECRET)
    ]);
    sendJson(res, 200, {
      ...status,
      storage: getStorageInfo(),
      quota
    });
    return true;
  }

  if (pathname === '/api/quota' && req.method === 'GET') {
    const quota = await getQuotaStatusForRequest(req, session, EPHEMERAL_SECRET);
    sendJson(res, 200, {
      ok: true,
      storage: getStorageInfo(),
      ...quota
    });
    return true;
  }

  if (pathname === '/api/auth/pow' && req.method === 'POST') {
    const { ipHash } = getClientFingerprint(req, session, EPHEMERAL_SECRET);
    const challenge = issuePowChallenge(ipHash, EPHEMERAL_SECRET);
    sendJson(res, 200, { ok: true, ...challenge });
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
      authType: 'wallet',
      provider: walletLabel || 'wallet',
      verifiedAuth: true
    });

    sendJson(
      res,
      200,
      {
        ok: true,
        name,
        address: recovered,
        authType: 'wallet',
        provider: walletLabel || 'wallet',
        verifiedAuth: true
      },
      {
        'Set-Cookie': `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`
      }
    );
    return true;
  }

  if (pathname.startsWith('/api/auth/oauth/') && req.method === 'GET') {
    const provider = pathname.split('/').pop();
    const origin = getBaseOrigin(req);
    const redirectUri = `${origin}/api/auth/callback/${provider}`;
    const stateNonce = crypto.randomBytes(12).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const stateToken = signPayload({
      provider,
      stateNonce,
      codeVerifier,
      exp: Date.now() + 10 * 60 * 1000
    });

    let authUrl = '';
    if (provider === 'gmail' && process.env.GOOGLE_CLIENT_ID) {
      const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      u.searchParams.set('client_id', process.env.GOOGLE_CLIENT_ID.trim());
      u.searchParams.set('redirect_uri', redirectUri);
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('scope', 'openid email profile');
      u.searchParams.set('state', stateToken);
      authUrl = u.toString();
    } else if (provider === 'discord' && process.env.DISCORD_CLIENT_ID) {
      const u = new URL('https://discord.com/api/oauth2/authorize');
      u.searchParams.set('client_id', process.env.DISCORD_CLIENT_ID.trim());
      u.searchParams.set('redirect_uri', redirectUri);
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('scope', 'identify');
      u.searchParams.set('state', stateToken);
      authUrl = u.toString();
    } else if (provider === 'x' && process.env.X_CLIENT_ID) {
      const challenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
      const u = new URL('https://twitter.com/i/oauth2/authorize');
      u.searchParams.set('client_id', process.env.X_CLIENT_ID.trim());
      u.searchParams.set('redirect_uri', redirectUri);
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('scope', 'users.read tweet.read');
      u.searchParams.set('state', stateToken);
      u.searchParams.set('code_challenge', challenge);
      u.searchParams.set('code_challenge_method', 'S256');
      authUrl = u.toString();
    }

    if (!authUrl) {
      sendJson(res, 400, {
        ok: false,
        error: `OAuth credentials for ${provider} are not configured on this server.`
      });
      return true;
    }

    res.writeHead(302, { Location: authUrl });
    res.end();
    return true;
  }

  if (pathname.startsWith('/api/auth/callback/') && req.method === 'GET') {
    const provider = pathname.split('/').pop();
    const urlObj = new URL(req.url || '/', getBaseOrigin(req));
    const code = urlObj.searchParams.get('code');
    const stateParam = urlObj.searchParams.get('state');
    const parsedState = verifyPayload(stateParam);

    if (!code || !parsedState || parsedState.provider !== provider) {
      sanitizeOAuthRedirect(res, '/?authError=oauth_state_invalid');
      return true;
    }

    const redirectUri = `${getBaseOrigin(req)}/api/auth/callback/${provider}`;
    try {
      let displayName = '';
      if (provider === 'gmail' && process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
        const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: process.env.GOOGLE_CLIENT_ID.trim(),
            client_secret: process.env.GOOGLE_CLIENT_SECRET.trim(),
            redirect_uri: redirectUri,
            grant_type: 'authorization_code'
          })
        });
        const tok = await tokenRes.json();
        const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
          headers: { Authorization: `Bearer ${tok.access_token}` }
        });
        const profile = await userRes.json();
        displayName = profile.email || profile.name || 'Gmail User';
      } else if (provider === 'discord' && process.env.DISCORD_CLIENT_ID && process.env.DISCORD_CLIENT_SECRET) {
        const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: process.env.DISCORD_CLIENT_ID.trim(),
            client_secret: process.env.DISCORD_CLIENT_SECRET.trim(),
            redirect_uri: redirectUri,
            grant_type: 'authorization_code'
          })
        });
        const tok = await tokenRes.json();
        const userRes = await fetch('https://discord.com/api/users/@me', {
          headers: { Authorization: `Bearer ${tok.access_token}` }
        });
        const profile = await userRes.json();
        displayName = profile.username ? `@${profile.username}` : 'Discord User';
      } else if (provider === 'x' && process.env.X_CLIENT_ID && process.env.X_CLIENT_SECRET) {
        const basic = Buffer.from(
          `${process.env.X_CLIENT_ID.trim()}:${process.env.X_CLIENT_SECRET.trim()}`
        ).toString('base64');
        const tokenRes = await fetch('https://api.twitter.com/2/oauth2/token', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Authorization: `Basic ${basic}`
          },
          body: new URLSearchParams({
            code,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
            code_verifier: parsedState.codeVerifier
          })
        });
        const tok = await tokenRes.json();
        const userRes = await fetch('https://api.twitter.com/2/users/me', {
          headers: { Authorization: `Bearer ${tok.access_token}` }
        });
        const profile = await userRes.json();
        displayName = profile?.data?.username ? `@${profile.data.username}` : 'X User';
      }

      if (!displayName) {
        sanitizeOAuthRedirect(res, '/?authError=oauth_profile_failed');
        return true;
      }

      const sidToken = signSessionToken({
        name: displayName,
        address: ZERO_ADDRESS,
        authType: 'social',
        provider,
        verifiedAuth: true
      });
      res.writeHead(302, {
        Location: '/',
        'Set-Cookie': `sid=${sidToken}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`
      });
      res.end();
      return true;
    } catch {
      sanitizeOAuthRedirect(res, '/?authError=oauth_exchange_failed');
      return true;
    }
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
        error: 'Please enter a valid name or account handle (2 to 64 characters).'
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

    const allowedSocial = new Set(['x', 'discord', 'gmail']);
    const provider = allowedSocial.has(body?.provider) ? body.provider : 'name';
    const authType = provider === 'name' ? 'operator' : 'social';

    if (provider === 'gmail' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(name)) {
      sendJson(res, 400, {
        ok: false,
        error: 'Please enter a valid email address (for example, name@gmail.com).'
      });
      return true;
    }

    const address = rawAddr ? ethers.utils.getAddress(rawAddr) : ZERO_ADDRESS;
    const token = signSessionToken({
      name,
      address,
      authType,
      provider,
      verifiedAuth: false
    });
    sendJson(
      res,
      200,
      {
        ok: true,
        name,
        address: address !== ZERO_ADDRESS ? address : null,
        authType,
        provider,
        verifiedAuth: false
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
    const notes = await getNotes();
    sendJson(res, 200, notes);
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
    const result = await verifyNoteReceipt(body?.id, body?.note);
    sendJson(res, result.ok ? 200 : 404, result);
    return true;
  }

  if (pathname === '/api/proof/verify' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
      return true;
    }
    if (body?.id || body?.note) {
      const result = await verifyNoteReceipt(body?.id, body?.note);
      sendJson(res, result.ok ? 200 : 404, result);
      return true;
    }
    const standalone = await verifyStandaloneProofPayload(body);
    sendJson(res, standalone.ok ? 200 : 400, standalone);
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

    const allowedFeeds = new Set(Object.keys(FEEDS));
    const feedId = allowedFeeds.has(body?.feedId) ? body.feedId : 'weather';
    const allowedModes = new Set(['auto', 'primus', 'live-preview', 'fixture']);
    const mode = allowedModes.has(body?.mode) ? body.mode : 'auto';
    const algorithmType = body?.algorithmType === 'mpctls' ? 'mpctls' : 'proxytls';
    const policyOptions = body?.policy && typeof body.policy === 'object' ? body.policy : {};

    const policyValidation = validatePolicyOptions(feedId, policyOptions);
    if (!policyValidation.valid) {
      sendJson(res, 400, { ok: false, reason: policyValidation.reason });
      return true;
    }

    const hasCredentials = Boolean(
      (process.env.PRIMUS_APP_ID || '').trim() &&
      (process.env.PRIMUS_APP_SECRET || '').trim()
    );
    const willUsePrimus = mode === 'primus' || (mode === 'auto' && hasCredentials);

    if (willUsePrimus && algorithmType === 'mpctls' && !hasNativeAddon() && process.env.ALLOW_WASM_MPCTLS !== 'true') {
      sendJson(res, 400, {
        ok: false,
        reason: 'mpctls requires the native C++ backend and times out in serverless WASM. Use proxytls for live Primus proofs.'
      });
      return true;
    }

    if (willUsePrimus) {
      const quotaGate = await guardPrimusLiveRequest(req, session, body, EPHEMERAL_SECRET);
      if (!quotaGate.allowed) {
        const headers = quotaGate.retryAfter
          ? { 'Retry-After': String(quotaGate.retryAfter) }
          : {};
        sendJson(
          res,
          quotaGate.statusCode || 429,
          {
            ok: false,
            code: quotaGate.code,
            reason: quotaGate.reason,
            quota: quotaGate.quota
          },
          headers
        );
        return true;
      }
    }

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
      const status = err?.statusCode === 429 ? 429 : err?.statusCode === 400 ? 400 : 200;
      stages.push({
        id: 'observe',
        label: 'Observe',
        ok: false,
        ms: Date.now() - t1,
        detail: msg
      });
      sendJson(res, status, {
        ok: false,
        reason: msg,
        source: mode,
        stages,
        quota: await getQuotaStatusForRequest(req, session, EPHEMERAL_SECRET)
      });
      return true;
    }

    // Stage 2: Verify
    const t2 = Date.now();
    const checked = await verify(proof, { noteHash, userAddress });
    stages.push({
      id: 'verify',
      label: 'Verify',
      ok: checked.ok,
      ms: Date.now() - t2,
      detail: checked.ok
        ? checked.attested
          ? 'Primus ECDSA + noteHash verified'
          : 'Payload integrity checked (non-attested mode)'
        : checked.reason
    });

    if (!checked.ok) {
      sendJson(res, 200, {
        ok: false,
        reason: checked.reason,
        source: proof?.source || mode,
        proof,
        stages,
        quota: await getQuotaStatusForRequest(req, session, EPHEMERAL_SECRET)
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
        stages,
        quota: await getQuotaStatusForRequest(req, session, EPHEMERAL_SECRET)
      });
      return true;
    }

    // Stage 4: Record (Evidence-bound note)
    const t4 = Date.now();
    let note;
    try {
      note = await writeNote(text, checked, session.name, policy, {
        authorAddress: userAddress,
        authType: session.authType,
        authProvider: session.provider,
        verifiedAuth: session.verifiedAuth
      });
    } catch (err) {
      const msg = err?.message || 'Could not record note receipt';
      stages.push({
        id: 'record',
        label: 'Record',
        ok: false,
        ms: Date.now() - t4,
        detail: msg
      });
      sendJson(res, 409, {
        ok: false,
        reason: msg,
        source: checked.source,
        proof: checked,
        policy,
        stages
      });
      return true;
    }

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
      stages,
      quota: await getQuotaStatusForRequest(req, session, EPHEMERAL_SECRET)
    });
    return true;
  }

  return false;
}
