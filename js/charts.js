// Small charts as own SVG: lines over time, bars with their number, strips of what was up when. Light and dark come from the
// style sheet, every chart has its numbers as a table or as text beside it. All text goes in as text nodes.
import { el, clock, num } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';
let serial = 0;

export function s(tag, attrs, parent) {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) if (attrs[k] != null) n.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(n);
  return n;
}
const fin = function (x) { return typeof x === 'number' && isFinite(x); };

export function compact(v) {
  const a = Math.abs(v);
  if (a >= 1e6) return (Math.round(v / 1e5) / 10) + 'M';
  if (a >= 1e4) return Math.round(v / 1e3) + 'K';
  return num(v, a > 0 && a < 10 && v % 1 ? 1 : 0);
}

// Round numbers for an axis: 0 .. at least max, 3 to 5 steps.
export function ticks(max, count) {
  if (!(max > 0)) return [0, 1];
  const raw = max / (count || 4), p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(function (m) { return m * p; }).find(function (x) { return x >= raw * 0.999; }) || raw;
  const out = [];
  for (let i = 0; i <= 20; i++) { out.push(i * step); if (i * step >= max * 0.999) break; }
  return out;
}

// Redraws when the width changes (and first when it is known).
function fitted(box, draw) {
  let last = -1;
  const go = function () { const w = Math.floor(box.clientWidth); if (w > 40 && Math.abs(w - last) > 1) { last = w; draw(w); } };
  if (typeof ResizeObserver === 'function') new ResizeObserver(go).observe(box); else requestAnimationFrame(go);
}

function swatch(kind, cls) {
  const g = s('svg', { viewBox: '0 0 16 12', 'aria-hidden': 'true', focusable: 'false' });
  if (kind === 'line') s('line', { x1: 1, x2: 15, y1: 6, y2: 6, class: 'line ' + cls }, g);
  else if (kind === 'dot') s('circle', { cx: 8, cy: 6, r: 4, class: 'dot ' + cls }, g);
  else if (kind === 'tick') s('rect', { x: 7, y: 0, width: 2, height: 12, class: cls }, g);
  else s('rect', { x: 0, y: 1, width: 16, height: 10, rx: 3, class: cls }, g);
  return g;
}

// entries: [[kind 'line'|'box'|'dot'|'tick', class, text]]
export function legendOf(entries) {
  const ul = el('ul', { className: 'legend' });
  entries.forEach(function (e) { ul.append(el('li', null, swatch(e[0], e[1]), e[2])); });
  return ul;
}

function place(tip, px, py) {
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.round(px + 14 + w > innerWidth - 8 ? Math.max(8, px - w - 14) : px + 14) + 'px';
  tip.style.top = Math.round(Math.max(8, Math.min(innerHeight - h - 8, py - h - 10 > 8 ? py - h - 10 : py + 20))) + 'px';
}

/**
 * Lines over time with one y axis. o: { title, text (what it shows, one sentence), series:[{name, cls, points:[[t, v]]}],
 *   band:{name, cls, points:[[t, lo, hi]]}|null, windows:[{from, to, label}], windowName, marks:[{t, v, name, label, cls}], dur, max, fmt(v), height }
 */
export function lineChart(o) {
  const id = 'ch' + (++serial), fmt = o.fmt || compact, base = o.height || 220;
  let height = base;
  const series = o.series.map(function (x) {
    return { name: x.name, cls: x.cls, points: (x.points || []).filter(function (p) { return fin(p[0]) && fin(p[1]); }) };
  }).filter(function (x) { return x.points.length > 1; });
  const band = o.band && o.band.points.length > 1 ? o.band : null;
  const fig = el('figure', { className: 'chart' });
  if (!series.length) return fig;
  const dur = o.dur || Math.max.apply(null, series.map(function (x) { return x.points[x.points.length - 1][0]; }));
  let top = o.max || 0;
  if (!o.max) {
    series.forEach(function (x) { x.points.forEach(function (p) { if (p[1] > top) top = p[1]; }); });
    if (band) band.points.forEach(function (p) { if (p[2] > top) top = p[2]; });
  }
  const ys = o.max === 100 ? [0, 25, 50, 75, 100] : ticks(top, 4), yMax = ys[ys.length - 1];
  const windows = o.windows || [], marks = (o.marks || []).filter(function (m) { return fin(m.t) && fin(m.v); });

  if (o.title) fig.append(el('figcaption', { id: id + 't' }, o.title));
  const entries = series.length > 1 || band || windows.length || marks.length ? series.map(function (x) { return ['line', x.cls, x.name]; }) : [];
  if (band) entries.push(['box', 'band ' + band.cls, band.name]);
  if (windows.length) entries.push(['box', 'win', o.windowName || 'Marked times']);
  const seen = new Set();
  marks.forEach(function (m) { if (!seen.has(m.name)) { seen.add(m.name); entries.push(['dot', m.cls, m.name]); } });
  if (entries.length) fig.append(legendOf(entries));

  const plot = el('div', { className: 'plot', tabIndex: 0, role: 'group', ariaLabel: (o.title ? o.title + '. ' : '') + (o.text || '') + ' Left and right arrow keys read the values.' });
  const say = el('div', { className: 'sr', ariaLive: 'polite' }), tip = el('div', { className: 'tip', hidden: true });
  tip.setAttribute('aria-hidden', 'true');
  fig.append(plot, say, tip);
  plot.style.height = height + 'px';

  const L = 46, R = 14, T = 8, B = 22;
  let W = 0, cross = null, dots = [], at = null;
  function X(t) { return L + (W - L - R) * Math.max(0, Math.min(1, t / dur)); }
  function Y(v) { return T + (height - T - B) * (1 - Math.max(0, Math.min(1, v / yMax))); }
  function path(pts) { return 'M' + pts.map(function (p) { return X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1); }).join('L'); }

  function draw(w) {
    W = w; at = null;
    height = Math.round(Math.max(base, Math.min(base * 2, w * 0.22, innerHeight * 0.5)));   // a wider chart is taller too
    plot.style.height = height + 'px';
    const svg = s('svg', { width: W, height: height, viewBox: '0 0 ' + W + ' ' + height, 'aria-hidden': 'true', focusable: 'false' });
    ys.forEach(function (v) {
      s('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: v === 0 ? 'base' : 'grid' }, svg);
      s('text', { x: L - 7, y: Y(v) + 4, class: 'axis', 'text-anchor': 'end' }, svg).textContent = fmt(v);
    });
    const step = [5, 10, 15, 20, 30, 60, 120, 300, 600].find(function (st) { return (W - L - R) * st / dur >= 58; }) || 900;
    for (let t = 0; t <= dur; t += step) {
      s('text', { x: X(t), y: height - 5, class: 'axis', 'text-anchor': t === 0 ? 'start' : X(t) > W - R - 14 ? 'end' : 'middle' }, svg).textContent = clock(t);
    }
    windows.forEach(function (q) { s('rect', { x: X(q.from), y: T, width: Math.max(3, X(q.to) - X(q.from)), height: height - T - B, class: 'win' }, svg); });
    if (band) {
      const up = band.points.map(function (p) { return [p[0], p[2]]; }), down = band.points.map(function (p) { return [p[0], p[1]]; }).reverse();
      s('path', { d: path(up) + 'L' + path(down).slice(1) + 'Z', class: 'band ' + band.cls }, svg);
    }
    series.slice().reverse().forEach(function (x) { s('path', { d: path(x.points), class: 'line ' + x.cls }, svg); });   // the first one lies on top
    marks.forEach(function (m) { s('circle', { cx: X(m.t), cy: Y(m.v), r: 4, class: 'dot ' + m.cls }, svg); });
    cross = s('line', { x1: 0, x2: 0, y1: T, y2: height - B, class: 'cursor', visibility: 'hidden' }, svg);
    dots = series.map(function (x) { return s('circle', { cx: 0, cy: 0, r: 4, class: 'dot ' + x.cls, visibility: 'hidden' }, svg); });
    plot.replaceChildren(svg);
  }

  function hide() {
    tip.hidden = true;
    if (cross) { cross.setAttribute('visibility', 'hidden'); dots.forEach(function (d) { d.setAttribute('visibility', 'hidden'); }); }
  }
  function show(t, pointer, speak) {
    if (!cross) return;
    at = near(series[0].points, t)[0];
    cross.setAttribute('x1', X(at)); cross.setAttribute('x2', X(at)); cross.setAttribute('visibility', 'visible');
    tip.replaceChildren(el('span', null, clock(at)));
    const words = [];
    series.forEach(function (x, i) {
      const p = near(x.points, at), ok = Math.abs(p[0] - at) < Math.max(3, dur / 40);
      dots[i].setAttribute('visibility', ok ? 'visible' : 'hidden');
      if (!ok) return;
      dots[i].setAttribute('cx', X(p[0])); dots[i].setAttribute('cy', Y(p[1]));
      tip.append(el('span', { className: 'read' }, swatch('line', x.cls), el('b', null, fmt(p[1])), ' ' + x.name));
      words.push(x.name + ' ' + fmt(p[1]));
    });
    if (band) {
      const p = near(band.points, at), text = fmt(p[1]) + ' to ' + fmt(p[2]);
      tip.append(el('span', { className: 'read' }, swatch('box', 'band ' + band.cls), el('b', null, text), ' ' + band.name));
      words.push(band.name + ' ' + text);
    }
    windows.forEach(function (q) { if (at >= q.from && at <= q.to && q.label) { tip.append(el('span', null, q.label)); words.push(q.label); } });
    marks.forEach(function (m) { if (Math.abs(X(m.t) - X(at)) < 8 && m.label) { tip.append(el('span', null, m.label)); words.push(m.label); } });
    tip.hidden = false;
    const r = plot.getBoundingClientRect();
    place(tip, pointer ? pointer.x : r.left + X(at), pointer ? pointer.y : r.top + T);
    if (speak) say.textContent = clock(at) + ': ' + words.join(', ') + '.';
  }
  function timeAt(e) { const r = plot.getBoundingClientRect(); return (e.clientX - r.left - L) / Math.max(1, W - L - R) * dur; }
  plot.addEventListener('pointermove', function (e) { if (e.pointerType !== 'touch') show(timeAt(e), { x: e.clientX, y: e.clientY }); });
  plot.addEventListener('pointerleave', function (e) { if (e.pointerType !== 'touch') hide(); });
  plot.addEventListener('click', function (e) { show(timeAt(e), { x: e.clientX, y: e.clientY }); });
  plot.addEventListener('blur', hide);
  plot.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const step = Math.max(1, Math.round(dur / 60));
    if (e.key === 'Escape') { hide(); return; }
    const t = e.key === 'ArrowRight' ? (at == null ? 0 : at + step) : e.key === 'ArrowLeft' ? (at == null ? 0 : at - step) : e.key === 'Home' ? 0 : e.key === 'End' ? dur : null;
    if (t == null) return;
    e.preventDefault();
    show(Math.max(0, Math.min(dur, t)), null, true);
  });
  fitted(plot, draw);
  fig.append(numbers(series, band, marks, windows, dur, fmt));
  return fig;
}

function near(pts, t) {
  let a = 0, b = pts.length - 1;
  while (b - a > 1) { const m = (a + b) >> 1; if (pts[m][0] <= t) a = m; else b = m; }
  return Math.abs(pts[a][0] - t) <= Math.abs(pts[b][0] - t) ? pts[a] : pts[b];
}

// The numbers behind the lines, at most about 30 rows, filled when opened.
function numbers(series, band, marks, windows, dur, fmt) {
  const body = el('tbody'), box = el('details', { className: 'nums' }, el('summary', null, 'The numbers as a table'));
  let filled = false;
  box.addEventListener('toggle', function () {
    if (filled || !box.open) return;
    filled = true;
    const step = [1, 2, 5, 10, 15, 30, 60, 120].find(function (x) { return dur / x <= 30; }) || 300;
    const times = [];
    for (let t = 0; t < dur; t += step) times.push(t);
    times.push(dur);
    times.forEach(function (t) {
      const tr = el('tr', null, el('th', { scope: 'row' }, clock(t)));
      series.forEach(function (x) { const p = near(x.points, t); tr.append(el('td', { className: 'num' }, Math.abs(p[0] - t) <= Math.max(3, step) ? fmt(p[1]) : '-')); });
      if (band) { const p = near(band.points, t); tr.append(el('td', { className: 'num' }, fmt(p[1]) + ' to ' + fmt(p[2]))); }
      body.append(tr);
    });
  });
  const head = el('tr', null, el('th', { scope: 'col' }, 'Time'));
  series.forEach(function (x) { head.append(el('th', { scope: 'col', className: 'num' }, x.name)); });
  if (band) head.append(el('th', { scope: 'col', className: 'num' }, band.name));
  box.append(el('div', { className: 'scroll tall' }, el('table', null, el('thead', null, head), body)));
  const extra = windows.concat(marks).map(function (w) { return w.label; }).filter(Boolean);
  if (extra.length) box.append(el('p', { className: 'hint' }, extra.slice(0, 40).join(' · ')));
  return box;
}

// A thin bar with a share of 0..1 (its number always stands beside it as text).
export function hbar(share, cls) {
  const v = Math.max(0, Math.min(1, fin(share) ? share : 0));
  const svg = s('svg', { class: 'bar', 'aria-hidden': 'true', focusable: 'false' });
  s('rect', { class: 'track', x: 0, y: 0, width: '100%', height: 8, rx: 4 }, svg);
  if (v > 0) s('rect', { class: 'fill ' + (cls || ''), x: 0, y: 0, width: Math.max(1, Math.round(v * 1000) / 10) + '%', height: 8, rx: 4 }, svg);
  return svg;
}

// Rows of one measure: [{ label, value, text, cls, note }]. The number stands at the end of the row.
export function barRows(rows, max) {
  const top = max || rows.reduce(function (a, r) { return Math.max(a, r.value || 0); }, 0) || 1, ul = el('ul', { className: 'bars' });
  rows.forEach(function (r) {
    ul.append(el('li', null, el('span', { className: 'blabel' }, r.label), hbar((r.value || 0) / top, r.cls), el('b', null, r.text),
      r.note ? el('span', { className: 'hint bnote' }, r.note) : null));
  });
  return ul;
}

// Gains and losses from a middle line: [{ label, value, text, note, small }]
export function deltaRows(rows) {
  const top = rows.reduce(function (a, r) { return Math.max(a, Math.abs(r.value || 0)); }, 0) || 1, ul = el('ul', { className: 'bars deltas' });
  const neg = rows.some(function (r) { return r.value < 0; }), zero = neg ? 50 : 0, span = neg ? 50 : 100;
  rows.forEach(function (r) {
    const w = Math.abs(r.value || 0) / top * span, svg = s('svg', { class: 'bar', 'aria-hidden': 'true', focusable: 'false' });
    if (neg) s('line', { x1: zero + '%', x2: zero + '%', y1: 0, y2: 12, class: 'base' }, svg);
    s('rect', { class: 'fill ' + (r.small ? 'faint' : r.value < 0 ? 'loss' : ''), x: (r.value < 0 ? zero - w : zero) + '%', y: 2, width: Math.max(0.5, w) + '%', height: 8, rx: 3 }, svg);
    ul.append(el('li', { className: r.small ? 'small' : null }, el('span', { className: 'blabel' }, r.label), svg, el('b', null, r.text), r.note ? el('span', { className: 'hint bnote' }, r.note) : null));
  });
  return ul;
}

// What was up when: a strip over the whole fight. o: { dur, text, rows:[{ name, cls, intervals:[{start,end}], points:[{t, cls, line}] }] }
export function strips(o) {
  const dur = o.dur, box = el('div', { className: 'strips', role: 'img', ariaLabel: o.text || '' }), H = 16, GAPY = 8, AXIS = 18;
  const names = el('div', { className: 'stripnames' }), plot = el('div', { className: 'stripplot' });
  o.rows.forEach(function (r) { const d = el('div', { title: r.name }, el('span', null, r.name)); d.style.height = H + GAPY + 'px'; names.append(d); });
  box.append(names, plot);
  const height = o.rows.length * (H + GAPY) + AXIS;
  plot.style.height = height + 'px';
  fitted(plot, function (W) {
    const X = function (t) { return 1 + (W - 2) * Math.max(0, Math.min(1, t / dur)); };
    const svg = s('svg', { width: W, height: height, viewBox: '0 0 ' + W + ' ' + height, 'aria-hidden': 'true', focusable: 'false' });
    const step = [1, 2, 5, 10, 15, 30, 60, 120, 300].find(function (st) { return (W - 2) * st / dur >= 54; }) || 600;
    o.rows.forEach(function (r, i) { s('rect', { x: 0, y: i * (H + GAPY) + GAPY / 2, width: W, height: H, rx: 3, class: 'track' }, svg); });
    for (let t = 0; t <= dur; t += step) {
      s('line', { x1: X(t), x2: X(t), y1: 0, y2: height - AXIS + 2, class: 'grid' }, svg);
      const last = X(t) > W - 30;
      s('text', { x: X(t), y: height - 4, class: 'axis', 'text-anchor': t === 0 ? 'start' : last ? 'end' : 'middle' }, svg).textContent = clock(t);
    }
    o.rows.forEach(function (r, i) {
      const y = i * (H + GAPY) + GAPY / 2;
      (r.intervals || []).forEach(function (v) { if (v.end > v.start) s('rect', { x: X(v.start), y: y, width: Math.max(1, X(v.end) - X(v.start) - 1), height: H, rx: 2, class: v.cls || r.cls }, svg); });
      (r.points || []).forEach(function (p) {
        if (p.line) s('rect', { x: X(p.t) - 1, y: y - 2, width: 2, height: H + 4, class: p.cls }, svg);
        else s('circle', { cx: Math.max(5, Math.min(W - 5, X(p.t))), cy: y + H / 2, r: 4.5, class: 'dot ' + p.cls }, svg);
      });
    });
    plot.replaceChildren(svg);
  });
  return box;
}

// A table where the stronger cell is the bigger number (one hue). o: { corner, rows:[text], cols:[text], cells:[[number|null]], fmt, on (column), onCell(r, c) }
export function heatTable(o) {
  let max = 0;
  o.cells.forEach(function (r) { (r || []).forEach(function (v) { if (fin(v) && v > max) max = v; }); });
  // a column is a text, or { name, note, wipe } (a fight: written upwards, so many fit)
  const head = el('tr', null, el('th', { scope: 'col' }, o.corner || ''));
  const colName = function (c) { return typeof c === 'string' ? c : c.name + (c.note ? ', ' + c.note : ''); };
  o.cols.forEach(function (c, i) { head.append(typeof c === 'string' ? el('th', { scope: 'col', className: 'num' + (i === o.on ? ' oncol' : '') }, c) : colHead(c, i === o.on)); });
  const body = el('tbody');
  o.rows.forEach(function (name, r) {
    const tr = el('tr', null, el('th', { scope: 'row' }, name));
    o.cols.forEach(function (c, k) {
      const v = o.cells[r] ? o.cells[r][k] : null, known = fin(v), level = known && max > 0 && v > 0 ? Math.max(1, Math.min(4, Math.ceil(4 * v / max))) : 0;
      const text = known ? (o.fmt || compact)(v) : '';
      tr.append(el('td', { className: 'heat h' + level + (k === o.on ? ' oncol' : '') }, known && o.onCell && v > 0
        ? el('button', { type: 'button', className: 'cellbtn', title: name + ', ' + colName(c) + ': ' + text, onclick: function () { o.onCell(r, k); } }, text) : text || '-'));
    });
    body.append(tr);
  });
  return el('div', { className: 'scroll' }, el('table', { className: 'heatmap fighttable' }, el('thead', null, head), body));
}

// Written upwards, so 20 fights fit next to each other.
export function colHead(c, on) {
  const label = el('span', { className: 'up' }, el('span', null, c.name), c.note ? el('small', null, ' · ' + c.note) : null);
  return el('th', { scope: 'col', className: 'num colhead' + (on ? ' oncol' : '') + (c.wipe ? ' wipecol' : ''), title: c.name + (c.note ? ', ' + c.note : '') }, label);
}
