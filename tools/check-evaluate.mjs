// Checks js/evaluate.js: fights built by hand, and fights of the sim itself written down as a log (a perfect imitation
// must have next to nothing to answer for).
//   node tools/check-evaluate.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { evaluate, evaluateRaid, demonAway } from '../js/evaluate.js';

try { os.setPriority(os.constants.priority.PRIORITY_LOW); } catch (e) { /* not allowed: run as is */ }
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let bad = 0, done = 0;
function assert(ok, what) { if (!ok) throw new Error(what === undefined ? 'wrong' : typeof what === 'string' ? what : JSON.stringify(what)); }
function step(name, fn) {
  try { const r = fn(); done++; console.log('ok   ' + name + (r === undefined ? '' : ': ' + r)); } catch (e) { bad++; console.log('FAIL ' + name + '\n     ' + (e && e.stack || e)); }
}
// Nothing that leaves the evaluation is NaN, infinite or says so.
function sane(v, where) {
  if (typeof v === 'number') assert(Number.isFinite(v), 'not a number at ' + where);
  else if (typeof v === 'string') assert(!/NaN|undefined|Infinity|\[object|null/.test(v), 'text at ' + where + ': ' + v);
  else if (Array.isArray(v)) v.forEach((x, i) => sane(x, where + '[' + i + ']'));
  else if (v && typeof v === 'object') Object.keys(v).forEach(k => sane(v[k], where + '.' + k));
  else assert(v !== undefined, 'undefined at ' + where);
}
function ev(record, sim, spells) {
  const before = JSON.stringify([record, sim]), r = evaluate(record, sim === undefined ? null : sim, spells === undefined ? SPELLS : spells);
  assert(JSON.stringify([record, sim]) === before, 'the record or the sim was changed');
  sane(r, 'ev');
  for (const k of ['dps', 'simDps', 'pct', 'better', 'judged', 'dotsJudged', 'rate', 'costs', 'costNote', 'facts', 'spells', 'notes']) assert(k in r, 'missing ' + k);
  for (let i = 1; i < r.costs.length; i++) assert(r.costs[i - 1].dps >= r.costs[i].dps || (i === 1 && r.costs[0].id === 'noDemon'), 'order of the costs');
  assert(r.costs.length <= 6, 'more than six costs');
  r.costs.forEach(c => assert(c.id && c.title && c.detail && Math.abs(c.dps * 10 - Math.round(c.dps * 10)) < 1e-6, 'a cost: ' + JSON.stringify(c)));
  assert(new Set(r.costs.map(c => c.id)).size === r.costs.length && new Set(r.facts.map(f => f.id)).size === r.facts.length, 'the same id twice');
  return r;
}
const cost = (r, id) => r.costs.find(c => c.id === id);
const fact = (r, id) => r.facts.find(f => f.id === id);
const noted = (r, s) => r.notes.some(n => n.includes(s));
const near = (a, b, d) => Math.abs(a - b) <= (d === undefined ? 0.05 : d);

// ---------------------------------------------------------------------------------------------------------------------
// the spells: the page's own list when it is there, else a short one like it
// ---------------------------------------------------------------------------------------------------------------------
const SHORT = {
  shadowBolt: { name: 'Shadow Bolt', kind: 'direct' }, immolate: { name: 'Immolate', kind: 'dot', duration: 15, tickEvery: 3, ticks: 5 },
  corruption: { name: 'Corruption', kind: 'dot', duration: 18, tickEvery: 3, ticks: 6 }, siphonLife: { name: 'Siphon Life', kind: 'dot', duration: 30, tickEvery: 3, ticks: 10 },
  baneOfAgony: { name: 'Bane of Agony', kind: 'bane', duration: 24, tickEvery: 2, ticks: 12 }, baneOfDoom: { name: 'Bane of Doom', kind: 'bane', duration: 60, tickEvery: 60, ticks: 1 },
  curseOfElements: { name: 'Curse of the Elements', kind: 'curse', duration: 300 }, lifeTap: { name: 'Life Tap', kind: 'utility' }, conflagrate: { name: 'Conflagrate', kind: 'direct' },
  incinerate: { name: 'Incinerate', kind: 'direct' }, searingPain: { name: 'Searing Pain', kind: 'direct' }, shadowburn: { name: 'Shadowburn', kind: 'direct' }, soulFire: { name: 'Soul Fire', kind: 'direct' },
  deathCoil: { name: 'Death Coil', kind: 'direct' }, wrack: { name: 'Wrack', kind: 'channel', duration: 6, tickEvery: 1, ticks: 6 }, drainLife: { name: 'Drain Life', kind: 'channel' },
  petMelee: { name: 'Melee', kind: 'pet' }, firebolt: { name: 'Firebolt', kind: 'pet' }, lashOfPain: { name: 'Lash of Pain', kind: 'pet' }, petOther: { name: 'Demon', kind: 'pet' },
};
let SPELLS = SHORT, listed = 'a short list of its own';
if (fs.existsSync(path.join(ROOT, 'js', 'spells.js'))) {
  try { const m = await import('../js/spells.js'); if (m.SPELLS) { SPELLS = m.SPELLS; listed = 'js/spells.js'; } } catch (e) { console.log('     js/spells.js could not be loaded: ' + e.message); }
}
console.log('spells: ' + listed);

// ---------------------------------------------------------------------------------------------------------------------
// fights by hand
// ---------------------------------------------------------------------------------------------------------------------
const BOSS = { id: 50, inst: 1, name: 'Ragnaros', boss: true }, ADD = { id: 60, inst: 1, name: 'Son of Flame', boss: false };
const nameOf = k => (Object.hasOwn(SPELLS, k) ? SPELLS[k].name : k);
class Fight {
  constructor(dur, o) {
    this.r = Object.assign({ game: 'forever', code: 'x', uid: '1', name: 'Ragnaros', encounterID: 663, kill: true, dur, start: 0, size: 40, bossPct: 0, player: { id: 1, name: 'You', server: 's' }, pets: [],
      bosses: [{ id: 50, name: 'Ragnaros' }], casts: [], dmg: [], debuffs: [], buffs: [], mana: [], deaths: [], combatant: null, totals: null, dps: 0, warnings: [] }, o);
    this.at = 0;
  }
  bar(key, len, o) { o = o || {}; const t = o.t === undefined ? this.at : o.t; this.r.casts.push({ t, end: t + len, key, id: 1, name: nameOf(key), target: o.target === undefined ? BOSS : o.target, status: o.stopped ? 'stopped' : 'done', instant: len === 0, channel: !!o.channel, offGcd: !!o.offGcd, missed: !!o.missed, mana: null });
    if (!o.offGcd) this.at = Math.max(this.at, t + (o.stopped ? len : Math.max(len, 1.5))); return this; }
  now(key, o) { return this.bar(key, 0, o); }
  fill(until, o) { while (this.at + 2.5 <= until + 1e-9) { const t = this.at; this.bar('shadowBolt', 2.5, o); this.hit('shadowBolt', t + 2.5, 1000, o); } return this; }
  wait(s) { this.at += s; return this; }
  hit(key, t, amount, o) { o = o || {}; this.r.dmg.push({ t, key, id: 1, name: nameOf(key), amount, hit: o.hit || 'hit', tick: !!o.tick, pet: o.pet || null, target: o.target === undefined ? BOSS : o.target }); return this; }
  dot(key, intervals, target) { this.r.debuffs.push({ key, id: 1, name: nameOf(key), target: target || BOSS, intervals: intervals.map(i => ({ start: i[0], end: i[1], applied: i[2] || [i[0]] })) }); return this; }
  done() {
    const r = this.r, by = {}; let damage = 0, pet = 0, boss = 0;
    const row = k => by[k] || (by[k] = { name: nameOf(k), casts: 0, hits: 0, crits: 0, ticks: 0, tickCrits: 0, misses: 0, dmg: 0 });
    r.casts.forEach(c => { if (c.status === 'done' && c.key) row(c.key).casts++; });
    r.dmg.forEach(d => { row(d.key).dmg += d.amount; damage += d.amount; if (d.pet) pet += d.amount; if (d.target && d.target.boss) boss += d.amount; });
    r.totals = { damage, own: damage - pet, pet, boss, byKey: by };
    r.dps = r.dur > 0 ? damage / r.dur : 0;
    return r;
  }
}
function simOf(o) {
  return Object.assign({ dps: 600, sd: 30, sorted: [500, 550, 600, 650, 700], dur: 100, busy: 99, dead: 0, petDmg: 0, lifeTaps: 0, endMana: 500, total: 60000,
    byKey: { shadowBolt: { casts: 30, dmg: 40000, ticks: 0 }, corruption: { casts: 6, dmg: 12000, ticks: 33 } }, uptime: {}, sample: [], spells: {
      corruption: { tickDmg: 350, ticks: 6, tickEvery: 3, duration: 18, cast: 1.5 }, immolate: { tickDmg: 250, ticks: 5, tickEvery: 3, duration: 15, cast: 1.5 },
      baneOfAgony: { tickDmg: 250, ticks: 12, tickEvery: 2, duration: 24, cast: 0 }, baneOfDoom: { tickDmg: 5000, ticks: 1, tickEvery: 60, duration: 60, cast: 0 },
      curseOfElements: { dmgTakenPct: 10 }, shadowBolt: { cast: 2.5 } }, gcd: 1.5, minGcd: 1, manaPerTap: 600, buildKey: 'x', buildName: 'X' }, o);
}

step('a full fight: nothing to say', () => {
  const r = ev(new Fight(100).fill(100).done(), simOf({ dps: 400, busy: 100 }));
  assert(r.costs.length === 0 && r.costNote.startsWith('What is left is luck') && r.judged && near(r.dps, 400) && near(r.pct, 100) && near(r.rate, 400), [r.costs, r.dps, r.rate]);
  assert(r.better === 0 && fact(r, 'idle').warn === false, r.better);
  const s = r.spells.find(x => x.key === 'shadowBolt'); assert(s.casts === 40 && s.simCasts === 30 && s.dmg === 40000 && near(s.share, 1) && !s.behind, s);
  assert(r.spells.find(x => x.key === 'corruption').behind && r.spells.find(x => x.key === 'corruption').casts === 0, 'a spell only the sim has');
});
step('idle half: what a second of casting did, the same ahead of the sim and behind it', () => {
  const rec = new Fight(100).fill(50).done(), r = ev(rec, simOf({ dps: 1000, busy: 100 }));
  assert(near(cost(r, 'idle').dps, 200) && fact(r, 'idle').warn && r.costNote.startsWith('Estimates. They overlap, so do not add them up.'), r.costs);
  const s = ev(rec, simOf({ dps: 300, busy: 100 }));
  assert(near(cost(s, 'idle').dps, 200) && !/scaled/.test(s.costNote), s.costs);
  // one DPS behind the sim, level, one ahead, far ahead: the same pauses cost the same
  for (const d of [201, 200, 199, 120]) assert(JSON.stringify(ev(rec, simOf({ dps: d, busy: 100 })).costs) === JSON.stringify(r.costs), 'a sim of ' + d);
  // two casts and long DoTs: a second of casting is not worth more than the time they were spread over
  const few = new Fight(100).now('corruption').now('immolate'); for (let t = 3; t < 60; t += 3) few.hit('corruption', t, 300, { tick: true }); const fr = ev(few.done(), simOf({ dps: 600, busy: 100 })); assert(cost(fr, 'idle').dps <= 600, fr.costs);
  const b = ev(rec, simOf({ dps: 100, busy: 100 })); assert(near(cost(b, 'idle').dps, 200) && !b.costNote.includes('scaled') && b.better === 0, 'ahead of the sim: not scaled');
  const i = ev(rec, simOf({ dps: 1000, busy: 60 })); assert(near(cost(i, 'idle').dps, 40), 'the sim waits too');
  const l = ev(rec, simOf({ dps: 1000, dur: 200, busy: 200 - 80 })); assert(near(cost(l, 'idle').dps, 40), 'a sim of another length');
});
step('busy: overlapping casts, off the global cooldown, channels, unknown instants', () => {
  const f = new Fight(60).now('corruption', { t: 0 }).now('bloodFuryX', { t: 10 }).now('lifeTap', { t: 20, target: null }).bar('wrack', 5, { t: 30, channel: true }).now('shadowburn', { t: 40, offGcd: true }).bar('wrack', 0.5, { t: 50, channel: true }).bar('shadowBolt', 2.5, { t: 59 });
  f.r.casts.push({ t: 21, end: 21, key: null, id: 5, name: 'Proc', target: null, status: 'done', instant: true, channel: false, offGcd: false });
  const r = ev(f.hit('shadowBolt', 30, 6000).done(), simOf({ dur: 60, busy: 60 }));
  // 1.5 Corruption + 1.5 Life Tap + 5 Wrack + 1.5 Wrack (its global cooldown) + 1 of the last bar
  assert(near(r.rate, 6000 / 10.5, 0.01), 'busy ' + 6000 / r.rate);
});
step('the global cooldown with known haste', () => {
  const mk = stats => { const f = new Fight(20).now('corruption').hit('corruption', 5, 1500); f.now('corruption', { t: 10 }); f.r.combatant = { gear: [], talents: null, auras: [], stats }; return f.done(); };
  assert(near(ev(mk({ hastePct: 50 }), simOf()).rate, 1500 / 2, 0.1) && near(ev(mk({ hastePct: 500 }), simOf()).rate, 1500 / 2, 0.1) && near(ev(mk({}), simOf({ gcd: 1.25 })).rate, 1500 / 2.5, 0.1) && near(ev(mk({})).rate, 500, 0.1));
});
step('stopped casts: counted, not in the last second, not by dying', () => {
  const r = ev(new Fight(100).fill(50).bar('shadowBolt', 2, { stopped: true }).bar('shadowBolt', 2, { stopped: true }).fill(98).wait(1).bar('shadowBolt', 2, { stopped: true }).done(), simOf({ dps: 1000, busy: 100 }));
  const c = cost(r, 'stopped'); assert(c && c.detail.startsWith('2 casts') && c.detail.includes('4.0 s') && near(c.dps, 4 * r.rate / 100, 0.06), r.costs);
  assert(fact(r, 'stopped').you.startsWith('2 (4.0 s)') && fact(r, 'stopped').warn);
  const f = new Fight(40).fill(20).bar('shadowBolt', 2, { stopped: true }); f.r.deaths.push({ t: 22, until: null });
  const d = ev(f.done(), simOf({ dur: 40, busy: 40 })); assert(!cost(d, 'stopped') && !fact(d, 'stopped') && cost(d, 'dead'), d.costs);
  const g = new Fight(40).fill(20); g.r.casts.push({ t: 20, end: null, key: 'shadowBolt', status: 'stopped', target: BOSS }); g.at = 35; g.fill(40);
  const e = ev(g.done(), simOf({ dur: 40, busy: 40 })); assert(fact(e, 'stopped').you.startsWith('1 (3.0 s)'), 'a stop nobody saw: the bar is full after 2.5 s ' + fact(e, 'stopped').you);
});
const UP = { corruption: 95 };
step('a target that died, a cast cut by the end of the fight, an item the sim names', () => {
  const f = new Fight(40).fill(20).bar('shadowBolt', 2, { stopped: true }).fill(40); f.r.casts.find(c => c.status === 'stopped').targetDied = true; assert(!fact(ev(f.done(), simOf({ dur: 40, busy: 40 })), 'stopped'));
  const g = new Fight(40).fill(38); g.r.casts.push({ t: 38, end: 40, key: 'corruption', status: 'done', cut: true, target: BOSS, missed: false }); const e = ev(g.r.totals ? g.r : g.done(), simOf({ dur: 40, busy: 40 })); assert(e.rate > 0 && near(fact(e, 'idle').you.startsWith('0.5') ? 1 : 0, 1), fact(e, 'idle').you);
  const h = new Fight(40).fill(40).hit('other:99', 5, 700); h.done(); h.r.totals.byKey['other:99'].name = 'Arcane Shot'; const x = ev(h.r, simOf({ dur: 40, busy: 40, byKey: { 'trinket:5': { casts: 2, dmg: 600, ticks: 0 } }, names: { 'trinket:5': 'Arcane Shot' } })).spells.filter(y => y.name === 'Arcane Shot'); assert(x.length === 1 && x[0].dmg === 700 && x[0].simDmg === 600, x);
});
step('a DoT down: its ticks less the cast it saves', () => {
  const rec = new Fight(100).fill(100).now('corruption', { t: 0 }).dot('corruption', [[0, 18], [50, 68]]).done();
  const r = ev(rec, simOf({ dps: 2000, busy: 100, uptime: UP })), c = cost(r, 'dot:corruption');
  const want = (95 - 36) * (350 * 6 / 18 - r.rate * 1.5 / 18) / 100;
  assert(c && near(c.dps, want, 0.06) && c.detail.includes('36%') && c.detail.includes('95%') && fact(r, 'up:corruption').warn && fact(r, 'up:corruption').you === '36%', [r.costs, want]);
  assert(near(cost(ev(rec, simOf({ dps: 2000, busy: 100, uptime: { 'dot:corruption': 95 } })), 'dot:corruption').dps, c.dps), 'the other way to write it');
  const ok = ev(new Fight(100).fill(100).dot('corruption', [[0, 94.2]]).done(), simOf({ dps: 2000, busy: 100, uptime: UP })); assert(!cost(ok, 'dot:corruption') && !fact(ok, 'up:corruption').warn, 'less than a second');
  const cheap = ev(rec, simOf({ dps: 2000, busy: 100, uptime: UP, spells: { corruption: { tickDmg: 5, ticks: 6, tickEvery: 3, duration: 18, cast: 1.5 } } })); assert(!cost(cheap, 'dot:corruption'), 'a DoT that does not pay');
});
step('the DoT on an add does not count for the boss', () => {
  const r = ev(new Fight(100).fill(100).dot('corruption', [[0, 100]], ADD).done(), simOf({ dps: 2000, busy: 100, uptime: UP })); assert(fact(r, 'up:corruption').you === '0%' && cost(r, 'dot:corruption'));
});
step('the two Banes stand in for each other', () => {
  const r = ev(new Fight(100).fill(100).dot('baneOfAgony', [[0, 24], [24, 48, [24]], [48, 72]]).dot('baneOfDoom', [[72, 100]]).done(), simOf({ dps: 2000, busy: 100, uptime: { baneOfDoom: 60, baneOfAgony: 38 } }));
  assert(!cost(r, 'dot:bane') && fact(r, 'up:bane').you === '100%' && fact(r, 'up:bane').sim === '98%' && !cost(r, 'early:baneOfAgony'), r.costs);
  const m = ev(new Fight(100).fill(100).dot('baneOfAgony', [[0, 24]]).done(), simOf({ dps: 2000, busy: 100, uptime: { baneOfDoom: 60, baneOfAgony: 38 } }));
  assert(near(cost(m, 'dot:bane').dps, 74 * (250 * 12 / 24 - m.rate * 1.5 / 24) / 100, 0.06), m.costs);
  const s = ev(new Fight(100).fill(100).dot('baneOfAgony', [[0, 20]]).dot('baneOfDoom', [[20, 80]]).dot('corruption', []).done(), simOf({ dps: 2000, busy: 100 })); assert(!s.costs.some(c => c.id.startsWith('early')), 'Doom over Agony is not early');
});
step('early recast: the exact ticks lost', () => {
  const run = (iv, extra) => { const f = new Fight(100).fill(100).dot('corruption', iv); (extra || []).forEach(t => f.hit('corruption', t, 100, { tick: true })); return ev(f.done(), simOf({ dps: 3000, busy: 100 })); };
  const a = run([[0, 28, [0, 10]]]); assert(cost(a, 'early:corruption').detail.includes('3 ticks') && near(cost(a, 'early:corruption').dps, 3 * 350 / 100, 0.06) && fact(a, 'early').you === '1 (3 ticks lost)', a.costs);
  const b = run([[0, 58, [0, 17, 34, 40]]]); assert(fact(b, 'early').you === '3 (' + (1 + 1 + 4) + ' ticks lost)', fact(b, 'early').you);
  const c = run([[0, 18, [0]], [18, 36, [18]], [36.5, 54]]); assert(!fact(c, 'early'), 'in time');
  const d = run([[0, 10, [0]], [10.05, 28, [10.05]]]); assert(fact(d, 'early').you === '1 (3 ticks lost)', 'removed and put on at the same moment');
  const e = run([[0, 10, [0]], [11, 29, [11]]]); assert(!fact(e, 'early'), 'it was off for a second: not a recast');
  const near1 = run([[0, 33, [0, 14.95]]], [3, 6, 9, 12, 14.95]); assert(fact(near1, 'early').you === '1 (1 tick lost)', 'the tick of that moment came: ' + fact(near1, 'early').you);
  const near2 = run([[0, 33, [0, 14.95]]], [3, 6, 9, 12]); assert(fact(near2, 'early').you === '1 (2 ticks lost)', 'it did not come: ' + fact(near2, 'early').you);
  const o = run([[0, 18, []], [18, 40, []]]); assert(!fact(o, 'early'), 'open at the pull, unknown since when');
  const w = run([[0, 22, [4]]]), v = run([[0, 22, [-1, 4]]]); assert(fact(v, 'early').you === '1 (5 ticks lost)'); assert(!fact(w, 'early'), 'put on before the log began: not known how many ticks were left');
  const ct = new Fight(100).fill(100).dot('curseOfElements', [[0, 100, [0, 20, 40]]]); assert(!fact(ev(ct.done(), simOf({ uptime: { curseOfElements: 98 } })), 'early'), 'the curse has no ticks');
  const im = new Fight(100).fill(100).now('conflagrate', { t: 8 }).dot('immolate', [[0, 8, [0]], [8.1, 23, [8.1]]]); assert(!fact(ev(im.done(), simOf()), 'early'), 'Conflagrate took it');
  const lo = new Fight(100).fill(100).dot('corruption', [[0, 22, [0, 10]]]); lo.r.debuffs[0].id = 172; if (SPELLS.corruption.lowRanks) assert(fact(ev(lo.done()), 'early').you === '1 (1 tick lost)', 'a low rank lasts 12 s');
  return a.costs[0].title;
});
step('several targets: casting a DoT on each is not casting it too early', () => {
  const ADD2 = { id: 61, inst: 1, name: 'Add', boss: false }, f = new Fight(100).fill(100).dot('corruption', [[0, 96, [0, 18, 36, 54, 72]]]).dot('corruption', [[2, 30, [2, 6, 12]]], ADD2).dot('corruption', [[4, 40, [4, 9, 22]]], { id: 60, inst: 2, name: 'Son of Flame', boss: false });
  const r = ev(f.done(), simOf({ dps: 3000, busy: 100, uptime: { corruption: 96 } })); assert(r.dotsJudged && !cost(r, 'early:corruption') && !fact(r, 'early'), r.costs);
});
step('resisted or missed DoT casts are nobody\'s mistake', () => {
  const mk = missed => { const f = new Fight(100).fill(100).now('corruption', { t: 18, missed }).now('corruption', { t: 36, missed }).now('corruption', { t: 54, missed: false }); return f.dot('corruption', [[0, 18], [54, 72], [72, 100]]).done(); };
  const s = simOf({ dps: 3000, busy: 100, uptime: UP });
  const r = ev(mk(true), s); assert(!cost(r, 'dot:corruption') && !fact(r, 'up:corruption').warn && fact(r, 'up:corruption').you === '64%' && fact(r, 'resisted').you === '2', r.costs);
  assert(cost(ev(mk(false), s), 'dot:corruption'), 'the same without the resists is one');
  const f = new Fight(100).fill(100).dot('corruption', [[0, 18], [36, 100]]).hit('corruption', 18.2, 0, { hit: 'resist' }); assert(!cost(ev(f.done(), s), 'dot:corruption'), 'seen as a resisted hit');
  const g = new Fight(100).fill(100).dot('corruption', [[0, 18]]).hit('corruption', 18.2, 0, { hit: 'resist' }); const x = cost(ev(g.done(), s), 'dot:corruption'); assert(x && x.detail.includes('not held against you'), 'one resist does not excuse the rest');
});
step('casts before the pull count', () => {
  const s = simOf({ dps: 3000, busy: 100, uptime: { corruption: 18 } });
  const f = new Fight(100).bar('corruption', 1.5, { t: -2 }); f.at = 0; const r = ev(f.fill(100).done(), s);
  assert(fact(r, 'up:corruption').you === '18%' && !cost(r, 'dot:corruption') && r.spells.find(x => x.key === 'corruption').casts === 1, fact(r, 'up:corruption'));
  const g = new Fight(100).bar('corruption', 1.5, { t: -4 }).dot('corruption', [[-2.5, 15.5]]); g.at = 0; const q = ev(g.fill(100).done(), s); assert(fact(q, 'up:corruption').you === '16%', fact(q, 'up:corruption').you);
  const h = new Fight(100).bar('corruption', 1.5, { t: -4, target: ADD }); h.at = 0; assert(fact(ev(h.fill(100).done(), s), 'up:corruption').you === '0%', 'on the trash before it');
  const t = new Fight(100).now('lifeTap', { t: -3, target: null }); t.at = 0; assert(!fact(ev(t.fill(100).done(), simOf()), 'taps'), 'a Life Tap before the pull');
  const b = new Fight(100).bar('shadowBolt', 2.5, { t: -2 }); b.at = 0.5; assert(fact(ev(b.fill(100).done(), simOf()), 'idle').you.startsWith('2.0 s'), 'busy starts with the pull: ' + fact(ev(b.done(), simOf()), 'idle').you);
  const e = new Fight(100).bar('corruption', 1.5, { t: -2 }).now('corruption', { t: 5 }).dot('corruption', [[0, 23, [5]]]); e.at = 0; assert(fact(ev(e.fill(100).done(), s), 'early').you === '1 (5 ticks lost)', 'from the cast before the pull: 5.5 s');
});
step('dead', () => {
  const f = new Fight(100).fill(50); f.r.deaths.push({ t: 50, until: 100 }); const r = ev(f.dot('corruption', [[0, 50]]).done(), simOf({ dps: 3000, busy: 100, uptime: { corruption: 100 } }));
  assert(near(cost(r, 'dead').dps, 200) && !cost(r, 'idle') && !cost(r, 'dot:corruption') && fact(r, 'dead').warn && noted(r, 'You died'), r.costs);
  const g = new Fight(100).fill(50); g.r.deaths.push({ t: 50, until: null }); g.at = 60; const q = ev(g.fill(100).done(), simOf({ dps: 3000, busy: 100 })); assert(near(cost(q, 'dead').dps, 10 * q.rate / 100, 0.06), 'a cast ends it: ' + fact(q, 'dead').you);
  const h = new Fight(30); h.r.deaths.push({ t: 0, until: null }); const z = ev(h.done(), simOf()); assert(!z.judged && z.costs.length === 0);
});
step('two bosses, adds, casts on adds: several bosses judged together, much on adds not at all', () => {
  const s = simOf({ dps: 3000, busy: 100, uptime: UP }), B2 = { id: 51, inst: 1, name: 'Second', boss: true };
  // a council: a DoT counts while it is on any of the bosses, the second one from when you went for it
  const a = ev(new Fight(100, { bosses: [{ id: 50 }, { id: 51 }] }).fill(40).fill(60, { target: B2 }).dot('corruption', [[0, 18, [0, 5]]]).done(), s);
  assert(a.dotsJudged && cost(a, 'dot:corruption') && cost(a, 'early:corruption') && cost(a, 'idle') && noted(a, 'You attacked 2 bosses: a DoT counts as up while it was on any of them') && a.dotWindow.bosses === 2 && a.dotWindow.main === 'Ragnaros', a.costs);
  const both = ev(new Fight(100, { bosses: [{ id: 50 }, { id: 51 }] }).fill(50).fill(100, { target: B2 }).dot('corruption', [[0, 50]]).dot('corruption', [[50, 100]], B2).done(), s);
  assert(both.dotsJudged && !cost(both, 'dot:corruption') && fact(both, 'up:corruption').you === '100%', 'on one boss, then on the other: always up');
  const t = ev(new Fight(100, { bosses: [{ id: 50 }] }).fill(40).fill(60, { target: Object.assign({}, BOSS, { inst: 2 }) }).done(), s); assert(t.dotsJudged, 'two of the same');
  const u = ev(new Fight(100, { bosses: [{ id: 50 }, { id: 51 }] }).fill(60).done(), s); assert(u.dotsJudged && cost(u, 'dot:corruption'), 'the second boss never touched');
  const b = ev(new Fight(100).fill(50).fill(100, { target: ADD }).done(), s); assert(!b.dotsJudged && noted(b, 'not on the boss') && noted(b, 'other targets') && fact(b, 'bossDps').you === '200.0' && fact(b, 'boss').you.includes('50%'), b.notes);
  const c = ev(new Fight(100).fill(80).fill(100, { target: ADD }).done(), s); assert(c.dotsJudged && cost(c, 'dot:corruption') && noted(c, '20% of your damage'), c.notes);
  const d = ev(new Fight(100, { bosses: [] }).fill(100, { target: null }).done(), s); assert(!d.dotsJudged && noted(d, 'none of your casts on the boss'));
});
step('Curse of the Elements', () => {
  const s = simOf({ dps: 3000, busy: 100, uptime: { curseOfElements: 98 } }), none = new Fight(100).fill(100);
  const a = ev(new Fight(100).fill(100).dot('curseOfElements', [[0, 50]]).done(), s); assert(near(cost(a, 'coe').dps, 48 * 400 * 0.1 / 100, 0.06), a.costs);
  const b = ev(none.done(), s); assert(!cost(b, 'coe') && noted(b, 'fine if another Warlock') && !fact(b, 'up:coe').warn, 'in a raid: perhaps another Warlock');
  const c = ev(Object.assign({}, none.done(), { otherCoe: false }), s); assert(near(cost(c, 'coe').dps, 98 * 400 * 0.1 / 100, 0.06) && !noted(c, 'fine if'));
  assert(cost(ev(Object.assign({}, none.done(), { warlocks: 1 }), s), 'coe') && cost(ev(Object.assign({}, none.done(), { size: 5 }), s), 'coe') && !cost(ev(Object.assign({}, none.done(), { size: 5, otherCoe: true }), s), 'coe'));
  const d = ev(new Fight(100, { size: 5 }).fill(100).dot('curseOfRecklessness', [[0, 100]]).done(), s); assert(!cost(d, 'coe') && fact(d, 'up:curseOfRecklessness').you === '100%', 'another curse');
  const e = ev(new Fight(100).fill(100).dot('curseOfElements', [[0, 50]]).done(), Object.assign({}, s, { spells: {} })); assert(!cost(e, 'coe') && fact(e, 'up:coe').you === '50%' && fact(e, 'up:coe').sim === '98%', 'no percentage known: only a fact');
  const old = ev(new Fight(100).fill(100).dot('curseOfElements', [[0, 50]]).done(), Object.assign({}, s, { uptime: { coe: 98 } })); assert(cost(old, 'coe'));
});
step('Life Taps', () => {
  const mk = (n, mana, t) => { const f = new Fight(100); for (let i = 0; i < n; i++) f.now('lifeTap', { target: null }); f.fill(100); f.r.mana.push({ t: 5, mana: 9000, max: 9000 }, { t: t === undefined ? 99 : t, mana, max: 9000 }); return f.done(); };
  const s = simOf({ dps: 3000, busy: 100, lifeTaps: 2 });
  const a = ev(mk(8, 1900), s); assert(cost(a, 'taps').detail.includes('1,900') && cost(a, 'taps').detail.includes('3 taps') && near(cost(a, 'taps').dps, 3 * 1.5 * a.rate / 100, 0.06) && fact(a, 'taps').warn && fact(a, 'taps').sim === '2.0' && fact(a, 'mana').you === '1,900', a.costs);
  assert(!cost(ev(mk(8, 300), s), 'taps') && !cost(ev(mk(2, 9000), s), 'taps') && !cost(ev(mk(8, 9000, 60), s), 'taps') && !fact(ev(mk(8, 9000, 60), s), 'mana'), 'no spare mana, no more than the sim, not known');
  assert(!cost(ev(mk(8, 1900), simOf({ dps: 3000, lifeTaps: 2, manaPerTap: 0 })), 'taps'));
});
step('the demon: standing still costs what the sim\'s demon does in that time', () => {
  // it hits every 2 s, but for a while (away: t => true); hits: how hard
  const mk = (away, hit, o, dead) => { const T = (o && o.dur) || 150, f = new Fight(T, o).fill(T - (dead || 0)); for (let t = 2; t <= T; t += 2) if (!away(t)) f.hit('firebolt', t, hit, { pet: 7 }); if (dead) f.r.deaths.push({ t: T - dead, until: T }); return f.done(); };
  const s = simOf({ dps: 600, dur: 150, busy: 150, petDmg: 15000 });
  const a = ev(mk(t => t > 60 && t < 86, 200), s); assert(near(cost(a, 'demon').dps, 100 * 26 / 150) && cost(a, 'demon').detail.includes('26.0 s') && fact(a, 'demon').warn && fact(a, 'demonAway').you.startsWith('26.0 s') && !noted(a, 'hit for less'), [a.costs, a.facts]);
  for (const d of [a.dps - 1, a.dps + 1]) assert(near(cost(ev(mk(t => t > 60 && t < 86, 200), Object.assign({}, s, { dps: d })), 'demon').dps, cost(a, 'demon').dps), 'ahead or behind');
  const half = ev(mk(t => t > 60 && t < 86, 400), s); assert(cost(half, 'demon') && near(cost(half, 'demon').dps, cost(a, 'demon').dps), 'also a demon that did as much as the sim\'s');
  const full = ev(mk(() => false, 200), s); assert(!cost(full, 'demon') && !fact(full, 'demonAway') && !fact(full, 'demon').warn, full.costs);
  const low = ev(mk(() => false, 100), s); assert(!cost(low, 'demon') && fact(low, 'demon').warn && noted(low, 'It attacked all the time but hit for less (buffs, armor or talents)') && !low.costNote.includes('luck'), [low.costs, low.notes, low.costNote]);
  const log = ev(mk(() => false, 200, { petHits: { first: 1, last: 149, gaps: [{ from: 20, to: 25 }, { from: 50, to: 80 }] } }), s); assert(cost(log, 'demon').detail.includes('30.0 s'), log.costs);
  const late = ev(mk(() => false, 200, { petHits: { first: 20, last: 149, gaps: [{ from: 0, to: 20 }] } }), s); assert(cost(late, 'demon').detail.includes('20.0 s'), 'not twice');
  const dead = ev(mk(t => t > 120, 200, null, 30), s); assert(!cost(dead, 'demon') && cost(dead, 'dead'), 'it went down with you');
  const one = ev((() => { const f = new Fight(150).fill(150).hit('firebolt', 50, 4000, { pet: 7 }); return f.done(); })(), s); assert(!cost(one, 'demon') && noted(one, 'too few of its attacks'), one.notes);
  assert(demonAway({ dur: 100, petHits: null, dmg: null }, []).known === false && demonAway({}, []).seconds === 0);
  const z = ev(new Fight(150).fill(150).done(), s); assert(!cost(z, 'demon') && !cost(z, 'noDemon') && noted(z, 'no damage of a demon'), z.notes);
  const none = ev(new Fight(150).fill(75).done(), Object.assign({}, s, { demonMissing: true })); assert(none.costs[0].id === 'noDemon' && near(none.costs[0].dps, 100) && none.costs[1].id === 'idle' && noted(none, 'Your build needs a demon') && !noted(none, 'no damage of a demon') && fact(none, 'demon').warn, none.costs);
  const bare = ev(new Fight(150).fill(150).done(), Object.assign({}, s, { petDmg: 0, demonMissing: true })); assert(bare.costs[0].id === 'noDemon' && bare.costs[0].dps === 0, bare.costs);
});
step('wipe, long fight, warnings', () => {
  const r = ev(new Fight(100, { kill: false, warnings: ['odd'], skipped: 1 }).fill(100).done(), simOf({ dur: 60, busy: 60 })); assert(noted(r, 'A wipe') && noted(r, 'very long') && noted(r, 'could not be read') && r.judged);
  assert(!noted(ev(new Fight(100, { warnings: ['only a note'], skipped: 0 }).fill(100).done(), simOf({})), 'could not be read'));
});
step('no sim: the facts, no costs', () => {
  const f = new Fight(100).fill(50).bar('shadowBolt', 2, { stopped: true }).dot('corruption', [[0, 28, [0, 10]]]).dot('immolate', [[0, 15]]).now('corruption', { t: 1 }).now('corruption', { t: 3 }).now('corruption', { t: 5 }).now('corruption', { t: 10 }); f.r.deaths.push({ t: 90, until: 100 });
  const r = ev(f.done(), null);
  assert(r.simDps === null && r.pct === null && r.better === null && !r.judged && !r.costs.length && r.facts.every(x => x.sim === null) && r.spells.every(x => x.simDmg === null && x.simCasts === null && !x.behind));
  assert(fact(r, 'idle').warn && fact(r, 'dead') && fact(r, 'early').you === '1 (3 ticks lost)' && fact(r, 'up:corruption').warn && r.costNote.includes('no sim of this fight'), r.facts); assert(!/sim/i.test(ev(Object.assign(f.done(), { kill: false }), null).notes.join(' ')), 'no sim: the notes name none');
  const c = ev(Object.assign(f.done(), { game: 'classic' }), null); assert(c.costNote.includes('spells and talents differ'), c.costNote);
  assert(evaluate(f.done(), undefined, undefined).facts.length > 3 && evaluate(f.done(), { dps: NaN, dur: 0 }, SPELLS).simDps === null);
});
step('zero, short and empty fights', () => {
  const s = simOf();
  for (const r of [ev(new Fight(0).done(), s), ev(new Fight(100).done(), s), ev(new Fight(10).fill(10).done(), s), ev({}, s), ev({}, null), ev({ dur: NaN, casts: null, totals: {} }, s), ev({ dur: 30, casts: [null, {}, { t: NaN }, { t: 1, key: 'corruption' }], dmg: [null, {}], debuffs: [null, {}, { key: 'corruption' }, { key: 'corruption', intervals: [null, { start: 1 }] }], deaths: [null, {}], mana: [null, {}], bosses: [null], buffs: null }, s)]) assert(!r.judged && !r.costs.length && r.costNote, r);
  assert(ev(new Fight(10).fill(10).done(), s).costNote.startsWith('Too short') && ev(new Fight(100).done(), s).costNote.includes('no damage'));
  sane(evaluate(null, null, null), 'null'); sane(evaluate(undefined), 'undefined');
  const r = ev(new Fight(100).fill(60).done(), simOf({ busy: NaN, spells: null, uptime: null, byKey: null, sorted: null, lifeTaps: undefined, gcd: NaN, petDmg: NaN })); assert(r.judged && r.better === null);
});
step('your log with its own names; the demon keeps its own', () => {
  const f = new Fight(100).fill(100).dot('baneOfAgony', [[1, 25]]).hit('petMelee', 5, 10, { pet: 7 }); f.r.debuffs[0].name = 'Curse of Agony'; f.r.dmg.find(d => d.pet).name = 'Melee';
  f.r.game = 'classic'; const r = ev(f.done(), null); assert(fact(r, 'up:bane').label === 'Curse of Agony on the boss' && r.spells.find(s => s.key === 'petMelee').name === SPELLS.petMelee.name, r.facts);
  f.dot('baneOfDoom', [[25, 85]]); f.r.debuffs[1].name = 'Curse of Doom'; assert(fact(ev(f.done(), null), 'up:bane').label === 'Curse of Agony / Curse of Doom on the boss');
  f.r.game = 'forever'; assert(fact(ev(f.done(), null), 'up:bane').label === 'A Bane on the boss', 'Forever: its own names');
  const g = new Fight(100).fill(100).dot('baneOfAgony', [[1, 25]]).hit('baneOfAgony', 5, 10, { tick: true }); g.r.debuffs[0].name = 'Curse of Agony'; const q = ev(g.done(), null); assert(fact(q, 'up:bane').label === 'Bane of Agony on the boss' && q.spells.find(s => s.key === 'baneOfAgony').name === 'Bane of Agony');
  f.r.debuffs[0].name = 'Bane of Agony'; f.r.debuffs[1].name = 'Bane of Doom'; assert(fact(ev(f.done(), null), 'up:bane').label === 'A Bane on the boss');
});
step('DoTs not judged: said, and nothing is called luck', () => {
  const s = simOf({ dps: 400, busy: 100, uptime: UP }), a = ev(new Fight(100).fill(40).fill(100, { target: ADD }).done(), s);
  assert(!a.costs.length && a.costNote === 'DoTs were not judged, because 60% of your damage was on adds, not on the boss. So this is only part of the picture.', a.costNote);
  const b = ev(new Fight(100).fill(30).fill(80, { target: ADD }).done(), s); assert(b.costs.length && b.costNote.startsWith('Estimates.') && b.costNote.includes('DoTs were not judged'), b.costNote);
  const c = ev(new Fight(100).fill(50).fill(100, { target: Object.assign({}, BOSS, { inst: 2 }) }).done(), s); assert(c.dotsJudged && cost(c, 'dot:corruption') && !c.costNote.includes('luck'), 'two of the same boss: judged together');
});
step('a log without casts: only damage and debuffs are judged', () => {
  const mk = (o, dots) => { const f = new Fight(100, Object.assign({ noCasts: true }, o)); for (let t = 2.5; t <= 100; t += 2.5) f.hit('shadowBolt', t, 1000); f.r.mana.push({ t: 99, mana: 5000, max: 9000 }); if (dots) f.dot('corruption', dots); return f; };
  const s = simOf({ dps: 3000, busy: 100, lifeTaps: 0, uptime: UP }), text = 'This log holds no casts for this fight, so your casting cannot be judged.';
  const a = ev(mk({}, [[1, 20, [1, 5]], [40, 58]]).done(), s);
  assert(a.costs.length === 1 && cost(a, 'dot:corruption') && a.dotsJudged && noted(a, text) && a.costNote.includes(text) && a.noCasts, a.costs);
  assert(!['idle', 'stopped', 'early', 'taps'].some(k => fact(a, k)) && a.facts.filter(f => f.warn).every(f => f.id === 'up:corruption') && a.spells.every(x => x.casts === null), a.facts);
  const b = ev(mk({}).done(), s); assert(!b.costs.length && !b.dotsJudged && !fact(b, 'up:corruption') && !b.facts.some(f => f.warn) && b.costNote === text && noted(b, 'no debuffs of yours') && !b.notes.some(n => n.includes('none of your casts')), b);
  const c = ev(mk({ warnings: ['The log gave no debuff lines. DoT times are rebuilt from casts and damage.'] }, [[1, 20]]).done(), s); assert(!c.dotsJudged && !c.costs.length && !fact(c, 'up:corruption'), 'rebuilt times are no debuffs');
  const d = ev(mk({}, [[1, 20, [1, 5]], [40, 58]]).done(), null); assert(!d.facts.some(f => f.warn) && !d.costs.length && fact(d, 'up:corruption').you === '37%' && noted(d, text), d.facts);
  const e = mk({}); e.r.dmg = e.r.dmg.filter(x => x.t < 50 || x.t > 60); e.r.deaths.push({ t: 50, until: 100 }); const x = ev(e.done(), s); assert(fact(x, 'dead').you.startsWith('12.5') && cost(x, 'dead'), 'alive again with the next hit: ' + fact(x, 'dead').you);
  assert(evaluateRaid([{ record: mk({}).done(), sim: s }], SPELLS).rows[0].biggest === null);
});
step('whose Curse of the Elements: the boss\'s debuffs in the log', () => {
  const s = simOf({ dps: 3000, busy: 100, uptime: { curseOfElements: 98 } }), coe = (share, mine) => ({ id: 1, name: 'Curse of the Elements', share, mine: !!mine });
  const run = (list, o, dots) => { const f = new Fight(100, Object.assign({ bossDebuffs: { known: true, list } }, o)).fill(100); (dots || []).forEach(d => f.dot(d[0], [[0, d[1]]])); return ev(f.done(), s); };
  const a = run([coe(0.9)], { size: 5, otherCoe: false, warlocks: 1 }); assert(!cost(a, 'coe') && noted(a, 'not your job') && !fact(a, 'up:coe').warn, 'another\'s');
  assert(!cost(run([coe(0.9), coe(0.1, true)], {}, [['curseOfElements', 10]]), 'coe'), 'another\'s, although you cast it as well');
  const b = run([]); assert(near(cost(b, 'coe').dps, 98 * 400 * 0.1 / 100, 0.06) && fact(b, 'up:coe').warn, 'nobody\'s');
  const c = run([coe(0.4)]); assert(near(cost(c, 'coe').dps, 58 * 400 * 0.1 / 100, 0.06), 'a part of it');
  const m = run([coe(0.5, true)], {}, [['curseOfElements', 50]]); assert(near(cost(m, 'coe').dps, 48 * 400 * 0.1 / 100, 0.06), 'your own is not another\'s');
  const d = run([], {}, [['curseOfRecklessness', 100]]); assert(!cost(d, 'coe') && noted(d, 'another curse') && !noted(d, 'another Warlock'));
  const e = run([coe(0.9)], { bossDebuffs: { known: false, list: [] } }); assert(!cost(e, 'coe') && noted(e, 'fine if another Warlock'), 'not known: as before');
  if (SPELLS.curseOfElements.ids) assert(!cost(run([{ id: SPELLS.curseOfElements.ids[0], name: 'Fluch', share: 1, mine: false }]), 'coe'), 'by its id');
  run([null, {}, { share: NaN, name: 'Curse of the Elements' }]); run(null);
});
step('Curse of the Elements of two Warlocks: no downtime, a tip to agree', () => {
  // as on a real raid: yours at 0.3 s, taken off by another Warlock's at 0.9 s, the list merges both (share 0.998)
  const s = simOf({ dps: 3000, busy: 100, uptime: { curseOfElements: 99.8 } }), both = { id: 1, name: 'Curse of the Elements', share: 0.998, mine: true, other: true };
  const mk = (ivs, castAt, o) => { const f = new Fight(100, Object.assign({ bossDebuffs: { known: true, list: [both] }, otherCoe: true, warlocks: 2 }, o)).now('curseOfElements', { t: castAt }); f.at = castAt + 1.5; return f.fill(100).dot('curseOfElements', ivs).done(); };
  const lost = ev(mk([[0.3, 0.9]], 0.3), s), tip = cost(lost, 'coeTwice');
  assert(!cost(lost, 'coe') && tip && tip.detail.includes('took yours off the boss at 0:01') && tip.detail.includes('Agree who keeps it up') && near(tip.dps, 1.5 * lost.rate / 100, 0.06) && noted(lost, 'not your job') && !fact(lost, 'up:coe').warn, lost.costs);
  assert(lost.coe.replaced.length === 1 && lost.coe.twice && lost.coe.other > 0.9, lost.coe);
  const over = ev(mk([[0.9, 100]], 0.9, { otherCoe: false }), s), t2 = cost(over, 'coeTwice');
  assert(!cost(over, 'coe') && t2 && t2.detail.includes('already on the boss when you cast yours at 0:01'), over.costs);
  // only yours, the whole fight: nothing; another's alone: nothing of yours to say
  const alone = ev(mk([[0.3, 100]], 0.3, { bossDebuffs: { known: true, list: [Object.assign({}, both, { other: false })] }, otherCoe: false }), s); assert(!cost(alone, 'coeTwice') && !cost(alone, 'coe'), alone.costs);
  const theirs = ev(new Fight(100, { bossDebuffs: { known: true, list: [Object.assign({}, both, { mine: false })] }, otherCoe: true }).fill(100).done(), s); assert(!cost(theirs, 'coeTwice') && !cost(theirs, 'coe'));
  // yours ran out at its end (300 s), or the boss died: not taken off by anyone
  const run = new Fight(400, { bossDebuffs: { known: true, list: [both] }, otherCoe: true }).fill(400).dot('curseOfElements', [[0.5, 300.5]]); assert(!ev(run.done(), simOf({ dur: 400, busy: 400, uptime: { curseOfElements: 399 } })).coe.replaced.length, 'ran out');
});
step('a boss that comes later, time on adds: DoTs judged while you were on the boss', () => {
  const s = simOf({ dps: 3000, busy: 100, uptime: { corruption: 95, curseOfElements: 99 } });
  // adds first, the boss from 0:40 on: the curse and the DoTs from then on (as Sylvestris Dusksong and her Stormwraith)
  const late = new Fight(100).fill(30, { target: ADD }).now('curseOfElements').now('corruption'); late.fill(100); late.dot('curseOfElements', [[30, 100]]).dot('corruption', [[31.5, 100, [31.5, 49.5, 67.5, 85.5]]]);
  [49.5, 67.5, 85.5].forEach(t => late.now('corruption', { t }));
  const a = ev(late.done(), s); assert(a.dotsJudged && !cost(a, 'coe') && !cost(a, 'dot:corruption') && !a.dotWindow.full && near(a.dotWindow.seconds, 65.5, 0.5) && noted(a, 'from when you first attacked each boss') && fact(a, 'up:coe').you === '100%', [a.costs, a.notes, a.dotWindow]);
  // on the boss, 20 s on an add the raid needed dead, back on the boss: the DoT that ran out meanwhile is not held against you
  const mid = new Fight(100).fill(30).fill(50, { target: ADD }).fill(100).dot('corruption', [[0, 30], [50, 100]]);
  const b = ev(mid.done(), s); assert(b.dotsJudged && !cost(b, 'dot:corruption') && near(b.dotWindow.seconds, 80, 2.6) && noted(b, 'on other enemies'), [b.costs, b.dotWindow]);
  // the same 20 s idle (no casts on adds): held against you
  const idle = new Fight(100).fill(30).wait(20).fill(100).dot('corruption', [[0, 30], [50, 100]]);
  assert(cost(ev(idle.done(), s), 'dot:corruption') && ev(idle.done(), s).dotWindow.full, 'standing about is no time on adds');
  // dead early: the share is of the time alive, not of the fight
  const d = new Fight(100).fill(40).dot('corruption', [[0, 20]]); d.r.deaths.push({ t: 40, until: 100 });
  const x = cost(ev(d.done(), s), 'dot:corruption'); assert(x && x.detail.startsWith('On the boss for 50% of the 0:40 you were alive'), x);
  const one = new Fight(100).fill(100).dot('corruption', [[0, 100, [0, 17]]]).now('corruption', { t: 0 }).now('corruption', { t: 17 }); assert(cost(ev(one.done(), s), 'early:corruption').detail.includes('cutting off 1 tick that was still to come'), 'one tick');
});
step('Curse of the Elements on several bosses: each judged on its own, by your damage on it', () => {
  const s = simOf({ dps: 3000, busy: 100, uptime: { curseOfElements: 100 } }), B2 = { id: 51, inst: 1, name: 'Second', boss: true }, o = { bosses: [{ id: 50 }, { id: 51 }], otherCoe: false, warlocks: 1 };
  // the curse on the first boss only, your damage half on each: the second boss's half counts
  const half = new Fight(100, o).fill(100).dot('curseOfElements', [[0, 100]]); half.r.casts.filter((c, i) => i % 2).forEach(c => { c.target = B2; }); half.r.dmg.filter((d, i) => i % 2).forEach(d => { d.target = B2; });
  const h = ev(half.done(), s), c = cost(h, 'coe');
  assert(c && c.detail.startsWith('Judged on each boss, weighted by your damage on it: on Second for 0%') && near(c.dps, 20, 0.5), h.costs);
  // the same, all your damage on the cursed boss: nothing (the other one got none of it)
  const all = new Fight(100, o).fill(100).dot('curseOfElements', [[0, 100]]).hit('shadowBolt', 50, 1, { target: B2 }); assert(!cost(ev(all.done(), s), 'coe'), 'a curse only counts where your damage goes');
  // two bosses at the pull: the second one may be cursed a global cooldown later
  const both = new Fight(100, o).fill(100).dot('curseOfElements', [[0, 100]]).dot('curseOfElements', [[1.5, 100]], B2); both.r.dmg.filter((d, i) => i % 2).forEach(d => { d.target = B2; }); assert(!cost(ev(both.done(), s), 'coe'), 'one after the other at the pull');
});
step('channels cut short: ticks per cast next to the sim, resisted casts not yours', () => {
  const mk = (len, n, k) => { const f = new Fight(120); for (let i = 0; i < k; i++) { const t = f.at; f.bar('wrack', len, { channel: true }); for (let j = 1; j <= n; j++) f.hit('wrack', t + j, 300, { tick: true }); } return f; };
  const s = o => simOf(Object.assign({ dps: 2000, dur: 120, busy: 120, manaPerTap: 600, uptime: { corruption: 110 }, byKey: { wrack: { casts: 20, dmg: 36000, ticks: 120 } },
    spells: Object.assign({}, simOf().spells, { wrack: { tickDmg: 300, ticks: 6, tickEvery: 1, duration: 6, cast: 0 } }) }, o));
  // 40 Wracks of 3 s, 2 ticks each (0.8 s after the last tick), Corruption up all the time; the sim: 6 ticks per Wrack
  const f = mk(2.8, 2, 40); f.dot('corruption', [[0, 120]]); f.r.casts.push({ t: 119, end: 119, key: 'wrack', status: 'done', target: BOSS, missed: true, channel: true });
  const r = ev(f.done(), s()), c = cost(r, 'channel:wrack'), x = r.channels[0];
  assert(c && c.detail.startsWith('Your Wracks gave 2.0 ticks each, the sim\'s 6.0; 0 of 40 ran their full 6 ticks') && x.landed === 40 && x.casts === 41 && near(x.ticksPerCast, 2) && fact(r, 'channel:wrack').warn && fact(r, 'channel:wrack').you === '2.0 (0 of 40 to the end)', [r.costs, x]);
  // the parts: 0.6 s after the last tick at 300 a second, the mana of the Wracks started again, the faster Corruption
  assert(near(x.parts.afterLastTick, 40 * 0.6 * 300, 1) && x.parts.mana > 0 && x.parts.fasterDots > 0 && near(c.dps, x.lost / 120, 0.06), x.parts);
  const sp = r.spells.find(y => y.key === 'wrack'); assert(near(sp.ticksPerCast, 2) && near(sp.simTicksPerCast, 6) && near(sp.perCast, 600) && near(sp.simPerCast, 1800), sp);
  // the sim's own length: nothing
  const g = mk(6, 6, 20).done(), q = ev(g, s()); assert(!cost(q, 'channel:wrack') && !fact(q, 'channel:wrack').warn && q.channels[0].full === 20, q.costs);
  assert(ev(f.done(), null).channels[0].lost === null && !ev(f.done(), null).costs.length, 'no sim: the fact only');
});
step('a late first cast is its own point, not the longest pause', () => {
  const s = simOf({ dps: 400, busy: 100 });
  const f = new Fight(101); f.at = 6; const r = ev(f.fill(101).done(), simOf({ dps: 400, busy: 101, dur: 101 })), o = cost(r, 'opener');
  assert(o && o.title === 'Late first cast' && o.detail.startsWith('First cast at 0:06; the sim starts at once') && near(o.dps, 6 * r.rate / 101, 0.06) && !cost(r, 'idle') && r.opener.late && r.opener.first === 6, r.costs);
  const g = new Fight(100); g.at = 6; g.fill(50).wait(10).fill(100); const q = ev(g.done(), s); assert(cost(q, 'opener') && cost(q, 'idle').detail.startsWith('11.5 s with no cast') && cost(q, 'idle').detail.includes('after your first cast'), q.costs);
  const h = new Fight(100); h.at = 1; assert(!cost(ev(h.fill(100).done(), s), 'opener'), 'one second: no point of its own');
  const n = ev(f.done(), null); assert(!n.costs.length && n.opener.late, 'no sim: said, not put into numbers');
});
step('damage on adds: the boss alone next to the sim', () => {
  const s = simOf({ dps: 1000, busy: 100, sorted: [700, 800, 900, 1000, 1100, 1200] });
  const r = ev(new Fight(100).fill(70).fill(100, { target: ADD }).done(), s);   // 400 DPS, 280 of it on the boss
  assert(near(r.dps, 400) && near(r.bossDps, 280) && near(r.bossPct, 28) && near(r.adds, 0.3, 0.001) && r.betterOf === 'boss' && r.better === 0 && r.pctNote.includes('on the boss alone: 28%'), [r.bossDps, r.bossPct, r.pctNote]);
  const t = ev(new Fight(100).fill(98).fill(100, { target: ADD }).done(), s); assert(t.betterOf === 'all' && t.pctNote === '', 'a few adds: as it was');
  assert(ev(new Fight(100).fill(100).done(), null).bossPct === null, 'no sim');
});
step('gear the sim could not read: said next to the %', () => {
  const s = simOf({ dps: 1000, busy: 100 }), f = () => new Fight(100).fill(100).done();
  const bad = ev(f(), Object.assign({}, s, { gearUsed: 'preBis', gearInfo: { known: 5, unknown: [1, 2, 3, 4, 5, 6, 7], enchantsUnknown: 0, otherLevel: 0 } }));
  assert(bad.gearNote.includes('could not be read (5 items found in the sim\'s list, 7 not)'), bad.gearNote);
  assert(ev(f(), Object.assign({}, s, { gearUsed: 'log', gearInfo: { known: 15, unknown: [] } })).gearNote === '' && ev(f(), s).gearNote === '' && ev(f(), null).gearNote === '', 'read, not asked, or no sim: nothing');
});
step('DoTs put on again by the boss, and Banes cast again for Amplify Curse, are no early recasts', () => {
  const s = simOf({ dps: 3000, busy: 100, uptime: { corruption: 95, baneOfAgony: 95 } });
  // the boss renews your Corruption at 10 s (no cast of yours): nothing lost by you
  const f = new Fight(100).now('corruption', { t: 0 }); f.fill(100).dot('corruption', [[0, 28, [0, 10]]]).now('corruption', { t: 28.5 }).dot('corruption', [[28.5, 100, [28.5, 46.5, 64.5, 82.5]]]);
  ['46.5', '64.5', '82.5'].forEach(t => f.now('corruption', { t: Number(t) }));
  const r = ev(f.done(), s); assert(!cost(r, 'early:corruption') && !fact(r, 'early'), r.costs);
  // Bane at 0, Amplify Curse at 3, Bane again at 3.5: the first Bane was the one too many (a global cooldown), not 10 ticks
  const g = new Fight(100).now('baneOfAgony', { t: 0 }).now('amplifyCurse', { t: 3, offGcd: true, target: null }).now('baneOfAgony', { t: 3.5 }); g.fill(100).dot('baneOfAgony', [[0, 100, [0, 3.5, 27.5, 51.5, 75.5]]]);
  ['27.5', '51.5', '75.5'].forEach(t => g.now('baneOfAgony', { t: Number(t) }));
  const q = ev(g.done(), s), a = cost(q, 'amplify'); assert(!cost(q, 'early:baneOfAgony') && a && near(a.dps, 1.5 * q.rate / 100, 0.06) && a.detail.includes('Amplify Curse first'), q.costs);
});
step('the sim\'s buffs are named; a weaker sim changes nothing else', () => {
  const auras = names => ({ known: true, at: 'pull', list: names.map(n => ({ id: 1, name: n, share: 1, atPull: true, stacks: 1 })) });
  const run = (o, s) => ev(new Fight(100, o).fill(100).done(), simOf(Object.assign({ dps: 400, busy: 100 }, s))), B = ['Arcane Intellect', 'Mark of the Wild', 'Flask of Supreme Power'];
  assert(!run({}, {}).notes.some(n => n.includes('buffs')));
  assert(!run({ auras: auras(B) }, { buffMode: 'log', buffsUsed: B }).notes.some(n => /buffs/.test(n)), 'the page lists the buffs of the log itself');
  assert(noted(run({ auras: auras([]) }, { buffMode: 'log', buffsUsed: [] }), 'none that count'));
  assert(noted(run({ auras: auras([]) }, { buffMode: 'usual', buffsUsed: B }), 'the log does not show'));
  assert(noted(run({ auras: auras(['Arcane Intellect', 'Mark of the Wild', 'Supreme Power']) }, { buffMode: 'usual', buffsUsed: B }), 'not exactly those of the log'));
  assert(noted(run({ auras: { known: false, at: null, list: [] } }, { buffMode: 'usual', buffsUsed: B }), 'does not say which buffs'));
  assert(noted(run({}, { buffsUsed: new Array(12).fill('Buff') }), 'and 4 more') && noted(run({}, { buffsUsed: { on: B, off: [] } }), 'Arcane Intellect'));
  const f = new Fight(100).fill(60).done(), x = ev(f, simOf({ dps: 900, busy: 100 })), y = ev(f, simOf({ dps: 700, busy: 100, buffMode: 'log', buffsUsed: [] })); assert(JSON.stringify(x.costs) === JSON.stringify(y.costs) && x.costs.length === 1, 'the costs');
});
step('mana not in the log', () => {
  const mk = list => { const f = new Fight(100); for (let i = 0; i < 8; i++) f.now('lifeTap', { target: null }); f.fill(100); f.r.mana = list; return ev(f.done(), simOf({ dps: 3000, busy: 100 })); };
  for (const l of [[], null, [{ t: 99, mana: 0, max: 0 }], [{ t: 50, mana: 0, max: 100 }, { t: 99, mana: 0, max: 100 }], [{ t: 99, mana: 500, max: 0 }]]) { const r = mk(l); assert(!fact(r, 'mana') && !cost(r, 'taps') && !fact(r, 'taps').warn, l); }
  assert(fact(mk([{ t: 50, mana: 900, max: 5000 }, { t: 99, mana: 0, max: 5000 }]), 'mana').you === '0', 'really empty');
});
step('a low level, no sim', () => {
  const f = new Fight(40).fill(40).dot('corruption', [[1, 12.9, [1]], [13, 25, [13]], [25, 37, [25]]]); f.r.debuffs[0].id = 172; for (const t of [1, 13, 25]) f.now('corruption', { t });
  const r = ev(f.done(), null); assert(!fact(r, 'early') && !r.facts.some(x => x.warn) && r.costNote.startsWith('There is no sim'), r.facts);
});
step('small rows are left out, six at most', () => {
  const r = ev(new Fight(100).fill(99.6).done(), simOf({ dps: 3000, busy: 100 })); assert(!r.costs.some(c => c.dps < Math.max(1, 0.002 * r.dps)), r.costs);
  const f = new Fight(100).now('lifeTap', { target: null }).now('lifeTap', { target: null }).now('lifeTap', { target: null }).now('lifeTap', { target: null }).fill(40).bar('shadowBolt', 2, { stopped: true }).hit('firebolt', 3, 100, { pet: 7 }).dot('corruption', [[0, 20, [0, 6]]]).dot('immolate', [[0, 15, [0, 4]]]); f.r.mana.push({ t: 99, mana: 5000, max: 9000 }); f.r.deaths.push({ t: 80, until: 100 });
  const m = ev(f.done(), simOf({ dps: 5000, busy: 100, petDmg: 9000, uptime: { corruption: 95, immolate: 95, baneOfAgony: 95, curseOfElements: 0 } })); assert(m.costs.length === 6, m.costs.map(c => c.id));
  const sc = ev(f.done(), simOf({ dps: 200, busy: 100, petDmg: 9000, uptime: { corruption: 95, immolate: 95, baneOfAgony: 95 } })); assert(sc.costs.every(c => c.dps >= 1 && (!cost(m, c.id) || near(cost(m, c.id).dps, c.dps))), [m.costs, sc.costs]);
});
step('odd names and keys from the log are only text', () => {
  const f = new Fight(100).fill(100).hit('__proto__', 5, 10).hit('constructor', 5, 10).hit('<b>x</b>', 5, 10).dot('toString', [[0, 50]]); const r = ev(JSON.parse(JSON.stringify(f.done())), simOf()); assert(r.spells.length >= 3);
});
step('all fights of a raid', () => {
  const s = simOf({ dps: 1000, busy: 100 }), a = new Fight(100, { uid: '1', name: 'A' }).fill(50).done(), b = new Fight(200, { uid: '2', name: 'B' }).fill(150).done(), c = new Fight(100, { uid: '3', name: 'C', kill: false }).fill(100).done(), d = new Fight(5, { uid: '4', name: 'D' }).done();
  const r = evaluateRaid([{ record: a, sim: s, ev: evaluate(a, s, SPELLS) }, { record: b, sim: s }, { record: c, sim: s }, { record: d, sim: null }, null, {}], SPELLS); sane(r, 'raid');
  assert(r.rows.length === 4 && r.rows[0].name === 'A' && r.rows[0].biggest.id === 'idle' && r.rows[1].time === '3:20' && r.rows[3].pct === null && r.rows[2].biggest === null, r.rows);
  assert(near(r.avgPct, (20 * 100 + 30 * 200) / 300, 0.01) && r.avgOf === 'kills', r.avgPct);
  const x = r.repeated[0]; assert(r.repeated.length === 1 && x.id === 'idle' && x.count === 2 && near(x.avgDps, (r.rows[0].biggest.dps + r.rows[1].biggest.dps) / 2, 0.06), r.repeated);
  sane(evaluateRaid([]), 'empty'); sane(evaluateRaid(null), 'nothing'); assert(evaluateRaid([{ record: c, sim: s }]).avgOf === 'wipes');
});

// ---------------------------------------------------------------------------------------------------------------------
// fights of the sim, written down as a log
// ---------------------------------------------------------------------------------------------------------------------
const VENDOR = path.join(ROOT, 'vendor', 'warlock-sim');
let WL = null;
if (fs.existsSync(path.join(VENDOR, 'manifest.json'))) {
  const ctx = { console, Math, JSON, Date, btoa: s => Buffer.from(s, 'binary').toString('base64'), atob: s => Buffer.from(s, 'base64').toString('binary'), escape, unescape, encodeURIComponent, decodeURIComponent };
  ctx.window = ctx;
  vm.createContext(ctx);
  const m = JSON.parse(fs.readFileSync(path.join(VENDOR, 'manifest.json'), 'utf8').replace(/^﻿/, ''));
  try { m.files.forEach(f => vm.runInContext(fs.readFileSync(path.join(VENDOR, f), 'utf8'), ctx, { filename: f })); WL = ctx.WL; } catch (e) { bad++; console.log('FAIL the sim could not be loaded: ' + e.message); }
}

const petKey = k => ({ 'pet:melee': 'petMelee', 'pet:firebolt': 'firebolt', 'pet:lashOfPain': 'lashOfPain' })[k] || 'petOther';
// The casts of one logged fight: { t, end, key, channel, gcd }.
function castsOf(r) {
  const log = r.log, out = [];
  log.forEach((l, i) => {
    if (l.type !== 'cast' || /^(summon:|demonicSacrifice|felDomination)/.test(l.spell)) return;
    let end = l.t + (l.channel || l.castTime || 0);
    if (l.channel) for (let j = i + 1; j < log.length; j++) if ((log[j].type === 'clip' || log[j].type === 'recast') && log[j].spell === l.spell && log[j].t > l.t) { end = Math.min(end, log[j].t); break; } else if (log[j].type === 'cast' && log[j].t > l.t) { end = Math.min(end, log[j].t); break; }
    out.push({ t: l.t, end, key: l.spell, channel: !!l.channel, gcd: l.gcd || 1.5 });
  });
  return out;
}
function unionOf(list, T) { let at = 0, sum = 0; list.slice().sort((a, b) => a[0] - b[0]).forEach(iv => { const a = Math.max(at, iv[0]), b = Math.min(T, iv[1]); if (b > a) { sum += b - a; at = b; } }); return sum; }
const upKey = k => k === 'coe' ? 'curseOfElements' : k.startsWith('dot:') ? k.slice(4) : null;
// The page's own sim worker, run here (js/sim-worker.js); null when it is not there.
function workerSim(build, race, dur) {
  const file = path.join(ROOT, 'js', 'sim-worker.js');
  if (!fs.existsSync(file)) return null;
  let sim = null, error = null;
  const read = p => fs.readFileSync(path.join(ROOT, 'js', p.split('?')[0]), 'utf8').replace(/^﻿/, ''), todo = [];
  const g = { console, location: { search: '' }, setTimeout: f => todo.push(f), postMessage: m => { if (m.type === 'done') sim = m.sim; if (m.type === 'error') error = m.message; } };
  g.self = g;
  g.XMLHttpRequest = function () { this.open = (m, url) => { this.url = url; }; this.send = () => { this.status = 200; this.responseText = read(this.url); }; };
  g.importScripts = (...list) => list.forEach(p => vm.runInContext(read(p), g, { filename: p }));
  vm.createContext(g);
  vm.runInContext(read('sim-worker.js'), g, { filename: 'sim-worker.js' });
  g.onmessage({ data: { type: 'run', id: 1, job: { character: { buildKey: build.key, race }, dur, iterations: 200 } } });
  while (todo.length) todo.shift()();
  if (!sim) throw new Error('the sim worker: ' + error);
  return JSON.parse(JSON.stringify(sim));
}
function makeSim(build, race, cfg, dur) {
  const w = workerSim(build, race, dur);
  if (w) return w;
  const res = WL.simulate(build, race, cfg, { iterations: 200 }), stats = res.stats, tbl = res.table, N = 40;
  const sim = { dps: res.dps, sd: res.dpsSd, sorted: [], dur, busy: 0, dead: 0, petDmg: 0, lifeTaps: res.lifeTaps, endMana: 0, total: res.dps * dur, byKey: {}, uptime: {}, sample: [], spells: {}, gcd: Math.max(1, 1.5 / (1 + stats.hastePct / 100)), minGcd: 1, manaPerTap: 600, buildKey: build.key, buildName: build.short };
  for (let i = 0; i < 100; i++) { const p = WL.fightParams(cfg, i); sim.sorted.push(WL.simulateOnce(build, race, cfg, { seed: p.seed, duration: dur }).dps); }
  sim.sorted.sort((a, b) => a - b);
  for (const k of Object.keys(res.bySpell)) { const key = k.startsWith('pet:') ? petKey(k) : k, x = sim.byKey[key] || (sim.byKey[key] = { casts: 0, dmg: 0, ticks: 0 }); x.casts += res.bySpell[k].casts; x.dmg += res.bySpell[k].dmg; if (k.startsWith('pet:')) sim.petDmg += res.bySpell[k].dmg; }
  for (let i = 0; i < N; i++) {
    const r = WL.simulateOnce(build, race, cfg, { seed: 5000 + 7919 * i, duration: dur, log: true });
    sim.busy += unionOf(castsOf(r).map(c => [c.t, Math.max(c.end, c.t + c.gcd)]), dur) / N;
    sim.endMana += r.endMana / N;
    for (const k of Object.keys(r.auras)) { const key = upKey(k); if (key) r.auras[k].forEach(iv => { sim.uptime[key] = (sim.uptime[key] || 0) + Math.max(0, Math.min(dur, iv[1]) - iv[0]) / N; }); }
  }
  for (const k of Object.keys(tbl)) { const s = tbl[k].spell || WL.SPELLS[k] || {}; sim.spells[k] = { tickDmg: tbl[k].tickDmg, ticks: tbl[k].ticks, tickEvery: s.tickEvery, duration: s.duration, cast: tbl[k].cast / (1 + stats.hastePct / 100), dmgTakenPct: s.dmgTakenPct }; }
  return sim;
}
function recordOf(r, dur) {
  const f = new Fight(dur), log = r.log;
  castsOf(r).forEach(c => {
    const missed = log.some(l => l.type === 'miss' && l.spell === c.key && Math.abs(l.t - Math.max(c.t, c.channel ? c.t : c.end)) < 1.2);
    f.r.casts.push({ t: c.t, end: c.end, key: c.key, id: 1, name: nameOf(c.key), target: c.key === 'lifeTap' ? null : BOSS, status: 'done', instant: c.end === c.t, channel: c.channel, offGcd: false, missed, mana: null });
  });
  let sum = 0;
  log.forEach(l => {
    const pet = l.spell && l.spell.startsWith('pet:');
    if (l.dmg > 0) { sum += l.dmg; f.hit(pet ? petKey(l.spell) : l.spell, l.t, l.dmg, { tick: l.type === 'tick', pet: pet ? 7 : null }); }
    if (l.mana != null && l.type === 'cast') f.r.mana.push({ t: l.t, mana: l.mana, max: 9000 });
  });
  // what the log does not hold (the demon's swings)
  if (r.total - sum > 1 && r.petDmg > 0) { const n = Math.floor(dur / 2); for (let i = 0; i < n; i++) f.hit('petMelee', 1 + 2 * i, (r.total - sum) / n, { pet: 7 }); }
  else if (r.total - sum > 1) f.hit('other', dur / 2, r.total - sum);
  f.r.mana.push({ t: dur, mana: r.endMana, max: 9000 });
  for (const k of Object.keys(r.auras)) {
    const key = upKey(k);
    if (!key) continue;
    f.dot(key, r.auras[k].map(iv => [iv[0], iv[1], [iv[0]].concat(f.r.casts.filter(c => c.key === key && !c.missed && c.end > iv[0] + 0.3 && c.end < iv[1] - 0.05).map(c => c.end))]));
  }
  return f.done();
}
if (WL) {
  const DUR = 150, sims = {};
  console.log('sim: ' + (fs.existsSync(path.join(ROOT, 'js', 'sim-worker.js')) ? 'js/sim-worker.js' : 'made here'));
  const setup = b => { const cfg = WL.applyPageDefaults(JSON.parse(JSON.stringify(WL.DEFAULT_CONFIG))); cfg.fight.durationVarPct = 0; cfg.fight.durationVarSec = 0; cfg.gearMode = 'preBis'; cfg.fight.duration = DUR; cfg.fight.targets = 1; cfg.fight.multiDot = false; return sims[b.key] || (sims[b.key] = { cfg, sim: makeSim(b, 'orc', cfg, DUR) }); };
  step('a perfect imitation of fights of the sim costs at most 2% (five fights of every ready build)', () => {
    const out = [];
    for (const b of WL.BUILDS) {
      const { cfg, sim } = setup(b);
      let worst = 0, warned = 0;
      for (const seed of [3, 11, 29, 57, 91]) {
        const one = WL.simulateOnce(b, 'orc', cfg, { seed, duration: DUR, log: true }), rec = recordOf(one, DUR), r = ev(rec, sim), sum = r.costs.reduce((s, c) => s + c.dps, 0);
        assert(near(r.dps, one.total / DUR, 0.01 * r.dps) && r.pct > 80 && r.pct < 125 && r.dotsJudged && r.judged, b.key + ' ' + r.pct);
        assert(sum <= 0.02 * r.dps, b.key + ' seed ' + seed + ': ' + r.costs.map(c => c.title + ' ' + c.dps + ' (' + c.detail + ')').join('; '));
        assert(!fact(r, 'idle').warn, b.key + ': ' + JSON.stringify(r.facts.filter(x => x.warn)));
        warned += r.facts.filter(x => x.warn).length;
        worst = Math.max(worst, 100 * sum / r.dps);
      }
      out.push(b.key + ' ' + worst.toFixed(1) + '%' + (warned ? ' (' + warned + ' facts orange)' : ''));
    }
    return out.join(', ');
  });
  step('a good half and an idle half of a sim fight', () => {
    const out = [];
    for (const b of WL.BUILDS) {
      const { cfg, sim } = setup(b), one = WL.simulateOnce(b, 'orc', cfg, { seed: 3, duration: DUR, log: true }), rec = recordOf(one, DUR);
      rec.casts = rec.casts.filter(c => c.t < DUR / 2); rec.dmg = rec.dmg.filter(d => d.t < DUR / 2 + 10);
      const f = new Fight(DUR); Object.assign(f.r, rec); const r = ev(f.done(), sim), sum = r.costs.reduce((s, c) => s + c.dps, 0);
      assert(cost(r, 'idle') && r.costs[0].id === 'idle' && cost(r, 'idle').dps <= 1.35 * (sim.dps - r.dps) && cost(r, 'idle').dps >= 0.6 * (sim.dps - r.dps) && fact(r, 'idle').warn, b.key + ' gap ' + Math.round(sim.dps - r.dps) + ' ' + JSON.stringify(r.costs));
      out.push(b.key + ' ' + Math.round(sum) + ' of ' + Math.round(sim.dps - r.dps));
    }
    return out.join(', ');
  });
  step('one DoT taken out of a sim fight is found, by name', () => {
    const out = [];
    for (const b of WL.BUILDS) {
      const { cfg, sim } = setup(b), one = WL.simulateOnce(b, 'orc', cfg, { seed: 11, duration: DUR, log: true }), rec = recordOf(one, DUR);
      if (!(sim.uptime.corruption > 0.5 * DUR)) continue;
      rec.debuffs.forEach(d => { if (d.key === 'corruption') d.intervals = d.intervals.slice(0, 2); });
      rec.casts = rec.casts.filter(c => c.key !== 'corruption' || c.t < 30); rec.dmg = rec.dmg.filter(d => d.key !== 'corruption' || d.t < 45);
      const f = new Fight(DUR); Object.assign(f.r, rec); const r = ev(f.done(), sim); assert(cost(r, 'dot:corruption') && fact(r, 'up:corruption').warn, b.key + ' ' + JSON.stringify(r.costs) + JSON.stringify([r.facts, r.rate, sim.spells.corruption, r.notes]) + r.dps + ' ' + sim.dps);
      out.push(b.key + ' ' + cost(r, 'dot:corruption').dps);
    }
    assert(out.length, 'no build keeps Corruption up');
    return out.join(', ');
  });
} else console.log('     vendor/warlock-sim is not there yet: the fights of the sim are not checked');

console.log(bad ? 'FAIL: ' + bad + ' steps failed' : 'OK: ' + done + ' steps of the evaluation pass');
process.exit(bad ? 1 : 0);
