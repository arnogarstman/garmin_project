// Renders the page from a payload (snapshot/data.py): window.__SNAPSHOT__ when the data is
// embedded, or each result of the live query (live.js). Every section tolerates missing data:
// a fresh or partial warehouse still renders, and rendering again replaces the previous output.
const $ = id => document.getElementById(id);
const css = n => `var(--${n})`;
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const DAY = 864e5;
const t = d => new Date(d.slice(0, 10) + 'T00:00:00').getTime();
const fmtDate = d => { const x = new Date(t(d)); return `${x.getDate()} ${MON[x.getMonth()]}`; };
const hms = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
const pace = p => { let m = Math.floor(p), s = Math.round((p - m) * 60); if (s === 60) { m += 1; s = 0; } return `${m}:${String(s).padStart(2, '0')}`; };
// A half marathon in km.
const HM_KM = 21.0975;
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const num = v => typeof v === 'number' && isFinite(v);
const lower = v => (v ?? '').toString().toLowerCase().replaceAll('_', ' ');
const median = a => { const b = a.filter(num).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : null; };
const rolling = (rows, i, n, k) => { const w = rows.slice(Math.max(0, i - n + 1), i + 1).map(r => r[k]).filter(num); return w.length ? w.reduce((s, v) => s + v, 0) / w.length : null; };
const esc = v => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const signed = (v, d = 0) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}`;
const empty = (id, msg) => { $(id).innerHTML = `<p class="cap">${msg}</p>`; };

function niceTicks(lo, hi, n = 4) {
  if (hi <= lo) hi = lo + 1;
  const step0 = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(step0)), r = step0 / mag;
  const step = (r < 1.5 ? 1 : r < 3 ? 2 : r < 7 ? 5 : 10) * mag;
  const out = [];
  for (let v = Math.floor(lo / step) * step; v <= Math.ceil(hi / step) * step + step / 2; v += step) out.push(+v.toFixed(6));
  return out;
}

// One frame for every time chart: dates on x, its own scale on y.
function frame({ x0, x1, yTicks, fmtY, W = 520, H = 210 }) {
  const L = 48, R = 10, T = 8, B = 24, iw = W - L - R, ih = H - T - B;
  const y0 = yTicks[0], y1 = yTicks[yTicks.length - 1];
  const X = v => L + (v - x0) / (x1 - x0 || 1) * iw, Y = v => T + ih - (v - y0) / (y1 - y0) * ih;
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img">`;
  for (const v of yTicks) s += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="${css('grid')}"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${fmtY(v)}</text>`;
  const months = (x1 - x0) / (30 * DAY), every = months > 8 ? 2 : 1;
  const d = new Date(x0); d.setDate(1); d.setMonth(d.getMonth() + 1);
  for (let i = 0; d.getTime() <= x1; d.setMonth(d.getMonth() + 1), i++) {
    if (i % every) continue;
    const xx = X(d.getTime());
    s += `<line x1="${xx}" x2="${xx}" y1="${T + ih}" y2="${T + ih + 4}" stroke="${css('muted')}"/><text x="${xx}" y="${H - 6}" text-anchor="middle">${MON[d.getMonth()]}</text>`;
  }
  return { s, X, Y, L, R, T, W, ih };
}
const path = (pts, X, Y) => pts.filter(p => num(p[1])).map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1)).join('');
const endDot = (p, X, Y, c, label, dy = -8) => `<circle cx="${X(p[0])}" cy="${Y(p[1])}" r="3.5" fill="${c}"/><text x="${X(p[0]) - 6}" y="${Y(p[1]) + dy}" text-anchor="end" style="fill:${c};font-weight:500">${label}</text>`;
const lastValid = pts => [...pts].reverse().find(p => num(p[1]));


// Race distances: label, km, the prediction column in D.pred, the field in D.status, and the long run
// a coach wants covered before race day.
const RACES = {
  '5k': { label: '5K', km: 5, pred: 'p5', status: 'predicted_5k_s', longRun: 8 },
  '10k': { label: '10K', km: 10, pred: 'p10', status: 'predicted_10k_s', longRun: 12 },
  half: { label: 'Half marathon', km: HM_KM, pred: 'phm', status: 'predicted_half_marathon_s', longRun: 16 },
  marathon: { label: 'Marathon', km: 42.195, pred: 'pm', status: 'predicted_marathon_s', longRun: 28 },
};
// A finish time in seconds from h:mm:ss, or from two parts read as h:mm for a half or full
// marathon and as mm:ss for shorter races.
function parseTarget(text, distance) {
  const m = /^\s*(\d+):(\d{2})(?::(\d{2}))?\s*$/.exec(text || '');
  if (!m) return null;
  if (m[3] !== undefined) return +m[1] * 3600 + +m[2] * 60 + +m[3];
  return distance === 'half' || distance === 'marathon' ? +m[1] * 3600 + +m[2] * 60 : +m[1] * 60 + +m[2];
}
// The race goal saved on the page (goal.js), else the goal file embedded at build time.
let pageGoal = null;
function raceGoal(D) {
  const g = pageGoal;
  if (g && RACES[g.distance]) return { name: g.race || RACES[g.distance].label, distance: g.distance, date: g.event_date || null, target: g.target || '', targetS: parseTarget(g.target, g.distance), level: g.level || 'balanced' };
  const f = D.goal;
  if (!f) return null;
  const text = `${f.goal} ${f.target || ''}`;
  const distance = /half/i.test(text) ? 'half' : /marathon/i.test(text) ? 'marathon' : /10\s?k/i.test(text) ? '10k' : /5\s?k/i.test(text) ? '5k' : null;
  const time = (/(\d+:\d{2}(?::\d{2})?)/.exec(f.target || '') || [])[1];
  return { name: f.goal, distance, date: f.event_date || null, target: f.target || '', targetS: distance ? parseTarget(time, distance) : null };
}
// Render again with the last payload, e.g. when the race goal changes.
let lastD = null;
const rerender = () => { if (lastD) renderPage(lastD); };
// Errors of the last render, one per section: a section that fails is left empty and the rest of
// the page still draws; live.js shows them.
const renderErrors = [];
function part(name, fn) {
  try { return fn(); } catch (e) { console.error(name, e); renderErrors.push(`${name}: ${e.message}`); return undefined; }
}

function renderPage(D) {
  lastD = D;
  renderErrors.length = 0;
  const G = raceGoal(D), R = G && RACES[G.distance];
  $('built').textContent = new Date(D.built_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  $('footer').textContent = 'Personal Garmin data. Snapshot of the marts at build time; refreshed by the daily run.';

  const days = D.daily || [], st = D.status || {};
  // Today is the calendar day, never the last day with data: when the refresh stalls, the plan, the
  // weeks and the charts still run to today, and the page says how far behind the data is.
  const dataEnd = days.length ? t(days[days.length - 1].d) : null, clock = t(iso(new Date()));
  const x1 = dataEnd !== null && dataEnd > clock ? dataEnd : clock, x0 = days.length ? t(days[0].d) : x1 - 365 * DAY;
  const behind = dataEnd === null ? null : Math.round((clock - dataEnd) / DAY);
  $('stale').hidden = !(behind > 1);
  $('stale').textContent = behind > 1 ? `Your Garmin data runs to ${dayName(iso(new Date(dataEnd)))} ${fmtDate(iso(new Date(dataEnd)))}, ${behind} days ago: the daily refresh has not loaded anything since. Today's figures and the plan's done or missed wait for it.` : '';

  const sig = part('signals', () => signals(D, days, st, x1)) || { runs: [], x1, weekStart: d => t(d), thisWeek: x1, covered: Infinity, wk: () => 0, recovery: null, flags: [] };
  part('readiness', () => renderReadiness(sig));
  const ctx = { G, R, st, sig };
  part('plan', () => renderPlan(ctx));
  part('today', () => renderTodaySession(ctx));

  // Goal: the race set on the page (or the goal file). A half marathon target also
  // becomes a reference line on the prediction chart.
  const targetS = G && G.targetS ? G.targetS : null;
  $('goaleb').textContent = G
    ? [G.name, R && R.label !== G.name ? R.label : '', G.target, G.date && `${fmtDate(G.date)} · ${Math.round((t(G.date) - x1) / DAY)} days out`].filter(Boolean).join(' · ')
    : 'No race set yet';
  $('lg-target').hidden = !targetS;

  let projection = null;
  part('race', () => {
  // Race-day projection: today's Garmin prediction for the race distance, moved along its trend of
  // the last 8 weeks to race day. The trend is capped at 0.3% a week either way: predictions level
  // off, and a straight line over months would promise too much.
  {
    if (!R) $('race').innerHTML = `<p class="cap">${G ? 'Pick the race distance to see a projection for race day.' : 'Set your race to see where you are heading on race day.'}</p>`;
    else {
      const P = D.pred.map(r => [t(r.d), r[R.pred]]).filter(p => num(p[1]));
      const now = num(st[R.status]) ? st[R.status] : P.length ? P[P.length - 1][1] : null;
      const raceT = G.date ? t(G.date) : null, daysOut = raceT === null ? null : Math.round((raceT - x1) / DAY);
      const pts = P.filter(p => p[0] > x1 - 56 * DAY);
      let slope = 0;
      if (pts.length >= 3) {
        const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length, my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
        slope = pts.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / (pts.reduce((s, p) => s + (p[0] - mx) ** 2, 0) || 1) * DAY;
      }
      const rpace = s => `${pace(s / 60 / R.km)} /km`;
      if (!num(now)) $('race').innerHTML = `<p class="cap">No ${R.label} prediction from the watch yet.</p>`;
      else {
        const capS = now * 0.003 / 7; slope = Math.max(-capS, Math.min(capS, slope));
        const proj = daysOut !== null && daysOut > 0 ? now + slope * daysOut : now;
        projection = { now, proj, slope, daysOut, raceT };
        const weeks = daysOut !== null ? daysOut / 7 : null;
        const phase = daysOut === null ? 'No date set' : daysOut < 0 ? 'Race day has passed' : daysOut <= 7 ? 'Race week' : daysOut <= 14 ? 'Taper' : daysOut <= 28 ? 'Peak' : daysOut <= 84 ? 'Build' : 'Base';
        let status = 'good', label = 'projection', verdict = `Heading for ${hms(proj)} on race day`, body;
        const trendTxt = slope < -0.5 ? `improving about ${hms(Math.abs(slope) * 7)} a week` : slope > 0.5 ? `slipping about ${hms(slope * 7)} a week` : 'holding steady';
        if (daysOut !== null && daysOut < 0) { status = 'warn'; label = 'past'; verdict = `${G.name} was ${fmtDate(G.date)}`; body = 'Set your next race to keep planning toward it.'; }
        else if (G.targetS) {
          const gap = proj - G.targetS, perWeek = weeks ? Math.max(0, now - G.targetS) / Math.max(weeks, 1) : null;
          if (gap <= 0) { status = 'good'; label = 'on track'; body = `The projection beats your ${hms(G.targetS)} target by ${hms(-gap)}. Your prediction is ${trendTxt}; protect it with consistent weeks and a proper taper.`; }
          else if (gap <= G.targetS * 0.02) { status = 'warn'; label = 'within reach'; body = `${hms(gap)} short of ${hms(G.targetS)}. You need about ${hms(perWeek)} a week of improvement; the prediction is ${trendTxt}. Threshold work and a steady long run close gaps like this.`; }
          else if (G.level === 'ambitious') { status = 'warn'; label = 'stretch'; body = `${hms(gap)} beyond where Garmin's trend alone gets you (${hms(proj)}): about ${hms(perWeek)} a week of improvement. That is the gap the Ambitious level trains for; watch the prediction close it week by week.`; }
          else { status = 'crit'; label = 'stretch'; body = `${hms(gap)} short of ${hms(G.targetS)}: that needs ${hms(perWeek)} a week, more than predictions usually move. Train at the Ambitious level, take ${hms(proj)} as the realistic goal, or pick a later race.`; }
        } else body = `Your prediction is ${trendTxt}. Add a target time to see whether it is within reach.`;
        const tile = (k, v, sub) => `<div class="tile"><span class="eyebrow">${k}</span><span class="v">${v}</span><span class="s">${sub}</span></div>`;
        $('race').innerHTML = `<div class="card ${status}"><div class="head"><span class="eyebrow">${esc(G.name)}${G.date ? ` · ${fmtDate(G.date)} ${new Date(t(G.date)).getFullYear()}` : ''} · ${phase}${daysOut !== null && daysOut >= 0 ? ` · ${daysOut} days to go` : ''}</span><span class="pill ${status}">${label}</span></div><h3>${verdict}</h3>` +
          `<div class="tiles">${tile('Predicted today', hms(now), rpace(now))}${tile('Projected race day', hms(proj), rpace(proj))}${G.targetS ? tile('Target', hms(G.targetS), rpace(G.targetS)) : ''}</div><p>${body}</p></div>`;
      }
    }
  }
  });

  part('progress', () => renderProgress(D, { x0, x1, G, R, targetS, projection, sig }));
  part('insights', () => renderInsights(D, { x1, sig }));
  part('reviews', () => renderReviews(D.reviews));
  part('meals', () => renderMeals(D));
  part('energy', () => renderEnergy(D));
  part('weekly', () => renderWeekly(D));
}

// What the data says about training, for the plan's sessions and their reasons (plan.js, potential.js):
// the weeks of running, recovery against the 28-day baseline, the easy share of the last 4 weeks,
// aerobic efficiency on easy runs, the longest run and runs per week, heart rate drift on long runs,
// and how much a good night lifts readiness.
function signals(D, days, st, x1) {
  const mean = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
  const sd = a => { const m = mean(a); return a.length > 1 ? Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)) : null; };
  const runs = (D.runs || []).filter(r => num(r.km) && r.km > 0);
  const recent = runs.filter(r => t(r.activity_date) > x1 - 28 * DAY);
  const weekStart = d => { const x = new Date(t(d)); return t(iso(new Date(x.getFullYear(), x.getMonth(), x.getDate() - (x.getDay() + 6) % 7))); };
  // Running km per Monday-to-Sunday week; wk(1) is the last complete week.
  const kmByWeek = new Map();
  for (const r of runs) kmByWeek.set(weekStart(r.activity_date), (kmByWeek.get(weekStart(r.activity_date)) || 0) + r.km);
  const thisWeek = weekStart(iso(new Date(x1))), wk = i => kmByWeek.get(thisWeek - i * 7 * DAY) || 0;
  // Only weeks fully inside the data count: the week of the first run may be cut off.
  const covered = runs.length ? weekStart(runs[0].activity_date) + 7 * DAY : Infinity;
  const sig = { runs, x1, weekStart, thisWeek, covered, wk, recovery: null, flags: [] };

  // Recovery: last night against the athlete's own 28-day baseline (the night itself excluded).
  const lastDay = days[days.length - 1], base = days.slice(-29, -1);
  const hrvB = base.map(r => r.hrv).filter(num), rhrB = base.map(r => r.rhr).filter(num);
  const sleep7 = mean(days.slice(-7).map(r => r.sleep).filter(num)), sleepB = mean(base.map(r => r.sleep).filter(num));
  if (lastDay && hrvB.length >= 7 && rhrB.length >= 7) {
    const hrvM = mean(hrvB), hrvS = sd(hrvB) || 1, rhrM = mean(rhrB);
    if (num(lastDay.hrv) && lastDay.hrv < hrvM - hrvS) sig.flags.push('HRV is below your normal range');
    if (num(lastDay.rhr) && lastDay.rhr > rhrM + 3) sig.flags.push('resting HR is up');
    if (num(sleep7) && num(sleepB) && sleep7 < sleepB - 5) sig.flags.push('sleep has dipped this week');
    sig.recovery = !sig.flags.length ? 'good' : sig.flags.length === 1 ? 'warn' : 'crit';
    Object.assign(sig, { lastDay, hrvToday: lastDay.hrv, hrvNormal: hrvM, rhrNormal: rhrM, sleep7, sleepNormal: sleepB, readiness: st.readiness_score });
  }

  // Intensity: the easy share (zones 1-2) of the last 4 weeks of running time.
  const z = k => recent.reduce((s, r) => s + (num(r[k]) ? r[k] : 0), 0);
  const tot = z('z1') + z('z2') + z('z3') + z('z4') + z('z5');
  if (tot >= 60) Object.assign(sig, { easyShare: (z('z1') + z('z2')) / tot * 100, zone3Share: z('z3') / tot * 100 });

  // Aerobic efficiency: the trend of metres per heartbeat on the easier half of the runs.
  const pts = runs.filter(r => num(r.avg_hr) && num(r.pace) && r.pace > 0 && num(r.min) && r.min >= 20);
  const cut = median(pts.map(r => r.avg_hr));
  const easy = pts.filter(r => r.avg_hr <= cut).map(r => [t(r.activity_date), 1000 / r.pace / r.avg_hr]);
  if (easy.length >= 4) {
    const xs = easy.map(p => p[0]), ys = easy.map(p => p[1]), mx = mean(xs), my = mean(ys);
    const slope = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / (xs.reduce((s, x) => s + (x - mx) ** 2, 0) || 1);
    const fit = x => my + slope * (x - mx);
    sig.efficiency = (fit(xs[xs.length - 1]) / fit(xs[0]) - 1) * 100;
  }

  // Long run and frequency over the last 4 weeks.
  if (recent.length) Object.assign(sig, { longest: Math.max(...recent.map(r => r.km)), runsPerWeek: recent.length / 4 });

  // Drift: heartbeats per km on long runs (75 min or more) against easy runs of 25 to 60 minutes, 8 weeks.
  const pool = runs.filter(r => t(r.activity_date) > x1 - 56 * DAY && num(r.avg_hr) && num(r.pace) && num(r.min));
  const hrCut = median(pool.map(r => r.avg_hr)), bpk = r => r.avg_hr * r.pace;
  const long = pool.filter(r => r.min >= 75), short = pool.filter(r => r.min >= 25 && r.min < 60 && r.avg_hr <= hrCut);
  if (long.length >= 2 && short.length >= 3) sig.drift = (median(long.map(bpk)) / median(short.map(bpk)) - 1) * 100;

  // Sleep and readiness: readiness after the best third of nights against the worst third.
  const pairs = days.filter(r => num(r.sleep) && num(r.ready)).map(r => [r.sleep, r.ready]).sort((a, b) => a[0] - b[0]);
  if (pairs.length >= 21) {
    const n = Math.floor(pairs.length / 3), hi = pairs.slice(-n), lo = pairs.slice(0, n);
    Object.assign(sig, { sleepGain: mean(hi.map(p => p[1])) - mean(lo.map(p => p[1])), goodNight: hi[0][0] });
  }
  return sig;
}

// Can I train today? One verdict from last night's HRV, resting heart rate and this week's sleep,
// each against your own 28-day normal, with the numbers behind it.
function renderReadiness(sig) {
  const el = $('ready');
  if (!sig.recovery) { el.innerHTML = '<div class="card"><p>Needs a week of HRV and resting heart rate readings to know your normal.</p></div>'; return; }
  const [label, verdict, advice] = {
    good: ['go', 'Yes: train as planned', 'HRV, resting heart rate and sleep are all in your normal range.'],
    warn: ['easy', 'Yes, but keep it easy', `${sig.flags[0][0].toUpperCase() + sig.flags[0].slice(1)}: keep hard work short today, or swap it for an easy run.`],
    crit: ['rest', 'Better rest today', `${sig.flags.join(' and ').replace(/^./, c => c.toUpperCase())}: take a rest day or a very easy 30 minutes.`],
  }[sig.recovery];
  const d = sig.lastDay, row = (k, v, n, unit) => num(v) ? `<span>${k}</span><b>${Math.round(v)}${unit}</b><i>${num(n) ? `${signed(v - n)} vs your ${Math.round(n)}` : ''}</i>` : '';
  el.innerHTML = `<div class="card ${sig.recovery}"><div class="head"><span class="eyebrow">Can I train today?</span><span class="pill ${sig.recovery}">${label}</span></div><h3>${verdict}</h3><p>${esc(advice)}</p>` +
    `<div class="kv">${row('HRV last night', d.hrv, sig.hrvNormal, ' ms')}${row('Resting HR', d.rhr, sig.rhrNormal, ' bpm')}${row('Sleep, 7 days', sig.sleep7, sig.sleepNormal, '')}${row('Garmin readiness', sig.readiness, null, '/100')}</div></div>`;
}

// Today's session from Claude's plan, with gym and swim or row, in one card.
function renderTodaySession(ctx) {
  const el = $('todaysession'), plan = buildPlan(ctx), today = iso(new Date());
  if (!plan) { el.innerHTML = '<p class="cap">Needs a half marathon prediction from the watch to plan sessions.</p>'; return; }
  const s = plannedOn(plan, ctx, today), g = gymOn(today), sw = swimOn(today);
  const extra = [g && GYM_KINDS[g].label, sw && s?.swim !== sw && SWIM_KINDS[sw].label].filter(Boolean);
  const title = s ? `${s.title} <span class="km">${s.kind === 'swim' ? `${SWIM_KINDS[s.swim].min} min` : s.kind === 'race' ? '' : `${Math.round(s.km)} km`}</span>` : extra.length ? 'No run today' : 'Rest day';
  el.innerHTML = `<div class="card ${s ? 'good' : ''}"><div class="head"><span class="eyebrow">Today · ${dayName(today)} ${fmtDate(today)}</span>${recoveryPill(ctx.sig)}</div><h3>${title}</h3>` +
    `${s ? `<p>${esc(s.detail)}</p>` : `<p>${extra.length ? '' : 'Off, or 20 to 30 minutes of easy cycling or mobility.'}</p>`}${extra.length ? `<p><b>Also:</b> ${extra.join(' and ')}</p>` : ''}<p class="cap">The whole week is under Plan.</p></div>`;
}
const recoveryPill = sig => sig.recovery === 'crit' ? '<span class="pill crit">recovery low: easy instead</span>' : '';
