"""Claude's planned runs on the Garmin watch.

The page (snapshot/garmin.js) cannot reach Garmin, so it writes the sessions you send from the plan
into MotherDuck (ops.workout_exports, one row per day: title, description and structured steps).
The scheduled refresh then uploads each pending row to Garmin Connect as a workout and schedules it
on its day (`uv run garmin-workouts push`); the watch picks it up on its next sync. Sending a day
again replaces the workout sent before for that day.

steps.py turns the page's steps into Garmin's workout JSON; sync.py keeps the table and talks to
Garmin.
"""
