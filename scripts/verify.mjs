import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ethers } from 'ethers';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gatenote-verify-'));
process.env.GATENOTE_DATA_DIR = tempDir;
process.env.GATENOTE_DISABLE_BLOB = 'true';

const {
  computeNoteInputHash,
  getPrimusStatus,
  loadProof,
  verify
} = await import('../lib/proof.mjs');
const { evaluatePolicy } = await import('../lib/policy.mjs');
const { writeNote, verifyNoteReceipt } = await import('../lib/notes.mjs');

async function main() {
  const feedId = process.argv[2] || 'weather';
  const status = await getPrimusStatus();
  console.log('GateNote Primus Readiness Check');
  console.log(JSON.stringify(status, null, 2));

  const signerWallet = ethers.Wallet.createRandom();
  const noteText = `GateNote live Primus verification (${feedId})`;
  const noteHash = computeNoteInputHash({
    text: noteText,
    author: 'GateNoteVerifier',
    authorAddress: signerWallet.address,
    feedId
  });

  const proof = await loadProof({
    feedId,
    mode: status.readyForLive ? 'primus' : 'fixture',
    noteHash,
    userAddress: signerWallet.address
  });

  const checked = await verify(proof, {
    noteHash,
    userAddress: signerWallet.address
  });
  const policy = evaluatePolicy(checked, {
    strictFreshness: status.readyForLive,
    requirePrimusLive: status.readyForLive
  });

  assert.equal(checked.ok, true, `Proof check failed: ${checked.reason}`);
  assert.equal(policy.ok, true, `Policy gate failed: ${policy.reason}`);

  const saved = await writeNote(noteText, checked, 'GateNoteVerifier', policy, {
    authorAddress: signerWallet.address,
    authType: 'wallet',
    authProvider: 'MetaMask',
    verifiedAuth: true
  });

  const receiptCheck = await verifyNoteReceipt(saved.id);
  assert.equal(receiptCheck.ok, true);
  assert.equal(receiptCheck.overallValid, true);
  if (status.readyForLive) {
    assert.equal(receiptCheck.primusSignatureValid, true);
    assert.equal(receiptCheck.checks.additionParamsBinding, true);
    assert.equal(receiptCheck.checks.recipientMatch, true);
  }

  console.log('\nGateNote Live Proof & Receipt Check');
  console.log('OK:', receiptCheck.overallValid);
  console.log(JSON.stringify({
    source: checked.source,
    feedId: checked.feedId,
    recoveredSigner: receiptCheck.recoveredSigner,
    recipient: receiptCheck.recipient,
    evidenceDigest: receiptCheck.evidenceDigest,
    noteDigest: saved.noteDigest,
    checks: receiptCheck.checks || policy.checks
  }, null, 2));

  fs.rmSync(tempDir, { recursive: true, force: true });
  process.exit(0);
}

main().catch((err) => {
  fs.rmSync(tempDir, { recursive: true, force: true });
  console.error('Verify failed:', err);
  process.exit(1);
});
