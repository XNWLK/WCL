// Fake Warcraft Logs for the tests: reports built out of fights of the vendored Forever Warlock Sim, answered by
// mock/answer.js in the shape of the real API.
//
//   import { makeMockFetch, SCENARIOS, buildScenario } from './mock-wcl.mjs';
//   const fetchFn = makeMockFetch({ scenario: 'perfect:wrack_ds' });
//   fetchFn.calls / fetchFn.problems / fetchFn.truth (what the report really holds, per fight and player)
//
//   node tools/mock-wcl.mjs            lists the scenarios
//   node tools/mock-wcl.mjs sample     writes mock/sample.json (the page's example)
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { makeAnswer, packEvents } from '../mock/answer.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ENGINE_FILES = ['data/consumables', 'data/config', 'data/talents', 'data/spells', 'data/races', 'data/builds', 'data/trinkets', 'data/pre-bis-gear',
  'engine/stats', 'engine/spelltable', 'engine/rng', 'engine/resist', 'engine/rotation', 'engine/sim', 'engine/custom-builds'];

// ---------- the sim ----------
let WLcache = null;
export function loadWL() {
  if (WLcache) return WLcache;
  let dir = path.join(ROOT, 'vendor', 'warlock-sim');
  if (!fs.existsSync(path.join(dir, 'engine', 'sim.js'))) dir = path.resolve(ROOT, '..', 'wow-forever-warlock-sim');
  const ctx = { console, Math, JSON, Date }; ctx.window = ctx; vm.createContext(ctx);
  for (const f of ENGINE_FILES) vm.runInContext(fs.readFileSync(path.join(dir, f + '.js'), 'utf8'), ctx, { filename: f });
  return (WLcache = ctx.WL);
}
export const BUILDS = ['demo_pact_succ_sb', 'demo_pact_fire', 'destro_incin_succ', 'destro_incin_ds', 'wrack_ds'];

function rand(seed) {                                         // small repeatable random numbers
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---------- one sim fight → a list of actions (cast + what came of it) ----------
const simCache = new Map();
export function simFight({ build, dur, seed, targets, set, noDemon }) {
  const id = [build, dur, seed, targets || 1, noDemon ? 1 : 0, set ? JSON.stringify(set) : ''].join('|');
  if (simCache.has(id)) return simCache.get(id);
  const WL = loadWL(), ready = WL.BUILDS.find((x) => x.key === build);
  if (!ready) throw new Error('no build ' + build);
  const b = noDemon ? { ...JSON.parse(JSON.stringify(ready)), pet: null, sacrifice: null, rotation: ready.rotation.filter((a) => a !== 'searingPainBrand' && a !== 'lifeTapPet') } : ready;
  const cfg = WL.applyPageDefaults(JSON.parse(JSON.stringify(WL.DEFAULT_CONFIG)));
  cfg.gearMode = 'preBis';                                    // the sim's page wears Phase 1 BiS since v252; the fake fights (and their logged gear) stay in Pre-BiS
  if (set) {
    for (const [part, keys] of [['buffs', set.buffs], ['consumables', set.cons], ['debuffs', set.debuffs]]) for (const k of Object.keys(cfg[part])) cfg[part][k].on = keys.includes(k);
  }
  if (targets > 1) { cfg.fight.targets = targets; cfg.fight.multiDot = true; }
  const r = WL.simulateOnce(b, 'orc', cfg, { seed, duration: dur, log: true });
  const out = { build: b, r, dur, actions: [], pet: [], self: [], petKind: b.pet || null };
  const SP = WL.SPELLS, last = {}, lastDot = {}, amplified = [];
  for (const e of r.log) {
    const x = /^x(\d):(.*)$/.exec(e.spell || ''), tgt = x ? Number(x[1]) : 1, key = x ? x[2] : e.spell, slot = tgt + key;
    if (e.type === 'cast') {
      const s = SP[key] || {};
      const a = { t: e.t, end: e.t + (e.castTime || 0), cast: e.castTime || 0, gcd: e.gcd || 0, channel: e.channel || 0, key, tgt: key === 'lifeTap' ? 0 : tgt,
        mana: e.mana, hit: null, missed: false, applied: null, ticks: [], dot: s.kind === 'dot' || s.kind === 'hybrid', dotDur: s.duration || 0, every: s.tickEvery || 0, gain: e.gain || 0 };
      if (a.channel) a.end = e.t + a.channel;
      out.actions.push(a); last[slot] = a;
    } else if (e.type === 'hit' || e.type === 'miss' || e.type === 'apply' || e.type === 'debuff') {
      if (/^pet:/.test(key)) { out.pet.push({ t: e.t, key: key.slice(4), miss: true }); continue; }
      const a = last[slot];
      if (!a) { if (e.type === 'debuff') out.self.push({ t: e.t, debuff: key, tgt }); continue; }   // a debuff that is no cast (Improved Shadow Bolt)
      if (a.cast && !a.hit && !a.applied && !a.missed) a.end = e.t;
      if (e.type === 'hit') { a.hit = { t: e.t, dmg: e.dmg, crit: !!e.crit, resisted: e.resistDmg || 0 }; if (a.dot) { a.applied = e.t; lastDot[slot] = a; } }
      else if (e.type === 'miss') a.missed = true;
      else { a.applied = e.t; lastDot[slot] = a; }
    } else if (e.type === 'tick') {
      const a = (SP[key] || {}).kind === 'channel' ? last[slot] : lastDot[slot] || last[slot];
      if (a) a.ticks.push({ t: e.t, dmg: e.dmg, crit: !!e.crit, extra: !!e.extra, resisted: e.resistDmg || 0 });
    } else if (e.type === 'clip') {
      const a = last[slot]; if (a && a.channel) { a.end = Math.min(a.end, e.t); a.clipped = true; }
    } else if (e.type === 'pet') {
      out.pet.push({ t: e.t, key: key.slice(4), dmg: e.dmg, crit: !!e.crit, resisted: e.resistDmg || 0 });
    } else if (e.type === 'consumable' || e.type === 'racial' || e.type === 'trinket') {
      out.self.push({ t: e.t, use: e.spell });
    } else if (e.type === 'buff' && e.spell === 'amplifyCurse') {
      out.self.push({ t: e.t, use: 'Amplify Curse' });
      amplified.push([e.t, e.t]);
    }
  }
  // Her melee is not in the sim's log: swings every 2 s that add up to the same damage.
  const m = r.bySpell['pet:melee'];
  if (m && m.landed) {
    const n = m.casts, avg = m.dmg / m.landed; let left = m.misses, crits = m.crits;
    const norm = m.landed - m.crits, unit = m.dmg / (norm + 2 * m.crits);
    for (let i = 0; i < n; i++) {
      const t = Math.min(dur - 0.05, 1.9 + i * 2 * (dur - 2) / (2 * n)), miss = left > 0 && i % Math.max(1, Math.floor(n / Math.max(1, m.misses))) === 1;
      if (miss) { left--; out.pet.push({ t, key: 'melee', miss: true }); continue; }
      const c = crits > 0 && i % 7 === 3; if (c) crits--;
      out.pet.push({ t, key: 'melee', dmg: Math.round(norm > 0 ? unit * (c ? 2 : 1) : avg), crit: c, glance: !c && i % 3 === 0 });
    }
  }
  // buffs and other people's debuffs, exact intervals
  out.auras = r.auras;
  if (amplified.length && !out.auras.amplifyCurse) out.auras = { ...out.auras, amplifyCurse: amplified };   // used up at once by the Bane it is cast with
  out.logTotal = r.total;
  simCache.set(id, out);
  return out;
}
// what is up: sim keys. The usual set = the sim's page defaults.
export function usualSet() {
  const WL = loadWL(), D = WL.DEFAULT_CONFIG;
  return { buffs: WL.PAGE_BUFFS_ON.slice(), cons: WL.PAGE_CONSUMABLES_ON.slice(), debuffs: Object.keys(D.debuffs).filter((k) => D.debuffs[k].on) };
}
export const NOTHING = { buffs: [], cons: ['buildOil'], debuffs: [] };   // the own stone is no one else's business
const less = (set, ...keys) => ({ buffs: set.buffs.filter((k) => !keys.includes(k)), cons: set.cons.filter((k) => !keys.includes(k)), debuffs: set.debuffs.filter((k) => !keys.includes(k)) });
const clone = (f) => Object.assign({}, f, { actions: f.actions.map((a) => Object.assign({}, a, { hit: a.hit && Object.assign({}, a.hit), ticks: a.ticks.map((t) => Object.assign({}, t)) })), pet: f.pet.map((p) => Object.assign({}, p)), self: f.self.map((x) => Object.assign({}, x)), auras: JSON.parse(JSON.stringify(f.auras || {})) });

// Everything from a cast on happens later: cuts = [[time of a cast, seconds], ...]
function later(f, cuts) {
  const from = (t) => cuts.reduce((s, [c, d]) => s + (t >= c - 1e-6 ? d : 0), 0), after = (t) => cuts.reduce((s, [c, d]) => s + (t > c + 1e-6 ? d : 0), 0);
  for (const a of f.actions) {
    const t0 = a.t, own = from(t0), move = (t) => t + (t - t0 < 1e-6 ? own : Math.max(own, after(t)));
    a.t = t0 + own; a.end = a.end - t0 < 1e-6 ? a.t : a.channel || a.cast ? a.end + own : move(a.end);
    if (a.hit) a.hit.t = a.hit.t - t0 < 1e-6 ? a.t : a.cast ? a.hit.t + own : move(a.hit.t);
    if (a.applied != null) a.applied = a.applied + own;
    for (const k of a.ticks) k.t = a.channel ? k.t + own : move(k.t);
  }
  for (const p of f.pet) p.t += from(p.t);
  for (const x of f.self) x.t += from(x.t);
  for (const l of Object.values(f.auras || {})) for (const iv of l) { iv[0] += from(iv[0]); iv[1] += from(iv[1]); }
  f.actions = f.actions.filter((a) => a.t < f.dur); f.self = f.self.filter((x) => x.t < f.dur); f.pet = f.pet.filter((p) => p.t <= f.dur);
}
const COOLDOWNS = ['conflagrate', 'shadowburn', 'soulFire', 'deathCoil', 'baneOfDoom'];

// ---------- mistakes ----------
const FILLERS = ['shadowBolt', 'incinerate', 'searingPain', 'wrack', 'drainLife', 'soulFire'];
export const MISTAKES = {
  // nothing is cast in the second half; what is already running keeps ticking
  idleHalf(f) { const at = f.dur / 2; f.actions = f.actions.filter((a) => a.t < at); for (const a of f.actions) if (a.channel && a.end > at + 3) a.end = Math.max(a.t + 0.5, at); f.self = f.self.filter((s) => s.t < at); },
  // Corruption again while it still has two thirds to run, in place of fillers: the running ticks are lost
  earlyRecasts(f, rnd, n = 10) {
    let done = 0; const dots = f.actions.filter((a) => a.key === 'corruption' && a.applied != null && a.tgt === 1);
    for (const d of dots) {
      if (done >= n) break;
      const fill = f.actions.filter((a) => FILLERS.includes(a.key) && a.tgt === 1 && a.t > d.applied + 4 && a.t < d.applied + 9 && a.ticks.length === 0 && a.cast > 0);
      for (const x of fill.slice(0, 1)) {
        const when = x.t, rest = d.ticks.filter((t) => t.t > when);
        const avg = d.ticks.length ? d.ticks.reduce((s, t) => s + t.dmg, 0) / d.ticks.length : 300;
        d.ticks = d.ticks.filter((t) => t.t <= when);
        const until = Math.min(f.dur, when + 18), nextDot = f.actions.find((a) => a.key === 'corruption' && a.tgt === 1 && a.t > d.t && a !== x);
        const ticks = [];
        for (let t = when + 3; t <= until + 1e-6 && (!nextDot || t < nextDot.t || true); t += 3) ticks.push({ t, dmg: Math.round(avg), crit: false, resisted: 0 });
        Object.assign(x, { key: 'corruption', cast: 0, channel: 0, end: when, hit: null, missed: false, applied: when, dot: true, dotDur: 18, every: 3, ticks: nextDot ? ticks.filter((t) => t.t < nextDot.t) : ticks, early: true });
        done++; void rest;
      }
    }
    f.truth.earlyRecasts = done;
  },
  // every 4th filler with a cast time is stopped at 60%: nothing comes of it
  stopped(f) {
    let i = 0, n = 0;
    for (const a of f.actions) if (FILLERS.includes(a.key) && a.cast > 0.5 && ++i % 4 === 0) { a.stopped = true; a.hit = null; a.applied = null; a.ticks = []; a.missed = false; n++; }
    f.truth.stopped = n;
  },
  // Corruption is cast once and never again: fillers in its place
  dotDropped(f) {
    let first = true; const fill = f.actions.filter((a) => a.hit && FILLERS.includes(a.key) && !a.hit.crit);
    const model = fill[0];
    for (const a of f.actions) if (a.key === 'corruption') {
      if (first && a.applied != null) { first = false; continue; }
      if (first) continue;
      a.ticks = []; a.applied = null; a.missed = false; a.dot = false;
      if (model) { a.key = model.key; a.cast = Math.min(model.cast, a.gcd || 1.5); a.end = a.t + a.cast; a.hit = { t: a.end, dmg: model.hit.dmg, crit: false, resisted: 0 }; a.mana = a.mana; }
      else a.drop = true;
    }
    f.actions = f.actions.filter((a) => !a.drop && a.end <= f.dur);
  },
  // Corruption is resisted on the first cast and only cast again after 20 s
  dotResisted(f) {
    const list = f.actions.filter((a) => a.key === 'corruption');
    const a = list.find((x) => x.applied != null); if (!a) return;
    const until = a.t + 20; a.missed = true; a.applied = null; a.ticks = [];
    f.actions = f.actions.filter((x) => x.key !== 'corruption' || x === a || x.t >= until);
    f.truth.resisted = 1;
  },
  // dead from 50% to 70%
  death(f) {
    const at = f.dur * 0.5, back = f.dur * 0.7;
    f.actions = f.actions.filter((a) => a.t < at ? true : a.t >= back);
    for (const a of f.actions) {
      if (a.t < at && a.end > at) { a.stopped = a.cast > 0; a.hit = null; a.missed = false; a.end = Math.min(a.end, at); a.ticks = a.ticks.filter((t) => t.t <= at); if (a.cast) { a.applied = null; a.ticks = []; } }
    }
    f.pet = f.pet.filter((p) => p.t < at || p.t > back + 8);
    f.self = f.self.filter((s) => s.t < at || s.t > back);
    f.deaths = [{ t: at, until: back }];
  },
  // ---- for the reviews ----
  // a pause of 0.9 s before every 8th cast
  longWaits(f) {
    const cuts = f.actions.filter((a, i) => i && i % 8 === 0).map((a) => [a.t, 0.9]);
    later(f, cuts); f.truth.waitsAdded = cuts.length;
  },
  // nothing at all in the first 5 seconds
  lateStart(f) { later(f, [[0, 5]]); f.truth.lateStart = 5; },
  // every second Shadow Trance runs out without its instant Shadow Bolt
  procWasted(f) {
    const l = f.auras.shadowTrance || [];
    let n = 0;
    l.forEach((iv, i) => {
      if (i % 2 === 0) return;
      const at = f.actions.findIndex((a) => a.key === 'shadowBolt' && !a.cast && Math.abs(a.t - iv[1]) < 0.02);
      if (at < 0) return;
      f.actions.splice(at, 1); n++;
      const nx = l[i + 1];
      if (nx && nx[0] <= iv[0] + 10) { nx[0] = iv[0]; iv[2] = true; } else iv[1] = Math.min(iv[0] + 10, f.dur);   // the next proc renews it
    });
    f.auras.shadowTrance = l.filter((iv) => !iv[2]); f.truth.procsWasted = n;
  },
  // every second use of a spell with a cooldown is left out, and everything on a use button after the first
  cooldownsHeld(f) {
    const n = {}; let gone = 0;
    f.actions = f.actions.filter((a) => { if (!COOLDOWNS.includes(a.key)) return true; n[a.key] = (n[a.key] || 0) + 1; if (n[a.key] % 2 === 0) { gone++; return false; } return true; });
    f.self = f.self.filter((x) => !x.use || !(n['use ' + x.use] = (n['use ' + x.use] || 0) + 1, n['use ' + x.use] > 1));
    f.truth.cooldownsLeft = gone;
  },
  // out of mana at half time: 12 s without a cast, the five casts before it show less and less mana
  manaDry(f) {
    const at = f.dur / 2, before = f.actions.filter((a) => a.t < at && a.end <= at + 0.1);
    before.slice(-5).forEach((a, i) => { a.mana = [900, 620, 380, 190, 45][i]; });
    f.actions = f.actions.filter((a) => a.end <= at + 0.1 || a.t >= at + 12);
    f.truth.dry = { from: before.length ? before[before.length - 1].end : at, to: at + 12, low: 45 };
  },
  // Life Tap at full mana: the first four
  tapsHigh(f) { const l = f.actions.filter((a) => a.key === 'lifeTap').slice(0, 4); for (const a of l) { a.mana = 6422; const i = f.actions.indexOf(a); f.actions.slice(Math.max(0, i - 3), i).forEach((b) => { b.mana = 6422; }); } f.truth.tapsHigh = l.length; },
  // the demon does nothing for 15 s and for 10 s
  demonGaps(f) { f.pet = f.pet.filter((p) => !(p.t > 30 && p.t < 45) && !(p.t > 90 && p.t < 100)); f.truth.demonGaps = 2; },
  // the demon stands still for 40 s
  demonStill(f) { f.pet = f.pet.filter((p) => !(p.t > 40 && p.t < 80)); f.truth.demonStill = 40; },
  // no demon at all, and none was sacrificed
  noDemon(f) { f.pet = []; f.petKind = null; f.truth.noDemon = true; },
  // nearly no crit: bad luck, not a mistake
  unlucky(f) {
    const avg = {};
    const all = f.actions.flatMap((a) => (a.hit ? [[a.key, a.hit]] : []).concat(a.ticks.map((k) => ['t' + a.key, k]))).filter(([, h]) => h.dmg > 0);
    for (const [k, h] of all) { const o = avg[k] || (avg[k] = [0, 0, 0, 0]); o[h.crit ? 2 : 0] += h.dmg; o[h.crit ? 3 : 1]++; }
    let n = 0, i = 0;
    for (const [k, h] of all) if (h.crit && ++i % 8) { const o = avg[k], f2 = o[1] && o[3] ? Math.max(1.4, (o[2] / o[3]) / (o[0] / o[1])) : 1.5; h.crit = false; h.dmg = Math.round(h.dmg / f2); n++; }
    f.truth.critsTaken = n;
  },
  // six of ten casts go to adds
  adds(f, rnd) {
    for (const a of f.actions) if (a.tgt === 1 && rnd() < 0.65) a.tgt = 100 + Math.floor(rnd() * 5);
    for (const p of f.pet) if (rnd() < 0.65) p.tgt = 100 + Math.floor(rnd() * 5);
  },
};

// ---------- a data set (one report) ----------
const PET_NAMES = { imp: 'Zaltip', succubus: 'Veritha', felhunter: 'Grimvosh', voidwalker: 'Thogmar' };
const PET_GAME = { imp: 416, succubus: 1863, felhunter: 417, voidwalker: 1860 };
const PET_SPELL = { firebolt: [11763, 'Firebolt', 4], lashOfPain: [11780, 'Lash of Pain', 32], melee: [1, 'Melee', 1], brand: [1293697, 'Demonic Brand', 32] };
const USES = { 'Blood Fury': [20572, 'Blood Fury'], 'Major Spellblasting Potion': [1251932, 'Major Spellblasting Potion'], 'Demonic / Dark Rune': [16666, 'Demonic Rune'], 'Weakness Analyzer': [1272438, 'Weakness Analyzer'], 'Amplify Curse': [18288, 'Amplify Curse'] };
const AURAS = { bloodFury: [20572, 'Blood Fury'], spPotion: [1251932, 'Major Spellblasting Potion'], shadowTrance: [17941, 'Shadow Trance'], 'tr:trinket2': [1272438, 'Weakness Analyzer'], decimation: [440873, 'Decimation'], amplifyCurse: [18288, 'Amplify Curse'] };
// how the buffs of other people and your consumables look in a log: [spell, name]
export const BUFF_AURAS = {
  arcaneIntellect: [23028, 'Arcane Brilliance'], markOfTheWild: [21850, 'Gift of the Wild'], fortitude: [21564, 'Prayer of Fortitude'], divineSpirit: [27681, 'Prayer of Spirit'],
  blessingOfKings: [25898, 'Greater Blessing of Kings'], concentrationAura: [19746, 'Concentration Aura'], blessingOfWisdom: [25918, 'Greater Blessing of Wisdom'], manaSpring: [10494, 'Mana Spring'],
  moonkinAura: [24907, 'Moonkin Aura'], flaskSupremePower: [17628, 'Supreme Power'], greaterArcaneElixir: [17539, 'Greater Arcane Elixir'], shadowPower: [11474, 'Shadow Power'], firePower: [7844, 'Fire Power'],
  elixirMongoose: [17538, 'Elixir of the Mongoose'], greaterMageblood: [1250948, 'Greater Mageblood Elixir'], bakedSalmon: [1249520, 'Well Fed'],
};
const WEAPON = { wizardOil: 2627, brilliantWizardOil: 2628 };
const BOSS_AURAS = { sunderArmor: [11597, 'Sunder Armor'], faerieFire: [9907, 'Faerie Fire'], judgementOfWisdom: [20355, 'Judgement of Wisdom'], curseOfRecklessness: [11717, 'Curse of Recklessness'], coeOther: [1311680, 'Curse of the Elements'] };
const DEBUFF_AURAS = { isb: [17800, 'Shadow Vulnerability'], brand: [1293696, 'Demonic Brand'] };

export class Report {
  constructor({ game = 'forever', code = 'aB3dE6gH9jK2mN5p', title = 'Training night', gameVersion = 7, zone = { id: 900, name: 'Training Halls' }, startTime = 1795910400000, beginFirst } = {}) {
    this.game = game;
    this.actors = []; this.abilities = new Map(); this.events = []; this.fights = []; this.truth = [];
    this.report = { code, title, startTime, endTime: startTime, revision: 0, segments: 1, exportedSegments: 1, visibility: 'public', zone, owner: { id: 1, name: 'ExampleUser' }, guild: null,
      region: { id: 2, name: 'Europe', slug: 'EU', compactName: 'EU' }, archiveStatus: { isArchived: false, isAccessible: true, archiveDate: null }, fights: this.fights };
    this.gameVersion = gameVersion; this.beginFirst = !!beginFirst; this.now = 12345; this.nextId = 1; this.nextFight = 1;
    this.ability(1, 'Melee', 1);
  }
  actor(o) { const a = Object.assign({ id: this.nextId++, gameID: null, icon: '', name: '', petOwner: null, server: null, subType: '', type: 'NPC' }, o); this.actors.push(a); return a; }
  player(name, cls = 'Warlock', server = 'Trainingsrealm') { return this.actor({ name, type: 'Player', subType: cls, icon: cls, server }); }
  petOf(p, kind) {
    const gameID = PET_GAME[kind] || 9999;
    return this.actors.find((a) => a.type === 'Pet' && a.petOwner === p.id && a.gameID === gameID) || this.actor({ name: PET_NAMES[kind] || 'Minion', type: 'Pet', subType: 'Pet', gameID, petOwner: p.id });
  }
  npc(name, gameID, boss) { return this.actors.find((a) => a.type === 'NPC' && a.gameID === gameID && a.name === name) || this.actor({ name, type: 'NPC', subType: boss ? 'Boss' : 'NPC', gameID, icon: boss ? 'Boss' : 'NPC' }); }
  ability(id, name, school) { if (!this.abilities.has(id)) this.abilities.set(id, { gameID: id, icon: 'inv_misc_questionmark.jpg', name, type: String(school || 1) }); return id; }
  spell(key, ranks) {
    if (ranks && ranks[key]) return this.ability(ranks[key], loadWL().SPELLS[key].name, 32);
    const s = loadWL().SPELLS[key];
    if (!s) return this.ability(99990000 + key.length, key, 32);
    return this.ability(s.id, s.name, s.school === 'fire' ? 4 : 32);
  }

  // A boss fight. opt: {name, encounterID, dur, kill, size, bosses: n, adds, casters: [{player, build, seed, mistake, gear}], gap, trash, pullOf, others: [players]}
  fight(opt) {
    const dur = opt.dur, start = Math.round(opt.at != null ? opt.at : (this.now += opt.gap || 20000)), end = start + Math.round(dur * 1000);
    const nB = opt.bosses || 1, bosses = [];
    for (let i = 0; i < nB; i++) bosses.push(this.npc(nB > 1 ? opt.name + ' ' + 'ABC'[i] : opt.name, 190000 + (opt.encounterID || 0) % 10000 + i * 7, !opt.trash));
    const add = opt.adds ? this.npc('Training Add', 180001, false) : null;
    const id = opt.parent ? opt.parent.id : this.nextFight++;
    const players = opt.casters.map((c) => c.player).concat(opt.others || []);
    const pets = new Set();
    for (const c of opt.casters) {
      const t = this.playerEvents({ c, start, end, dur, id, bosses, add, kill: opt.kill !== false, name: opt.name, hp: opt.hp || 'points', endPct: opt.trash || opt.kill !== false ? 0 : opt.bossPct || 23.45 });
      t.uid = opt.parent ? id + '.' + opt.pullId : String(id); t.start = start; t.boss = opt.name;
      for (const p of t.pets) pets.add(p);
      this.truth.push(t);
    }
    if (opt.casters.length && opt.others && opt.others.length) this.bossDebuffs(opt.casters[0].set || usualSet(), { start, end, id, bosses, others: opt.others, coeBy: opt.coeBy });
    if (opt.background) this.background(opt.background, { start, end, id, boss: bosses[0], players, noCasts: opt.noCasts });
    this.now = Math.max(this.now, end);
    this.report.endTime = this.report.startTime + this.now + 5000;
    const npcs = bosses.map((b) => ({ id: b.id, gameID: b.gameID, instanceCount: 1, groupCount: 1, petOwner: null })).concat(add ? [{ id: add.id, gameID: add.gameID, instanceCount: 5, groupCount: 1, petOwner: null }] : []);
    const info = { name: opt.name, encounterID: opt.trash ? 0 : opt.encounterID, kill: opt.trash ? null : opt.kill !== false, startTime: start, endTime: end, npcs, players, pets, bosses };
    if (opt.parent) return info;
    const f = { id, name: opt.name, encounterID: info.encounterID, originalEncounterID: null, kill: info.kill, startTime: start, endTime: end, size: opt.size || 20, difficulty: opt.trash ? null : opt.difficulty || 3,
      averageItemLevel: 61.2, bossPercentage: opt.trash ? null : opt.kill === false ? opt.bossPct || 23.45 : 0.01, fightPercentage: opt.trash ? null : opt.kill === false ? opt.bossPct || 23.45 : 0.01, completeRaid: false, inProgress: false,
      lastPhase: 0, lastPhaseAsAbsoluteIndex: 0, lastPhaseIsIntermission: false, keystoneLevel: null, keystoneAffixes: null, keystoneBonus: null, keystoneTime: null,
      friendlyPlayers: players.map((p) => p.id), enemyPlayers: [], enemyNPCs: npcs, enemyPets: [], friendlyNPCs: [], gameZone: { id: 5001, name: 'Training Halls' }, maps: [{ id: 1 }], phaseTransitions: null, dungeonPulls: null,
      friendlyPets: [...pets].map((x) => ({ id: x, gameID: this.actors.find((a) => a.id === x).gameID, instanceCount: 1, groupCount: 1, petOwner: this.actors.find((a) => a.id === x).petOwner })) };
    this.fights.push(f);
    return f;
  }

  bossDebuffs(set, { start, end, id, bosses, others, coeBy }) {
    set.debuffs.forEach((k, i) => {
      const a = BOSS_AURAS[k]; if (!a) return;
      const src = k === 'coeOther' && coeBy ? coeBy : others[i % others.length];
      for (const b of bosses) {
        const base = { sourceID: src.id, targetID: b.id, abilityGameID: this.ability(a[0], a[1], 1), fight: id }, t = start + 300 + 200 * i;
        this.events.push(Object.assign({ timestamp: t, type: 'applydebuff' }, base));
        if (k === 'sunderArmor') for (let n = 2; n <= 5; n++) this.events.push(Object.assign({ timestamp: t + 400 * n, type: 'applydebuffstack', stack: n }, base));
        for (let x = t + 20000; x < end - 1000; x += 20000) this.events.push(Object.assign({ timestamp: x, type: 'refreshdebuff' }, base));
        this.events.push(Object.assign({ timestamp: end, type: 'removedebuff' }, base));
      }
    });
  }
  // the buffs a Warlock has: [[spell, name]], own ones first
  auraList(c) {
    const set = c.set || usualSet(), l = [[11735, 'Demon Armor']];
    for (const k of set.buffs.concat(set.cons, Object.keys(c.fade || {}).filter((x) => !set.buffs.includes(x) && !set.cons.includes(x)))) if (BUFF_AURAS[k]) l.push(BUFF_AURAS[k]);
    const b = loadWL().BUILDS.find((x) => x.key === c.build), SAC = { imp: [18789, 'Burning Wish'], succubus: [18791, 'Touch of Shadow'] };
    if (b && SAC[b.sacrifice] && c.mistake !== 'noDemon') l.push(SAC[b.sacrifice]);
    return l.concat(c.auras || []);
  }

  // A dungeon run: one report fight, the pulls inside it. Forever runs come like this.
  dungeon({ name, pulls, casters, others = [], gap = 20000 }) {
    const id = this.nextFight++, start = (this.now += gap), parent = { id }, list = [];
    const allPets = new Set();
    casters.forEach((c) => {
      if (c.combatant === false) return;
      this.events.push(Object.assign({ timestamp: start, fight: id }, this.combatant(Object.assign({}, c, pulls[0].set ? { set: pulls[0].set } : {}), loadWL().BUILDS.find((b) => b.key === c.build), c.player)));
    });
    pulls.forEach((p, i) => {
      const before = i && pulls[i - 1].set, now = p.set;
      if (i && (before || now)) casters.forEach((c) => {
        const A = this.auraList(Object.assign({}, c, { set: before || c.set })), B = this.auraList(Object.assign({}, c, { set: now || c.set })), at = this.now + 4000;
        for (const x of A) if (!B.some((y) => y[0] === x[0])) this.events.push({ timestamp: at, type: 'removebuff', sourceID: c.player.id, targetID: c.player.id, abilityGameID: this.ability(x[0], x[1], 1), fight: id });
        for (const x of B) if (!A.some((y) => y[0] === x[0])) this.events.push({ timestamp: at + 1000, type: 'applybuff', sourceID: c.player.id, targetID: c.player.id, abilityGameID: this.ability(x[0], x[1], 1), fight: id });
      });
      const info = this.fight(Object.assign({ casters: casters.map((c, k) => Object.assign({}, c, p.set ? { set: p.set } : {}, { seed: c.seed + i * 17 + k, noCasts: !!p.noCasts, combatant: false })), others, gap: 15000, parent, pullId: i + 1 }, p));
      info.pets.forEach((x) => allPets.add(x));
      for (let n = 0; n < (p.times || 1); n++) list.push({ id: i + 1, name: info.name, encounterID: info.encounterID, kill: p.trash ? null : info.kill, startTime: info.startTime, endTime: info.endTime, x: 10 * i, y: 5, boundingBox: { minX: 0, maxX: 10, minY: 0, maxY: 10 }, maps: [{ id: 1 }],
        enemyNPCs: info.npcs.map((n) => ({ id: n.id, gameID: n.gameID, minimumInstanceID: 1, maximumInstanceID: n.instanceCount, minimumInstanceGroupID: 1, maximumInstanceGroupID: 1 })) });
    });
    const players = casters.map((c) => c.player).concat(others), npcs = new Map();
    list.forEach((p) => p.enemyNPCs.forEach((n) => npcs.set(n.id, { id: n.id, gameID: n.gameID, instanceCount: n.maximumInstanceID, groupCount: 1, petOwner: null })));
    this.fights.push({ id, name, encounterID: 61234, originalEncounterID: null, kill: true, startTime: start, endTime: this.now, size: 5, difficulty: 10, averageItemLevel: 58.1, bossPercentage: 0.01, fightPercentage: 0.01, completeRaid: false, inProgress: false,
      lastPhase: 0, lastPhaseAsAbsoluteIndex: 0, lastPhaseIsIntermission: false, keystoneLevel: 3, keystoneAffixes: [], keystoneBonus: 1, keystoneTime: this.now - start,
      friendlyPlayers: players.map((p) => p.id), enemyPlayers: [], enemyNPCs: [...npcs.values()], enemyPets: [], friendlyNPCs: [], gameZone: { id: 5002, name }, maps: [{ id: 1 }], phaseTransitions: null, dungeonPulls: list,
      friendlyPets: [...allPets].map((x) => ({ id: x, gameID: this.actors.find((a) => a.id === x).gameID, instanceCount: 1, groupCount: 1, petOwner: this.actors.find((a) => a.id === x).petOwner })) });
  }

  // Everything one Warlock does in one fight, as API events. Returns what really happened (for the tests).
  playerEvents({ c, start, end, dur, id, bosses, add, kill, name, hp = 'points', endPct = 0 }) {
    const rnd = rand(c.seed * 7919 + id), f = clone(simFight({ build: c.build, dur: Math.max(20, dur), seed: c.seed, targets: c.simTargets || 1, set: c.set, noDemon: c.mistake === 'noDemon' }));
    f.dur = dur; f.truth = {}; f.deaths = [];
    if (c.mistake) [].concat(c.mistake).forEach((m) => MISTAKES[m](f, rnd));
    const me = c.player, pet = f.petKind ? this.petOf(me, f.petKind) : null, ev = [];
    const truth = { player: me.id, name: me.name, build: c.build, dur, total: 0, own: 0, pet: 0, bossDmg: 0, casts: {}, stopped: 0, early: 0, earlyTicks: 0, byKey: {}, deaths: f.deaths, pets: pet ? [pet.id] : [], extra: f.truth, simDps: f.r.dps,
      hp: { mode: hp, endPct }, waits: [], petTimes: [], procs: {}, uses: {}, taps: [], lowMana: Infinity, resisted: 0, crits: 0 };
    // the boss's health falls in a straight line
    const hpPct = (t) => Math.max(0, 100 - (100 - endPct) * Math.max(0, Math.min(dur, t)) / dur);
    truth.hpAt = hpPct;
    const health = (n, t) => {
      if (hp === 'none') return null;
      const share = n >= 100 ? Math.max(0.05, 1 - (t % 20) / 20) : hpPct(t) / 100, max = hp === 'percent' ? 100 : hp === 'zero' ? 0 : n >= 100 ? 42000 : 1250000;
      return { resourceActor: 2, classResources: [{ amount: 0, max: 0, type: 0 }], hitPoints: Math.round(share * max), maxHitPoints: max, spellPower: 0, attackPower: 0, armor: 3700, x: 120, y: 240, facing: 157, mapID: 1, itemLevel: 63 };
    };
    const at = (t) => start + Math.round(t * 1000);
    const push = (t, o) => { const ts = at(t); if (ts > end || t < -5) return null; if (c.noCasts && /cast$/.test(o.type)) return o; const e = Object.assign({ timestamp: ts }, o, { fight: id }); ev.push(e); return e; };
    const tgt = (n) => {
      if (n === 0) return { targetID: me.id };
      if (n >= 100 && add) return { targetID: add.id, targetInstance: n - 99 };
      return { targetID: bosses[Math.min(n, bosses.length) - 1].id };
    };
    const res = (a) => ({ resourceActor: 1, classResources: [{ amount: Math.max(0, Math.round(a.mana)), max: Math.round(f.r.maxMana || f.maxMana || 6422), type: 0 }], hitPoints: 4000, maxHitPoints: 4000, spellPower: 500, attackPower: 100, armor: 900, x: 100, y: 200, facing: 10, mapID: 1, itemLevel: 60 });
    const dmgOf = (key, t, n, o, src) => {
      const e = push(t, Object.assign({ type: 'damage', sourceID: src || me.id }, tgt(n), o, health(n, t)));
      if (!e) return;
      truth.resisted += o.resisted || 0; if (!src && o.hitType === 2) truth.crits++;
      if (src) truth.petTimes.push(t);
      const sum = (o.amount || 0) + (o.absorbed || 0);
      truth.total += sum; if (src) truth.pet += sum; else truth.own += sum;
      if (n < 100) truth.bossDmg += sum;
      truth.byKey[key] = (truth.byKey[key] || 0) + sum;
    };
    const died = (t) => f.deaths.some((d) => t > d.t && t < d.until);
    // actions
    const dots = [];
    f.actions.sort((a, b) => a.t - b.t);
    if (!c.noCasts) f.actions.forEach((a, i) => {
      const b = f.actions[i - 1];
      if (a.t > dur) return;
      if (!b) { truth.waits.push({ t: a.t, key: a.key, wait: null }); return; }
      const free = Math.max(b.missed && b.channel ? b.t : Math.min(b.end, a.t), b.t + (b.gcd || 1.5));
      truth.waits.push({ t: a.t, key: a.key, wait: f.deaths.some((d) => d.t >= b.t && d.t <= a.t) ? null : Math.max(0, a.t - free) });
    });
    for (const a of f.actions) {
      const ab = this.spell(a.key, c.ranks), T = tgt(a.tgt), base = Object.assign({ sourceID: me.id }, T, { abilityGameID: ab });
      const begun = a.cast > 0 ? push(a.t, Object.assign({ type: 'begincast' }, base)) : null;
      // a stopped cast that would still be running at the end of the fight, with nothing after it, is a cut cast in a log (not stopped)
      if (a.stopped) { if (!c.noCasts && begun && !(a.t + a.cast > dur - 0.1 && !f.actions.some((b) => b.t > a.t && b.t <= dur))) truth.stopped++; continue; }
      const done = a.channel || !a.cast ? a.t : a.end;
      if (done > dur) continue;
      const ok = push(done, Object.assign({ type: 'cast' }, base, res(a)));
      if (!ok) continue;
      // a channel the end of the fight cuts off before its first tick is no cast
      if (!c.noCasts && !(a.channel && !a.missed && dur - a.t < 3.5 && !a.ticks.some((k) => k.t <= dur))) {
        truth.casts[a.key] = (truth.casts[a.key] || 0) + 1;
        (truth.uses[a.key] = truth.uses[a.key] || []).push(done);
        if (a.key === 'lifeTap') truth.taps.push({ t: done, mana: Math.round(a.mana) });
        truth.lowMana = Math.min(truth.lowMana, Math.max(0, Math.round(a.mana)));
      }
      if (a.missed) { dmgOf(a.key, done, a.tgt, { abilityGameID: ab, hitType: 14, amount: 0 }); continue; }
      if (a.hit) dmgOf(a.key, a.hit.t, a.tgt, Object.assign({ abilityGameID: ab, hitType: a.hit.crit ? 2 : 1, amount: Math.round(a.hit.dmg) }, a.hit.resisted ? { resisted: a.hit.resisted } : {}));
      if (a.channel) {
        push(a.t, Object.assign({ type: 'applydebuff' }, base));
        push(Math.min(a.end, dur), Object.assign({ type: 'removedebuff' }, base));
      } else if (a.applied != null && a.tgt) dots.push({ key: a.key, ab, tgt: a.tgt, t: a.applied, base, dur: a.dotDur || (a.key === 'curseOfElements' ? 300 : 0), ticks: a.ticks, every: a.every });
      for (const k of a.ticks) if (k.t <= dur + 1e-9) dmgOf(a.key, k.t, a.tgt, Object.assign({ abilityGameID: ab, hitType: k.crit ? 2 : 1, amount: Math.round(k.dmg), tick: true }, k.resisted ? { resisted: k.resisted } : {}));
    }
    // debuffs: apply / refresh / remove per spell and target; a debuff ends at its own end, at the next bane / curse, or with the fight
    const groups = new Map();
    for (const d of dots) { const g = d.key + '|' + d.tgt; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(d); }
    for (const list of groups.values()) {
      list.forEach((d, i) => {
        const lastTick = d.ticks.length ? Math.max(...d.ticks.map((x) => x.t)) : 0;
        d.until = Math.min(dur, Math.max(d.t + (d.dur || lastTick - d.t), lastTick));   // until its end, as if nothing followed
        const nx = list[i + 1], prev = list[i - 1], running = prev && prev.until > d.t + 1e-6;
        // put on again while ticks were still to come
        if (running && d.dur && prev.t + prev.dur > d.t + 0.31) { const left = Math.round(prev.dur / (d.every || 3)) - Math.floor((d.t - prev.t + 0.02) / (d.every || 3)); if (left > 0) { truth.early++; truth.earlyTicks += left; } }
        push(d.t, Object.assign({ type: running ? 'refreshdebuff' : 'applydebuff' }, d.base));
        if (!nx || nx.t > d.until + 1e-6) push(d.until, Object.assign({ type: 'removedebuff' }, d.base));
      });
    }
    // buffs on yourself, debuffs that come with it
    for (const [k, iv] of Object.entries(f.auras || {})) {
      const b = AURAS[k], d = DEBUFF_AURAS[k], x = b || d;
      if (!x) continue;
      const ab = this.ability(x[0], x[1], 32), base = { sourceID: me.id, targetID: b ? me.id : bosses[0].id, abilityGameID: ab };
      for (const [p, q] of iv) {
        if (p >= dur || died(p) || (c.mistake === 'idleHalf' && p > dur / 2)) continue;
        if (b) { const o = truth.procs[k] || (truth.procs[k] = { gained: 0, used: 0 }); o.gained++; if (k === 'shadowTrance' && f.actions.some((a) => a.key === 'shadowBolt' && !a.cast && Math.abs(a.t - q) < 0.02)) o.used++; }
        push(p, Object.assign({ type: b ? 'applybuff' : 'applydebuff' }, base)); push(Math.min(q, dur), Object.assign({ type: b ? 'removebuff' : 'removedebuff' }, base));
      }
    }
    for (const s of f.self) if (s.use) {
      const u = USES[s.use] || [1390000 + s.use.length, s.use];
      if (s.t <= dur) (truth.uses[s.use] = truth.uses[s.use] || []).push(s.t);
      push(s.t, Object.assign({ type: 'cast', sourceID: me.id, targetID: me.id, abilityGameID: this.ability(u[0], u[1], 1) }, res({ mana: 3000 })));
    }
    if (c.aura) {
      const ab = this.ability(10299, 'Retribution Aura', 2);
      for (let t = 2; t < dur; t += 4) { dmgOf('aura', t, 1, { abilityGameID: ab, hitType: 1, amount: 60 }); truth.aura = (truth.aura || 0) + 60; }
    }
    // the pet
    if (pet) {
      for (const p of f.pet) {
        const [ab, nm, sch] = PET_SPELL[p.key] || [1399999, p.key, 1]; this.ability(ab, nm, sch);
        if (p.t > dur) continue;
        if (p.key !== 'melee' && p.key !== 'brand') push(p.t, Object.assign({ type: 'cast', sourceID: pet.id }, tgt(p.tgt || 1), { abilityGameID: ab }));
        if (p.miss) dmgOf('pet:' + p.key, p.t, p.tgt || 1, { abilityGameID: ab, hitType: p.key === 'melee' ? 0 : 14, amount: 0 }, pet.id);
        else dmgOf('pet:' + p.key, p.t, p.tgt || 1, Object.assign({ abilityGameID: ab, hitType: p.crit ? 2 : p.glance ? 6 : 1, amount: Math.round(p.dmg) }, p.resisted ? { resisted: p.resisted } : {}), pet.id);
      }
    }
    for (const d of f.deaths) {
      push(d.t, { type: 'death', sourceID: bosses[0].id, targetID: me.id, abilityGameID: 0, killerID: bosses[0].id, killingAbilityGameID: 1 });
      push(d.until, { type: 'resurrect', sourceID: (c.healer || me).id, targetID: me.id, abilityGameID: this.ability(20773, 'Redemption', 2) });
    }
    // buffs that fade (their part of the fight)
    for (const [k, part] of Object.entries(c.fade || {})) push(dur * part, { type: 'removebuff', sourceID: me.id, targetID: me.id, abilityGameID: this.ability(BUFF_AURAS[k][0], BUFF_AURAS[k][1], 1) });
    if (c.combatant !== false) push(0, this.combatant(c, f.build, me));
    // order as in a log: by time, a cast before its damage
    // order: at one moment the cast that ends comes before the next one that begins (default), or after it (beginFirst)
    const rank = { combatantinfo: 0, removedebuff: 1, removebuff: 1, cast: 2, applybuff: 4, applydebuff: 4, refreshdebuff: 4, damage: 5, begincast: this.beginFirst ? 1 : 6, death: 7, resurrect: 8 };
    ev.forEach((e, i) => { e._i = i; });
    ev.sort((x, y) => x.timestamp - y.timestamp || (rank[x.type] ?? 9) - (rank[y.type] ?? 9) || x._i - y._i);
    ev.forEach((e) => { delete e._i; });
    for (const e of ev) this.events.push(e);
    return truth;
  }
  combatant(c, build, me) {
    const WL = loadWL(), G = (WL.PRE_BIS_GEAR && WL.PRE_BIS_GEAR[c.build]) || { slots: {}, enchants: {} };
    const order = ['head', 'neck', 'shoulder', 'shirt', 'chest', 'waist', 'legs', 'feet', 'wrist', 'hands', 'finger1', 'finger2', 'trinket1', 'trinket2', 'back', 'mainHand', 'offHand', 'ranged', 'tabard'];
    const gear = order.map((s) => { const id = G.slots[s] || 0, g = { id, quality: id ? 3 : 0, itemLevel: id ? 60 : 0, bonusIDs: [] }, e = G.enchants[s]; if (e && e.id) g.permanentEnchant = e.id; return g; });
    const oil = (c.set || usualSet()).cons.map((k) => WEAPON[k]).find(Boolean), weapon = gear[order.indexOf('mainHand')];
    if (oil && weapon.id) weapon.temporaryEnchant = oil;
    // the real points of the build, one entry per talent: nodeID = the talent's number, id = the spell it teaches
    let left = c.points || 99;
    const tree = [];
    for (const k of Object.keys(build.talents || {})) {
      const t = WL.TALENT_BY_KEY[k], rank = Math.min(left, build.talents[k]);
      if (t && rank > 0) { tree.push({ id: 100000 + t.wid, rank, nodeID: t.wid }); left -= rank; }
    }
    return { type: 'combatantinfo', sourceID: me.id, gear: c.noGear ? [] : gear, talents: [], talentTree: tree, pvpTalents: [], specID: 1455, faction: 1, expansion: 'forever',
      auras: this.auraList(c).map(([id, name]) => ({ source: me.id, ability: this.ability(id, name, 1), stacks: 1, icon: 'inv_misc_questionmark.jpg', name })),
      strength: 60, agility: 60, stamina: 220, intellect: 260, spirit: 160, dodge: 0, parry: 0, block: 0, armor: 900, critSpell: 8, hasteSpell: 0, hitSpell: 7, mastery: 0, leech: 0, speed: 0 };
  }
  // Other people's events (raiders, the boss): they must not get into the Warlock's numbers.
  background(n, { noCasts,  start, end, id, boss, players }) {
    const others = players.filter((p) => p.subType !== 'Warlock'); if (!others.length) return;
    const ab = this.ability(10181, 'Frostbolt', 16), cor = this.ability(589, 'Shadow Word: Pain', 32), hit = this.ability(26350, 'Cleave', 1);
    const evs = [];
    for (let i = 0; i < n; i++) {
      const p = others[i % others.length], ts = start + Math.floor((end - start) * (i + 0.5) / n);
      if (!noCasts) evs.push({ timestamp: ts, type: 'cast', sourceID: p.id, targetID: boss.id, abilityGameID: ab, fight: id });
      evs.push({ timestamp: ts, type: 'damage', sourceID: p.id, targetID: boss.id, abilityGameID: ab, fight: id, hitType: 1, amount: 777 });
      if (i % 5 === 0) evs.push({ timestamp: ts, type: i % 10 ? 'removedebuff' : 'applydebuff', sourceID: p.id, targetID: boss.id, abilityGameID: cor, fight: id });
      if (i % 4 === 0) evs.push({ timestamp: ts, type: 'damage', sourceID: boss.id, targetID: p.id, abilityGameID: hit, fight: id, hitType: 1, amount: 1200 });
    }
    for (const e of evs) this.events.push(e);
  }
  done() {
    if (!this.keepOrder) { this.events.forEach((e, i) => { if (e) e._i = i; }); this.events.sort((a, b) => a.timestamp - b.timestamp || a._i - b._i); this.events.forEach((e) => { if (e) delete e._i; }); }
    this.actors.push({ id: -1, gameID: 0, icon: null, name: 'Environment', petOwner: null, server: null, subType: 'NPC', type: 'NPC' });
    this.report.masterData = { logVersion: 17, gameVersion: this.gameVersion, lang: 'en', actors: this.actors, abilities: [...this.abilities.values()] };
    return { game: this.game, report: this.report, events: this.events, truth: this.truth, oddOrder: !!this.keepOrder };
  }
}

// ---------- the scenarios ----------
const OTHER = [['Bertram', 'Warrior'], ['Cassia', 'Priest'], ['Dorin', 'Mage'], ['Elwyn', 'Rogue'], ['Fenna', 'Druid'], ['Gorim', 'Shaman'], ['Hilda', 'Hunter'], ['Ivo', 'Paladin']];
function raidWith(rep, names = ['Voidella']) {
  const locks = names.map((n) => rep.player(n, 'Warlock')), others = OTHER.map(([n, c]) => rep.player(n, c));
  return { locks, others };
}
function oneFight(o = {}) {
  const rep = new Report(o.report || {}), { locks, others } = raidWith(rep, o.names);
  rep.fight(Object.assign({ name: 'Training Boss', encounterID: 60001, dur: 150, kill: true, others, background: 120,
    casters: [{ player: locks[0], build: o.build || BUILDS[0], seed: o.seed || 5, mistake: o.mistake, simTargets: o.simTargets, set: o.set, fade: o.fade, auras: o.auras, combatant: o.combatant, healer: others[1], aura: !!(o.fight && o.fight.aura) }] }, o.fight || {}));
  return rep.done();
}
export const SCENARIOS = {
  perfect: { text: 'A sim fight as it is', builds: true, make: (b, o) => oneFight({ build: b, seed: o.seed || 5 }) },
  beginFirst: { text: 'The same, but at one moment the next begincast comes before the cast', builds: true, make: (b) => oneFight({ build: b, report: { beginFirst: true } }) },
  stoppedBegin: { text: 'Every 4th filler stopped, begincast first', make: () => oneFight({ build: 'demo_pact_succ_sb', mistake: 'stopped', report: { beginFirst: true } }) },
  idleHalf: { text: 'No cast in the second half', builds: true, make: (b) => oneFight({ build: b, mistake: 'idleHalf' }) },
  earlyRecasts: { text: 'Corruption again while it still runs', make: () => oneFight({ build: 'destro_incin_ds', mistake: 'earlyRecasts' }) },
  stopped: { text: 'Every 4th filler stopped', make: () => oneFight({ build: 'demo_pact_succ_sb', mistake: 'stopped' }) },
  dotDropped: { text: 'Corruption cast once and never again', make: () => oneFight({ build: 'demo_pact_fire', mistake: 'dotDropped' }) },
  dotResisted: { text: 'Corruption resisted, next one 20 s later', make: () => oneFight({ build: 'wrack_ds', mistake: 'dotResisted' }) },
  death: { text: 'Dead from 50% to 70%', make: () => oneFight({ build: 'demo_pact_succ_sb', mistake: 'death' }) },
  twoBosses: { text: 'Two bosses, DoTs on both', make: () => oneFight({ build: 'destro_incin_succ', simTargets: 2, fight: { bosses: 2, name: 'Training Twins' } }) },
  adds: { text: 'Two thirds of the damage on adds', make: () => oneFight({ build: 'demo_pact_fire', mistake: 'adds', fight: { adds: true } }) },
  wipe: { text: 'A wipe at 42%', make: () => oneFight({ build: 'destro_incin_ds', fight: { kill: false, bossPct: 42.1, dur: 95 } }) },
  petsApart: { text: "A player's events do not hold the pets'", opt: { petsInPlayer: false }, make: () => oneFight({ build: 'demo_pact_succ_sb' }) },
  auraHolder: { text: 'An aura list is asked for by its carrier', opt: { auraHolder: true }, make: () => oneFight({ build: 'wrack_ds' }) },
  raid: {
    text: 'A raid of 15 bosses, with trash and wipes', make() {
      const rep = new Report({ title: 'Raid night' }), { locks, others } = raidWith(rep);
      for (let i = 0; i < 15; i++) {
        if (i % 3 === 0) rep.fight({ name: 'Training Trash', trash: true, dur: 35, others, casters: [{ player: locks[0], build: 'demo_pact_fire', seed: 40 + i, combatant: false }] });
        const kill = i % 5 !== 4;
        rep.fight({ name: 'Training Boss ' + (i + 1), encounterID: 60100 + i, dur: 60 + i * 13, kill, others, background: 60, casters: [{ player: locks[0], build: 'demo_pact_fire', seed: 70 + i, mistake: i % 4 === 1 ? 'stopped' : i % 4 === 3 ? 'idleHalf' : undefined }] });
      }
      return rep.done();
    },
  },
  dungeon: {
    text: 'A dungeon run with three bosses and trash pulls', make() {
      const rep = new Report({ title: 'Dungeon run', zone: { id: 901, name: 'Dungeons' } }), { locks, others } = raidWith(rep);
      rep.dungeon({ name: 'Training Halls', others: others.slice(0, 4), casters: [{ player: locks[0], build: 'destro_incin_ds', seed: 30 }],
        pulls: [{ name: 'Training Trash', trash: true, dur: 25 }, { name: 'First Trainer', encounterID: 61001, dur: 48 }, { name: 'Training Trash', trash: true, dur: 22 },
          { name: 'Second Trainer', encounterID: 61002, dur: 70 }, { name: 'Last Trainer', encounterID: 61003, dur: 101 }] });
      return rep.done();
    },
  },
  classic: { text: 'Classic Era: 95 s on a boss', make: classicEra },
  dupPulls: {
    text: 'A dungeon run whose pulls are listed several times', make() {
      const rep = new Report({ title: 'Dungeon run', zone: { id: 901, name: 'Dungeons' } }), { locks, others } = raidWith(rep);
      rep.dungeon({ name: 'Training Halls', others: others.slice(0, 4), casters: [{ player: locks[0], build: 'destro_incin_ds', seed: 30 }],
        pulls: [{ name: 'Training Trash', trash: true, dur: 25, times: 2 }, { name: 'First Trainer', encounterID: 61001, dur: 48, times: 3 }, { name: 'Last Trainer', encounterID: 61003, dur: 70, times: 2 }] });
      return rep.done();
    },
  },
  noCasts: {
    text: 'A dungeon run, one boss pull without any cast lines', make() {
      const rep = new Report({ title: 'Dungeon run', zone: { id: 901, name: 'Dungeons' } }), { locks, others } = raidWith(rep);
      rep.dungeon({ name: 'Training Halls', others: others.slice(0, 4), casters: [{ player: locks[0], build: 'destro_incin_ds', seed: 30 }],
        pulls: [{ name: 'First Trainer', encounterID: 61001, dur: 48, background: 60 }, { name: 'Last Trainer', encounterID: 61003, dur: 70, noCasts: true, background: 60 }] });
      return rep.done();
    },
  },
  levelling: {
    text: 'A levelling Warlock: 30 points, low ranks', make() {
      const rep = new Report({ title: 'Levelling' }), { locks, others } = raidWith(rep);
      rep.fight({ name: 'Training Boss', encounterID: 60001, dur: 60, others, casters: [{ player: locks[0], build: 'demo_pact_succ_sb', seed: 5, points: 30, noGear: true,
        ranks: { shadowBolt: 7641, corruption: 7648, immolate: 2941, baneOfAgony: 6217, lifeTap: 1456, searingPain: 17919, drainLife: 7651 } }] });
      return rep.done();
    },
  },
  wwwLink: { text: 'A www link to a Forever report', host: 'www', make: () => oneFight({ build: 'wrack_ds' }) },
  foreverLink: { text: 'A forever link to a Classic Era report', host: 'forever', make: () => classicEra() },
  retAura: { text: 'Retribution Aura among the damage', make: () => oneFight({ build: 'wrack_ds', fight: { aura: true } }) },
  raidBuffed: { text: 'Fully raid-buffed, everything in the log', builds: true, make: (b) => oneFight({ build: b, seed: 12, set: usualSet() }) },
  unbuffed: {
    text: 'A dungeon of five, nobody buffs', builds: true, make(b) {
      const rep = new Report({ title: 'Dungeon run', zone: { id: 901, name: 'Dungeons' } }), { locks, others } = raidWith(rep);
      rep.dungeon({ name: 'Training Halls', others: others.slice(0, 4), casters: [{ player: locks[0], build: b, seed: 30, set: NOTHING }],
        pulls: [{ name: 'First Trainer', encounterID: 61001, dur: 90 }, { name: 'Last Trainer', encounterID: 61003, dur: 120 }] });
      return rep.done();
    },
  },
  fading: { text: 'Two buffs fade, at 30% and at 70%', make: () => oneFight({ build: 'destro_incin_ds', set: less(usualSet(), 'flaskSupremePower'), fade: { flaskSupremePower: 0.3, greaterArcaneElixir: 0.7 } }) },
  runStart: {
    text: "Combatant info at the run's start only, the flask is gone at the last pull", make() {
      const rep = new Report({ title: 'Dungeon run', zone: { id: 901, name: 'Dungeons' } }), { locks, others } = raidWith(rep);
      const one = { buffs: ['arcaneIntellect', 'fortitude'], cons: ['buildOil', 'flaskSupremePower'], debuffs: [] }, two = { buffs: ['arcaneIntellect', 'fortitude', 'blessingOfKings'], cons: ['buildOil'], debuffs: [] };
      rep.dungeon({ name: 'Training Halls', others: others.slice(0, 4), casters: [{ player: locks[0], build: 'destro_incin_ds', seed: 30, set: one }],
        pulls: [{ name: 'First Trainer', encounterID: 61001, dur: 60, set: one }, { name: 'Training Trash', trash: true, dur: 25, set: one }, { name: 'Last Trainer', encounterID: 61003, dur: 90, set: two }] });
      return rep.done();
    },
  },
  noInfo: { text: 'No combatant info at all', make: () => oneFight({ build: 'wrack_ds', combatant: false }) },
  otherCoe: {
    text: "Another Warlock keeps Curse of the Elements up", make() {
      const rep = new Report(), { locks, others } = raidWith(rep, ['Voidella', 'Schattolas']), U = usualSet(), set = Object.assign({}, U, { debuffs: U.debuffs.concat('coeOther') });
      rep.fight({ name: 'Training Boss', encounterID: 60001, dur: 150, others: others.concat(locks[1]), coeBy: locks[1], casters: [{ player: locks[0], build: 'destro_incin_ds', seed: 5, set }] });
      return rep.done();
    },
  },
  worldBuff: { text: 'The world buff, and buffs the sim does not know', make: () => oneFight({ build: 'wrack_ds', auras: [[1304678, 'Might of Stormwind'], [1304594, "Warchief's Blessing"], [11390, 'Arcane Elixir'], [3593, 'Elixir of Fortitude'], [1400001, '<b>Blessing</b> of the Training Dummy']] }) },
  // ---- for the reviews ----
  hpPercent: { text: "The boss's health in percent", make: () => oneFight({ build: 'wrack_ds', fight: { hp: 'percent' } }) },
  hpNone: { text: "No health in the log", make: () => oneFight({ build: 'wrack_ds', fight: { hp: 'none' } }) },
  hpZero: { text: "Health 0 of 0 in the log", make: () => oneFight({ build: 'wrack_ds', fight: { hp: 'zero' } }) },
  procWasted: { text: 'Every second Shadow Trance runs out', make: () => oneFight({ build: 'wrack_ds', mistake: 'procWasted' }) },
  cooldownsHeld: { text: 'Every second cooldown is left out', make: () => oneFight({ build: 'destro_incin_ds', mistake: 'cooldownsHeld' }) },
  manaDry: { text: 'Out of mana at half time', make: () => oneFight({ build: 'destro_incin_succ', mistake: 'manaDry' }) },
  tapsHigh: { text: 'Life Tap at full mana', make: () => oneFight({ build: 'demo_pact_succ_sb', mistake: 'tapsHigh' }) },
  demonGaps: { text: 'The demon stands still twice', make: () => oneFight({ build: 'demo_pact_succ_sb', mistake: 'demonGaps' }) },
  demonStill: { text: 'The demon stands still for 40 s', make: () => oneFight({ build: 'demo_pact_succ_sb', mistake: 'demonStill' }) },
  noDemon: { text: 'A Demonology Warlock without a demon', make: () => oneFight({ build: 'demo_pact_succ_sb', mistake: 'noDemon' }) },
  longWaits: { text: 'A pause before every 8th cast', builds: true, make: (b) => oneFight({ build: b, mistake: 'longWaits' }) },
  lateStart: { text: 'Nothing in the first 5 seconds', make: () => oneFight({ build: 'demo_pact_fire', mistake: 'lateStart' }) },
  unlucky: { text: 'Nearly no crits', builds: true, make: (b) => oneFight({ build: b, mistake: 'unlucky' }) },
  compare: {
    text: 'The same boss three times, two Warlocks', make() {
      const rep = new Report({ title: 'Raid night' }), { locks, others } = raidWith(rep, ['Voidella', 'Schattolas']);
      rep.fight({ name: 'Training Boss', encounterID: 60001, dur: 110, kill: false, bossPct: 35, others, background: 40, casters: [{ player: locks[0], build: 'demo_pact_fire', seed: 5, mistake: ['stopped', 'longWaits'] }, { player: locks[1], build: 'wrack_ds', seed: 6 }] });
      rep.fight({ name: 'Training Boss', encounterID: 60001, dur: 150, others, background: 40, casters: [{ player: locks[0], build: 'demo_pact_fire', seed: 7 }, { player: locks[1], build: 'demo_pact_fire', seed: 8, mistake: 'earlyRecasts' }] });
      rep.fight({ name: 'Another Boss', encounterID: 60002, dur: 130, others, background: 40, casters: [{ player: locks[0], build: 'demo_pact_fire', seed: 9, mistake: 'idleHalf' }] });
      return rep.done();
    },
  },
  shortPull: { text: 'A pull of 12 seconds', make: () => oneFight({ build: 'demo_pact_fire', fight: { dur: 12 } }) },
  filterRefused: { text: 'The API refuses every filter', opt: { refuseFilter: true }, make: () => oneFight({ build: 'destro_incin_ds' }) },
  noWarlock: { text: 'No Warlock in the report', make() { const rep = new Report(); const others = OTHER.map(([n, c]) => rep.player(n, c)); rep.fight({ name: 'Training Boss', encounterID: 60001, dur: 60, others, casters: [], background: 100 }); return rep.done(); } },
  noBoss: { text: 'Trash only', make() { const rep = new Report(), { locks, others } = raidWith(rep); rep.fight({ name: 'Training Trash', trash: true, dur: 40, others, casters: [{ player: locks[0], build: BUILDS[0], seed: 3 }] }); return rep.done(); } },
  empty: { text: 'A report without fights', make() { const rep = new Report(); rep.player('Voidella'); return rep.done(); } },
  twoWarlocks: {
    text: 'Two Warlocks on one boss, the same debuffs', make() {
      const rep = new Report(), { locks, others } = raidWith(rep, ['Voidella', 'Schattolas']);
      rep.fight({ name: 'Training Boss', encounterID: 60001, dur: 150, others, background: 80, casters: [{ player: locks[0], build: 'demo_pact_succ_sb', seed: 5 }, { player: locks[1], build: 'wrack_ds', seed: 9 }] });
      rep.fight({ name: 'Training Boss 2', encounterID: 60002, dur: 80, others, casters: [{ player: locks[1], build: 'wrack_ds', seed: 10 }] });
      return rep.done();
    },
  },
  twoLoose: { text: 'Two Warlocks, and the API gives the debuffs of everyone', opt: { looseAuras: true }, make: () => SCENARIOS.twoWarlocks.make() },
  twoHolder: { text: 'Two Warlocks, aura lists asked for by carrier', opt: { auraHolder: true }, make: () => SCENARIOS.twoWarlocks.make() },
  odd: { text: 'Missing fields, unknown types, strange names', make: oddReport },
  emptyPages: { text: 'Some pages empty with a continuation, small pages', opt: { pageSize: 100, emptyPages: true }, make: () => oneFight({ build: 'wrack_ds' }) },
  stuck: { text: 'A page whose continuation never moves on', opt: { stuck: true }, make: () => oneFight({ build: 'wrack_ds', fight: { dur: 60 } }) },
  huge: {
    text: 'A long report: 60 fights, 40 players, two Warlocks', make() {
      const rep = new Report({ title: 'Long night' }), { locks, others } = raidWith(rep, ['Voidella', 'Schattolas']);
      for (let i = 0; i < 30; i++) others.push(rep.player('Raider' + i, ['Mage', 'Rogue', 'Warrior'][i % 3]));
      for (let i = 0; i < 60; i++) rep.fight({ name: 'Training Boss ' + (i % 15 + 1), encounterID: 60200 + i % 15, dur: 240 + (i % 7) * 30, kill: i % 4 === 0, others, background: 600,
        casters: [{ player: locks[0], build: BUILDS[i % 2 ? 4 : 0], seed: 200 + i % 6 }, { player: locks[1], build: 'wrack_ds', seed: 300 + i % 6 }] });
      return rep.done();
    },
  },
};
// ---------- errors ----------
const err = (f) => ({ text: f.text, error: true, opt: f.opt, make: f.make || (() => oneFight({ build: 'wrack_ds', fight: { dur: 60 } })) });
Object.assign(SCENARIOS, {
  http401: err({ text: 'Token refused (401)', opt: { fail: () => ({ status: 401, body: { error: 'Unauthenticated.' } }) } }),
  http429: err({ text: 'Too many requests (429)', opt: { fail: () => ({ status: 429, body: { status: 429, error: 'You have exceeded your rate limit.' }, headers: { 'Retry-After': '1800' } }) } }),
  late429: err({ text: 'Too many requests, in the middle of the events', opt: { fail: (i) => i.n > 3 ? { status: 429, body: { status: 429, error: 'You have exceeded your rate limit.' } } : null } }),
  http500: err({ text: 'Server error (500)', opt: { fail: () => ({ status: 500, html: '<html><body>Server Error</body></html>' }) } }),
  http503: err({ text: 'Down for maintenance (503)', opt: { fail: () => ({ status: 503, html: 'Service Unavailable' }) } }),
  private: err({ text: 'A private report', opt: { fail: () => ({ body: { errors: [{ message: 'You do not have permission to view this report.', extensions: { category: 'user' }, path: ['reportData', 'report'], locations: [{ line: 2, column: 3 }] }], data: { reportData: { report: null } } } }) } }),
  missing: err({ text: 'No such report', opt: { fail: () => ({ body: { errors: [{ message: 'This report does not exist.', path: ['reportData', 'report'] }], data: { reportData: { report: null } } } }) } }),
  nullReport: err({ text: 'No report and no error', opt: { fail: () => ({ body: { data: { reportData: { report: null } } } }) } }),
  archived: err({ text: 'An archived report', make() { const s = oneFight({ build: 'wrack_ds', fight: { dur: 60 } }); s.report.archiveStatus = { isArchived: true, isAccessible: false, archiveDate: 1700000000 }; return s; } }),
  graphql: err({ text: 'GraphQL errors, no data', opt: { fail: () => ({ body: { errors: [{ message: 'Internal server error', extensions: { category: 'internal' } }] } }) } }),
  eventsError: err({ text: 'GraphQL error on the events only', opt: { fail: (i) => i.isEvents ? { body: { errors: [{ message: 'Internal server error' }], data: { reportData: { report: { events: null } } } } } : null } }),
  network: err({ text: 'No connection', opt: { fail: () => ({ throw: new TypeError('Failed to fetch') }) } }),
  notJson: err({ text: 'An answer that is not JSON', opt: { fail: () => ({ html: '<!doctype html><title>Just a moment</title>' }) } }),
  jsonNull: err({ text: 'JSON, but null', opt: { fail: () => ({ body: null }) } }),
});

function classicEra() {
  const rep = new Report({ game: 'vanilla', code: 'Zy8xW6vU4tS2rQ1p', title: 'Classic night', zone: { id: 2006, name: 'Naxxramas' }, gameVersion: 2 });
  const me = rep.player('Opencoil', 'Warlock', 'Exampleheim'), others = OTHER.map(([n, c]) => rep.player(n, c));
  const boss = rep.npc('Patchwerk', 16028, true), start = 40000, dur = 95, id = 7, end = start + dur * 1000, rnd = rand(4);
  const A = { sear: rep.ability(17923, 'Searing Pain', 4), imm: rep.ability(25309, 'Immolate', 4), tap: rep.ability(11689, 'Life Tap', 32), reck: rep.ability(11717, 'Curse of Recklessness', 32), burn: rep.ability(18871, 'Shadowburn', 32), shot: rep.ability(5019, 'Shoot', 32) };
  const truth = { uid: '7', player: me.id, name: me.name, build: null, dur, total: 0, own: 0, pet: 0, bossDmg: 0, casts: {}, stopped: 1, byKey: {}, deaths: [], pets: [], start, extra: {}, boss: 'Patchwerk' };
  let mana = 5400;
  const E = (t, o) => { if (t <= dur) rep.events.push(Object.assign({ timestamp: start + Math.round(t * 1000) }, o, { fight: id })); };
  const cast = (t, ab, key, begin, cost, target) => {
    if (begin != null) E(begin, { type: 'begincast', sourceID: me.id, targetID: target || boss.id, abilityGameID: ab });
    mana = Math.max(0, mana - cost);
    E(t, { type: 'cast', sourceID: me.id, targetID: target || boss.id, abilityGameID: ab, resourceActor: 1, classResources: [{ amount: 0, max: 0, type: 0 }] });
    truth.casts[key] = (truth.casts[key] || 0) + 1;
  };
  const dmg = (t, ab, key, amount, o) => { if (t > dur) return; E(t, Object.assign({ type: 'damage', sourceID: me.id, targetID: boss.id, abilityGameID: ab, hitType: 1, amount }, o)); truth.total += amount; truth.own += amount; truth.bossDmg += amount; truth.byKey[key] = (truth.byKey[key] || 0) + amount; };
  cast(0.2, A.reck, 'curseOfRecklessness', null, 160); E(0.2, { type: 'applydebuff', sourceID: me.id, targetID: boss.id, abilityGameID: A.reck });
  let t = 1.7, nextImm = 0, taps = 0, halted = false;
  while (t < dur - 2) {
    if (t >= nextImm) {
      cast(t + 1.5, A.imm, 'immolate', t, 380); const at = t + 1.5, again = nextImm > 0;
      dmg(at, A.imm, 'immolate', 560); E(at, { type: again ? 'refreshdebuff' : 'applydebuff', sourceID: me.id, targetID: boss.id, abilityGameID: A.imm });
      for (let k = 1; k <= 5; k++) if (at + 3 * k < at + 14.9 || k === 5) dmg(at + 3 * k, A.imm, 'immolate', 210, { tick: true });
      nextImm = at + 15.01; t += 1.5;
    } else if (t > 30 && !halted) { halted = true; E(t, { type: 'begincast', sourceID: me.id, targetID: boss.id, abilityGameID: A.sear }); t += 1; }   // stopped after a second
    else if (mana < 900) { mana += 900; cast(t, A.tap, 'lifeTap', null, 0, me.id); taps++; t += 1.5; }
    else if (t > dur - 10 && !truth.casts.shadowburn) { cast(t, A.burn, 'shadowburn', null, 365); dmg(t, A.burn, 'shadowburn', 1400, { hitType: 2 }); t += 1.5; }
    else {
      cast(t + 1.5, A.sear, 'searingPain', t, 168);
      const r = rnd(), amount = r < 0.06 ? 0 : r < 0.3 ? 1280 : 850;
      dmg(t + 1.5, A.sear, 'searingPain', amount, { hitType: r < 0.06 ? 14 : r < 0.3 ? 2 : 1 }); t += 1.5;
    }
  }
  E(t, { type: 'begincast', sourceID: me.id, targetID: boss.id, abilityGameID: A.sear });
  E(dur, { type: 'removedebuff', sourceID: me.id, targetID: boss.id, abilityGameID: A.reck });
  E(dur, { type: 'removedebuff', sourceID: me.id, targetID: boss.id, abilityGameID: A.imm });
  rep.events.push({ timestamp: start, type: 'combatantinfo', fight: id, sourceID: me.id, gear: [{ id: 22506, quality: 4, icon: 'x.jpg', itemLevel: 88, permanentEnchant: 2591 }, { id: 23057, quality: 4, icon: 'x.jpg', itemLevel: 88 }], expansion: 'classic', talents: [{ id: 0, icon: 'x.jpg' }, { id: 21 }, { id: 30 }], auras: [{ source: me.id, ability: 22888, stacks: 1, icon: 'x.jpg', name: 'Rallying Cry of the Dragonslayer' }], intellect: 300, spirit: 150, stamina: 300 });
  rep.ability(22888, 'Rallying Cry of the Dragonslayer', 1);
  rep.fights.push({ id, name: 'Patchwerk', encounterID: 1118, originalEncounterID: null, kill: true, startTime: start, endTime: end, size: 40, difficulty: 4, averageItemLevel: 80, bossPercentage: 0.01, fightPercentage: 0.01, completeRaid: false, inProgress: false, keystoneLevel: null,
    friendlyPlayers: [me.id].concat(others.map((o) => o.id)), enemyPlayers: [], enemyNPCs: [{ id: boss.id, gameID: 16028, instanceCount: 1, groupCount: 1, petOwner: null }], friendlyPets: [], enemyPets: [], friendlyNPCs: [], gameZone: { id: 533, name: 'Naxxramas' }, maps: [{ id: 1 }], dungeonPulls: null });
  rep.background(200, { start, end, id, boss, players: [me].concat(others) });
  rep.report.endTime = rep.report.startTime + end + 1000;
  truth.taps = taps; rep.truth.push(truth);
  return rep.done();
}

// A normal fight plus things a log may hold and nobody expects. The normal part must still come out right.
function oddReport() {
  const rep = new Report({ title: '<img src=x onerror="window.__xss=1">' }), { locks, others } = raidWith(rep, ['<b>Void</b>ella']);
  const me = locks[0], proto = rep.player('__proto__', 'Warlock'), noName = rep.player(null, 'Mage', null);
  rep.fight({ name: '<script>window.__xss=2</script>', encounterID: 60001, dur: 100, others: others.concat(proto, noName), background: 50, casters: [{ player: me, build: 'wrack_ds', seed: 5 }] });
  const f = rep.fights[0], s = f.startTime, boss = f.enemyNPCs[0].id, weird = rep.ability(1234567, '__proto__', 32), html = rep.ability(1234568, '<i>constructor</i>', 32);
  const odd = (dt, e, k) => rep.events.push(Object.assign({ timestamp: s + dt, odd: k || true }, e));
  odd(1000, { type: 'flyingpig', sourceID: me.id, fight: f.id });
  odd(2000, {});                                                                       // nothing but a time
  odd(2500, { type: 'damage', fight: f.id }, 'DamageDone');                            // no source, target, ability, amount
  odd(3000, { type: 'damage', fight: f.id, sourceID: me.id, targetID: boss, abilityGameID: weird, hitType: 99, amount: 0 }, 'DamageDone');
  odd(3100, { type: 'damage', fight: f.id, sourceID: me.id, targetID: boss, abilityGameID: html, hitType: 1 }, 'DamageDone');
  odd(3200, { type: 'damage', fight: f.id, sourceID: me.id, targetID: boss, abilityGameID: weird, hitType: 1, amount: 'many' }, 'DamageDone');
  odd(3300, { type: 'damage', fight: f.id, sourceID: me.id, targetID: boss, abilityGameID: 999999, hitType: 1, amount: null }, 'DamageDone');   // ability not in the list
  odd(4000, { type: 'cast', fight: f.id, sourceID: me.id, abilityGameID: weird }, 'Casts');
  odd(4100, { type: 'cast', fight: f.id, sourceID: me.id, targetID: 987654, abilityGameID: 17923, classResources: 'x' }, 'Casts');
  rep.truth[0].casts.searingPain = (rep.truth[0].casts.searingPain || 0) + 1;         // a cast all the same
  odd(4200, { type: 'cast', fight: f.id, sourceID: me.id, targetID: boss, abilityGameID: null, classResources: [] }, 'Casts');
  odd(4300, { type: 'begincast', fight: f.id }, 'Casts');
  odd(5000, { type: 'removedebuff', fight: f.id, sourceID: me.id, targetID: boss, abilityGameID: 603 }, 'Debuffs');                              // ends what never began
  odd(5100, { type: 'applydebuff', fight: f.id, sourceID: me.id, abilityGameID: weird }, 'Debuffs');
  odd(5200, { type: 'refreshdebuff', fight: f.id, sourceID: me.id, targetID: boss, abilityGameID: weird }, 'Debuffs');
  odd(6000, { type: 'removebuff', fight: f.id, targetID: me.id, abilityGameID: 11735 }, 'Buffs');
  odd(6100, { type: 'death', fight: f.id }, 'Deaths');
  odd(6200, { type: 'combatantinfo', fight: f.id, sourceID: me.id, gear: 'none', talents: null, auras: {} }, 'CombatantInfo');
  odd(6300, { type: 'damage', fight: f.id, sourceID: boss, targetID: me.id, abilityGameID: 1, hitType: 1, amount: 500 }, 'DamageTaken');
  for (const k of ['Casts', 'DamageDone', 'Debuffs', 'Buffs']) odd(7000, { type: 'mystery', fight: f.id, sourceID: me.id, targetID: boss, abilityGameID: weird, note: '<b>' }, k);
  rep.fights.push({ id: 90, name: null, encounterID: 60777, kill: null, startTime: null, endTime: null, friendlyPlayers: null, enemyNPCs: null, friendlyPets: null });
  rep.fights.push({ id: 91, name: 'Zero seconds', encounterID: 60778, kill: true, startTime: rep.now + 1000, endTime: rep.now + 1000, friendlyPlayers: [me.id], enemyNPCs: [], friendlyPets: [] });
  rep.actor({ name: 'Lost pet', type: 'Pet', subType: 'Pet', petOwner: 424242, gameID: 416 });
  return rep.done();
}

// ---------- the mock itself ----------
const built = new Map();
export function scenarioNames() {
  const l = [];
  for (const [k, s] of Object.entries(SCENARIOS)) if (s.builds) BUILDS.forEach((b) => l.push(k + ':' + b)); else l.push(k);
  return l;
}
// The data set of a scenario: 'raid', 'perfect:wrack_ds', or 'perfect:wrack_ds:17' (another seed).
export function buildScenario(name) {
  const [k, b, seed] = String(name).split(':'), s = SCENARIOS[k];
  if (!s) throw new Error('no scenario ' + name);
  const id = [k, b || BUILDS[0], seed || ''].join(':');
  if (!built.has(id)) built.set(id, s.make(b || BUILDS[0], { seed: seed ? Number(seed) : 0 }));
  return built.get(id);
}
export function makeMockFetch({ scenario = 'perfect', opt } = {}) {
  const k = String(scenario).split(':')[0], set = buildScenario(scenario), s = SCENARIOS[k];
  const f = makeAnswer({ [set.report.code]: set }, Object.assign({}, s.opt, opt));
  f.truth = set.truth; f.set = set; f.game = set.game; f.gameVersion = set.report.masterData.gameVersion;
  f.link = 'https://' + (s.host || set.game) + '.warcraftlogs.com/reports/' + set.report.code;
  return f;
}

// ---------- the page's example ----------
export function sampleSet() {
  const rep = new Report({ code: 'ExampLe123456789', title: 'Example: training night', zone: { id: 900, name: 'Training Halls' } });
  const { locks, others } = raidWith(rep, ['Voidella', 'Schattolas']);
  const who = others.slice(0, 5);
  rep.fight({ name: 'Training Boss', encounterID: 60001, dur: 150, others: who, casters: [{ player: locks[0], build: 'demo_pact_fire', seed: 5 }, { player: locks[1], build: 'wrack_ds', seed: 9 }] });
  rep.fight({ name: 'Training Trash', trash: true, dur: 25, others: who, casters: [{ player: locks[0], build: 'demo_pact_fire', seed: 12, combatant: false }] });
  rep.fight({ name: 'Target Dummy Prime', encounterID: 60002, dur: 120, others: who, casters: [{ player: locks[0], build: 'demo_pact_fire', seed: 6, mistake: ['stopped', 'demonGaps'] }, { player: locks[1], build: 'wrack_ds', seed: 10, mistake: 'death', healer: who[1] }] });
  rep.fight({ name: 'Practice Golem', encounterID: 60003, dur: 100, kill: false, bossPct: 31.5, others: who, casters: [{ player: locks[0], build: 'demo_pact_fire', seed: 7, mistake: 'idleHalf' }] });
  rep.fight({ name: 'Practice Golem', encounterID: 60003, dur: 135, others: who, casters: [{ player: locks[0], build: 'demo_pact_fire', seed: 8, mistake: 'dotDropped' }, { player: locks[1], build: 'wrack_ds', seed: 11, mistake: ['dotResisted', 'procWasted'] }] });
  return rep.done();
}
export function writeSample() {
  const s = sampleSet();
  const o = { about: 'Made-up example data (practice fights of the sim, invented names). Not a real log.', game: s.game, report: s.report, events: packEvents(s.events) };
  const file = path.join(ROOT, 'mock', 'sample.json'), text = JSON.stringify(o) + '\n';
  fs.writeFileSync(file, text);
  return { file, bytes: text.length, events: s.events.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'sample') console.log(writeSample());
  else for (const [k, s] of Object.entries(SCENARIOS)) console.log((k + (s.builds ? ':<build>' : '')).padEnd(22) + s.text);
}
