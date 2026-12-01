import { Pool } from 'pg';
import { createApp } from './app.mjs';
import { createOidcVerifier } from './auth.mjs';
import { readProviderConfig, validateDataRegion } from './provider-config.mjs';

function parseAllowedOrigins(value = '') {
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
const dataRegion = process.env.DATA_REGION ? validateDataRegion(process.env.DATA_REGION) : undefined;
const providerConfig = readProviderConfig();
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535');
}
if (process.env.NODE_ENV === 'production' && !dataRegion) {
  throw new Error('DATA_REGION is required when NODE_ENV=production');
}
if (
  process.env.NODE_ENV === 'production' &&
  (!process.env.DATABASE_URL || !process.env.OIDC_ISSUER || !process.env.OIDC_JWKS_URL || !process.env.OIDC_AUDIENCE)
) {
  throw new Error('DATABASE_URL and all OIDC settings are required in production');
}

const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: true } : undefined,
      max: Number(process.env.DATABASE_POOL_SIZE ?? 10),
    })
  : undefined;

const app = await createApp({
  pool,
  dataRegion,
  verifyAccessToken: createOidcVerifier({
    issuer: process.env.OIDC_ISSUER,
    jwksUrl: process.env.OIDC_JWKS_URL,
    audience: process.env.OIDC_AUDIENCE,
  }),
  allowedOrigins: parseAllowedOrigins(process.env.CORS_ORIGINS),
});

try {
  await app.listen({ port, host });
  app.log.info({ dataRegion: dataRegion ?? 'local', providers: providerConfig }, 'API started');
} catch (error) {
  app.log.error(error);
  await pool?.end();
  process.exitCode = 1;
}

async function shutdown(signal) {
  app.log.info({ signal }, 'Shutting down API');
  await app.close();
  await pool?.end();
}

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
