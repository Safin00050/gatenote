import { getPrimusStatus, loadProof, verify } from '../lib/proof.mjs';
import { evaluatePolicy } from '../lib/policy.mjs';

async function main() {
  const status = await getPrimusStatus();
  console.log('GateNote Primus Readiness Check');
  console.log(JSON.stringify(status, null, 2));

  const proof = await loadProof({ mode: status.readyForLive ? 'primus' : 'fixture' });
  const checked = await verify(proof);
  const policy = evaluatePolicy(checked);

  console.log('\nGateNote Proof Check');
  console.log('OK:', checked.ok && policy.ok);
  console.log(JSON.stringify({ proof: checked, policy }, null, 2));

  process.exit(checked.ok && policy.ok ? 0 : 1);
}

main().catch((err) => {
  console.error('Verify failed:', err);
  process.exit(1);
});
