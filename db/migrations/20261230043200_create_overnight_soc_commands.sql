-- migrate:up
CREATE TABLE overnight_soc_commands (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'manual',
  target_soc smallint NOT NULL CHECK (target_soc BETWEEN 20 AND 100),
  previous_soc smallint CHECK (previous_soc BETWEEN 20 AND 100),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'applied', 'failed', 'unverified')),
  completed_at timestamptz,
  error text
);

CREATE FUNCTION notify_overnight_soc() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('wattsup_overnight_soc', NEW.id::text);
  RETURN NEW;
END;
$$;

CREATE TRIGGER notify_overnight_soc
AFTER INSERT ON overnight_soc_commands
FOR EACH ROW EXECUTE FUNCTION notify_overnight_soc();

-- migrate:down
DROP TABLE overnight_soc_commands;
DROP FUNCTION notify_overnight_soc();
