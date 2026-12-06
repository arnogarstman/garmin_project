-- The conformed date dimension every fact shares: one row per calendar day, from the first
-- day in any Garmin data to a year past the later of today and Garmin Coach's last scheduled
-- workout, so the facts' dates (past and planned) always have a row here. The bounds come
-- from staging rather than the facts, so the dimension does not depend on them.
with fact_dates as (
    select calendar_date from {{ ref('stg_garmin__daily_summary') }}
    union all
    select calendar_date from {{ ref('stg_garmin__sleep') }}
    union all
    select calendar_date from {{ ref('stg_garmin__hrv') }}
    union all
    select calendar_date from {{ ref('stg_garmin__training_readiness') }}
    union all
    select calendar_date from {{ ref('stg_garmin__training_status') }}
    union all
    select calendar_date from {{ ref('stg_garmin__weigh_ins') }}
    union all
    select calendar_date from {{ ref('stg_garmin__race_predictions') }}
    union all
    select calendar_date from {{ ref('stg_garmin__coach_workouts') }}
    union all
    select started_at_local::date from {{ ref('stg_garmin__activities') }}
),

bounds as (
    select
        coalesce(min(calendar_date), current_date) as first_date,
        greatest(coalesce(max(calendar_date), current_date), current_date) + interval 365 day as last_date
    from fact_dates
),

days as (
    select unnest(generate_series(first_date, last_date, interval 1 day))::date as calendar_date
    from bounds
)

select
    calendar_date,
    year(calendar_date) as year,
    quarter(calendar_date) as quarter,
    month(calendar_date) as month,
    monthname(calendar_date) as month_name,
    date_trunc('month', calendar_date)::date as month_start,
    isoyear(calendar_date) as iso_year,
    weekofyear(calendar_date) as iso_week,
    date_trunc('week', calendar_date)::date as week_start,  -- Monday
    isodow(calendar_date) as day_of_week,  -- 1 = Monday, 7 = Sunday
    dayname(calendar_date) as day_name,
    isodow(calendar_date) >= 6 as is_weekend
from days
