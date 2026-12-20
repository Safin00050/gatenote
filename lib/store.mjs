import fs from 'node:fs';
import path from 'node:path';
import { get as blobGet, list as blobList, put as blobPut } from '@vercel/blob';
import { Redis } from '@upstash/redis';

const NOTES_INDEX_KEY = 'gatenote:notes:idx';
const NOTE_KEY_PREFIX = 'gatenote:note:';
const USED_ATTESTATION_PREFIX = 'gatenote:att_used:';
const QUOTA_PREFIX = 'gatenote:quota:';

const BLOB_NOTES_PREFIX = 'gatenote/notes/';
const BLOB_USED_PREFIX = 'gatenote/used/';
const BLOB_QUOTA_STATE_PATH = 'gatenote/state/quota.json';

const MAX_STORED_NOTES = 250;
const ATTESTATION_TTL_SEC = 30 * 86400;

let cachedRedis = null;
let cachedRedisKey = '';
let memoryNotes = [];
const memoryCounters = new Map();
const memoryCooldowns = new Map();
const memoryUsedAttestations = new Set();
let fileWriteQueue = Promise.resolve();
let blobQuotaQueue = Promise.resolve();

function getRedisCredentials() {
  const url = (
    process.env.UPSTASH_REDIS_REST_URL ||
    process.env.KV_REST_API_URL ||
    ''
  ).trim();
  const token = (
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.KV_REST_API_TOKEN ||
    ''
  ).trim();
  if (!url || !token) return null;
  return { url, token };
}

function getRedisClient() {
  const creds = getRedisCredentials();
  if (!creds) return null;
  const key = `${creds.url}:${creds.token.slice(0, 8)}`;
  if (!cachedRedis || cachedRedisKey !== key) {
    cachedRedis = new Redis({ url: creds.url, token: creds.token });
    cachedRedisKey = key;
  }
  return cachedRedis;
}

function hasBlobStorage() {
  if (process.env.GATENOTE_DISABLE_BLOB === 'true') return false;
  return Boolean((process.env.BLOB_READ_WRITE_TOKEN || '').trim());
}

function getBlobAccess() {
  return process.env.GATENOTE_BLOB_ACCESS === 'public' ? 'public' : 'private';
}

function getDataPaths() {
  const dir = process.env.GATENOTE_DATA_DIR || path.join(process.cwd(), '.data');
  return {
    dir,
    notesFile: path.join(dir, 'notes.json'),
    stateFile: path.join(dir, 'quota-state.json')
  };
}

function canUseLocalDisk() {
  return !process.env.VERCEL;
}

export function getStorageInfo() {
  if (getRedisClient()) {
    return {
      durable: true,
      backend: 'upstash-redis',
      label: 'Upstash Redis (Durable)'
    };
  }
  if (hasBlobStorage()) {
    return {
      durable: true,
      backend: 'vercel-blob',
      label: 'Vercel Blob (Durable)'
    };
  }
  if (canUseLocalDisk()) {
    return {
      durable: true,
      backend: 'local-file',
      label: 'Local Disk (.data)'
    };
  }
  return {
    durable: false,
    backend: 'memory-ephemeral',
    label: 'Memory Only (Connect Blob or Redis for durability)'
  };
}

function enqueueFileTask(fn) {
  const next = fileWriteQueue.then(fn, fn);
  fileWriteQueue = next.catch(() => {});
  return next;
}

function enqueueBlobQuotaTask(fn) {
  const next = blobQuotaQueue.then(fn, fn);
  blobQuotaQueue = next.catch(() => {});
  return next;
}

function readJsonFileSafe(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch {
    // Ignore corrupt file and fall back cleanly
  }
  return fallback;
}

function writeJsonAtomic(dir, filePath, value) {
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmpFile, filePath);
}

async function readBlobJson(pathname) {
  const access = getBlobAccess();
  try {
    const res = await blobGet(pathname, { access, useCache: false });
    if (!res || res.statusCode !== 200 || !res.stream) return null;
    const text = await new Response(res.stream).text();
    return {
      data: JSON.parse(text),
      etag: res.blob?.etag || null
    };
  } catch (err) {
    if (err?.name === 'BlobNotFoundError' || err?.status === 404) {
      return null;
    }
    throw err;
  }
}

async function readBlobStateWithEtag() {
  const res = await readBlobJson(BLOB_QUOTA_STATE_PATH);
  if (!res) {
    return {
      etag: null,
      state: { counters: {}, cooldowns: {} }
    };
  }
  return {
    etag: res.etag,
    state: {
      counters: res.data?.counters && typeof res.data.counters === 'object' ? res.data.counters : {},
      cooldowns: res.data?.cooldowns && typeof res.data.cooldowns === 'object' ? res.data.cooldowns : {}
    }
  };
}

async function mutateBlobQuotaState(mutator) {
  return enqueueBlobQuotaTask(async () => {
    const access = getBlobAccess();
    for (let attempt = 0; attempt < 5; attempt++) {
      const { etag, state } = await readBlobStateWithEtag();
      pruneStateObject(state);
      const result = mutator(state);
      if (result.skipWrite) {
        return result.value;
      }
      try {
        await blobPut(BLOB_QUOTA_STATE_PATH, JSON.stringify(state), {
          access,
          contentType: 'application/json',
          addRandomSuffix: false,
          allowOverwrite: true,
          cacheControlMaxAge: 60,
          ...(etag ? { ifMatch: etag } : {})
        });
        return result.value;
      } catch (err) {
        if (err?.name === 'BlobPreconditionFailedError' && attempt < 4) {
          continue;
        }
        throw err;
      }
    }
    throw new Error('Could not persist distributed quota state after retries.');
  });
}

function pruneStateObject(state) {
  const now = Date.now();
  for (const [k, entry] of Object.entries(state.counters || {})) {
    if (!entry || entry.expiresAt <= now) {
      delete state.counters[k];
    }
  }
  for (const [k, expiresAt] of Object.entries(state.cooldowns || {})) {
    if (!expiresAt || expiresAt <= now) {
      delete state.cooldowns[k];
    }
  }
  if (Array.isArray(state.usedAttestations) && state.usedAttestations.length > 1000) {
    state.usedAttestations = state.usedAttestations.slice(-1000);
  }
}

function readLocalState() {
  const { stateFile } = getDataPaths();
  if (!canUseLocalDisk()) {
    return {
      counters: Object.fromEntries(memoryCounters),
      cooldowns: Object.fromEntries(memoryCooldowns),
      usedAttestations: Array.from(memoryUsedAttestations)
    };
  }
  const parsed = readJsonFileSafe(stateFile, {});
  return {
    counters: parsed?.counters && typeof parsed.counters === 'object' ? parsed.counters : {},
    cooldowns: parsed?.cooldowns && typeof parsed.cooldowns === 'object' ? parsed.cooldowns : {},
    usedAttestations: Array.isArray(parsed?.usedAttestations) ? parsed.usedAttestations : []
  };
}

export async function listStoredNotes(limit = 100) {
  const cappedLimit = Math.max(1, Math.min(limit, MAX_STORED_NOTES));
  const redis = getRedisClient();
  if (redis) {
    const ids = await redis.zrange(NOTES_INDEX_KEY, -cappedLimit, -1);
    if (!Array.isArray(ids) || ids.length === 0) return [];
    const keys = ids.map((id) => `${NOTE_KEY_PREFIX}${id}`);
    const records = await redis.mget(...keys);
    return records
      .filter(Boolean)
      .map((item) => (typeof item === 'string' ? JSON.parse(item) : item));
  }

  if (hasBlobStorage()) {
    const { blobs } = await blobList({ prefix: BLOB_NOTES_PREFIX, limit: 1000 });
    if (!Array.isArray(blobs) || blobs.length === 0) return [];
    const sorted = blobs
      .filter((b) => b.pathname.endsWith('.json'))
      .sort((a, b) => a.pathname.localeCompare(b.pathname))
      .slice(-cappedLimit);

    const results = await Promise.all(
      sorted.map(async (b) => {
        try {
          const item = await readBlobJson(b.pathname);
          return item?.data || null;
        } catch {
          return null;
        }
      })
    );
    return results.filter(Boolean);
  }

  if (canUseLocalDisk()) {
    const { notesFile } = getDataPaths();
    const arr = readJsonFileSafe(notesFile, []);
    return Array.isArray(arr) ? arr.slice(-cappedLimit) : [];
  }

  return memoryNotes.slice(-cappedLimit);
}

export async function getStoredNoteById(noteId) {
  const id = String(noteId || '').trim();
  if (!id) return null;

  const redis = getRedisClient();
  if (redis) {
    const item = await redis.get(`${NOTE_KEY_PREFIX}${id}`);
    if (!item) return null;
    return typeof item === 'string' ? JSON.parse(item) : item;
  }

  if (hasBlobStorage()) {
    const { blobs } = await blobList({ prefix: BLOB_NOTES_PREFIX, limit: 1000 });
    const suffix = `-${id}.json`;
    const match = blobs.find(
      (b) => b.pathname.endsWith(suffix) || b.pathname === `${BLOB_NOTES_PREFIX}${id}.json`
    );
    if (!match) return null;
    const item = await readBlobJson(match.pathname);
    return item?.data || null;
  }

  const all = await listStoredNotes(MAX_STORED_NOTES);
  return all.find((n) => String(n.id) === id) || null;
}

export async function saveStoredNote(note) {
  const redis = getRedisClient();
  if (redis) {
    const score = Date.now();
    await redis.set(`${NOTE_KEY_PREFIX}${note.id}`, JSON.stringify(note));
    await redis.zadd(NOTES_INDEX_KEY, { score, member: String(note.id) });

    const count = await redis.zcard(NOTES_INDEX_KEY);
    if (count > MAX_STORED_NOTES) {
      const staleIds = await redis.zrange(NOTES_INDEX_KEY, 0, count - MAX_STORED_NOTES - 1);
      if (Array.isArray(staleIds) && staleIds.length > 0) {
        await redis.zrem(NOTES_INDEX_KEY, ...staleIds);
        await redis.del(...staleIds.map((id) => `${NOTE_KEY_PREFIX}${id}`));
      }
    }
    return note;
  }

  if (hasBlobStorage()) {
    const access = getBlobAccess();
    const ts = String(Date.now()).padStart(14, '0');
    const pathname = `${BLOB_NOTES_PREFIX}${ts}-${note.id}.json`;
    await blobPut(pathname, JSON.stringify(note), {
      access,
      contentType: 'application/json',
      addRandomSuffix: false,
      allowOverwrite: false,
      cacheControlMaxAge: 60
    });
    return note;
  }

  if (canUseLocalDisk()) {
    return enqueueFileTask(() => {
      const { dir, notesFile } = getDataPaths();
      const existing = readJsonFileSafe(notesFile, []);
      const arr = Array.isArray(existing) ? existing : [];
      const next = [...arr, note].slice(-MAX_STORED_NOTES);
      writeJsonAtomic(dir, notesFile, next);
      return note;
    });
  }

  memoryNotes = [...memoryNotes, note].slice(-MAX_STORED_NOTES);
  return note;
}

export async function claimAttestationDigest(evidenceDigest) {
  const digest = String(evidenceDigest || '').trim().toLowerCase();
  if (!digest) return false;

  const redis = getRedisClient();
  if (redis) {
    const res = await redis.set(`${USED_ATTESTATION_PREFIX}${digest}`, '1', {
      nx: true,
      ex: ATTESTATION_TTL_SEC
    });
    return res === 'OK';
  }

  if (hasBlobStorage()) {
    const access = getBlobAccess();
    const pathname = `${BLOB_USED_PREFIX}${digest}.json`;
    try {
      await blobPut(pathname, JSON.stringify({ claimedAt: Date.now() }), {
        access,
        contentType: 'application/json',
        addRandomSuffix: false,
        allowOverwrite: false,
        cacheControlMaxAge: 60
      });
      return true;
    } catch (err) {
      const msg = String(err?.message || '');
      if (err?.name === 'BlobPreconditionFailedError' || /already exists/i.test(msg)) {
        return false;
      }
      throw err;
    }
  }

  if (canUseLocalDisk()) {
    return enqueueFileTask(() => {
      const { dir, stateFile } = getDataPaths();
      const state = readLocalState();
      pruneStateObject(state);
      if (state.usedAttestations.includes(digest)) {
        return false;
      }
      state.usedAttestations.push(digest);
      writeJsonAtomic(dir, stateFile, state);
      return true;
    });
  }

  if (memoryUsedAttestations.has(digest)) return false;
  memoryUsedAttestations.add(digest);
  return true;
}

export async function getCounterValue(key) {
  const fullKey = `${QUOTA_PREFIX}${key}`;
  const redis = getRedisClient();
  if (redis) {
    const val = await redis.get(fullKey);
    return Number(val || 0);
  }

  if (hasBlobStorage()) {
    const { state } = await readBlobStateWithEtag();
    const entry = state.counters[fullKey];
    if (!entry || entry.expiresAt <= Date.now()) return 0;
    return Number(entry.count || 0);
  }

  if (canUseLocalDisk()) {
    const state = readLocalState();
    const entry = state.counters[fullKey];
    if (!entry || entry.expiresAt <= Date.now()) return 0;
    return Number(entry.count || 0);
  }

  const entry = memoryCounters.get(fullKey);
  if (!entry || entry.expiresAt <= Date.now()) return 0;
  return Number(entry.count || 0);
}

export async function tryConsumeBudget(key, limit, windowSec) {
  if (limit <= 0) return { allowed: false, count: 0, limit };
  const fullKey = `${QUOTA_PREFIX}${key}`;
  const redis = getRedisClient();
  if (redis) {
    const res = await redis.eval(
      `local cur = tonumber(redis.call('GET', KEYS[1]) or '0')
       if cur >= tonumber(ARGV[1]) then return {0, cur} end
       local nxt = redis.call('INCR', KEYS[1])
       if nxt == 1 then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2])) end
       return {1, nxt}`,
      [fullKey],
      [String(limit), String(windowSec)]
    );
    return {
      allowed: Number(res?.[0]) === 1,
      count: Number(res?.[1] || 0),
      limit
    };
  }

  if (hasBlobStorage()) {
    return mutateBlobQuotaState((state) => {
      const now = Date.now();
      const current = state.counters[fullKey];
      const curCount = current && current.expiresAt > now ? Number(current.count || 0) : 0;
      if (curCount >= limit) {
        return { skipWrite: true, value: { allowed: false, count: curCount, limit } };
      }
      const nextCount = curCount + 1;
      const expiresAt = current && current.expiresAt > now ? current.expiresAt : now + windowSec * 1000;
      state.counters[fullKey] = { count: nextCount, expiresAt };
      return { skipWrite: false, value: { allowed: true, count: nextCount, limit } };
    });
  }

  if (canUseLocalDisk()) {
    return enqueueFileTask(() => {
      const { dir, stateFile } = getDataPaths();
      const state = readLocalState();
      pruneStateObject(state);
      const now = Date.now();
      const current = state.counters[fullKey];
      const curCount = current && current.expiresAt > now ? Number(current.count || 0) : 0;
      if (curCount >= limit) {
        return { allowed: false, count: curCount, limit };
      }
      const nextCount = curCount + 1;
      const expiresAt = current && current.expiresAt > now ? current.expiresAt : now + windowSec * 1000;
      state.counters[fullKey] = { count: nextCount, expiresAt };
      writeJsonAtomic(dir, stateFile, state);
      return { allowed: true, count: nextCount, limit };
    });
  }

  const now = Date.now();
  const current = memoryCounters.get(fullKey);
  const curCount = current && current.expiresAt > now ? Number(current.count || 0) : 0;
  if (curCount >= limit) {
    return { allowed: false, count: curCount, limit };
  }
  const nextCount = curCount + 1;
  const expiresAt = current && current.expiresAt > now ? current.expiresAt : now + windowSec * 1000;
  memoryCounters.set(fullKey, { count: nextCount, expiresAt });
  return { allowed: true, count: nextCount, limit };
}

export async function decrementCounter(key) {
  const fullKey = `${QUOTA_PREFIX}${key}`;
  const redis = getRedisClient();
  if (redis) {
    await redis.eval(
      `local cur = tonumber(redis.call('GET', KEYS[1]) or '0')
       if cur > 0 then return redis.call('DECR', KEYS[1]) end
       return 0`,
      [fullKey],
      []
    );
    return;
  }

  if (hasBlobStorage()) {
    await mutateBlobQuotaState((state) => {
      const current = state.counters[fullKey];
      if (!current || current.count <= 0) {
        return { skipWrite: true, value: null };
      }
      current.count -= 1;
      state.counters[fullKey] = current;
      return { skipWrite: false, value: null };
    });
    return;
  }

  if (canUseLocalDisk()) {
    return enqueueFileTask(() => {
      const { dir, stateFile } = getDataPaths();
      const state = readLocalState();
      pruneStateObject(state);
      const current = state.counters[fullKey];
      if (current && current.count > 0) {
        current.count -= 1;
        state.counters[fullKey] = current;
        writeJsonAtomic(dir, stateFile, state);
      }
    });
  }

  const current = memoryCounters.get(fullKey);
  if (current && current.count > 0) {
    current.count -= 1;
    memoryCounters.set(fullKey, current);
  }
}

export async function getCooldownRemaining(key) {
  const fullKey = `${QUOTA_PREFIX}cd:${key}`;
  const redis = getRedisClient();
  if (redis) {
    const ttl = await redis.ttl(fullKey);
    return ttl > 0 ? Number(ttl) : 0;
  }

  if (hasBlobStorage()) {
    const { state } = await readBlobStateWithEtag();
    const exp = state.cooldowns[fullKey] || 0;
    const remMs = exp - Date.now();
    return remMs > 0 ? Math.ceil(remMs / 1000) : 0;
  }

  if (canUseLocalDisk()) {
    const state = readLocalState();
    const exp = state.cooldowns[fullKey] || 0;
    const remMs = exp - Date.now();
    return remMs > 0 ? Math.ceil(remMs / 1000) : 0;
  }

  const exp = memoryCooldowns.get(fullKey) || 0;
  const remMs = exp - Date.now();
  return remMs > 0 ? Math.ceil(remMs / 1000) : 0;
}

export async function acquireCooldownLock(key, cooldownSec) {
  if (cooldownSec <= 0) return { ok: true, retryAfter: 0 };
  const fullKey = `${QUOTA_PREFIX}cd:${key}`;
  const redis = getRedisClient();
  if (redis) {
    const res = await redis.set(fullKey, '1', { nx: true, ex: cooldownSec });
    if (res === 'OK') return { ok: true, retryAfter: 0 };
    const ttl = await redis.ttl(fullKey);
    return { ok: false, retryAfter: ttl > 0 ? Number(ttl) : cooldownSec };
  }

  if (hasBlobStorage()) {
    return mutateBlobQuotaState((state) => {
      const now = Date.now();
      const existingExp = state.cooldowns[fullKey] || 0;
      if (existingExp > now) {
        return {
          skipWrite: true,
          value: { ok: false, retryAfter: Math.ceil((existingExp - now) / 1000) }
        };
      }
      state.cooldowns[fullKey] = now + cooldownSec * 1000;
      return { skipWrite: false, value: { ok: true, retryAfter: 0 } };
    });
  }

  if (canUseLocalDisk()) {
    return enqueueFileTask(() => {
      const { dir, stateFile } = getDataPaths();
      const state = readLocalState();
      pruneStateObject(state);
      const now = Date.now();
      const existingExp = state.cooldowns[fullKey] || 0;
      if (existingExp > now) {
        return { ok: false, retryAfter: Math.ceil((existingExp - now) / 1000) };
      }
      state.cooldowns[fullKey] = now + cooldownSec * 1000;
      writeJsonAtomic(dir, stateFile, state);
      return { ok: true, retryAfter: 0 };
    });
  }

  const now = Date.now();
  const existingExp = memoryCooldowns.get(fullKey) || 0;
  if (existingExp > now) {
    return { ok: false, retryAfter: Math.ceil((existingExp - now) / 1000) };
  }
  memoryCooldowns.set(fullKey, now + cooldownSec * 1000);
  return { ok: true, retryAfter: 0 };
}

export async function clearCooldownLock(key) {
  const fullKey = `${QUOTA_PREFIX}cd:${key}`;
  const redis = getRedisClient();
  if (redis) {
    await redis.del(fullKey);
    return;
  }

  if (hasBlobStorage()) {
    await mutateBlobQuotaState((state) => {
      if (!(fullKey in state.cooldowns)) {
        return { skipWrite: true, value: null };
      }
      delete state.cooldowns[fullKey];
      return { skipWrite: false, value: null };
    });
    return;
  }

  if (canUseLocalDisk()) {
    return enqueueFileTask(() => {
      const { dir, stateFile } = getDataPaths();
      const state = readLocalState();
      delete state.cooldowns[fullKey];
      writeJsonAtomic(dir, stateFile, state);
    });
  }

  memoryCooldowns.delete(fullKey);
}
