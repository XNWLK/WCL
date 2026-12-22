// Building blocks of the page: small DOM helpers and the parts of the result (report head, raid table, character).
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
export function dpsText(x) { return num(x, Math.abs(x) < 100 ? 1 : 0); }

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

export function resultTag(f) {
  if (f.encounterID === 0) return el('span', { className: 'tag part' }, 'Other');
  if (f.kill) return el('span', { className: 'tag kill' }, 'Kill');
  const left = typeof f.bossPct === 'number' && isFinite(f.bossPct) ? ' at ' + Math.round(f.bossPct) + '%' : '';
  return el('span', { className: 'tag wipe' }, 'Wipe' + left);
}

function seconds(f) { return (f.end - f.start) / 1000; }

// A boss pulled several times: which pull is this one? items: records or fights (name, uid; in the order of the night)
// -> Map uid -> { n, of }  (of = pulls of that boss in the list)
export function pullsOf(items) {
  const count = {}, out = new Map();
  (items || []).forEach(function (f) { count[f.name] = (count[f.name] || 0) + 1; });
  const seen = {};
  (items || []).forEach(function (f) { seen[f.name] = (seen[f.name] || 0) + 1; out.set(f.uid, { n: seen[f.name], of: count[f.name] }); });
  return out;
}
export function pullText(p) { return p && p.of > 1 ? 'pull ' + p.n : ''; }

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
  // A boss pulled several times is one group: its name once, then one chip per pull (a raid night can have 20 and more pulls).
  const groups = new Map();
  o.fights.forEach(function (f) { if (!groups.has(f.name)) groups.set(f.name, []); groups.get(f.name).push(f); });
  const result = function (f) { return f.encounterID > 0 ? (f.kill ? ', kill' : ', wipe') : ''; };
  const boxOf = new Map();
  o.fights.forEach(function (f) {
    const box = el('input', { type: 'checkbox', value: f.uid, checked: o.picked.has(f.uid) });
    boxes.push(box); boxOf.set(f, box);
  });
  groups.forEach(function (list, name) {
    if (list.length === 1) {
      const f = list[0];
      chips.append(el('label', { className: 'chip' }, boxOf.get(f), el('span', null, name + ' '), el('small', null, clock(seconds(f)) + result(f) + ' '),
        f.parentName ? el('small', null, f.parentName) : null));
      return;
    }
    const group = el('div', { className: 'chipgroup', role: 'group', ariaLabel: name }, el('span', { className: 'chipname', ariaHidden: 'true' }, name));
    list.forEach(function (f, i) {
      group.append(el('label', { className: 'chip' + (f.kill ? ' killchip' : '') }, boxOf.get(f), el('span', { className: 'sr' }, name + ', pull ' + (i + 1) + ', '),
        el('small', null, clock(seconds(f)) + result(f)), f.parentName ? el('small', null, ' ' + f.parentName) : null));
    });
    chips.append(group);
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

// --- A whole raid: the table of its fights ---------------------------------------
// list: [{ record, ev, simState:'none'|'wait'|'done'|'failed' }], sum = evaluateRaid's result
export function raidView(list, sum, current, onPick) {
  const frag = document.createDocumentFragment();
  const withSim = list.some(function (x) { return x.simState !== 'none'; });
  const boss = withSim && list.some(function (x) { return !!x.ev.pctNote && typeof x.ev.bossPct === 'number'; });     // fights with adds: the boss alone as well
  // On a phone (see the style sheet) the result and the biggest cost move under the boss's name, and the sim's DPS is left out.
  const wide = function (n) { if (n) n.classList.add('wide'); return n; };
  const head = el('tr', null, th('Boss'), wide(th('Result')), th('Time', true), th('DPS', true), withSim ? wide(th('Sim', true)) : null, withSim ? th('% of sim', true) : null,
    boss ? wide(th('Boss alone', true)) : null, withSim ? wide(th('Biggest cost')) : null);
  const body = el('tbody'), pulls = pullsOf(list.map(function (x) { return x.record; }));
  list.forEach(function (x) {
    const r = x.record, ev = x.ev, top = ev.costs && ev.costs[0];
    const open = el('button', { type: 'button', className: 'linkish' }, r.name), pull = pullText(pulls.get(r.uid));
    const cost = withSim ? top ? top.title + ' (about ' + dpsText(top.dps) + ' DPS)' : x.simState === 'wait' ? '' : !ev.judged ? 'Not judged' : ev.dotsJudged ? 'Nothing stands out' : 'DoTs not judged' : '';
    const name = el('th', { scope: 'row' }, open, pull ? el('span', { className: 'pull' }, ' ' + pull) : null,
      el('span', { className: 'ph' }, resultTag(r), boss && x.ev.pctNote ? el('span', { className: 'hint' }, ' ' + pctText(x.ev.bossPct) + ' of the sim on the boss alone') : null, cost ? el('span', { className: 'hint' }, ' ' + cost) : null));
    const tr = el('tr', { className: 'go' + (x === current ? ' on' : '') }, name, wide(el('td', null, resultTag(r))),
      td(clock(r.dur)), td(num(ev.dps)), withSim ? wide(simCell(x, num(ev.simDps))) : null, withSim ? simCell(x, pctText(ev.pct) && ev.gearNote ? pctText(ev.pct) + ' *' : pctText(ev.pct)) : null,
      boss ? wide(simCell(x, ev.pctNote ? pctText(ev.bossPct) : '')) : null, withSim ? wide(el('td', { className: 'cost' }, cost)) : null);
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
  const foot = el('tfoot', null, el('tr', null, el('th', { scope: 'row' }, 'Average'), wide(el('td')), td(clock(time / list.length)), td(num(you)),
    withSim ? wide(td(ready ? num(sims) : '…')) : null, withSim ? td(ready ? pctText(sum.avgPct) || '-' : '…') : null, boss ? wide(el('td')) : null, withSim ? wide(el('td')) : null));
  frag.append(el('div', { className: 'scroll' }, el('table', { className: 'raidtable' }, el('thead', null, head), body, foot)));
  frag.append(el('p', { className: 'hint' }, 'Click a fight for its details. Averages count longer fights more.' + (withSim && ready && sum.avgOf ? ' The average % of the sim is over the ' + sum.avgOf + '.' : '') + (boss ? ' Boss alone: the share of the sim with your damage on the boss only, for fights where a part of it went to adds.' : '') + (withSim && list.some(function (x) { return !!x.ev.gearNote; }) ? ' * The gear in the log could not be read: the sim played with its usual gear for the build.' : '')));
  return frag;
}

export function th(text, right) { return el('th', { scope: 'col', className: right ? 'num' : null }, text); }
export function td(text, cls) { return el('td', { className: 'num' + (cls ? ' ' + cls : '') }, text); }
function simCell(x, text) { return x.simState === 'wait' && !x.sim ? td('…', 'wait') : td(text || '-'); }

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
      const partly = new Map(((sim && sim.buffsPartly) || []).map(function (p) { return [p.name, Math.round(100 * p.share)]; }));
      used.forEach(function (n) { ul.append(el('li', null, String(n) + (partly.has(n) ? ' (' + partly.get(n) + '% of the fight)' : ''))); });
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
