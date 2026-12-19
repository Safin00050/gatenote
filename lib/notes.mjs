import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sha256Hex, verifyPrimusSignatureOffline, ZERO_ADDRESS } from './proof.mjs';

function getDataPaths() {
  const dir = process.env.GATENOTE_DATA_DIR || path.join(process.cwd(), '.data');
  return {
    dir,
    file: path.join(dir, 'notes.json')
  };
}

let memoryNotes = null;
let loadedPath = '';

function readStore() {
  const { file } = getDataPaths();
  if (memoryNotes !== null && loadedPath === file) return memoryNotes;

  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed)) {
        memoryNotes = parsed;
        loadedPath = file;
        return memoryNotes;
      }
    }
  } catch {
    // Ignore read errors and fall back to memory store
  }

  memoryNotes = [];
  loadedPath = file;
  return memoryNotes;
}

function persistStore(notes) {
  const { dir, file } = getDataPaths();
  memoryNotes = notes;
  loadedPath = file;
  if (process.env.VERCEL) return;

  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(notes, null, 2), 'utf8');
  } catch {
    // Read-only filesystem fallback (serverless)
  }
}

export function computeNoteDigest(fields) {
  return sha256Hex({
    text: fields.text,
    author: fields.author,
    feedId: fields.feedId,
    evidenceDigest: fields.evidenceDigest,
    observedAt: fields.observed_at,
    source: fields.source,
    policyOk: Boolean(fields.policyOk)
  });
}

export function writeNote(
  text,
  proof,
  author = 'anonymous',
  policy = { ok: true, checks: [] },
  meta = {}
) {
  const notes = readStore();
  const observedAt = Number(proof.observed_at);
  const evidenceDigest = proof.evidenceDigest || sha256Hex(proof);

  const coreFields = {
    text,
    author,
    feedId: proof.feedId || 'weather',
    evidenceDigest,
    observed_at: observedAt,
    source: proof.source || 'demo-fixture',
    policyOk: Boolean(policy?.ok)
  };

  const note = {
    id: crypto.randomUUID(),
    text,
    author,
    authorAddress: meta.authorAddress || proof.recipient || ZERO_ADDRESS,
    authType: meta.authType || 'operator',
    authProvider: meta.authProvider || 'name',
    verifiedAuth: Boolean(meta.verifiedAuth),
    feedId: coreFields.feedId,
    feedLabel: proof.feedLabel || 'Dhaka Weather',
    provider: proof.provider || 'Open-Meteo',
    city: proof.city || null,
    symbol: proof.symbol || null,
    temperature: proof.temperature ?? null,
    price: proof.price ?? null,
    unit: proof.unit || '°C',
    condition: proof.condition || 'verified',
    observed_at: observedAt,
    observed_iso: proof.observed_iso || new Date(observedAt * 1000).toISOString(),
    time: new Date().toISOString(),
    source: coreFields.source,
    algorithmType: proof.algorithmType || null,
    attested: Boolean(proof.attested),
    recipient: proof.recipient || meta.authorAddress || ZERO_ADDRESS,
    evidenceDigest,
    noteDigest: computeNoteDigest(coreFields),
    policy: {
      ok: Boolean(policy?.ok),
      checks: policy?.checks || []
    },
    attestation: proof.attestation || null
  };

  const next = [...notes, note].slice(-100);
  persistStore(next);
  return note;
}

export function getNotes() {
  return readStore();
}

export async function verifyNoteReceipt(noteId) {
  const notes = readStore();
  const note = notes.find((n) => String(n.id) === String(noteId));
  if (!note) {
    return { ok: false, error: 'Note not found' };
  }

  const expectedNoteDigest = computeNoteDigest({
    text: note.text,
    author: note.author,
    feedId: note.feedId,
    evidenceDigest: note.evidenceDigest,
    observed_at: note.observed_at,
    source: note.source,
    policyOk: note.policy?.ok ?? true
  });

  const digestMatch = expectedNoteDigest === note.noteDigest;
  let primusSignatureValid = null;
  let primusReason = null;

  if (note.source === 'primus-live' && note.attestation) {
    const check = await verifyPrimusSignatureOffline(note.attestation);
    primusSignatureValid = check.valid;
    primusReason = check.reason;
  }

  const overallValid =
    digestMatch && (primusSignatureValid === null ? true : primusSignatureValid);

  return {
    ok: true,
    noteId: note.id,
    digestMatch,
    expectedNoteDigest,
    storedNoteDigest: note.noteDigest,
    evidenceDigest: note.evidenceDigest,
    source: note.source,
    attested: Boolean(note.attested),
    recipient: note.recipient || ZERO_ADDRESS,
    primusSignatureValid,
    primusReason,
    overallValid
  };
}
