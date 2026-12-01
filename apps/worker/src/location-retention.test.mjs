import test from 'node:test';
import assert from 'node:assert/strict';
import { purgeExpiredLocations } from './location-retention.mjs';

test('retention purge deletes in bounded batches for only the selected region', async () => {
  const calls = [];
  const counts = [2, 1, 0];
  const deleted = await purgeExpiredLocations({
    async query(sql, values) {
      calls.push({ sql, values });
      return { rowCount: counts.shift() };
    },
  }, 'eu-west-1', 2);

  assert.equal(deleted, 3);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ sql, values }) => sql.includes('tenants.home_region = $1') && values[0] === 'eu-west-1'));
  assert.ok(calls.every(({ sql }) => sql.includes('location_retention_days IS NOT NULL')));
});

test('retention purge rejects missing region and invalid batch sizes', async () => {
  await assert.rejects(() => purgeExpiredLocations({ query: async () => ({ rowCount: 0 }) }, '', 10), /DATA_REGION/);
  await assert.rejects(() => purgeExpiredLocations({ query: async () => ({ rowCount: 0 }) }, 'ca-central-1', 0), /batchSize/);
});
