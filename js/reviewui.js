// One fight as tabs (overview, timeline, DoTs and cooldowns, spells, opener, mana, what if, compare) and the raid's tabs.
// Everything is built when it is first looked at. Text of a log goes in as text nodes; a missing part is left out or says why.
import { el, clock, num, pctText, dpsText, spellName, icon, resultTag, raidView, th, td, pullsOf, pullText } from './ui.js';
import { lineChart, barRows, deltaRows, strips, heatTable, legendOf, hbar, compact, colHead } from './charts.js';
import { spellLabel } from './timeline.js';

const fin = function (x) { return typeof x === 'number' && isFinite(x); };
const list = function (x) { return Array.isArray(x) ? x : []; };
const has = function (x) { return Array.isArray(x) && x.length > 0; };
let serial = 0;

function stored(key, value) {
  try { if (value === undefined) return localStorage.getItem(key); localStorage.setItem(key, value); } catch (e) { /* remembered only when the browser lets us */ }
  return null;
}

// --- Tabs ---------------------------------------------------------------------------
// o: { label, items:[{id, title}], start, onShow(id, panel) }   arrow keys, Home and End move; the panel is filled by onShow
export function tabs(o) {
  const id = 'tabs' + (++serial), strip = el('div', { className: 'tabs', role: 'tablist', ariaLabel: o.label }), panels = el('div');
  let current = null;
  const parts = o.items.map(function (it) {
    const tab = el('button', { type: 'button', id: id + it.id, className: 'tab', role: 'tab' }, it.title);
    const panel = el('div', { id: id + it.id + 'p', role: 'tabpanel', hidden: true });
    tab.setAttribute('aria-controls', panel.id);
    panel.setAttribute('aria-labelledby', tab.id);
    tab.addEventListener('click', function () { select(it.id, true); });
    strip.append(tab); panels.append(panel);
    return { id: it.id, tab: tab, panel: panel };
  });
  function select(which, byUser) {
    const p = parts.find(function (x) { return x.id === which && !x.tab.hidden; }) || parts[0];
    current = p.id;
    parts.forEach(function (x) {
      x.tab.setAttribute('aria-selected', x === p ? 'true' : 'false');
      x.tab.tabIndex = x === p ? 0 : -1;
      x.panel.hidden = x !== p;
    });
    if (strip.clientWidth) {                                         // into sight inside its own strip, the page does not move
      const left = p.tab.offsetLeft - strip.offsetLeft;
      if (left < strip.scrollLeft + 24) strip.scrollLeft = left - 24;
      else if (left + p.tab.offsetWidth > strip.scrollLeft + strip.clientWidth - 24) strip.scrollLeft = left + p.tab.offsetWidth - strip.clientWidth + 24;
    }
    if (o.onShow) o.onShow(p.id, p.panel, !!byUser);
  }
  strip.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const shown = parts.filter(function (x) { return !x.tab.hidden; }), i = shown.findIndex(function (x) { return x.id === current; });
    const to = e.key === 'ArrowRight' ? (i + 1) % shown.length : e.key === 'ArrowLeft' ? (i - 1 + shown.length) % shown.length : e.key === 'Home' ? 0 : e.key === 'End' ? shown.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    select(shown[to].id, true);
    shown[to].tab.focus();
  });
  const root = document.createDocumentFragment();
  root.append(strip, panels);
  return { root: root, select: select, current: function () { return current; }, panel: function (which) { const p = parts.find(function (x) { return x.id === which; }); return p && p.panel; } };
}

// --- Small parts ----------------------------------------------------------------------
function panel(title) {
  const kids = Array.prototype.slice.call(arguments, 1);
  return el.apply(null, ['div', { className: 'panel' }, title ? el('h2', null, title) : null].concat(kids));
}
function hint(text) { return el('p', { className: 'hint' }, text); }
function tile(value, label, main) { return el('div', { className: 'tile' + (main ? ' main' : '') }, el('b', null, value), el('span', null, label)); }
function bullets(items, cls) { const ul = el('ul', { className: cls || 'notes' }); items.forEach(function (n) { ul.append(el('li', null, String(n))); }); return ul; }
function cell(v) { return v == null || v === '' ? '-' : fin(v) ? num(v, v % 1 ? 1 : 0) : String(v); }
function one(v) { return fin(v) ? num(v, v % 1 ? 1 : 0) : '-'; }
function perc(v, digits) { return fin(v) ? num(v, digits === undefined ? 1 : digits) + '%' : '-'; }
function secs(v) { return fin(v) ? num(v, 1) + ' s' : '-'; }
function at(v) { return fin(v) ? clock(v) : '-'; }
function signed(v) { return (v > 0 ? '+' : v < 0 ? '−' : '') + dpsText(Math.abs(v)); }
function table(heads, rows, foot) {
  return el('div', { className: 'scroll' }, el('table', null, el('thead', null, el.apply(null, ['tr', null].concat(heads.map(function (h) { return th(h[0], h[1]); })))), el.apply(null, ['tbody', null].concat(rows)), foot));
}
// A part that is one click away; whether it is open survives a redraw.
function fold(key, title, node, open) {
  const d = el('details', { className: 'fold', open: !!open }, el('summary', null, title), node);
  d.setAttribute('data-fold', key);
  return d;
}

// Fills a panel again without losing what was open or where the keyboard was.
function refill(box, nodes) {
  const open = {}, act = box.contains(document.activeElement) ? document.activeElement : null, k = act && act.getAttribute('data-k');
  box.querySelectorAll('details[data-fold]').forEach(function (d) { open[d.getAttribute('data-fold')] = d.open; });
  box.replaceChildren.apply(box, nodes.filter(Boolean));
  box.querySelectorAll('details[data-fold]').forEach(function (d) { const v = open[d.getAttribute('data-fold')]; if (v !== undefined) d.open = v; });
  if (k) { const n = Array.from(box.querySelectorAll('[data-k]')).find(function (b) { return b.getAttribute('data-k') === k; }); if (n) n.focus({ preventScroll: true }); }
}

// Copies a text; when the browser refuses, the text is shown selected instead.
async function copy(text, box, done) {
  box.replaceChildren();
  try {
    await navigator.clipboard.writeText(text);
    box.append(el('span', { className: 'ok' }, done));
    return;
  } catch (e) { /* refused or not there: by hand */ }
  const area = el('textarea', { readOnly: true, rows: Math.min(8, text.split('\n').length + 1), value: text, ariaLabel: 'Text to copy' });
  box.append(hint('The browser did not allow copying. The text is selected: press Ctrl+C (or copy it by touch).'), area);
  area.focus();
  area.select();
}

function waitText(x, what) {
  if (x.simState === 'wait' || x.simState === 'run') return 'Comes with the comparison.';
  if (x.simState === 'none') return 'Needs the comparison with the sim, which this fight does not have.';
  if (x.simState === 'failed') return 'Needs the comparison with the sim.';
  if (x.reviewState === 'wait' || x.reviewState === 'run') return 'The sim plays some more fights for this…';
  if (x.reviewState === 'failed') return 'The sim could not make this part.';
  return what || 'Not known for this fight.';
}

// The reason the review gives for a part it could not make.
function why(A, part, or) { return (A && A.why && typeof A.why[part] === 'string' && A.why[part]) || or || ''; }

// --- One fight --------------------------------------------------------------------------
const TAB = 'xnwlk.wcl.tab';
const TABS = [['overview', 'Overview'], ['timeline', 'Timeline'], ['dots', 'DoTs and cooldowns'], ['spells', 'Spells'], ['opener', 'Opener'], ['mana', 'Mana'], ['whatif', 'What if'], ['compare', 'Compare']];

// x: { record, ev, sim, simState, simText, A, review, reviewState, wi, cmp }
// o: { spells, timeline (element), link: () => string|null, text: () => string|null, startWhatIf, stopWhatIf, canWhatIf, compare: { groups, pick, link, choose, stop } }
// returns { root, update(), say() (the sim's line only), goTo(moment) }
export function fightView(x, o) {
  const r = x.record, root = document.createDocumentFragment(), compared = x.simState !== 'none';
  const status = el('p', { className: 'hint simline' }), tiles = el('div', { className: 'tiles' }), copied = el('div', { className: 'copied', role: 'status' }), addsNote = el('p', { className: 'hint addsnote' });
  const head = el('div', { className: 'panel' });
  const linkBtn = el('button', { type: 'button', className: 'quiet' }, 'Copy a link to this fight'), textBtn = el('button', { type: 'button', className: 'quiet' }, 'Copy the review as text');
  linkBtn.addEventListener('click', function () { const t = o.link(); if (t) copy(t, copied, 'Link copied.'); });
  textBtn.addEventListener('click', function () { const t = o.text(); if (t) copy(t, copied, 'Review copied.'); });
  head.append(el('div', { className: 'fighthead' }, el('h2', { id: 'fightTitle', tabIndex: -1 }, r.name), ' ', resultTag(r),
    ' ', el('span', { className: 'hint' }, r.player && r.player.name ? r.player.name : '')), tiles, addsNote);
  if (compared || x.simText) head.append(status);
  const isCastNote = function (n) { return /^This log holds no casts/.test(n); };          // said at the top instead of in the notes
  if (r.noCasts) head.append(el('p', { className: 'notice castnote' }, list(x.ev.notes).find(isCastNote) || 'This log holds no casts for this fight, so your casting cannot be judged.'));
  head.append(el('div', { className: 'actions' }, linkBtn, textBtn), copied);

  const dirty = {}, ctx = { x: x, o: o, spells: o.spells, compared: compared, goTo: goTo, name: function (key, name) {
    const by = (r.totals && r.totals.byKey) || {};
    return spellName(key, (by[key] && by[key].name) || (x.sim && x.sim.names && x.sim.names[key]) || name, o.spells);
  } };
  const whatIf = whatIfTab(ctx), cmp = compareTab(ctx);
  const timelinePanel = panel('Timeline', o.timeline), between = el('div');
  const make = {
    overview: function (p) { refill(p, overview(ctx, isCastNote)); },
    timeline: function (p) { if (!p.firstChild) p.append(timelinePanel, between); refill(between, betweenCasts(ctx)); },
    dots: function (p) { refill(p, dotsTab(ctx)); },
    spells: function (p) { refill(p, spellsTab(ctx)); },
    opener: function (p) { refill(p, openerTab(ctx)); },
    mana: function (p) { refill(p, manaTab(ctx)); },
    whatif: function (p) { if (!p.firstChild) p.append(whatIf.root); whatIf.update(); },
    compare: function (p) { if (!p.firstChild) p.append(cmp.root); cmp.update(); }
  };
  const bar = tabs({ label: 'Parts of the review', items: TABS.filter(function (t) { return (t[0] !== 'whatif' || (compared && o.canWhatIf)) && (t[0] !== 'compare' || o.compare); })
    .map(function (t) { return { id: t[0], title: t[1] }; }), onShow: function (id, p, byUser) {
    if (byUser) stored(TAB, id);
    if (dirty[id] !== false) { dirty[id] = false; safe(id, p); }
  } });
  root.append(head, bar.root);

  function safe(id, p) {
    try { make[id](p); } catch (e) { console.error(e); p.replaceChildren(panel('', hint('This part could not be shown for this fight.'))); }
  }
  function goTo(m) { bar.select('timeline', false); o.timeline.goTo(m); }
  function say() { const t = simLine(x); if (status.textContent !== t) status.textContent = t; }
  function update() {
    const ev = x.ev, done = compared && !!x.sim, soon = x.simState === 'wait' ? '…' : '-';
    tiles.replaceChildren(tile(num(ev.dps), 'DPS, pet included', true));
    const adds = done && !!ev.pctNote && fin(ev.bossPct);                  // a fight with adds: the share on the boss alone is the fairer one
    if (compared) {
      tiles.append(tile(done && pctText(ev.pct) || soon, 'of the sim' + (done && ev.simDps > 0 ? ' (' + num(ev.simDps) + ' DPS)' : '') + (adds ? ', adds counted' : '') + (done && ev.gearNote ? ', its usual gear' : '')));
      if (adds) tiles.append(tile(pctText(ev.bossPct), 'of the sim, on the boss alone' + (fin(ev.bossDps) ? ' (' + num(ev.bossDps) + ' DPS)' : '')));
      tiles.append(tile(done && pctText(ev.better) || soon, 'of the sim fights beaten' + (done && ev.betterOf === 'boss' ? ', boss damage alone' : '')));
    }
    tiles.append(tile(clock(r.dur), r.kill ? 'until the kill' : r.encounterID > 0 ? 'until the wipe' : 'long'));
    addsNote.textContent = [adds ? ev.pctNote : '', done && ev.gearNote ? ev.gearNote : ''].filter(Boolean).join(' ');
    linkBtn.hidden = !o.link(); textBtn.hidden = !o.text();
    say();
    TABS.forEach(function (t) { dirty[t[0]] = true; });
    const now = bar.current(), p = now && bar.panel(now);
    if (p) { dirty[now] = false; safe(now, p); }
  }
  bar.select(stored(TAB) || 'overview', false);
  update();
  return { root: root, update: update, say: say, goTo: goTo, sayCompare: cmp.say, sayWhatIf: whatIf.update };
}

function simLine(x) {
  if (x.simState === 'wait') return x.simText || 'Simulating this fight…';
  if (x.simState === 'none') return x.simText || '';
  if (x.simState === 'failed') return x.simText || 'The sim could not run for this fight. The numbers from the log are complete.';
  const more = x.reviewState === 'run' && x.reviewText ? ' ' + x.reviewText : '';
  return 'The sim fights one target for the same time without moving, with the character below' + simBuffText(x.sim) + '. It is an estimate of what was possible, not a promise.' + more;
}

// " and the buffs of your log (A, B and 9 more)"
function simBuffText(sim) {
  if (!sim || !sim.buffMode) return '';
  const used = sim.buffsUsed || [], first = used.slice(0, 4), more = used.length - first.length;
  const names = !used.length ? ': none' : ' (' + first.join(', ') + (more > 0 ? ' and ' + more + ' more' : '') + ')';
  return (sim.buffMode === 'log' ? ' and with the buffs of your log' : ' and with its usual raid buffs and consumables') + names;
}

// --- Overview -----------------------------------------------------------------------------
function overview(c, isCastNote) {
  const x = c.x, A = x.A, ev = x.ev, out = [];
  const scores = A ? list(A.scores).filter(function (q) { return fin(q.score); }) : [];
  if (scores.length) out.push(panel('Scores', scoreGrid(scores), fold('scores', 'How the scores are made', bullets(list(A.scores).map(function (q) { return q.title + ': ' + (q.text || (fin(q.score) ? '' : 'not known')); })))));

  const left = [], right = [];
  if (A && has(A.focus)) left.push(panel('What to work on first', focusList(c, A.focus)));
  else if (c.compared) left.push(panel(A && x.ev.judged && !has(ev.costs) ? 'What to work on first' : 'What it cost you', costList(x)));
  else if (A) left.push(panel('What to work on first', hint('Nothing in the log stands out.')));
  if (A && has(A.good)) right.push(panel('What was good', bullets(A.good, 'notes goodlist')));
  if (c.compared) (right.length && !(A && list(A.focus).length > 1) ? left : right).push(panel('Luck or play', luckBox(c)));
  if (left.length && right.length) out.push(el('div', { className: 'two' }, el.apply(null, ['div', null].concat(left)), el.apply(null, ['div', null].concat(right))));
  else out.push.apply(out, left.concat(right));

  const curve = curveBox(c);
  if (curve) out.push(panel('Damage over the fight', curve));

  const folds = [];
  if (c.compared && A && has(A.focus) && has(ev.costs)) folds.push(fold('costs', 'All estimated costs', costList(x)));
  if (A && has(A.phases)) folds.push(fold('phases', 'Parts of the fight', phaseTable(A.phases, !!x.sim)));
  folds.push(fold('facts', 'The fight in numbers', factTable(ev, !!x.sim), !c.compared));
  const seen = new Set(), notes = list(ev.notes).filter(function (n) { return !(x.record.noCasts && isCastNote(n)); }).concat(A ? list(A.notes) : []).filter(function (n) { return n && !seen.has(n) && seen.add(n); });
  if (notes.length) folds.push(fold('notes', 'Notes (' + notes.length + ')', bullets(notes), !c.compared));
  out.push(el.apply(null, ['div', { className: 'panel folds' }].concat(folds)));
  return out;
}

function scoreGrid(scores) {
  const ul = el('ul', { className: 'scores' });
  scores.forEach(function (q) {
    const v = Math.max(0, Math.min(100, Math.round(q.score)));
    ul.append(el('li', { title: q.text || null }, el('span', null, q.title), el('b', null, String(v), el('small', null, ' / 100')), hbar(v / 100, 'you')));
  });
  return ul;
}

function focusList(c, focus) {
  const ol = el('ol', { className: 'focus' });
  focus.slice(0, 5).forEach(function (f, i) {
    const times = list(f.times).filter(fin);
    const li = el('li', null, el('div', { className: 'line' }, el('b', null, f.title), el('span', null, f.dps > 0 ? 'about ' + dpsText(f.dps) + ' DPS' : '')));
    if (f.detail) li.append(el('p', null, f.detail));
    if (times.length) {
      const b = el('button', { type: 'button', className: 'linkish' }, 'Show ' + (times.length === 1 ? 'it' : 'the ' + times.length + ' moments') + ' in the timeline');
      b.setAttribute('data-k', 'focus' + i);
      b.addEventListener('click', function () { c.goTo({ title: f.title, times: times }); });
      li.append(b);
    }
    ol.append(li);
  });
  return ol;
}

function luckBox(c) {
  const x = c.x, A = x.A, box = el('div');
  const sp = A && A.split;
  if (sp && fin(sp.you)) {
    // with adds the replay plays your casts on the main target only: then your damage on it alone stands next to it
    const rp = x.review && x.review.replay, on = rp && rp.ok && fin(rp.youBossDps) && rp.left && rp.left.casts > 0 ? (rp.target && rp.target.name ? String(rp.target.name) : 'the main target') : '';
    // "You, all targets" is your whole DPS (the fight's tile), not the main target's
    const all = on && fin(x.ev && x.ev.dps) ? x.ev.dps : sp.you;
    const rows = [{ label: on ? 'You, all targets' : 'You', value: all, text: num(all), cls: 'you' }];
    if (on) rows.push({ label: 'You, on ' + on + ' alone', value: rp.youBossDps, text: num(rp.youBossDps), cls: 'you' });
    if (fin(sp.replay)) rows.push({ label: on ? 'Your casts on ' + on + ', average luck' : 'Your casts, average luck', value: sp.replay, text: num(sp.replay), cls: 'you faint' });
    if (fin(sp.sim)) rows.push({ label: 'The sim', value: sp.sim, text: num(sp.sim), cls: 'sim' });
    box.append(barRows(rows));
    if (sp.text) String(sp.text).split('\n').forEach(function (t) { if (t.trim()) box.append(el('p', null, t.trim())); });
    if (has(sp.reasons)) box.append(hint('Neither luck nor how you played:'), bullets(sp.reasons));
  } else {
    box.append(hint(x.reviewState === 'done' || x.reviewState === 'none' ? 'How much was luck is not known. ' + why(A, 'split') : waitText(x)));
  }
  return box;
}

// The sim's DPS over the last 10 seconds, from its average damage curve.
function rollingOf(mean, step) {
  const n = Math.max(1, Math.round(10 / step));
  return mean.map(function (v, i) { const k = Math.max(0, i - n); return i === k ? null : (v - mean[k]) / ((i - k) * step); });
}
function points(values, step, skip) {
  const out = [];
  list(values).forEach(function (v, i) { if (fin(v) && i * step >= (skip || 0)) out.push([i * step, v]); });
  return out;
}

let curveKind = 'sum';
function curveBox(c) {
  const x = c.x, A = x.A, you = A && A.curve;
  if (!you || !has(you.you)) return null;
  const step = you.step || 1, dur = x.record.dur, sim = x.review && x.review.curve, st = (x.review && x.review.step) || 1;
  const box = el('div'), a = el('button', { type: 'button', className: 'quiet' }, 'Total damage'), b = el('button', { type: 'button', className: 'quiet' }, 'DPS of the last 10 s'), holder = el('div');
  a.setAttribute('data-k', 'curvesum'); b.setAttribute('data-k', 'curvedps');
  function draw() {
    a.setAttribute('aria-pressed', curveKind === 'sum'); b.setAttribute('aria-pressed', curveKind !== 'sum');
    const sum = curveKind === 'sum', series = [{ name: 'You', cls: 'you', points: sum ? points(you.you, step) : points(you.rolling, step, 2) }];
    let band = null;
    if (sim && has(sim.mean)) {
      series.push({ name: 'The sim on average', cls: 'sim', points: sum ? points(sim.mean, st) : points(rollingOf(sim.mean, st), st, 2) });
      if (sum && has(sim.lo) && has(sim.hi)) band = { name: '8 of 10 sim fights', cls: 'sim', points: sim.lo.map(function (v, i) { return [i * st, v, sim.hi[i]]; }).filter(function (p) { return fin(p[1]) && fin(p[2]); }) };
    }
    const windows = sim ? list(you.worst).map(function (w) { return { from: w.from, to: w.to, label: clock(w.from) + ' to ' + clock(w.to) + ': ' + (fin(w.behind) ? num(w.behind) + ' damage behind the sim' : 'behind the sim') + (has(w.why) ? ' (' + w.why.join(', ') + ')' : '') }; }) : [];
    holder.replaceChildren(lineChart({ title: sum ? 'Total damage' : 'DPS of the last 10 seconds', text: 'Your damage over the fight' + (sim ? ' next to the sim.' : '.'), dur: dur, series: series, band: band, windows: windows, windowName: 'Lost most on the sim' }));
  }
  a.addEventListener('click', function () { curveKind = 'sum'; draw(); });
  b.addEventListener('click', function () { curveKind = 'dps'; draw(); });
  draw();
  box.append(el('div', { className: 'seg', role: 'group', ariaLabel: 'What the chart shows' }, a, b), holder);
  if (!sim && c.compared) box.append(hint(x.reviewState === 'done' ? '' : waitText(x)));
  return box;
}

function phaseTable(phases, withSim) {
  const anyActive = phases.some(function (p) { return fin(p.active); });
  return table([['Part'], ['From', 1], ['To', 1], ['DPS', 1]].concat(withSim ? [['Sim', 1]] : [], anyActive ? [['Casting', 1]] : [], anyActive && withSim ? [['Sim casting, whole fight', 1]] : []), phases.map(function (p) {
    return el('tr', null, el('th', { scope: 'row' }, p.name), td(at(p.from)), td(at(p.to)), td(fin(p.dps) ? num(p.dps) : '-'), withSim ? td(fin(p.simDps) ? num(p.simDps) : '-') : null,
      anyActive ? td(share(p.active)) : null, anyActive && withSim ? td(share(p.simActive)) : null);
  }));
}
function share(v) { return fin(v) ? Math.round(v <= 1 ? v * 100 : v) + '%' : '-'; }

function costList(x) {
  const costs = x.ev.costs || [], note = (x.A && x.A.costNote) || x.ev.costNote || '';
  if (!costs.length) return hint(x.simState === 'wait' ? 'Comes with the comparison.' : x.simState === 'failed' ? 'Needs the comparison with the sim.' : (x.ev.judged && x.ev.dotsJudged && /^What is left/.test(note) ? 'Nothing stands out. ' : '') + note);
  const max = costs.reduce(function (a, q) { return Math.max(a, q.dps || 0); }, 0) || 1, ul = el('ul', { className: 'costs' });
  costs.forEach(function (q) {
    const li = el('li', { className: 'cost' }, el('div', { className: 'line' }, el('b', null, q.title), el('span', null, q.dps > 0 ? 'about ' + dpsText(q.dps) + ' DPS' : '')));
    if (q.dps > 0) li.append(hbar(q.dps / max, 'you'));
    if (q.detail) li.append(el('p', null, q.detail));
    ul.append(li);
  });
  const box = el('div', null, ul);
  if (note) box.append(hint(note));
  return box;
}

function factTable(ev, withSim) {
  return table([[''], ['You', 1]].concat(withSim ? [['Sim', 1]] : []), list(ev.facts).map(function (f) {
    const you = td(cell(f.you), f.warn ? 'warn' : '');
    if (f.warn) you.append(' ', el('span', { className: 'warnmark', title: typeof f.warn === 'string' ? f.warn : 'Worth a look', role: 'img', ariaLabel: 'Worth a look' }, '▲'));
    const label = el('th', { scope: 'row' }, f.label);
    if (typeof f.warn === 'string') label.append(hint(f.warn));
    return el('tr', null, label, you, withSim ? td(cell(f.sim)) : null);
  }));
}

// --- Below the timeline: what lay between the casts ---------------------------------------
function betweenCasts(c) {
  const x = c.x, A = x.A, out = [];
  if (!A) return out;
  const w = A.waits, lines = [];
  if (w && fin(w.count) && w.count > 0) lines.push(el('p', null, 'From being free to the next cast: ' + secs(w.median) + ' in the middle, 9 of 10 within ' + secs(w.p90) + '. ' + num(w.over) + ' of ' + num(w.count) + ' waits were over 0.3 s' + (fin(w.total) ? ', ' + secs(w.total) + ' together.' : '.')));
  else if (why(A, 'waits')) lines.push(hint(why(A, 'waits')));
  const gaps = list(A.gaps).slice(0, 12), stopped = list(A.stopped);
  function jump(title, t, text, k) {
    const b = el('button', { type: 'button', className: 'linkish' }, text);
    b.setAttribute('data-k', k);
    b.addEventListener('click', function () { c.goTo({ title: title, times: [t] }); });
    return b;
  }
  if (gaps.length) lines.push(fold('gaps', 'Gaps (' + gaps.length + ')', table([['When', 1], ['How long', 1], ['After'], ['Before']], gaps.map(function (g, i) {
    return el('tr', null, el('td', { className: 'num' }, jump('Nothing cast', g.from, clock(g.from), 'gap' + i)), td(secs(g.seconds)), el('td', null, g.dead ? 'Dead' : g.after ? spellLabel(g.after, x.record, c.spells) : '-'), el('td', null, g.before ? spellLabel(g.before, x.record, c.spells) : '-'));
  })), true));
  if (stopped.length) lines.push(fold('stopped', 'Stopped casts (' + stopped.length + ')', table([['When', 1], ['Spell'], ['Stopped after', 1]], stopped.slice(0, 40).map(function (q, i) {
    return el('tr', null, el('td', { className: 'num' }, jump('Stopped cast', q.t, clock(q.t), 'stop' + i)), el('td', null, c.name(q.key, q.name)), td(secs(q.seconds)));
  }))));
  if (lines.length) out.push(panel.apply(null, ['Between the casts'].concat(lines)));
  return out;
}

// --- DoTs and cooldowns ----------------------------------------------------------------------
function dotsTab(c) {
  const x = c.x, A = x.A, dur = x.record.dur, out = [];
  if (!A) return [panel('DoTs and cooldowns', hint('This part could not be made for this fight.'))];
  const dots = list(A.dots), withSim = !!x.sim, win = x.ev && x.ev.dotWindow, part = !!(win && !win.full && has(win.spans));
  if (dots.length) {
    const box = [];
    if (part && win.why) box.push(el('p', { className: 'hint dotwhy' }, String(win.why)));
    const rows = (part ? [{ name: 'Time judged', cls: 'judged', intervals: win.spans.filter(function (v) { return fin(v[0]) && fin(v[1]); }).map(function (v) { return { start: v[0], end: v[1] }; }), points: [] }] : []).concat(dots.slice(0, 8).map(function (d) {
      // the times it really was on the boss, as the log has them
      return { name: c.name(d.key, d.name), cls: groupCls(d.key, c.spells), intervals: list(d.intervals).filter(function (v) { return fin(v.start) && fin(v.end); }), points: list(d.applications).filter(function (a) { return a.lostTicks > 0; }).map(function (a) { return { t: a.t, cls: 'lostfill', line: true }; }) };
    })).filter(function (q) { return q.intervals.length; });
    if (rows.length) {
      box.push(strips({ dur: dur, rows: rows, text: 'When each DoT was on the boss' + (part ? ', and the time they are judged in' : '') + '. The same numbers are in the table below.' }));
      const keys = (part ? [['box', 'judged', 'Time judged']] : []).concat(rows.some(function (q) { return q.points.length; }) ? [['tick', 'lostfill', 'Cast again too early, ticks lost']] : []);
      if (keys.length) box.push(legendOf(keys));
    }
    const anyAdds = dots.some(function (d) { return d.castsAdds > 0; }), judged = dots.some(function (d) { return fin(d.judgedUptime); });
    box.push(table([['DoT'], [judged ? 'Up, whole fight' : 'Up', 1]].concat(judged ? [['Up, time judged', 1]] : [], withSim ? [['Sim', 1]] : [], [['First', 1], ['Casts on it', 1]], anyAdds ? [['On adds', 1]] : [], [['Ticks lost', 1], ['Resisted', 1]]), dots.map(function (d) {
      const lost = d.lostTicks > 0, early = list(d.applications).filter(function (a) { return a.lostTicks > 0; });
      const lostCell = td('', lost ? 'warn' : '');
      if (early.length) {
        const b = el('button', { type: 'button', className: 'linkish' }, one(d.lostTicks));
        b.title = 'Show in the timeline'; b.setAttribute('data-k', 'lost' + d.key);
        b.addEventListener('click', function () { c.goTo({ title: c.name(d.key, d.name) + ' cast again too early', times: early.map(function (a) { return a.t; }) }); });
        lostCell.append(b);
      } else lostCell.append(one(d.lostTicks));
      return el('tr', null, el('th', { scope: 'row' }, icon(d.key, c.spells), c.name(d.key, d.name)), td(share(d.uptime)), judged ? td(share(d.judgedUptime)) : null, withSim ? td(share(d.simUptime)) : null, td(at(d.first)), td(one(d.casts)), anyAdds ? td(one(d.castsAdds)) : null, lostCell, td(one(d.resists)));
    })));
    // several bosses: how long each one had it
    const per = dots.filter(function (d) { return has(d.bosses); });
    if (per.length) box.push(el('h3', null, 'On each boss'), bullets(per.map(function (d) {
      return c.name(d.key, d.name) + ': ' + d.bosses.map(function (b) { return String(b.name) + ' ' + share(b.uptime); }).join(', ');
    })));
    const amp = dots.filter(function (d) { return d.amplified > 0; });
    if (amp.length) box.push(hint(amp.map(function (d) { return c.name(d.key, d.name) + ' cast again right after Amplify Curse ' + (d.amplified === 1 ? 'once' : d.amplified + ' times'); }).join('; ') + ': on purpose, so not counted as too early.'));
    const coe = x.ev && x.ev.coe, coeText = [];
    if (coe && fin(coe.other) && coe.other > 0) coeText.push('Another Warlock\'s Curse of the Elements was on the boss for ' + share(coe.other) + ' of the fight' + (coe.twice ? ', and yours as well: one of you can keep it up for both.' : '; yours is not needed then.'));
    if (coe && has(coe.replaced)) coeText.push('Yours was taken off by theirs ' + (coe.replaced.length === 1 ? 'at ' + clock(coe.replaced[0], true) : coe.replaced.length + ' times (first at ' + clock(coe.replaced[0], true) + ')') + '.');
    if (coeText.length) box.push(el('p', { className: 'hint' }, coeText.join(' ')));
    const all = dots.filter(function (d) { return has(d.applications); });
    if (all.length) box.push(fold('apps', 'Every time one landed on the boss', table([['When', 1], ['DoT'], ['Left on it', 1], ['Ticks lost', 1]], [].concat.apply([], all.map(function (d) {
      return d.applications.slice(0, 60).map(function (a) { return { t: a.t, row: el('tr', null, td(clock(a.t, true)), el('td', null, c.name(d.key, d.name)), td(fin(a.left) && a.left > 0 ? secs(a.left) : '-'), td(a.lostTicks > 0 ? one(a.lostTicks) : '-', a.lostTicks > 0 ? 'warn' : '')) }; });
    })).sort(function (a, b) { return a.t - b.t; }).map(function (q) { return q.row; }))));
    out.push(panel.apply(null, ['DoTs on the boss'].concat(box)));
  } else out.push(panel('DoTs on the boss', hint(A.dots ? 'None in this fight.' : why(A, 'dots', 'The log does not hold your debuffs on the boss.'))));

  const cds = list(A.cooldowns);
  if (!cds.length && why(A, 'cooldowns')) out.push(panel('Cooldowns', hint(why(A, 'cooldowns'))));
  if (cds.length) {
    const rows = cds.filter(function (q) { return has(q.times); }).slice(0, 10).map(function (q) { return { name: c.name(q.key, q.name), points: q.times.map(function (t) { return { t: t, cls: 'you' }; }) }; });
    out.push(panel('Cooldowns', rows.length ? strips({ dur: dur, rows: rows, text: 'When each cooldown was used. The same numbers are in the table below.' }) : null,
      table([['Cooldown'], ['Used', 1], ['Possible', 1]].concat(withSim ? [['Sim', 1]] : [], [['First', 1]]), cds.map(function (q) {
        const miss = q.missed > 0;
        return el('tr', null, el('th', { scope: 'row' }, icon(q.key, c.spells), c.name(q.key, q.name)), td(one(q.uses), miss ? 'behind' : ''), td(one(q.possible)), withSim ? td(one(q.simUses)) : null, td(at(q.first)));
      })), cds.some(function (q) { return q.missed > 0; }) ? hint('Orange: at least one use was missed.') : null));
  }
  const procs = list(A.procs);
  if (procs.length) out.push(panel('Procs', table([['Proc'], ['Gained', 1], ['Used', 1], ['Wasted', 1], ['Used after', 1]], procs.map(function (q) {
    return el('tr', null, el('th', { scope: 'row' }, icon(q.key, c.spells), c.name(q.key, q.name)), td(one(q.gained)), td(one(q.used)), td(one(q.wasted), q.wasted > 0 ? 'warn' : ''), td(secs(q.delay)));
  }))));
  const d = A.demon;
  if (d && (d.damage > 0 || d.simDamage > 0 || has(d.gaps))) {
    const facts = [];
    if (fin(d.damage)) facts.push(el('tr', null, el('th', { scope: 'row' }, 'Damage'), td(num(d.damage)), withSim ? td(fin(d.simDamage) ? num(d.simDamage) : '-') : null));
    if (fin(d.active)) facts.push(el('tr', null, el('th', { scope: 'row' }, 'Hitting'), td(share(d.active)), withSim ? td('-') : null));
    if (fin(d.first)) facts.push(el('tr', null, el('th', { scope: 'row' }, 'First hit'), td(clock(d.first)), withSim ? td('-') : null));
    const gaps = list(d.gaps).slice(0, 12);
    out.push(panel('Your demon', table([[''], ['You', 1]].concat(withSim ? [['Sim', 1]] : []), facts), gaps.length ? hint('Nothing from it: ' + gaps.map(function (g) { return clock(g.from) + ' to ' + clock(g.to); }).join(', ') + '.') : null));
  }
  return out;
}

function groupCls(key, spells) {
  const sp = spells[key], school = sp ? String(sp.school || '').toLowerCase() : '';
  return sp && (sp.kind === 'curse' || sp.kind === 'utility') ? 'c-support' : school === 'fire' ? 'c-fire' : school === 'shadow' ? 'c-shadow' : 'c-other';
}

// --- Spells -------------------------------------------------------------------------------------
function spellsTab(c) {
  const x = c.x, A = x.A, withSim = !!x.sim, out = [panel('Spells', spellTable(c, withSim))];
  const rows = A ? list(A.spells) : [];
  if (rows.length) {
    const simRates = rows.some(function (q) { return fin(q.simCrit) || fin(q.simAvgHit); });
    const heads = [['Spell'], ['A minute', 1], ['Crit', 1]].concat(simRates ? [['Sim', 1]] : [], [['Missed', 1]], simRates ? [['Sim', 1]] : [], [['Avg hit', 1]], simRates ? [['Sim', 1]] : [], [['Avg tick', 1]], simRates ? [['Sim', 1]] : [], [['Per second of casting', 1]]);
    out.push(panel('Every spell up close', table(heads, rows.map(function (q) {
      const n = function (v) { return fin(v) ? num(v) : '-'; };
      return el('tr', null, el('th', { scope: 'row' }, icon(q.key, c.spells), c.name(q.key, q.name)), td(one(fin(q.perMinute) ? Math.round(q.perMinute * 10) / 10 : null)), td(perc(q.critPct)), simRates ? td(perc(q.simCrit), 'dim') : null, td(perc(q.missPct)), simRates ? td(perc(q.simMiss), 'dim') : null,
        td(n(q.avgHit)), simRates ? td(n(q.simAvgHit), 'dim') : null, td(n(q.avgTick)), simRates ? td(n(q.simAvgTick), 'dim') : null, td(n(q.perCastSecond)));
    })), simRates ? null : c.compared ? hint(waitText(x)) : null));
  }
  const l = A && A.luck;
  if (l) {
    const body = [];
    const line = function (name, q) { if (q && fin(q.got) && fin(q.expected)) body.push(el('tr', null, el('th', { scope: 'row' }, name), td(one(q.got)), td(num(q.expected, 1)))); };
    line('Crits', l.crits); line('Misses and resists', l.misses);
    out.push(panel('Luck', body.length ? table([[''], ['You', 1], ['Expected', 1]], body) : null, fin(l.dps) && !l.text ? el('p', null, 'Worth about ' + signed(l.dps) + ' DPS (an estimate).') : null, l.text ? hint(l.text) : null));
  }
  return out;
}

function spellTable(c, withSim) {
  const x = c.x, rows = x.ev.spells || [];
  if (!rows.length) return hint('No damage in this fight.');
  const box = el('div', null, table([['Spell'], ['Casts', 1]].concat(withSim ? [['Sim', 1]] : [], [['Damage', 1]], withSim ? [['Sim', 1]] : [], [['Share', 1]]), rows.map(function (p) {
    const behind = withSim && p.behind ? ' behind' : '';
    return el('tr', null, el('th', { scope: 'row' }, icon(p.key, c.spells), c.name(p.key, p.name)),
      td(cell(p.casts), behind), withSim ? td(cell(fin(p.simCasts) ? Math.round(p.simCasts * 10) / 10 : p.simCasts)) : null, td(p.dmg > 0 ? num(p.dmg) : '-', behind), withSim ? td(p.simDmg == null ? '-' : num(p.simDmg)) : null,
      td(p.dmg > 0 && fin(p.share) ? (p.share <= 1 ? Math.round(p.share * 1000) / 10 : Math.round(p.share * 10) / 10) + '%' : '-'));
  })));
  if (withSim && rows.some(function (p) { return p.behind; })) box.append(hint('Orange: clearly behind the sim.'));
  return box;
}

// --- Opener ---------------------------------------------------------------------------------------
function openerTab(c) {
  const x = c.x, op = x.A && x.A.opener, you = op ? list(op.you) : [], sim = op ? list(op.sim) : [];
  if (!you.length && !sim.length) return [panel('Opener', hint(why(x.A, 'opener', 'No casts in the first 20 seconds.')))];
  const rows = [];
  if (you.length) rows.push({ name: 'You', intervals: castBars(you, x.record.casts, c.spells) });
  if (sim.length) rows.push({ name: 'The sim', intervals: castBars(sim, x.sim && x.sim.sample, c.spells) });
  const stopped = function (q) { return q.status === 'stopped'; };
  const lanes = strips({ dur: Math.min(20, x.record.dur), rows: rows, text: 'The casts of the first 20 seconds. The list below has them all.' });
  const body = [], n = Math.max(you.length, sim.length);
  for (let i = 0; i < n; i++) {
    const a = you[i], b = sim[i];
    body.push(el('tr', null, a ? td(clock(a.t, true)) : el('td'), a ? el('td', stopped(a) ? { className: 'warntext' } : null, icon(a.key, c.spells), c.name(a.key, a.name) + (stopped(a) ? ' (stopped)' : '')) : el('td'),
      sim.length ? b ? td(clock(b.t, true)) : el('td') : null, sim.length ? b ? el('td', null, icon(b.key, c.spells), c.name(b.key, b.name)) : el('td') : null));
  }
  const op1 = x.ev && x.ev.opener, first = op1 && fin(op1.first) ? op1.first : you.length ? you[0].t : null;
  const start = fin(first) ? el('p', null, 'Your first cast: ' + clock(first, true) + ' after the pull' + (op1 && op1.late ? '. Waiting for the tank is normal in a raid; the time before it is counted on its own, not as a gap.' : '.')) : null;
  return [panel('Opener: the first 20 seconds', start, lanes, legendOf([['box', 'c-shadow', 'Shadow'], ['box', 'c-fire', 'Fire'], ['box', 'c-support', 'Curses and other spells'], ['box', 'c-other', 'Other']]),
    table([['', 1], ['You']].concat(sim.length ? [['', 1], ['The sim (one fight)']] : []), body),
    sim.length ? hint('The sim shows one of its fights. Another order can be as good; big differences are worth a look.') : c.compared ? hint(waitText(x)) : null)];
}

function castBars(items, full, spells) {
  return items.map(function (q, i) {
    const f = list(full).find(function (z) { return z.key === q.key && Math.abs(z.t - q.t) < 0.06; }), next = items[i + 1];
    let end = f && f.end > f.t + 0.05 ? f.end : q.t + 0.5;
    if (next && next.t > q.t) end = Math.min(end, next.t);
    return { start: Math.max(0, q.t), end: Math.max(q.t + 0.15, end), cls: q.status === 'stopped' ? 'stopped' : groupCls(q.key, spells) };
  });
}

// --- Mana -------------------------------------------------------------------------------------------
function manaTab(c) {
  const x = c.x, M = x.A && x.A.mana;
  if (!M || !has(M.curve)) return [panel('Mana', hint(why(x.A, 'mana', 'The log does not hold your mana in this fight.')))];
  const you = M.curve.map(function (p) { return [p.t, p.pct]; }), series = [{ name: 'You', cls: 'you', points: you }];
  const mean = x.review && x.review.mana && x.review.mana.mean, st = (x.review && x.review.step) || 1;
  if (has(mean) && mean[0] > 0) series.push({ name: 'The sim on average', cls: 'sim', points: points(mean.map(function (v) { return Math.min(100, 100 * v / mean[0]); }), st) });
  const taps = list(M.taps).filter(function (t) { return fin(t.t); });
  const pctAt = function (t) { let best = null; you.forEach(function (p) { if (best === null || Math.abs(p[0] - t.t) < Math.abs(best[0] - t.t)) best = p; }); return best ? best[1] : null; };
  const marks = taps.slice(0, 80).map(function (t) { const v = fin(t.manaPct) ? t.manaPct : pctAt(t); return { t: t.t, v: v, name: t.over ? 'Life Tap with little room for it' : 'Life Tap', cls: t.over ? 'tapover' : 'tap', label: 'Life Tap at ' + clock(t.t) + (fin(v) ? ', ' + Math.round(v) + '% mana' : '') }; });
  const facts = [];
  if (fin(M.low)) facts.push(['Lowest', perc(M.low, 0)]);
  if (fin(M.end)) facts.push(['At the end', perc(M.end, 0)]);
  if (M.dry >= 0.5) facts.push(['Too low to cast for', secs(M.dry)]);
  facts.push(['Life Taps', String(taps.length) + (x.sim && fin(x.sim.lifeTaps) ? ' (the sim: ' + one(Math.round(x.sim.lifeTaps * 10) / 10) + ')' : '')]);
  return [panel('Mana', lineChart({ title: 'Mana, % of the maximum', text: 'Your mana over the fight.', dur: x.record.dur, max: 100, fmt: function (v) { return Math.round(v) + '%'; }, series: series, marks: marks }),
    table([[''], ['', 1]], facts.map(function (f) { return el('tr', null, el('th', { scope: 'row' }, f[0]), td(f[1])); })),
    series.length > 1 ? hint('The sim: share of its mana at the pull.') : null)];
}

// --- What if ---------------------------------------------------------------------------------------------
const GROUPS = [['buffs', 'Consumables you did not use'], ['raid', 'Buffs and debuffs from others that were missing'], ['stats', 'A little more of a stat'], ['builds', 'Other builds, same gear and buffs'], ['race', 'Other races']];
function whatIfTab(c) {
  const x = c.x, go = el('button', { type: 'button', className: 'primary' }, 'Work it out'), stop = el('button', { type: 'button', className: 'quiet', hidden: true }, 'Stop');
  const line = el('p', { className: 'hint', role: 'status' }), result = el('div');
  go.addEventListener('click', function () { c.o.startWhatIf(); });
  stop.addEventListener('click', function () { c.o.stopWhatIf(); go.focus(); });
  const root = panel('What if', el('p', null, 'The sim plays this fight again with one thing changed at a time: a missing buff, a little more of a stat, another build. It takes a moment.'), el('div', { className: 'actions' }, go, stop), line, result);
  let shown = null;
  function update() {
    const w = x.wi || {}, run = w.state === 'run', was = document.activeElement === go;
    go.hidden = run; stop.hidden = !run;
    if (run && was) stop.focus();
    go.disabled = !x.sim;
    go.textContent = w.result ? 'Work it out again' : 'Work it out';
    line.textContent = run ? (w.progress > 0 ? 'The sim is working… ' + Math.round(100 * w.progress) + '%' : 'The sim is working…') : w.state === 'failed' ? w.text || 'That did not work.' : !x.sim ? waitText(x) : '';
    if (shown !== (w.result || null)) { shown = w.result || null; result.replaceChildren.apply(result, shown ? whatIfRows(shown) : []); }
  }
  return { root: root, update: update };
}

function whatIfRows(w) {
  const rows = list(w.rows).filter(function (q) { return fin(q.delta); }), out = [], known = GROUPS.map(function (g) { return g[0]; });
  const base = fin(w.base) ? w.base : w.base && fin(w.base.dps) ? w.base.dps : null;
  if (base !== null) out.push(hint('Compared with ' + num(base) + ' DPS, the sim with your character and buffs.'));
  if (!rows.length) out.push(hint('Nothing to change: the sim knows nothing that was missing.'));
  GROUPS.concat(rows.some(function (q) { return known.indexOf(q.group) < 0; }) ? [['', 'More']] : []).forEach(function (g) {
    const mine = rows.filter(function (q) { return g[0] ? q.group === g[0] : known.indexOf(q.group) < 0; });
    if (!mine.length) return;
    out.push(el('h3', null, g[1]), deltaRows(mine.sort(function (a, b) { return b.delta - a.delta; }).map(function (q) {
      const small = q.sure === false || (fin(q.err) && Math.abs(q.delta) <= 2 * q.err), note = String(q.note || '').replace('With the same gear and buffs.', '').trim();     // the heading says that
      return { label: q.title, value: q.delta, small: small, text: signed(q.delta) + ' DPS', note: [fin(q.err) ? '± ' + (2 * q.err < 0.05 ? 'less than 0.1' : dpsText(2 * q.err)) + (small && note.indexOf('margin of error') < 0 ? ', within the margin of error.' : '.') : '', note].filter(Boolean).join(' ') };
    })));
  });
  list(w.notes).slice(0, 6).forEach(function (n) { out.push(hint(String(n))); });
  if (rows.length) out.push(hint('Estimates of the sim for this fight, one target, no moving. Changes do not simply add up. The bars of each part have their own scale.'));
  return out;
}

// --- Compare ---------------------------------------------------------------------------------------------------
function compareTab(c) {
  const x = c.x, api = c.o.compare;
  if (!api) return { root: el('div'), update: function () {}, say: function () {} };
  const root = el('div'), controls = panel('Compare'), result = el('div'), line = el('p', { className: 'hint', role: 'status' }), choice = el('div');
  const groups = api.groups(), sel = el('select', { id: 'cmpPick' });
  sel.append(el('option', { value: '' }, 'Choose'));
  groups.forEach(function (g) { const og = el('optgroup', { label: g.title }); g.items.forEach(function (i) { og.append(el('option', { value: i.value }, i.label)); }); sel.append(og); });
  sel.addEventListener('change', function () { if (sel.value) api.pick(sel.value); });
  const input = el('input', { id: 'cmpLink', type: 'text', inputMode: 'url', autocomplete: 'off', spellcheck: false, maxLength: 600 }), go = el('button', { type: 'submit' }, 'Compare'), form = el('form', { noValidate: true, className: 'cmpform' },
    el('label', { htmlFor: 'cmpLink' }, 'Another Warcraft Logs link'), el('div', { className: 'linkrow' }, input, go));
  form.addEventListener('submit', function (e) { e.preventDefault(); sel.value = ''; api.link(input.value); });
  controls.append(hint('Put this fight next to another one.'));
  if (groups.length) controls.append(el('div', { className: 'fields' }, el('div', { className: 'field' }, el('label', { htmlFor: 'cmpPick' }, 'From this report'), sel)));
  else controls.append(hint('This report holds no other Warlock in this fight and no second try at this boss.'));
  if (api.link) controls.append(form);
  controls.append(choice, line);
  root.append(controls, result);
  let key = null;
  function say() {
    const m = x.cmp || {};
    line.textContent = m.state === 'load' ? m.text || 'Loading…' : m.state === 'failed' ? m.text || 'That did not work.' : m.state === 'done' && m.text ? m.text : '';
    line.className = m.state === 'failed' ? 'warntext' : 'hint';
  }
  function update() {
    const m = x.cmp || {};
    say();
    if (m.state === 'choose' && m.choices) {
      const w = el('select', { id: 'cmpWho' }), f = el('select', { id: 'cmpFight' }), ok = el('button', { type: 'button' }, 'Compare these');
      m.choices.warlocks.forEach(function (q) { w.append(el('option', { value: String(q.id), selected: q.id === m.choices.who }, q.name + (q.server ? ' - ' + q.server : ''))); });
      const fill = function () {
        f.replaceChildren();
        m.choices.fights(Number(w.value)).forEach(function (q) { f.append(el('option', { value: q.uid, selected: q.uid === m.choices.fight }, q.name + ', ' + clock((q.end - q.start) / 1000) + (q.encounterID > 0 ? q.kill ? ', kill' : ', wipe' : ''))); });
        ok.disabled = !f.options.length;
      };
      w.addEventListener('change', fill); fill();
      ok.addEventListener('click', function () { api.choose(Number(w.value), f.value); });
      if (key !== m.choices) { key = m.choices; choice.replaceChildren(el('div', { className: 'fields' }, el('div', { className: 'field' }, el('label', { htmlFor: 'cmpWho' }, 'Warlock'), w), el('div', { className: 'field' }, el('label', { htmlFor: 'cmpFight' }, 'Fight'), f), ok)); }
    } else { key = null; choice.replaceChildren(); }
    if (m.entry && m.state === 'done') refill(result, compareResult(c, m)); else result.replaceChildren();
  }
  return { root: root, update: update, say: say };
}

function short(text, n) { const t = String(text || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; }

function compareResult(c, m) {
  const x = c.x, b = m.entry, C = m.result, names = (C && C.names) || {}, aName = short(names.a || 'This fight', 26), bName = short(names.b || 'The other', 26), out = [];
  if (!C) return [panel('Side by side', hint('These two fights could not be put next to each other.'))];
  const box = [];
  if (C.text) box.push(el('p', null, C.text));
  if (has(C.caveats)) box.push(el('div', { className: 'notice' }, el('b', null, 'Compare with care'), bullets(C.caveats)));
  const win = function (q, side) { return q.better === side ? 'best' : ''; };
  if (has(C.rows)) box.push(table([[''], [aName, 1], [bName, 1]], C.rows.map(function (q) {
    return el('tr', null, el('th', { scope: 'row' }, q.label), td(cell(q.a), win(q, 'a')), td(cell(q.b), win(q, 'b')));
  })), C.rows.some(function (q) { return q.better === 'a' || q.better === 'b'; }) ? hint(C.hint || 'Bold: the better of the two.') : null);
  out.push(panel.apply(null, ['Side by side'].concat(box)));
  const cv = C.curve;
  if (cv && (has(cv.a) || has(cv.b))) {
    const step = cv.step || 1, dur = Math.max(x.record.dur, b.record.dur);
    out.push(panel('Damage over the fight', lineChart({ title: 'Total damage', text: 'The total damage of both fights.', dur: dur, series: [{ name: aName, cls: 'you', points: points(cv.a, step) }, { name: bName, cls: 'other', points: points(cv.b, step) }] })));
  }
  const label = function (q) { return el('th', { scope: 'row' }, icon(q.key, c.spells), q.name || c.name(q.key)); };
  const early = function (v) { return v > 0 ? ', ' + one(v) + (v === 1 ? ' tick lost' : ' ticks lost') + (C.perMinute ? ' a minute' : '') : ''; };
  if (has(C.dots)) out.push(panel('DoTs on the boss', table([['DoT'], [aName, 1], [bName, 1]], C.dots.map(function (q) {
    return el('tr', null, label(q), td(share(q.a) + early(q.aEarly), win(q, 'a')), td(share(q.b) + early(q.bEarly), win(q, 'b')));
  }))));
  if (has(C.spells)) out.push(panel('Spells', table([['Spell'], [aName + ', DPS', 1], [bName + ', DPS', 1], ['Casts a minute', 1], ['', 1], ['Crit', 1], ['', 1]], C.spells.slice(0, 20).map(function (q) {
    const r = function (v) { return one(fin(v) ? Math.round(v * 10) / 10 : null); };
    return el('tr', null, label(q), td(r(q.aDps)), td(r(q.bDps)), td(r(q.aPerMinute)), td(r(q.bPerMinute)), td(perc(q.aCrit, 0)), td(perc(q.bCrit, 0)));
  })), hint('Where a column has two numbers, the first is ' + aName + '.')));
  const op = C.opener;
  if (op && (has(op.a) || has(op.b))) {
    const A = list(op.a), B = list(op.b), rows = [];
    for (let i = 0; i < Math.max(A.length, B.length); i++) rows.push(el('tr', null, A[i] ? td(clock(A[i].t, true)) : el('td'), el('td', null, A[i] ? c.name(A[i].key, A[i].name) : ''), B[i] ? td(clock(B[i].t, true)) : el('td'), el('td', null, B[i] ? c.name(B[i].key, B[i].name) : '')));
    out.push(panel('Opener', fin(op.same) && op.same > 0 ? hint(op.same === 1 ? 'The first cast is the same.' : 'The first ' + op.same + ' casts are the same.') : null, table([['', 1], [aName], ['', 1], [bName]], rows)));
  }
  return out;
}

// --- The raid --------------------------------------------------------------------------------------------------------
// o: { list, sum (evaluateRaid), R (raidReview or null), current, tab, onTab(id), onPick(x), onCell(x, problem id) }
export function raidTabs(o) {
  const frag = document.createDocumentFragment(), R = o.R;
  frag.append(el('h2', { id: 'raidTitle' }, 'All fights'));
  const ready = o.list.every(function (x) { return x.simState !== 'wait'; });
  const matrix = R && R.matrix && has(R.matrix.rows) && has(R.matrix.cols) ? R.matrix : null, scores = R && has(R.scores);
  const items = [{ id: 'table', title: 'Fights' }, { id: 'work', title: 'What to work on' }];
  if (matrix) items.push({ id: 'heat', title: 'Where it was lost' });
  if (scores) items.push({ id: 'scores', title: 'Scores' });
  const make = {
    table: function () { return [raidView(o.list, o.sum, o.current, o.onPick)]; },
    work: function () { return workList(o, ready); },
    heat: function () {
      const cols = matrix.cols, find = function (k) { return o.list.find(function (x) { return x.record.uid === cols[k].uid; }); };
      return [hint('DPS lost to each problem (estimates). Click a number for that fight.'), heatTable({ corner: 'Problem', rows: matrix.rows.map(function (q) { return q.title; }), cols: cols.map(function (q) { return colOf(o.list, q.uid, q.name); }), cells: matrix.cells, fmt: function (v) { return v > 0 ? dpsText(v) : '0'; },
        on: o.current ? cols.findIndex(function (q) { return q.uid === o.current.record.uid; }) : -1, onCell: function (r, k) { const x = find(k); if (x) o.onPick(x); } })];
    },
    scores: function () { return scoreTable(o, R); }
  };
  const bar = tabs({ label: 'All fights', items: items, onShow: function (id, p, byUser) { if (byUser) o.onTab(id); p.replaceChildren.apply(p, make[id]().filter(Boolean)); } });
  frag.append(bar.root);
  bar.select(o.tab || 'table', false);
  return frag;
}

function workList(o, ready) {
  const R = o.R, out = [], focus = R ? list(R.focus) : [];
  if (focus.length) {
    const ol = el('ol', { className: 'focus' });
    focus.slice(0, 6).forEach(function (f) {
      const v = fin(f.dps) ? f.dps : f.avgDps;
      ol.append(el('li', null, el('div', { className: 'line' }, el('b', null, f.title), el('span', null, v > 0 ? 'about ' + dpsText(v) + ' DPS' : '')), f.detail ? el('p', null, f.detail) : fin(f.count) ? el('p', null, 'In ' + f.count + ' of ' + o.list.length + ' fights') : null));
    });
    out.push(ol);
  }
  const name = function (v) { return v && typeof v === 'object' ? v.name || v.title : v; };
  const extra = [];
  if (R && R.best) extra.push('Best: ' + name(R.best) + (fin(R.best.pct) ? ' (' + pctText(R.best.pct) + ' of the sim)' : '') + '.');
  if (R && R.worst) extra.push('Furthest behind: ' + name(R.worst) + (fin(R.worst.pct) ? ' (' + pctText(R.worst.pct) + ' of the sim)' : '') + '.');
  if (R && R.trend) extra.push(typeof R.trend === 'string' ? R.trend : R.trend.text || '');
  if (extra.filter(Boolean).length) out.push(el('p', { className: 'hint' }, extra.filter(Boolean).join(' ')));
  const rep = list(o.sum.repeated);
  if (rep.length) out.push(el('div', { className: 'repeat' }, el('h3', null, 'What repeats'), bullets(rep.map(function (q) { return q.title + ': in ' + q.count + ' of ' + o.list.length + ' fights' + (q.avgDps > 0 ? ', about ' + dpsText(q.avgDps) + ' DPS each time' : ''); }))));
  if (!out.length) out.push(hint(ready ? 'Nothing shows up in several fights.' : 'Comes with the comparison.'));
  return out;
}

function scoreTable(o, R) {
  // one row per score, one column per fight; a score no fight has (no demon, say) is left out
  const rows = list(R.scores).filter(function (q) { return fin(q.score) || list(q.list).some(function (z) { return fin(z.score); }); });
  const on = o.current ? o.current.record.uid : null;
  const head = el('tr', null, el('th', { scope: 'col' }, 'Score'), el('th', { scope: 'col', className: 'num' }, 'All'));
  o.list.forEach(function (x) { head.append(colHead(colOf(o.list, x.record.uid, x.record.name), x.record.uid === on)); });
  return [el('div', { className: 'scroll' }, el('table', { className: 'fighttable' }, el('thead', null, head), el.apply(null, ['tbody', null].concat(rows.map(function (q) {
    return el.apply(null, ['tr', null, el('th', { scope: 'row' }, q.title), td(one(fin(q.score) ? Math.round(q.score) : null))].concat(o.list.map(function (x) { const v = list(q.list).find(function (z) { return z.uid === x.record.uid; }); return td(v && fin(v.score) ? String(Math.round(v.score)) : '-'); })));
  }))))), rows.length < list(R.scores).length ? hint('Scores no fight has are left out.') : null];
}

// The column of one fight in the raid's tables: its name, which pull of that boss, and whether it was a wipe.
function colOf(all, uid, name) {
  const pulls = pullsOf(all.map(function (x) { return x.record; })), x = all.find(function (y) { return y.record.uid === uid; });
  const pull = pullText(pulls.get(uid)), wipe = !!x && x.record.encounterID > 0 && !x.record.kill;
  return { name: name || (x && x.record.name) || 'Fight', note: [pull, wipe ? 'wipe' : ''].filter(Boolean).join(', '), wipe: wipe };
}
