import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { ethers } from 'ethers';
import { loadLocalEnv } from './env.mjs';

loadLocalEnv();

const require = createRequire(import.meta.url);

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
export const PADO_ADDRESS = '0x5Ed3176045F68617B0958a61ac1868875C98C14d';

export const FEEDS = {
  weather: {
    id: 'weather',
    label: 'Dhaka Weather',
    provider: 'Open-Meteo API',
    city: 'Dhaka',
    unit: '°C',
    url: 'https://api.open-meteo.com/v1/forecast?latitude=23.8103&longitude=90.4125&current=temperature_2m,weather_code',
    responseResolves: [
      {
        keyName: 'temperature',
        parseType: 'json',
        parsePath: '$.current.temperature_2m'
      },
      {
        keyName: 'weatherCode',
        parseType: 'json',
        parsePath: '$.current.weather_code'
      },
      {
        keyName: 'observedTime',
        parseType: 'json',
        parsePath: '$.current.time'
      }
    ]
  },
  btc: {
    id: 'btc',
    label: 'BTC/USDT Spot',
    provider: 'OKX Public API',
    symbol: 'BTC-USDT',
    unit: 'USD',
    url: 'https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT',
    responseResolves: [
      {
        keyName: 'lastPrice',
        parseType: 'json',
        parsePath: '$.data[0].last'
      },
      {
        keyName: 'instId',
        parseType: 'json',
        parsePath: '$.data[0].instId'
      }
    ]
  },
  eth: {
    id: 'eth',
    label: 'ETH/USD Spot',
    provider: 'Coinbase Spot API',
    symbol: 'ETH-USD',
    unit: 'USD',
    url: 'https://api.coinbase.com/v2/prices/ETH-USD/spot',
    responseResolves: [
      {
        keyName: 'amount',
        parseType: 'json',
        parsePath: '$.data.amount'
      },
      {
        keyName: 'base',
        parseType: 'json',
        parsePath: '$.data.base'
      }
    ]
  }
};

const WMO_CONDITIONS = {
  0: 'clear_sky',
  1: 'mainly_clear',
  2: 'partly_cloudy',
  3: 'overcast',
  45: 'fog',
  48: 'rime_fog',
  51: 'light_drizzle',
  53: 'drizzle',
  55: 'heavy_drizzle',
  61: 'light_rain',
  63: 'rain',
  65: 'heavy_rain',
  80: 'rain_showers',
  95: 'thunderstorm'
};

let cachedSdkModule = null;
let sdkLoadError = null;
let cachedSdkUtils = null;
let cachedClient = null;
let cachedClientKey = '';
let initPromise = null;
let attestationQueue = Promise.resolve();
let cachedAppQuote = { fetchedAt: 0, value: null };

export function hasNativeAddon() {
  return fs.existsSync(
    path.join(
      process.cwd(),
      'node_modules/@primuslabs/zktls-core-sdk/build/Release/primus-zktls-native.node'
    )
  );
}

function getSdkUtils() {
  if (cachedSdkUtils) return cachedSdkUtils;
  try {
    cachedSdkUtils = require('@primuslabs/zktls-core-sdk/dist/utils.js');
    return cachedSdkUtils;
  } catch {
    return null;
  }
}

export function normalizeWalletAddress(address) {
  if (!address || typeof address !== 'string') return ZERO_ADDRESS;
  const trimmed = address.trim();
  if (!ethers.utils.isAddress(trimmed)) return ZERO_ADDRESS;
  return ethers.utils.getAddress(trimmed);
}

async function getSdkClass() {
  if (cachedSdkModule) return cachedSdkModule;
  if (sdkLoadError) return null;

  try {
    const mod = await import('@primuslabs/zktls-core-sdk');
    const PrimusCoreTLS = mod.PrimusCoreTLS || mod.default?.PrimusCoreTLS || mod.default;
    if (typeof PrimusCoreTLS !== 'function') {
      throw new Error('PrimusCoreTLS export not found in @primuslabs/zktls-core-sdk');
    }
    cachedSdkModule = PrimusCoreTLS;
    return cachedSdkModule;
  } catch (err) {
    sdkLoadError = err?.message || String(err);
    return null;
  }
}

async function getPrimusClient(appId, appSecret) {
  const PrimusCoreTLS = await getSdkClass();
  if (!PrimusCoreTLS) {
    throw new Error(`Primus SDK unavailable: ${sdkLoadError || 'unknown load error'}`);
  }

  const keyHash = crypto
    .createHash('sha256')
    .update(`${appId}:${appSecret}`)
    .digest('hex');

  if (cachedClient && cachedClientKey === keyHash) {
    return cachedClient;
  }

  if (initPromise && cachedClientKey === keyHash) {
    return initPromise;
  }

  cachedClientKey = keyHash;
  initPromise = (async () => {
    const zk = new PrimusCoreTLS();
    await zk.init(appId, appSecret, 'auto');
    cachedClient = zk;
    return zk;
  })().catch((err) => {
    cachedClient = null;
    cachedClientKey = '';
    initPromise = null;
    throw err;
  });

  return initPromise;
}

function enqueueAttestation(fn) {
  const run = attestationQueue.then(fn, fn);
  attestationQueue = run.catch(() => {});
  return run;
}

export function sha256Hex(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return crypto.createHash('sha256').update(text).digest('hex');
}

export function computeNoteInputHash({ text, author, authorAddress, feedId }) {
  return sha256Hex({
    text: String(text || ''),
    author: String(author || 'anonymous'),
    authorAddress: normalizeWalletAddress(authorAddress),
    feedId: String(feedId || 'weather')
  });
}

export async function getPrimusQuotaLive(forceRefresh = false) {
  loadLocalEnv();
  const appId = (process.env.PRIMUS_APP_ID || '').trim();
  if (!appId) return null;
  const now = Date.now();
  if (!forceRefresh && cachedAppQuote.value && now - cachedAppQuote.fetchedAt < 45000) {
    return cachedAppQuote.value;
  }
  try {
    const apiMod = require('@primuslabs/zktls-core-sdk/dist/api/index.js');
    const res = await apiMod.getAppQuote({ appId });
    if (res?.rc === 0 && res?.result) {
      const value = {
        remainingQuota:
          res.result.remainingQuota !== undefined && res.result.remainingQuota !== null
            ? Number(res.result.remainingQuota)
            : null,
        expiryTime: res.result.expiryTime ?? null
      };
      cachedAppQuote = { fetchedAt: now, value };
      return value;
    }
  } catch {
    // Keep cached quote or return null cleanly if network unreachable
  }
  return cachedAppQuote.value;
}

export async function getPrimusStatus() {
  loadLocalEnv();
  const PrimusCoreTLS = await getSdkClass();
  const appId = (process.env.PRIMUS_APP_ID || '').trim();
  const appSecret = (process.env.PRIMUS_APP_SECRET || '').trim();
  const nativeAvailable = hasNativeAddon();
  const algorithmType =
    process.env.PRIMUS_ALGORITHM_TYPE === 'mpctls' && nativeAvailable
      ? 'mpctls'
      : 'proxytls';

  return {
    sdkInstalled: Boolean(PrimusCoreTLS),
    sdkError: sdkLoadError,
    sdkVersion: '0.3.9',
    backend: nativeAvailable ? 'native' : 'wasm',
    mpctlsSupported: nativeAvailable || process.env.ALLOW_WASM_MPCTLS === 'true',
    credentialsConfigured: Boolean(appId && appSecret),
    appIdPreview: appId ? `${appId.slice(0, 6)}...${appId.slice(-4)}` : null,
    defaultAlgorithmType: algorithmType,
    readyForLive: Boolean(PrimusCoreTLS && appId && appSecret),
    padoVerifierAddress: PADO_ADDRESS,
    oauthProviders: {
      x: Boolean((process.env.X_CLIENT_ID || '').trim() && (process.env.X_CLIENT_SECRET || '').trim()),
      discord: Boolean((process.env.DISCORD_CLIENT_ID || '').trim() && (process.env.DISCORD_CLIENT_SECRET || '').trim()),
      gmail: Boolean((process.env.GOOGLE_CLIENT_ID || '').trim() && (process.env.GOOGLE_CLIENT_SECRET || '').trim())
    },
    feeds: Object.values(FEEDS).map(({ id, label, provider, url, unit }) => ({
      id,
      label,
      provider,
      url,
      unit
    }))
  };
}

export async function verifyPrimusSignatureOffline(attestation) {
  if (!attestation || typeof attestation !== 'object') {
    return { valid: false, reason: 'Missing attestation payload', recoveredSigner: null };
  }
  if (!Array.isArray(attestation.signatures) || attestation.signatures.length === 0) {
    return { valid: false, reason: 'Attestation has no ECDSA signatures', recoveredSigner: null };
  }
  const sig = String(attestation.signatures[0] || '').trim();
  if (!sig.startsWith('0x') || sig.length < 130) {
    return { valid: false, reason: 'Malformed attestation ECDSA signature', recoveredSigner: null };
  }
  if (!Array.isArray(attestation.attestors) || attestation.attestors.length === 0) {
    return { valid: false, reason: 'Attestation missing attestors list', recoveredSigner: null };
  }
  const attestorMatch = attestation.attestors.some(
    (entry) => String(entry?.attestorAddr || '').toLowerCase() === PADO_ADDRESS.toLowerCase()
  );
  if (!attestorMatch) {
    return {
      valid: false,
      reason: 'Attestor address in envelope does not match Primus PADO_ADDRESS',
      recoveredSigner: null
    };
  }
  if (!attestation.request || typeof attestation.request !== 'object') {
    return { valid: false, reason: 'Attestation missing request descriptor', recoveredSigner: null };
  }
  const resolves = attestation.reponseResolve || attestation.responseResolve;
  if (!Array.isArray(resolves) || resolves.length === 0) {
    return { valid: false, reason: 'Attestation missing responseResolve definitions', recoveredSigner: null };
  }

  const PrimusCoreTLS = await getSdkClass();
  if (!PrimusCoreTLS) {
    return { valid: false, reason: `Primus SDK unavailable: ${sdkLoadError}`, recoveredSigner: null };
  }

  try {
    const utils = getSdkUtils();
    let recoveredSigner = null;
    if (utils?.encodeAttestation) {
      const encoded = utils.encodeAttestation(attestation);
      recoveredSigner = ethers.utils.getAddress(ethers.utils.recoverAddress(encoded, sig));
      if (recoveredSigner.toLowerCase() !== PADO_ADDRESS.toLowerCase()) {
        return {
          valid: false,
          reason: `ECDSA recovered ${recoveredSigner}, expected ${PADO_ADDRESS}`,
          recoveredSigner
        };
      }
    }

    const verifier = new PrimusCoreTLS();
    const valid = Boolean(verifier.verifyAttestation(attestation));
    return {
      valid,
      recoveredSigner: valid ? (recoveredSigner || PADO_ADDRESS) : recoveredSigner,
      reason: valid ? null : 'ECDSA signature did not recover Primus PADO_ADDRESS'
    };
  } catch (err) {
    return {
      valid: false,
      recoveredSigner: null,
      reason: err?.message || 'Signature verification threw an error'
    };
  }
}

export async function verifyAttestationSemantics(attestation, expected = {}) {
  const sigCheck = await verifyPrimusSignatureOffline(attestation);
  if (!sigCheck.valid) {
    return {
      valid: false,
      reason: sigCheck.reason,
      recoveredSigner: sigCheck.recoveredSigner,
      checks: {
        ecdsaSignature: false,
        attestorAddress: false,
        timestampValid: false,
        urlAndMethod: false,
        responseResolves: false,
        dataParse: false,
        recipientMatch: false,
        additionParamsBinding: false,
        valueMatch: false
      }
    };
  }

  // Validate additionParams JSON
  let addParams = {};
  if (typeof attestation.additionParams === 'string' && attestation.additionParams.trim()) {
    try {
      addParams = JSON.parse(attestation.additionParams);
    } catch {
      return {
        valid: false,
        reason: 'Attestation additionParams is not valid JSON',
        recoveredSigner: sigCheck.recoveredSigner,
        checks: {
          ecdsaSignature: true,
          attestorAddress: true,
          timestampValid: false,
          urlAndMethod: false,
          responseResolves: false,
          dataParse: false,
          recipientMatch: false,
          additionParamsBinding: false,
          valueMatch: false
        }
      };
    }
  } else if (attestation.additionParams && typeof attestation.additionParams === 'object') {
    addParams = attestation.additionParams;
  }

  // Determine feed config
  const inferredFeed =
    (expected.feedId && FEEDS[expected.feedId]) ||
    (addParams?.feedId && FEEDS[addParams.feedId]) ||
    Object.values(FEEDS).find((f) => f.url === attestation.request?.url) ||
    null;

  if (!inferredFeed) {
    return {
      valid: false,
      reason: 'Attestation request URL / feedId does not match any supported GateNote feed',
      recoveredSigner: sigCheck.recoveredSigner,
      checks: {
        ecdsaSignature: true,
        attestorAddress: true,
        timestampValid: false,
        urlAndMethod: false,
        responseResolves: false,
        dataParse: false,
        recipientMatch: false,
        additionParamsBinding: false,
        valueMatch: false
      }
    };
  }

  // Timestamp checks
  const rawTs = Number(attestation.timestamp);
  const nowSec = Math.floor(Date.now() / 1000);
  const observedAt = Number.isFinite(rawTs) && rawTs > 0
    ? (rawTs > 1e12 ? Math.floor(rawTs / 1000) : Math.floor(rawTs))
    : NaN;
  const timestampNotFuture = Number.isFinite(observedAt) && observedAt <= nowSec + 300;
  const observedAtMatches =
    expected.observedAt === undefined ||
    (Number.isFinite(observedAt) && observedAt === Number(expected.observedAt));
  const timestampValid = timestampNotFuture && observedAtMatches;

  // Request URL + method checks
  const methodOk = String(attestation.request?.method || '').toUpperCase() === 'GET';
  const urlOk = attestation.request?.url === inferredFeed.url;
  const urlAndMethod = methodOk && urlOk;

  // ResponseResolves checks
  const resolves = attestation.reponseResolve || attestation.responseResolve || [];
  const responseResolves = inferredFeed.responseResolves.every((reqRes) =>
    resolves.some(
      (actual) =>
        actual?.keyName === reqRes.keyName &&
        actual?.parsePath === reqRes.parsePath
    )
  );

  // Data parse & value consistency check
  let metric = null;
  let dataParse = false;
  let valueMatch = true;
  try {
    const parsedData = normalizeAttestationData(attestation.data);
    metric = buildFeedMetric(inferredFeed, parsedData);
    dataParse = true;
    if (expected.value !== undefined && expected.value !== null) {
      const signedVal = inferredFeed.id === 'weather' ? Number(metric.temperature) : Number(metric.price);
      valueMatch = Math.abs(signedVal - Number(expected.value)) <= 1e-9;
    }
  } catch {
    dataParse = false;
    valueMatch = false;
  }

  // Recipient binding check
  const actualRecipient = normalizeWalletAddress(attestation.recipient);
  const recipientMatch =
    expected.userAddress === undefined ||
    actualRecipient === normalizeWalletAddress(expected.userAddress);

  // additionParams app, feedId & noteHash binding check
  const appOk = addParams?.app === 'GateNote';
  const feedParamOk = addParams?.feedId === inferredFeed.id;
  const noteHashOk =
    !expected.noteHash || addParams?.noteHash === expected.noteHash;
  const additionParamsBinding = appOk && feedParamOk && noteHashOk;

  const checks = {
    ecdsaSignature: true,
    attestorAddress: true,
    timestampValid,
    urlAndMethod,
    responseResolves,
    dataParse,
    recipientMatch,
    additionParamsBinding,
    valueMatch
  };

  let reason = null;
  if (!urlAndMethod) reason = `Attested URL/method mismatch (got ${attestation.request?.url})`;
  else if (!responseResolves) reason = 'Attestation responseResolve extractors do not match feed specification';
  else if (!dataParse) reason = 'Could not parse attested data payload for feed';
  else if (!valueMatch) reason = 'Stored note value does not match value inside Primus attestation';
  else if (!timestampValid) reason = 'Attestation timestamp invalid or tampered';
  else if (!recipientMatch) reason = `Attestation recipient (${actualRecipient}) does not match author wallet`;
  else if (!additionParamsBinding) reason = 'Attestation additionParams/noteHash does not match this note';

  const valid = Object.values(checks).every(Boolean);
  return {
    valid,
    reason,
    checks,
    recoveredSigner: sigCheck.recoveredSigner,
    metric,
    observedAt,
    recipient: actualRecipient,
    additionParams: addParams
  };
}

function normalizeAttestationData(rawData) {
  if (rawData && typeof rawData === 'object') return rawData;
  if (typeof rawData === 'string') {
    try {
      return JSON.parse(rawData);
    } catch {
      return { raw: rawData };
    }
  }
  return {};
}

function normalizeTimestampSeconds(ts) {
  const num = Number(ts);
  if (!Number.isFinite(num) || num <= 0) return Math.floor(Date.now() / 1000);
  return num > 1e12 ? Math.floor(num / 1000) : Math.floor(num);
}

function buildFeedMetric(feed, dataObj) {
  if (feed.id === 'btc') {
    const price = Number(dataObj.lastPrice ?? dataObj.price ?? dataObj.last);
    if (!Number.isFinite(price)) {
      throw new Error('Could not parse BTC price from response');
    }
    return {
      feedId: 'btc',
      feedLabel: feed.label,
      provider: feed.provider,
      symbol: dataObj.instId || feed.symbol,
      price,
      unit: feed.unit,
      condition: 'spot_market'
    };
  }

  if (feed.id === 'eth') {
    const price = Number(dataObj.amount ?? dataObj.price);
    if (!Number.isFinite(price)) {
      throw new Error('Could not parse ETH price from response');
    }
    return {
      feedId: 'eth',
      feedLabel: feed.label,
      provider: feed.provider,
      symbol: feed.symbol,
      price,
      unit: feed.unit,
      condition: 'spot_market'
    };
  }

  const temperature = Number(dataObj.temperature ?? dataObj.temperature_2m);
  if (!Number.isFinite(temperature)) {
    throw new Error('Could not parse temperature from response');
  }
  const code = Number(dataObj.weatherCode ?? dataObj.weather_code);
  return {
    feedId: 'weather',
    feedLabel: feed.label,
    provider: feed.provider,
    city: feed.city,
    temperature,
    unit: feed.unit,
    condition: WMO_CONDITIONS[code] || 'live_observation'
  };
}

function loadArchivedFixture(userAddress = ZERO_ADDRESS) {
  const fixturePath = path.join(process.cwd(), 'fixtures/sample.json');
  const raw = fs.readFileSync(fixturePath, 'utf8');
  const sample = JSON.parse(raw);

  return {
    ok: true,
    feedId: 'weather',
    feedLabel: 'Dhaka Weather (Fixture)',
    provider: 'fixtures/sample.json',
    city: sample.city || 'Dhaka',
    temperature: Number(sample.temperature),
    unit: '°C',
    condition: sample.condition || 'partly_cloudy',
    observed_at: Number(sample.observed_at),
    observed_iso: new Date(Number(sample.observed_at) * 1000).toISOString(),
    source: 'demo-fixture',
    attested: false,
    recipient: normalizeWalletAddress(userAddress),
    evidenceDigest: sample.digest || sha256Hex(sample),
    attestation: null
  };
}

async function loadLivePreview(feed, userAddress = ZERO_ADDRESS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(feed.url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`Upstream HTTP ${res.status} from ${feed.provider}`);
    }
    const json = await res.json();

    let extracted;
    if (feed.id === 'btc') {
      extracted = {
        lastPrice: json?.data?.[0]?.last,
        instId: json?.data?.[0]?.instId
      };
    } else if (feed.id === 'eth') {
      extracted = {
        amount: json?.data?.amount,
        base: json?.data?.base
      };
    } else {
      extracted = {
        temperature: json?.current?.temperature_2m,
        weatherCode: json?.current?.weather_code,
        observedTime: json?.current?.time
      };
    }

    const metric = buildFeedMetric(feed, extracted);
    const observedAt = Math.floor(Date.now() / 1000);
    const recipient = normalizeWalletAddress(userAddress);

    return {
      ok: true,
      ...metric,
      observed_at: observedAt,
      observed_iso: new Date(observedAt * 1000).toISOString(),
      source: 'live-preview',
      attested: false,
      recipient,
      evidenceDigest: sha256Hex({
        url: feed.url,
        extracted,
        observedAt,
        recipient
      }),
      attestation: null
    };
  } finally {
    clearTimeout(timer);
  }
}

async function loadPrimusAttestation(
  feed,
  { algorithmType = 'proxytls', noteHash = '', userAddress = ZERO_ADDRESS } = {}
) {
  const appId = (process.env.PRIMUS_APP_ID || '').trim();
  const appSecret = (process.env.PRIMUS_APP_SECRET || '').trim();

  if (!appId || !appSecret) {
    throw new Error(
      'PRIMUS_APP_ID and PRIMUS_APP_SECRET are not configured. Add them to .env or Vercel environment variables.'
    );
  }

  const resolvedAlgo = algorithmType === 'mpctls' ? 'mpctls' : 'proxytls';
  if (resolvedAlgo === 'mpctls' && !hasNativeAddon() && process.env.ALLOW_WASM_MPCTLS !== 'true') {
    const err = new Error(
      'mpctls mode requires the native C++ backend and times out in serverless WASM. Switch Primus algorithm to proxytls.'
    );
    err.statusCode = 400;
    throw err;
  }

  const recipient = normalizeWalletAddress(userAddress);

  return enqueueAttestation(async () => {
    const zk = await getPrimusClient(appId, appSecret);
    const request = {
      url: feed.url,
      method: 'GET',
      header: { Accept: 'application/json' },
      body: ''
    };

    const attRequest = zk.generateRequestParams(request, feed.responseResolves, {
      userAddress: recipient
    });
    attRequest.setAttMode({ algorithmType: resolvedAlgo, resultType: 'plain' });
    attRequest.setAdditionParams(
      JSON.stringify({
        app: 'GateNote',
        feedId: feed.id,
        noteHash
      })
    );

    let attestation;
    try {
      attestation = await zk.startAttestation(attRequest, { timeout: 45000 });
    } catch (err) {
      const code = String(err?.code || '');
      const msg = String(err?.message || err || '');
      if (code === '-1002003' || code === '-1002005' || /quota/i.test(msg)) {
        const quotaErr = new Error('Primus developer quota is exhausted or expired.');
        quotaErr.statusCode = 429;
        throw quotaErr;
      }
      if (/too many requests/i.test(msg)) {
        const rateErr = new Error('Primus attestor rate limit hit. Please wait 20 seconds and try again.');
        rateErr.statusCode = 429;
        throw rateErr;
      }
      throw err;
    }

    const semantic = await verifyAttestationSemantics(attestation, {
      feedId: feed.id,
      userAddress: recipient,
      noteHash
    });
    if (!semantic.valid) {
      return {
        ok: false,
        reason: semantic.reason || 'Primus attestation failed cryptographic checks',
        checks: semantic.checks,
        source: 'primus-live',
        attested: false
      };
    }

    return {
      ok: true,
      ...semantic.metric,
      observed_at: semantic.observedAt,
      observed_iso: new Date(semantic.observedAt * 1000).toISOString(),
      source: 'primus-live',
      algorithmType: resolvedAlgo,
      attested: true,
      recoveredSigner: semantic.recoveredSigner,
      recipient: semantic.recipient || recipient,
      evidenceDigest: sha256Hex(attestation),
      attestation
    };
  });
}

export async function loadProof(options = {}) {
  loadLocalEnv();
  const feed = FEEDS[options.feedId] || FEEDS.weather;
  const requestedMode = options.mode || 'auto';
  const userAddress = normalizeWalletAddress(options.userAddress);
  const nativeAvailable = hasNativeAddon();
  const algorithmType =
    options.algorithmType ||
    (process.env.PRIMUS_ALGORITHM_TYPE === 'mpctls' && nativeAvailable ? 'mpctls' : 'proxytls');

  const hasCredentials = Boolean(
    (process.env.PRIMUS_APP_ID || '').trim() &&
    (process.env.PRIMUS_APP_SECRET || '').trim()
  );

  if (requestedMode === 'primus' || (requestedMode === 'auto' && hasCredentials)) {
    return loadPrimusAttestation(feed, {
      algorithmType,
      noteHash: options.noteHash || '',
      userAddress
    });
  }

  if (requestedMode === 'live-preview') {
    return loadLivePreview(feed, userAddress);
  }

  if (requestedMode === 'fixture' || requestedMode === 'auto') {
    if ((feed.id === 'btc' || feed.id === 'eth') && requestedMode === 'auto') {
      return loadLivePreview(feed, userAddress);
    }
    return loadArchivedFixture(userAddress);
  }

  return loadArchivedFixture(userAddress);
}

export async function verify(proof, expected = {}) {
  if (!proof || proof.ok === false) {
    return { ok: false, reason: proof?.reason || 'Invalid or missing proof' };
  }

  const feed = FEEDS[proof.feedId];
  if (!feed) {
    return { ok: false, reason: `Unsupported feedId: ${proof.feedId}` };
  }

  const value = proof.feedId === 'btc' || proof.feedId === 'eth' ? Number(proof.price) : Number(proof.temperature);
  if (!Number.isFinite(value)) {
    return { ok: false, reason: `Invalid ${proof.feedId} value in proof` };
  }

  if (proof.source === 'primus-live' || proof.attested === true) {
    if (!proof.attestation || typeof proof.attestation !== 'object') {
      return { ok: false, reason: 'Primus attestation envelope is missing' };
    }
    if (proof.evidenceDigest !== sha256Hex(proof.attestation)) {
      return { ok: false, reason: 'Evidence digest mismatch against Primus attestation' };
    }
    const semantic = await verifyAttestationSemantics(proof.attestation, {
      feedId: proof.feedId,
      userAddress: expected.userAddress ?? proof.recipient,
      noteHash: expected.noteHash,
      observedAt: proof.observed_at,
      value
    });
    if (!semantic.valid) {
      return {
        ok: false,
        reason: semantic.reason || 'Primus signature or binding check failed',
        checks: semantic.checks
      };
    }
    return {
      ok: true,
      ...proof,
      verificationChecks: semantic.checks,
      recoveredSigner: semantic.recoveredSigner
    };
  }

  return { ok: true, ...proof };
}

export async function verifyStandaloneProofPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, valid: false, reason: 'Request body must be a JSON object' };
  }

  const att = payload.attestation;
  if (!att || typeof att !== 'object') {
    return { ok: false, valid: false, reason: 'Missing attestation object' };
  }

  let expectedNoteHash = payload.noteHash || '';
  if (!expectedNoteHash && payload.text !== undefined) {
    expectedNoteHash = computeNoteInputHash({
      text: payload.text,
      author: payload.author || 'anonymous',
      authorAddress: payload.authorAddress || payload.recipient || ZERO_ADDRESS,
      feedId: payload.feedId || 'weather'
    });
  }

  const semantic = await verifyAttestationSemantics(att, {
    feedId: payload.feedId,
    userAddress: payload.userAddress ?? payload.recipient,
    noteHash: expectedNoteHash || undefined,
    value: payload.value
  });

  return {
    ok: true,
    valid: semantic.valid,
    reason: semantic.reason,
    recoveredSigner: semantic.recoveredSigner,
    padoVerifierAddress: PADO_ADDRESS,
    evidenceDigest: sha256Hex(att),
    observedAt: semantic.observedAt,
    recipient: semantic.recipient,
    metric: semantic.metric,
    additionParams: semantic.additionParams,
    checks: semantic.checks
  };
}
