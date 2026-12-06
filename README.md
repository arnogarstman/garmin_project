# garmin_project

A personal data platform for training data. It ingests my Garmin Connect data into MotherDuck (or
a local DuckDB file), models it with dbt, orchestrates it with Dagster, has Claude review every
workout, and serves it in a live training dashboard: one HTML page published as a Claude artifact.

It is a real, daily-used pipeline, built the way I would build one at work: raw data kept as an
append-only, replayable bronze layer, every transformation in tested dbt models, and refreshes that
run in the cloud within the hour after a workout, without ever logging in with a password.

## Architecture

```mermaid
flowchart LR
    G[Garmin Connect API] -->|ingest, change detection| R
    subgraph DB[MotherDuck or a DuckDB file]
        R[(raw.payloads<br/>bronze)] -->|dbt| ST[Staging<br/>silver]
        ST --> M[Marts<br/>gold]
    end
    M -->|coach source| C[Claude API]
    C -->|workout reviews| R
    M --> P[Dashboard page<br/>Claude artifact]
    O{{Dagster}} -.orchestrates.-> R & ST & M
    A[GitHub Actions<br/>daily + workout check] -.runs.-> O
```

| Layer | What it is |
|---|---|
| **Ingest** | One pluggable `Source` per system, registered in [`sources/__init__.py`](src/garminreader/ingest/sources/__init__.py). The Garmin source makes one record per API call and keeps the payload untouched. The coach source reads the marts, asks Claude to review each workout without a review, and stores the answer the same way. A source only fetches; it never transforms. |
| **Bronze** | Append-only `raw.payloads` (payload and params as JSON, plus load metadata) and a `raw.loads` run log. A record is stored only when it is new or changed, and a load commits with its run-log row in one transaction. Every model can be rebuilt from this table. |
| **Silver, gold** | dbt. Staging keeps the newest version of each record. Marts: a date dimension, daily health, daily energy, activities, Garmin Coach workouts, body composition, race results with personal bests, race predictions, workout reviews, current status, heart rate zones, and data freshness reports. Every model has data tests, plus a dbt unit test for race detection. |
| **Orchestration** | Dagster: raw ingest as daily partitions (backfill or rerun any day), each dbt model as an asset with its tests as checks, the review step between the two halves of dbt (Dagster splits the dbt run around it), and freshness checks. |
| **Serving** | The dashboard page ([`snapshot/`](src/garminreader/snapshot/)), which reads marts only. |

## Data model

Three layers in one database, named after their schemas. Raw (bronze) holds API payloads as they
came; staging (silver: `stg_*`, one model per endpoint) unpacks the JSON and keeps the newest
version of each record; marts (gold) are what the dashboard and the coach source read.

```mermaid
flowchart LR
    subgraph raw[raw · bronze]
        P[(payloads)]
        L[(loads)]
    end
    subgraph staging[staging · silver]
        BP[base_garmin__payloads]
        SD[daily_summary · sleep · hrv<br/>training_readiness · training_status]
        SA[activities]
        SW[weigh_ins]
        SR[race_predictions]
        SC[coach_workouts]
        SZ[heart_rate_zones]
        SY[device_syncs]
        SV[coach__workout_reviews]
        SL[ingest__loads]
    end
    subgraph marts[marts · gold]
        DD[dim_date]
        DH[fct_daily_health]
        DE[fct_daily_energy]
        DB[fct_daily_body]
        FA[fct_activities]
        RR[fct_race_results]
        RP[fct_race_predictions]
        CW[fct_coach_workouts]
        WR[fct_workout_reviews]
        RPT[rpt_current_status · rpt_heart_rate_zones<br/>rpt_garmin_freshness · rpt_metric_coverage · rpt_metric_lag]
    end
    P -->|source = garmin| BP
    BP --> SD & SA & SW & SR & SC & SZ & SY
    P -->|source = coach| SV
    L --> SL
    SD --> DH
    SA --> FA & RR
    SW --> DB
    SR --> RP
    SC --> CW
    SV --> WR
    FA --> WR & DE
    DH & DB --> DE
    SD & SA & SW & SR & SC --> DD
    SD & SA & SZ & SY & SL & DH & DB & RP --> RPT
```

The marts form a star around `dim_date`: every fact carries a day (`calendar_date`; `activity_date`
on activities, `race_date` on race results) that points at it, and facts are combined through
that day rather than through each other (`fct_daily_energy` rolls activities up per day this
way). Activities share `activity_id` with their reviews and race results. Foreign
keys are not declared in the database; uniqueness, not-null and every reference to `dim_date` are
dbt tests.

```mermaid
erDiagram
    dim_date ||--o| fct_daily_health : "calendar_date"
    dim_date ||--o| fct_daily_energy : "calendar_date"
    dim_date ||--o| fct_daily_body : "calendar_date"
    dim_date ||--o| fct_race_predictions : "calendar_date"
    dim_date ||--o{ fct_activities : "activity_date"
    dim_date ||--o{ fct_coach_workouts : "calendar_date"
    dim_date ||--o{ fct_race_results : "race_date"
    fct_activities ||--o| fct_workout_reviews : "activity_id"
    fct_activities ||--o| fct_race_results : "activity_id"

    dim_date {
        date calendar_date PK
        int year
        int month
        date month_start
        int iso_week
        date week_start "Monday"
        int day_of_week "1 = Monday"
        boolean is_weekend
    }
    fct_daily_health {
        date calendar_date PK
        int resting_hr
        int steps
        int sleep_score
        int hrv_last_night_avg
        int readiness_score
        varchar training_status
        double acute_load
        double chronic_load
        double vo2max
    }
    fct_daily_energy {
        date calendar_date PK
        double total_kcal
        bigint workouts
        double workout_kcal
        double training_load
        double run_km
        double weight_kg
    }
    fct_daily_body {
        date calendar_date PK
        bigint weigh_ins
        double weight_kg
        double body_fat_pct
        double muscle_mass_kg
    }
    fct_race_predictions {
        date calendar_date PK
        int predicted_5k_s
        int predicted_10k_s
        int predicted_half_marathon_s
        int predicted_marathon_s
    }
    fct_activities {
        bigint activity_id PK
        date activity_date
        varchar activity_type
        double distance_km
        double duration_min
        double pace_min_per_km
        double avg_hr
        double training_load
        double hr_zone_1_min "through hr_zone_5_min"
        boolean is_tagged_race
    }
    fct_coach_workouts {
        varchar workout_uuid PK
        date calendar_date
        varchar workout_name
        double duration_min
        varchar status
        boolean is_long
        varchar plan_name
    }
    fct_workout_reviews {
        bigint activity_id PK
        varchar headline
        varchar session_type
        varchar summary
        varchar_list went_well
        varchar_list watch_out
        varchar model
        varchar prompt_version
    }
    fct_race_results {
        bigint activity_id PK
        date race_date
        varchar race_distance
        double finish_time_s
        bigint race_number
        double personal_best_to_date_s
        boolean is_personal_best
    }
```

| Mart | Grain |
|---|---|
| `dim_date` | One row per day, from the first day with Garmin data to a year ahead: ISO week, weekday, month |
| `fct_daily_health` | One row per ingested day: sleep, HRV, stress, body battery, readiness, training status and load |
| `fct_daily_energy` | One row per ingested day: calories burned, the day's workouts, weight |
| `fct_daily_body` | One row per day with a weigh-in, averaged over that day's weigh-ins |
| `fct_race_predictions` | One row per day: Garmin's 5K, 10K, half and full marathon predictions |
| `fct_activities` | One row per Garmin activity, with minutes per heart rate zone |
| `fct_race_results` | One row per half marathon or marathon, with progression and personal bests |
| `fct_workout_reviews` | One row per activity Claude reviewed |
| `fct_coach_workouts` | One row per workout in Garmin Coach's adaptive plan |
| `rpt_current_status` | Always one row: the latest status, readiness, weight and predictions |
| `rpt_heart_rate_zones` | One row per sport: zone floors, max and threshold heart rate |
| `rpt_garmin_freshness` | One row per freshness signal (view, ages relative to query time) |
| `rpt_metric_coverage` | One row per day and metric, with whether it has data |
| `rpt_metric_lag` | One row per metric: latest day, days behind, completeness (view) |

## Engineering choices worth a look

- **An append-only raw layer.** Change detection compares each payload with the latest stored
  version of the same source, endpoint and params, so overlapping re-fetches store nothing new
  while real changes are kept as history ([storage.py](src/garminreader/ingest/storage.py)).
- **AI output as a source.** Claude's reviews land in `raw.payloads` like any API response and are
  modelled by dbt, so a review is written once, kept, and traceable to the model and prompt version
  that wrote it ([coach/](src/garminreader/ingest/sources/coach/)).
- **Numbers by code, words by Claude.** The meal plan's targets are computed from measured data
  with fixed limits; Claude only turns them into meals. The workout review prompt gets the session
  and its context as tables and must cite the numbers it uses.
- **Cloud refreshes without a password.** The workflow only resumes a Garmin session created on my
  own machine and writes a refreshed session back to its secret; it never tries a password login,
  which is what makes Garmin ask for MFA or lock an account.
- **Few calls to an unofficial API.** The workout check asks Garmin only during training hours and
  stops once today's workout is in: at most about 100 calls a day.

## The dashboard

One self-contained page in five tabs, built around five core metrics. It holds no data itself:
opened on claude.ai, it queries the marts through the viewer's MotherDuck connector, refreshes every
15 minutes while open, and keeps the goals you enter in the artifact's own database.

**Today.** Can I train today: one verdict from last night's HRV, resting heart rate and this week's
sleep, each against your own 28-day normal. Today's session from the plan, with any gym day, swim
or row. Claude's weekly report on the last full week (written once a week via the page's `sample`
capability), and Claude's review of the latest workout.

**Plan.** A week-by-week plan to race day with a reason for every session, built from the trend in
Garmin's predictions and a training level (Steady, Balanced or Ambitious). Garmin Coach's workouts
sit beside each day; gym days, swims and rows are picked per day, one easy row is planned every
week, and an open knee injury reshapes the plan in stages. Below it the race goal with its race-day
projection, Claude's read on your potential, and notes on illness, injury and travel. The page keeps
each day's planned session (`settings/planlog`) so the weekly report can compare plan with done.

Under the plan, **Send to my Garmin** puts the shown week's runs on your watch as structured
workouts (warm-up, repeats with jogs, cool-down, with pace targets). The page queues them in
MotherDuck (`ops.workout_exports`, through the connector's `query_rw`); the next scheduled refresh
uploads them to Garmin Connect and schedules them on their day, and the watch picks them up on its
next sync. Sending a day again replaces its workout; swims, rows and gym days stay off the watch.

**Progress.** The five core metrics, one chart each with its target as a dashed line and one
sentence on what it means: weekly running volume, the race prediction with its projection to race
day, recovery (HRV and resting heart rate), cadence (aim: 5% above your own, within 170 to 180 steps
a minute, the form figure that matters most for the knee) and weight against your goal.

**Insights.** The patterns behind the numbers, each with one sentence on what to do about it: the
training load ratio (last 7 days against the last 28) against the 0.8 to 1.3 safe band, running
minutes per week by heart rate zone against the 80% easy norm, aerobic efficiency (metres per
heartbeat on your easier runs), how much a good night lifts the next morning's readiness, and the
last 12 weeks of runs as a grid, one dot per run sized by distance.

**Nutrition.** A weight goal and a day-by-day meal plan. The page sets each day's energy and macro
targets from Garmin's measured burn, the weight trend, today's workout, the planned runs and your
gym days, swims and rows, within fixed limits (at most 0.75% of body weight a week, never under
1,500 kcal or 25% below the day's burn). Claude then writes meals for those targets. The energy
balance sets Garmin's burn against the intake your weight trend implies.

![The Nutrition tab: weight goal, trend and the energy budget per day](docs/images/dashboard-nutrition.png)

*The picture shows a simulated athlete, not personal data.*

## Run it

You need Python 3.12+, [uv](https://docs.astral.sh/uv/) and a Garmin Connect account.

```sh
uv sync
cp .env.example .env     # GARMIN_EMAIL, GARMIN_PASSWORD; optionally DATABASE=md:garmin, MOTHERDUCK_TOKEN, ANTHROPIC_API_KEY
uv run doctor            # checks Garmin, the database, dbt and Anthropic
uv run ingest garmin --since 2026-01-01   # asks for an MFA code once, then caches the session
uv run pipeline          # ingest, workout reviews, dbt build and checks, as the scheduled run does
uv run snapshot          # the dashboard page with the data embedded: data/snapshot.html
```

### Commands

| Command | What it does |
|---|---|
| `uv run ingest garmin [--since YYYY-MM-DD]` | Garmin into `raw.payloads`; without `--since`, resumes from the last load minus a day. |
| `uv run ingest coach [--since YYYY-MM-DD]` | Claude reviews workouts without a review (the last 7 days, or from `--since`; at most 5 a run). |
| `uv run transform [dbt args]` | dbt against the configured database; `build` by default. |
| `uv run pipeline [--partition YYYY-MM-DD]` | The Dagster job in process: ingest, reviews, dbt build, checks. |
| `uv run dagster dev` | The Dagster UI: lineage, partitions, backfills, check results. |
| `uv run snapshot [--live] [--days N] [--out PATH]` | The dashboard page. `--live` embeds no data and queries MotherDuck when opened. |
| `uv run doctor` | Checks every connection; exits non-zero on a failure. |
| `uv run workout-check` | Prints `new=true` when Garmin's newest activity is not stored yet. |
| `uv run garmin-tokens login\|export` | Creates the Garmin session on your machine, and prints it for the `GARMIN_TOKENS` secret. |

### The walkthrough notebook

[`notebooks/walkthrough.ipynb`](notebooks/walkthrough.ipynb) gives an overview of the project for
a demo: how it is made up (ingest, the three warehouse layers, dbt, Dagster, GitHub Actions, the
dashboard) and a preview of the data at each layer. It only reads from the configured database.
Run `uv sync --group notebook` and pick the project's `.venv` as the kernel. Commit it without
outputs: run, it shows real training data (a test enforces this).

### Publishing the dashboard

```sh
uv run snapshot --live --out data/snapshot.html
```

Publish that file as a claude.ai artifact with the capabilities `mcp` (MotherDuck, tools `query` and `query_rw`, the latter to queue runs for the watch),
`db` (rule: `settings` read by viewers, written by editors), `user` and `sample`. The page keeps
its state under `settings/`: the race goal (`race`), Claude's read on your potential (`potential`),
the weight goal (`weight`), the last meal plan (`mealplan`), the planned session per day
(`planlog`), your gym days (`gym`) and your events (`events`). New data then
appears without republishing; republish only when the page's code changes.

## Scheduled refresh

[`.github/workflows/refresh.yml`](.github/workflows/refresh.yml) runs on GitHub's servers against
MotherDuck:

- **Daily refresh** at 04:17 UTC (about 06:00 in Amsterdam): that day and the day before from
  Garmin (about 18 calls), workout reviews, dbt build and checks.
- **Workout check** every 30 minutes: `uv run workout-check` asks Garmin for the newest activity,
  and the run continues into the full refresh only when `raw.payloads` lacks it. A check asks
  nothing outside 06:00 to 22:00 in Amsterdam, or once a workout from today is stored; the next
  morning's refresh picks up a second one. A failed check shows a warning instead of failing, so a
  broken session fails the daily run once rather than every check.
- **By hand** from the Actions tab, optionally for one day.

GitHub can start scheduled runs late when busy, and pauses the schedules of a public repository
after 60 days without commits (re-enable them from the Actions tab). Runner minutes are free for a
public repository.

### One-time setup

Repository secrets (Settings > Secrets and variables > Actions):

| Secret | What it is |
|---|---|
| `MOTHERDUCK_TOKEN` | A MotherDuck access token. |
| `GARMIN_TOKENS` | Optional: a Garmin session (`uv run garmin-tokens export`), for when the database has none. |
| `ANTHROPIC_API_KEY` | Optional: switches on the workout reviews. |

The Garmin session lives in MotherDuck, in `ops.garmin_session` (never a password, and the page
never reads it). Garmin rotates the refresh token about once a day; every run starts from the saved
session (`uv run garmin-tokens pull`) and saves the rotated one back (`uv run garmin-tokens push`),
so the session stays valid as long as the refresh runs. A `GARMIN_TOKENS` secret that was replaced
since the last run wins over the saved session, without asking Garmin which one works.

Do not add `GARMIN_EMAIL` or `GARMIN_PASSWORD` as secrets: without them no workflow can even try a
password login. Optional repository variables: `DATABASE` (default `md:garmin`) and
`REFRESH_RUNNER` (default `ubuntu-latest`).

When a run fails with "No working Garmin session" (after a password change, or when no run reached
Garmin for weeks), renew it on your own machine with `uv run garmin-tokens login`: with a
`MOTHERDUCK_TOKEN` in `.env` it saves the new session straight to the database, and the next run
uses it. Without one, paste `uv run garmin-tokens export` into the `GARMIN_TOKENS` secret.

### If Garmin pushes back

There is no official Garmin API for personal accounts; this uses the same unofficial endpoints as
the Garmin Connect app. The setup keeps the risk low (no password logins from the cloud, backoff on
rate limits, few calls), but Garmin could rate-limit or refuse GitHub's IP addresses. Then run the
same workflow on a machine at home: [add a self-hosted runner](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners/adding-self-hosted-runners)
(it needs uv and the GitHub CLI) and set the repository variable `REFRESH_RUNNER` to
`self-hosted`. GitHub keeps scheduling, logging and alerting; only the Garmin calls come from your
own connection.

## Quality

```sh
uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest
```

- **Python:** fully typed (`mypy --strict`). Tests cover the raw store's guarantees, the Garmin
  source (retries, 404s, windows), the workout check, the coach source (selection, cap, failures),
  the Dagster definitions, and the dashboard page's queries and rendering.
- **CI on every pull request:** the checks above, plus a dbt parse of every model, test and source,
  and a validation of the Dagster asset graph built from them. The scheduled refresh builds and
  tests the models against the real data.

## Layout

```
src/garminreader/
  ingest/          sources (Garmin, coach), the raw store, the ingest CLI, the workout check
  orchestration/   Dagster assets, checks, schedule, the pipeline CLI
  snapshot/        the dashboard page: template, one script per tab feature, live or embedded data
  claude.py        the one Claude API client
  config.py        every setting, from .env
  db.py            connections to MotherDuck or a local file
transform/         dbt project: staging/ and marts/
notebooks/         the walkthrough notebook, for a demo
docs/images/       the README pictures
.github/workflows/ CI and the refresh
```

## Stack

Python 3.12 · uv · python-garminconnect · DuckDB / MotherDuck · dbt-duckdb · Dagster with
dagster-dbt · Claude API · Claude artifacts · GitHub Actions

## Roadmap

- TrainMore gym visits (check-in and check-out) as a second source, combined with Garmin recovery
  and training load.
- Possibly Strava, including matching activities seen by both Garmin and Strava.

## Notes

This project uses the unofficial [python-garminconnect](https://github.com/cyberjunky/python-garminconnect)
library and is not affiliated with Garmin. Training suggestions, workout reviews and meal plans
come from data patterns and Claude; they are estimates, not medical, nutritional or coaching advice.
