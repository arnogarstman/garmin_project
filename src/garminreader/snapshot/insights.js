// Insights tab: the visuals with the most coaching value, each with one sentence on what it shows.
// Training load against the safe band (injury risk), intensity per week against the 80% easy norm,
// aerobic efficiency on easy runs (is the engine improving), what a good night does for readiness,
// and the last 12 weeks of runs. renderPage() calls renderInsights().

const INSIGHT_WEEKS = 12;

function renderInsights(D, { x1, sig }) {
  renderLoadRatio(D, x1);
  renderIntensity(sig, x1);
  renderEfficiency(sig, x1);
  renderSleepEffect(D);
  renderRunGrid(sig);
}

// Acute (7-day) against chronic (28-day) load as a ratio, with 0.8 to 1.3 as the safe band:
// above 1.5 the load rose faster than the body adapts, the classic set-up for an injury.
function renderLoadRatio(D, x1) {
  const pts = (D.daily || []).filter(r => t(r.d) > x1 - 26 * 7 * DAY && num(r.acwr)).map(r => [t(r.d), r.acwr]);
  if (pts.length < 2) { empty('ch-ratio', 'No training load data yet.'); $('cap-ratio').textContent = ''; return; }
  const ys = pts.map(p => p[1]), ticks = niceTicks(Math.min(0.5, ...ys), Math.max(1.6, ...ys), 4), top = ticks[ticks.length - 1];
  const f = frame({ x0: pts[0][0], x1, yTicks: ticks, fmtY: v => v.toFixed(1) });
  const band = (lo, hi, c) => `<rect x="${f.L}" y="${f.Y(hi)}" width="${f.W - f.L - f.R}" height="${f.Y(lo) - f.Y(hi)}" fill="color-mix(in srgb, ${css(c)} 14%, transparent)"/>`;
  const now = pts[pts.length - 1][1];
  $('ch-ratio').innerHTML = f.s + band(0.8, 1.3, 'good') + band(1.5, top, 'crit') + eventMarks(f, chartEvents(D, pts[0][0], x1, { races: false })) +
    `<path d="${path(pts, f.X, f.Y)}" fill="none" stroke="${css('c5')}" stroke-width="2"/>` + endDot(pts[pts.length - 1], f.X, f.Y, css('c5'), now.toFixed(2)) + '</svg>';
  $('cap-ratio').textContent = `Your load ratio is ${now.toFixed(2)}. ` + (now > 1.5 ? 'Well above what the body has adapted to: hold the volume this week, injuries start here.'
    : now > 1.3 ? 'Building fast: fine for a week, then take it lighter.' : now >= 0.8 ? 'In the green band: load is rising at a pace the body absorbs.'
      : 'Below the band: you are doing less than you are used to, which is fine in a recovery week.');
}

// Running minutes per week in heart rate zones 1-2, 3 and 4-5, with the easy share on top.
function renderIntensity(sig, x1) {
  // Noon of each week's Monday, back to that Monday's midnight, so a DST change does not shift a week.
  const weeks = Array.from({ length: INSIGHT_WEEKS }, (_, i) => sig.weekStart(iso(new Date(sig.thisWeek - (INSIGHT_WEEKS - 1 - i) * 7 * DAY + DAY / 2))));
  const bars = weeks.map(w => {
    const rs = sig.runs.filter(r => sig.weekStart(r.activity_date) === w), z = k => rs.reduce((s, r) => s + (num(r[k]) ? r[k] : 0), 0);
    return { w, easy: z('z1') + z('z2'), mod: z('z3'), hard: z('z4') + z('z5') };
  });
  const top = Math.max(60, ...bars.map(b => b.easy + b.mod + b.hard));
  const W = 520, H = 210, L = 40, R = 8, T = 22, B = 24, iw = W - L - R, ih = H - T - B, slot = iw / bars.length, bw = Math.min(28, slot * 0.6);
  const ticks = niceTicks(0, top, 3), Y = v => T + ih - v / ticks[ticks.length - 1] * ih;
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Running minutes per week by intensity">`;
  for (const v of ticks) s += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="${css('grid')}"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text>`;
  bars.forEach((b, i) => {
    const x = L + i * slot + (slot - bw) / 2, tot = b.easy + b.mod + b.hard;
    let y = Y(0);
    for (const [v, c] of [[b.easy, 'c2'], [b.mod, 'c3'], [b.hard, 'c6']]) { const h = Y(0) - Y(v); if (h > 0) s += `<rect x="${x}" y="${y - h}" width="${bw}" height="${h}" fill="${css(c)}"/>`; y -= h; }
    if (tot > 0) s += `<text x="${x + bw / 2}" y="${y - 5}" text-anchor="middle" style="fill:${css((b.easy / tot) >= 0.75 ? 'ink2' : 'warn')}">${Math.round(b.easy / tot * 100)}%</text>`;
    s += `<rect class="mark" x="${L + i * slot}" y="${T}" width="${slot}" height="${ih}" fill="transparent" tabindex="0"${tipAttr(`${Math.round(tot)} min`, `Week of ${fmtDate(iso(new Date(b.w)))} · easy ${Math.round(b.easy)}, moderate ${Math.round(b.mod)}, hard ${Math.round(b.hard)} min`)}/>`;
    if (i % 2 === 0) s += `<text x="${L + i * slot + slot / 2}" y="${H - 6}" text-anchor="middle">${fmtDate(iso(new Date(b.w)))}</text>`;
  });
  $('ch-intensity').innerHTML = s + '</svg>';
  const share = sig.easyShare;
  $('cap-intensity').textContent = !num(share) ? 'Needs heart rate data from your runs.'
    : share >= 75 ? `${Math.round(share)}% of the last 4 weeks was easy: close to the 80% that endurance training is built on.`
      : `Only ${Math.round(share)}% of the last 4 weeks was easy, ${Math.round(sig.zone3Share)}% in zone 3. Slow the easy runs down so they stay in zones 1 and 2; the percentage above each bar is that week's easy share.`;
}

// Metres per heartbeat on the easier half of the runs, as a rolling median of five runs: the same
// heartbeat carrying you further means aerobic fitness is growing.
function renderEfficiency(sig, x1) {
  const pts = sig.runs.filter(r => num(r.avg_hr) && num(r.pace) && r.pace > 0 && num(r.min) && r.min >= 20);
  const cut = median(pts.map(r => r.avg_hr));
  const easy = pts.filter(r => r.avg_hr <= cut).map(r => [t(r.activity_date), 1000 / r.pace / r.avg_hr]);
  const smooth = easy.map((p, i) => [p[0], median(easy.slice(Math.max(0, i - 4), i + 1).map(q => q[1]))]);
  lineChart('ch-efficiency', smooth, { fmt: (v, axis) => axis ? v.toFixed(2) : `${v.toFixed(2)} m per beat`, label: 'Metres per heartbeat, easy runs', color: 'c2', W: 520, H: 210 });
  const chg = sig.efficiency;
  $('cap-efficiency').textContent = !num(chg) ? 'Needs at least four easy runs of 20 minutes or more.'
    : chg >= 2 ? `Up ${chg.toFixed(0)}%: your easy pace costs fewer heartbeats than before. The easy kilometres are working.`
      : chg > -2 ? 'Flat: no clear change yet. Weeks of consistent easy running are what move this.'
        : `Down ${Math.abs(chg).toFixed(0)}%: easy runs cost more heartbeats. Heat, fatigue or illness do that; check your recovery before adding load.`;
}

// Readiness the morning after your best-slept third of nights against the worst third.
function renderSleepEffect(D) {
  const pairs = (D.daily || []).filter(r => num(r.sleep) && num(r.ready)).map(r => [r.sleep, r.ready]).sort((a, b) => a[0] - b[0]);
  if (pairs.length < 21) { $('ch-sleep').innerHTML = '<p class="cap">Needs three weeks of sleep scores and readiness.</p>'; $('cap-sleep').textContent = ''; return; }
  const n = Math.floor(pairs.length / 3), avg = a => a.reduce((s, p) => s + p[1], 0) / a.length;
  const hi = pairs.slice(-n), lo = pairs.slice(0, n), mid = pairs.slice(n, -n);
  const rows = [[`Best nights (sleep ${hi[0][0]}+)`, avg(hi), 'c2'], ['Middle nights', avg(mid), 'c1'], [`Worst nights (sleep ${lo[lo.length - 1][0]} or less)`, avg(lo), 'c6']];
  $('ch-sleep').innerHTML = `<div class="hbars">${rows.map(([name, v, c]) => `<div class="hbar"><span class="n" style="text-transform:none">${name}</span><span class="track"><i style="width:${v.toFixed(0)}%;background:${css(c)}"></i></span><span class="v">${v.toFixed(0)}</span></div>`).join('')}</div>`;
  const gain = avg(hi) - avg(lo);
  $('cap-sleep').textContent = `After your best nights your readiness is ${gain.toFixed(0)} points higher than after your worst. ` +
    (gain >= 10 ? 'Sleep is one of your biggest levers: protect it before hard sessions.' : 'Your readiness moves more with training load than with sleep.');
}


// The last 12 weeks of runs, one row per week (Monday first): a dot sized by distance on each run day,
// the week's kilometres at the end of the row. Shows rhythm, rest days and gaps at a glance.
function renderRunGrid(sig) {
  const byDay = new Map();
  for (const r of sig.runs) byDay.set(r.activity_date.slice(0, 10), (byDay.get(r.activity_date.slice(0, 10)) || 0) + r.km);
  const today = iso(new Date()), maxKm = Math.max(10, ...byDay.values());
  const weeks = Array.from({ length: INSIGHT_WEEKS }, (_, i) => new Date(sig.thisWeek - (INSIGHT_WEEKS - 1 - i) * 7 * DAY + DAY / 2));
  let h = '<div class="rgrid"><span></span>' + ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<span class="dow">${d}</span>`).join('') + '<span class="dow">km</span>';
  for (const w of weeks) {
    let km = 0, cells = '';
    for (let k = 0; k < 7; k++) {
      const d = iso(new Date(w.getFullYear(), w.getMonth(), w.getDate() + k)), v = byDay.get(d);
      if (v) km += v;
      const size = v ? Math.round(8 + 22 * Math.sqrt(v / maxKm)) : 0;
      cells += `<span class="rcell${d === today ? ' now' : ''}${d > today ? ' future' : ''}"${v ? tipAttr(`${v.toFixed(1)} km`, fmtDate(d)) + ' tabindex="0"' : ''}>${v ? `<i style="width:${size}px;height:${size}px"></i>` : ''}</span>`;
    }
    h += `<span class="rwk">${fmtDate(iso(w))}</span>${cells}<span class="rkm">${km ? km.toFixed(0) : ''}</span>`;
  }
  $('rungrid').innerHTML = h + '</div>';
}
