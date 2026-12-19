// Real Primus integration (activates when env vars are set)
let PrimusCoreTLS;
try {
  const mod = await import('@primuslabs/zktls-core-sdk');
  PrimusCoreTLS = mod.PrimusCoreTLS || mod.default;
} catch (e) {
  // SDK not installed — demo mode
}

export async function loadProof() {
  const appId = process.env.PRIMUS_APP_ID;
  const appSecret = process.env.PRIMUS_APP_SECRET;

  if (appId && appSecret && PrimusCoreTLS) {
    const zk = new PrimusCoreTLS();
    await zk.init(appId, appSecret);

    const request = {
      url: 'https://api.open-meteo.com/v1/forecast?latitude=23.8103&longitude=90.4125&current=temperature_2m',
      method: 'GET'
    };

    const responseResolves = [{
      keyName: 'temperature',
      parseType: 'json',
      parsePath: '$.current.temperature_2m'
    }];

    const attRequest = zk.generateRequestParams(request, responseResolves);
    attRequest.setAttMode({ algorithmType: 'mpctls' });

    const attestation = await zk.startAttestation(attRequest);

    if (!zk.verifyAttestation(attestation)) {
      return { ok: false, reason: 'primus verification failed' };
    }

    return {
      ok: true,
      temperature: parseFloat(attestation.data?.temperature || attestation.data),
      condition: 'live',
      city: 'Dhaka',
      observed_at: Math.floor(Date.now() / 1000),
      source: 'primus-live'
    };
  }

  // Fallback demo (only if no credentials)
  return {
    ok: true,
    temperature: 29.1,
    condition: 'demo',
    city: 'Dhaka',
    observed_at: Math.floor(Date.now() / 1000),
    source: 'demo-fixture'
  };
}

export function verify(proof) {
  if (!proof || proof.ok === false) return { ok: false, reason: proof?.reason || 'invalid' };
  return { ok: true, ...proof };
}
