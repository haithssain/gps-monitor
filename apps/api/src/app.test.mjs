import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app.mjs';

const tenantId = '11111111-1111-4111-8111-111111111111';
const vehicleId = '22222222-2222-4222-8222-222222222222';
const trackerId = '33333333-3333-4333-8333-333333333333';

async function createTestApp({
  query = async () => ({ rows: [] }),
  dataRegion,
  claims = { tenant_id: tenantId },
} = {}) {
  const app = await createApp({
    logger: false,
    pool: { query },
    dataRegion,
    verifyAccessToken: async (token) => {
      if (token !== 'valid-access-token') throw new Error('Invalid test token');
      return claims;
    },
  });
  return app;
}

test('mobile client receives a clear authentication error without a bearer token', async (context) => {
  const app = await createTestApp();
  context.after(() => app.close());

  const response = await app.inject({ method: 'GET', url: '/v1/vehicles' });
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error, 'unauthorized');
});

test('regional API rejects tenant tokens routed to a different home region', async (context) => {
  let queryCount = 0;
  const app = await createTestApp({
    dataRegion: 'ca-central-1',
    claims: { tenant_id: tenantId, tenant_region: 'eu-west-1' },
    query: async () => {
      queryCount += 1;
      return { rows: [] };
    },
  });
  context.after(() => app.close());

  const response = await app.inject({
    method: 'GET',
    url: '/v1/vehicles',
    headers: { authorization: 'Bearer valid-access-token' },
  });
  assert.equal(response.statusCode, 421);
  assert.deepEqual(
    { tenantRegion: response.json().tenantRegion, apiRegion: response.json().apiRegion },
    { tenantRegion: 'eu-west-1', apiRegion: 'ca-central-1' },
  );
  assert.equal(queryCount, 0);
});

test('tenant preferences update locale, currency, time zone and retention under tenant scope', async (context) => {
  let queryValues;
  const app = await createTestApp({
    query: async (_text, values) => {
      queryValues = values;
      return {
        rows: [{
          home_region: 'eu-west-1',
          country_code: 'FR',
          default_locale: 'fr',
          time_zone: 'Europe/Paris',
          currency: 'EUR',
          distance_unit: 'km',
          location_retention_days: 180,
        }],
      };
    },
  });
  context.after(() => app.close());

  const response = await app.inject({
    method: 'PATCH',
    url: '/v1/tenant/preferences',
    headers: { authorization: 'Bearer valid-access-token' },
    payload: {
      countryCode: 'FR',
      locale: 'fr',
      timeZone: 'Europe/Paris',
      currency: 'EUR',
      distanceUnit: 'km',
      locationRetentionDays: 180,
    },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(queryValues[0], tenantId);
  assert.deepEqual(response.json(), {
    homeRegion: 'eu-west-1',
    countryCode: 'FR',
    locale: 'fr',
    timeZone: 'Europe/Paris',
    currency: 'EUR',
    distanceUnit: 'km',
    locationRetentionDays: 180,
  });
});

test('invalid tenant time zones are rejected before database access', async (context) => {
  let queryCount = 0;
  const app = await createTestApp({
    query: async () => {
      queryCount += 1;
      return { rows: [] };
    },
  });
  context.after(() => app.close());

  const response = await app.inject({
    method: 'PATCH',
    url: '/v1/tenant/preferences',
    headers: { authorization: 'Bearer valid-access-token' },
    payload: { timeZone: 'Mars/Olympus' },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, 'invalid_timezone');
  assert.equal(queryCount, 0);
});

test('vehicle listing is tenant-scoped and returns mobile-friendly cursor data', async (context) => {
  let queryText;
  let queryValues;
  const app = await createTestApp({
    query: async (text, values) => {
      queryText = text;
      queryValues = values;
      return {
        rows: [
          {
            id: vehicleId,
            name: 'Truck 1',
            registration: 'ABC 123',
            created_at: new Date('2026-01-02T03:04:05.000Z'),
          },
        ],
      };
    },
  });
  context.after(() => app.close());

  const response = await app.inject({
    method: 'GET',
    url: '/v1/vehicles?limit=10',
    headers: { authorization: 'Bearer valid-access-token' },
  });

  test('tracker registration stores international hardware and network metadata', async (context) => {
    let queryValues;
    const app = await createTestApp({
      query: async (_text, values) => {
        queryValues = values;
        return {
          rows: [{
            id: trackerId,
            vehicle_id: vehicleId,
            imei: '123456789012345',
            protocol: 'teltonika',
            hardware_model: 'FMC920',
            firmware_version: '1.2.3',
            sim_provider: 'kore',
            network_country: 'DE',
            radio_access: 'lte-cat-1',
            created_at: '2026-01-02T03:04:05.000Z',
          }],
        };
      },
    });
    context.after(() => app.close());

    const response = await app.inject({
      method: 'POST',
      url: '/v1/trackers',
      headers: { authorization: 'Bearer valid-access-token' },
      payload: {
        vehicleId,
        imei: '123456789012345',
        protocol: 'teltonika',
        hardwareModel: 'FMC920',
        firmwareVersion: '1.2.3',
        simProvider: 'kore',
        networkCountry: 'DE',
        radioAccess: 'lte-cat-1',
      },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(queryValues[1], tenantId);
    assert.equal(queryValues[7], 'kore');
    assert.equal(queryValues[8], 'DE');
    assert.equal(response.json().radioAccess, 'lte-cat-1');
    assert.equal(response.json().deviceToken.length, 43);
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(queryValues, [tenantId, null, null, 11]);
  assert.match(queryText, /tenant_id = \$1/);
  assert.deepEqual(response.json(), {
    data: [{
      id: vehicleId,
      name: 'Truck 1',
      registration: 'ABC 123',
      createdAt: '2026-01-02T03:04:05.000Z',
    }],
    nextCursor: null,
  });
});

test('invalid pagination cursors are rejected before reaching the database', async (context) => {
  let queryCount = 0;
  const app = await createTestApp({
    query: async () => {
      queryCount += 1;
      return { rows: [] };
    },
  });
  context.after(() => app.close());

  const response = await app.inject({
    method: 'GET',
    url: '/v1/vehicles?cursor=not-a-cursor',
    headers: { authorization: 'Bearer valid-access-token' },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, 'invalid_cursor');
  assert.equal(queryCount, 0);
});

test('location history cursor supports database-generated numeric IDs', async (context) => {
  let queryValues;
  const app = await createTestApp({
    query: async (_text, values) => {
      queryValues = values;
      return {
        rows: [
          {
            id: '42',
            vehicle_id: vehicleId,
            recorded_at: '2026-01-02T03:04:05.000Z',
            received_at: '2026-01-02T03:04:06.000Z',
            longitude: -73.56,
            latitude: 45.5,
          },
        ],
      };
    },
  });
  context.after(() => app.close());

  const cursor = Buffer.from('2026-01-01T00:00:00.000Z|41').toString('base64url');
  const response = await app.inject({
    method: 'GET',
    url: `/v1/vehicles/${vehicleId}/locations?cursor=${cursor}`,
    headers: { authorization: 'Bearer valid-access-token' },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(queryValues[3], '41');
  assert.equal(response.json().data[0].id, '42');
});

test('tracker token authenticates and duplicate telemetry is acknowledged idempotently', async (context) => {
  const calls = [];
  const app = await createTestApp({
    query: async (text, values) => {
      calls.push({ text, values });
      if (text.includes('FROM trackers') && text.includes('device_token_hash')) {
        return { rows: [{ id: trackerId, tenant_id: tenantId, vehicle_id: vehicleId }] };
      }
      if (text.includes('WITH inserted AS')) return { rows: [{ inserted: false }] };
      throw new Error('Unexpected query');
    },
  });
  context.after(() => app.close());

  const response = await app.inject({
    method: 'POST',
    url: `/v1/trackers/${trackerId}/positions`,
    headers: { 'x-tracker-token': 'A'.repeat(43) },
    payload: {
      messageId: 'message-001',
      recordedAt: '2026-01-02T03:04:05.000Z',
      longitude: -73.56,
      latitude: 45.5,
    },
  });

  assert.equal(response.statusCode, 202);
  assert.deepEqual(response.json(), { accepted: true, duplicate: true });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].values[0], trackerId);
  assert.notEqual(calls[0].values[1], 'A'.repeat(43));
});

test('alert rules are created for the authenticated tenant only', async (context) => {
  let queryValues;
  const alertRuleId = '44444444-4444-4444-8444-444444444444';
  const app = await createTestApp({
    query: async (_text, values) => {
      queryValues = values;
      return {
        rows: [{
          id: alertRuleId,
          vehicle_id: vehicleId,
          geofence_id: '55555555-5555-4555-8555-555555555555',
          channel: 'sms',
          destination: '+15145550123',
          enabled: true,
          created_at: '2026-01-02T03:04:05.000Z',
        }],
      };
    },
  });
  context.after(() => app.close());

  const response = await app.inject({
    method: 'POST',
    url: '/v1/alert-rules',
    headers: { authorization: 'Bearer valid-access-token' },
    payload: {
      vehicleId,
      geofenceId: '55555555-5555-4555-8555-555555555555',
      channel: 'sms',
      destination: '+15145550123',
    },
  });

  assert.equal(response.statusCode, 201);
  assert.equal(queryValues[1], tenantId);
  assert.equal(response.json().channel, 'sms');
});

test('invalid alert destinations are rejected before database access', async (context) => {
  let queryCount = 0;
  const app = await createTestApp({
    query: async () => {
      queryCount += 1;
      return { rows: [] };
    },
  });
  context.after(() => app.close());

  const response = await app.inject({
    method: 'POST',
    url: '/v1/alert-rules',
    headers: { authorization: 'Bearer valid-access-token' },
    payload: {
      vehicleId,
      geofenceId: '55555555-5555-4555-8555-555555555555',
      channel: 'sms',
      destination: 'not-an-e164-number',
    },
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, 'invalid_request');
  assert.equal(queryCount, 0);
});

test('malformed or out-of-range geofence coordinates are rejected before database access', async (context) => {
  let queryCount = 0;
  const app = await createTestApp({
    query: async () => {
      queryCount += 1;
      return { rows: [] };
    },
  });
  context.after(() => app.close());

  const response = await app.inject({
    method: 'POST',
    url: '/v1/geofences',
    headers: { authorization: 'Bearer valid-access-token' },
    payload: {
      name: 'Invalid zone',
      kind: 'polygon',
      geometry: {
        type: 'Polygon',
        coordinates: [[[181, 45], [182, 45], [182, 46], [181, 45]]],
      },
    },
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, 'invalid_geometry');
  assert.equal(queryCount, 0);
});

test('OpenAPI is available and readiness reports a missing database', async (context) => {
  const app = await createApp({
    logger: false,
    verifyAccessToken: async () => ({ tenant_id: tenantId }),
  });
  context.after(() => app.close());

  const openapi = await app.inject({ method: 'GET', url: '/v1/openapi.json' });
  assert.equal(openapi.statusCode, 200);
  assert.equal(openapi.json().info.title, 'GPS Monitor Vehicle API');
  assert.ok(openapi.json().paths['/v1/vehicles']);
  assert.ok(openapi.json().paths['/v1/alert-rules']);
  assert.ok(openapi.json().paths['/v1/billing/entitlements']);

  const ready = await app.inject({ method: 'GET', url: '/health/ready' });
  assert.equal(ready.statusCode, 503);
  assert.equal(ready.json().error, 'database_unavailable');
});
