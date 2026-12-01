ALTER TABLE trackers
    ADD COLUMN device_token_hash text UNIQUE;

ALTER TABLE trackers
    ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE trackers
    ADD CONSTRAINT trackers_tenant_id_id_key UNIQUE (tenant_id, id);

ALTER TABLE location_events
    ADD CONSTRAINT location_events_tenant_tracker_fkey
    FOREIGN KEY (tenant_id, tracker_id) REFERENCES trackers(tenant_id, id);
