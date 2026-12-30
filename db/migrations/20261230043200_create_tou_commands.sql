-- migrate:up
CREATE TABLE tou_commands (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'manual',
  slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 6),
  setting text NOT NULL,
  value integer NOT NULL,
  previous_value integer,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'applied', 'failed', 'unverified')),
  completed_at timestamptz,
  error text,
  CHECK (
    (setting = 'soc' AND value BETWEEN 20 AND 100) OR
    (setting = 'start_time' AND value BETWEEN 0 AND 2359 AND value % 100 < 60) OR
    (setting = 'power' AND value BETWEEN 0 AND 15000) OR
    (setting = 'charge' AND value IN (0, 1))
  )
);

CREATE FUNCTION notify_tou_command() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('wattsup_tou', NEW.id::text);
  RETURN NEW;
END;
$$;

CREATE TRIGGER notify_tou_command
AFTER INSERT ON tou_commands
FOR EACH ROW EXECUTE FUNCTION notify_tou_command();

-- migrate:down
DROP TABLE tou_commands;
DROP FUNCTION notify_tou_command();
