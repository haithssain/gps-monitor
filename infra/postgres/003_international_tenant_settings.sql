ALTER TABLE tenants
    ADD COLUMN home_region text;

ALTER TABLE tenants
    ADD COLUMN country_code char(2),
    ADD COLUMN default_locale text NOT NULL DEFAULT 'en',
    ADD COLUMN time_zone text NOT NULL DEFAULT 'UTC',
    ADD COLUMN currency char(3) NOT NULL DEFAULT 'USD',
    ADD COLUMN distance_unit text NOT NULL DEFAULT 'km',
    ADD COLUMN location_retention_days integer;

ALTER TABLE tenants
    ADD CONSTRAINT tenants_home_region_required
        CHECK (home_region IS NOT NULL) NOT VALID,
    ADD CONSTRAINT tenants_country_code_format
        CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$') NOT VALID,
    ADD CONSTRAINT tenants_default_locale_supported
        CHECK (default_locale IN ('fr', 'en', 'de', 'ar', 'zh')) NOT VALID,
    ADD CONSTRAINT tenants_currency_format
        CHECK (currency ~ '^[A-Z]{3}$') NOT VALID,
    ADD CONSTRAINT tenants_distance_unit_supported
        CHECK (distance_unit IN ('km', 'mi')) NOT VALID,
    ADD CONSTRAINT tenants_location_retention_range
        CHECK (location_retention_days IS NULL OR location_retention_days BETWEEN 1 AND 3650) NOT VALID;

ALTER TABLE trackers
    ADD COLUMN hardware_model text,
    ADD COLUMN firmware_version text,
    ADD COLUMN sim_provider text,
    ADD COLUMN network_country char(2),
    ADD COLUMN radio_access text;

ALTER TABLE trackers
    ADD CONSTRAINT trackers_network_country_format
        CHECK (network_country IS NULL OR network_country ~ '^[A-Z]{2}$') NOT VALID,
    ADD CONSTRAINT trackers_radio_access_supported
        CHECK (radio_access IS NULL OR radio_access IN ('lte-m', 'nb-iot', 'lte-cat-1', 'lte-cat-1-bis', 'lte-cat-4', '5g', 'other')) NOT VALID;
