import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createOidcVerifier } from './auth.mjs';

test('generic OIDC verifier checks signature, issuer, audience and tenant claim', async (context) => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = 'test-key';
  publicJwk.alg = 'RS256';
  publicJwk.use = 'sig';

  const jwksServer = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ keys: [publicJwk] }));
  });
  await new Promise((resolve) => jwksServer.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise((resolve, reject) => {
    jwksServer.close((error) => error ? reject(error) : resolve());
  }));
  const address = jwksServer.address();
  const issuer = 'https://identity.example.test/';
  const verify = createOidcVerifier({
    issuer,
    jwksUrl: `http://127.0.0.1:${address.port}/.well-known/jwks.json`,
    audience: 'gps-monitor-api',
  });
  const token = await new SignJWT({
    tenant_id: '11111111-1111-4111-8111-111111111111',
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(issuer)
    .setAudience('gps-monitor-api')
    .setSubject('mobile-user')
    .setIssuedAt()
    .setExpirationTime('2m')
    .sign(privateKey);

  const claims = await verify(token);
  assert.equal(claims.sub, 'mobile-user');
  assert.equal(claims.tenant_id, '11111111-1111-4111-8111-111111111111');
  await assert.rejects(verify(`${token}invalid`));
});

test('OIDC verifier fails explicitly when provider configuration is missing', async () => {
  const verify = createOidcVerifier({});
  await assert.rejects(verify('token'), { code: 'OIDC_NOT_CONFIGURED' });
});
