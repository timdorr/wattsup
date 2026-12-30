-- name: CreateMetrics :copyfrom
INSERT INTO metrics (
  "time", device_id, register_address, "value"
) VALUES (
  $1, $2, $3, $4
);

-- name: ClaimTOUCommand :one
UPDATE tou_commands AS command
SET status = 'processing'
WHERE command.id = $1
  AND status = 'pending'
  AND created_at > now() - interval '30 seconds'
  AND NOT EXISTS (
    SELECT 1 FROM tou_commands AS newer
    WHERE newer.slot = command.slot AND newer.setting = command.setting
      AND newer.id > command.id
  )
RETURNING command.id, command.slot, command.setting, command.value,
  (command.created_at + interval '30 seconds')::timestamptz AS expires_at;

-- name: CompleteTOUCommand :exec
UPDATE tou_commands
SET previous_value = $2, status = $3, completed_at = now(), error = $4
WHERE id = $1 AND status = 'processing';
