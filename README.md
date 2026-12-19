## Real Primus Integration

This demo currently uses an archived fixture.

To enable **real Primus zkTLS**:

1. Go to https://dev.primuslabs.xyz/ and create a project
2. Copy your `appId` and `appSecret`
3. Run: `npm install @primuslabs/zktls-core-sdk`
4. In `lib/proof.mjs`, uncomment the real Primus code block
5. Set environment variables on Vercel:
   - `PRIMUS_APP_ID`
   - `PRIMUS_APP_SECRET`
6. Redeploy

After that, every note will be backed by a live Primus attestation.