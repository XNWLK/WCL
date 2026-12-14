// The fight as a timeline: casts (stopped ones and gaps marked), own debuffs on each target, procs, mana, the boss's health,
// and on request one simulated fight. goTo() shows a list of moments one after the other. Hover, touch and the arrow keys show the details of one mark. All text goes in as text nodes.
import { el, clock, num, spellName } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';
const GAP_MIN = 0.5;          // seconds without a cast before a gap is marked
const LANE = 34, SMALL = 18, HEAD = 14, MANA = 56, RULER = 22, GAP = 6;
let serial = 0;

function s(tag, attrs, parent) {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(n);
  return n;
}

function groupOf(key, spells) {
  const sp = key && spells[key];
  if (!sp) return 'other';
  if (sp.kind === 'utility' || sp.kind === 'curse') return 'support';
  const school = String(sp.school || '').toLowerCase();
  return school === 'fire' ? 'fire' : school === 'shadow' ? 'shadow' : 'other';
}

function initials(name) {
  const w = String(name).split(/\s+/).filter(function (x) { return /^[A-Z0-9]/.test(x); });
  return (w.length > 1 ? w.map(function (x) { return x[0]; }).join('') : String(name).slice(0, 3)).slice(0, 4);
}

function sec(x) { return (Math.round(x * 10) / 10).toFixed(1) + ' s'; }

// Times without any cast or global cooldown running, between the first cast and the end, outside of deaths.
export function gapsOf(record, gcd, spells) {
  const busy = [];
  if (record.noCasts) return [];                         // no cast lines in the log: nothing is known of gaps
  (record.casts || []).forEach(function (c) {
    const own = !!(c.key && spells[c.key]), long = (c.end || c.t) - c.t > 0.05;
    if (c.offGcd || (own && spells[c.key].offGcd) || (!own && !long && !c.channel)) return;   // a trinket or potion is on no global cooldown
    busy.push([c.t, Math.max(c.end || c.t, c.status === 'stopped' ? c.t : c.t + gcd)]);
  });
  (record.deaths || []).forEach(function (d) { busy.push([d.t, d.until == null ? record.dur : d.until]); });
  busy.sort(function (a, b) { return a[0] - b[0]; });
  const gaps = [];
  let at = 0;
  busy.forEach(function (b) {
    if (b[0] - at >= GAP_MIN) gaps.push({ t: at, end: b[0] });
    at = Math.max(at, b[1]);
  });
  if (record.dur - at >= GAP_MIN) gaps.push({ t: at, end: record.dur });
  return gaps;
}

function castLane(record, spells, gcd, A) {
  const items = [];
  (record.casts || []).forEach(function (c) {
    const name = spellName(c.key, c.name, spells), stopped = c.status === 'stopped', lines = [];
    const long = (c.end || c.t) - c.t;
    if (stopped) lines.push({ text: 'Stopped after ' + sec(long), warn: true });
    else if (long > 0.05) lines.push({ text: (c.channel ? 'Channeled ' : 'Cast time ') + sec(long) });
    else lines.push({ text: 'Instant' });
    if (c.missed) lines.push({ text: 'Missed or resisted', warn: true });
    if (typeof c.wait === 'number' && c.wait > 0.3) lines.push({ text: 'Started ' + sec(c.wait) + ' after you were free' });
    if (c.target && c.target.name) lines.push({ text: 'On ' + c.target.name });
    const m = typeof c.mana === 'number' ? c.mana : null;
    if (m != null) lines.push({ text: num(m) + ' mana' });
    items.push({ t: c.t, end: Math.max(c.end || c.t, c.t), key: c.key, cls: groupOf(c.key, spells), title: name, lines: lines, stopped: stopped,
      icon: c.key && spells[c.key] && spells[c.key].icon, instant: long <= 0.05 });
  });
  gapsOf(record, gcd, spells).forEach(function (g) {
    const lines = [{ text: 'For ' + sec(g.end - g.t), warn: true }];
    const known = ((A && A.gaps) || []).find(function (q) { return q.from < g.end && q.to > g.t; });
    if (known && known.after) lines.push({ text: 'After ' + spellLabel(known.after, record, spells) });
    if (known && known.before) lines.push({ text: 'Before ' + spellLabel(known.before, record, spells) });
    items.push({ t: g.t, end: g.end, gap: true, title: 'Nothing cast', lines: lines });
  });
  (record.deaths || []).forEach(function (d) {
    const until = d.until == null ? record.dur : d.until;
    items.push({ t: d.t, end: until, dead: true, title: 'Dead', lines: [{ text: 'For ' + sec(until - d.t), warn: true }] });
  });
  items.sort(function (a, b) { return a.t - b.t || a.end - b.end; });
  return { name: 'Your casts', h: LANE, items: items, kind: 'cast' };
}

// A gap names its neighbours by key or by name.
export function spellLabel(x, record, spells) {
  if (x && typeof x === 'object') return spellName(x.key, x.name, spells);
  const by = record && record.totals && record.totals.byKey && record.totals.byKey[x];
  return spells[x] || by ? spellName(x, by && by.name, spells) : String(x);
}

function debuffLanes(record, spells, A) {
  const lost = {};
  ((A && A.dots) || []).forEach(function (d) { lost[d.key] = (d.applications || []).filter(function (a) { return a.lostTicks > 0; }); });
  const all = (record.debuffs || []).filter(function (d) { return d.intervals && d.intervals.length; });
  const total = function (d) { return d.intervals.reduce(function (a, i) { return a + Math.max(0, i.end - i.start); }, 0); };
  // One group per enemy (bosses first, then the adds you kept DoTs on longest), each under its own name when there are several.
  const groups = new Map();
  all.forEach(function (d) {
    const t = d.target || {}, k = (t.id == null ? '?' : t.id) + '.' + (t.inst || 1);
    if (!groups.has(k)) groups.set(k, { target: t, list: [], sum: 0, first: Infinity });
    const g = groups.get(k);
    g.list.push(d); g.sum += total(d); g.first = Math.min(g.first, d.intervals[0].start);
  });
  const order = Array.from(groups.values()).sort(function (a, b) { return (b.target.boss ? 1 : 0) - (a.target.boss ? 1 : 0) || b.sum - a.sum; });
  const same = {};                                       // enemies of the same name are numbered in the order they were first hit
  Array.from(groups.values()).sort(function (a, b) { return a.first - b.first; }).forEach(function (g) {
    const n = g.target.name || 'Unknown enemy';
    same[n] = (same[n] || 0) + 1;
    g.label = n + (same[n] > 1 || order.some(function (o) { return o !== g && o.target.name === g.target.name; }) ? ' ' + same[n] : '');
  });
  const heads = order.length > 1, lanes = [];
  let drawn = 0;                                         // adds can make very many; the longest ones are drawn
  order.forEach(function (g) {
    if (drawn >= 14) return;
    const take = g.list.slice().sort(function (a, b) { return total(b) - total(a); }).slice(0, 14 - drawn);
    drawn += take.length;
    if (heads) lanes.push({ name: 'On ' + g.label, label: g.label, h: HEAD, kind: 'head', boss: !!g.target.boss, items: [] });
    take.forEach(function (d) { lanes.push(debuffLane(d, g.label)); });
  });
  return { lanes: lanes, more: all.length - drawn };

  function debuffLane(d, who) {
    const name = spellName(d.key, d.name, spells), target = d.target && d.target.name ? who : '';
    return { name: target ? name + ' on ' + target : name, label: name, h: SMALL, kind: 'debuff', items: d.intervals.map(function (i) {
      const lines = [{ text: 'Up for ' + sec(i.end - i.start) }], again = Math.max(0, (i.applied || []).length - 1);
      if (again) lines.push({ text: 'Cast again ' + again + (again === 1 ? ' time' : ' times') + ' while up' });
      if (target) lines.push({ text: 'On ' + target });
      const bad = (lost[d.key] || []).filter(function (a) { return a.t > i.start - 0.2 && a.t < i.end + 0.2 && (i.applied || []).some(function (t) { return Math.abs(t - a.t) < 0.35; }); });
      if (bad.length) lines.push({ text: bad.length + ' of them too early, ticks lost', warn: true });
      return { t: i.start, end: i.end, cls: groupOf(d.key, spells), title: name, lines: lines, applied: i.applied || [], lost: bad.map(function (a) { return a.t; }) };
    }) };
  }
}

function simLane(sim, spells) {
  return { name: 'One sim fight', h: LANE, kind: 'cast', sim: true, items: (sim.sample || []).map(function (c) {
    const end = Math.max(c.end || c.t, c.t), long = end - c.t;
    return { t: c.t, end: end, key: c.key, cls: groupOf(c.key, spells), title: spellName(c.key, sim.names && sim.names[c.key], spells), instant: long <= 0.05,
      icon: spells[c.key] && spells[c.key].icon, lines: [{ text: long > 0.05 ? 'Cast time ' + sec(long) : 'Instant' }, { text: 'Simulated' }] };
  }) };
}

function manaLane(record) {
  const pts = (record.mana || []).filter(function (p) { return typeof p.mana === 'number' && isFinite(p.mana); });
  if (pts.length < 2) return null;
  const max = pts.reduce(function (a, p) { return Math.max(a, p.max || 0, p.mana); }, 1);
  return { name: 'Mana', h: MANA, kind: 'line', cls: 'mana', max: max, items: pts.map(function (p) {
    return { t: p.t, end: p.t, v: p.mana, title: num(p.mana) + ' mana', lines: [{ text: Math.round(100 * p.mana / max) + '% of ' + num(max) }] };
  }) };
}

// The main boss's health, when the log has it.
function healthLane(record) {
  const pts = ((record.bossHp && record.bossHp.known && record.bossHp.list) || []).filter(function (p) { return typeof p.pct === 'number' && isFinite(p.pct) && isFinite(p.t); });
  if (pts.length < 2) return null;
  return { name: 'Boss health', h: MANA, kind: 'line', cls: 'hp', max: 100, items: pts.map(function (p) {
    return { t: p.t, end: p.t, v: Math.max(0, Math.min(100, p.pct)), title: 'Boss at ' + num(p.pct, p.pct < 10 ? 1 : 0) + '%', lines: [] };
  }) };
}

// Procs the review knows, from the buffs on the player.
function procLanes(record, A, spells) {
  return ((A && A.procs) || []).slice(0, 4).map(function (p) {
    const iv = [];
    (record.buffs || []).forEach(function (b) { if (b.key && b.key === p.key) iv.push.apply(iv, b.intervals || []); });
    const name = spellName(p.key, p.name, spells);
    return { name: name, h: SMALL, kind: 'debuff', items: iv.sort(function (a, b) { return a.start - b.start; }).map(function (i) {
      return { t: i.start, end: i.end, cls: 'proc', title: name, lines: [{ text: 'Up for ' + sec(i.end - i.start) }] };
    }) };
  }).filter(function (l) { return l.items.length; });
}

// o: { record, sim (or null), spells }   returns an element with setSim(sim), setReview(A) and goTo({ title, times, index })
export function makeTimeline(o) {
  const record = o.record, spells = o.spells || {}, id = 'tl' + (++serial);
  const gcd = (o.sim && o.sim.gcd) || 1.5;
  let casts = castLane(record, spells, gcd);
  let debuffs = debuffLanes(record, spells), procs = [], review = null;
  const mana = manaLane(record), health = healthLane(record);
  let simul = null, list = null, lastSim = o.sim || null;
  const t0 = Math.min(0, Math.max(-6, casts.items.reduce(function (a, c) { return Math.min(a, c.t); }, 0)));
  const t1 = Math.max(record.dur || 1, 1);

  const root = el('div');
  const bar = el('div', { className: 'tl-bar' });
  const zoomOut = el('button', { type: 'button', ariaLabel: 'Zoom out' }, '−'), zoomIn = el('button', { type: 'button', ariaLabel: 'Zoom in' }, '+');
  const fit = el('button', { type: 'button' }, 'Fit');
  bar.append(el('span', { className: 'tl-group' }, zoomOut, zoomIn, fit));
  const box = el('input', { type: 'checkbox' }), boxLabel = el('label', { className: 'check', hidden: true }, box, 'Show one simulated fight');
  box.addEventListener('change', draw);
  bar.append(boxLabel);
  const names = el('div', { className: 'tl-names', ariaHidden: 'true' });
  const scroll = el('div', { className: 'tl-scroll', tabIndex: 0, role: 'group', ariaLabel: 'Timeline of the fight' });
  scroll.setAttribute('aria-describedby', id + 'h');
  const help = el('p', { className: 'hint', id: id + 'h' }, 'Point at a mark or tap it for details. With the keyboard: left and right go from mark to mark, up and down change the row.');
  const say = el('div', { className: 'sr', ariaLive: 'polite' });
  const tip = el('div', { className: 'tip', hidden: true });
  tip.setAttribute('aria-hidden', 'true');
  const frame = el('div', { className: 'tl' }, names, scroll);
  const moments = el('div', { className: 'moments', hidden: true }), found = { title: '', times: null, at: 0 };
  let keys = legend(false, false);
  root.append(bar, moments, frame, keys, help, say, tip);
  if (debuffs.more > 0) root.append(el('p', { className: 'hint' }, debuffs.more + ' shorter debuffs are not drawn.'));
  list = castTable(casts.items);
  root.append(list);

  let zoom = 1, lanes = [], pps = 4, cursor = null, pick = null, sel = null;

  function x(t) { return (t - t0) * pps; }
  function room() { return Math.max(200, scroll.clientWidth || 600); }

  function draw() {
    sel = null; hide();
    lanes = [casts].concat(simul && box.checked ? [simul] : [], debuffs.lanes, procs, mana ? [mana] : [], health ? [health] : []);
    pps = Math.min(90, room() / (t1 - t0) * zoom);
    const width = Math.max(1, Math.floor((t1 - t0) * pps));
    let y = RULER;
    lanes.forEach(function (l) { l.y = y; y += l.h + GAP; });
    const height = y + 2;
    const svg = s('svg', { width: width, height: height, viewBox: '0 0 ' + width + ' ' + height, 'aria-hidden': 'true', focusable: 'false' });

    const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find(function (st) { return st * pps >= 56; }) || 600;
    for (let t = 0; t <= t1; t += step) {
      s('line', { x1: x(t), x2: x(t), y1: RULER - 4, y2: height, class: 'grid' }, svg);
      const last = x(t) > width - 30;
      s('text', { x: x(t) + (last ? -3 : 3), y: 13, class: 'axis', 'text-anchor': last ? 'end' : 'start' }, svg).textContent = clock(t);
    }
    (record.deaths || []).forEach(function (d) {
      const until = d.until == null ? t1 : d.until;
      s('rect', { x: x(d.t), y: RULER, width: Math.max(2, x(until) - x(d.t)), height: height - RULER, class: 'deadmark' }, svg);
    });
    lanes.forEach(function (l, i) {
      if (i) s('line', { x1: 0, x2: width, y1: l.y - GAP / 2, y2: l.y - GAP / 2, class: l.kind === 'head' ? 'rule head' : 'rule' }, svg);
      if (l.kind === 'line') drawLine(svg, l); else l.items.forEach(function (it) { drawItem(svg, l, it); });
    });
    (found.times || []).forEach(function (t, i) {
      const on = i === found.at ? ' on' : '';
      s('line', { x1: x(t), x2: x(t), y1: RULER - 1, y2: height, class: 'momentline' + on }, svg);
      s('path', { d: 'M' + (x(t) - 5) + ' ' + (RULER - 8) + 'h10l-5 7z', class: 'moment' + on }, svg);
    });
    cursor = s('line', { x1: 0, x2: 0, y1: RULER, y2: height, class: 'cursor', visibility: 'hidden' }, svg);
    pick = s('rect', { x: 0, y: 0, width: 0, height: 0, rx: 4, class: 'pick', visibility: 'hidden' }, svg);

    names.textContent = '';
    const space = el('div'); space.style.height = RULER - GAP / 2 + 'px'; names.append(space);
    lanes.forEach(function (l) {
      const n = el('div', { title: l.name, className: l.kind === 'head' ? 'head' : null }, el('span', null, l.label || l.name));
      n.style.height = l.h + GAP + 'px';
      names.append(n);
    });
    scroll.replaceChildren(svg);
    zoomOut.disabled = zoom <= 1; zoomIn.disabled = pps >= 90;
  }

  function drawItem(svg, l, it) {
    const x0 = x(Math.max(t0, it.t)), w = Math.max(it.instant ? Math.min(6, Math.max(3, pps)) : 2, x(Math.min(t1, it.end)) - x0);
    if (it.dead) return;
    if (it.gap) { s('rect', { x: x0, y: l.y, width: w, height: l.h, class: 'gapmark' }, svg); return; }
    const inner = Math.max(1, w > 4 ? w - 2 : w);                      // a little air between neighbours
    if (it.stopped) {
      s('rect', { x: x0 + 0.75, y: l.y + 5, width: Math.max(2, inner - 1.5), height: l.h - 10, rx: 3, class: 'stopped' }, svg);
      return;
    }
    s('rect', { x: x0, y: l.y + (l.kind === 'cast' ? 2 : 1), width: inner, height: l.h - (l.kind === 'cast' ? 4 : 2), rx: Math.min(3, inner / 2), class: 'c-' + it.cls + (l.sim ? ' sim' : '') }, svg);
    if (l.kind === 'cast' && inner >= 22) {
      if (typeof it.icon === 'string' && /^data:image\//.test(it.icon)) s('image', { href: it.icon, x: x0 + (inner - 18) / 2, y: l.y + (l.h - 18) / 2, width: 18, height: 18 }, svg);
      else s('text', { x: x0 + inner / 2, y: l.y + l.h / 2 + 3.5, class: 'short' }, svg).textContent = initials(it.title);
    }
    (it.applied || []).slice(1).forEach(function (t) {
      const bad = (it.lost || []).some(function (q) { return Math.abs(q - t) < 0.35; });
      s('line', { x1: x(t), x2: x(t), y1: l.y + (bad ? -1 : 1), y2: l.y + l.h + (bad ? 1 : -1), class: bad ? 'lostmark' : 'tickmark' }, svg);
    });
  }

  function drawLine(svg, l) {
    const py = function (m) { return l.y + 3 + (l.h - 6) * (1 - m / l.max); };
    const pts = l.items.map(function (p) { return x(Math.max(t0, p.t)).toFixed(1) + ' ' + py(p.v).toFixed(1); });
    const first = x(Math.max(t0, l.items[0].t)), last = x(l.items[l.items.length - 1].t);
    s('path', { d: 'M' + first + ' ' + (l.y + l.h) + ' L' + pts.join(' L') + ' L' + last + ' ' + (l.y + l.h) + ' Z', class: l.cls + '-area' }, svg);
    s('path', { d: 'M' + pts.join(' L'), class: l.cls + '-line' }, svg);
  }

  // The comparison comes later than the log: the sim's fight and its global cooldown (gaps) are added then.
  root.setSim = function (sim) {
    lastSim = sim || null;
    simul = sim && sim.sample && sim.sample.length ? simLane(sim, spells) : null;
    boxLabel.hidden = !simul;
    relist();
    draw();
  };

  // The review adds what it found: early recasts, procs, what lay around a gap.
  root.setReview = function (A) {
    review = A || null;
    debuffs = debuffLanes(record, spells, review);
    procs = procLanes(record, review, spells);
    const fresh = legend(procs.length > 0, debuffs.lanes.some(function (l) { return l.items.some(function (i) { return i.lost.length; }); }));
    keys.replaceWith(fresh); keys = fresh;
    relist();
    draw();
  };

  function relist() {
    casts = castLane(record, spells, (lastSim && lastSim.gcd) || 1.5, review);
    const fresh = castTable(casts.items, list && list.open);
    if (list) { list.replaceWith(fresh); list = fresh; }
  }

  // Moments of one point of the review: marked above the picture, with buttons from one to the next.
  root.goTo = function (m) {
    const times = (m.times || []).filter(function (t) { return typeof t === 'number' && isFinite(t); }).map(function (t) { return Math.max(t0, Math.min(t1, t)); }).sort(function (a, b) { return a - b; });
    found.times = times.length ? times : null;
    if (!times.length) { moments.hidden = true; draw(); return; }
    const n = times.length, prev = el('button', { type: 'button', ariaLabel: 'Earlier moment' }, '‹'), next = el('button', { type: 'button', ariaLabel: 'Later moment' }, '›'),
      count = el('span', { className: 'count' }), close = el('button', { type: 'button', className: 'quiet' }, 'Clear');
    moments.replaceChildren(el('b', null, m.title || ''), el('span', { className: 'tl-group' }, prev, next), count, close);
    moments.hidden = false;
    function step(i, speak) {
      found.at = Math.max(0, Math.min(n - 1, i));
      prev.disabled = found.at === 0; next.disabled = found.at === n - 1;
      count.textContent = (found.at + 1) + ' of ' + n + ', at ' + clock(times[found.at], true);
      view(times[found.at]);
      if (speak) say.textContent = (m.title || '') + ', ' + count.textContent;
    }
    prev.addEventListener('click', function () { step(found.at - 1, true); if (prev.disabled) next.focus(); });
    next.addEventListener('click', function () { step(found.at + 1, true); if (next.disabled) prev.focus(); });
    close.addEventListener('click', function () { found.times = null; moments.hidden = true; draw(); scroll.focus(); });
    requestAnimationFrame(function () {                        // the tab has just been opened: now it has a width
      if (found.times !== times) return;
      step(m.index || 0, true);
      (n > 1 ? next.disabled ? prev : next : close).focus({ preventScroll: true });
      root.scrollIntoView({ block: 'nearest' });
    });
  };

  // About 40 seconds around a time (fewer on a phone), with the time in the middle.
  function view(t) {
    const want = Math.min(90, Math.max(14, room() / Math.min(40, t1 - t0))), base = room() / (t1 - t0);
    if (pps < want * 0.75 || zoom === 1) zoom = Math.max(1, want / base);
    draw();
    scroll.scrollLeft = x(t) - scroll.clientWidth / 2;
  }

  // The mark of a lane closest to a time: the one covering it (casts before gaps), else the nearest within reach.
  function nearest(l, t) {
    let best = -1, bestD = l.kind === 'line' ? Infinity : Math.max(0.4, 12 / pps);
    l.items.forEach(function (it, i) {
      const d = t < it.t ? it.t - t : t > it.end ? t - it.end : 0;
      const better = d < bestD || (d === bestD && best >= 0 && (l.items[best].gap || l.items[best].dead) && !it.gap && !it.dead) || (d === 0 && best >= 0 && d === bestD && it.t > l.items[best].t);
      if (better) { best = i; bestD = d; }
    });
    return best;
  }

  function show(laneIdx, i, at, speak) {
    const l = lanes[laneIdx], it = l && l.items[i];
    if (!it) { hide(); return; }
    sel = { lane: laneIdx, i: i };
    const x0 = x(Math.max(t0, it.t)), x1 = Math.max(x0 + 4, x(Math.min(t1, it.end)));
    cursor.setAttribute('x1', x0); cursor.setAttribute('x2', x0); cursor.setAttribute('visibility', 'visible');
    pick.setAttribute('x', x0 - 2); pick.setAttribute('width', x1 - x0 + 4); pick.setAttribute('y', l.y - 1); pick.setAttribute('height', l.h + 2);
    pick.setAttribute('visibility', l.kind === 'line' ? 'hidden' : 'visible');
    const when = clock(it.t, true) + (it.end - it.t > 0.05 ? ' to ' + clock(it.end, true) : '');
    tip.textContent = '';
    tip.append(el('b', null, it.title), el('span', null, when + (l.sim ? ', ' + l.name : '')));
    it.lines.forEach(function (ln) { tip.append(el('span', ln.warn ? { className: 'warntext' } : null, ln.text)); });
    tip.hidden = false;
    const box = scroll.getBoundingClientRect();
    const px = at ? at.x : Math.min(box.right - 10, Math.max(box.left + 10, box.left + x0 - scroll.scrollLeft)), py = at ? at.y : box.top + l.y;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.round(Math.max(12, Math.min(innerWidth - w - 12, px + 14))) + 'px';
    tip.style.top = Math.round(py - h - 12 > 8 ? py - h - 12 : Math.min(innerHeight - h - 8, py + 22)) + 'px';
    if (speak) say.textContent = l.name + ': ' + it.title + ', ' + when + '. ' + it.lines.map(function (ln) { return ln.text; }).join('. ');
  }

  function hide() {
    tip.hidden = true;
    if (cursor) { cursor.setAttribute('visibility', 'hidden'); pick.setAttribute('visibility', 'hidden'); }
  }

  function atPointer(e) {
    const box = scroll.getBoundingClientRect(), px = e.clientX - box.left + scroll.scrollLeft, py = e.clientY - box.top;
    let k = -1;
    lanes.forEach(function (l, i) { if (py >= l.y - GAP / 2 && py <= l.y + l.h + GAP / 2) k = i; });
    if (k < 0) { hide(); return; }
    const i = nearest(lanes[k], t0 + px / pps);
    if (i < 0) hide(); else show(k, i, { x: e.clientX, y: e.clientY });
  }

  scroll.addEventListener('pointermove', function (e) { if (e.pointerType !== 'touch') atPointer(e); });
  scroll.addEventListener('pointerleave', function (e) { if (e.pointerType !== 'touch') hide(); });
  scroll.addEventListener('click', atPointer);                                     // a tap; a swipe only scrolls
  scroll.addEventListener('scroll', function () { if (document.activeElement !== scroll) hide(); });
  scroll.addEventListener('blur', hide);
  scroll.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    let lane = sel ? sel.lane : 0, i = sel ? sel.i : -1;
    if (e.key === 'Escape') { hide(); sel = null; return; }
    if (e.key === 'ArrowRight') i++;
    else if (e.key === 'ArrowLeft') i = Math.max(0, i - 1);
    else if (e.key === 'Home') i = 0;
    else if (e.key === 'End') i = lanes[lane].items.length - 1;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const t = sel && lanes[lane].items[i] ? lanes[lane].items[i].t : 0;
      const by = e.key === 'ArrowDown' ? 1 : -1;
      let to = lane + by;
      while (to >= 0 && to < lanes.length && !lanes[to].items.length) to += by;     // an enemy's name row holds no marks
      if (to >= 0 && to < lanes.length) lane = to;
      i = closest(lanes[lane], t);
    } else return;
    e.preventDefault();
    i = Math.max(0, Math.min(lanes[lane].items.length - 1, i));
    const it = lanes[lane].items[i];
    if (!it) return;
    const px = x(it.t);
    if (px < scroll.scrollLeft + 20 || px > scroll.scrollLeft + scroll.clientWidth - 60) scroll.scrollLeft = px - scroll.clientWidth / 2;
    show(lane, i, null, true);
  });

  function closest(l, t) {
    let best = 0, d = Infinity;
    l.items.forEach(function (it, i) { const q = Math.abs(it.t - t); if (q < d) { d = q; best = i; } });
    return best;
  }

  function setZoom(z) {
    const mid = (scroll.scrollLeft + scroll.clientWidth / 2) / pps;
    zoom = Math.max(1, z);
    draw();
    scroll.scrollLeft = mid * pps - scroll.clientWidth / 2;
  }
  zoomIn.addEventListener('click', function () { setZoom(zoom * 1.7); });
  zoomOut.addEventListener('click', function () { setZoom(zoom / 1.7); });
  fit.addEventListener('click', function () { setZoom(1); });

  let lastWidth = -1, auto = 0;
  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(function () {
    if (!scroll.clientWidth || Math.abs(scroll.clientWidth - lastWidth) < 2) return;      // 0: not on the page right now
    lastWidth = scroll.clientWidth;
    // A long fight on a small screen starts zoomed in enough to read the casts.
    if (auto && zoom === auto) zoom = 1;                                                 // the window may be wider now
    auto = 0;
    if (zoom === 1 && room() / (t1 - t0) < 2.2) zoom = auto = 4 / (room() / (t1 - t0));
    draw();
  }) : null;
  if (watch) watch.observe(scroll);
  if (o.sim) root.setSim(o.sim); else draw();
  return root;
}

function legend(hasProcs, hasLost) {
  const ul = el('ul', { className: 'legend' });
  function entry(text, make) {
    const g = s('svg', { viewBox: '0 0 16 12', 'aria-hidden': 'true' });
    make(g);
    const li = el('li'); li.append(g, text); ul.append(li);
  }
  [['shadow', 'Shadow'], ['fire', 'Fire'], ['support', 'Curses and other spells'], ['other', 'Other']].forEach(function (p) {
    entry(p[1], function (g) { s('rect', { x: 0, y: 1, width: 16, height: 10, rx: 3, class: 'c-' + p[0] }, g); });
  });
  entry('Stopped cast', function (g) { s('rect', { x: 1, y: 1.5, width: 14, height: 9, rx: 3, class: 'stopped' }, g); });
  entry('Nothing cast', function (g) { s('rect', { x: 0, y: 0, width: 16, height: 12, class: 'gapmark' }, g); });
  entry('Dead', function (g) { s('rect', { x: 0, y: 0, width: 16, height: 12, class: 'deadmark' }, g); });
  entry('Dark line in a debuff: cast again while still up', function (g) {
    s('rect', { x: 0, y: 1, width: 16, height: 10, rx: 3, class: 'c-shadow' }, g);
    s('line', { x1: 8, x2: 8, y1: 1, y2: 11, class: 'tickmark' }, g);
  });
  if (hasLost) entry('Orange line in a debuff: cast again too early, ticks lost', function (g) {
    s('rect', { x: 0, y: 1, width: 16, height: 10, rx: 3, class: 'c-shadow' }, g);
    s('line', { x1: 8, x2: 8, y1: 0, y2: 12, class: 'lostmark' }, g);
  });
  if (hasProcs) entry('Proc', function (g) { s('rect', { x: 0, y: 1, width: 16, height: 10, rx: 3, class: 'c-proc' }, g); });
  return ul;
}

// The same casts as a table, for readers that cannot use the picture.
function castTable(items, open) {
  const body = el('tbody'), box = el('details', { open: !!open }, el('summary', null, 'Casts as a list (' + items.length + ')'));
  let filled = false;
  if (open) fill();
  box.addEventListener('toggle', function () { if (box.open) fill(); });
  function fill() {
    if (filled) return;
    filled = true;
    items.forEach(function (it) {
      body.append(el('tr', null, el('td', { className: 'num' }, clock(it.t, true)), el('th', { scope: 'row' }, it.title),
        el('td', it.stopped || it.gap || it.dead ? { className: 'warntext' } : null, it.lines.map(function (l) { return l.text; }).join(', '))));
    });
  }
  box.append(el('div', { className: 'scroll tall' }, el('table', null,
    el('thead', null, el('tr', null, el('th', { scope: 'col', className: 'num' }, 'Time'), el('th', { scope: 'col' }, 'Spell'), el('th', { scope: 'col' }, 'Details'))), body)));
  return box;
}
