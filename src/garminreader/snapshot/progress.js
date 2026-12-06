// Progress tab: five core metrics, one chart each, every one with its target and one sentence on
// what it means. Weekly running volume, the race prediction with its projection to race day,
// recovery (HRV and resting heart rate), cadence (the form figure that matters most for the knee)
// and weight against the goal. renderPage() calls renderProgress() with the race projection.

function renderProgress(D, { x0, x1, G, R, targetS, projection }) {
  // Prediction for the race distance (half marathon without a race): the weekly Garmin prediction up
  // to today, then the projection to race day interpolated week by week, with the target line.
  {
    const C = R || RACES.half, cpace = v => `${pace(v / 60 / C.km)} /km`;
    const raceRe = { '5k': /(^|[^0-9])5\s?k/i, '10k': /10\s?k/i, half: /half/i, marathon: /^(?!.*half).*marathon/i }[R ? G.distance : 'half'];
    $('pred-title').textContent = `2 · ${C.label} prediction`;
    const P = D.pred.map(r => [t(r.d), r[C.pred]]).filter(p => num(p[1]));
    const races = D.races.filter(r => raceRe.test(r.race_distance || ''));
    const pr = R && projection && projection.daysOut !== null && projection.daysOut > 0 ? projection : null;
    // The latest prediction (today) closes the weekly series.
    if (pr && P.length && x1 > P[P.length - 1][0]) P.push([x1, pr.now]);
    const ahead = pr ? Array.from({ length: Math.floor(pr.daysOut / 7) }, (_, k) => [x1 + (k + 1) * 7 * DAY, pr.now + pr.slope * (k + 1) * 7]).concat([[pr.raceT, pr.proj]]) : [];
    $('lg-proj').hidden = !pr;
    $('lg-target').hidden = !(R && targetS);
    if (P.length < 2) empty('ch-pred', 'No race predictions in the warehouse yet.');
    else {
      const tgt = R ? targetS : null;
      const ys = [...P.map(p => p[1]), ...ahead.map(p => p[1]), ...races.map(r => r.finish_time_s), ...(tgt ? [tgt] : [])];
      const unit = C.km >= HM_KM ? 300 : 60;
      const a = Math.floor((Math.min(...ys) - unit / 5) / unit) * unit, b = Math.ceil((Math.max(...ys) + unit / 5) / unit) * unit;
      const step = (b - a) / unit > 8 ? unit * 2 : unit, ticks = [];
      for (let v = a; v <= b; v += step) ticks.push(v);
      const xEnd = pr ? Math.max(x1, pr.raceT) : x1;
      const f = frame({ x0: Math.min(x0, P[0][0]), x1: xEnd, yTicks: ticks, fmtY: v => hms(v).replace(/:00$/, '') });
      let s = f.s;
      s += eventMarks(f, chartEvents(D, Math.min(x0, P[0][0]), x1, { races: false }));
      if (tgt) s += `<line x1="${f.L}" x2="${f.W - f.R}" y1="${f.Y(tgt)}" y2="${f.Y(tgt)}" stroke="${css('c6')}" stroke-dasharray="5 4" stroke-width="1.5"/>`;
      if (pr) {
        // Today and race day markers, then the dashed projection with a dot per week.
        s += `<line x1="${f.X(x1)}" x2="${f.X(x1)}" y1="${f.T}" y2="${f.T + f.ih}" stroke="${css('grid')}" stroke-width="1.5"/><text x="${f.X(x1) + 4}" y="${f.T + 10}">today</text>`;
        s += `<line x1="${f.X(pr.raceT)}" x2="${f.X(pr.raceT)}" y1="${f.T}" y2="${f.T + f.ih}" stroke="${css('c3')}" stroke-width="1.5"/><text x="${f.X(pr.raceT) - 4}" y="${f.T + 10}" text-anchor="end" style="fill:${css('ink2')}">race day</text>`;
        s += `<path d="${path([[x1, pr.now], ...ahead], f.X, f.Y)}" fill="none" stroke="${css('c1')}" stroke-width="2" stroke-dasharray="6 4"/>`;
        for (const [x, y] of ahead.slice(0, -1)) s += `<circle cx="${f.X(x)}" cy="${f.Y(y)}" r="3" fill="${css('bg')}" stroke="${css('c1')}" stroke-width="1.5"><title>Week of ${fmtDate(iso(new Date(x)))}: projected ${hms(y)} (${cpace(y)})</title></circle>`;
      }
      s += `<path d="${path(P, f.X, f.Y)}" fill="none" stroke="${css('c1')}" stroke-width="2.2"/>`;
      for (const r of races) if (t(r.race_date) >= x0) s += `<circle cx="${f.X(t(r.race_date))}" cy="${f.Y(r.finish_time_s)}" r="5" fill="${css('c3')}" stroke="${css('bg')}" stroke-width="2"><title>${esc(r.activity_name)} ${fmtDate(r.race_date)}: ${hms(r.finish_time_s)} (${cpace(r.finish_time_s)})</title></circle>`;
      const last = P[P.length - 1];
      s += pr ? `<circle cx="${f.X(last[0])}" cy="${f.Y(last[1])}" r="3.5" fill="${css('c1')}"><title>Today: ${hms(last[1])} (${cpace(last[1])})</title></circle>` : endDot(last, f.X, f.Y, css('c1'), `${hms(last[1])} · ${cpace(last[1])}`, 16);
      if (pr) s += `<circle cx="${f.X(pr.raceT)}" cy="${f.Y(pr.proj)}" r="5" fill="${css('c1')}" stroke="${css('bg')}" stroke-width="2"><title>Race day ${fmtDate(G.date)}: projected ${hms(pr.proj)} (${cpace(pr.proj)})</title></circle>` +
        `<text x="${f.X(pr.raceT) - 8}" y="${f.Y(pr.proj) + 18}" text-anchor="end" style="fill:${css('c1')};font-weight:500">${hms(pr.proj)} · ${cpace(pr.proj)}</text>`;
      $('ch-pred').innerHTML = s + '</svg>';
      const first = P[0];
      const parts = [`Prediction moved ${hms(Math.abs(first[1] - last[1]))} ${last[1] <= first[1] ? 'faster' : 'slower'} since ${fmtDate(iso(new Date(first[0])))}, from an average pace of ${cpace(first[1])} to ${cpace(last[1])}`];
      if (tgt) parts.push(`it sits ${hms(Math.abs(last[1] - tgt))} ${last[1] > tgt ? 'above' : 'below'} the target (${cpace(tgt)})`);
      let cap = parts.join(' and ') + '.';
      if (pr) cap += ` Projected ${hms(pr.proj)} (${cpace(pr.proj)}) on race day, ${fmtDate(G.date)}: the trend of the last 8 weeks carried forward, capped at 0.3% a week; hover the dots for each week.`;
      if (races.length) cap += ' Race times: ' + races.map(r => `${hms(r.finish_time_s)} (${cpace(r.finish_time_s)}) on ${fmtDate(r.race_date)}`).join(', ') + '.';
      $('cap-pred').textContent = cap;
    }
  }

  // Weekly running volume
  {
    const Wk = D.weekly.filter(r => t(r.wk) >= x0 - 6 * DAY);
    if (!Wk.length) empty('ch-km', 'No activities in this period.');
    else {
      const last = Wk[Wk.length - 1], partial = t(last.wk) + 7 * DAY > x1 + DAY;
      const full = partial ? Wk.slice(0, -1) : Wk;
      const f = frame({ x0: t(Wk[0].wk), x1: t(last.wk) + 7 * DAY, yTicks: niceTicks(0, Math.max(...Wk.map(r => r.run_km), 1), 4), fmtY: v => v });
      const bw = Math.max((f.X(t(Wk[0].wk) + 7 * DAY) - f.X(t(Wk[0].wk))) * 0.72, 1);
      let s = f.s + eventMarks(f, chartEvents(D, t(Wk[0].wk), t(last.wk) + 7 * DAY));
      for (const r of Wk) { const x = f.X(t(r.wk)), y = f.Y(r.run_km); s += `<rect x="${x + 1}" y="${y}" width="${bw}" height="${f.Y(0) - y}" fill="${css('c1')}" opacity="${partial && r === last ? 0.4 : 0.85}" rx="1.5"><title>Week of ${fmtDate(r.wk)}: ${r.run_km} km</title></rect>`; }
      const m = full.map((r, i) => [t(r.wk) + 3.5 * DAY, rolling(full, i, 4, 'run_km')]);
      $('ch-km').innerHTML = s + `<path d="${path(m, f.X, f.Y)}" fill="none" stroke="${css('ink2')}" stroke-width="1.6"/></svg>`;
      const ran = (D.history || []).filter(r => isRun(r.type) && t(r.activity_date) >= x0), run = { n: ran.length, km: sumBy(ran, 'km') };
      const latest = lastValid(m);
      $('cap-km').textContent = [run && `${run.n} runs, ${Math.round(run.km).toLocaleString('en')} km in this period.`, latest && `Recent 4-week average ${latest[1].toFixed(0)} km.`, partial && 'The faded bar is the current, unfinished week.'].filter(Boolean).join(' ');
    }
  }

  renderRecovery(D);
  renderCadence(D);
  renderWeight(D);
}

// Weekly averages of a daily series, as [ms of the week's Thursday, value].
function weeklyMean(rows, key) {
  const m = new Map();
  for (const r of rows) {
    if (!num(r[key])) continue;
    const w = iso(mondayOf(new Date(t(r.d))));
    m.set(w, [...(m.get(w) || []), r[key]]);
  }
  return [...m.entries()].sort().map(([w, v]) => [t(w) + 3 * DAY, v.reduce((s, x) => s + x, 0) / v.length]);
}
// The last four weeks against the four before them: [recent, before], each null when too few.
function lastAgainstBefore(pts) {
  const avg = a => a.length >= 2 ? a.reduce((s, p) => s + p[1], 0) / a.length : null;
  return [avg(pts.slice(-4)), avg(pts.slice(-8, -4))];
}

// Recovery: weekly HRV and resting heart rate. Rising HRV and falling resting HR mean the training
// is being absorbed; the reverse for weeks on end means too much load or too little sleep.
function renderRecovery(D) {
  const days = D.daily || [], hrv = weeklyMean(days, 'hrv'), rhr = weeklyMean(days, 'rhr');
  const ev = pts => pts.length > 1 ? chartEvents(D, pts[0][0], pts[pts.length - 1][0]) : [];
  lineChart('ch-hrv', hrv, { fmt: (v, axis) => axis ? Math.round(v) : `${v.toFixed(0)} ms`, label: 'HRV, weekly average', color: 'c2', events: ev(hrv) });
  lineChart('ch-rhr', rhr, { fmt: (v, axis) => axis ? Math.round(v) : `${v.toFixed(0)} bpm`, label: 'Resting HR, weekly average', color: 'c6', events: ev(rhr) });
  const [h1, h0] = lastAgainstBefore(hrv), [r1, r0] = lastAgainstBefore(rhr);
  if (!num(h1) || !num(h0) || !num(r1) || !num(r0)) { $('cap-recovery').textContent = 'Needs eight weeks of readings to show a trend.'; return; }
  const dh = h1 - h0, dr = r1 - r0, better = (dh > 1) + (dr < -1), worse = (dh < -1) + (dr > 1);
  $('cap-recovery').textContent = `Last 4 weeks against the 4 before: HRV ${dh >= 0 ? '+' : '−'}${Math.abs(dh).toFixed(0)} ms, resting HR ${dr >= 0 ? '+' : '−'}${Math.abs(dr).toFixed(0)} bpm. ` +
    (better > worse ? 'You are absorbing the training well.' : worse > better ? 'Recovery is slipping: watch your sleep, and take a lighter week if it continues.' : 'Stable: training and recovery are in balance.');
}

// Cadence per run, with the target: 5% above your four-week median, within 170 to 180 steps a
// minute. More, shorter steps lower the load on the knee.
function renderCadence(D) {
  const rows = (D.form || []).filter(r => num(r.cadence) && r.cadence > 120), today = iso(new Date());
  const recent = rows.filter(r => r.activity_date.slice(0, 10) >= shiftIso(today, -28)).map(r => r.cadence);
  const cad = median(recent.length ? recent : rows.slice(-5).map(r => r.cadence));
  const aim = num(cad) ? Math.min(180, Math.max(170, Math.round(cad * 1.05))) : 176;
  const pts = rows.map(r => [t(r.activity_date), r.cadence]);
  lineChart('ch-cadence', pts, { fmt: (v, axis) => axis ? Math.round(v) : `${v.toFixed(0)} spm`, label: 'Cadence', color: 'c1', target: aim, W: 520, H: 210 });
  $('cap-cadence').textContent = !num(cad) ? 'No runs with cadence yet.'
    : cad >= aim ? `Your cadence is ${Math.round(cad)} steps a minute: on target. Keep it.`
      : `Your cadence is ${Math.round(cad)} steps a minute; aim for ${aim} on easy runs. Shorter, quicker steps land the foot under you and take load off the knee: set the watch's cadence alert to ${aim}.`;
}

// Weight, weekly average, with the goal from the Nutrition tab as the target line.
function renderWeight(D) {
  const body = (D.body || []).map(r => ({ ...r, d: dayIso(r.d) })), pts = weeklyMean(body, 'weight');
  const goal = typeof weightGoal !== 'undefined' && weightGoal ? weightGoal.target_kg : null;
  lineChart('ch-weight', pts, { fmt: (v, axis) => axis ? v.toFixed(v % 1 ? 1 : 0) : `${v.toFixed(1)} kg`, label: 'Weight, weekly average', color: 'c5', target: goal, W: 520, H: 210 });
  const [w1, w0] = lastAgainstBefore(pts);
  if (!num(w1)) { $('cap-weight').textContent = 'Needs a few weeks of weigh-ins.'; return; }
  const trend = num(w0) ? (w1 - w0) / 4 : null, toGo = num(goal) ? goal - w1 : null;
  $('cap-weight').textContent = `${w1.toFixed(1)} kg over the last 4 weeks${num(trend) ? `, ${trend >= 0 ? '+' : '−'}${Math.abs(trend).toFixed(2)} kg a week` : ''}. ` +
    (!num(goal) ? 'Set a weight goal under Nutrition to see your target here.'
      : Math.abs(toGo) < 0.3 ? 'At your goal.'
        : `${Math.abs(toGo).toFixed(1)} kg to your goal of ${goal.toFixed(1)} kg${num(trend) && Math.sign(trend) === Math.sign(toGo) && Math.abs(trend) > 0.02 ? `: about ${Math.ceil(Math.abs(toGo / trend))} weeks at this pace` : ''}.`);
}
