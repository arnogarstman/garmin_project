// Chart helpers shared by the tabs: small formatters, one hover tooltip for the whole page, a line
// chart with a crosshair (lineChart) and the redraw when the window crosses the phone width.
const isRun = type => /run/i.test(type || '');
const sumBy = (rows, k) => rows.reduce((s, r) => s + (num(r[k]) ? r[k] : 0), 0);
const dayIso = d => d.slice(0, 10);
const mondayOf = date => new Date(date.getFullYear(), date.getMonth(), date.getDate() - (date.getDay() + 6) % 7);
const pct = (a, b) => num(a) && num(b) && b ? (a / b - 1) * 100 : null;
// Drawing width of the full-width charts: narrower on a phone, so their text stays readable.
const wideW = () => innerWidth < 700 ? 520 : 1000;
const tipAttr = (value, label) => ` data-tv="${esc(value)}" data-tl="${esc(label)}"`;

// One tooltip for the whole page: value strong, label after, both as text (never as HTML).
const histTip = (() => {
  const el = document.createElement('div');
  el.className = 'tip';
  el.setAttribute('role', 'tooltip');
  el.hidden = true;
  el.append(document.createElement('b'), document.createElement('span'));
  document.body.append(el);
  return el;
})();
function showTip(mark, x, y) {
  histTip.firstChild.textContent = mark.dataset.tv;
  histTip.lastChild.textContent = mark.dataset.tl || '';
  histTip.hidden = false;
  const w = histTip.offsetWidth, h = histTip.offsetHeight;
  histTip.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, x - w / 2))}px`;
  histTip.style.top = `${y - h - 12 < 8 ? y + 16 : y - h - 12}px`;
}
function bindTips(root) {
  root.addEventListener('pointermove', e => {
    const m = e.target.closest('[data-tv]');
    if (m && root.contains(m)) showTip(m, e.clientX, e.clientY); else histTip.hidden = true;
  });
  root.addEventListener('pointerleave', () => { histTip.hidden = true; });
  root.addEventListener('focusin', e => {
    const m = e.target.closest('[data-tv]');
    if (m) { const r = m.getBoundingClientRect(); showTip(m, r.left + r.width / 2, r.top); }
  });
  root.addEventListener('focusout', () => { histTip.hidden = true; });
}

// A line chart with a crosshair: the pointer snaps to the nearest point and shows its value, and
// the events (events.js) near it. `events` are drawn under the line.
function lineChart(id, pts, { fmt, label, color = 'c1', W = 360, H = 190, events = [], target = null }) {
  const el = $(id), P = pts.filter(p => num(p[1]));
  if (P.length < 2) { el.innerHTML = '<p class="cap">Not enough readings in this period.</p>'; return; }
  // A target (a number) is a dashed reference line, inside the scale.
  const ys = [...P.map(p => p[1]), ...(num(target) ? [target] : [])], lo = Math.min(...ys), hi = Math.max(...ys), pad = (hi - lo) * 0.15 || 1;
  const f = frame({ x0: P[0][0], x1: P[P.length - 1][0], yTicks: niceTicks(lo - pad, hi + pad, 3), fmtY: v => fmt(v, true), W, H });
  const last = P[P.length - 1];
  el.innerHTML = f.s + eventMarks(f, events) + (num(target) ? `<line x1="${f.L}" x2="${f.W - f.R}" y1="${f.Y(target)}" y2="${f.Y(target)}" stroke="${css('good')}" stroke-width="1.5" stroke-dasharray="6 4"/><text x="${f.W - f.R}" y="${f.Y(target) - 5}" text-anchor="end" style="fill:${css('good')}">aim</text>` : '') + `<path d="${path(P, f.X, f.Y)}" fill="none" stroke="${css(color)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>` +
    `<circle cx="${f.X(last[0])}" cy="${f.Y(last[1])}" r="4" fill="${css(color)}" stroke="${css('bg')}" stroke-width="2"/>` +
    `<text x="${f.X(last[0]) - 8}" y="${f.Y(last[1]) - 10}" text-anchor="end" style="fill:${css('ink')};font-weight:500;paint-order:stroke;stroke:${css('bg')};stroke-width:4px;stroke-linejoin:round">${fmt(last[1])}</text>` +
    `<line class="xh" y1="${f.T}" y2="${f.T + f.ih}" stroke="${css('muted')}" stroke-width="1" visibility="hidden"/>` +
    `<circle class="xd" r="4" fill="${css(color)}" stroke="${css('bg')}" stroke-width="2" visibility="hidden"/>` +
    `<rect class="hit" x="${f.L}" y="${f.T}" width="${f.W - f.L - f.R}" height="${f.ih}" fill="transparent" tabindex="0" aria-label="${esc(label)}: ${P.length} readings, latest ${fmt(last[1])}"/></svg>`;
  const svg = el.querySelector('svg'), xh = svg.querySelector('.xh'), xd = svg.querySelector('.xd'), hit = svg.querySelector('.hit');
  const at = clientX => {
    const r = svg.getBoundingClientRect(), x = (clientX - r.left) / r.width * f.W;
    let best = P[0];
    for (const p of P) if (Math.abs(f.X(p[0]) - x) < Math.abs(f.X(best[0]) - x)) best = p;
    return best;
  };
  const show = (p, clientY) => {
    const px = f.X(p[0]), py = f.Y(p[1]), r = svg.getBoundingClientRect();
    xh.setAttribute('x1', px); xh.setAttribute('x2', px); xd.setAttribute('cx', px); xd.setAttribute('cy', py);
    xh.setAttribute('visibility', 'visible'); xd.setAttribute('visibility', 'visible');
    const near = eventsNear(p[0], 4);
    hit.dataset.tv = fmt(p[1]); hit.dataset.tl = `${label} · ${fmtDate(iso(new Date(p[0])))}${near.length ? ` · ${near.join('; ')}` : ''}`;
    showTip(hit, r.left + px / f.W * r.width, clientY ?? r.top + py / H * r.height);
  };
  const hide = () => { xh.setAttribute('visibility', 'hidden'); xd.setAttribute('visibility', 'hidden'); histTip.hidden = true; };
  hit.addEventListener('pointermove', e => { e.stopPropagation(); show(at(e.clientX), e.clientY); });
  hit.addEventListener('pointerleave', hide);
  hit.addEventListener('focus', () => show(last));
  hit.addEventListener('blur', hide);
  hit.addEventListener('keydown', e => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const i = Math.max(0, Math.min(P.length - 1, P.findIndex(p => p[0] === Number(hit.dataset.at ?? last[0])) + step));
    hit.dataset.at = P[i][0];
    show(P[i]);
  });
}

// Tooltips on every panel that draws charts.
for (const id of ['panel-today', 'panel-plan', 'panel-progress', 'panel-insights', 'panel-nutrition']) bindTips($(id));
// Redraw when the window crosses the phone width, so the wide charts switch drawing width.
{
  let narrow = innerWidth < 700;
  addEventListener('resize', () => { if ((innerWidth < 700) !== narrow) { narrow = !narrow; rerender(); } });
}
