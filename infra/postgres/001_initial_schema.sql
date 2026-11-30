CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE tenants (
    id uuid PRIMARY KEY,
    name text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vehicles (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    name text NOT NULL,
    registration text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, id)
);

CREATE TABLE trackers (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    vehicle_id uuid NOT NULL,
    imei text NOT NULL UNIQUE,
    protocol text NOT NULL,
    last_seen_at timestamptz,
    FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles(tenant_id, id),
    UNIQUE (tenant_id, vehicle_id)
);

CREATE TABLE geofences (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('polygon', 'route')),
    geometry geometry(Geometry, 4326) NOT NULL,
    corridor_meters integer,
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (
        (kind = 'polygon' AND GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON')
          AND corridor_meters IS NULL)
        OR
        (kind = 'route' AND GeometryType(geometry) IN ('LINESTRING', 'MULTILINESTRING')
          AND corridor_meters IS NOT NULL AND corridor_meters >= 0)
    ),
    UNIQUE (tenant_id, id)
);

CREATE TABLE location_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    vehicle_id uuid NOT NULL,
    tracker_id uuid NOT NULL REFERENCES trackers(id),
    device_message_id text,
    recorded_at timestamptz NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    position geography(Point, 4326) NOT NULL,
    speed_kph real,
    heading_degrees real,
    accuracy_meters real,
    FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles(tenant_id, id),
    FOREIGN KEY (tenant_id, vehicle_id) REFERENCES trackers(tenant_id, vehicle_id),
    UNIQUE (tracker_id, device_message_id)
);

CREATE TABLE alert_rules (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    vehicle_id uuid NOT NULL,
    geofence_id uuid NOT NULL,
    channel text NOT NULL CHECK (channel IN ('email', 'sms')),
    destination text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles(tenant_id, id),
    FOREIGN KEY (tenant_id, geofence_id) REFERENCES geofences(tenant_id, id)
);

CREATE TABLE notification_outbox (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    deduplication_key text NOT NULL,
    channel text NOT NULL CHECK (channel IN ('email', 'sms')),
    destination text NOT NULL,
    payload jsonb NOT NULL,
    status text NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'sending', 'sent', 'failed')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, deduplication_key, channel, destination)
);
CREATE INDEX notification_outbox_pending_idx
    ON notification_outbox (next_attempt_at)
    WHERE status IN ('queued', 'failed');

CREATE TABLE billing_entitlements (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    billing_model text NOT NULL CHECK (billing_model IN ('monthly', 'one_time')),
    status text NOT NULL
        CHECK (status IN ('pending', 'active', 'past_due', 'canceled', 'expired')),
    provider text NOT NULL,
    provider_reference text NOT NULL,
    current_period_ends_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (provider, provider_reference),
    CHECK (billing_model <> 'monthly' OR current_period_ends_at IS NOT NULL),
    CHECK (billing_model <> 'one_time' OR current_period_ends_at IS NULL)
);

CREATE INDEX location_events_tenant_vehicle_time_idx
    ON location_events (tenant_id, vehicle_id, recorded_at DESC);
CREATE INDEX location_events_position_gist_idx
    ON location_events USING gist (position);
CREATE INDEX geofences_geometry_gist_idx
    ON geofences USING gist (geometry);
