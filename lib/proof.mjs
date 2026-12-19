import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ethers } from 'ethers';
import { loadLocalEnv } from './env.mjs';

loadLocalEnv();

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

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
let cachedClient = null;
let cachedClientKey = '';
let initPromise = null;
let attestationQueue = Promise.resolve();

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

export async function getPrimusStatus() {
  loadLocalEnv();
  const PrimusCoreTLS = await getSdkClass();
  const appId = (process.env.PRIMUS_APP_ID || '').trim();
  const appSecret = (process.env.PRIMUS_APP_SECRET || '').trim();
  const algorithmType =
    process.env.PRIMUS_ALGORITHM_TYPE === 'mpctls' ? 'mpctls' : 'proxytls';

  const hasNativeAddon = fs.existsSync(
    path.join(
      process.cwd(),
      'node_modules/@primuslabs/zktls-core-sdk/build/Release/primus-zktls-native.node'
    )
  );

  return {
    sdkInstalled: Boolean(PrimusCoreTLS),
    sdkError: sdkLoadError,
    sdkVersion: '0.3.9',
    backend: hasNativeAddon ? 'native' : 'wasm',
    credentialsConfigured: Boolean(appId && appSecret),
    appIdPreview: appId ? `${appId.slice(0, 6)}...${appId.slice(-4)}` : null,
    defaultAlgorithmType: algorithmType,
    readyForLive: Boolean(PrimusCoreTLS && appId && appSecret),
    padoVerifierAddress: '0x5Ed3176045F68617B0958a61ac1868875C98C14d',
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
    return { valid: false, reason: 'Missing attestation payload' };
  }
  const PrimusCoreTLS = await getSdkClass();
  if (!PrimusCoreTLS) {
    return { valid: false, reason: `Primus SDK unavailable: ${sdkLoadError}` };
  }
  try {
    const verifier = new PrimusCoreTLS();
    const valid = Boolean(verifier.verifyAttestation(attestation));
    return {
      valid,
      reason: valid ? null : 'ECDSA signature did not recover Primus PADO_ADDRESS'
    };
  } catch (err) {
    return { valid: false, reason: err?.message || 'Signature verification threw an error' };
  }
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
    const resolvedAlgo = algorithmType === 'mpctls' ? 'mpctls' : 'proxytls';
    attRequest.setAttMode({ algorithmType: resolvedAlgo, resultType: 'plain' });
    attRequest.setAdditionParams(
      JSON.stringify({
        app: 'GateNote',
        feedId: feed.id,
        noteHash
      })
    );

    const attestation = await zk.startAttestation(attRequest, { timeout: 60000 });
    const sigValid = Boolean(zk.verifyAttestation(attestation));
    if (!sigValid) {
      return {
        ok: false,
        reason: 'Primus verifyAttestation() rejected signature',
        source: 'primus-live',
        attested: false
      };
    }

    if (attestation?.request?.url && attestation.request.url !== feed.url) {
      return {
        ok: false,
        reason: `Attested URL mismatch (${attestation.request.url})`,
        source: 'primus-live',
        attested: false
      };
    }

    const parsedData = normalizeAttestationData(attestation.data);
    const metric = buildFeedMetric(feed, parsedData);
    const observedAt = normalizeTimestampSeconds(attestation.timestamp);

    return {
      ok: true,
      ...metric,
      observed_at: observedAt,
      observed_iso: new Date(observedAt * 1000).toISOString(),
      source: 'primus-live',
      algorithmType: resolvedAlgo,
      attested: true,
      recipient: attestation.recipient || recipient,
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
  const algorithmType =
    options.algorithmType ||
    (process.env.PRIMUS_ALGORITHM_TYPE === 'mpctls' ? 'mpctls' : 'proxytls');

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

export async function verify(proof) {
  if (!proof || proof.ok === false) {
    return { ok: false, reason: proof?.reason || 'Invalid or missing proof' };
  }

  if (proof.feedId === 'btc' || proof.feedId === 'eth') {
    if (!Number.isFinite(Number(proof.price))) {
      return { ok: false, reason: `Invalid ${proof.feedId.toUpperCase()} price value in proof` };
    }
  } else if (!Number.isFinite(Number(proof.temperature))) {
    return { ok: false, reason: 'Invalid temperature value in proof' };
  }

  if (proof.source === 'primus-live') {
    const sigCheck = await verifyPrimusSignatureOffline(proof.attestation);
    if (!sigCheck.valid) {
      return { ok: false, reason: sigCheck.reason || 'Primus signature check failed' };
    }
  }

  return { ok: true, ...proof };
}
