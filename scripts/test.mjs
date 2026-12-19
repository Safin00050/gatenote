import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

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

  console.log('3. Checking live-preview feeds (Open-Meteo weather & OKX BTC)...');
  const liveWeather = await loadProof({ mode: 'live-preview', feedId: 'weather' });
  assert.equal(liveWeather.ok, true);
  assert.equal(liveWeather.source, 'live-preview');
  assert.equal(liveWeather.attested, false);
  assert.ok(Number.isFinite(liveWeather.temperature));

  const liveBtc = await loadProof({ mode: 'live-preview', feedId: 'btc' });
  assert.equal(liveBtc.ok, true);
  assert.equal(liveBtc.source, 'live-preview');
  assert.ok(Number.isFinite(liveBtc.price) && liveBtc.price > 0);
  console.log(`   PASS: Live feeds accurate (Dhaka=${liveWeather.temperature}°C, BTC=$${liveBtc.price})`);

  console.log('4. Checking HTTP API flow (login -> unauthenticated guard -> write -> verify receipt)...');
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

    const loginRes = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Safin Tester' })
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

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
        text: 'Automated check verified',
        mode: 'fixture',
        policy: { maxTemperature: 35 }
      })
    });
    const writeJson = await writeRes.json();
    assert.equal(writeJson.ok, true);
    assert.ok(writeJson.note?.noteDigest);

    const verifyReceiptRes = await fetch(`${base}/api/notes/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: writeJson.note.id })
    });
    const receiptJson = await verifyReceiptRes.json();
    assert.equal(receiptJson.ok, true);
    assert.equal(receiptJson.digestMatch, true);
    assert.equal(receiptJson.overallValid, true);
    console.log('   PASS: Full API lifecycle + receipt verification passed');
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
