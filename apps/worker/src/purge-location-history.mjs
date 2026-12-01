import { Pool } from 'pg';
import { validateDataRegion } from '../../api/src/provider-config.mjs';
import { purgeExpiredLocations } from './location-retention.mjs';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required to run the location-retention job');
}

const region = validateDataRegion(process.env.DATA_REGION);
const pool = new Pool({
  connectionString: databaseUrl,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: true } : undefined,
  max: 1,
});

try {
  const deleted = await purgeExpiredLocations(pool, region);
  console.log(JSON.stringify({ event: 'location_retention_complete', region, deleted }));
} catch (error) {
  console.error(JSON.stringify({
    event: 'location_retention_failed',
    region,
    message: error.message,
  }));
  process.exitCode = 1;
} finally {
  await pool.end();
}
