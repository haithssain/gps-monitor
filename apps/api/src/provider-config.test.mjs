import test from 'node:test';
import assert from 'node:assert/strict';
import { readProviderConfig, validateDataRegion } from './provider-config.mjs';

test('provider configuration accepts the proposed global vendor stack', () => {
  assert.deepEqual(readProviderConfig({
    MAPS_PROVIDER: 'mapbox',
    SMS_PROVIDER: 'twilio',
    EMAIL_PROVIDER: 'aws-ses',
    PAYMENT_PROVIDER: 'stripe',
    CONNECTIVITY_PROVIDER: 'kore',
  }), {
    maps: 'mapbox',
    sms: 'twilio',
    email: 'aws-ses',
    payments: 'stripe',
    connectivity: 'kore',
  });
});

test('provider selections reject unsupported vendors and leave unset providers explicit', () => {
  assert.deepEqual(readProviderConfig({}), {
    maps: null,
    sms: null,
    email: null,
    payments: null,
    connectivity: null,
  });
  assert.throws(() => readProviderConfig({ PAYMENT_PROVIDER: 'unknown' }), /PAYMENT_PROVIDER/);
});

test('deployment region identifiers are validated', () => {
  assert.equal(validateDataRegion('ca-central-1'), 'ca-central-1');
  assert.throws(() => validateDataRegion('Canada Central'), /DATA_REGION/);
});
