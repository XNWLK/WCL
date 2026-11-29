// Web Worker: plays Xn's Forever Warlock Sim (vendor/warlock-sim) for one character and one fight length.
// Classic worker script (importScripts); tools/check-sim.mjs runs the same file in node:vm.
//   in   { type: 'run', id, job }    -> { type: 'progress', id, done, total } ... { type: 'done', id, sim } | { type: 'error', id, message }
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
function applyBuffs(cfg, want) {
  var usual = namesOn(cfg);
  if (!want || typeof want !== 'object') return { used: usual.map(function (x) { return x.name; }), off: [], mode: 'usual' };
  function set(table, keys) { Object.keys(table).forEach(function (k) { table[k].on = Array.isArray(keys) && keys.indexOf(k) >= 0; }); }
  set(cfg.buffs, want.buffs); set(cfg.consumables, want.consumables);
  if (Array.isArray(want.debuffs)) set(cfg.debuffs, want.debuffs);
  var counts = want.counts || {};
  Object.keys(cfg.buffs).forEach(function (k) { if (has(counts, k) && cfg.buffs[k].count != null) cfg.buffs[k].count = Math.round(num(counts[k], 1, cfg.buffs[k].maxCount || 5, 1)); });
  cfg.professions.engineering = want.engineering === true;
  var now = namesOn(cfg), ids = now.map(function (x) { return x.id; });
  var stone = now.some(function (x) { return x.group === 'stone'; });
  return { used: now.map(function (x) { return x.name; }), mode: 'log',
    off: usual.filter(function (x) { return ids.indexOf(x.id) < 0 && !(x.group === 'stone' && stone); }).map(function (x) { return x.name; }) };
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

function makeRun(job) {
  var WL = self.WL, ch = job.character || {}, notes = [];
  var dur = num(job.dur, MIN_SECONDS, MAX_SECONDS, 180);
  var n = Math.floor(num(job.iterations, 1, 5000, 250));
  var cfg = WL.applyPageDefaults(copy(WL.DEFAULT_CONFIG));
  cfg.fight.duration = dur; cfg.fight.durationVarPct = 0; cfg.fight.targets = 1; cfg.fight.multiDot = false;
  var build = makeBuild(ch, notes), gearUsed = 'preBis', gearInfo = null;
  if (ch.gearMode === 'maxBis') { cfg.gearMode = 'maxBis'; gearUsed = 'maxBis'; }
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
  var buffInfo = applyBuffs(cfg, ch.buffs);
  var race = WL.SIM_RACE_KEYS.indexOf(ch.race) >= 0 ? ch.race : WL.BASELINE_RACE;
  var cfgIn = WL.cfgFor(build, cfg);
  var stats = WL.computeStats(build, race, cfgIn), table = WL.buildSpellTable(build, stats, cfgIn);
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
      gear: pick(cfgIn.gear), buffMode: buffInfo.mode, buffsUsed: buffInfo.used, buffsOff: buffInfo.off, names: names, notes: notes, commit: manifest && manifest.commit || '' };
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

// ---------- messages ----------
var cancelled = {};
self.onmessage = function (e) {
  var m = e.data || {};
  if (m.type === 'cancel') { cancelled[m.id] = true; return; }
  if (fatal) { self.postMessage({ type: 'error', id: m.id, message: fatal }); return; }
  try {
    if (m.type === 'gear') { var r = resolveGear(m.items); self.postMessage({ type: 'gear', id: m.id, result: r }); return; }
    if (m.type !== 'run') return;
    var run = makeRun(m.job || {});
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
