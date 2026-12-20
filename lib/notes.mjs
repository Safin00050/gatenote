import crypto from 'node:crypto';
import {
  computeNoteInputHash,
  normalizeWalletAddress,
  PADO_ADDRESS,
  sha256Hex,
  verifyAttestationSemantics,
  ZERO_ADDRESS
} from './proof.mjs';
import {
  claimAttestationDigest,
  getStoredNoteById,
  listStoredNotes,
  saveStoredNote
} from './store.mjs';

export function computeNoteDigestV1(fields) {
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

export function computeNoteDigest(fields) {
  return sha256Hex({
    digestVersion: 2,
    text: fields.text,
    author: fields.author,
    authorAddress: normalizeWalletAddress(fields.authorAddress),
    recipient: normalizeWalletAddress(fields.recipient),
    feedId: fields.feedId,
    metricValue: Number(fields.metricValue),
    evidenceDigest: fields.evidenceDigest,
    observedAt: Number(fields.observed_at),
    source: fields.source,
    attested: Boolean(fields.attested),
    policyOk: Boolean(fields.policyOk)
  });
}

function getMetricValue(note) {
  if (note.feedId === 'btc' || note.feedId === 'eth') {
    return Number(note.price);
  }
  return Number(note.temperature);
}

export async function writeNote(
  text,
  proof,
  author = 'anonymous',
  policy = { ok: true, checks: [] },
  meta = {}
) {
  const observedAt = Number(proof.observed_at);
  const evidenceDigest = proof.evidenceDigest || sha256Hex(proof);
  const authorAddress = normalizeWalletAddress(meta.authorAddress || proof.recipient);
  const recipient = normalizeWalletAddress(proof.recipient || meta.authorAddress);
  const metricValue = getMetricValue(proof);
  const attested = Boolean(proof.attested);
  const source = proof.source || 'demo-fixture';

  if (source === 'primus-live' || attested) {
    const freshAttestation = await claimAttestationDigest(evidenceDigest);
    if (!freshAttestation) {
      throw new Error('This Primus attestation was already used to record a note.');
    }
  }

  const coreFields = {
    text,
    author,
    authorAddress,
    recipient,
    feedId: proof.feedId || 'weather',
    metricValue,
    evidenceDigest,
    observed_at: observedAt,
    source,
    attested,
    policyOk: Boolean(policy?.ok)
  };

  const note = {
    id: crypto.randomUUID(),
    digestVersion: 2,
    text,
    author,
    authorAddress: coreFields.authorAddress,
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
    source,
    algorithmType: proof.algorithmType || null,
    attested,
    recipient: coreFields.recipient,
    evidenceDigest,
    noteDigest: computeNoteDigest(coreFields),
    policy: {
      ok: Boolean(policy?.ok),
      checks: policy?.checks || []
    },
    attestation: proof.attestation || null
  };

  return saveStoredNote(note);
}

export async function getNotes() {
  return listStoredNotes(100);
}

export async function verifyNoteObject(note) {
  if (!note || typeof note !== 'object') {
    return { ok: false, error: 'Note not found' };
  }

  const expectedNoteDigest =
    note.digestVersion === 2
      ? computeNoteDigest({
          text: note.text,
          author: note.author,
          authorAddress: note.authorAddress || note.recipient,
          recipient: note.recipient || note.authorAddress,
          feedId: note.feedId,
          metricValue: getMetricValue(note),
          evidenceDigest: note.evidenceDigest,
          observed_at: note.observed_at,
          source: note.source,
          attested: Boolean(note.attested),
          policyOk: note.policy?.ok ?? false
        })
      : computeNoteDigestV1({
          text: note.text,
          author: note.author,
          feedId: note.feedId,
          evidenceDigest: note.evidenceDigest,
          observed_at: note.observed_at,
          source: note.source,
          policyOk: note.policy?.ok ?? false
        });

  const digestMatch = expectedNoteDigest === note.noteDigest;
  const policyOk = Boolean(note.policy?.ok);

  const requiresPrimusAttestation = note.source === 'primus-live' || Boolean(note.attested);
  let evidenceDigestMatch = typeof note.evidenceDigest === 'string' && /^[0-9a-f]{64}$/i.test(note.evidenceDigest);
  let primusSignatureValid = null;
  let primusReason = null;
  let recoveredSigner = null;
  let semanticChecks = null;

  if (requiresPrimusAttestation) {
    if (!note.attestation || typeof note.attestation !== 'object') {
      primusSignatureValid = false;
      evidenceDigestMatch = false;
      primusReason = 'Attestation payload missing for primus-live note';
    } else {
      evidenceDigestMatch = sha256Hex(note.attestation) === note.evidenceDigest;
      const expectedNoteHash = computeNoteInputHash({
        text: note.text,
        author: note.author,
        authorAddress: note.authorAddress || note.recipient || ZERO_ADDRESS,
        feedId: note.feedId
      });
      const semantic = await verifyAttestationSemantics(note.attestation, {
        feedId: note.feedId,
        userAddress: note.recipient || note.authorAddress || ZERO_ADDRESS,
        noteHash: expectedNoteHash,
        observedAt: note.observed_at,
        value: getMetricValue(note)
      });

      primusSignatureValid = semantic.valid;
      recoveredSigner = semantic.recoveredSigner;
      semanticChecks = semantic.checks;
      primusReason = !evidenceDigestMatch
        ? 'Evidence digest mismatch against stored Primus attestation'
        : semantic.reason;
    }
  }

  const overallValid =
    digestMatch &&
    policyOk &&
    evidenceDigestMatch &&
    (!requiresPrimusAttestation || primusSignatureValid === true);

  return {
    ok: true,
    noteId: note.id || null,
    digestMatch,
    evidenceDigestMatch,
    policyOk,
    expectedNoteDigest,
    storedNoteDigest: note.noteDigest,
    evidenceDigest: note.evidenceDigest,
    source: note.source,
    attested: requiresPrimusAttestation,
    recipient: normalizeWalletAddress(note.recipient || note.authorAddress),
    padoVerifierAddress: PADO_ADDRESS,
    recoveredSigner,
    primusSignatureValid,
    primusReason,
    checks: semanticChecks,
    overallValid
  };
}

export async function verifyNoteReceipt(noteId, inlineNote = null) {
  const note = inlineNote && typeof inlineNote === 'object' ? inlineNote : await getStoredNoteById(noteId);
  if (!note) {
    return { ok: false, error: 'Note not found' };
  }
  return verifyNoteObject(note);
}
