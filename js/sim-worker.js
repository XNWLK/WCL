// Web Worker: plays Xn's Forever Warlock Sim (vendor/warlock-sim) for one character and one fight length.
// Classic worker script (importScripts); tools/check-sim.mjs runs the same file in node:vm.
//   in   { type: 'run', id, job }    -> { type: 'progress', id, done, total } ... { type: 'done', id, sim } | { type: 'error', id, message }
//        { type: 'review', id, job }  job.log = the player's casts: curves, rates and the replay -> done.sim is a Review
//        { type: 'whatIf', id, job }  one change at a time with the same dice -> done.sim = { base, rows, ... }
//        { type: 'cancel', id }      -> { type: 'cancelled', id }
//        { type: 'gear', id, items } -> { type: 'gear', id, result }
// job = { character, dur, iterations }
self.window = self;

// The page starts this file with its version in the address (?v=...); the same goes on every file fetched here, so the
// worker never mixes old and new files after an update.
var VERSION = (self.location && self.location.search) || '';
var BASE = '../vendor/warlock-sim/';
var manifest = null, fatal = null;
function loadList(list) { self.importScripts.apply(self, list.map(function (f) { return BASE + f + VERSION; })); }
try {
  var request = new XMLHttpRequest();
  request.open('GET', BASE + 'manifest.json' + VERSION, false);
  request.send();
  if (request.status && request.status !== 200) throw new Error('HTTP ' + request.status);
  manifest = JSON.parse(request.responseText);
  loadList(manifest.files);
} catch (err) { fatal = 'The sim could not be loaded: ' + (err && err.message || err); }

var MAX_SECONDS = 1800, MIN_SECONDS = 5, LOGGED = 60, CHUNK = 10;
var KEY = { 'pet:melee': 'petMelee', 'pet:firebolt': 'firebolt', 'pet:lashOfPain': 'lashOfPain', 'pet:brand': 'demonicBrand', coe: 'curseOfElements', brand: 'demonicBrand' };
function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
function pageKey(k) { k = String(k).replace(/^dot:/, ''); return has(KEY, k) ? KEY[k] : k; }
function copy(x) { return JSON.parse(JSON.stringify(x)); }
function num(x, lo, hi, or) { x = Number(x); return isFinite(x) ? Math.max(lo, Math.min(hi, x)) : or; }
function sum(a) { for (var s = 0, i = 0; i < a.length; i++) s += a[i]; return s; }

// ---------- gear ----------
// The sim keeps the off hand empty behind a two-handed weapon; it asks this function.
function offHandBlocked(gb) {
  var mh = gb && gb.slots && gb.slots.mainHand, it = mh && self.WL.ITEMS && self.WL.ITEMS[mh.id];
  return !!(it && it.slot === 'twoHand');
}
if (self.WL) self.WL.gearOffHandBlocked = offHandBlocked;
var SLOTS = { head: ['head'], neck: ['neck'], shoulder: ['shoulder'], back: ['back'], chest: ['chest'], wrist: ['wrist'], hands: ['hands'], waist: ['waist'], legs: ['legs'],
  feet: ['feet'], finger: ['finger1', 'finger2'], trinket: ['trinket1', 'trinket2'], oneHand: ['mainHand'], mainHand: ['mainHand'], twoHand: ['mainHand'], offHand: ['offHand'], ranged: ['ranged'] };
var STATS = ['sp', 'shadowSp', 'fireSp', 'hitPct', 'critPct', 'hastePct', 'pierce', 'spellPen', 'int', 'spi', 'sta', 'mp5'];
var itemsLoaded = false;
// Worn items ([{ id, enchant }]) -> the sim's gear values: items, enchants and set bonuses added up, as the sim's own gear
// builder does. A slot is known from the item itself. null when too little of it is known.
function resolveGear(items) {
  var WL = self.WL, out = { known: 0, unknown: [], sums: {}, slots: {}, enchants: {}, ok: false, enchantsUnknown: 0, otherLevel: 0 };
  STATS.forEach(function (k) { out.sums[k] = 0; });
  if (!Array.isArray(items) || !items.length) return out;
  if (!itemsLoaded) { loadList(manifest.gearFiles); itemsLoaded = true; }
  var seen = {};
  function add(stats) { STATS.forEach(function (k) { var v = +((stats || {})[k]); if (isFinite(v)) out.sums[k] += v; }); }
  items.slice(0, 24).forEach(function (w) {
    var id = Math.floor(num(w && w.id, 0, 1e9, 0)), it = id && has(WL.ITEMS, id) ? WL.ITEMS[id] : null;
    if (!id) return;
    var free = it && has(SLOTS, it.slot) ? SLOTS[it.slot].filter(function (s) { return !out.slots[s]; })[0] : null;
    if (!free) { if (!it) out.unknown.push(id); return; }
    out.slots[free] = { id: id }; out.known++;
    if (w.ilvl > 0 && it.ilvl > 0 && Number(w.ilvl) !== it.ilvl) out.otherLevel++;   // another version of the item than the one on the list
    var en = Math.floor(num(w.enchant, 0, 1e9, 0));
    if (en) { if (has(WL.ENCHANTS, en) && (WL.ENCHANTS[en].slots || []).indexOf(free) >= 0) out.enchants[free] = { id: en }; else out.enchantsUnknown++; }
  });
  if (offHandBlocked({ slots: out.slots }) && out.slots.offHand) { delete out.slots.offHand; delete out.enchants.offHand; }
  var sets = {};
  Object.keys(out.slots).forEach(function (s) {
    var it = WL.ITEMS[out.slots[s].id];
    add(it.stats);
    if (out.enchants[s]) add(WL.ENCHANTS[out.enchants[s].id].stats);
    if (it.set && has(WL.ITEM_SETS || {}, it.set) && !seen[out.slots[s].id]) { seen[out.slots[s].id] = 1; sets[it.set] = (sets[it.set] || 0) + 1; }
  });
  Object.keys(sets).forEach(function (id) { (WL.ITEM_SETS[id].bonuses || []).forEach(function (b) { if (sets[id] >= b.n && b.stats) add(b.stats); }); });
  var c = WL.DEFAULT_CONFIG.combat, r2 = function (x) { return Math.round(x * 100) / 100; };
  out.gear = {};
  STATS.forEach(function (k) { out.gear[k] = r2(out.sums[k]); });
  out.gear.critPct = r2(c.baseCritPct + (WL.WARLOCK_BASE_60.int + out.sums.int) * c.critPerInt + out.sums.critPct);   // the sheet's crit, before race, talents and buffs
  out.gear.critIncludesAll = false;
  out.ok = out.known >= 8 && out.unknown.length <= 6;
  return out;
}

// ---------- the build ----------
var PETS = ['imp', 'succubus', 'felhunter', 'voidwalker'];
// The ready build, with the character's own talents and demon when they are known and the list can be played with them.
function makeBuild(ch, notes) {
  var WL = self.WL, t = WL.BUILDS.filter(function (b) { return b.key === ch.buildKey; })[0];
  if (!t) throw new Error('Unknown build');
  var plain = copy(t);
  if (!ch.talents) return plain;
  var b = copy(t);
  b.talents = {};
  Object.keys(ch.talents).forEach(function (k) { var p = Math.floor(num(ch.talents[k], 0, 5, 0)); if (has(WL.TALENT_BY_KEY, k) && p > 0) b.talents[k] = Math.min(p, WL.TALENT_BY_KEY[k].ranks); });
  if (ch.pet !== undefined) b.pet = PETS.indexOf(ch.pet) >= 0 ? ch.pet : null;
  if (ch.sacrifice !== undefined) b.sacrifice = PETS.indexOf(ch.sacrifice) >= 0 ? ch.sacrifice : null;
  if (b.sacrifice && (!b.talents.demonicSacrifice || (b.pet && (!b.talents.demonicPact || b.pet === b.sacrifice)))) b.sacrifice = null;
  var dropped = 0;
  if (!b.pet) b.rotation = b.rotation.filter(function (a) { return a !== 'searingPainBrand' && a !== 'lifeTapPet'; });
  b.rotation = b.rotation.filter(function (a) { var s = has(WL.SPELLS, a) ? WL.SPELLS[a] : null; return !s || !s.talent || b.talents[s.talent]; });
  var added = '';
  // The list must end in something that can be cast all the time.
  if (!b.rotation.some(function (a) { return a === 'shadowBolt' || a === 'searingPain' || a === 'incinerate' || a === 'wrack'; })) {
    b.rotation.push('shadowBolt'); added = 'Shadow Bolt is the filler: your talents lack the filler of ' + t.short + '.';
  }
  for (var guard = 0; guard < 30; guard++) {
    var errs = WL.validateBuild(b);
    if (!errs.length) break;
    var best = null;                                            // a line of the priority list whose removal leaves fewer complaints
    for (var i = 0; i < b.rotation.length; i++) {
      var c = copy(b); c.rotation.splice(i, 1);
      var n = WL.validateBuild(c).length;
      if (n < errs.length && (!best || n < best.n)) best = { n: n, b: c };
    }
    if (!best) { b = null; break; }
    b = best.b; dropped++;
  }
  if (!b || WL.validateBuild(b).length) { notes.push('Your talents could not be played with this priority list: the sim uses the talents of ' + t.short + '.'); return plain; }
  if (added) notes.push(added);
  if (dropped) notes.push(dropped + (dropped === 1 ? ' line' : ' lines') + ' of the priority list left out: a talent is missing.');
  return b;
}

// ---------- buffs ----------
// Raid buffs, consumables and boss debuffs of the log (lists of the sim's own keys) instead of the sim's usual set.
// Returns the names that count now, and the usual ones that are off.
// parts: which of want.partly are on (a list of their places), the others are off.
function applyBuffs(cfg, want, parts) {
  var usual = namesOn(cfg);
  if (!want || typeof want !== 'object') return { used: usual.map(function (x) { return x.name; }), off: [], mode: 'usual' };
  function set(table, keys) { Object.keys(table).forEach(function (k) { table[k].on = Array.isArray(keys) && keys.indexOf(k) >= 0; }); }
  set(cfg.buffs, want.buffs); set(cfg.consumables, want.consumables);
  if (Array.isArray(want.debuffs)) set(cfg.debuffs, want.debuffs);
  var counts = want.counts || {};
  Object.keys(cfg.buffs).forEach(function (k) { if (has(counts, k) && cfg.buffs[k].count != null) cfg.buffs[k].count = Math.round(num(counts[k], 1, cfg.buffs[k].maxCount || 5, 1)); });
  cfg.professions.engineering = want.engineering === true;
  partsOf(cfg, want).forEach(function (p, i) { if (parts.indexOf(i) >= 0) cfg[p.list][p.key].on = true; });
  var now = namesOn(cfg), ids = now.map(function (x) { return x.id; });
  var stone = now.some(function (x) { return x.group === 'stone'; });
  return { used: now.map(function (x) { return x.name; }), mode: 'log',
    off: usual.filter(function (x) { return ids.indexOf(x.id) < 0 && !(x.group === 'stone' && stone); }).map(function (x) { return x.name; }) };
}
// The buffs that were up for a part of the fight, as far as the sim knows them.
function partsOf(cfg, want) {
  var out = [];
  (want && typeof want === 'object' && Array.isArray(want.partly) ? want.partly : []).slice(0, 60).forEach(function (p) {
    var kinds = { buff: 'buffs', consumable: 'consumables', debuff: 'debuffs' }, list = p && has(kinds, p.kind) ? kinds[p.kind] : null, share = num(p && p.share, 0, 1, 0);
    if (!list || typeof p.key !== 'string' || !has(cfg[list], p.key) || !(share > 0 && share < 1) || cfg[list][p.key].on && list === 'debuffs' && !Array.isArray(want.debuffs)) return;
    out.push({ list: list, key: p.key, share: share, name: cfg[list][p.key].name });
  });
  return out;
}
function namesOn(cfg) {
  var WL = self.WL, row = function (kind) { return function (x) { return { id: kind + ':' + (x.key || x.id), name: x.name, group: x.group }; }; };
  return WL.activeBuffs(cfg).map(row('b')).concat(WL.activeConsumables(cfg).map(row('c')),
    Object.keys(cfg.debuffs).filter(function (k) { return cfg.debuffs[k].on; }).map(function (k) { return { id: 'd:' + k, name: cfg.debuffs[k].name }; }));
}

// ---------- one run, in steps ----------
// A channel that missed when it was cast never runs (the ticks of an area channel that miss carry their number, n).
function missedChannel(e, open, key) { return !!open && e.type === 'miss' && e.spell === key && e.n == null && e.t <= open.t + 0.01; }
// Busy time of one logged fight: the union of casts, global cooldowns and channels (a channel ends at its clip, or at the next cast).
function busyOf(log, dur) {
  var busy = 0, until = 0, open = null;
  function take(a, b) { a = Math.max(a, until); b = Math.min(b, dur); if (b > a) { busy += b - a; until = b; } }
  function close(at) { if (open) { take(open.t, Math.min(open.end, at)); open = null; } }
  for (var i = 0; i < log.length; i++) {
    var e = log[i];
    if (e.type === 'clip' && open && e.spell === open.key) { close(e.t); continue; }
    if (missedChannel(e, open, open && open.key)) { open = null; continue; }
    if (e.type !== 'cast') continue;
    if (e.gcd || e.castTime || e.channel) close(e.t);
    if (e.gcd) take(e.t, e.t + e.gcd);
    if (e.castTime) take(e.t, e.t + e.castTime);
    if (e.channel) open = { key: e.spell, t: e.t, end: e.t + e.channel };
  }
  close(dur);
  return busy;
}
var NO_CAST = /^(summon:|demonicSacrifice$|felDomination$)/;
function sampleOf(log, dur) {
  var out = [], open = null;
  for (var i = 0; i < log.length; i++) {
    var e = log[i];
    if (missedChannel(e, open && open.row, open && open.raw)) { open.row.end = open.row.t; open = null; continue; }
    if (e.type === 'clip' && open && e.spell === open.raw) { open.row.end = Math.min(open.row.end, e.t); open = null; continue; }
    if (e.type !== 'cast' || NO_CAST.test(e.spell)) continue;
    if (open && (e.gcd || e.castTime || e.channel)) { open.row.end = Math.min(open.row.end, e.t); open = null; }
    var row = { t: e.t, end: Math.min(dur, e.t + (e.channel || e.castTime || 0)), key: pageKey(e.spell) };
    out.push(row);
    if (e.channel) open = { raw: e.spell, row: row };
  }
  return out;
}

// The fight the sim plays for a character: build, settings, stats and spell table.
// part: 'with' (the default) or 'without' the buffs that were up for a part of the fight, or the place of the only one that is on.
function setup(job, part) {
  var WL = self.WL, ch = job.character || {}, notes = [];
  var dur = num(job.dur, MIN_SECONDS, MAX_SECONDS, 180);
  var n = Math.floor(num(job.iterations, 1, 5000, 250));
  var cfg = WL.applyPageDefaults(copy(WL.DEFAULT_CONFIG));
  if (cfg.buffs.moonkinAura) cfg.buffs.moonkinAura.name = 'Moonkin or feral Druid aura';          // Leader of the Pack gives the same 3%
  cfg.fight.duration = dur; cfg.fight.durationVarPct = 0; cfg.fight.durationVarSec = 0; cfg.fight.targets = 1; cfg.fight.multiDot = false;
  // the sim page's own default gear (Phase 1 BiS since v252) is not ours: Pre-BiS unless another is asked for
  var build = makeBuild(ch, notes), gearUsed = 'preBis', gearInfo = null;
  cfg.gearMode = 'preBis';
  if (ch.gearMode === 'maxBis' || ch.gearMode === 'p1Bis') { cfg.gearMode = ch.gearMode; gearUsed = ch.gearMode; }
  if (ch.gearMode === 'custom' && ch.gear) {
    cfg.gearMode = null;
    var g = { critIncludesAll: !!ch.gear.critIncludesAll };
    STATS.forEach(function (k) { g[k] = num(ch.gear[k], 0, 5000, 0); });
    Object.keys(g).forEach(function (k) { cfg.gear[k] = g[k]; });
    gearUsed = 'custom';
  } else if (ch.gearMode === 'log' && ch.items) {
    var r = resolveGear(ch.items);
    gearInfo = { known: r.known, unknown: r.unknown, enchantsUnknown: r.enchantsUnknown, otherLevel: r.otherLevel };
    if (r.ok) {
      cfg.gearMode = null;
      Object.keys(r.gear).forEach(function (k) { cfg.gear[k] = r.gear[k]; });
      cfg.gearBuilder = { on: true, slots: r.slots, enchants: r.enchants, manual: {} };
      gearUsed = 'log';
      notes.push('Your gear from the log: ' + r.known + ' items' + (r.unknown.length ? ' (' + r.unknown.length + ' without caster stats or not in the sim\'s list)' : '') + '.' +
        (r.otherLevel ? ' ' + r.otherLevel + ' of them had another item level in the log than in the sim\'s list: their stats may differ.' : '') +
        (Object.keys(r.enchants).length || r.enchantsUnknown ? '' : ' The log shows no enchants: none are counted.'));
    } else notes.push('The gear in the log could not be read: the sim uses its usual gear for this build.');
  }
  var all = partsOf(cfg, ch.buffs), buffInfo = applyBuffs(cfg, ch.buffs, part === 'without' ? [] : typeof part === 'number' ? [part] : all.map(function (p, i) { return i; }));
  buffInfo.parts = buffInfo.mode === 'log' ? all : [];
  var race = WL.SIM_RACE_KEYS.indexOf(ch.race) >= 0 ? ch.race : WL.BASELINE_RACE;
  var cfgIn = WL.cfgFor(build, cfg);
  var missing = ch.demonMissing === true && !!ch.talents && !!build.pet;
  if (missing) notes.push('No demon of yours did damage in this fight, nothing in the log shows one, and none was sacrificed: the sim plays with ' + PET_NAME[build.pet] + ', as this build should. (If the demon is only missing in the log, the sim is too far ahead.)');
  return fresh({ demonMissing: missing, notes: notes, dur: dur, n: n, cfg: cfgIn, build: build, race: race, gearUsed: gearUsed, gearInfo: gearInfo, buffInfo: buffInfo });
}
function fresh(x) { x.stats = self.WL.computeStats(x.build, x.race, x.cfg); x.table = self.WL.buildSpellTable(x.build, x.stats, x.cfg); return x; }

// ---------- buffs that were up for a part of the fight ----------
// The sim plays with them and without them (the same dice); every number is then the one in between. One of them: by its share
// of the fight. Several: by their shares, each weighted with what it is worth alone (a few fights each).
function sides(job) {
  var y = setup(job), parts = y.buffInfo.parts;
  if (!parts.length) return { near: y, xs: [y], parts: parts, w: 1, prep: 0, step: function () {} };
  var x = setup(job, 'without'), each = parts.length > 1 ? Math.max(8, Math.min(40, Math.ceil(240 / parts.length))) : 0, worth = parts.map(function () { return 0; }), at = 0, base = [], own = null;
  var S = { near: null, xs: [x, y], parts: parts, w: parts[0].share, prep: each * (parts.length + 1) };
  function fight(v, i) { return self.WL.simulateOnce(v.build, v.race, v.cfg, { stats: v.stats, table: v.table, seed: self.WL.fightParams(v.cfg, i).seed, duration: x.dur, log: false }).dps; }
  S.step = function () {                                           // one fight of the weighing
    var p = Math.floor(at / each) - 1, i = at % each;
    if (p < 0) base.push(fight(x, i));
    else { if (!i) own = setup(job, p); worth[p] += (fight(own, i) - base[i]) / each; }
    if (++at < S.prep) return;
    var total = 0, sumOf = 0;
    parts.forEach(function (q, k) { var v = Math.max(0, worth[k]); total += v; sumOf += v * q.share; });
    S.w = total > 1e-9 ? sumOf / total : sum(parts.map(function (q) { return q.share; })) / parts.length;
    S.near = S.w >= 0.5 ? y : x;
  };
  S.near = S.w >= 0.5 ? y : x;
  return S;
}
function partNote(S) {
  return 'Up for a part of the fight: ' + S.parts.map(function (p) { return p.name + ' (' + Math.round(100 * p.share) + '%)'; }).join(', ') + '. The sim played the fight with and without ' + (S.parts.length > 1 ? 'these' : 'it') +
    ', and its numbers are the ones in between (' + Math.round(100 * S.w) + '% of the way' + (S.parts.length > 1 ? ', by their shares and what each is worth' : '') + '). Its list of casts is from a fight ' + (S.w >= 0.5 ? 'with' : 'without') + '.';
}
// a + (b - a) * w, through objects and lists. zero: what one side lacks is 0 there, else the other side's value counts.
function between(a, b, w, zero) {
  if (a === undefined || a === null || b === undefined || b === null) {
    var left = a !== undefined && a !== null, one = left ? a : b;
    if (!zero || one === undefined || one === null) return one;
    return between(left ? one : scaled(one), left ? scaled(one) : one, w, zero);
  }
  if (typeof a === 'number' && typeof b === 'number') return a === b ? a : a + (b - a) * w;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length ? a.map(function (v, i) { return between(v, b[i], w, zero); }) : w >= 0.5 ? b : a;
  if (typeof a === 'object' && typeof b === 'object') {
    var o = {};
    Object.keys(a).concat(Object.keys(b).filter(function (k2) { return !has(a, k2); })).forEach(function (k2) { o[k2] = between(has(a, k2) ? a[k2] : null, has(b, k2) ? b[k2] : null, w, zero); });
    return o;
  }
  return w >= 0.5 ? b : a;
}
function scaled(v) {                                                // the same shape, all numbers 0
  if (typeof v === 'number') return 0;
  if (Array.isArray(v)) return v.map(scaled);
  if (v && typeof v === 'object') { var o = {}; Object.keys(v).forEach(function (k) { o[k] = scaled(v[k]); }); return o; }
  return v;
}
function mixed(a, b, w, zeros, plain) {
  var out = copy(w >= 0.5 ? b : a);
  zeros.forEach(function (k) { out[k] = between(a[k], b[k], w, true); });
  plain.forEach(function (k) { out[k] = between(a[k], b[k], w, false); });
  return out;
}
function makeRun(job) {
  var S = sides(job), runs = S.xs.map(runOf), n = runs[0].total, done = 0, total = S.prep + n * runs.length;
  function step(count) {
    for (var i = 0; i < count && done < total; i++) {
      if (done < S.prep) S.step(); else runs[Math.floor((done - S.prep) / n)].step(1);
      done++;
    }
    return done;
  }
  return { total: total, step: step, finish: function () {
    var b = runs[runs.length - 1].finish(), out = b;
    if (runs.length > 1) {
      out = mixed(runs[0].finish(), b, S.w, ['byKey', 'uptime'], ['dps', 'sorted', 'busy', 'petDmg', 'lifeTaps', 'endMana', 'total', 'spells', 'gcd', 'manaPerTap', 'maxMana']);
      out.sd = meanSd(out.sorted).sd;
      out.buffsUsed = b.buffsUsed; out.buffsOff = b.buffsOff;
      Object.keys(b.names).forEach(function (k) { out.names[k] = b.names[k]; });
      out.notes = b.notes.concat(partNote(S));
      out.buffsWeight = S.w;
    }
    out.buffsPartly = S.parts.map(function (p) { return { name: p.name, share: p.share }; });
    return out;
  } };
}
function runOf(x) {
  var WL = self.WL, notes = x.notes, dur = x.dur, n = x.n, cfgIn = x.cfg, build = x.build, race = x.race;
  var stats = x.stats, table = x.table, gearUsed = x.gearUsed, gearInfo = x.gearInfo, buffInfo = x.buffInfo;
  var dps = [], totals = [], agg = {}, up = {}, petDmg = 0, taps = 0, endMana = 0, busy = 0, logged = 0, sample = null, ticks = {}, tapGain = 0, tapCount = 0, done = 0;
  function one() {
    var fp = WL.fightParams(cfgIn, done), log = done < LOGGED;
    var r = WL.simulateOnce(build, race, cfgIn, { stats: stats, table: table, seed: fp.seed, duration: dur, log: log });
    dps.push(r.dps); totals.push(r.total); petDmg += r.petDmg; taps += r.lifeTaps; endMana += r.endMana;
    Object.keys(r.bySpell).forEach(function (k) {
      var a = agg[k] || (agg[k] = { casts: 0, dmg: 0, ticks: 0 }), b = r.bySpell[k];
      a.casts += b.casts; a.dmg += b.dmg; a.ticks += b.ticks || 0;
    });
    Object.keys(r.uptime).forEach(function (k) { if (!/^tr:/.test(k)) up[k] = (up[k] || 0) + r.uptime[k]; });
    if (log) {
      logged++; busy += busyOf(r.log, dur);
      r.log.forEach(function (e) {
        if (e.type === 'tick' && e.dmg > 0) { var t = ticks[e.spell] || (ticks[e.spell] = { n: 0, dmg: 0 }); t.n++; t.dmg += e.dmg; }
        if (e.type === 'cast' && e.spell === 'lifeTap' && e.gain > 0) { tapGain += e.gain; tapCount++; }
      });
      if (!sample) sample = sampleOf(r.log, dur);
    }
    done++;
  }
  function finish() {
    var mean = sum(dps) / n, sd = Math.sqrt(sum(dps.map(function (x) { return (x - mean) * (x - mean); })) / Math.max(1, n - 1));
    var byKey = {}, uptime = {}, spells = {}, haste = 1 + (stats.hastePct || 0) / 100, cb = cfgIn.combat, names = {};
    Object.keys(agg).forEach(function (k) { var a = agg[k], p = pageKey(k); byKey[p] = { casts: a.casts / n, dmg: a.dmg / n, ticks: a.ticks / n }; var nm = simName(k); if (nm) names[p] = nm; });
    Object.keys(up).forEach(function (k) { uptime[pageKey(k)] = up[k] / n; });
    Object.keys(table).forEach(function (k) {
      var e = table[k], s = e.spell, t = ticks[k], row = { tickDmg: t && t.n ? t.dmg / t.n : e.tickDmg || 0, ticks: e.ticks || 0, tickEvery: s.tickEvery || 0, duration: s.duration || 0, cast: e.cast / haste };
      if (s.dmgTakenPct) row.dmgTakenPct = s.dmgTakenPct;           // Curse of the Elements
      spells[pageKey(k)] = row;                                   // tickDmg: the average tick of these fights (crits and everything on the target included)
    });
    var impLT = WL.talentValue(build, 'improvedLifeTap', 'manaPct') || 0;
    return { dps: mean, sd: sd, sorted: dps.slice().sort(function (a, b) { return a - b; }), dur: dur, busy: busy / logged, dead: 0, petDmg: petDmg / n, lifeTaps: taps / n,
      endMana: endMana / n, total: sum(totals) / n, byKey: byKey, uptime: uptime, sample: sample, spells: spells,
      gcd: Math.max(cb.minGcd, cb.gcd / haste), minGcd: cb.minGcd, manaPerTap: tapCount ? tapGain / tapCount : (self.WL.SPELLS.lifeTap.manaBase + (stats.spi || 0)) * (1 + impLT / 100),
      buildKey: build.key, buildName: build.short || build.name, race: race, maxMana: stats.maxMana, iterations: n, gearUsed: gearUsed, gearInfo: gearInfo,
      gear: pick(cfgIn.gear), buffMode: buffInfo.mode, buffsUsed: buffInfo.used, buffsOff: buffInfo.off, demonMissing: x.demonMissing, names: names, notes: notes, commit: manifest && manifest.commit || '' };
  }
  return { total: n, step: function (count) { for (var i = 0; i < count && done < n; i++) one(); return done; }, finish: finish };
}
function pick(g) { var o = {}; STATS.forEach(function (k) { o[k] = g[k] || 0; }); return o; }
// Names of damage rows that are items.
function simName(k) {
  var WL = self.WL, m;
  if ((m = /^item:(.+)$/.exec(k))) { var c = WL.DEFAULT_CONFIG.consumables; return has(c, m[1]) ? c[m[1]].name : null; }
  if ((m = /^trinket:(\d+)$/.exec(k))) { var f = (WL.TRINKET_FX || {})[m[1]] || (WL.ITEM_FX || {})[m[1]] || (WL.ENCHANT_FX || {})[m[1]]; return f ? f.name : null; }
  if ((m = /^trinket:set(\d+)$/.exec(k))) { var s = (WL.SET_FX || {})[m[1]]; return s ? s.name : null; }
  return null;
}

// ---------- review: the sim's fights second by second ----------
function meanSd(a) {
  var n = a.length, m = n ? sum(a) / n : 0, v = 0;
  for (var i = 0; i < n; i++) v += (a[i] - m) * (a[i] - m);
  return { mean: m, sd: n > 1 ? Math.sqrt(v / (n - 1)) : 0 };
}
function quantile(sorted, q) { if (!sorted.length) return 0; var p = (sorted.length - 1) * q, i = Math.floor(p), j = Math.min(sorted.length - 1, i + 1); return sorted[i] + (sorted[j] - sorted[i]) * (p - i); }
function ascending(a, b) { return a - b; }
var RACIAL_KEY = { orc: 'bloodFury', troll: 'berserking', gnome: 'eureka' };
var WINDOW = 10;
var CD_SPELLS = ['conflagrate', 'shadowburn', 'soulFire', 'deathCoil', 'baneOfDoom'];

var NOISE_FIGHTS = 14, NOISE_REPLAYS = 10, NOISE_LEAST = 6;          // the sim's own fights replayed, replays of each
function makeReview(job) {
  var S = sides(job), n = Math.floor(num(job.iterations, 1, 1000, 200)), parts = S.xs.map(function (x) { return reviewOf(x, n); }), reps = S.xs.map(function (x) { return prepareReplay(x, job.log); });
  var each = reps.length > 1 ? Math.ceil(n / 2) : n, jobs = [], at = 0, done = 0, total = 0, noise = null, mine = 0;
  function add(count, f) { if (count > 0) { jobs.push({ count: count, f: f, at: 0 }); total += count; } }
  add(S.prep, function () { S.step(); });
  parts.forEach(function (p) { add(n, function () { p.one(); }); });
  if (reps.every(function (r) { return r.runs; })) {
    reps.forEach(function (r) { add(each, function (i) { r.one(i); }); });
    var fights = Math.min(NOISE_FIGHTS, n);
    if (fights >= NOISE_LEAST) add(fights * NOISE_REPLAYS, function (i) {
      if (!noise) { mine = S.xs.indexOf(S.near); noise = []; }
      var k = Math.floor(i / NOISE_REPLAYS), q = i % NOISE_REPLAYS, own = parts[mine].own[k];
      if (!q) noise.push({ rep: prepareReplay(S.xs[mine], own.log, true), dps: own.dps });
      if (noise[k].rep.runs) noise[k].rep.one(q);
    });
  }
  function noiseOf() {
    if (!noise) return null;
    var sim = parts[mine].average(), play = [], luck = [], within = 0;
    noise.forEach(function (z) {
      var r = z.rep.finish();
      if (!r.ok) return;
      play.push(sim - r.dps); luck.push(z.dps - r.dps); within += r.sd * r.sd / r.sorted.length;
    });
    if (play.length < NOISE_LEAST) return null;
    // the replays' own dice are no part of either: they are hardly there with the many replays of the player's casts
    within /= play.length;
    function clean(l) { var s = meanSd(l).sd; return Math.sqrt(Math.max(s * s / 4, s * s - within)); }       // so few fights: never less than half of what was seen
    return { luckSd: clean(luck), playSd: clean(play), playMean: meanSd(play).mean, n: play.length };
  }
  return { total: total,
    step: function (count) {
      for (var i = 0; i < count && at < jobs.length; i++) {
        var j = jobs[at];
        j.f(j.at); done++;
        if (++j.at >= j.count) at++;
      }
      return done;
    },
    finish: function () {
      var b = parts[parts.length - 1].finish(), out = b, rep = reps[reps.length - 1].finish();
      if (parts.length > 1) {
        var a = parts[0].finish(), ra = reps[0].finish(), w = S.w;
        Object.keys(a.rates).concat(Object.keys(b.rates)).forEach(function (k) {       // a spell only one side casts: its chances are known, its numbers per fight are 0 on the other
          [[a, b], [b, a]].forEach(function (z) {
            if (has(z[0].rates, k) && !has(z[1].rates, k)) { var r = copy(z[0].rates[k]); ['casts', 'hits', 'crits', 'ticks', 'tickCrits', 'misses', 'dmg'].forEach(function (f) { r[f] = 0; }); z[1].rates[k] = r; }
            if (has(z[0].cooldowns, k) && !has(z[1].cooldowns, k)) z[1].cooldowns[k] = { uses: 0, first: z[0].cooldowns[k].first, name: z[0].cooldowns[k].name };
          });
        });
        out = mixed(a, b, w, ['procs'], ['dps', 'curve', 'mana', 'rates', 'cooldowns', 'execute']);
        out.buffsWeight = w;
        if (ra.ok && rep.ok) {
          var near = w >= 0.5 ? rep : ra;
          rep = mixed(ra, rep, w, ['byKey'], ['dps', 'bossDps', 'sorted', 'petDmg', 'demonDps']);
          rep.sd = meanSd(rep.sorted).sd; rep.notes = near.notes; rep.cautions = near.cautions;
        } else if (rep.ok) rep = ra;
      }
      if (S.parts.length && rep.ok) {
        var text = 'Buffs that were up for a part of the fight (' + S.parts.map(function (p) { return p.name; }).join(', ') + ') count by their share, not at their times.';
        rep.notes.push(text); rep.cautions.push(text);
      }
      out.replay = rep;
      out.replay.noise = rep.ok ? noiseOf() : null;
      return out;
    } };
}
function reviewOf(x, n) {
  var WL = self.WL, dur = x.dur, steps = Math.ceil(dur - 1e-9) + 1, done = 0, own = [];
  var curves = [], manaSum = new Float64Array(steps), rows = {}, cds = {}, procs = {}, pre = 0, preT = 0, ex = 0, exT = 0, dps = [];
  var names = {};                                                 // a name in the sim's fight log -> [key, name to show]
  WL.activeConsumables(x.cfg).forEach(function (c) { names['c:' + c.name] = [c.key, c.name]; });
  WL.activeBuffs(x.cfg).forEach(function (b) { if (b.spellDmgPct) names['b:' + b.name] = ['powerInfusion', b.name]; });
  names['b:amplifyCurse'] = ['amplifyCurse', 'Amplify Curse'];
  WL.equippedTrinkets(x.cfg).forEach(function (t) { names['t:' + t.fx.name] = ['trinket:' + t.id, t.fx.name]; });
  function part(k) { var p = pageKey(k); return rows[p] || (rows[p] = { casts: 0, hits: 0, crits: 0, ticks: 0, tickCrits: 0, misses: 0, dmg: 0, castTime: 0, hitDmg: 0, hitN: 0, tickDmg: 0, tickN: 0, sec: 0, secN: 0, key: k }); }
  function proc(k) { return procs[k] || (procs[k] = { gained: 0, used: 0 }); }
  function one() {
    var i = done, r = WL.simulateOnce(x.build, x.race, x.cfg, { stats: x.stats, table: x.table, seed: WL.fightParams(x.cfg, i).seed, duration: dur, log: true });
    done++;
    if (own.length < NOISE_FIGHTS) own.push({ dps: r.dps, log: logOf(r, x) });
    dps.push(r.dps); pre += r.preDmg; preT += r.preTime; ex += r.exDmg; exT += r.exTime;
    var per = new Float64Array(steps), logged = 0, seen = {}, mana = x.stats.maxMana, sec = 0, fires = [], meleeLogged = false;
    function use(key, name, t) {
      var c = cds[key] || (cds[key] = { uses: 0, firstSum: 0, fights: 0, name: name });
      c.uses++;
      if (!seen[key]) { seen[key] = 1; c.fights++; c.firstSum += t; }
    }
    function named(e, kind) { var nm = names[kind + e.spell]; if (nm) use(nm[0], nm[1], e.t); }
    r.log.forEach(function (e) {
      var q;
      while (sec < steps && sec < e.t - 1e-6) manaSum[sec++] += mana;
      mana = e.mana;
      if (e.dmg > 0 && (e.type === 'hit' || e.type === 'tick' || e.type === 'pet')) { per[Math.min(steps - 1, Math.max(0, Math.ceil(e.t - 1e-6)))] += e.dmg; logged += e.dmg; }
      if (e.type === 'hit' || e.type === 'pet') { q = part(e.spell); q.hitDmg += e.dmg || 0; q.hitN++; if (e.spell === 'pet:melee') meleeLogged = true; }
      else if (e.type === 'tick') { q = part(e.spell); q.tickDmg += e.dmg || 0; q.tickN++; }
      else if (e.type === 'cast') {
        if (CD_SPELLS.indexOf(e.spell) >= 0) use(e.spell, '', e.t);
        else if (/^item:/.test(e.spell)) use(e.spell.slice(5), simName(e.spell) || '', e.t);
        if (e.spell === 'soulFire') fires.push(e.t);
        if (e.trance) proc('shadowTrance').used++;
        // the time a cast takes: its cast bar or the global cooldown, whichever is longer (channels: below)
        if (!NO_CAST.test(e.spell)) { q = part(e.spell); q.secN++; q.sec += e.channel ? 0 : Math.max(e.castTime || 0, e.gcd || 0); }
      }
      else if (e.type === 'racial') use(RACIAL_KEY[x.race] || 'racial', e.spell, e.t);
      else if (e.type === 'consumable') named(e, 'c:');
      else if (e.type === 'trinket') named(e, 't:');
      else if (e.type === 'buff') named(e, 'b:');
      else if (e.type === 'proc' && e.spell === 'shadowTrance') proc('shadowTrance').gained++;
    });
    while (sec < steps) manaSum[sec++] += mana;
    // Decimation: a window opens below the execute line, the next Soul Fire ends it
    var wins = r.auras && r.auras.decimation;
    if (wins) wins.forEach(function (w) { proc('decimation').gained++; if (fires.some(function (t) { return t >= w[0] - 0.01 && t <= w[1] + 0.01; })) proc('decimation').used++; });
    // the sim does not log the demon's swings: spread over the fight. The rest has whole numbers: scaled to the exact total.
    var swings = r.bySpell['pet:melee'] && !meleeLogged ? r.bySpell['pet:melee'].dmg : 0, f = logged > 0 ? (r.total - swings) / logged : 0, acc = 0, c = new Float64Array(steps);
    for (var s = 0; s < steps; s++) { acc += per[s] * f; c[s] = acc + swings * Math.min(1, s / dur); }
    curves.push(c);
    Object.keys(r.bySpell).forEach(function (k) {
      var b = r.bySpell[k], a = part(k);
      ['casts', 'hits', 'crits', 'ticks', 'tickCrits', 'misses', 'dmg', 'castTime'].forEach(function (z) { a[z] += b[z] || 0; });
    });
  }
  function finish() {
    var out = { step: 1, iterations: n, dur: dur, dps: meanSd(dps).mean, curve: { mean: [], lo: [], hi: [], windowSeconds: WINDOW, windowMean: [], windowLo: [] }, mana: { mean: [], max: x.stats.maxMana }, rates: {}, cooldowns: {}, procs: {} };
    for (var s = 0; s < steps; s++) {
      var col = curves.map(function (c) { return c[s]; }).sort(ascending);
      out.curve.mean.push(sum(col) / n); out.curve.lo.push(quantile(col, 0.1)); out.curve.hi.push(quantile(col, 0.9));
      out.mana.mean.push(manaSum[s] / n);
      var win = curves.map(function (c) { return c[s] - (s > WINDOW ? c[s - WINDOW] : 0); }).sort(ascending);   // the damage of the last 10 s (from the start before that)
      out.curve.windowMean.push(sum(win) / n); out.curve.windowLo.push(quantile(win, 0.1));
    }
    Object.keys(rows).forEach(function (p) {
      var a = rows[p], sp = has(WL.SPELLS, a.key) ? WL.SPELLS[a.key] : null, ch = !!sp && sp.kind === 'channel';
      // direct spells: of hits and misses; DoTs, curses and channels: of casts; an area channel: every tick can miss
      var tries = ch && sp.aoe ? a.ticks + a.misses : ch || (sp && (sp.kind === 'dot' || sp.kind === 'utility')) ? a.casts : a.hits + a.misses;
      out.rates[p] = {
        critPct: a.hits ? 100 * a.crits / a.hits : a.ticks ? 100 * a.tickCrits / a.ticks : 0,
        tickCritPct: a.ticks ? 100 * a.tickCrits / a.ticks : 0,
        missPct: tries ? Math.min(100, 100 * a.misses / tries) : 0,
        avgHit: a.hitN ? a.hitDmg / a.hitN : a.hits && !a.ticks ? a.dmg / a.hits : 0, avgTick: a.tickN ? a.tickDmg / a.tickN : 0,
        perCast: a.casts ? a.dmg / a.casts : 0,
        castSeconds: !sp ? 0 : ch ? (a.casts ? a.castTime / a.casts : 0) : a.secN ? a.sec / a.secN : 0,
        casts: a.casts / n, hits: a.hits / n, crits: a.crits / n, ticks: a.ticks / n, tickCrits: a.tickCrits / n, misses: a.misses / n, dmg: a.dmg / n,
      };
    });
    Object.keys(cds).forEach(function (k) { var c = cds[k]; out.cooldowns[k] = { uses: c.uses / n, first: c.firstSum / c.fights, name: c.name }; });
    Object.keys(procs).forEach(function (k) { out.procs[k] = { gained: procs[k].gained / n, used: procs[k].used / n }; });
    out.execute = { pct: x.cfg.fight.executePct, dpsBefore: preT ? pre / preT : 0, dpsAfter: exT ? ex / exT : 0 };
    return out;
  }
  return { one: one, finish: finish, own: own, average: function () { return meanSd(dps).mean; } };
}
// One of the sim's own fights, as the replay takes the player's casts (the input js/simclient.js makes of a record).
function logOf(r, x) {
  var WL = self.WL, out = { casts: [], racial: [], powerInfusion: [], amplifyCurse: [], items: {}, used: [], petOut: !!x.build.pet, pet: x.build.pet || null, sacrifice: x.build.sacrifice || null, petAway: 0, petIdle: 0, elsewhere: 0, reason: '' };
  var items = {}, infusions = {}, missed = {}, up = (r.auras && r.auras['dot:immolate']) || [], raw = r.log.filter(function (e) { return e.type === 'cast' && !NO_CAST.test(e.spell); });
  WL.activeConsumables(x.cfg).forEach(function (c) { items[c.name] = c.key; });
  WL.activeBuffs(x.cfg).forEach(function (b) { if (b.spellDmgPct) infusions[b.name] = true; });
  function use(key, t) { if (key) (out.items[key] = out.items[key] || []).push(t); }
  r.log.forEach(function (e) {
    if (e.type === 'miss' && e.n == null) (missed[e.spell] = missed[e.spell] || []).push(e.t);
    else if (e.type === 'racial') out.racial.push(e.t);
    else if (e.type === 'consumable') use(has(items, e.spell) ? items[e.spell] : null, e.t);
    else if (e.type === 'trinket') out.used.push({ name: e.spell, t: e.t });
    else if (e.type === 'buff' && e.spell === 'amplifyCurse') out.amplifyCurse.push(e.t);
    else if (e.type === 'buff' && has(infusions, e.spell)) out.powerInfusion.push(e.t);
  });
  sampleOf(r.log, x.dur).forEach(function (c, i) {
    var e = raw[i], end = e.t + (e.castTime || 0), state = '';
    if (/^item:/.test(e.spell)) { use(e.spell.slice(5), e.t); return; }
    if (end > x.dur) return;                                       // the fight ended before it did
    if ((missed[e.spell] || []).some(function (t) { return Math.abs(t - (e.channel ? e.t : end)) < 0.002; })) state = 'miss';
    if (e.spell === 'conflagrate' && up.some(function (iv) { return iv[0] <= e.t + 0.05 && iv[1] > e.t + 0.5; })) state = 'kept';
    out.casts.push([c.t, c.end, c.key, state]);
  });
  return out;
}

// ---------- the player's own casts, played by the sim ----------
// The sim's own fight timeline cannot be used as it is: it fills gaps with the priority list, gives the priority a turn (or
// loses 0.1 s) after a miss, adds Life Taps when mana is short, and runs channels to their end. So the timeline holds only
// wake-up times (entries of a spell that does not exist: the sim skips them), and the priority list is one action that
// returns the player's next cast when its time has come, and nothing otherwise. A cast takes as long as it took in the log.
// Cooldowns (racial, potions, trinkets, Amplify Curse, Power Infusion) are held for the player's own times; none is used by
// itself. What the player did cast was possible: mana that is short is topped up, and a cooldown is taken as ready.
var REPLAY = 'wclReplay', WAKE = 'wclWake', NEVER = 1e6, MAX_CASTS = 4000;
var TRINKET_BUFFS = { 'ephemeral power': 18820, 'unstable power': 19950, 'ascendance': 22678, 'massive destruction': 19957, 'essence of sapphiron': 23046, 'obsidian insight': 21473, 'blessing of the black book': 19337 };
var PET_NAME = { imp: 'the Imp', succubus: 'the Succubus', felhunter: 'the Felhunter', voidwalker: 'the Voidwalker' };
// own: a fight of the sim itself (for the noise).
function prepareReplay(x, log, own) {
  var WL = self.WL, out = { ok: false, dps: null, sd: null, sorted: [], skipped: 0, casts: 0, moved: 0, movedMost: 0, reason: '', notes: [], cautions: [], byKey: {}, petDmg: null, petAway: 0, demonDps: null, noise: null,
    bossDps: null, youBossDps: null, target: null, left: { casts: 0, seconds: 0, share: 1 }, tickGap: null, tickGapBy: {}, tickGapDps: 0 };
  function careful(text) { out.notes.push(text); out.cautions.push(text); }   // what can move the replay itself
  function no(reason) { out.reason = reason; return { runs: false, one: function () {}, finish: function () { return out; } }; }
  if (!log || typeof log !== 'object') return no('The casts of the log are not known.');
  if (typeof log.reason === 'string' && log.reason) return no(log.reason);
  if (x.demonMissing && !own) {                                            // the sim has a demon the player did not have: the player's casts are played without one
    var alone = copy(x.build);
    alone.pet = null; alone.sacrifice = null;
    log = copy(log); log.sacrifice = null;
    x = fresh({ notes: [], dur: x.dur, n: x.n, cfg: x.cfg, build: alone, race: x.race });
    out.notes.push('You had no demon out: your casts are played without one, so what it would have added is not called luck.');
  }
  var dur = x.dur, build = x.build, table = x.table, all = 0, noTalent = 0, missed = 0, casts = [], cheat = {}, extra = {};
  // A player casts a DoT, curse or channel again when it missed: whether these landed is taken from the log, not rolled anew.
  var brand = !!(build.pet && build.talents && build.talents.demonicBrand);   // Searing Pain for the brand: cast again as well
  function sticky(k) { return (WL.SPELLS[k].kind !== 'direct' && k !== 'lifeTap' && !WL.SPELLS[k].aoe) || (k === 'searingPain' && brand); }
  WL.TIMELINE_SPELLS.forEach(function (k) { if (sticky(k)) cheat[k] = true; });
  (Array.isArray(log.casts) ? log.casts : []).slice(0, MAX_CASTS).forEach(function (c) {
    var t = Number(c && c[0]), end = Number(c && c[1]), k = c && c[2];
    if (!isFinite(t) || !isFinite(end) || typeof k !== 'string' || WL.TIMELINE_SPELLS.indexOf(k) < 0 || t < -5 || t >= dur - 1e-6) return;
    if (end < t) end = t;
    if (t < 0 && (end < -3 || k === 'lifeTap' || (end <= 0 && WL.SPELLS[k].kind === 'direct'))) return;   // over before the fight began
    all++;
    if (!has(table, k)) { noTalent++; return; }
    if (c[3] === 'miss' && sticky(k)) { missed++; return; }
    var n = Number(c[4]), o = Number(c[5]);
    casts.push({ t: Math.max(0, t), end: Math.max(0, end), k: k, kept: c[3] === 'kept', ticks: isFinite(n) && n >= 0 && n <= 100 ? Math.floor(n) : -1 });
    if (isFinite(o) && o > 0 && o <= 20 && WL.SPELLS[k].kind === 'channel') extra[k] = (extra[k] || 0) + Math.floor(o);
  });
  casts.sort(function (a, b) { return a.t - b.t || a.end - b.end; });
  // casts on other enemies (adds): their time stays empty here, they deal nothing on this target
  var elsewhere = Math.floor(num(log.elsewhere, 0, MAX_CASTS, 0)), awaySec = num(log.awaySec, 0, 1e5, 0);
  all += elsewhere;
  out.casts = all; out.skipped = noTalent + elsewhere;
  out.left = { casts: elsewhere, seconds: Math.round(Math.min(dur, awaySec) * 10) / 10, share: num(log.share, 0, 1, 1) };
  var tg = log.target && typeof log.target === 'object' ? log.target : null;
  if (tg) out.target = { id: Math.floor(num(tg.id, 0, 1e9, 0)), inst: Math.floor(num(tg.inst, 0, 1e6, 1)), name: String(typeof tg.name === 'string' ? tg.name : '').slice(0, 80), boss: tg.boss === true };
  var youDps = Number(log.youDps);
  out.youBossDps = isFinite(youDps) && youDps >= 0 ? youDps : null;
  if (elsewhere) out.notes.push(elsewhere + ' of your casts (' + Math.round(out.left.seconds) + ' s) were on other enemies: here they keep their time but deal no damage, and the replay is your damage on ' + (out.target && out.target.name ? out.target.name : 'the main target') + ' alone.');
  if (noTalent > 0.05 * all) return no(noTalent + ' of ' + all + ' casts need talents that the sim\'s character does not have.');
  if (casts.length < 3) return no('Too few casts in the log.');
  function pet(k) { return has(PET_NAME, k) ? PET_NAME[k] : 'a demon'; }
  if (build.pet && !log.petOut) return no('The sim has ' + pet(build.pet) + ' out, but no demon did damage in the log.');
  if (!build.pet && log.petOut) return no('Your demon did damage in the log, but the sim plays without a demon.');
  if (build.pet && PETS.indexOf(log.pet) >= 0 && log.pet !== build.pet) return no('You had ' + pet(log.pet) + ' out, the sim has ' + pet(build.pet) + '.');
  if (PETS.indexOf(log.sacrifice) >= 0 && log.sacrifice !== build.sacrifice) return no('You had sacrificed ' + pet(log.sacrifice) + ', the sim ' + (build.sacrifice ? pet(build.sacrifice) : 'no demon') + '.');

  // the settings: no reaction times of the sim's own, and every cooldown held for the player's own times
  var cfg = copy(x.cfg), slots = {}, wakes = [], items = log.items && typeof log.items === 'object' ? log.items : {};
  function times(list) {
    return (Array.isArray(list) ? list : []).slice(0, 200).map(function (t) { return typeof t === 'number' ? t : NaN; })
      .filter(function (t) { return isFinite(t) && t > -5 && t < dur; }).map(function (t) { return Math.max(0, t); }).sort(ascending);
  }
  function early(t) { return Math.max(0, t - 0.25); }             // a button pressed together with a cast can stand right after the cast's start in a log
  cfg.options.cheat = { hit: cheat, crit: {} };
  cfg.fight.latencyMs = 0; cfg.fight.channelEndDelayMs = 0; cfg.fight.precast = '';
  cfg.options.activesPolicy = 'custom'; cfg.options.activesRacialSplit = false;
  slots.racial = times(log.racial).map(early); slots.pi = times(log.powerInfusion).map(early); slots.amplifyCurse = times(log.amplifyCurse).map(early); slots.petSwap = [];
  WL.activeConsumables(cfg).forEach(function (c) {
    if (!c.spPotion && !c.manaRestore && !c.explosive) return;
    var l = has(items, c.key) ? times(items[c.key]) : [];
    if (c.explosive) {                                             // thrown between two casts, on a global cooldown of its own
      l = l.map(function (t) { casts.forEach(function (q) { if (t > q.t && t < q.end) t = q.end; }); return t; });
      wakes = wakes.concat(l);
    }
    slots[c.key] = c.spPotion ? l.map(early) : l;
  });
  WL.equippedTrinkets(cfg).forEach(function (w) {
    var l = [];
    if (w.fx.use && w.fx.use.kind !== 'mana') {
      (Array.isArray(log.used) ? log.used : []).slice(0, 200).forEach(function (u) {
        var name = String(u && u.name || '').toLowerCase();
        if (name && (name === w.fx.name.toLowerCase() || (has(TRINKET_BUFFS, name) && TRINKET_BUFFS[name] === w.id))) l.push(u.t);
      });
      if (!l.length) careful('No use of ' + w.fx.name + ' was found in the log: it is not used here either.');
    }
    slots[w.slot] = times(l).map(early);
  });
  Object.keys(slots).forEach(function (k) { slots[k] = slots[k].concat([NEVER]); });   // after the last use: held, never used by itself
  cfg.options.activesTimeline = slots;
  // a demon that stood still is no bad luck: its damage here counts only for the time it fought (idle: also while the player was dead)
  // and only its part on this target counts (a demon on the adds hit the boss less)
  var away = build.pet ? Math.min(dur, num(log.petAway, 0, 1e6, 0)) : 0, idle = build.pet ? Math.min(dur, Math.max(away, num(log.petIdle, 0, 1e6, 0))) : 0, active = (1 - idle / dur) * num(log.petOnMain, 0, 1, 1);
  out.petAway = away;
  if (idle > 0.1 * dur) out.notes.push('Your demon did nothing for ' + Math.round(idle) + ' s; here its damage counts only for the time it fought.');
  // casting speed: the cast bars of the log against the sim's
  var bars = casts.filter(function (c) { return table[c.k].cast > 0 && c.end - c.t > 0.5 && WL.SPELLS[c.k].kind !== 'channel' && c.k !== 'soulFire'; })
    .map(function (c) { return (c.end - c.t) * (1 + (x.stats.hastePct || 0) / 100) / table[c.k].cast; }).sort(ascending);
  if (bars.length >= 5) {
    var mid = quantile(bars, 0.5);
    out.castSpeed = Math.round(mid * 1000) / 1000;
    if (mid < 0.96) careful('Your casts were ' + Math.round(100 * (1 / mid - 1)) + '% faster than the sim\'s: some of your haste is not known to it.');
    if (mid > 1.04) careful('Your casts took ' + Math.round(100 * (mid - 1)) + '% longer than the sim\'s: it has haste you did not have, or something slowed you.');
  }
  if (log.guessed === true) careful('The log does not say when your Immolate was used up: that is guessed from the order of your casts.');
  var b2 = copy(build);
  casts.forEach(function (c) { wakes.push(c.t); });
  b2.timeline = wakes.sort(ascending).map(function (t) { return { t: t, k: WAKE }; });
  b2.rotation = [REPLAY]; b2.actWhen = {}; b2.rules = []; b2.groups = {}; b2.params = {};
  var dps = [], agg = {}, petDmg = 0, skipped = 0, moved = 0, movedMost = 0, fights = 0, topped = 0, forced = 0, plain = {};
  var logTicks = log.ticks && typeof log.ticks === 'object' && !Array.isArray(log.ticks) ? log.ticks : {}, tickKeys = Object.keys(logTicks).filter(function (k) { return WL.TIMELINE_SPELLS.indexOf(k) >= 0 && Array.isArray(logTicks[k]) && num(logTicks[k][0], 0, 1e7, 0) > 0; });

  function one(i) {
    var at = 0, cur = null, own = null, SP = WL.SPELLS, changed = null, fire = null, gone = -9;
    function restore() { if (changed) { SP[changed.k].duration = changed.was; changed = null; } }
    function pick(S) {
      if (!own) {
        own = { cast: S.castTime, gcd: S.gcd };
        S.castTime = function (k) { return cur && cur.k === k ? cur.len : own.cast(k); };
        S.gcd = function () { return cur ? cur.gcd : own.gcd(); };
        S.dots = new Proxy(S.dots, { deleteProperty: function (o, k) { if (k !== 'immolate') delete o[k]; else if (!fire || !fire.kept) { gone = S.t; delete o[k]; } return true; } });
      }
      restore(); cur = null;
      // Conflagrate kept the Immolate in the log or used it up: the same here
      if (fire && !fire.kept && S.dots.immolate && S.dots.immolate.inst === fire.inst) { fire = null; delete S.dots.immolate; }
      fire = null;
      S.channel = null;                                            // the sim asks only when the caster is free: a channel still open was cut short
      while (at < casts.length && casts[at].t <= S.t + 1e-6) {
        var c = casts[at++], k = c.k, sp = SP[k], e = table[k];
        // it was up in the log, so a moment after its end it still counts as up
        if (k === 'conflagrate' && !(S.dotLeft('immolate') > 0) && S.t - gone > 1) { skipped++; continue; }
        if (k === 'conflagrate') fire = { kept: c.kept, inst: S.dots.immolate ? S.dots.immolate.inst : -1 };
        var late = S.t - c.t;
        if (late > 0.25) { moved++; if (late > movedMost) movedMost = late; }
        var room = Math.max(0.001, (at < casts.length ? casts[at].t : Infinity) - S.t), len = Math.max(0, c.end - S.t);
        if (sp.kind === 'channel') {
          var full = sp.duration, ev = sp.tickEvery, ticks;
          if (c.ticks >= 0) {
            // as many ticks as the log shows: at least up to the last of them (log times are a little uneven), and ended before the next
            var whole = c.end - c.t;
            len = Math.max(c.ticks * ev, Math.min(whole, (c.ticks + 1) * ev - 0.02)) - late;
          } else {
            ticks = Math.round(len / ev);
            if (Math.abs(ticks * ev - len) <= 0.06) len = ticks * ev;   // a tick must not be lost for uneven log times, nor one be added
          }
          len = Math.max(0.05, Math.min(full, len));
          changed = { k: k, was: full }; sp.duration = len;
          cur = { k: k, len: own.cast(k), gcd: Math.min(own.gcd(), Math.max(room, len)) };
        } else {
          if (len < 0.1) len = 0;
          len = Math.min(len, room);
          cur = { k: k, len: len, gcd: Math.min(own.gcd(), room) };
        }
        S.health = x.stats.maxHealth;
        if (e.cost > 0 && S.mana < e.cost) { topped++; S.mana = e.cost + 0.01; }
        if (S.cds[k] > S.t + 1e-6) { if (S.cds[k] > S.t + 1) forced++; delete S.cds[k]; }
        return k;
      }
      return null;
    }
    WL.ACTIONS[REPLAY] = { label: 'replay', pick: pick };
    try {
      var r = WL.simulateOnce(b2, x.race, cfg, { stats: x.stats, table: table, seed: WL.fightParams(x.cfg, i).seed, duration: dur, log: i < 2 && tickKeys.length > 0 });
      if (r.log) r.log.forEach(function (e) { if (e.type === 'tick' && !e.crit && e.dmg > 0 && tickKeys.indexOf(e.spell) >= 0) (plain[e.spell] = plain[e.spell] || []).push(e.dmg); });
      var pet = r.petDmg * active, more = 0;
      // the extra ticks of a channel cut short or cast again (in the log, not in the sim): at this fight's own average tick
      Object.keys(extra).forEach(function (k) { var q = r.bySpell[k]; if (q && q.ticks > 0) { var add = extra[k] * q.dmg / q.ticks; more += add; q.dmg += add; } });
      dps.push((r.total - r.petDmg + pet + more) / dur); petDmg += pet; fights++;
      Object.keys(r.bySpell).forEach(function (k) { var p = pageKey(k), q = r.bySpell[k], a; if (!q.casts && !q.dmg) return; a = agg[p] || (agg[p] = { casts: 0, dmg: 0 }); var part = k.indexOf('pet:') === 0 ? active : 1; a.casts += q.casts * part; a.dmg += q.dmg * part; });
    } finally { restore(); delete WL.ACTIONS[REPLAY]; }
  }
  function finish() {
    var m = meanSd(dps);
    out.skipped += skipped / fights; out.moved = moved / fights; out.movedMost = movedMost; out.topped = topped / fights; out.forced = forced / fights;
    var here = all - elsewhere, lost = out.skipped - elsewhere;                     // casts on other enemies are left out on purpose
    if (lost > 0.05 * here) {
      out.reason = Math.round(lost) + ' of ' + here + ' casts could not be played (' + (skipped / fights > lost / 2 ? 'Conflagrate without Immolate' : 'other talents') + ').';
      return out;
    }
    if (out.moved > 0.05 * here) { out.reason = 'Too many casts of the log overlap: ' + Math.round(out.moved) + ' of ' + here + ' had to be moved.'; return out; }
    if (out.forced > 0.05 * all) careful(Math.round(out.forced) + ' casts came earlier than the sim\'s cooldown allows: they are played anyway.');
    if (out.topped > 0.1 * all) careful('The sim\'s mana was too low for ' + Math.round(out.topped) + ' of your casts: they are played anyway.');
    out.ok = true; out.dps = m.mean; out.bossDps = m.mean; out.sd = m.sd; out.sorted = dps.slice().sort(ascending); out.petDmg = petDmg / fights; out.demonDps = out.petDmg / dur;
    Object.keys(agg).forEach(function (k) { out.byKey[k] = { casts: agg[k].casts / fights, dmg: agg[k].dmg / fights }; });
    tickGap();
    return out;
  }
  // Plain ticks (no crit) of the log against the replay's own: a steady difference is spell power or a buff the sim does not know
  // (another player's, a world buff, gear), not luck. tickGapDps = the part of (you - replay) it makes, an estimate.
  // The average plain tick of the same casts at the same times: what changes it is the damage itself (spell power, buffs, what the
  // boss takes), not luck (crits are left out; resists are in both).
  function tickGap() {
    var n = 0, w = 0, gapDps = 0;
    tickKeys.forEach(function (k) {
      var l = plain[k] || [], mine = num(logTicks[k][0], 0, 1e7, 0), cnt = num(logTicks[k][1], 0, 1e6, 0);
      if (l.length < 5 || !(cnt > 0)) return;
      var ratio = mine / (sum(l) / l.length);
      out.tickGapBy[k] = Math.round(ratio * 1000) / 1000;
      n += cnt * ratio; w += cnt;
      if (has(out.byKey, k)) gapDps += out.byKey[k].dmg * (ratio - 1) / dur;
    });
    if (!w) return;
    out.tickGap = Math.round(n / w * 1000) / 1000;
    out.tickGapDps = gapDps;
    if (Math.abs(out.tickGap - 1) > 0.03) careful('Your DoT ticks (without crits) were ' + Math.round(100 * Math.abs(out.tickGap - 1)) + '% ' + (out.tickGap > 1 ? 'bigger' : 'smaller') + ' than the sim\'s: ' + (out.tickGap > 1 ? 'spell power or a buff the sim does not know (gear, a world buff, another player\'s buff)' : 'a buff the sim counts that you did not have, or less spell power') + '. That makes about ' + Math.round(Math.abs(gapDps)) + ' DPS of the difference, and it is not luck.');
  }
  return { runs: true, one: one, finish: finish };
}

// ---------- what if: one change at a time, the same dice ----------
var WHATIF_MS = 15000, WHATIF_MAX = 300, WHATIF_MIN = 20, ROUND = 10;
// A stat is measured with a larger step and divided, so that the number is not lost in the dice.
var STAT_ROWS = [['sp', '+10 spell power', 50, 5], ['hitPct', '+1% hit', 1, 1], ['critPct', '+1% crit', 3, 3], ['hastePct', '+1% haste', 3, 3], ['int', '+10 Intellect', 60, 6], ['spi', '+10 Spirit', 60, 6]];
function makeWhatIf(job) {
  var WL = self.WL, x = setup(job), rows = [], notes = [], max = Math.floor(num(job.iterations, ROUND, 2000, WHATIF_MAX)), budget = num(job.budgetMs, 0, 1e6, WHATIF_MS);
  var parts = x.buffInfo.parts;                                    // these are up all the time here
  function add(group, id, title, change, more) {
    var r = { group: group, id: id, title: title, note: '', scale: 1, diffs: [], over: false };
    Object.keys(more || {}).forEach(function (k) { r[k] = more[k]; });
    if (!r.over) { r.x = { build: x.build, race: x.race, cfg: copy(x.cfg) }; change(r.x); fresh(r.x); }
    rows.push(r);
  }
  // buffs: the sim's usual ones that the log does not show
  if (x.buffInfo.mode === 'log') {
    var usual = WL.applyPageDefaults(copy(WL.DEFAULT_CONFIG)), want = job.character.buffs, miss = [];
    [['buffs', 'b:'], ['consumables', 'c:'], ['debuffs', 'd:']].forEach(function (z) {
      if (z[0] === 'debuffs' && !Array.isArray(want.debuffs)) return;
      Object.keys(usual[z[0]]).forEach(function (k) { if (usual[z[0]][k].on && !x.cfg[z[0]][k].on) miss.push({ list: z[0], key: k, id: z[1] + k }); });
    });
    var sameGroup = function (cfg, m) { var t = cfg[m.list], g = t[m.key].group; return g ? Object.keys(t).filter(function (k) { return k !== m.key && t[k].on && t[k].group === g; }) : []; };
    miss = miss.filter(function (m) { return m.list === 'consumables' ? x.cfg.consumables[m.key].group !== 'stone' : !sameGroup(x.cfg, m).length; });
    var turnOn = function (cfg, m) {
      var t = cfg[m.list];
      sameGroup(cfg, m).forEach(function (k) { t[k].on = false; });
      t[m.key].on = true;
      if (t[m.key].requires === 'engineering') cfg.professions.engineering = true;
      if (m.list === 'buffs') miss.forEach(function (o) { if (o.list === 'buffs' && t[o.key].requires === m.key) t[o.key].on = true; });   // it comes with it
    };
    var groupOf = function (l) { return l === 'consumables' ? 'buffs' : 'raid'; };                  // your own consumables; what others bring
    miss.forEach(function (m) {
      var e = x.cfg[m.list][m.key], other = sameGroup(x.cfg, m).map(function (k) { return x.cfg[m.list][k].name; });
      if (m.list === 'buffs' && e.requires && !x.cfg.buffs[e.requires].on) return;
      add(groupOf(m.list), m.id, e.name + (other.length ? ' instead of ' + other.join(', ') : ''), function (v) { turnOn(v.cfg, m); });
    });
    [['buffs', 'all'], ['raid', 'allRaid']].forEach(function (g) {
      var mine = miss.filter(function (m) { return groupOf(m.list) === g[0]; });
      if (mine.length > 1) add(g[0], g[1], 'All of these together', function (v) { mine.forEach(function (m) { turnOn(v.cfg, m); }); });
    });
    parts.forEach(function (p, i) {                                // what the rest of the time would give: (1 - share) of its worth
      add(groupOf(p.list), 'part:' + p.list.charAt(0) + ':' + p.key, p.name + ' for the whole fight (you had it for ' + Math.round(100 * p.share) + '%)', function (v) {
        v.cfg[p.list][p.key].on = false;
      }, { scale: -1 / (1 - p.share) });
    });
    if (parts.length) notes.push('What you had for only a part of the fight is up all the time in the sim here, but for its own row.');
    if (!miss.length && !parts.length) notes.push('All of the sim\'s usual buffs, consumables and boss debuffs were there.');
  } else notes.push('The sim plays with its usual buffs here, so none is missing.');
  STAT_ROWS.forEach(function (s) {
    var more = { scale: s[3] };
    if (s[0] === 'hitPct') {
      var room = x.cfg.combat.maxHitPct - x.stats.hitPctUncapped;
      if (room <= 1e-9) more = { over: true, note: 'You are at the hit cap.' };
      else if (room < 1) more.note = 'Only ' + Math.round(room * 100) / 100 + '% are left to the hit cap.';
    } else if (s[3] > 1) more.note = 'Measured with ' + s[3] + ' times as much.';
    add('stats', s[0], s[1], function (v) { v.cfg.extra = v.cfg.extra || {}; v.cfg.extra[s[0]] = (v.cfg.extra[s[0]] || 0) + s[2]; }, more);
  });
  WL.BUILDS.forEach(function (b) { if (b.key !== x.build.key) add('builds', b.key, b.short || b.name, function (v) { v.build = copy(b); }, { note: 'With the same gear and buffs.' }); });
  if (x.race === WL.BASELINE_RACE) WL.SIM_RACE_KEYS.forEach(function (k) { if (k !== x.race) add('race', k, WL.RACES[k].name, function (v) { v.race = k; }); });

  var base = [], done = 0, t0 = Date.now(), parts = rows.length + 1, pos = 0, spent = 0, stop = false;
  function fight(v, i) { return WL.simulateOnce(v.build, v.race, v.cfg, { stats: v.stats, table: v.table, seed: WL.fightParams(v.cfg, i).seed, duration: x.dur, log: false }).dps; }
  // one round = ROUND fights of the base and of every row; every row sees the same seeds
  function part() {
    var r = pos ? rows[pos - 1] : null, i;
    if (!r) for (i = 0; i < ROUND; i++) base.push(fight(x, done + i));
    else if (!r.over) {
      for (i = 0; i < ROUND; i++) r.diffs.push(fight(r.x, done + i) - base[done + i]);
      if (r.diffs.length >= 2 * ROUND && r.diffs.every(function (d) { return d === 0; })) { r.over = true; r.note = 'It changes none of your damage.'; }
    }
    if (++pos < parts) return;
    pos = 0; done += ROUND; spent = Date.now() - t0;
    if (done >= max || (done >= Math.min(max, WHATIF_MIN) && spent * (done + ROUND) / done > budget)) stop = true;
  }
  return {
    total: 1000,
    step: function () {
      part();
      if (stop) return 1000;
      var share = (done + ROUND * pos / parts) / max, time = budget > 0 ? Math.min(0.99, (Date.now() - t0) / budget) : 0;
      return Math.min(999, Math.round(1000 * Math.max(share, Math.min(time, (done + ROUND * pos / parts) / WHATIF_MIN))));
    },
    finish: function () {
      var b = meanSd(base);
      return { base: b.mean, baseErr: b.sd / Math.sqrt(base.length), iterations: done, seconds: spent / 1000, dur: x.dur, notes: notes, rows: rows.map(function (r) {
        var m = meanSd(r.diffs), k = r.diffs.length, err = k ? m.sd / Math.sqrt(k) / Math.abs(r.scale) : 0, d = m.mean / r.scale, sure = r.over || Math.abs(d) > 2 * err;
        return { id: r.id, group: r.group, title: r.title, delta: d, err: err, sure: sure, note: sure ? r.note : (r.note ? r.note + ' ' : '') + 'Within the margin of error.' };
      }) };
    },
  };
}

// ---------- messages ----------
var cancelled = {}, MAKERS = { run: makeRun, review: makeReview, whatIf: makeWhatIf };
self.onmessage = function (e) {
  var m = e.data || {};
  if (m.type === 'cancel') { cancelled[m.id] = true; return; }
  if (fatal) { self.postMessage({ type: 'unloaded', id: m.id, message: fatal }); return; }   // the page starts a new worker
  try {
    if (m.type === 'gear') { var r = resolveGear(m.items); self.postMessage({ type: 'gear', id: m.id, result: r }); return; }
    if (!has(MAKERS, m.type)) return;
    var run = MAKERS[m.type](m.job || {});
    var go = function () {
      try {
        if (cancelled[m.id]) { delete cancelled[m.id]; self.postMessage({ type: 'cancelled', id: m.id }); return; }
        var done = run.step(CHUNK);
        if (done >= run.total) { self.postMessage({ type: 'done', id: m.id, sim: run.finish() }); return; }
        self.postMessage({ type: 'progress', id: m.id, done: done, total: run.total });
        self.setTimeout(go, 0);                                   // lets a cancel message in
      } catch (err) { self.postMessage({ type: 'error', id: m.id, message: 'The sim stopped: ' + (err && err.message || err) }); }
    };
    go();
  } catch (err) { self.postMessage({ type: 'error', id: m.id, message: 'The sim could not start: ' + (err && err.message || err) }); }
};
