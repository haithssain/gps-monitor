import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const uuidPattern = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$';
const uuidSchema = { type: 'string', pattern: uuidPattern };
const problemSchema = {
  type: 'object',
  properties: {
    error: { type: 'string' },
    message: { type: 'string' },
    requestId: { type: 'string' },
    tenantRegion: { type: ['string', 'null'] },
    apiRegion: { type: 'string' },
  },
  required: ['error', 'message', 'requestId'],
};

class ApiError extends Error {
  constructor(statusCode, code, message, details) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function decodeCursor(cursor, idType = 'uuid') {
  if (!cursor) return null;
  try {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
    const separator = decoded.indexOf('|');
    const timestamp = decoded.slice(0, separator);
    const id = decoded.slice(separator + 1);
    const validId =
      idType === 'uuid'
        ? new RegExp(uuidPattern, 'i').test(id)
        : /^[1-9][0-9]*$/.test(id);
    if (
      separator < 0 ||
      Number.isNaN(Date.parse(timestamp)) ||
      !validId
    ) {
      throw new Error('Invalid cursor value');
    }
    return [timestamp, id];
  } catch {
    throw new ApiError(400, 'invalid_cursor', 'The pagination cursor is invalid.');
  }
}

function encodeCursor(timestamp, id) {
  return Buffer.from(`${new Date(timestamp).toISOString()}|${id}`).toString('base64url');
}

function paginationSchema() {
  return {
    type: 'object',
    properties: {
      limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
      cursor: { type: 'string', maxLength: 256 },
    },
  };
}

function authenticatedRoute() {
  return { security: [{ bearerAuth: [] }] };
}

function locationItem(row) {
  return {
    id: row.id,
    vehicleId: row.vehicle_id,
    recordedAt: row.recorded_at,
    receivedAt: row.received_at,
    position: { longitude: row.longitude, latitude: row.latitude },
    speedKph: row.speed_kph,
    headingDegrees: row.heading_degrees,
    accuracyMeters: row.accuracy_meters,
  };
}

function isPosition(coordinate) {
  return (
    Array.isArray(coordinate) &&
    coordinate.length >= 2 &&
    Number.isFinite(coordinate[0]) &&
    Number.isFinite(coordinate[1]) &&
    Math.abs(coordinate[0]) <= 180 &&
    Math.abs(coordinate[1]) <= 90
  );
}

function isLineString(coordinates) {
  return Array.isArray(coordinates) && coordinates.length >= 2 && coordinates.every(isPosition);
}

function isPolygon(coordinates) {
  return (
    Array.isArray(coordinates) &&
    coordinates.length > 0 &&
    coordinates.every((ring) =>
      Array.isArray(ring) &&
      ring.length >= 4 &&
      ring.every(isPosition) &&
      ring[0][0] === ring.at(-1)[0] &&
      ring[0][1] === ring.at(-1)[1]
    )
  );
}

function hasValidCoordinates(geometry) {
  switch (geometry.type) {
    case 'Polygon':
      return isPolygon(geometry.coordinates);
    case 'MultiPolygon':
      return (
        Array.isArray(geometry.coordinates) &&
        geometry.coordinates.length > 0 &&
        geometry.coordinates.every(isPolygon)
      );
    case 'LineString':
      return isLineString(geometry.coordinates);
    case 'MultiLineString':
      return (
        Array.isArray(geometry.coordinates) &&
        geometry.coordinates.length > 0 &&
        geometry.coordinates.every(isLineString)
      );
    default:
      return false;
  }
}

export async function createApp({
  pool,
  verifyAccessToken,
  dataRegion,
  allowedOrigins = [],
  logger = true,
} = {}) {
  if (typeof verifyAccessToken !== 'function') {
    throw new Error('An OIDC access-token verifier is required');
  }

  const app = Fastify({
    logger,
    bodyLimit: 256 * 1024,
    requestIdHeader: 'x-request-id',
    genReqId: () => randomUUID(),
  });

  await app.register(helmet);
  await app.register(cors, {
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(new ApiError(403, 'origin_not_allowed', 'This origin is not allowed.'));
    },
    methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['authorization', 'content-type', 'x-tracker-token', 'idempotency-key'],
    maxAge: 86400,
  });
  await app.register(rateLimit, {
    max: 120,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.ip,
  });
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'GPS Monitor Vehicle API',
        description: 'Versioned REST API for mobile fleet and GPS tracker clients.',
        version: '1.0.0',
      },
      servers: [{ url: '/' }],
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        },
      },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  app.decorateRequest('tenantId', null);

  app.addHook('preHandler', async (request) => {
    if (!request.routeOptions.config.authenticated) return;

    const authorization = request.headers.authorization;
    const match = typeof authorization === 'string' && authorization.match(/^Bearer ([^\s]+)$/);
    if (!match) {
      throw new ApiError(401, 'unauthorized', 'A valid Bearer access token is required.');
    }

    let claims;
    try {
      claims = await verifyAccessToken(match[1]);
    } catch (error) {
      if (error.code === 'OIDC_NOT_CONFIGURED') {
        throw new ApiError(503, 'authentication_not_configured', 'OIDC authentication is not configured.');
      }
      throw new ApiError(401, 'unauthorized', 'The access token is invalid or expired.');
    }

    if (typeof claims?.tenant_id !== 'string' || !new RegExp(uuidPattern, 'i').test(claims.tenant_id)) {
      throw new ApiError(403, 'tenant_required', 'The access token must contain a valid tenant_id claim.');
    }
    if (dataRegion && claims.tenant_region !== dataRegion) {
      throw new ApiError(
        421,
        'tenant_region_mismatch',
        'Route this request to the tenant home region.',
        { tenantRegion: claims.tenant_region ?? null, apiRegion: dataRegion },
      );
    }
    request.tenantId = claims.tenant_id;
  });

  app.setErrorHandler((error, request, reply) => {
    if (error.validation) {
      reply.code(400).send({
        error: 'invalid_request',
        message: 'The request does not match the endpoint schema.',
        requestId: request.id,
      });
      return;
    }

    if (error instanceof ApiError) {
      reply.code(error.statusCode).send({
        error: error.code,
        message: error.message,
        requestId: request.id,
        ...error.details,
      });
      return;
    }

    if (error.code === '23505') {
      reply.code(409).send({
        error: 'conflict',
        message: 'A resource with the supplied identifier already exists.',
        requestId: request.id,
      });
      return;
    }
    if (error.code === '23503') {
      reply.code(404).send({
        error: 'resource_not_found',
        message: 'A referenced resource was not found for this tenant.',
        requestId: request.id,
      });
      return;
    }
    if (error.code === '22023' || error.code === '22003') {
      reply.code(400).send({
        error: 'invalid_geometry',
        message: 'The supplied geometry or coordinate is invalid.',
        requestId: request.id,
      });
      return;
    }
    if (
      (typeof error.code === 'string' && error.code.startsWith('08')) ||
      ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', '57P01'].includes(error.code)
    ) {
      reply.code(503).send({
        error: 'database_unavailable',
        message: 'The database is temporarily unavailable.',
        requestId: request.id,
      });
      return;
    }

    request.log.error({ err: error }, 'Unhandled API error');
    reply.code(500).send({
      error: 'internal_error',
      message: 'An unexpected error occurred.',
      requestId: request.id,
    });
  });

  app.setNotFoundHandler((request, reply) => {
    reply.code(404).send({
      error: 'not_found',
      message: 'The requested endpoint does not exist.',
      requestId: request.id,
    });
  });

  function requirePool() {
    if (!pool) {
      throw new ApiError(503, 'database_unavailable', 'Database access is not configured.');
    }
    return pool;
  }

  app.get('/health/live', {
    schema: { tags: ['health'], summary: 'Check whether the API process is alive' },
  }, async () => ({ status: 'ok' }));

  app.get('/health/ready', {
    schema: {
      tags: ['health'],
      summary: 'Check API and database readiness',
      response: { 503: problemSchema },
    },
  }, async (request, reply) => {
    if (!pool) {
      reply.code(503);
      return { error: 'database_unavailable', message: 'Database access is not configured.', requestId: request.id };
    }
    await pool.query('SELECT 1');
    return { status: 'ready' };
  });

  app.get('/v1/openapi.json', {
    schema: { tags: ['documentation'], summary: 'Download the OpenAPI specification' },
  }, async () => app.swagger());

  app.get('/v1/tenant/preferences', {
    config: { authenticated: true },
    schema: {
      ...authenticatedRoute(),
      tags: ['tenant'],
      summary: 'Get tenant region, locale, currency, units and retention preferences',
    },
  }, async (request) => {
    const db = requirePool();
    const result = await db.query(
      `SELECT home_region, country_code, default_locale, time_zone, currency,
              distance_unit, location_retention_days
       FROM tenants
       WHERE id = $1`,
      [request.tenantId],
    );
    if (result.rows.length === 0) {
      throw new ApiError(404, 'tenant_not_found', 'The tenant was not found.');
    }
    const tenant = result.rows[0];
    return {
      homeRegion: tenant.home_region,
      countryCode: tenant.country_code?.trim() ?? null,
      locale: tenant.default_locale,
      timeZone: tenant.time_zone,
      currency: tenant.currency,
      distanceUnit: tenant.distance_unit,
      locationRetentionDays: tenant.location_retention_days,
    };
  });

  app.patch('/v1/tenant/preferences', {
    config: { authenticated: true },
    schema: {
      ...authenticatedRoute(),
      tags: ['tenant'],
      summary: 'Update tenant localization and location-retention preferences',
      body: {
        type: 'object',
        minProperties: 1,
        additionalProperties: false,
        properties: {
          countryCode: { type: 'string', pattern: '^[A-Z]{2}$' },
          locale: { type: 'string', enum: ['fr', 'en', 'de', 'ar', 'zh'] },
          timeZone: { type: 'string', minLength: 1, maxLength: 100 },
          currency: { type: 'string', pattern: '^[A-Z]{3}$' },
          distanceUnit: { type: 'string', enum: ['km', 'mi'] },
          locationRetentionDays: { type: 'integer', minimum: 1, maximum: 3650 },
        },
      },
    },
  }, async (request) => {
    const preferences = request.body;
    if (preferences.timeZone) {
      try {
        new Intl.DateTimeFormat('en', { timeZone: preferences.timeZone }).format();
      } catch {
        throw new ApiError(400, 'invalid_timezone', 'The supplied time zone is not recognized.');
      }
    }

    const db = requirePool();
    const result = await db.query(
      `UPDATE tenants SET
         country_code = COALESCE($2, country_code),
         default_locale = COALESCE($3, default_locale),
         time_zone = COALESCE($4, time_zone),
         currency = COALESCE($5, currency),
         distance_unit = COALESCE($6, distance_unit),
         location_retention_days = COALESCE($7, location_retention_days)
       WHERE id = $1
       RETURNING home_region, country_code, default_locale, time_zone, currency,
                 distance_unit, location_retention_days`,
      [
        request.tenantId,
        preferences.countryCode ?? null,
        preferences.locale ?? null,
        preferences.timeZone ?? null,
        preferences.currency ?? null,
        preferences.distanceUnit ?? null,
        preferences.locationRetentionDays ?? null,
      ],
    );
    if (result.rows.length === 0) {
      throw new ApiError(404, 'tenant_not_found', 'The tenant was not found.');
    }
    const tenant = result.rows[0];
    return {
      homeRegion: tenant.home_region,
      countryCode: tenant.country_code?.trim() ?? null,
      locale: tenant.default_locale,
      timeZone: tenant.time_zone,
      currency: tenant.currency,
      distanceUnit: tenant.distance_unit,
      locationRetentionDays: tenant.location_retention_days,
    };
  });

  app.get('/v1/vehicles', {
    config: { authenticated: true },
    schema: {
      ...authenticatedRoute(),
      tags: ['vehicles'],
      summary: 'List vehicles for the authenticated tenant',
      querystring: paginationSchema(),
    },
  }, async (request) => {
    const db = requirePool();
    const limit = request.query.limit ?? 50;
    const cursor = decodeCursor(request.query.cursor);
    const result = await db.query(
      `SELECT id, name, registration, created_at
       FROM vehicles
       WHERE tenant_id = $1
         AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
       ORDER BY created_at DESC, id DESC
       LIMIT $4`,
      [request.tenantId, cursor?.[0] ?? null, cursor?.[1] ?? null, limit + 1],
    );
    const hasMore = result.rows.length > limit;
    const rows = result.rows.slice(0, limit);
    return {
      data: rows.map((row) => ({
        id: row.id,
        name: row.name,
        registration: row.registration,
        createdAt: row.created_at,
      })),
      nextCursor: hasMore ? encodeCursor(rows.at(-1).created_at, rows.at(-1).id) : null,
    };
  });

  app.post('/v1/vehicles', {
    config: { authenticated: true },
    schema: {
      ...authenticatedRoute(),
      tags: ['vehicles'],
      summary: 'Create a vehicle',
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 120 },
          registration: { type: 'string', maxLength: 40 },
        },
      },
    },
  }, async (request, reply) => {
    const db = requirePool();
    const result = await db.query(
      `INSERT INTO vehicles (id, tenant_id, name, registration)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, registration, created_at`,
      [randomUUID(), request.tenantId, request.body.name.trim(), request.body.registration ?? null],
    );
    const vehicle = result.rows[0];
    reply.code(201);
    return {
      id: vehicle.id,
      name: vehicle.name,
      registration: vehicle.registration,
      createdAt: vehicle.created_at,
    };
  });

  app.post('/v1/trackers', {
    config: { authenticated: true },
    schema: {
      ...authenticatedRoute(),
      tags: ['trackers'],
      summary: 'Register a GPS tracker and issue its one-time device token',
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['vehicleId', 'imei', 'protocol'],
        properties: {
          vehicleId: uuidSchema,
          imei: { type: 'string', pattern: '^[0-9]{8,20}$' },
          protocol: { type: 'string', minLength: 1, maxLength: 80 },
          hardwareModel: { type: 'string', maxLength: 120 },
          firmwareVersion: { type: 'string', maxLength: 80 },
          simProvider: { type: 'string', maxLength: 100 },
          networkCountry: { type: 'string', pattern: '^[A-Z]{2}$' },
          radioAccess: {
            type: 'string',
            enum: ['lte-m', 'nb-iot', 'lte-cat-1', 'lte-cat-1-bis', 'lte-cat-4', '5g', 'other'],
          },
        },
      },
    },
  }, async (request, reply) => {
    const db = requirePool();
    const id = randomUUID();
    const deviceToken = randomBytes(32).toString('base64url');
    const result = await db.query(
      `INSERT INTO trackers (
         id, tenant_id, vehicle_id, imei, protocol, hardware_model,
         firmware_version, sim_provider, network_country, radio_access, device_token_hash
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id, vehicle_id, imei, protocol, hardware_model, firmware_version,
                 sim_provider, network_country, radio_access, created_at`,
      [
        id,
        request.tenantId,
        request.body.vehicleId,
        request.body.imei,
        request.body.protocol,
        request.body.hardwareModel ?? null,
        request.body.firmwareVersion ?? null,
        request.body.simProvider ?? null,
        request.body.networkCountry ?? null,
        request.body.radioAccess ?? null,
        hashToken(deviceToken),
      ],
    );
    reply.code(201);
    const tracker = result.rows[0];
    return {
      id: tracker.id,
      vehicleId: tracker.vehicle_id,
      imei: tracker.imei,
      protocol: tracker.protocol,
      hardwareModel: tracker.hardware_model,
      firmwareVersion: tracker.firmware_version,
      simProvider: tracker.sim_provider,
      networkCountry: tracker.network_country?.trim() ?? null,
      radioAccess: tracker.radio_access,
      createdAt: tracker.created_at,
      deviceToken,
    };
  });

  app.post('/v1/trackers/:trackerId/positions', {
    config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
    schema: {
      tags: ['telemetry'],
      summary: 'Submit a GPS position from a registered tracker',
      params: { type: 'object', required: ['trackerId'], properties: { trackerId: uuidSchema } },
      headers: {
        type: 'object',
        required: ['x-tracker-token'],
        properties: { 'x-tracker-token': { type: 'string', minLength: 32, maxLength: 128 } },
      },
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['messageId', 'recordedAt', 'longitude', 'latitude'],
        properties: {
          messageId: { type: 'string', minLength: 1, maxLength: 120 },
          recordedAt: { type: 'string', format: 'date-time' },
          longitude: { type: 'number', minimum: -180, maximum: 180 },
          latitude: { type: 'number', minimum: -90, maximum: 90 },
          speedKph: { type: 'number', minimum: 0, maximum: 500 },
          headingDegrees: { type: 'number', minimum: 0, maximum: 360 },
          accuracyMeters: { type: 'number', minimum: 0, maximum: 10000 },
        },
      },
      response: {
        202: {
          type: 'object',
          required: ['accepted', 'duplicate'],
          properties: { accepted: { type: 'boolean' }, duplicate: { type: 'boolean' } },
        },
        401: problemSchema,
      },
    },
  }, async (request, reply) => {
    const db = requirePool();
    const trackerToken = request.headers['x-tracker-token'];
    const tracker = await db.query(
      `SELECT id, tenant_id, vehicle_id
       FROM trackers
       WHERE id = $1 AND device_token_hash = $2`,
      [request.params.trackerId, hashToken(trackerToken)],
    );
    if (tracker.rows.length === 0) {
      throw new ApiError(401, 'invalid_tracker_token', 'The tracker token is invalid.');
    }

    const position = request.body;
    const stored = await db.query(
      `WITH inserted AS (
         INSERT INTO location_events (
           tenant_id, vehicle_id, tracker_id, device_message_id, recorded_at,
           position, speed_kph, heading_degrees, accuracy_meters
         )
         VALUES (
           $1, $2, $3, $4, $5,
           ST_SetSRID(ST_MakePoint($6, $7), 4326)::geography, $8, $9, $10
         )
         ON CONFLICT (tracker_id, device_message_id) DO NOTHING
         RETURNING id
       ), updated AS (
         UPDATE trackers SET last_seen_at = now() WHERE id = $3 RETURNING id
       )
       SELECT EXISTS (SELECT 1 FROM inserted) AS inserted`,
      [
        tracker.rows[0].tenant_id,
        tracker.rows[0].vehicle_id,
        tracker.rows[0].id,
        position.messageId,
        position.recordedAt,
        position.longitude,
        position.latitude,
        position.speedKph ?? null,
        position.headingDegrees ?? null,
        position.accuracyMeters ?? null,
      ],
    );
    reply.code(202);
    return { accepted: true, duplicate: !stored.rows[0].inserted };
  });

  app.get('/v1/vehicles/:vehicleId/locations', {
    config: { authenticated: true },
    schema: {
      ...authenticatedRoute(),
      tags: ['telemetry'],
      summary: 'Get recent vehicle positions using descending cursor pagination',
      params: { type: 'object', required: ['vehicleId'], properties: { vehicleId: uuidSchema } },
      querystring: paginationSchema(),
    },
  }, async (request) => {
    const db = requirePool();
    const limit = request.query.limit ?? 50;
    const cursor = decodeCursor(request.query.cursor, 'integer');
    const result = await db.query(
      `SELECT le.id::text, le.recorded_at::text, le.received_at::text,
              ST_X(le.position::geometry) AS longitude,
              ST_Y(le.position::geometry) AS latitude,
              le.speed_kph, le.heading_degrees, le.accuracy_meters,
              le.vehicle_id
       FROM location_events le
       WHERE le.tenant_id = $1 AND le.vehicle_id = $2
         AND ($3::timestamptz IS NULL OR (le.recorded_at, le.id) < ($3::timestamptz, $4::bigint))
       ORDER BY le.recorded_at DESC, le.id DESC
       LIMIT $5`,
      [request.tenantId, request.params.vehicleId, cursor?.[0] ?? null, cursor?.[1] ?? null, limit + 1],
    );
    const hasMore = result.rows.length > limit;
    const rows = result.rows.slice(0, limit);
    return {
      data: rows.map(locationItem),
      nextCursor: hasMore ? encodeCursor(rows.at(-1).recorded_at, rows.at(-1).id) : null,
    };
  });

  app.get('/v1/geofences', {
    config: { authenticated: true },
    schema: {
      ...authenticatedRoute(),
      tags: ['geofences'],
      summary: 'List geofences for the authenticated tenant',
      querystring: paginationSchema(),
    },
  }, async (request) => {
    const db = requirePool();
    const limit = request.query.limit ?? 50;
    const cursor = decodeCursor(request.query.cursor);
    const result = await db.query(
      `SELECT id, name, kind, ST_AsGeoJSON(geometry)::json AS geometry,
              corridor_meters, enabled, created_at
       FROM geofences
       WHERE tenant_id = $1
         AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
       ORDER BY created_at DESC, id DESC
       LIMIT $4`,
      [request.tenantId, cursor?.[0] ?? null, cursor?.[1] ?? null, limit + 1],
    );
    const hasMore = result.rows.length > limit;
    const rows = result.rows.slice(0, limit);
    return {
      data: rows.map((row) => ({
        id: row.id,
        name: row.name,
        kind: row.kind,
        geometry: row.geometry,
        corridorMeters: row.corridor_meters,
        enabled: row.enabled,
        createdAt: row.created_at,
      })),
      nextCursor: hasMore ? encodeCursor(rows.at(-1).created_at, rows.at(-1).id) : null,
    };
  });

  app.post('/v1/geofences', {
    config: { authenticated: true },
    schema: {
      ...authenticatedRoute(),
      tags: ['geofences'],
      summary: 'Create a polygon geofence or route corridor',
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'kind', 'geometry'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 120 },
          kind: { type: 'string', enum: ['polygon', 'route'] },
          geometry: {
            type: 'object',
            required: ['type', 'coordinates'],
            properties: {
              type: { type: 'string', enum: ['Polygon', 'MultiPolygon', 'LineString', 'MultiLineString'] },
              coordinates: { type: 'array', minItems: 1 },
            },
          },
          corridorMeters: { type: 'integer', minimum: 0, maximum: 100000 },
        },
        allOf: [
          {
            if: { properties: { kind: { const: 'route' } }, required: ['kind'] },
            then: { required: ['corridorMeters'] },
            else: { not: { required: ['corridorMeters'] } },
          },
        ],
      },
    },
  }, async (request, reply) => {
    const db = requirePool();
    const { kind, geometry } = request.body;
    const validTypes =
      kind === 'polygon'
        ? ['Polygon', 'MultiPolygon'].includes(geometry.type)
        : ['LineString', 'MultiLineString'].includes(geometry.type);
    if (!validTypes) {
      throw new ApiError(400, 'invalid_geometry', 'The geometry type does not match the geofence kind.');
    }
    if (!hasValidCoordinates(geometry)) {
      throw new ApiError(400, 'invalid_geometry', 'The geometry coordinates are malformed or outside WGS84 bounds.');
    }

    const result = await db.query(
      `INSERT INTO geofences (id, tenant_id, name, kind, geometry, corridor_meters)
       SELECT $1, $2, $3, $4, candidate.geometry, $6
       FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($5), 4326) AS geometry) AS candidate
       WHERE ST_IsValid(candidate.geometry)
         AND NOT ST_IsEmpty(candidate.geometry)
         AND ST_XMin(Box3D(candidate.geometry)) >= -180
         AND ST_XMax(Box3D(candidate.geometry)) <= 180
         AND ST_YMin(Box3D(candidate.geometry)) >= -90
         AND ST_YMax(Box3D(candidate.geometry)) <= 90
         AND GeometryType(candidate.geometry) = ANY($7::text[])
       RETURNING id, name, kind, ST_AsGeoJSON(geometry)::json AS geometry,
                 corridor_meters, enabled, created_at`,
      [
        randomUUID(),
        request.tenantId,
        request.body.name.trim(),
        kind,
        JSON.stringify(geometry),
        request.body.corridorMeters ?? null,
        kind === 'polygon' ? ['POLYGON', 'MULTIPOLYGON'] : ['LINESTRING', 'MULTILINESTRING'],
      ],
    );
    if (result.rows.length === 0) {
      throw new ApiError(400, 'invalid_geometry', 'The geometry is invalid or empty.');
    }
    reply.code(201);
    const row = result.rows[0];
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      geometry: row.geometry,
      corridorMeters: row.corridor_meters,
      enabled: row.enabled,
      createdAt: row.created_at,
    };
  });

  app.get('/v1/alert-rules', {
    config: { authenticated: true },
    schema: {
      ...authenticatedRoute(),
      tags: ['alerts'],
      summary: 'List notification rules for the authenticated tenant',
      querystring: paginationSchema(),
    },
  }, async (request) => {
    const db = requirePool();
    const limit = request.query.limit ?? 50;
    const cursor = decodeCursor(request.query.cursor);
    const result = await db.query(
      `SELECT id, vehicle_id, geofence_id, channel, destination, enabled, created_at
       FROM alert_rules
       WHERE tenant_id = $1
         AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
       ORDER BY created_at DESC, id DESC
       LIMIT $4`,
      [request.tenantId, cursor?.[0] ?? null, cursor?.[1] ?? null, limit + 1],
    );
    const hasMore = result.rows.length > limit;
    const rows = result.rows.slice(0, limit);
    return {
      data: rows.map((row) => ({
        id: row.id,
        vehicleId: row.vehicle_id,
        geofenceId: row.geofence_id,
        channel: row.channel,
        destination: row.destination,
        enabled: row.enabled,
        createdAt: row.created_at,
      })),
      nextCursor: hasMore ? encodeCursor(rows.at(-1).created_at, rows.at(-1).id) : null,
    };
  });

  app.post('/v1/alert-rules', {
    config: { authenticated: true },
    schema: {
      ...authenticatedRoute(),
      tags: ['alerts'],
      summary: 'Configure an email or SMS notification for a vehicle geofence',
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['vehicleId', 'geofenceId', 'channel', 'destination'],
        properties: {
          vehicleId: uuidSchema,
          geofenceId: uuidSchema,
          channel: { type: 'string', enum: ['email', 'sms'] },
          destination: { type: 'string', minLength: 3, maxLength: 320 },
        },
        allOf: [
          {
            if: { properties: { channel: { const: 'email' } }, required: ['channel'] },
            then: { properties: { destination: { type: 'string', format: 'email' } } },
            else: {
              properties: {
                destination: { type: 'string', pattern: '^\\+[1-9][0-9]{7,14}$' },
              },
            },
          },
        ],
      },
    },
  }, async (request, reply) => {
    const db = requirePool();
    const result = await db.query(
      `INSERT INTO alert_rules (id, tenant_id, vehicle_id, geofence_id, channel, destination)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, vehicle_id, geofence_id, channel, destination, enabled, created_at`,
      [
        randomUUID(),
        request.tenantId,
        request.body.vehicleId,
        request.body.geofenceId,
        request.body.channel,
        request.body.destination.trim(),
      ],
    );
    const rule = result.rows[0];
    reply.code(201);
    return {
      id: rule.id,
      vehicleId: rule.vehicle_id,
      geofenceId: rule.geofence_id,
      channel: rule.channel,
      destination: rule.destination,
      enabled: rule.enabled,
      createdAt: rule.created_at,
    };
  });

  app.get('/v1/billing/entitlements', {
    config: { authenticated: true },
    schema: {
      ...authenticatedRoute(),
      tags: ['billing'],
      summary: 'List monthly or one-time product entitlements for the tenant',
      querystring: paginationSchema(),
    },
  }, async (request) => {
    const db = requirePool();
    const limit = request.query.limit ?? 50;
    const cursor = decodeCursor(request.query.cursor);
    const result = await db.query(
      `SELECT id, billing_model, status, current_period_ends_at, created_at
       FROM billing_entitlements
       WHERE tenant_id = $1
         AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
       ORDER BY created_at DESC, id DESC
       LIMIT $4`,
      [request.tenantId, cursor?.[0] ?? null, cursor?.[1] ?? null, limit + 1],
    );
    const hasMore = result.rows.length > limit;
    const rows = result.rows.slice(0, limit);
    return {
      data: rows.map((row) => ({
        id: row.id,
        billingModel: row.billing_model,
        status: row.status,
        currentPeriodEndsAt: row.current_period_ends_at,
        createdAt: row.created_at,
      })),
      nextCursor: hasMore ? encodeCursor(rows.at(-1).created_at, rows.at(-1).id) : null,
    };
  });

  return app;
}
