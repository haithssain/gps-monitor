import { createRemoteJWKSet, jwtVerify } from 'jose';

export function createOidcVerifier({ issuer, jwksUrl, audience }) {
  if (!issuer || !jwksUrl || !audience) {
    return async () => {
      const error = new Error('OIDC_ISSUER, OIDC_JWKS_URL and OIDC_AUDIENCE are required');
      error.code = 'OIDC_NOT_CONFIGURED';
      throw error;
    };
  }

  const jwks = createRemoteJWKSet(new URL(jwksUrl));

  return async (token) => {
    const { payload } = await jwtVerify(token, jwks, {
      issuer,
      audience,
      algorithms: ['RS256', 'ES256'],
    });
    return payload;
  };
}
