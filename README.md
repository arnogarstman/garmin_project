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
| `rpt_heart_rate_zones` | One row per sport: zone floors, max and threshold heart rate (the dashboard's zone limits) |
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

![The Today tab: status tiles, Claude's review of the latest workout, and the coach's read](docs/images/dashboard-today.png)

*All pictures show a simulated athlete, not personal data.*

One self-contained page in five tabs. It holds no data itself: opened on claude.ai, it queries the
marts through the viewer's MotherDuck connector, refreshes every 15 minutes while open, and keeps
the goals you enter in the artifact's own database.

**Today.** Training status, readiness, VO2 max, resting heart rate, race prediction and weight;
Claude's review of the latest workout (what the session was, whether it fit your recent load and
recovery, how it compares with similar runs, and what to do next); and a coach's read on recovery,
plan adherence, intensity balance, aerobic efficiency, load progression, long runs, endurance,
sleep, consistency, training paces and next week. Every card says what it rests on (nights, runs or
weeks of data) and how confident that makes it; a low-confidence card is drawn quieter.

Plan adherence compares the plan with what you ran over the last four weeks: sessions done, key
sessions hit (80% of a long run, time in zones 4 and 5 for intervals, zones 3 to 5 for threshold),
planned against run distance, Garmin Coach's workouts done, and the weekday the misses cluster on.
The page rebuilds its plan from the data on every view, so it keeps the planned session of each of
the next seven days in the artifact's database, fixed once the day has passed or has a run.

**Training.** A race goal with a race-day projection from the trend in Garmin's predictions and a
training level (Steady, Balanced or Ambitious: how fast volume grows and how much quality work the
plan holds); Claude's read on your potential, which suggests a target time and level from your
fitness and training data and applies them with one click (the plan's own "Recalculate with
Claude's potential" button asks Claude again when the read is missing or out of date, then rebuilds
the plan from its target and level); charts for predictions, volume, VO2 max and training load;
time per heart rate zone with each zone's limits in bpm (Garmin's running zones when you have them),
and what your last 4 weeks of runs say about your easy and threshold days on those limits; a
week-by-week plan to race day with a reason for every session; and a review of last week, including
planned sessions done. When you follow a Garmin Coach plan, the week
shows two columns per day: Claude's plan, and Garmin Coach's (workout, duration, pace,
training effect, done or missed). Gym days are added by hand in Claude's plan: pick a chest,
back or leg day on any day from today on, or repeat a week's gym days every week. A leg day
before a long run or hard session gets a warning.

![The Training tab: race goal with projection, prediction and volume charts](docs/images/dashboard-training.png)

**Nutrition.** A weight goal and a day-by-day meal plan. The page sets each day's energy and macro
targets from Garmin's measured burn, the weight trend, today's workout, the planned runs and your
gym days (4 kcal per kg for an hour on a chest or back day and 5 on a leg day, 2 g protein per kg
and extra carbohydrate), within fixed limits (at most 0.75% of body weight a week, never under 1,500 kcal or 25% below the
day's burn). Claude then writes meals for those targets, with macros per meal and totals per day
and week.

![The Nutrition tab: weight goal, trend and the energy budget per day](docs/images/dashboard-nutrition.png)

**History.** One period filter (the last 3, 6 or 12 calendar months, this one included) over everything: summary tiles against the
period before, running volume per month or week, a heatmap of daily training load, pace per run
with its trend, resting heart rate, HRV and weight, when you train, run distances, time per
activity, records, and a filterable activity log. Events you note (illness, injury, travel) and
races from the data are marked on the trend charts in both Training and History, so a dip comes
with its reason.

![The History tab: period filter, summary, volume and training load heatmap](docs/images/dashboard-history.png)

The tab ends with a calendar of runs and weigh-ins: bubbles sized by distance, and each weigh-in
with its change, green when it moves toward the weight goal.

![The calendar: runs as bubbles, weigh-ins with their change toward the goal](docs/images/dashboard-calendar.png)

**About.** How the pipeline works, and how far behind each metric is.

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

### Publishing the dashboard

```sh
uv run snapshot --live --out data/snapshot.html
```

Publish that file as a claude.ai artifact with the capabilities `mcp` (MotherDuck, tool `query`),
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
| `GARMIN_TOKENS` | The Garmin session: `uv run garmin-tokens login`, then `uv run garmin-tokens export \| gh secret set GARMIN_TOKENS` (or paste the export). |
| `MOTHERDUCK_TOKEN` | A MotherDuck access token. |
| `SECRETS_TOKEN` | A [fine-grained personal access token](https://github.com/settings/personal-access-tokens) for this repository only, with *Secrets: Read and write*, so the workflow can save a session Garmin refreshed. |
| `ANTHROPIC_API_KEY` | Optional: switches on the workout reviews. |

Do not add `GARMIN_EMAIL` or `GARMIN_PASSWORD` as secrets: without them no workflow can even try a
password login. Optional repository variables: `DATABASE` (default `md:garmin`) and
`REFRESH_RUNNER` (default `ubuntu-latest`).

When a run fails with "No working Garmin session", renew it with the two `garmin-tokens` commands.
Expect that about once a year, or after a password change.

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
