-- migrate:up
-- Average per inverter so faster polling doesn't inflate its share of site power.
-- Grid (169) and load (178) use 10 W per count.
CREATE MATERIALIZED VIEW inverter_power
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT
  time_bucket(INTERVAL '5 seconds', time) AS bucket,
  device_id,
  (avg(value) FILTER (WHERE register_address = 186)
    + avg(value) FILTER (WHERE register_address = 187)
    + avg(value) FILTER (WHERE register_address = 188))::float8 AS solar,
  (10 * avg(value) FILTER (WHERE register_address = 178))::float8 AS home,
  (avg(value) FILTER (WHERE register_address = 190))::float8 AS battery,
  (10 * avg(value) FILTER (WHERE register_address = 169))::float8 AS grid,
  max(value) FILTER (WHERE register_address = 184) AS soc,
  bool_or(value <> 0) FILTER (WHERE register_address = 169) AS grid_on
FROM metrics
WHERE register_address IN (169, 178, 184, 186, 187, 188, 190)
GROUP BY bucket, device_id
WITH NO DATA;

CREATE MATERIALIZED VIEW site_power
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT
  time_bucket(INTERVAL '5 seconds', bucket) AS bucket,
  sum(solar) AS solar,
  sum(home) AS home,
  sum(battery) AS battery,
  sum(grid) AS grid,
  -- All four inverters report the same battery bank.
  max(soc) AS soc,
  bool_or(grid_on) AS grid_on
FROM inverter_power
GROUP BY 1
-- A missing register makes the expression NULL, so COUNT skips that inverter.
HAVING count(solar + home + battery + grid + soc) = 4
WITH NO DATA;

-- The refresh window covers late readings from the collector's queue.
-- For older history, backfill inverter_power before site_power.
SELECT add_continuous_aggregate_policy(name,
  start_offset => INTERVAL '3 days',
  end_offset => INTERVAL '1 minute',
  schedule_interval => INTERVAL '1 minute',
  buckets_per_batch => 17280) -- One day of five-second buckets.
FROM unnest(ARRAY['inverter_power', 'site_power']::regclass[]) AS name;

SELECT add_retention_policy(name, drop_after => INTERVAL '32 days')
FROM unnest(ARRAY['inverter_power', 'site_power']::regclass[]) AS name;

-- migrate:down
DROP MATERIALIZED VIEW IF EXISTS site_power;
DROP MATERIALIZED VIEW IF EXISTS inverter_power;
