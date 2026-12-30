-- name: CreateMetrics :copyfrom
INSERT INTO metrics (
  "time", device_id, register_address, "value"
) VALUES (
  $1, $2, $3, $4
);

-- name: ClaimOvernightSOCCommand :one
UPDATE overnight_soc_commands AS command
SET status = 'processing'
WHERE command.id = $1
  AND status = 'pending'
  AND created_at > now() - interval '30 seconds'
  AND NOT EXISTS (
    SELECT 1 FROM overnight_soc_commands AS newer WHERE newer.id > $1
  )
RETURNING command.id, command.target_soc,
  (command.created_at + interval '30 seconds')::timestamptz AS expires_at;

-- name: CompleteOvernightSOCCommand :exec
UPDATE overnight_soc_commands
SET previous_soc = $2, status = $3, completed_at = now(), error = $4
WHERE id = $1 AND status = 'processing';
