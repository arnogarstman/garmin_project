"""Orchestration with Dagster: what runs, in which order, and how a run is checked.

How Dagster works here
----------------------
Dagster describes a pipeline as *assets*: things that exist in storage (a table, a set of rows),
each with the code that produces it and the assets it depends on. From those dependencies Dagster
derives the order to run them in; nobody writes the order down.

The assets of this project, upstream first (all in the configured database):

    raw/garmin, raw/garmin_loads      garmin_raw (assets.py): Garmin Connect into raw.payloads,
          |                           partitioned per day
          v
    staging/*, marts/*                dbt_models (assets.py): one Dagster asset per dbt model,
          |                           read from dbt's manifest; dbt tests become asset checks
          v
    raw/coach                         workout_reviews (assets.py): Claude's review of new workouts,
          |                           reads three marts
          v
    staging/stg_coach__*, marts/fct_workout_reviews
                                      the dbt models that read the reviews

The links between the Python assets and dbt come from two places: a Python asset names its
upstream assets in `deps` (workout_reviews depends on three marts), and a dbt source names the
Python asset that fills it in `meta.dagster.asset_key` (transform/models/staging/*/_*__sources.yml).

The dbt models form one Dagster multi-asset, but the reviews sit in the middle of that graph:
they need marts and feed other models. Dagster therefore runs dbt twice in one run, each time
with only the models that can run at that point. In the logs these are the steps `dbt_models`
and `dbt_models_2`, each a `dbt build --select ...` of its own subset.

The other building blocks:
- Partitions (assets.daily): the raw asset is split into one partition per day, so a run handles
  one day and a backfill is "run these days". The dbt models are not partitioned: every run
  rebuilds them from all raw data.
- Asset checks (checks.py, and every dbt test): pass/fail verdicts on an asset after it is built.
  A failed check of severity ERROR fails `uv run pipeline`; WARN only shows in the logs and UI.
- Resources (definitions.py): shared clients handed to assets by parameter name. The `dbt`
  parameter of dbt_models receives the DbtCliResource defined there.
- Job and Definitions (definitions.py): the job `daily_refresh` selects every asset; Definitions
  is the registry that `dagster dev` and `uv run pipeline` load (pyproject.toml, [tool.dagster]).

Two ways to run it
------------------
- `uv run pipeline [--partition YYYY-MM-DD]` (cli.py): one run of the job, in this process, with
  an ephemeral instance: no server, no daemon, no run history kept. GitHub Actions calls this
  (.github/workflows/refresh.yml); GitHub, not Dagster, decides when it runs.
- `uv run dagster dev`: the Dagster UI on your own machine, for the asset graph (lineage), runs
  per partition, backfills over a range of days and check results. Its schedule
  (definitions.schedule) only fires while that local daemon runs.
"""
