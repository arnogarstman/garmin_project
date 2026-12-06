// Training plan: week by week up to race day (or 8 weeks without a race), built from the current
// weekly volume, runs per week, longest run and predictions, in phases base, build, peak, taper and
// race week. Every session carries its reason, drawn from what the coach's checks found (sig).
// renderPage() calls renderPlan(); the selected week survives re-renders.
let planWeek = 0;

const PLAN_PEAK_KM = { '5k': 45, '10k': 55, half: 65, marathon: 85 };
const PLAN_LONG_KM = { '5k': 10, '10k': 14, half: 18, marathon: 32 };
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// Training levels, chosen with the race goal. Balanced is the plan as it always was; Ambitious builds
// faster and harder, with the same lighter week every fourth week and easy days that stay easy.
const LEVELS = {
  steady: {
    label: 'Steady', growth: 1.05, peak: [1.3, 8], peakCap: 0.85, extraRuns: 0, longStep: 1, longBonus: 0,
    baseQuality: false, buildQuality: 1, reps: 4, raceFinish: false,
    note: 'volume up about 5% a week, one quality session a week from the build phase',
  },
  balanced: {
    label: 'Balanced', growth: 1.07, peak: [1.4, 10], peakCap: 1, extraRuns: 0, longStep: 1.5, longBonus: 0,
    baseQuality: false, buildQuality: 2, reps: 5, raceFinish: false,
    note: 'volume up about 7% a week, two quality sessions a week from the build phase with four runs or more',
  },
  ambitious: {
    label: 'Ambitious', growth: 1.1, peak: [1.6, 15], peakCap: 1.2, extraRuns: 1, longStep: 2, longBonus: 2,
    baseQuality: true, buildQuality: 2, reps: 6, raceFinish: true,
    note: 'volume up about 10% a week and one run more, threshold work from week 1, intervals and threshold every build week with more reps over time, and long runs that finish at race pace',
  },
};
const planLevel = G => LEVELS[G?.level] || LEVELS.balanced;

function buildPlan({ G, R, st, sig }) {
  const dist = R ? G.distance : 'half', race = RACES[dist];
  const mean = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
  const raceT = G && G.date ? t(G.date) : null;
  const hasRace = raceT !== null && raceT >= sig.x1 && R;
  const raceWeek = hasRace ? sig.weekStart(G.date) : null;
  const n = hasRace ? Math.min(26, Math.round((raceWeek - sig.thisWeek) / (7 * DAY)) + 1) : 8;
  const full = [1, 2, 3].filter(i => sig.thisWeek - i * 7 * DAY >= sig.covered).map(sig.wk);
  const baseKm = Math.max(12, full.length ? mean(full) : 20);
  const lv = planLevel(G);
  const peakKm = Math.max(baseKm, Math.min(PLAN_PEAK_KM[dist] * lv.peakCap, Math.max(baseKm * lv.peak[0], baseKm + lv.peak[1])));
  const runsPerWeek = Math.min(6, Math.max(3, Math.round(sig.runsPerWeek || 3) + lv.extraRuns));
  const longGoal = PLAN_LONG_KM[dist] + lv.longBonus, taperWeeks = dist === 'marathon' ? 2 : 1;

  // Paces in min/km, from the predictions; race pace is the target when one is set.
  const hmP = num(st.predicted_half_marathon_s) ? st.predicted_half_marathon_s / 60 / HM_KM : null;
  if (!hmP) return null;
  const p10 = num(st.predicted_10k_s) ? st.predicted_10k_s / 60 / 10 : hmP - 0.15;
  const p5 = num(st.predicted_5k_s) ? st.predicted_5k_s / 60 / 5 : hmP - 0.35;
  const predS = num(st[race.status]) ? st[race.status] : null;
  const raceS = G && G.targetS && R ? G.targetS : predS;
  const rp = raceS ? raceS / 60 / race.km : hmP;
  const paces = { easy: [hmP + 1.0, hmP + 1.5], long: [hmP + 0.75, hmP + 1.25], threshold: [p10 + 0.05, hmP], interval: p5, race: rp };

  const weeks = [];
  let km = baseKm, longKm = Math.min(Math.max(sig.longest || 8, 6) + 1, longGoal), sinceDown = 0;
  for (let i = 0; i < n; i++) {
    const toRace = n - 1 - i;
    const phase = !hasRace ? (i < 3 ? 'base' : 'build')
      : toRace === 0 ? 'race' : toRace <= taperWeeks ? 'taper' : toRace <= taperWeeks + 2 ? 'peak' : toRace <= taperWeeks + 8 ? 'build' : 'base';
    let weekKm, weekLong, down = false;
    if (phase === 'race') { weekKm = km * 0.45; weekLong = 0; }
    else if (phase === 'taper') { weekKm = km * (toRace === 1 ? 0.65 : 0.8); weekLong = longKm * (toRace === 1 ? 0.6 : 0.75); }
    else {
      down = i > 0 && sinceDown >= 3 && phase !== 'peak';
      if (down) { sinceDown = 0; weekKm = km * 0.75; weekLong = longKm * 0.75; }
      else {
        if (i > 0) { km = Math.min(peakKm, km * lv.growth); longKm = Math.min(longGoal, longKm + lv.longStep); }
        sinceDown++; weekKm = km; weekLong = longKm;
      }
    }
    weekLong = Math.min(weekLong, weekKm * (dist === 'marathon' ? 0.45 : 0.4));
    // Calendar weeks, not i * 7 × 24 h: after a daylight saving change that would start a week an hour off.
    const monday = new Date(sig.thisWeek);
    weeks.push({ i, start: new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7 * i).getTime(), phase, down, km: weekKm, long: weekLong });
  }
  return { weeks, hasRace, race, dist, paces, runsPerWeek, raceS, predS, longGoal, baseKm, lv };
}

// The sessions of one week: [day index 0 = Monday, session] with km and the workout.
// A run's structured steps, for the watch (garmin.js): steady runs, warm-up and cool-down by
// distance, repeats of a fast part and a jog, each fast or steady part with a pace range in min/km
// ([slower, faster]). The description (`detail`) says the same in words.
const STEP = {
  run: (km, pace) => ({ type: 'run', km, pace }),
  warm: km => ({ type: 'warmup', km }),
  cool: km => ({ type: 'cooldown', km }),
  fast: (part, pace) => ({ type: 'interval', ...part, pace: Array.isArray(pace) ? pace : [pace + 5 / 60, pace - 5 / 60] }),
  jog: sec => ({ type: 'recovery', sec }),
  repeat: (n, ...steps) => ({ repeat: n, steps }),
};

function weekSessions(plan, w, G) {
  const { paces, runsPerWeek, dist, lv } = plan;
  const p = v => pace(v), range = ([a, b]) => `${pace(a)}–${pace(b)}`;
  const out = new Map();
  const set = (day, s) => out.set(day, s);
  if (w.phase === 'race') {
    const rd = (new Date(t(G.date)).getDay() + 6) % 7;
    if (rd >= 3) set(1, { kind: 'race-pace', title: 'Sharpener', km: 7, detail: `2 km easy, 3 × 1 km at ${p(paces.race)} /km with 2 min jog, 2 km easy`, steps: [STEP.warm(2), STEP.repeat(3, STEP.fast({ km: 1 }, paces.race), STEP.jog(120)), STEP.cool(2)] });
    if (rd >= 2) set(Math.max(0, rd - 2), { kind: 'easy', title: 'Easy + strides', km: 5, detail: `5 km at ${range(paces.easy)} /km, then 4 × 20 s strides`, steps: [STEP.run(5, paces.easy), STEP.repeat(4, STEP.fast({ sec: 20 }, paces.interval), STEP.jog(60))] });
    if (rd >= 1) set(rd - 1, { kind: 'shakeout', title: 'Shakeout', km: 3, detail: `15–20 min very easy, legs loose`, steps: [STEP.run(3, paces.easy)] });
    set(rd, { kind: 'race', title: G.name, km: plan.race.km, detail: `Race at ${p(paces.race)} /km; first kilometre no faster than that`, steps: [STEP.run(plan.race.km, [paces.race + 5 / 60, paces.race - 5 / 60])] });
    return out;
  }
  const q = Math.min(12, Math.max(7, w.km * 0.18));
  const quality = [], easyDays = [];
  // Ambitious adds a rep every three weeks, up to three more than it starts with.
  const nReps = lv.reps + (lv === LEVELS.ambitious ? Math.min(3, Math.floor(w.i / 3)) : 0);
  // Threshold blocks as [repeats, minutes], growing every three weeks.
  const tempos = lv === LEVELS.ambitious ? [[3, 10], [2, 15], [1, 25], [1, 30]] : [[3, 8], [2, 12], [1, 20]];
  const tempoText = ([n, min]) => n > 1 ? `${n} × ${min} min` : `${min} min continuous`;
  const thresholdOf = ([n, min]) => ({
    kind: 'threshold', title: 'Threshold', km: q, detail: `2 km easy, ${tempoText([n, min])} at ${range(paces.threshold)} /km${n > 1 ? ' with 2 min jog' : ''}, 2 km easy`,
    steps: [STEP.warm(2), STEP.repeat(n, STEP.fast({ sec: min * 60 }, paces.threshold), ...(n > 1 ? [STEP.jog(120)] : [])), STEP.cool(2)],
  });
  const threshold = thresholdOf(tempos[Math.min(tempos.length - 1, Math.floor(w.i / 3))]);
  const strideKm = Math.min(q, 8);
  const strides = { kind: 'strides', title: 'Easy + strides', km: strideKm, detail: `${Math.round(strideKm - 1)} km at ${range(paces.easy)} /km, then 6 × 20 s strides with full recovery`, steps: [STEP.run(strideKm - 1, paces.easy), STEP.repeat(6, STEP.fast({ sec: 20 }, paces.interval), STEP.jog(60))] };
  if (w.phase === 'base' || w.down) {
    // Ambitious: a short threshold session from week 1 (none in a lighter week), strides as the second.
    if (lv.baseQuality && !w.down) quality.push(thresholdOf(tempos[0]));
    quality.push(strides);
  } else if (w.phase === 'build') {
    const [n, km] = dist === '5k' ? [nReps + 1, 0.8] : [nReps, 1];
    const intervals = {
      kind: 'intervals', title: 'Intervals', km: q, detail: `2 km easy, ${n} × ${km < 1 ? '800 m' : '1 km'} at ${p(paces.interval)} /km, 2 min jog, 2 km easy`,
      steps: [STEP.warm(2), STEP.repeat(n, STEP.fast({ km }, paces.interval), STEP.jog(120)), STEP.cool(2)],
    };
    if (lv.buildQuality === 1) quality.push(w.i % 2 ? threshold : intervals);
    else {
      quality.push(intervals);
      if (runsPerWeek >= 4 || lv === LEVELS.ambitious) quality.push(threshold);
    }
  } else if (w.phase === 'peak') {
    const [n, km, bp] = { '5k': [8, 0.6, paces.race], '10k': [4, 2, paces.race], half: [3, 3, paces.race] }[dist] || [2, 5, paces.threshold];
    const block = `${n} × ${km < 1 ? `${km * 1000} m` : `${km} km`} at ${Array.isArray(bp) ? range(bp) : p(bp)} /km`;
    quality.push({ kind: 'race-pace', title: 'Race-pace session', km: q, detail: `2 km easy, ${block} with 3 min jog, 2 km easy`, steps: [STEP.warm(2), STEP.repeat(n, STEP.fast({ km }, bp), STEP.jog(180)), STEP.cool(2)] });
    if ((runsPerWeek >= 4 && lv.buildQuality > 1) || lv === LEVELS.ambitious) quality.push(thresholdOf([1, lv === LEVELS.ambitious ? 25 : 20]));
  } else if (w.phase === 'taper') {
    quality.push({ kind: 'race-pace', title: 'Race-pace reminder', km: Math.min(q, 8), detail: `2 km easy, 4 × 1 km at ${p(paces.race)} /km with 90 s jog, 2 km easy`, steps: [STEP.warm(2), STEP.repeat(4, STEP.fast({ km: 1 }, paces.race), STEP.jog(90)), STEP.cool(2)] });
  }
  // Day layout: Tuesday and Thursday for quality, Sunday long, easy days in between, Monday rest.
  const slots = runsPerWeek === 3 ? [1, 3, 6] : runsPerWeek === 4 ? [1, 2, 3, 6] : runsPerWeek === 5 ? [1, 2, 3, 5, 6] : [1, 2, 3, 4, 5, 6];
  // The race-pace finish: in the peak weeks always, and with Ambitious every other build week.
  const finish = w.phase === 'peak' || (lv.raceFinish && w.phase === 'build' && !w.down && w.i % 2 === 0);
  const fastEnd = dist === 'marathon' && w.phase === 'peak' ? Math.round(w.long / 3) : finish ? (lv === LEVELS.ambitious ? 4 : 3) : 0;
  const long = {
    kind: 'long', title: 'Long run', km: w.long,
    detail: dist === 'marathon' && w.phase === 'peak' ? `${Math.round(w.long)} km, the last ${fastEnd} at ${p(paces.race)} /km` : `${Math.round(w.long)} km at ${range(paces.long)} /km${finish ? `, last ${fastEnd} km at race pace (${p(paces.race)} /km)` : ''}`,
    steps: [STEP.run(Math.round(w.long) - fastEnd, paces.long), ...(fastEnd ? [STEP.fast({ km: fastEnd }, paces.race)] : [])],
  };
  set(6, long);
  const qDays = [1, 3].filter(d => slots.includes(d));
  quality.forEach((s, k) => qDays[k] !== undefined && set(qDays[k], s));
  for (const d of slots) if (!out.has(d)) easyDays.push(d);
  const used = [...out.values()].reduce((s, x) => s + x.km, 0);
  const each = easyDays.length ? Math.max(4, (w.km - used) / easyDays.length) : 0;
  for (const d of easyDays) set(d, { kind: 'easy', title: 'Easy run', km: each, detail: `${Math.round(each)} km at ${range(paces.easy)} /km, conversational`, steps: [STEP.run(Math.round(each), paces.easy)] });
  return out;
}

// Why this session is good for this athlete: the general purpose plus what the data says.
function sessionWhy(s, plan, w, ctx, date) {
  if (s.knee) return kneeWhy(s, date);
  const { sig, st, G } = ctx, pc = plan.paces, f0 = v => v.toFixed(0);
  const rangeTxt = ([a, b]) => `${pace(a)}–${pace(b)} /km`;
  switch (s.kind) {
    case 'easy': return 'Easy kilometres build the aerobic engine (capillaries, mitochondria, tendons) at little cost. ' +
      (num(sig.easyShare) && sig.easyShare < 75 ? `Only ${f0(sig.easyShare)}% of your last 4 weeks was easy, so hold ${rangeTxt(pc.easy)} even when it feels slow.`
        : num(sig.efficiency) && sig.efficiency > 2 ? `Your efficiency on easy runs is up ${f0(sig.efficiency)}%; this is the work that keeps it climbing.`
          : 'Keep it truly conversational so the hard days can be hard.');
    case 'strides': return 'Short relaxed bursts keep your stride quick and economical without adding fatigue, a gentle start before harder sessions.';
    case 'intervals': return `Repeats at ${pace(pc.interval)} /km raise your VO2 max${num(st.vo2max) ? ` (now ${st.vo2max.toFixed(1)})` : ''}, so race pace uses a smaller share of your ceiling and feels easier.`;
    case 'threshold': return `Threshold running (${rangeTxt(pc.threshold)}) lifts the pace you can hold for about an hour, the strongest single lever on a ${plan.race.label.toLowerCase()} time.` +
      (plan.raceS && plan.predS && plan.raceS < plan.predS ? ` It is how you close the ${hms(plan.predS - plan.raceS)} between your prediction and target.` : '');
    case 'race-pace': return `Rehearses ${pace(pc.race)} /km${G && G.targetS ? ', your target pace,' : ''} so on race day it feels familiar and you can hold it calmly instead of guessing.`;
    case 'long': return (num(sig.longest) && sig.longest >= plan.longGoal
      ? `Keeps the endurance you have: you already reach ${sig.longest.toFixed(1)} km, so the plan holds long runs around ${plan.longGoal} km where they build fitness without long recovery. `
      : `Builds the endurance to finish strong: your longest recent run is ${num(sig.longest) ? sig.longest.toFixed(1) : '–'} km and this plan takes it to about ${plan.longGoal} km. `) +
      (num(sig.drift) && sig.drift > 3 ? `Your heart rate drifts ${f0(sig.drift)}% on long runs: start slower and take fluid and carbohydrate every 30 to 40 minutes.` : 'Run it easy; the time on your feet is the point, not the pace.');
    case 'swim': return SWIM_KINDS[s.swim]?.row
      ? 'An aerobic session for heart and legs without the impact of running: it keeps the volume up while your knees get a break from pounding. Drive with the legs, then lean back, then pull; keep it conversational.'
      : 'Aerobic work without impact: fitness for the run, rest for joints and tendons.';
    case 'shakeout': return 'Loosens the legs and settles nerves before the race without costing any freshness.';
    case 'race': return `Everything leads here. Start at ${pace(pc.race)} /km and let the second half be your fastest.`;
    default: return '';
  }
}

// The k-th rest day of the week gets its own reason, so the week does not repeat itself.
function restWhy(k, ctx) {
  const { sig } = ctx;
  if (k === 0) {
    if (sig.recovery === 'crit' || sig.recovery === 'warn') return `Recovery is where fitness is made. Your HRV is ${sig.hrvToday} against a normal ${Math.round(sig.hrvNormal)}, so take the rest seriously.`;
    if (num(sig.sleepGain) && sig.sleepGain >= 5) return `Recovery is where fitness is made. A good night lifts your readiness by about ${sig.sleepGain.toFixed(0)} points: use it for sleep.`;
    return 'Recovery is where fitness is made; a rest day lets the training of the past days turn into adaptation.';
  }
  if (k === 1) return 'Space between hard days means you can hit the paces of the next session instead of running it tired.';
  return 'Low-impact movement like cycling or mobility keeps you loose and gives tendons and bones a break from pounding.';
}

const PHASE_NOTE = {
  base: 'Base: mostly easy running and strides to build volume and durability before harder work.',
  build: 'Build: two quality sessions a week raise VO2 max and threshold while volume grows about 7% a week.',
  peak: 'Peak: sessions get race-specific so the body learns exactly what race day asks.',
  taper: 'Taper: volume drops while some intensity stays, so you arrive fresh with full fitness.',
  race: 'Race week: little volume, short sharpeners, and lots of rest.',
};

// The planned session (or null for rest) on each of the `n` days from today, for the meal plan:
// [{date, kind, title, km, gym, swim}], gym and swim being the day's gym session (gym.js) and swim
// (swim.js) or null, knee rehab applied. Empty without a plan (no prediction to set paces from).
let planCtx = null;
function upcomingSessions(n = 7) {
  const plan = planCtx && buildPlan(planCtx);
  if (!plan) return [];
  const { sig } = planCtx, now = new Date(sig.x1), out = [];
  for (let k = 0; k < n; k++) {
    // Calendar days, not k * 24 h: a daylight saving change would shift the date.
    const date = iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() + k));
    const s = plannedOn(plan, planCtx, date);
    out.push({ date, kind: s?.kind || 'rest', title: s?.title || 'Rest', km: s ? s.km : 0, gym: gymOn(date), swim: s?.swim || swimOn(date) });
  }
  return out;
}

// Garmin Coach's workouts for a day (marts.fct_coach_workouts), shown beside Claude's plan.
// A Coach rest day comes as a workout without a name (training effect INVALID): not shown.
const coachOn = date => (lastD?.coach || []).filter(c => String(c.d).slice(0, 10) === date && !c.rest && c.name);
// Garmin Coach's column: the workout, its duration, pace and effect, and done or missed once past.
function coachCell(date, past) {
  const items = coachOn(date);
  // Garmin shares one week at a time: before the first stored week, what Coach planned is unknown.
  const known = (lastD?.coach || []).map(c => String(c.d).slice(0, 10)).sort();
  if (!items.length) return `<p class="cap">${!known.length ? 'No Garmin Coach plan' : date < known[0] ? '–' : 'Rest'}</p>`;
  return items.map(c => {
    const done = /COMPLETE/.test(c.status || '') && !/NOT/.test(c.status || '');
    const parts = [num(c.min) && c.min > 0 ? `${Math.round(c.min)} min` : '', c.description].filter(Boolean).map(esc);
    const state = done ? ' <span class="pill good">done</span>' : past ? ' <span class="pill warn">missed</span>' : '';
    return `<h4>${esc(c.name)}${state}</h4><p>${parts.join(' · ')}</p>${c.effect ? `<p class="cap">${esc(lower(c.effect))}</p>` : ''}`;
  }).join('');
}

// Claude's plan: the session on a day of the plan (null for rest), eased for an open knee injury
// (swim.js), with today's swap when recovery is low.
function plannedOn(plan, ctx, date) {
  const { G, sig } = ctx, day = t(date), today = iso(new Date(sig.x1));
  const wk = plan.weeks.find(x => { const k = Math.round((day - x.start) / DAY); return k >= 0 && k < 7; });
  const s = rehabSession(wk ? weeklyRow(weekSessions(plan, wk, G), Math.round((day - wk.start) / DAY), wk) : null, date, plan);
  if (s && date === today && sig.recovery === 'crit' && !['easy', 'long', 'race', 'shakeout'].includes(s.kind)) return { ...s, kind: 'easy', title: 'Easy run (swapped)', steps: [STEP.run(Math.round(s.km), plan.paces.easy)], detail: `Recovery is low today: ${Math.round(s.km)} km easy instead of ${s.title.toLowerCase()}; do the session later in the week if you feel fresh` };
  return s ? { ...s, km: s.kind === 'race' ? plan.race.km : s.km } : null;
}

function renderPlan(ctx) {
  planCtx = ctx;
  const plan = buildPlan(ctx);
  if (!plan) { $('plan').innerHTML = '<p class="cap">Needs a half marathon prediction from the watch to set training paces.</p>'; return; }
  const { weeks } = plan, { G, sig } = ctx;
  planWeek = Math.min(planWeek, weeks.length - 1);
  const maxKm = Math.max(...weeks.map(w => w.km));
  const head = plan.hasRace
    ? `${weeks.length} week${weeks.length === 1 ? '' : 's'} to ${esc(G.name)} on ${fmtDate(G.date)}, from about ${Math.round(plan.baseKm)} km a week now.`
    : `No race set: an 8-week build toward a ${plan.race.label.toLowerCase()}, from about ${Math.round(plan.baseKm)} km a week now. Set your race above to plan to race day.`;
  const strip = weeks.map(w => `<button type="button" class="pw${w.i === planWeek ? ' on' : ''}" data-w="${w.i}" aria-pressed="${w.i === planWeek}">` +
    `<span class="bar"><i style="height:${Math.max(8, w.km / maxKm * 100).toFixed(0)}%"></i></span><b>W${w.i + 1}</b><span>${fmtDate(iso(new Date(w.start)))}</span><span>${w.phase === 'race' ? 'race' : w.down ? 'lighter' : w.phase}</span><span>${Math.round(w.km)} km</span></button>`).join('');

  const w = weeks[planWeek], sessions = weekSessions(plan, w, G), today = iso(new Date(sig.x1));
  const planDay = date => plannedOn(plan, ctx, date);
  logPlan(plan, ctx);
  const ws = new Date(w.start), dates = DOW.map((_, d) => iso(new Date(ws.getFullYear(), ws.getMonth(), ws.getDate() + d)));
  let rows = '<div class="prow phdr" aria-hidden="true"><span>Day</span><span>Claude\'s plan</span><span>Garmin Coach</span></div>', rests = 0;
  for (let d = 0; d < 7; d++) {
    const date = dates[d], past = date < today;
    const done = sig.runs.filter(r => r.activity_date.slice(0, 10) === date);
    const when = `<div class="pd"><b>${DOW[d]}</b><span>${fmtDate(date)}</span>${date === today ? '<span class="pill good">today</span>' : ''}</div>`;
    if (past) {
      // The plan starts now: past days show what was actually run.
      const g = gymOn(date);
      rows += `<div class="prow past">${when}<div><h4>${done.length ? 'Done' : 'No run'}</h4><p>${done.map(r => `${esc(r.activity_name)}: ${r.km.toFixed(1)} km${num(r.pace) ? ` at ${pace(r.pace)} /km` : ''}`).join('; ')}</p>${g || swimOn(date) ? `<p class="cap">${[g && GYM_KINDS[g].label, swimOn(date) && SWIM_KINDS[swimOn(date)].label].filter(Boolean).join(' · ')}</p>` : ''}</div><div>${coachCell(date, true)}</div></div>`;
      continue;
    }
    const sess = planDay(date), g = gymOn(date), sw = swimOn(date);
    // A day without a run but with a gym session or swim is a training day, not a rest day.
    const page = sess
      ? `<h4>${esc(sess.title)} <span class="km">${sess.kind === 'race' ? plan.race.label : sess.kind === 'swim' ? `${SWIM_KINDS[sess.swim].min} min` : `${Math.round(sess.km)} km`}</span></h4><p>${esc(sess.detail)}</p><p class="why"><b>Why:</b> ${esc(sessionWhy(sess, plan, w, ctx, date))}</p>`
      : g || sw ? '' : kneeOn(date)
        ? `<h4>No run: knee strength</h4><p>${esc(KNEE_STRENGTH)}</p><p class="why"><b>Why:</b> Strong hips and thighs steer the kneecap and take load off it: the core of getting rid of runner's knee, together with patience.</p>`
        : `<h4>Rest</h4><p>Off, or 20–30 min of easy cycling or mobility.</p><p class="why"><b>Why:</b> ${esc(restWhy(rests++, ctx))}</p>`;
    const gymPart = gymCell(date, sess, planDay(shiftIso(date, 1))), swimPart = swimCell(date, sess);
    rows += `<div class="prow ${sess ? sess.kind : g ? 'gym' : sw ? 'swim' : 'rest'}">${when}<div>${page}${gymPart}${swimPart}</div><div>${coachCell(date, false)}</div></div>`;
  }
  // The week's planned km as shown: knee rehab eases the days from today on.
  // The long run as planned, unless knee rehab turned it into a short easy run this week.
  const longKm = dates.some(date => date >= today && kneeOn(date)) ? 0 : w.long;
  const total = dates.reduce((s, date, d) => { const x = date < today ? sessions.get(d) : planDay(date); return s + (x && x.kind !== 'race' ? x.km : 0); }, 0);
  // The level, and a word when the target asks more than the level gives.
  const gap = plan.raceS && plan.predS ? (plan.predS - plan.raceS) / plan.predS * 100 : 0;
  const levelHint = plan.lv !== LEVELS.ambitious && gap > 3
    ? ` Your target is ${gap.toFixed(0)}% faster than Garmin's prediction; the Ambitious level trains for a gap like that.` : '';
  const levelLine = `<p class="cap"><b>${plan.lv.label} level:</b> ${plan.lv.note}. Change it with your race goal above.${levelHint}</p>`;
  const gc = (lastD?.coach || []).find(c => c.plan_name);
  const coachHead = gc ? `<p class="cap">Garmin Coach: ${esc(gc.plan_name)}${gc.plan_end_date ? `, to ${fmtDate(String(gc.plan_end_date))} ${String(gc.plan_end_date).slice(0, 4)}` : ''}. Garmin only shares the current week of it.</p>` : '';
  $('plan').innerHTML = `<p>${head}</p>${levelLine}${potentialPlanLine(ctx)}${coachHead}${garminLine(plan, ctx, dates)}${kneeLine(dates)}${gymLine(dates)}${swimLine(dates)}<div class="pstrip" role="group" aria-label="Weeks">${strip}</div>` +
    `<div class="pweek"><div class="phead"><h3>Week ${w.i + 1} · ${w.phase === 'race' ? 'Race week' : w.down ? 'Lighter week' : w.phase[0].toUpperCase() + w.phase.slice(1)}</h3><span class="tot">${Math.round(total)} km${longKm ? ` · long run ${Math.round(longKm)} km` : ''}</span></div>` +
    `<p class="note">${w.down ? 'A lighter week: every fourth week drops about 25% so the three before it can sink in. ' : ''}${w.phase === 'base' && plan.lv.baseQuality ? 'Base, at the Ambitious level: easy volume, strides, and one threshold session a week from the start.' : PHASE_NOTE[w.phase]}</p>${rows}</div>`;
  for (const b of $('plan').querySelectorAll('.pw')) b.onclick = () => { planWeek = +b.dataset.w; renderPlan(ctx); };
  bindGym($('plan'), dates);
  bindSwim($('plan'), dates);
  bindGarmin(plan, ctx, dates);
  const recalc = $('plan-recalc');
  if (recalc) recalc.onclick = recalcFromPotential;
  renderPotential(lastD, ctx);
}
