import { validateDataRegion } from '../../api/src/provider-config.mjs';

const deleteBatchSql = `WITH expired AS (
  SELECT locations.id
  FROM location_events AS locations
  JOIN tenants ON tenants.id = locations.tenant_id
  WHERE tenants.home_region = $1
    AND tenants.location_retention_days IS NOT NULL
    AND locations.recorded_at <
      now() - make_interval(days => tenants.location_retention_days)
  ORDER BY locations.recorded_at
  LIMIT $2
)
DELETE FROM location_events AS locations
USING expired
WHERE locations.id = expired.id`;

export async function purgeExpiredLocations(pool, region, batchSize = 10000) {
  validateDataRegion(region);
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new TypeError('batchSize must be a positive integer');
  }

  let deleted = 0;
  for (;;) {
    const result = await pool.query(deleteBatchSql, [region, batchSize]);
    deleted += result.rowCount;
    if (result.rowCount < batchSize) return deleted;
  }
}
