// Building blocks of the page: small DOM helpers and the parts of the result (report head, raid, fight, character).
// Everything from a log goes in as a text node. No HTML strings anywhere.
import { BUILDS, RACES, GEAR_MODES, BUFF_MODES, GEAR_STATS, TALENTS, makeCharacter, talentSplit } from './character.js';

export function el(tag, props, ...children) {
  const n = document.createElement(tag);
  for (const k in props || {}) {
    const v = props[k];
    if (v == null) continue;
    if (k === 'className') n.className = v;
    else if (/^aria[A-Z]/.test(k)) n.setAttribute('aria-' + k.slice(4).toLowerCase(), v);
    else if (k === 'role') n.setAttribute('role', v);
    else if (k in n) n[k] = v;
    else n.setAttribute(k, v);
  }
  children.forEach(function (c) { if (c != null && c !== false) n.append(c); });
  return n;
}

// 83.4 -> "1:23", with tenths "1:23.4"
export function clock(t, tenths) {
  const neg = t < -0.04, a = Math.abs(t), r = tenths ? Math.round(a * 10) / 10 : Math.round(a);
  const m = Math.floor(r / 60), s = r - m * 60;
  return (neg ? '-' : '') + m + ':' + (tenths ? (s < 9.95 ? '0' : '') + s.toFixed(1) : (s < 10 ? '0' : '') + s);
}

export function num(x, digits) {
  if (typeof x !== 'number' || !isFinite(x)) return '';
  return x.toLocaleString('en-US', { minimumFractionDigits: digits || 0, maximumFractionDigits: digits || 0 });
}
export function pctText(x) { return typeof x === 'number' && isFinite(x) ? Math.round(x) + '%' : ''; }
function dpsText(x) { return num(x, Math.abs(x) < 100 ? 1 : 0); }

// The log's own name first: Classic has other names for some spells.
export function spellName(key, name, spells) {
  return name || (key && spells && spells[key] && spells[key].name) || (key ? plainName(key) : 'Unknown spell');
}

// improvedBaneOfAgony -> Improved Bane of Agony
function plainName(key) {
  const t = String(key).replace(/^.*:/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/ (Of|And|The) /g, function (w) { return w.toLowerCase(); });
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function icon(key, spells) {
  const src = key && spells && spells[key] && spells[key].icon;
  return typeof src === 'string' && /^data:image\//.test(src) ? el('img', { className: 'icon', src: src, alt: '' }) : null;
}

function resultTag(f) {
  if (f.encounterID === 0) return el('span', { className: 'tag part' }, 'Other');
  if (f.kill) return el('span', { className: 'tag kill' }, 'Kill');
  const left = typeof f.bossPct === 'number' && isFinite(f.bossPct) ? ' at ' + Math.round(f.bossPct) + '%' : '';
  return el('span', { className: 'tag wipe' }, 'Wipe' + left);
}

function seconds(f) { return (f.end - f.start) / 1000; }

// --- Report head: title, Warlock picker, fights -----------------------------
// o: { rep, player, fights (that can be picked), picked:Set of uid, onPlayer(id), onFights([uid]) }
export function reportHead(o) {
  const rep = o.rep, frag = document.createDocumentFragment();
  frag.append(el('h2', { id: 'reportTitle', tabIndex: -1 }, rep.title || 'Report ' + rep.code));
  const when = rep.startTime ? new Date(rep.startTime).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '';
  const zone = rep.zone && (rep.zone.name || (typeof rep.zone === 'string' ? rep.zone : ''));
  frag.append(el('p', { className: 'meta' }, [zone, when, gameName(rep.game)].filter(Boolean).join(' · ')));

  const pickBox = el('div', { className: 'fields' });
  const select = el('select', { id: 'warlock' });
  if (!o.player) select.append(el('option', { value: '' }, 'Choose a Warlock'));
  rep.warlocks.forEach(function (w) {
    const n = rep.fights.filter(function (f) { return f.encounterID > 0 && w.fights && w.fights.indexOf(f.uid) >= 0; }).length;   // trash is not counted
    select.append(el('option', { value: String(w.id), selected: !!o.player && o.player.id === w.id },
      w.name + (w.server ? ' - ' + w.server : '') + (n ? ' (' + n + (n === 1 ? ' boss fight)' : ' boss fights)') : '')));
  });
  select.addEventListener('change', function () { if (select.value) o.onPlayer(Number(select.value)); });
  pickBox.append(el('div', { className: 'field' }, el('label', { htmlFor: 'warlock' }, 'Warlock'), select));
  frag.append(pickBox);
  if (!o.player) { frag.append(el('p', { className: 'hint pickhint' }, 'There are several Warlocks in this report. Choose the one to look at.')); return frag; }

  const set = el('fieldset', { className: 'fieldset' }, el('legend', null, 'Boss fights'));
  const chips = el('div', { className: 'chips' }), boxes = [];
  o.fights.forEach(function (f) {
    const box = el('input', { type: 'checkbox', value: f.uid, checked: o.picked.has(f.uid) });
    boxes.push(box);
    chips.append(el('label', { className: 'chip' }, box, el('span', null, f.name + ' '), el('small', null, clock(seconds(f)) + (f.encounterID > 0 ? (f.kill ? ', kill ' : ', wipe ') : ' ')),
      f.parentName ? el('small', null, f.parentName) : null));
  });
  if (!o.fights.length) chips.append(el('p', { className: 'hint' }, 'This Warlock is in none of the boss fights of this report.'));
  set.append(chips);
  frag.append(set);

  const load = el('button', { type: 'button', className: 'primary' }, 'Check these fights');
  const all = el('button', { type: 'button', className: 'quiet' }, 'All'), kills = el('button', { type: 'button', className: 'quiet' }, 'Kills only');
  function chosen() { return boxes.filter(function (b) { return b.checked; }).map(function (b) { return b.value; }); }
  function same() { const c = chosen(); return c.length === o.picked.size && c.every(function (u) { return o.picked.has(u); }); }
  function sync() { load.disabled = !chosen().length || (same() && !o.stale); }
  boxes.forEach(function (b) { b.addEventListener('change', sync); });
  all.addEventListener('click', function () { boxes.forEach(function (b) { b.checked = true; }); sync(); });
  kills.addEventListener('click', function () {
    boxes.forEach(function (b, i) { b.checked = !!o.fights[i].kill; }); sync();
  });
  load.addEventListener('click', function () { o.onFights(chosen()); });
  sync();
  if (o.fights.length > 1 || o.stale) frag.append(el('div', { className: 'actions' }, load, o.fights.length > 1 ? all : null, o.fights.length > 1 ? kills : null));
  return frag;
}

export function gameName(game) {
  return { forever: 'WoW: Forever', vanilla: 'Classic Era', classic: 'Classic', fresh: 'Classic Fresh', sod: 'Season of Discovery', retail: 'Retail' }[game] || (game ? 'Other game version' : '');
}

// --- A whole raid -------------------------------------------------------------
// list: [{ record, ev, simState:'none'|'wait'|'done'|'failed' }], sum = evaluateRaid's result
export function raidView(list, sum, current, onPick) {
  const frag = document.createDocumentFragment();
  const withSim = list.some(function (x) { return x.simState !== 'none'; });
  frag.append(el('h2', { id: 'raidTitle' }, 'All fights'));
  const head = el('tr', null, th('Boss'), th('Result'), th('Time', true), th('DPS', true), withSim ? th('Sim', true) : null, withSim ? th('% of sim', true) : null,
    withSim ? th('Biggest cost') : null);
  const body = el('tbody');
  list.forEach(function (x) {
    const r = x.record, ev = x.ev, top = ev.costs && ev.costs[0];
    const open = el('button', { type: 'button', className: 'linkish' }, r.name);
    const tr = el('tr', { className: 'go' + (x === current ? ' on' : '') }, el('th', { scope: 'row' }, open), el('td', null, resultTag(r)),
      td(clock(r.dur)), td(num(ev.dps)), withSim ? simCell(x, num(ev.simDps)) : null, withSim ? simCell(x, pctText(ev.pct)) : null,
      withSim ? el('td', null, top ? top.title + ' (about ' + dpsText(top.dps) + ' DPS)' : x.simState === 'wait' ? '' : !ev.judged ? 'Not judged' : ev.dotsJudged ? 'Nothing stands out' : 'DoTs not judged') : null);
    if (x === current) open.setAttribute('aria-current', 'true');
    tr.addEventListener('click', function () { onPick(x); });      // the button inside bubbles up to here
    body.append(tr);
  });
  const time = list.reduce(function (a, x) { return a + x.record.dur; }, 0);
  const mean = function (get) {                                       // weighted by fight time
    let sum = 0, w = 0;
    list.forEach(function (x) { const v = get(x.ev); if (typeof v === 'number' && isFinite(v)) { sum += v * x.record.dur; w += x.record.dur; } });
    return w ? sum / w : null;
  };
  const you = mean(function (e) { return e.dps; }), sims = mean(function (e) { return e.simDps; }), ready = list.every(function (x) { return x.simState !== 'wait'; });
  const foot = el('tfoot', null, el('tr', null, el('th', { scope: 'row' }, 'Average'), el('td'), td(clock(time / list.length)), td(num(you)),
    withSim ? td(ready ? num(sims) : '…') : null, withSim ? td(ready ? pctText(sum.avgPct) || '-' : '…') : null, withSim ? el('td') : null));
  frag.append(el('div', { className: 'scroll' }, el('table', null, el('thead', null, head), body, foot)));
  frag.append(el('p', { className: 'hint' }, 'Click a fight for its details. Averages count longer fights more.' + (withSim && ready && sum.avgOf ? ' The average % of the sim is over the ' + sum.avgOf + '.' : '')));
  const rep = el('div', { className: 'repeat' }, el('h3', null, 'What repeats'));
  if (sum.repeated && sum.repeated.length) {
    const ul = el('ul', { className: 'notes' });
    sum.repeated.forEach(function (c) {
      ul.append(el('li', null, c.title + ': in ' + c.count + ' of ' + list.length + ' fights' + (c.avgDps > 0 ? ', about ' + dpsText(c.avgDps) + ' DPS each time' : '')));
    });
    rep.append(ul);
  } else rep.append(el('p', { className: 'hint' }, ready ? 'Nothing shows up in several fights.' : 'Comes with the comparison.'));
  frag.append(rep);
  return frag;
}

function th(text, right) { return el('th', { scope: 'col', className: right ? 'num' : null }, text); }
function td(text, cls) { return el('td', { className: 'num' + (cls ? ' ' + cls : '') }, text); }
function simCell(x, text) { return x.simState === 'wait' && !x.sim ? td('…', 'wait') : td(text || '-'); }

// --- One fight --------------------------------------------------------------------
// x: { record, ev, simState, simText }, o: { spells, timeline (element) }   returns { root, update(), say() }; update keeps the timeline, say is the sim's line only
export function fightView(x, o) {
  const r = x.record, root = document.createDocumentFragment(), compared = x.simState !== 'none';
  const head = el('div', { className: 'panel' }), middle = el('div', { className: compared ? 'two' : null }), spells = el('div', { className: 'panel' }), notes = el('div', { className: 'panel' });
  const status = el('p', { className: 'hint simline' }), tiles = el('div', { className: 'tiles' });
  head.append(el('div', { className: 'fighthead' }, el('h2', { id: 'fightTitle', tabIndex: -1 }, r.name), ' ', resultTag(r),
    ' ', el('span', { className: 'hint' }, r.player && r.player.name ? r.player.name : '')), tiles);
  if (compared || x.simText) head.append(status);
  const isCastNote = function (n) { return /^This log holds no casts/.test(n); };          // said at the top instead of in the notes
  if (r.noCasts) head.append(el('p', { className: 'notice castnote' }, (x.ev.notes || []).find(isCastNote) || 'This log holds no casts for this fight, so your casting cannot be judged.'));
  root.append(head, middle, el('div', { className: 'panel' }, el('h2', null, 'Timeline'), o.timeline), spells, notes);

  function say() { if (status.textContent !== simLine(x)) status.textContent = simLine(x); }
  function update() {
    const ev = x.ev, done = compared && !!x.sim, soon = x.simState === 'wait' ? '…' : '-';
    tiles.replaceChildren(tile(num(ev.dps), 'DPS, pet included', true));
    if (compared) {
      tiles.append(tile(done && pctText(ev.pct) || soon, 'of the sim' + (done && ev.simDps > 0 ? ' (' + num(ev.simDps) + ' DPS)' : '')));
      tiles.append(tile(done && pctText(ev.better) || soon, 'of the sim fights beaten'));
    }
    tiles.append(tile(clock(r.dur), r.kill ? 'until the kill' : r.encounterID > 0 ? 'until the wipe' : 'long'));
    say();

    middle.replaceChildren();
    if (compared) middle.append(el('div', { className: 'panel' }, el('h2', null, 'What it cost you'), costList(x)));
    middle.append(el('div', { className: 'panel' }, el('h2', null, 'The fight in numbers'), factTable(ev, done)));
    spells.replaceChildren(el('h2', null, 'Spells'), spellTable(x, o.spells, done));

    const ul = el('ul', { className: 'notes' });
    const list = (ev.notes || []).filter(function (n) { return !(r.noCasts && isCastNote(n)); });
    list.forEach(function (n) { ul.append(el('li', null, String(n))); });
    notes.hidden = !list.length;
    notes.replaceChildren(el('h2', null, 'Notes'), ul);
  }
  update();
  return { root: root, update: update, say: say };
}

function simLine(x) {
  if (x.simState === 'wait') return x.simText || 'Simulating this fight…';
  if (x.simState === 'none') return x.simText || '';
  if (x.simState === 'failed') return x.simText || 'The sim could not run for this fight. The numbers from the log are complete.';
  return 'The sim fights one target for the same time without moving, with the character below' + simBuffText(x.sim) + '. It is an estimate of what was possible, not a promise.';
}

// " and the buffs of your log (A, B and 9 more)"
function simBuffText(sim) {
  if (!sim || !sim.buffMode) return '';
  const used = sim.buffsUsed || [], first = used.slice(0, 4), more = used.length - first.length;
  const names = !used.length ? ': none' : ' (' + first.join(', ') + (more > 0 ? ' and ' + more + ' more' : '') + ')';
  return (sim.buffMode === 'log' ? ' and with the buffs of your log' : ' and with its usual raid buffs and consumables') + names;
}

function tile(value, label, main) { return el('div', { className: 'tile' + (main ? ' main' : '') }, el('b', null, value), el('span', null, label)); }

function costList(x) {
  const costs = x.ev.costs || [];
  if (!costs.length) return el('p', { className: 'hint' }, x.simState === 'wait' ? 'Comes with the comparison.' : x.simState === 'failed' ? 'Needs the comparison with the sim.' : (x.ev.judged && x.ev.dotsJudged ? 'Nothing stands out. ' : '') + (x.ev.costNote || ''));
  const max = costs.reduce(function (a, c) { return Math.max(a, c.dps || 0); }, 0) || 1, ul = el('ul', { className: 'costs' });
  costs.forEach(function (c) {
    const li = el('li', { className: 'cost' }, el('div', { className: 'line' }, el('b', null, c.title), el('span', null, c.dps > 0 ? 'about ' + dpsText(c.dps) + ' DPS' : '')));
    if (c.dps > 0) li.append(hbar(c.dps / max));
    if (c.detail) li.append(el('p', null, c.detail));
    ul.append(li);
  });
  const box = el('div', null, ul);
  if (x.ev.costNote) box.append(el('p', { className: 'hint' }, x.ev.costNote));
  return box;
}

function hbar(share) {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
  const set = function (n, a) { for (const k in a) n.setAttribute(k, a[k]); return n; };
  set(svg, { class: 'bar', 'aria-hidden': 'true', focusable: 'false' });
  svg.append(set(document.createElementNS(NS, 'rect'), { class: 'track', x: 0, y: 0, width: '100%', height: 8, rx: 4 }),
    set(document.createElementNS(NS, 'rect'), { class: 'fill', x: 0, y: 0, width: Math.max(1, Math.round(share * 1000) / 10) + '%', height: 8, rx: 4 }));
  return svg;
}

function cell(v) { return v == null || v === '' ? '-' : typeof v === 'number' ? num(v, v % 1 ? 1 : 0) : String(v); }

function factTable(ev, withSim) {
  const facts = ev.facts || [], body = el('tbody');
  facts.forEach(function (f) {
    const you = td(cell(f.you), f.warn ? 'warn' : '');
    if (f.warn) you.append(' ', el('span', { className: 'warnmark', title: typeof f.warn === 'string' ? f.warn : 'Worth a look', role: 'img', ariaLabel: 'Worth a look' }, '▲'));
    const label = el('th', { scope: 'row' }, f.label);
    if (typeof f.warn === 'string') label.append(el('p', { className: 'hint' }, f.warn));
    body.append(el('tr', null, label, you, withSim ? td(cell(f.sim)) : null));
  });
  return el('div', { className: 'scroll' }, el('table', null, el('thead', null, el('tr', null, th(''), th('You', true), withSim ? th('Sim', true) : null)), body));
}

function spellTable(x, spells, withSim) {
  const ev = x.ev, by = (x.record.totals && x.record.totals.byKey) || {}, simNames = (x.sim && x.sim.names) || {}, list = ev.spells || [], body = el('tbody');
  list.forEach(function (p) {
    const behind = withSim && p.behind ? ' behind' : '';
    body.append(el('tr', null, el('th', { scope: 'row' }, icon(p.key, spells), spellName(p.key, (by[p.key] && by[p.key].name) || simNames[p.key] || p.name, spells)),
      td(cell(p.casts), behind), withSim ? td(cell(roundCasts(p.simCasts))) : null, td(p.dmg > 0 ? num(p.dmg) : '-', behind), withSim ? td(p.simDmg == null ? '-' : num(p.simDmg)) : null,
      td(p.dmg > 0 ? shareText(p.share) : '-')));
  });
  if (!list.length) return el('p', { className: 'hint' }, 'No damage in this fight.');
  const box = el('div', null, el('div', { className: 'scroll' }, el('table', null, el('thead', null, el('tr', null, th('Spell'), th('Casts', true), withSim ? th('Sim', true) : null,
    th('Damage', true), withSim ? th('Sim', true) : null, th('Share', true))), body)));
  if (withSim && list.some(function (p) { return p.behind; })) box.append(el('p', { className: 'hint' }, 'Orange: clearly behind the sim.'));
  return box;
}
function roundCasts(x) { return typeof x === 'number' ? Math.round(x * 10) / 10 : x; }
function shareText(x) { return typeof x === 'number' && isFinite(x) ? (x <= 1 ? Math.round(x * 1000) / 10 : Math.round(x * 10) / 10) + '%' : ''; }

// --- Your character ------------------------------------------------------------------
const STAT_NAMES = { sp: 'Spell power', shadowSp: 'Shadow power', fireSp: 'Fire power', hitPct: 'Hit %', critPct: 'Crit %', hastePct: 'Haste %', pierce: 'Spell Pierce', spellPen: 'Spell penetration',
  int: 'Intellect', spi: 'Spirit', sta: 'Stamina', mp5: 'Mana per 5 s' };
const STAT_ORDER = ['sp', 'hitPct', 'critPct', 'hastePct', 'int', 'spi', 'sta', 'mp5', 'shadowSp', 'fireSp', 'pierce', 'spellPen'].filter(function (k) { return GEAR_STATS.indexOf(k) >= 0; });
const DEMONS = [['', 'None'], ['imp', 'Imp'], ['succubus', 'Succubus'], ['felhunter', 'Felhunter'], ['voidwalker', 'Voidwalker']];
const TREES = ['Affliction', 'Demonology', 'Destruction'];

function whyNoBuffs(buffs) {
  const n = buffs && buffs.notes && buffs.notes[0];
  return n ? n.charAt(0).toLowerCase() + n.slice(1) : 'the log does not hold them.';
}

// o: { guess, edits, name, onEdit(edits, redraw) }   returns { root, setSim(sim) }
export function characterPanel(o) {
  let edits = o.edits;
  const guess = o.guess, me = makeCharacter(edits, guess), build = BUILDS.find(function (b) { return b.key === me.buildKey; }) || BUILDS[0];
  const root = document.createDocumentFragment(), sure = guess.sure || {}, reset = el('button', { type: 'button', className: 'quiet' }, 'Back to what the log says');
  function change(part, redraw) {
    edits = Object.assign({}, edits, part);
    Object.keys(edits).forEach(function (k) { if (edits[k] === undefined) delete edits[k]; });
    reset.hidden = !Object.keys(edits).length;
    o.onEdit(edits, redraw);
  }
  function has(k) { return edits[k] !== undefined; }
  function mark(changed, known) {
    return changed ? el('span', { className: 'tag edit' }, 'your choice') : known ? el('span', { className: 'tag sure' }, 'sure') : el('span', { className: 'tag guess' }, 'guessed');
  }
  function choice(id, label, list, value, tag, onPick) {
    const sel = el('select', { id: id });
    list.forEach(function (p) { sel.append(el('option', { value: p[0], selected: p[0] === value }, p[1])); });
    sel.addEventListener('change', function () { onPick(sel.value); });
    return el('div', { className: 'field' }, el('label', { htmlFor: id }, label, tag ? ' ' : '', tag), sel);
  }

  root.append(el('h2', { id: 'charTitle' }, 'Your character'));
  root.append(el('p', { className: 'hint' }, 'What the sim plays for ' + (o.name || 'this Warlock') + '. Change what is wrong and the comparison is made again. Your changes count for every fight and are kept in this browser.'));
  let own = me.gearMode === 'custom' && !!me.gear, shown = own ? me.gear : null;          // the stats in the boxes
  const gearTag = el('span');
  function tagGear() { gearTag.replaceChildren(mark(has('gearMode') || has('gear'), sure.gear)); }
  tagGear();
  const modes = GEAR_MODES.filter(function (m) { return m[0] !== 'log' || (guess.items && guess.items.length); });
  const top = el('div', { className: 'fields' });
  top.append(
    choice('cBuild', 'Build', BUILDS.map(function (b) { return [b.key, b.name]; }), me.buildKey, mark(has('buildKey'), sure.build), function (v) {
      change({ buildKey: v, talents: undefined, pet: undefined, sacrifice: undefined }, true);
    }),
    choice('cRace', 'Race', RACES, me.race, mark(has('race'), sure.race), function (v) { change({ race: v }, true); }),
    choice('cGear', 'Gear', modes, me.gearMode, gearTag, function (v) {
      if (v !== 'custom') change({ gearMode: v, gear: undefined }, true);
      else if (shown) change({ gearMode: 'custom', gear: shown }, true);
      else gearSelect.value = me.gearMode;                                   // nothing to start from yet
    }));
  // Buffs: those of the log when it holds them. Back to the log's is the same as no choice at all.
  const buffs = me.buffs || guess.buffs || null, buffsKnown = !!(buffs && buffs.known), buffModes = BUFF_MODES.filter(function (m) { return m[0] !== 'log' || buffsKnown; });
  top.append(choice('cBuffs', 'Buffs', buffModes, me.buffMode, mark(has('buffMode') && buffsKnown, me.buffMode === 'log'), function (v) {
    change({ buffMode: v === 'log' ? undefined : v }, true);
  }));
  const why = buffsKnown ? '' : 'Buffs from the log cannot be chosen: ' + whyNoBuffs(buffs);
  root.append(el('div', { className: 'charpick' }, top, why ? el('p', { className: 'hint pickhint' }, why) : null));
  const gearSelect = top.querySelector('#cGear');

  // Stats: the sim's answer says what it used; changing one makes them your own values.
  const inputs = {}, grid = el('div', { className: 'stats' });
  STAT_ORDER.forEach(function (k) {
    const id = 'cs_' + k, inp = el('input', { id: id, type: 'number', min: '0', max: '5000', step: 'any', inputMode: 'decimal' });
    inputs[k] = inp;
    inp.addEventListener('change', function () {
      const v = Number(inp.value);
      if (!shown) return;
      if (inp.value === '' || !isFinite(v) || v < 0) { inp.value = String(shown[k] || 0); return; }
      shown = Object.assign({}, shown);
      shown[k] = Math.min(5000, v);
      own = true;
      gearSelect.value = 'custom';
      change({ gearMode: 'custom', gear: shown }, false);
      tagGear();
    });
    grid.append(el('div', { className: 'field' }, el('label', { htmlFor: id }, STAT_NAMES[k] || k), inp));
  });
  function fill() {
    STAT_ORDER.forEach(function (k) {
      inputs[k].disabled = !shown;
      if (document.activeElement !== inputs[k]) inputs[k].value = shown ? String(Math.round((shown[k] || 0) * 100) / 100) : '';
    });
  }
  root.append(grid, el('p', { className: 'hint' }, 'From gear only. Raid buffs, consumables, race and talents come on top in the sim. Crit is the one of the character sheet, without those.'));

  // Talents
  const talents = me.talents || build.talents, split = talentSplit(talents), points = split[0] + split[1] + split[2];
  const box = el('details', { open: has('talents') }, el('summary', null, 'Talents ' + split.join('/') + ' ', mark(has('talents'), sure.talents && !!me.talents)));
  if (points !== 51) box.append(el('p', { className: 'hint warntext' }, points + ' of 51 points spent. Until it is 51, the sim may use the talents of the build.'));
  if (me.talents) {
    box.append(el('div', { className: 'fields' },
      choice('cPet', 'Demon out', DEMONS, me.pet || '', null, function (v) { change({ pet: v || null }, false); }),
      choice('cSac', 'Demon sacrificed', DEMONS, me.sacrifice || '', null, function (v) { change({ sacrifice: v || null }, false); })));
  }
  const cols = el('div', { className: 'talents' });
  TREES.forEach(function (tree, i) {
    const col = el('div', null, el('h3', null, tree + ' ' + split[i]));
    TALENTS.forEach(function (t) {
      if (t.tree !== i) return;
      const id = 'ct_' + t.key, have = talents[t.key] || 0, sel = el('select', { id: id });
      for (let p = 0; p <= t.ranks; p++) sel.append(el('option', { value: String(p), selected: p === have }, p + '/' + t.ranks));
      sel.addEventListener('change', function () {
        const part = { talents: Object.assign({}, talents) };
        if (Number(sel.value)) part.talents[t.key] = Number(sel.value); else delete part.talents[t.key];
        if (!me.talents) { part.pet = build.pet; part.sacrifice = build.sacrifice; }
        change(part, true);
      });
      col.append(el('div', { className: 'talent' + (have ? '' : ' zero') }, el('label', { htmlFor: id }, plainName(t.key)), sel));
    });
    cols.append(col);
  });
  box.append(cols);

  const buffBox = el('div', { className: 'buffs' });
  const notes = el('ul', { className: 'notes charnotes' });
  root.append(buffBox, box, notes);
  reset.hidden = !Object.keys(edits).length;
  reset.addEventListener('click', function () { o.onEdit({}, true); });
  root.append(el('div', { className: 'actions' }, reset));

  function fillBuffs(sim) {
    const used = (sim && sim.buffsUsed) || null, off = (sim && sim.buffMode === 'log' && sim.buffsOff) || [], unknown = me.buffMode === 'log' && buffs ? buffs.unknown || [] : [];
    buffBox.replaceChildren(el('h3', null, 'Buffs and consumables in the sim'));
    if (!used) buffBox.append(el('p', { className: 'hint' }, 'Comes with the sim.'));
    else if (!used.length) buffBox.append(el('p', { className: 'hint' }, 'None.'));
    else {
      const ul = el('ul', { className: 'pills' });
      used.forEach(function (n) { ul.append(el('li', null, String(n))); });
      buffBox.append(ul);
    }
    if (off.length) buffBox.append(el('p', { className: 'hint' }, 'Usual in the sim, but not in your log: ' + off.join(', ') + '.'));
    if (unknown.length) buffBox.append(el('p', { className: 'hint' }, 'In your log, but not in the sim: ' + unknown.join(', ') + '.'));
  }

  function setSim(sim) {
    if (sim && sim.gear && !own) shown = Object.assign({ critIncludesAll: false }, sim.gear);
    fill();
    fillBuffs(sim);
    const seen = new Set();
    notes.replaceChildren();
    (me.notes || guess.notes || []).concat((sim && sim.notes) || []).forEach(function (n) {
      if (seen.has(n) || /^Not in the sim: /.test(n) || (!buffsKnown && buffs && n === buffs.notes[0])) return;      // these stand with the buffs
      seen.add(n);
      notes.append(el('li', null, String(n)));
    });
    notes.hidden = !seen.size;
  }
  setSim(null);
  return { root: root, setSim: setSim };
}
