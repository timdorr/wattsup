-- One-time setup for a local server using PostgreSQL peer authentication.
BEGIN;
CREATE ROLE "wattsup-web" LOGIN CONNECTION LIMIT 3;
GRANT CONNECT ON DATABASE wattsup TO "wattsup-web";
GRANT USAGE ON SCHEMA public TO "wattsup-web";
GRANT SELECT ("time", device_id, register_address, value) ON public.metrics TO "wattsup-web";
ALTER ROLE "wattsup-web" SET default_transaction_read_only = on;
ALTER ROLE "wattsup-web" SET statement_timeout = '2s';
COMMIT;
