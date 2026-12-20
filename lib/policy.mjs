/**
 * Validate numeric policy bounds before running any external proof fetch (saves Primus quota).
 */
export function validatePolicyOptions(feedId, options = {}) {
  if (!options || typeof options !== 'object') {
    return { valid: true };
  }

  if (options.maxAgeSeconds !== undefined) {
    const age = Number(options.maxAgeSeconds);
    if (!Number.isFinite(age) || age <= 0 || age > 86400) {
      return { valid: false, reason: 'maxAgeSeconds must be between 1 and 86400 seconds.' };
    }
  }

  if (feedId === 'btc' || feedId === 'eth') {
    const defaultMin = feedId === 'eth' ? 200 : 10000;
    const defaultMax = feedId === 'eth' ? 50000 : 500000;
    const min = options.minPrice !== undefined ? Number(options.minPrice) : defaultMin;
    const max = options.maxPrice !== undefined ? Number(options.maxPrice) : defaultMax;
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      return { valid: false, reason: 'Min and Max price thresholds must be valid numbers.' };
    }
    if (min > max) {
      return { valid: false, reason: `Invalid price range: Min ($${min}) cannot exceed Max ($${max}).` };
    }
  } else {
    const min = options.minTemperature !== undefined ? Number(options.minTemperature) : -10;
    const max = options.maxTemperature !== undefined ? Number(options.maxTemperature) : 35;
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      return { valid: false, reason: 'Min and Max temperature thresholds must be valid numbers.' };
    }
    if (min > max) {
      return { valid: false, reason: `Invalid temperature range: Min (${min}°C) cannot exceed Max (${max}°C).` };
    }
  }

  return { valid: true };
}

/**
 * Evaluate GateNote policy gates against a verified or previewed observation.
 */
export function evaluatePolicy(proof, options = {}) {
  if (!proof || proof.ok === false) {
    return {
      ok: false,
      reason: proof?.reason || 'Proof verification failed',
      checks: [
        {
          id: 'proof_present',
          label: 'Proof Integrity',
          passed: false,
          actual: 'invalid',
          expected: 'valid observation'
        }
      ]
    };
  }

  const checks = [];
  const requirePrimusLive = Boolean(options.requirePrimusLive);
  const strictFreshness = Boolean(options.strictFreshness);
  const maxAgeSeconds = Number.isFinite(Number(options.maxAgeSeconds))
    ? Number(options.maxAgeSeconds)
    : 600;

  // 1. Cryptographic Attestation Gate
  if (requirePrimusLive) {
    const isPrimus = proof.source === 'primus-live' && proof.attested === true;
    checks.push({
      id: 'primus_zktls',
      label: 'Primus zkTLS Signature',
      passed: isPrimus,
      actual: isPrimus ? 'attested' : proof.source,
      expected: 'primus-live'
    });
  } else {
    checks.push({
      id: 'primus_zktls',
      label: 'Evidence Source Mode',
      passed: true,
      actual: proof.attested ? 'primus-live (cryptographic)' : `${proof.source} (non-attested)`,
      expected: 'valid observation'
    });
  }

  // 2. Freshness / TTL Gate
  const nowSec = Math.floor(Date.now() / 1000);
  const observedAt = Number(proof.observed_at || 0);
  const ageSeconds = observedAt > 0 ? Math.max(0, nowSec - observedAt) : Number.POSITIVE_INFINITY;

  if (strictFreshness || proof.source !== 'demo-fixture') {
    const fresh = Number.isFinite(ageSeconds) && ageSeconds <= maxAgeSeconds;
    checks.push({
      id: 'freshness',
      label: 'Observation Freshness',
      passed: fresh,
      actual: Number.isFinite(ageSeconds) ? `${ageSeconds}s old` : 'missing timestamp',
      expected: `<= ${maxAgeSeconds}s`
    });
  } else {
    checks.push({
      id: 'freshness',
      label: 'Observation Freshness',
      passed: true,
      actual: `archived fixture (${ageSeconds}s old, strict freshness off)`,
      expected: 'strict freshness disabled for demo fixture'
    });
  }

  // 3. Domain Value Gate (Feed-specific policy condition)
  if (proof.feedId === 'btc' || proof.feedId === 'eth') {
    const defaultMin = proof.feedId === 'eth' ? 200 : 10000;
    const defaultMax = proof.feedId === 'eth' ? 50000 : 500000;
    const label = proof.feedId === 'eth' ? 'ETH/USD Policy Range' : 'BTC/USDT Policy Range';

    const minPrice = Number.isFinite(Number(options.minPrice)) ? Number(options.minPrice) : defaultMin;
    const maxPrice = Number.isFinite(Number(options.maxPrice)) ? Number(options.maxPrice) : defaultMax;
    const val = Number(proof.price);
    const passed = Number.isFinite(val) && val >= minPrice && val <= maxPrice;

    checks.push({
      id: 'value_range',
      label,
      passed,
      actual: Number.isFinite(val) ? `$${val.toLocaleString('en-US')}` : 'NaN',
      expected: `$${minPrice.toLocaleString('en-US')} to $${maxPrice.toLocaleString('en-US')}`
    });
  } else {
    const minTemp = Number.isFinite(Number(options.minTemperature)) ? Number(options.minTemperature) : -10;
    const maxTemp = Number.isFinite(Number(options.maxTemperature)) ? Number(options.maxTemperature) : 35;
    const val = Number(proof.temperature);
    const passed = Number.isFinite(val) && val >= minTemp && val <= maxTemp;

    checks.push({
      id: 'value_range',
      label: 'Temperature Policy Gate',
      passed,
      actual: Number.isFinite(val) ? `${val}°C` : 'NaN',
      expected: `${minTemp}°C to ${maxTemp}°C`
    });
  }

  const failed = checks.filter((c) => !c.passed);
  if (failed.length > 0) {
    return {
      ok: false,
      reason: failed.map((f) => `${f.label}: got ${f.actual}, expected ${f.expected}`).join(' | '),
      checks
    };
  }

  return {
    ok: true,
    reason: null,
    checks
  };
}
