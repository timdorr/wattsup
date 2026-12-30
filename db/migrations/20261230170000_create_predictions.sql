-- migrate:up
CREATE TABLE public.predictions (
    delivery date NOT NULL,
    kind text NOT NULL CHECK (kind IN ('site', 'preview', 'start', 'run', 'failure', 'snapshot', 'forecast', 'history', 'evaluation')),
    source text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    data jsonb NOT NULL,
    PRIMARY KEY (delivery, kind, source)
);

CREATE UNIQUE INDEX predictions_one_site ON public.predictions (kind) WHERE kind = 'site';

REVOKE ALL ON public.predictions FROM PUBLIC;

-- migrate:down
DROP TABLE public.predictions;
