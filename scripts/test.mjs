import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ethers } from 'ethers';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gatenote-test-'));
process.env.GATENOTE_DATA_DIR = tempDir;

const { getPrimusStatus, loadProof, verify } = await import('../lib/proof.mjs');
const { evaluatePolicy } = await import('../lib/policy.mjs');
const { handleApiRequest } = await import('../lib/app.mjs');

async function run() {
  console.log('1. Checking Primus SDK readiness...');
  const status = await getPrimusStatus();
  assert.equal(status.sdkInstalled, true, 'Primus SDK should import cleanly with tslib');
  assert.ok(['wasm', 'native'].includes(status.backend));
  assert.equal(status.feeds.length, 3, 'Should expose weather, btc, and eth feeds');
  console.log(`   PASS: SDK v${status.sdkVersion} loaded (${status.backend} backend, readyForLive=${status.readyForLive})`);

  console.log('2. Checking fixture proof & policy gates...');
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

  console.log('3. Checking live-preview feeds (Open-Meteo weather, OKX BTC, Coinbase ETH)...');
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

  console.log('4. Checking HTTP API flow (wallet ECDSA sign-in -> unauth guard -> policy reject -> write + recipient binding -> verify receipt)...');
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
    assert.equal(nonceRes.status, 200);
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
    assert.equal(walletLoginJson.ok, true);
    assert.equal(walletLoginJson.address, testWallet.address);
    const cookie = walletLoginRes.headers.get('set-cookie').split(';')[0];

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
    assert.ok(writeJson.note?.noteDigest);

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

    // Social login validation (Gmail invalid vs valid, X handle)
    const badGmail = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'not-an-email', provider: 'gmail' })
    });
    assert.equal(badGmail.status, 400);

    const okSocial = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '@safin_dev', provider: 'x' })
    });
    assert.equal(okSocial.status, 200);
    const socialJson = await okSocial.json();
    assert.equal(socialJson.provider, 'x');
    assert.equal(socialJson.verifiedAuth, false);
    console.log('   PASS: Wallet ECDSA login, social sign-in, recipient binding, ETH feed, and receipt verification passed');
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
