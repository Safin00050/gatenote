import { loadProof, verify } from '../lib/proof.mjs';

const proof = loadProof();
const result = verify(proof);

console.log('GateNote Proof Check');
console.log('OK:', result.ok);
console.log(result);
