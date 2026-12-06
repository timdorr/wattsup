-- migrate:up
SELECT remove_retention_policy('metrics', if_exists => true);

ALTER TABLE metrics SET (
  timescaledb.compress,
  timescaledb.compress_segmentby = 'register_address, device_id',
  timescaledb.compress_orderby = 'time DESC'
);

SELECT add_compression_policy('metrics', INTERVAL '7 days');

-- migrate:down
SELECT remove_compression_policy('metrics', if_exists => true);
SELECT add_retention_policy('metrics', drop_after => INTERVAL '6 months');
