const EARTH_RADIUS_METERS = 6_371_008.8;

function isPosition(position) {
  return (
    Array.isArray(position) &&
    position.length >= 2 &&
    Number.isFinite(position[0]) &&
    Number.isFinite(position[1]) &&
    Math.abs(position[0]) <= 180 &&
    Math.abs(position[1]) <= 90
  );
}

function assertPosition(position) {
  if (!isPosition(position)) {
    throw new TypeError('Position must be a [longitude, latitude] coordinate');
  }
}

function isOnSegment(point, start, end) {
  const cross =
    (point[1] - start[1]) * (end[0] - start[0]) -
    (point[0] - start[0]) * (end[1] - start[1]);
  if (Math.abs(cross) > 1e-10) return false;

  return (
    point[0] >= Math.min(start[0], end[0]) - 1e-10 &&
    point[0] <= Math.max(start[0], end[0]) + 1e-10 &&
    point[1] >= Math.min(start[1], end[1]) - 1e-10 &&
    point[1] <= Math.max(start[1], end[1]) + 1e-10
  );
}

function isInsideRing(point, ring) {
  if (!Array.isArray(ring) || ring.length < 4 || !ring.every(isPosition)) {
    throw new TypeError('Polygon rings must contain at least four valid coordinates');
  }

  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const current = ring[i];
    const previous = ring[j];
    if (isOnSegment(point, previous, current)) return true;

    const crossesLatitude = (current[1] > point[1]) !== (previous[1] > point[1]);
    if (
      crossesLatitude &&
      point[0] <
        ((previous[0] - current[0]) * (point[1] - current[1])) /
          (previous[1] - current[1]) +
          current[0]
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function isInsidePolygon(point, rings) {
  if (!Array.isArray(rings) || rings.length === 0 || !isInsideRing(point, rings[0])) {
    return false;
  }
  return !rings.slice(1).some((hole) => isInsideRing(point, hole));
}

export function isPointInPolygon(position, geometry) {
  assertPosition(position);
  if (geometry?.type === 'Polygon') {
    return isInsidePolygon(position, geometry.coordinates);
  }
  if (geometry?.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)) {
    return geometry.coordinates.some((polygon) => isInsidePolygon(position, polygon));
  }
  throw new TypeError('Geometry must be a GeoJSON Polygon or MultiPolygon');
}

function projectToLocalMeters(position, referenceLatitude) {
  const longitudeRadians = (position[0] * Math.PI) / 180;
  const latitudeRadians = (position[1] * Math.PI) / 180;
  const referenceRadians = (referenceLatitude * Math.PI) / 180;
  return [
    EARTH_RADIUS_METERS * longitudeRadians * Math.cos(referenceRadians),
    EARTH_RADIUS_METERS * latitudeRadians,
  ];
}

function distanceToSegment(point, start, end, referenceLatitude) {
  const p = projectToLocalMeters(point, referenceLatitude);
  const a = projectToLocalMeters(start, referenceLatitude);
  const b = projectToLocalMeters(end, referenceLatitude);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSquared = dx * dx + dy * dy;
  const fraction =
    lengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared));
  return Math.hypot(p[0] - (a[0] + fraction * dx), p[1] - (a[1] + fraction * dy));
}

function distanceToLine(position, line) {
  if (!Array.isArray(line) || line.length < 2 || !line.every(isPosition)) {
    throw new TypeError('Route lines must contain at least two valid coordinates');
  }

  let minimum = Infinity;
  for (let i = 1; i < line.length; i += 1) {
    minimum = Math.min(
      minimum,
      distanceToSegment(position, line[i - 1], line[i], position[1]),
    );
  }
  return minimum;
}

export function distanceToRouteMeters(position, geometry) {
  assertPosition(position);
  if (geometry?.type === 'LineString') {
    return distanceToLine(position, geometry.coordinates);
  }
  if (geometry?.type === 'MultiLineString' && Array.isArray(geometry.coordinates)) {
    if (geometry.coordinates.length === 0) {
      throw new TypeError('Route must contain at least one line');
    }
    return Math.min(...geometry.coordinates.map((line) => distanceToLine(position, line)));
  }
  throw new TypeError('Geometry must be a GeoJSON LineString or MultiLineString');
}

export function isOnRoute(position, route, corridorMeters) {
  if (!Number.isFinite(corridorMeters) || corridorMeters < 0) {
    throw new TypeError('Route corridor must be a non-negative number of meters');
  }
  return distanceToRouteMeters(position, route) <= corridorMeters;
}
