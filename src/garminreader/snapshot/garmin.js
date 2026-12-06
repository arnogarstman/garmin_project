// Send to Garmin: the runs of the shown week, from today on, to the watch. The page cannot reach
// Garmin, so it writes each run's structured steps (plan.js, STEP) into MotherDuck through the
// viewer's connector (`query_rw` on ops.workout_exports, one row per day, status 'pending'); the
// next scheduled refresh uploads them to Garmin Connect and schedules them on their day
// (`uv run garmin-workouts push`, src/garminreader/workouts), and the watch picks them up on its
// next sync. A day sent again replaces the workout sent before. Swims, rows and gym days stay off
// the watch. Live pages only: an embedded snapshot has no connector.
const garmin = { mcp: null, rows: {}, busy: false, msg: '', watching: false };
const GARMIN_STATUS = { pending: ['queued', 'warn'], sent: ['on your watch', 'good'], failed: ['failed', 'crit'], expired: ['expired', ''] };
// The same table as src/garminreader/workouts/sync.py (DDL); keep the two in step.
const GARMIN_DDL = `create schema if not exists ops;
create table if not exists ops.workout_exports (workout_date date primary key, title varchar not null, description varchar,
  steps json not null, status varchar not null, requested_at timestamptz not null, garmin_workout_id bigint, sent_at timestamptz, error varchar);`;
const sqlText = v => `'${String(v).replaceAll("'", "''")}'`;

// The runs to send: each day of the shown week from today on that has a run with steps.
function garminRuns(plan, ctx, dates) {
  const today = iso(new Date());
  return dates.filter(d => d >= today).map(d => [d, plannedOn(plan, ctx, d)]).filter(([, s]) => s && Array.isArray(s.steps) && s.steps.length);
}

// The line above the week: the button, and what is queued, on the watch or failed this week.
function garminLine(plan, ctx, dates) {
  const cfg = window.__LIVE__;
  if (!cfg || !garmin.mcp) return '';
  const runs = garminRuns(plan, ctx, dates);
  const states = dates.map(d => [d, garmin.rows[d]]).filter(([, r]) => r && GARMIN_STATUS[r.status]);
  const list = states.map(([d, r]) => `${dayName(d)} <span class="pill ${GARMIN_STATUS[r.status][1]}"${r.error ? ` title="${esc(r.error)}"` : ''}>${GARMIN_STATUS[r.status][0]}</span>`).join(' ');
  const button = runs.length ? `<button type="button" class="livebtn primary" id="garmin-send"${garmin.busy ? ' disabled' : ''}>Send ${runs.length} run${runs.length === 1 ? '' : 's'} of this week to my Garmin</button>` : '';
  const queued = states.some(([, r]) => r.status === 'pending');
  return `<div class="planpot"><p class="cap"><b>Garmin:</b> ${list || 'nothing sent for this week yet.'}${queued ? ' Queued runs reach your watch with the next refresh (within about 30 minutes, 06:00 to 22:00), then sync it.' : ''}${garmin.msg ? ` <span class="pill warn">${esc(garmin.msg)}</span>` : ''}</p>${button}</div>`;
}

function bindGarmin(plan, ctx, dates) {
  const b = $('garmin-send');
  if (b) b.onclick = () => sendToGarmin(garminRuns(plan, ctx, dates));
}

async function sendToGarmin(runs) {
  const cfg = window.__LIVE__;
  if (!runs.length || garmin.busy || !cfg) return;
  garmin.busy = true;
  garmin.msg = '';
  rerender();
  const values = runs.map(([d, s]) => `(${sqlText(d)}, ${sqlText(s.title)}, ${sqlText(s.detail || '')}, ${sqlText(JSON.stringify(s.steps))}, 'pending', now())`).join(',\n');
  const sql = `${GARMIN_DDL}
insert into ops.workout_exports (workout_date, title, description, steps, status, requested_at) values
${values}
on conflict (workout_date) do update set title = excluded.title, description = excluded.description, steps = excluded.steps,
  status = 'pending', requested_at = excluded.requested_at, error = null;`;
  try {
    await garmin.mcp.callTool(cfg.server, 'query_rw', { database: cfg.database, sql });
    for (const [d, s] of runs) garmin.rows[d] = { status: 'pending', title: s.title };
  } catch (e) {
    garmin.msg = e.code === 'not_in_manifest' || e.code === 'not_granted' ? 'Allow MotherDuck writes for this page (Permissions menu) to send runs.' : `Sending failed: ${e.message || e.code}`;
  } finally {
    garmin.busy = false;
    rerender();
  }
}

// The status of the days sent, refreshed with the rest of the page. A missing table means nothing
// was sent yet.
async function startGarmin() {
  const cfg = window.__LIVE__;
  if (!cfg) return;
  try { garmin.mcp = window.claude ? await window.claude.use('mcp') : null; } catch { garmin.mcp = null; }
  if (!garmin.mcp) return;
  const sql = 'select workout_date::varchar as d, status, title, error from ops.workout_exports where workout_date >= current_date - 14';
  garmin.mcp.watchTool(cfg.server, cfg.tool, { database: cfg.database, sql }, ev => {
    if (ev.type !== 'data') return;
    try { garmin.rows = Object.fromEntries(liveRows(ev.result).map(r => [r.d, r])); } catch { garmin.rows = {}; }
    rerender();
  }, { cache: { staleTime: 60e3, gcTime: 24 * 3600e3 }, refetchInterval: 5 * 60e3 });
  rerender();
}

startGarmin();
