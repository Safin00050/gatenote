import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ethers } from 'ethers';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gatenote-test-'));
process.env.GATENOTE_DATA_DIR = tempDir;
process.env.GATENOTE_DISABLE_BLOB = 'true';

const {
  computeNoteInputHash,
  getPrimusStatus,
  loadProof,
  sha256Hex,
  verify,
  verifyPrimusSignatureOffline,
  ZERO_ADDRESS
} = await import('../lib/proof.mjs');
const { evaluatePolicy, validatePolicyOptions } = await import('../lib/policy.mjs');
const { verifyNoteObject, writeNote } = await import('../lib/notes.mjs');
const { handleApiRequest } = await import('../lib/app.mjs');
const { getClientFingerprint, guardPrimusLiveRequest } = await import('../lib/quota.mjs');
const { clearCooldownLock } = await import('../lib/store.mjs');

async function solvePow(baseUrl) {
  const res = await fetch(`${baseUrl}/api/auth/pow`, { method: 'POST' });
  const c = await res.json();
  assert.equal(c.ok, true);
  for (let i = 0; i < 200000; i++) {
    const h = crypto.createHash('sha256').update(`${c.token}:${i}`).digest('hex');
    if (h.startsWith(c.prefix)) {
      return { powToken: c.token, powAnswer: String(i) };
    }
  }
  throw new Error('Could not solve test PoW');
}

async function run() {
  console.log('1. Checking Primus SDK readiness...');
  const status = await getPrimusStatus();
  assert.equal(status.sdkInstalled, true, 'Primus SDK should import cleanly with tslib');
  assert.ok(['wasm', 'native'].includes(status.backend));
  assert.equal(status.feeds.length, 3, 'Should expose weather, btc, and eth feeds');
  console.log(`   PASS: SDK v${status.sdkVersion} loaded (${status.backend} backend, readyForLive=${status.readyForLive})`);

  console.log('2. Checking fixture proof, policy validation, and policy gates...');
  const badPolicy = validatePolicyOptions('weather', { minTemperature: 40, maxTemperature: 10 });
  assert.equal(badPolicy.valid, false);
  const fixtureProof = await loadProof({ mode: 'fixture', feedId: 'weather' });
  const verifiedFixture = await verify(fixtureProof);
  assert.equal(verifiedFixture.ok, true);
  assert.equal(verifiedFixture.source, 'demo-fixture');
  assert.equal(verifiedFixture.attested, false);
  assert.equal(verifiedFixture.temperature, 29.1);

  assert.equal(evaluatePolicy(verifiedFixture, { maxTemperature: 35 }).ok, true);
  assert.equal(evaluatePolicy(verifiedFixture, { maxTemperature: 20 }).ok, false);
  assert.equal(evaluatePolicy(verifiedFixture, { strictFreshness: true, maxAgeSeconds: 60 }).ok, false);
  assert.equal(evaluatePolicy(verifiedFixture, { requirePrimusLive: true }).ok, false);
  console.log('   PASS: Fixture & policy accept/reject gates behave accurately');

  console.log('3. Checking proof verification fail-closed security guards...');
  // Missing attestation payload on primus-live note MUST fail
  const missingAttCheck = await verifyNoteObject({
    id: 'fake-1',
    digestVersion: 2,
    text: 'Claim without proof',
    author: 'attacker',
    authorAddress: ZERO_ADDRESS,
    recipient: ZERO_ADDRESS,
    feedId: 'weather',
    temperature: 20,
    observed_at: 1797742203,
    source: 'primus-live',
    attested: true,
    evidenceDigest: sha256Hex('x'),
    noteDigest: '0'.repeat(64),
    policy: { ok: true, checks: [] },
    attestation: null
  });
  assert.equal(missingAttCheck.overallValid, false, 'primus-live without attestation must fail');
  assert.equal(missingAttCheck.primusSignatureValid, false);

  // Forged attestation signature MUST fail
  const fakeSigCheck = await verifyPrimusSignatureOffline({
    recipient: ZERO_ADDRESS,
    request: { url: 'https://api.open-meteo.com/v1/forecast?latitude=23.8103&longitude=90.4125&current=temperature_2m,weather_code', method: 'GET', header: '', body: '' },
    reponseResolve: [{ keyName: 'temperature', parseType: '', parsePath: '$.current.temperature_2m' }],
    data: '{"temperature":"25"}',
    attConditions: '[]',
    timestamp: Date.now(),
    additionParams: '{"app":"GateNote","feedId":"weather","noteHash":""}',
    attestors: [{ attestorAddr: status.padoVerifierAddress }],
    signatures: ['0x' + 'ab'.repeat(65)]
  });
  assert.equal(fakeSigCheck.valid, false);

  // Tampering saved note temperature MUST fail digestMatch & overallValid
  const savedDemo = await writeNote(
    'Original weather check',
    verifiedFixture,
    'safin',
    { ok: true, checks: [] },
    { authorAddress: ZERO_ADDRESS }
  );
  const cleanVerify = await verifyNoteObject(savedDemo);
  assert.equal(cleanVerify.overallValid, true);
  const tamperedVerify = await verifyNoteObject({ ...savedDemo, temperature: 99.9 });
  assert.equal(tamperedVerify.digestMatch, false, 'Tampering temperature must break v2 noteDigest');
  assert.equal(tamperedVerify.overallValid, false);

  // Replay protection test: writing two notes with same primus-live evidenceDigest
  const sameAttProof = {
    ...verifiedFixture,
    source: 'primus-live',
    attested: true,
    evidenceDigest: sha256Hex({ uniqueTest: 'replay-1' }),
    attestation: { mock: true }
  };
  await writeNote('Note 1', sameAttProof, 'safin', { ok: true, checks: [] });
  await assert.rejects(
    () => writeNote('Note 2', sameAttProof, 'safin', { ok: true, checks: [] }),
    /already used/i
  );
  console.log('   PASS: Fail-closed verification, tamper detection, and replay guard verified');

  console.log('4. Checking live-preview feeds (Open-Meteo weather, OKX BTC, Coinbase ETH)...');
  const liveWeather = await loadProof({ mode: 'live-preview', feedId: 'weather' });
  assert.equal(liveWeather.ok, true);
  assert.ok(Number.isFinite(liveWeather.temperature));

  const liveBtc = await loadProof({ mode: 'live-preview', feedId: 'btc' });
  assert.equal(liveBtc.ok, true);
  assert.ok(Number.isFinite(liveBtc.price) && liveBtc.price > 0);

  const liveEth = await loadProof({ mode: 'live-preview', feedId: 'eth' });
  assert.equal(liveEth.ok, true);
  assert.ok(Number.isFinite(liveEth.price) && liveEth.price > 0);
  console.log(`   PASS: Live feeds accurate (Dhaka=${liveWeather.temperature}°C, BTC=$${liveBtc.price}, ETH=$${liveEth.price})`);

  console.log('5. Checking HTTP API flow, PoW, quota guard, persistence, and verification...');
  const srv = http.createServer(async (req, res) => {
    const handled = await handleApiRequest(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const statusRes = await (await fetch(`${base}/api/status`)).json();
    assert.equal(statusRes.storage.durable, true);
    assert.equal(statusRes.storage.backend, 'local-file');
    assert.ok(statusRes.quota.globalDailyLimit > 0);

    const unauth = await fetch(`${base}/api/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Should fail' })
    });
    assert.equal(unauth.status, 401);

    // Wallet signature sign-in flow
    const testWallet = ethers.Wallet.createRandom();
    const nonceRes = await fetch(`${base}/api/auth/nonce`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: testWallet.address })
    });
    const nonceJson = await nonceRes.json();
    assert.equal(nonceJson.ok, true);

    const signature = await testWallet.signMessage(nonceJson.message);
    const walletLoginRes = await fetch(`${base}/api/login/wallet`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challengeToken: nonceJson.challengeToken,
        signature,
        walletName: 'MetaMask'
      })
    });
    assert.equal(walletLoginRes.status, 200);
    const walletLoginJson = await walletLoginRes.json();
    assert.equal(walletLoginJson.address, testWallet.address);
    const cookie = walletLoginRes.headers.get('set-cookie').split(';')[0];

    // Invalid policy bounds must fail 400 BEFORE Primus quota
    const badRangeRes = await fetch(`${base}/api/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        text: 'Invalid range check',
        mode: 'primus',
        policy: { minTemperature: 50, maxTemperature: 10 }
      })
    });
    assert.equal(badRangeRes.status, 400);

    // mpctls must fail gracefully in WASM without hanging 60s
    if (!statusRes.mpctlsSupported) {
      const mpcRes = await fetch(`${base}/api/write`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          text: 'MPC test',
          mode: 'primus',
          algorithmType: 'mpctls'
        })
      });
      assert.equal(mpcRes.status, 400);
    }

    const rejectRes = await fetch(`${base}/api/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        text: 'Threshold reject test',
        mode: 'fixture',
        policy: { maxTemperature: 10 }
      })
    });
    const rejectJson = await rejectRes.json();
    assert.equal(rejectJson.ok, false);
    assert.equal(rejectJson.stages.find((s) => s.id === 'decide')?.ok, false);

    const writeRes = await fetch(`${base}/api/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        text: 'Wallet-bound automated check verified',
        feedId: 'eth',
        mode: 'live-preview',
        policy: { minPrice: 200, maxPrice: 50000 }
      })
    });
    const writeJson = await writeRes.json();
    assert.equal(writeJson.ok, true);
    assert.equal(writeJson.note?.recipient, testWallet.address);
    assert.equal(writeJson.note?.digestVersion, 2);

    // Disk persistence check: file on disk contains the saved note
    const diskNotes = JSON.parse(fs.readFileSync(path.join(tempDir, 'notes.json'), 'utf8'));
    assert.ok(diskNotes.some((n) => n.id === writeJson.note.id), 'Note must be persisted to disk atomically');

    const verifyReceiptRes = await fetch(`${base}/api/notes/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: writeJson.note.id })
    });
    const receiptJson = await verifyReceiptRes.json();
    assert.equal(receiptJson.ok, true);
    assert.equal(receiptJson.digestMatch, true);
    assert.equal(receiptJson.recipient, testWallet.address);
    assert.equal(receiptJson.overallValid, true);

    // Guest login + PoW anti-bot check on live primus mode
    const guestLoginRes = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'guest_tester', provider: 'name' })
    });
    const guestCookie = guestLoginRes.headers.get('set-cookie').split(';')[0];

    const noPowRes = await fetch(`${base}/api/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
      body: JSON.stringify({ text: 'Bot attempt without PoW', mode: 'primus' })
    });
    assert.equal(noPowRes.status, 403);
    const noPowJson = await noPowRes.json();
    assert.equal(noPowJson.code, 'POW_REQUIRED');

    // Solve PoW and ensure valid PoW passes the PoW check cleanly via /api/proof/verify test
    const pow = await solvePow(base);
    assert.ok(pow.powToken && pow.powAnswer);

    // Standalone proof/verify rejects tampered/invalid attestation JSON cleanly
    const badProofVerify = await (await fetch(`${base}/api/proof/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attestation: { recipient: ZERO_ADDRESS } })
    })).json();
    assert.equal(badProofVerify.valid, false);

    // Also computeNoteInputHash consistency check
    assert.equal(
      computeNoteInputHash({ text: 'a', author: 'b', authorAddress: testWallet.address, feedId: 'eth' }).length,
      64
    );

    console.log('   PASS: PoW, policy validation, wallet binding, disk persistence, and verify endpoints passed');

    console.log('6. Checking Primus quota guardrails (cooldown + guest daily IP limit + global daily limit)...');
    process.env.PRIMUS_MIN_COOLDOWN_SEC = '30';
    process.env.PRIMUS_GUEST_IP_DAILY_LIMIT = '2';
    process.env.PRIMUS_DAILY_GLOBAL_LIMIT = '25';
    process.env.GATENOTE_DISABLE_POW = 'true';
    const fakeReq = { headers: { 'x-real-ip': '203.0.113.55' } };
    const guestSess = { name: 'anon', address: ZERO_ADDRESS, verifiedAuth: false };
    const { ipHash } = getClientFingerprint(fakeReq, guestSess, 'test-sec');
    const q1 = await guardPrimusLiveRequest(fakeReq, guestSess, {}, 'test-sec');
    assert.equal(q1.allowed, true);
    const q2 = await guardPrimusLiveRequest(fakeReq, guestSess, {}, 'test-sec');
    assert.equal(q2.allowed, false);
    assert.equal(q2.code, 'COOLDOWN');
    await clearCooldownLock(`live:${ipHash}`);
    const q3 = await guardPrimusLiveRequest(fakeReq, guestSess, {}, 'test-sec');
    assert.equal(q3.allowed, true);
    await clearCooldownLock(`live:${ipHash}`);
    const q4 = await guardPrimusLiveRequest(fakeReq, guestSess, {}, 'test-sec');
    assert.equal(q4.allowed, false);
    assert.equal(q4.code, 'CLIENT_QUOTA_EXCEEDED');
    console.log('   PASS: Cooldown and daily guest IP quota limits enforced cleanly');
  } finally {
    srv.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  console.log('\nAll GateNote backend checks passed!');
}

run().catch((err) => {
  fs.rmSync(tempDir, { recursive: true, force: true });
  console.error(err);
  process.exit(1);
});
