\restrict fDZxz1fF19MiA5mcN3iplsqKCuupz4RxpQjqRPrJdoadFBatFMEzPJs4mDT6DgW

-- Dumped from database version 17.12
-- Dumped by pg_dump version 17.12

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: timescaledb; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS timescaledb WITH SCHEMA public;


--
-- Name: EXTENSION timescaledb; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION timescaledb IS 'Enables scalable inserts and complex queries for time-series data (Community Edition)';


--
-- Name: notify_tou_command(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.notify_tou_command() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM pg_notify('wattsup_tou', NEW.id::text);
  RETURN NEW;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: metrics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.metrics (
    "time" timestamp with time zone NOT NULL,
    device_id integer,
    register_address integer,
    value integer
);


--
-- Name: _direct_view_2; Type: VIEW; Schema: _timescaledb_internal; Owner: -
--

CREATE VIEW _timescaledb_internal._direct_view_2 AS
 SELECT register_address,
    public.time_bucket('01:00:00'::interval, "time") AS bucket,
    avg(value) AS value
   FROM public.metrics
  GROUP BY register_address, (public.time_bucket('01:00:00'::interval, "time"));


--
-- Name: _direct_view_3; Type: VIEW; Schema: _timescaledb_internal; Owner: -
--

CREATE VIEW _timescaledb_internal._direct_view_3 AS
 SELECT public.time_bucket('00:00:05'::interval, "time") AS bucket,
    device_id,
    (((avg(value) FILTER (WHERE (register_address = 186)) + avg(value) FILTER (WHERE (register_address = 187))) + avg(value) FILTER (WHERE (register_address = 188))))::double precision AS solar,
    (((10)::numeric * avg(value) FILTER (WHERE (register_address = 178))))::double precision AS home,
    (avg(value) FILTER (WHERE (register_address = 190)))::double precision AS battery,
    (((10)::numeric * avg(value) FILTER (WHERE (register_address = 169))))::double precision AS grid,
    max(value) FILTER (WHERE (register_address = 184)) AS soc,
    bool_or((value <> 0)) FILTER (WHERE (register_address = 169)) AS grid_on
   FROM public.metrics
  WHERE (register_address = ANY (ARRAY[169, 178, 184, 186, 187, 188, 190]))
  GROUP BY (public.time_bucket('00:00:05'::interval, "time")), device_id;


--
-- Name: _materialized_hypertable_3; Type: TABLE; Schema: _timescaledb_internal; Owner: -
--

CREATE TABLE _timescaledb_internal._materialized_hypertable_3 (
    bucket timestamp with time zone NOT NULL,
    device_id integer,
    solar double precision,
    home double precision,
    battery double precision,
    grid double precision,
    soc integer,
    grid_on boolean
);


--
-- Name: inverter_power; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.inverter_power AS
 SELECT _materialized_hypertable_3.bucket,
    _materialized_hypertable_3.device_id,
    _materialized_hypertable_3.solar,
    _materialized_hypertable_3.home,
    _materialized_hypertable_3.battery,
    _materialized_hypertable_3.grid,
    _materialized_hypertable_3.soc,
    _materialized_hypertable_3.grid_on
   FROM _timescaledb_internal._materialized_hypertable_3
  WHERE (_materialized_hypertable_3.bucket < COALESCE(_timescaledb_functions.to_timestamp(_timescaledb_functions.cagg_watermark(3)), '-infinity'::timestamp with time zone))
UNION ALL
 SELECT public.time_bucket('00:00:05'::interval, metrics."time") AS bucket,
    metrics.device_id,
    (((avg(metrics.value) FILTER (WHERE (metrics.register_address = 186)) + avg(metrics.value) FILTER (WHERE (metrics.register_address = 187))) + avg(metrics.value) FILTER (WHERE (metrics.register_address = 188))))::double precision AS solar,
    (((10)::numeric * avg(metrics.value) FILTER (WHERE (metrics.register_address = 178))))::double precision AS home,
    (avg(metrics.value) FILTER (WHERE (metrics.register_address = 190)))::double precision AS battery,
    (((10)::numeric * avg(metrics.value) FILTER (WHERE (metrics.register_address = 169))))::double precision AS grid,
    max(metrics.value) FILTER (WHERE (metrics.register_address = 184)) AS soc,
    bool_or((metrics.value <> 0)) FILTER (WHERE (metrics.register_address = 169)) AS grid_on
   FROM public.metrics
  WHERE ((metrics.register_address = ANY (ARRAY[169, 178, 184, 186, 187, 188, 190])) AND (metrics."time" >= COALESCE(_timescaledb_functions.to_timestamp(_timescaledb_functions.cagg_watermark(3)), '-infinity'::timestamp with time zone)))
  GROUP BY (public.time_bucket('00:00:05'::interval, metrics."time")), metrics.device_id;


--
-- Name: _direct_view_4; Type: VIEW; Schema: _timescaledb_internal; Owner: -
--

CREATE VIEW _timescaledb_internal._direct_view_4 AS
 SELECT public.time_bucket('00:00:05'::interval, bucket) AS bucket,
    sum(solar) AS solar,
    sum(home) AS home,
    sum(battery) AS battery,
    sum(grid) AS grid,
    max(soc) AS soc,
    bool_or(grid_on) AS grid_on
   FROM public.inverter_power
  GROUP BY (public.time_bucket('00:00:05'::interval, bucket))
 HAVING (count(((((solar + home) + battery) + grid) + (soc)::double precision)) = 4);


--
-- Name: _materialized_hypertable_2; Type: TABLE; Schema: _timescaledb_internal; Owner: -
--

CREATE TABLE _timescaledb_internal._materialized_hypertable_2 (
    register_address integer,
    bucket timestamp with time zone NOT NULL,
    value numeric
);


--
-- Name: _materialized_hypertable_4; Type: TABLE; Schema: _timescaledb_internal; Owner: -
--

CREATE TABLE _timescaledb_internal._materialized_hypertable_4 (
    bucket timestamp with time zone NOT NULL,
    solar double precision,
    home double precision,
    battery double precision,
    grid double precision,
    soc integer,
    grid_on boolean
);


--
-- Name: _partial_view_2; Type: VIEW; Schema: _timescaledb_internal; Owner: -
--

CREATE VIEW _timescaledb_internal._partial_view_2 AS
 SELECT register_address,
    public.time_bucket('01:00:00'::interval, "time") AS bucket,
    avg(value) AS value
   FROM public.metrics
  GROUP BY register_address, (public.time_bucket('01:00:00'::interval, "time"));


--
-- Name: _partial_view_3; Type: VIEW; Schema: _timescaledb_internal; Owner: -
--

CREATE VIEW _timescaledb_internal._partial_view_3 AS
 SELECT public.time_bucket('00:00:05'::interval, "time") AS bucket,
    device_id,
    (((avg(value) FILTER (WHERE (register_address = 186)) + avg(value) FILTER (WHERE (register_address = 187))) + avg(value) FILTER (WHERE (register_address = 188))))::double precision AS solar,
    (((10)::numeric * avg(value) FILTER (WHERE (register_address = 178))))::double precision AS home,
    (avg(value) FILTER (WHERE (register_address = 190)))::double precision AS battery,
    (((10)::numeric * avg(value) FILTER (WHERE (register_address = 169))))::double precision AS grid,
    max(value) FILTER (WHERE (register_address = 184)) AS soc,
    bool_or((value <> 0)) FILTER (WHERE (register_address = 169)) AS grid_on
   FROM public.metrics
  WHERE (register_address = ANY (ARRAY[169, 178, 184, 186, 187, 188, 190]))
  GROUP BY (public.time_bucket('00:00:05'::interval, "time")), device_id;


--
-- Name: _partial_view_4; Type: VIEW; Schema: _timescaledb_internal; Owner: -
--

CREATE VIEW _timescaledb_internal._partial_view_4 AS
 SELECT public.time_bucket('00:00:05'::interval, bucket) AS bucket,
    sum(solar) AS solar,
    sum(home) AS home,
    sum(battery) AS battery,
    sum(grid) AS grid,
    max(soc) AS soc,
    bool_or(grid_on) AS grid_on
   FROM public.inverter_power
  GROUP BY (public.time_bucket('00:00:05'::interval, bucket))
 HAVING (count(((((solar + home) + battery) + grid) + (soc)::double precision)) = 4);


--
-- Name: metrics_hourly; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.metrics_hourly AS
 SELECT register_address,
    bucket,
    value
   FROM _timescaledb_internal._materialized_hypertable_2;


--
-- Name: predictions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.predictions (
    delivery date NOT NULL,
    kind text NOT NULL,
    source text NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    data jsonb NOT NULL,
    CONSTRAINT predictions_kind_check CHECK ((kind = ANY (ARRAY['site'::text, 'preview'::text, 'start'::text, 'run'::text, 'failure'::text, 'snapshot'::text, 'forecast'::text, 'history'::text, 'evaluation'::text])))
);


--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    version character varying(255) NOT NULL
);


--
-- Name: site_power; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.site_power AS
 SELECT _materialized_hypertable_4.bucket,
    _materialized_hypertable_4.solar,
    _materialized_hypertable_4.home,
    _materialized_hypertable_4.battery,
    _materialized_hypertable_4.grid,
    _materialized_hypertable_4.soc,
    _materialized_hypertable_4.grid_on
   FROM _timescaledb_internal._materialized_hypertable_4
  WHERE (_materialized_hypertable_4.bucket < COALESCE(_timescaledb_functions.to_timestamp(_timescaledb_functions.cagg_watermark(4)), '-infinity'::timestamp with time zone))
UNION ALL
 SELECT public.time_bucket('00:00:05'::interval, inverter_power.bucket) AS bucket,
    sum(inverter_power.solar) AS solar,
    sum(inverter_power.home) AS home,
    sum(inverter_power.battery) AS battery,
    sum(inverter_power.grid) AS grid,
    max(inverter_power.soc) AS soc,
    bool_or(inverter_power.grid_on) AS grid_on
   FROM public.inverter_power
  WHERE (inverter_power.bucket >= COALESCE(_timescaledb_functions.to_timestamp(_timescaledb_functions.cagg_watermark(4)), '-infinity'::timestamp with time zone))
  GROUP BY (public.time_bucket('00:00:05'::interval, inverter_power.bucket))
 HAVING (count(((((inverter_power.solar + inverter_power.home) + inverter_power.battery) + inverter_power.grid) + (inverter_power.soc)::double precision)) = 4);


--
-- Name: tou_commands; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tou_commands (
    id bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    source text DEFAULT 'manual'::text NOT NULL,
    slot smallint NOT NULL,
    setting text NOT NULL,
    value integer NOT NULL,
    previous_value integer,
    status text DEFAULT 'pending'::text NOT NULL,
    completed_at timestamp with time zone,
    error text,
    CONSTRAINT tou_commands_check CHECK ((((setting = 'soc'::text) AND ((value >= 20) AND (value <= 100))) OR ((setting = 'start_time'::text) AND ((value >= 0) AND (value <= 2359)) AND ((value % 100) < 60)) OR ((setting = 'power'::text) AND ((value >= 0) AND (value <= 15000))) OR ((setting = 'charge'::text) AND (value = ANY (ARRAY[0, 1]))))),
    CONSTRAINT tou_commands_slot_check CHECK (((slot >= 1) AND (slot <= 6))),
    CONSTRAINT tou_commands_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'applied'::text, 'failed'::text, 'unverified'::text])))
);


--
-- Name: tou_commands_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.tou_commands ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.tou_commands_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: predictions predictions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.predictions
    ADD CONSTRAINT predictions_pkey PRIMARY KEY (delivery, kind, source);


--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);


--
-- Name: tou_commands tou_commands_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tou_commands
    ADD CONSTRAINT tou_commands_pkey PRIMARY KEY (id);


--
-- Name: _materialized_hypertable_2_bucket_idx; Type: INDEX; Schema: _timescaledb_internal; Owner: -
--

CREATE INDEX _materialized_hypertable_2_bucket_idx ON _timescaledb_internal._materialized_hypertable_2 USING btree (bucket DESC);


--
-- Name: _materialized_hypertable_2_register_address_bucket_idx; Type: INDEX; Schema: _timescaledb_internal; Owner: -
--

CREATE INDEX _materialized_hypertable_2_register_address_bucket_idx ON _timescaledb_internal._materialized_hypertable_2 USING btree (register_address, bucket DESC);


--
-- Name: _materialized_hypertable_3_bucket_idx; Type: INDEX; Schema: _timescaledb_internal; Owner: -
--

CREATE INDEX _materialized_hypertable_3_bucket_idx ON _timescaledb_internal._materialized_hypertable_3 USING btree (bucket DESC);


--
-- Name: _materialized_hypertable_3_device_id_bucket_idx; Type: INDEX; Schema: _timescaledb_internal; Owner: -
--

CREATE INDEX _materialized_hypertable_3_device_id_bucket_idx ON _timescaledb_internal._materialized_hypertable_3 USING btree (device_id, bucket DESC);


--
-- Name: _materialized_hypertable_4_bucket_idx; Type: INDEX; Schema: _timescaledb_internal; Owner: -
--

CREATE INDEX _materialized_hypertable_4_bucket_idx ON _timescaledb_internal._materialized_hypertable_4 USING btree (bucket DESC);


--
-- Name: predictions_one_site; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX predictions_one_site ON public.predictions USING btree (kind) WHERE (kind = 'site'::text);


--
-- Name: metrics_register_address_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX metrics_register_address_time_idx ON public.metrics USING btree (register_address, "time" DESC);


--
-- Name: metrics_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX metrics_time_idx ON public.metrics USING btree ("time" DESC);


--
-- Name: tou_commands notify_tou_command; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER notify_tou_command AFTER INSERT ON public.tou_commands FOR EACH ROW EXECUTE FUNCTION public.notify_tou_command();


--
-- PostgreSQL database dump complete
--

\unrestrict fDZxz1fF19MiA5mcN3iplsqKCuupz4RxpQjqRPrJdoadFBatFMEzPJs4mDT6DgW


--
-- Dbmate schema migrations
--

INSERT INTO public.schema_migrations (version) VALUES
    ('20250618141808'),
    ('20250618141940'),
    ('20250622203229'),
    ('20250622205135'),
    ('20250622210447'),
    ('20250826214729'),
    ('20261206164500'),
    ('20261228170000'),
    ('20261230043200'),
    ('20261230170000');
