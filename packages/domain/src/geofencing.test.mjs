import test from 'node:test';
import assert from 'node:assert/strict';
import { distanceToRouteMeters, isOnRoute, isPointInPolygon } from './geofencing.mjs';

const square = {
  type: 'Polygon',
  coordinates: [
    [
      [-73.01, 45.49],
      [-72.99, 45.49],
      [-72.99, 45.51],
      [-73.01, 45.51],
      [-73.01, 45.49],
    ],
  ],
};

test('polygon geofence includes interior and boundary, excludes exterior', () => {
  assert.equal(isPointInPolygon([-73, 45.5], square), true);
  assert.equal(isPointInPolygon([-73.01, 45.5], square), true);
  assert.equal(isPointInPolygon([-73.02, 45.5], square), false);
});

test('polygon holes and multipolygons are respected', () => {
  const withHole = {
    type: 'Polygon',
    coordinates: [
      square.coordinates[0],
      [
        [-73.005, 45.495],
        [-72.995, 45.495],
        [-72.995, 45.505],
        [-73.005, 45.505],
        [-73.005, 45.495],
      ],
    ],
  };
  assert.equal(isPointInPolygon([-73, 45.5], withHole), false);
  assert.equal(isPointInPolygon([-73.008, 45.5], { type: 'MultiPolygon', coordinates: [withHole.coordinates] }), true);
});

test('route distance and corridor determine whether a vehicle is on route', () => {
  const route = { type: 'LineString', coordinates: [[-73, 45.5], [-72.99, 45.5]] };
  const distance = distanceToRouteMeters([-72.995, 45.501], route);
  assert.ok(distance > 100 && distance < 120);
  assert.equal(isOnRoute([-72.995, 45.501], route, 150), true);
  assert.equal(isOnRoute([-72.995, 45.501], route, 50), false);
});

test('invalid coordinates, geometries and corridors are rejected', () => {
  assert.throws(() => isPointInPolygon([181, 45], square), TypeError);
  assert.throws(() => isPointInPolygon([-73, 45], { type: 'Point' }), TypeError);
  assert.throws(
    () => isOnRoute([-73, 45], { type: 'LineString', coordinates: [[-73, 45]] }, 10),
    TypeError,
  );
  assert.throws(
    () =>
      isOnRoute(
        [-73, 45],
        { type: 'LineString', coordinates: [[-73, 45], [-72, 45]] },
        -1,
      ),
    TypeError,
  );
});
