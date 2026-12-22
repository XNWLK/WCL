// Checks the vendored sim, its worker, the sim client, the spell map and the character guess. Plain node, no packages:
//   node tools/check-sim.mjs [--quick]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { SPELLS, SPELL_CLASHES, spellOf, durationOf, keyFromSim, rankOf } from '../js/spells.js';
import * as C from '../js/character.js';
import * as client from '../js/simclient.js';
import { BUFF_MAP, BUFF_CLASHES, DEBUFF_IDS, buffsFrom, simBuffs, weaponKey } from '../js/buffs.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const QUICK = process.argv.includes('--quick');
try { os.setPriority(os.constants.priority.PRIORITY_LOW); } catch { /* not allowed here */ }   // leaves the PC to whatever else runs
let good = 0, bad = 0;
function ok(cond, text) { if (cond) good++; else { bad++; console.log('FAIL  ' + text); } }
const near = (a, b, d) => Math.abs(a - b) <= d;

// ---------- the worker in node:vm ----------
const JS = path.join(ROOT, 'js');
function startWorker(opts = {}) {
  const listeners = [];
  const ctx = vm.createContext({ console });
  const file = (u) => path.join(JS, String(u).replace(/\?.*$/, ''));
  Object.assign(ctx, {
    self: ctx, location: { search: opts.search || '' }, setTimeout: (f) => setTimeout(f, 0), loaded: [],
    XMLHttpRequest: class { open(m, u) { this.u = u; } send() { ctx.loaded.push(this.u); if (opts.broken) { this.status = 404; return; } this.status = 200; this.responseText = fs.readFileSync(file(this.u), 'utf8'); } },
    importScripts: (...list) => { for (const u of list) { ctx.loaded.push(u); vm.runInContext(fs.readFileSync(file(u), 'utf8'), ctx, { filename: file(u) }); } },
    postMessage: (m) => { for (const f of listeners) f(JSON.parse(JSON.stringify(m))); },
  });
  vm.runInContext(fs.readFileSync(path.join(JS, 'sim-worker.js'), 'utf8'), ctx, { filename: 'sim-worker.js' });
  return { ctx, on: (f) => listeners.push(f), send: (m) => ctx.onmessage({ data: JSON.parse(JSON.stringify(m)) }) };
}
// A Worker look-alike for the client.
let started = 0, runsStarted = 0;
class FakeWorker {
  constructor(opts) { started++; this.dead = false; this.w = startWorker(opts); this.w.on((m) => { if (!this.dead && this.onmessage) this.onmessage({ data: m }); }); }
  postMessage(m) { if (m.type === 'run') runsStarted++; const data = JSON.parse(JSON.stringify(m)); setTimeout(() => { if (!this.dead) this.w.send(data); }, 0); }
  terminate() { this.dead = true; }
}
const rec = (o = {}) => ({ game: 'forever', dur: 180, player: { id: 1 }, code: 'x', casts: [], dmg: [], buffs: [], debuffs: [], pets: [], combatant: null, totals: { byKey: {} }, ...o });
const by = (o) => ({ byKey: Object.fromEntries(Object.entries(o).map(([k, [casts, dmg]]) => [k, { casts, dmg }])) });

const W = startWorker({ search: '?v=abc' }), WL = W.ctx.WL;
const CTX = startWorker(), RWL = CTX.ctx.WL;                      // for the sim fights that become records
const call = (m) => new Promise((done) => { const w = startWorker(); w.on((x) => { if (x.type !== 'progress') done(x); }); w.send(m); });

// ---------- 1. the vendored copy ----------
{
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor/warlock-sim/manifest.json'), 'utf8'));
  ok(/^[0-9a-f]{7,}$/.test(m.commit) && m.uncommittedChanges === false, 'manifest commit');
  ok(!m.files.concat(m.gearFiles).some((f) => /apl-io|docs/.test(f)), 'nothing vendored that should not be');
  for (const d of ['data', 'engine']) for (const f of fs.readdirSync(path.join(ROOT, 'vendor/warlock-sim', d))) ok(m.files.concat(m.gearFiles).includes(`${d}/${f}`), `${d}/${f} is on the manifest`);
  ok(W.ctx.loaded.length === m.files.length + 1 && W.ctx.loaded.every((u) => u.endsWith('?v=abc')), 'every file is loaded with the page version, the item list is not');
  ok(WL.BUILDS.length === 5 && WL.BUILDS.every((b) => WL.validateBuild(b).length === 0), 'all builds legal');
}

// ---------- 2. the page's own numbers (180 s +-5 s, 1000 fights, Orc, the page's gear = Phase 1 BiS) ----------
// From the sim's own default results (v286, c22ea92): data/default-results.js, WL.DEFAULT_RESULTS.results, race orc
// (also WL.DEFAULT_RESULTS.weights[build].w.base where the best race is Orc).
const PAGE = { wrack_ds: 1102.01, demo_pact_fire: 1094.71, demo_pact_succ_sb: 1120.12, destro_incin_ds: 1048.85, destro_incin_succ: 1066.42 };
const PAGE_GEAR = 'p1Bis';
for (const b of WL.BUILDS) {
  const cfg = WL.applyPageDefaults(JSON.parse(JSON.stringify(WL.DEFAULT_CONFIG)));
  const n = QUICK ? 200 : 1000, r = WL.simulate(b, 'orc', cfg, { iterations: n, log: false });
  ok(near(r.dps, PAGE[b.key], QUICK ? 15 : 0.06), `${b.key} ${r.dps.toFixed(1)} (page ${PAGE[b.key]})`);
}

// ---------- 3. the worker's result ----------
const SHAPE = ['dps', 'sd', 'sorted', 'dur', 'busy', 'dead', 'petDmg', 'lifeTaps', 'endMana', 'total', 'byKey', 'uptime', 'sample', 'spells', 'gcd', 'minGcd', 'manaPerTap', 'buildKey', 'buildName'];
for (const b of C.BUILDS) {
  const t0 = performance.now();
  const m = await call({ type: 'run', id: 7, job: { character: { buildKey: b.key, race: 'orc', gearMode: PAGE_GEAR }, dur: 180, iterations: 250 } });
  const ms = performance.now() - t0, s = m.sim;
  ok(m.type === 'done' && m.id === 7, `${b.key}: done`);
  if (!s) { console.log(m); continue; }
  console.log(`  ${b.key.padEnd(18)} ${s.dps.toFixed(1)} DPS, sd ${s.sd.toFixed(1)}, busy ${s.busy.toFixed(1)} of ${s.dur}, taps ${s.lifeTaps.toFixed(1)}, ${ms.toFixed(0)} ms (with loading)`);
  ok(SHAPE.every((k) => s[k] !== undefined), `${b.key}: shape ${SHAPE.filter((k) => s[k] === undefined)}`);
  ok(near(s.dps, PAGE[b.key], 20), `${b.key}: near the page's number (${s.dps.toFixed(1)})`);
  ok(s.sorted.length === 250 && s.sorted.every((x, i, a) => i === 0 || a[i - 1] <= x), `${b.key}: sorted`);
  const mean = s.sorted.reduce((a, x) => a + x, 0) / 250;
  ok(near(mean, s.dps, 1e-6) && near(s.total / s.dur, s.dps, 0.01), `${b.key}: mean and total agree`);
  const dmg = Object.values(s.byKey).reduce((a, r) => a + r.dmg, 0);
  ok(near(dmg / s.total, 1, 0.001), `${b.key}: damage rows add up (${(dmg / s.total).toFixed(4)})`);
  const petSum = ['petMelee', 'firebolt', 'lashOfPain', 'demonicBrand'].reduce((a, k) => a + (s.byKey[k] ? s.byKey[k].dmg : 0), 0);
  ok(near(petSum, s.petDmg, 1), `${b.key}: pet rows = petDmg`);
  ok(s.busy > 0.85 * s.dur && s.busy <= s.dur, `${b.key}: busy ${s.busy}`);
  ok(Object.keys(s.uptime).every((k) => s.uptime[k] > 0 && s.uptime[k] <= s.dur + 1e-6) && !Object.keys(s.uptime).some((k) => /^dot:/.test(k)), `${b.key}: uptimes`);
  ok(s.uptime.curseOfElements > 150, `${b.key}: curse uptime`);
  ok(s.sample.length > 40 && s.sample.every((c, i, a) => c.t >= -0.01 && c.end >= c.t && c.end <= s.dur && typeof c.key === 'string' && (i === 0 || a[i - 1].t <= c.t)), `${b.key}: sample`);
  ok(s.sample.every((c) => SPELLS[c.key] || /^(item|trinket):/.test(c.key)), `${b.key}: sample keys are known ${s.sample.filter((c) => !SPELLS[c.key]).map((c) => c.key)}`);
  ok(Object.keys(s.byKey).every((k) => SPELLS[k] || s.names[k]), `${b.key}: rows have names ${Object.keys(s.byKey).filter((k) => !SPELLS[k] && !s.names[k])}`);
  ok(Object.keys(s.spells).every((k) => SPELLS[k]) && s.spells.corruption.ticks === 6 && s.spells.corruption.tickDmg > 100 && s.spells.corruption.tickEvery === 3, `${b.key}: spells`);
  ok(s.spells.curseOfElements && s.spells.curseOfElements.dmgTakenPct === WL.SPELLS.curseOfElements.dmgTakenPct && s.spells.curseOfElements.dmgTakenPct > 0 && s.spells.curseOfElements.duration === 300, `${b.key}: Curse of the Elements ${JSON.stringify(s.spells.curseOfElements)}`);
  ok(s.gcd <= 1.5 && s.gcd >= 1 && s.minGcd === 1 && s.manaPerTap > 400 && s.manaPerTap < 1200, `${b.key}: gcd ${s.gcd}, tap ${s.manaPerTap}`);
  // busy and idle are consistent: the engine's idle leaves out latency and the pause after a channel
  const cfg = WL.applyPageDefaults(JSON.parse(JSON.stringify(WL.DEFAULT_CONFIG)));
  cfg.fight.durationVarPct = 0; cfg.fight.durationVarSec = 0; cfg.gearMode = PAGE_GEAR;
  ok(s.gearUsed === PAGE_GEAR, `${b.key}: gear used ${s.gearUsed}`);
  const full = WL.BUILDS.find((x) => x.key === b.key);
  const tr = WL.simulate(full, 'orc', cfg, { iterations: 60, log: false });
  let pause = 0;
  for (let i = 0; i < 60; i++) { const fp = WL.fightParams(cfg, i); const o = WL.simulateOnce(full, 'orc', cfg, { seed: fp.seed, duration: 180, log: false }); pause += (o.chanDelay || 0); }
  const gap = 180 - s.busy - tr.mana.idleSecAvg;
  ok(gap > -0.6 && gap < (b.key === 'wrack_ds' ? 8 : 1.5), `${b.key}: 180 - busy ${(180 - s.busy).toFixed(2)} vs idle ${tr.mana.idleSecAvg.toFixed(2)} (pauses ${(pause / 60).toFixed(2)})`);
  // the worker's fights are the engine's
  const same = WL.simulate(full, 'orc', cfg, { iterations: 250, log: false });
  ok(near(same.dps, s.dps, 1e-6), `${b.key}: equals WL.simulate (${same.dps} / ${s.dps})`);
}
// percentile: monotone and from 0 to 100
{
  const { sim } = await call({ type: 'run', id: 1, job: { character: { buildKey: 'wrack_ds', race: 'orc', gearMode: 'preBis' }, dur: 60, iterations: 200 } });
  const pct = (x) => 100 * sim.sorted.filter((v) => v < x).length / sim.sorted.length;
  let last = -1, mono = true;
  for (let x = sim.dps * 0.6; x < sim.dps * 1.4; x += 5) { const p = pct(x); if (p < last) mono = false; last = p; }
  ok(mono && pct(0) === 0 && pct(1e9) === 100, 'percentile monotone');
}

// ---------- 4. own talents, gear, odd jobs ----------
{
  const wrack = C.BUILDS.find((b) => b.key === 'wrack_ds');
  const plain = await call({ type: 'run', id: 1, job: { character: { buildKey: 'wrack_ds', race: 'orc', gearMode: 'preBis' }, dur: 120, iterations: 60 } });
  const own = await call({ type: 'run', id: 1, job: { character: { buildKey: 'wrack_ds', race: 'orc', gearMode: 'preBis', talents: wrack.talents, pet: null, sacrifice: 'imp' }, dur: 120, iterations: 60 } });
  ok(near(plain.sim.dps, own.sim.dps, 1e-9) && own.sim.notes.length === 0, 'the build\'s own talents change nothing');
  const demo = C.BUILDS[0];
  const odd = await call({ type: 'run', id: 1, job: { character: { buildKey: 'wrack_ds', race: 'human', gearMode: 'preBis', talents: demo.talents, pet: 'succubus', sacrifice: 'imp' }, dur: 60, iterations: 20 } });
  ok(odd.type === 'done' && odd.sim.byKey.shadowBolt && odd.sim.busy > 45 && odd.sim.notes.some((n) => /filler/.test(n)), 'talents without the filler: Shadow Bolt');
  const junk = await call({ type: 'run', id: 1, job: { character: { buildKey: 'wrack_ds', race: 'x', gearMode: 'preBis', talents: { wrack: 1, nonsense: 99, constructor: 5 }, pet: 'dragon' }, dur: 30, iterations: 10 } });
  ok(junk.type === 'done' && junk.sim.notes.length === 1 && junk.sim.race === 'none', 'illegal talents: the build\'s own');
  for (const job of [{}, { character: null }, { character: { buildKey: '__proto__' } }, { character: { buildKey: 'nope' } }]) { const m = await call({ type: 'run', id: 3, job }); ok(m.type === 'error' && /could not start/.test(m.message), 'odd job: an error message'); }
  const nan = await call({ type: 'run', id: 1, job: { character: { buildKey: 'wrack_ds' }, dur: 'abc', iterations: 'x' } });
  ok(nan.sim.dur === 180 && nan.sim.iterations === 250, 'odd length and count: defaults');
  const short = await call({ type: 'run', id: 1, job: { character: { buildKey: 'demo_pact_fire' }, dur: 1, iterations: 5 } });
  ok(short.sim.dur === 5 && isFinite(short.sim.dps), 'a very short fight');
  const t0 = performance.now();
  const long = await call({ type: 'run', id: 1, job: { character: { buildKey: 'wrack_ds' }, dur: 99999, iterations: 5 } });
  ok(long.sim.dur === 1800 && long.sim.dps > 400, 'a very long fight is capped');
  console.log(`  1800 s: ${((performance.now() - t0) / 5).toFixed(0)} ms a fight`);
  const cust = await call({ type: 'run', id: 1, job: { character: { buildKey: 'destro_incin_ds', gearMode: 'custom', gear: { sp: 900, hitPct: 10, critPct: 20, hastePct: 'x', int: -5 } }, dur: 120, iterations: 40 } });
  ok(cust.sim.gearUsed === 'custom' && cust.sim.gear.sp === 900 && cust.sim.gear.hastePct === 0 && cust.sim.gear.int === 0, 'own gear values');
  const cust2 = await call({ type: 'run', id: 1, job: { character: { buildKey: 'destro_incin_ds', gearMode: 'custom', gear: { sp: 400, hitPct: 10, critPct: 20 } }, dur: 120, iterations: 40 } });
  ok(cust.sim.dps > cust2.sim.dps * 1.1, 'more spell power, more damage');
  const max = await call({ type: 'run', id: 1, job: { character: { buildKey: 'destro_incin_ds', gearMode: 'maxBis' }, dur: 120, iterations: 40 } });
  const pre = await call({ type: 'run', id: 1, job: { character: { buildKey: 'destro_incin_ds', gearMode: 'preBis' }, dur: 120, iterations: 40 } });
  ok(max.sim.gearUsed === 'maxBis' && pre.sim.gearUsed === 'preBis' && max.sim.dps > pre.sim.dps, `Max Pre-BiS is ahead of Pre-BiS (${max.sim.gearUsed} ${max.sim.dps.toFixed(1)} / ${pre.sim.gearUsed} ${pre.sim.dps.toFixed(1)})`);
  const p1 = await call({ type: 'run', id: 1, job: { character: { buildKey: 'destro_incin_ds', gearMode: 'p1Bis' }, dur: 120, iterations: 40 } });
  ok(p1.sim.gearUsed === 'p1Bis' && p1.sim.dps > max.sim.dps, `Phase 1 BiS is ahead of Max Pre-BiS (${p1.sim.gearUsed} ${p1.sim.dps.toFixed(1)})`);
  ok(C.GEAR_MODES.every(([k]) => k === 'log' || k === 'custom' || WL.isGearListMode(k)) && WL.GEAR_LIST_MODES.every((k) => C.GEAR_MODES.some(([x]) => x === k)), 'gear lists = the sim\'s');
  // gear of a log: the Pre-BiS and Phase 1 BiS lists as a log would show them give the sim's own sums, and the same DPS
  for (const [mode, LISTS] of [['preBis', WL.PRE_BIS_GEAR], ['p1Bis', WL.P1_BIS_GEAR]]) for (const b of WL.BUILDS) {
    const P = LISTS[b.key] || LISTS._common;
    const items = Object.keys(P.slots).map((s, i) => ({ slot: i, id: P.slots[s], enchant: (P.enchants[s] && P.enchants[s].id) || 0 }));
    const g = await call({ type: 'gear', id: 9, items });
    const r = g.result, bad2 = C.GEAR_STATS.filter((k) => Math.abs((P.sums[k] || 0) - r.sums[k]) > 0.005);
    ok(g.type === 'gear' && r.ok && r.known === items.length && !r.unknown.length && !bad2.length, `${mode} ${b.key}: gear from ids ${bad2.map((k) => k + ' ' + P.sums[k] + '/' + r.sums[k])} ${r.unknown}`);
    const ch = { buildKey: b.key, race: 'orc', dur: 120 };
    const a = await call({ type: 'run', id: 1, job: { character: { ...ch, gearMode: 'log', items }, dur: 120, iterations: 60 } });
    const c = await call({ type: 'run', id: 1, job: { character: { ...ch, gearMode: mode }, dur: 120, iterations: 60 } });
    ok(a.sim.gearUsed === 'log' && c.sim.gearUsed === mode && near(a.sim.dps, c.sim.dps, 0.5), `${mode} ${b.key}: same gear by id, same DPS (${a.sim.dps.toFixed(2)} / ${c.sim.dps.toFixed(2)})`);
  }
  // Hyjal / Barrow Deeps loot (v251+): Webwoven Sash was unknown to the v233 copy (seen in a real Hyjal log).
  // The sim's v264 raid item buff (item level 65 -> 68) made it +16 Intellect instead of +24 Spirit.
  {
    const g = await call({ type: 'gear', id: 3, items: [{ slot: 5, id: 278659, enchant: 0 }] }), s = g.result.sums;
    ok(g.result.known === 1 && !g.result.unknown.length && s.sp === 13 && s.hitPct === 1 && s.int === 16 && !s.spi && s.sta === 16, 'Webwoven Sash (278659) is read ' + JSON.stringify(g.result));
  }
  // as record.js reads a Forever log: the place in the list is the slot, no enchants, an item level
  {
    const P = WL.PRE_BIS_GEAR.wrack_ds, order = ['head', 'neck', 'shoulder', 'shirt', 'chest', 'waist', 'legs', 'feet', 'wrist', 'hands', 'finger1', 'finger2', 'trinket1', 'trinket2', 'back', 'mainHand', 'offHand', 'ranged', 'tabard'];
    const combatant = { gear: order.map((s, slot) => ({ slot, id: P.slots[s] || 0, enchant: null, ilvl: 60 })).filter((x) => x.id), talents: null, auras: [], stats: {} };
    const who = C.guessCharacter(rec({ combatant, totals: by({ wrack: [40, 9999] }) }));
    const m = await call({ type: 'run', id: 1, job: { character: C.simCharacter(who), dur: 60, iterations: 20 } });
    ok(who.gearMode === 'log' && m.sim.gearUsed === 'log' && m.sim.gearInfo.known === combatant.gear.length && m.sim.gearInfo.otherLevel > 0 && m.sim.notes.some((n) => /item level/.test(n) && /no enchants/.test(n)), 'gear as a Forever log has it ' + JSON.stringify(m.sim.gearInfo));
    const g = await call({ type: 'gear', id: 2, items: [{ id: P.slots.head, quality: 3, itemLevel: 61, bonusIDs: [1, 2] }, { id: 0 }, {}] });
    ok(g.result.known === 1 && g.result.unknown.length === 0, 'raw entries of a log');
  }
  const none = await call({ type: 'run', id: 1, job: { character: { buildKey: 'wrack_ds', gearMode: 'log', items: [{ id: 1 }, { id: 999999999 }, null, { id: 'x' }] }, dur: 30, iterations: 5 } });
  ok(none.sim.gearUsed === 'preBis' && none.sim.notes.some((n) => /could not be read/.test(n)), 'unknown gear: the usual gear');
  for (const items of [null, 5, 'x', [null], [{ id: '__proto__' }], [{ id: 'constructor', enchant: {} }]]) { const g = await call({ type: 'gear', id: 1, items }); ok(g.type === 'gear' && g.result.ok === false, 'odd gear'); }
  const broken = startWorker({ broken: true });
  let msg = null; broken.on((m) => { msg = m; }); broken.send({ type: 'run', id: 4, job: {} });
  ok(msg && msg.type === 'unloaded' && /could not be loaded/.test(msg.message), 'missing sim files: a message');
}

// ---------- 5. spells ----------
{
  ok(SPELL_CLASHES.length === 0, 'id map: ' + SPELL_CLASHES);
  const keys = Object.keys(SPELLS);
  ok(Object.getPrototypeOf(SPELLS) === null && keys.every((k) => SPELLS[k].name && SPELLS[k].kind && SPELLS[k].school), 'every spell has name, kind, school');
  const seen = new Map();
  for (const k of keys) for (const id of SPELLS[k].ids) { ok(!seen.has(id), `id ${id} twice`); seen.set(id, k); const s = spellOf(id, 'whatever'); ok(s && s.key === k, `id ${id}`); }
  for (const k of Object.keys(WL.SPELLS)) {
    const s = WL.SPELLS[k], mine = SPELLS[k];
    ok(mine && mine.ids.includes(s.id), `${k}: the sim's id ${s.id}`);
    if (!mine) continue;
    ok(spellOf(null, s.name).key === k && mine.name === s.name && mine.school === s.school, `${k}: name and school`);
    if (s.duration && s.kind !== 'direct') ok(mine.duration === s.duration && (!s.tickEvery || mine.tickEvery === s.tickEvery), `${k}: duration and ticks`);
    ok(mine.cast === (s.cast || 0) && (mine.cd || 0) === (s.cd || 0), `${k}: cast and cooldown`);
    if (s.effectSpell) ok(spellOf(s.effectSpell).key === k, `${k}: effect id`);
  }
  for (const k of Object.keys(WL.BOOK_RANKS)) ok(SPELLS[k].ids.includes(WL.BOOK_RANKS[k].id), `${k}: book rank`);
  for (const p of ['imp', 'succubus']) { const s = WL.DEFAULT_CONFIG.pets[p].spell; ok(spellOf(s.id).key === s.key, p); }
  for (const r of ['orc', 'troll', 'gnome', 'undead']) { const x = WL.RACES[r].racials.filter((y) => y.effect === 'cooldown' || y.effect === 'proc')[0]; ok(spellOf(x.id, x.name) && spellOf(null, x.name), `${r}: ${x.name}`); }
  ok(spellOf(11713, 'Curse of Agony').name === 'Curse of Agony' && spellOf(11713, 'Bane of Agony').name === 'Bane of Agony' && spellOf(603, 'Curse of Doom').key === 'baneOfDoom', 'Classic names are kept');
  ok(spellOf(5857, 'Hellfire Effect').name === 'Hellfire' && spellOf(999, 'Immolate').key === 'immolate' && spellOf('11661').key === 'shadowBolt', 'effects, names, ids as text');
  ok(spellOf(1311802, 'Demonic Brand').key === 'demonicBrand' && [1293695, 1293696, 1293697, 1293698, 1293699].every((id) => spellOf(id, '').key === 'demonicBrand') && SPELLS.demonicBrand.kind === 'aura', 'Demonic Brand by id and by name');
  ok(spellOf(1, 'Melee').key === 'petMelee' && spellOf(0, 'Shadow Vulnerability').key === 'isb', 'melee, vulnerability');
  for (const [i, n] of [[null, null], [undefined, undefined], [NaN, 'constructor'], [{}, {}], ['__proto__', '__proto__'], [-1, ''], [1e99, 'Fireball'], [[11661], 5]]) ok(spellOf(i, n) === null, `odd ability ${String(i)} ${String(n)}`);
  ok(durationOf('corruption', 172) === 12 && durationOf('corruption', 11672) === 18 && durationOf('toString', 1) === 0 && durationOf('shadowBolt') === 0, 'durations');
  for (const k of ['pet:melee', 'pet:firebolt', 'pet:lashOfPain', 'pet:brand', 'dot:corruption', 'coe', 'brand', 'isb', 'shadowBolt']) ok(keyFromSim(k) === W.ctx.pageKey(k) && SPELLS[keyFromSim(k)], `key ${k}`);
}

// ---------- 6. characters ----------
{
  // the small tables are the sim's
  ok(C.BUILDS.length === WL.BUILDS.length && C.BUILDS.every((b) => { const x = WL.BUILDS.find((y) => y.key === b.key); return x && x.short === b.name && x.pet === b.pet && x.sacrifice === b.sacrifice && JSON.stringify(Object.entries(x.talents).sort()) === JSON.stringify(Object.entries(b.talents).sort()); }), 'builds = the sim\'s (update js/character.js after a sync)');
  const TREE = ['affliction', 'demonology', 'destruction'];
  ok(C.TALENTS.size === WL.TALENTS.length && WL.TALENTS.every((t) => { const m = C.TALENTS.get(t.key); return m && m.wid === t.wid && m.ranks === t.ranks && TREE[m.tree] === t.tree; }), 'talents = the sim\'s');
  ok(C.RACES.every(([k]) => WL.SIM_RACE_KEYS.includes(k)) && C.RACES.length === WL.SIM_RACE_KEYS.length, 'races = the sim\'s');
  const split = (k) => C.talentSplit(C.BUILDS.find((b) => b.key === k).talents).join('/');
  ok(split('wrack_ds') === '35/11/5' && split('demo_pact_fire') === '2/31/18', 'splits');

  // each build is recognised from a sim fight's own numbers
  for (const b of C.BUILDS) {
    const { sim } = await call({ type: 'run', id: 1, job: { character: { buildKey: b.key, race: 'orc', gearMode: 'preBis' }, dur: 120, iterations: 20 } });
    const r = rec({ totals: { byKey: sim.byKey }, buffs: [{ key: 'bloodFury', intervals: [] }] });
    const g = C.guessCharacter(r);
    ok(g.buildKey === b.key && g.sure.build && g.race === 'orc' && g.sure.race && !g.talents && g.gearMode === 'preBis' && !g.sure.gear, `guess ${b.key}: ${g.buildKey} ${JSON.stringify(g.sure)}`);
    // the talents in every format
    const ents = Object.entries(b.talents);
    for (const [label, raw] of [['talent ids', ents.map(([k, p]) => ({ id: C.TALENTS.get(k).wid, rank: p }))], ['text', ents.map(([k, p]) => ({ talentID: String(C.TALENTS.get(k).wid), points: String(p) }))],
      ['map', Object.fromEntries(ents.map(([k, p]) => [C.TALENTS.get(k).wid, p]))], ['nested', { talents: ents.map(([k, p]) => ({ id: C.TALENTS.get(k).wid, rank: p })) }]]) {
      const t = C.readTalents(raw);
      ok(t && t.talents && JSON.stringify(Object.entries(t.talents).sort()) === JSON.stringify(ents.slice().sort()), `${b.key}: talents from ${label}`);
      const g2 = C.guessCharacter(rec({ dur: 8, combatant: { talents: raw, gear: [], auras: [] } , pets: [], totals: by(b.pet === 'imp' ? { firebolt: [5, 100] } : b.pet ? { lashOfPain: [5, 100] } : {}) }));
      ok(g2.buildKey === b.key && g2.sure.build && g2.sure.talents, `${b.key}: build from ${label} (${g2.buildKey})`);
    }
    const sp = C.talentSplit(b.talents);
    for (const raw of [sp, sp.map((id) => ({ id, icon: 'x.jpg' })), sp.join('/')]) { const g3 = C.guessCharacter(rec({ combatant: { talents: raw }, totals: { byKey: sim.byKey } })); ok(g3.buildKey === b.key && g3.sure.build && !g3.talents, `${b.key}: from the split`); }
  }
  // Forever logs: nodeID = the sim's talent id, id = something else
  for (const b of C.BUILDS) {
    const raw = Object.entries(b.talents).map(([k, rank], i) => ({ id: 130600 + i, rank, nodeID: C.TALENTS.get(k).wid }));
    const r = rec({ combatant: { talents: raw, gear: [], auras: [], stats: {} }, totals: by(b.pet === 'imp' ? { firebolt: [5, 100] } : b.pet ? { lashOfPain: [5, 100] } : {}) });
    const t = C.readTalents(raw), x = C.guessCharacter(r);
    ok(t.talents && t.points === 51 && C.simSupported(r) && x.sure.talents && x.sure.build && x.buildKey === b.key && JSON.stringify(Object.entries(x.talents).sort()) === JSON.stringify(Object.entries(b.talents).sort()), `${b.key}: Forever talents`);
    const short = raw.slice(); short.pop();
    ok(!C.simSupported(rec({ combatant: { talents: short } })), `${b.key}: not all points`);
    const more = [...raw, { id: 1, rank: 2, nodeID: 424242 }], strange = C.readTalents(more);
    ok(!strange.talents && strange.points === 53 && C.simSupported(rec({ combatant: { talents: more } })), 'a talent not on the list');
    ok(C.readTalents([...raw, { id: 5, rank: 0, nodeID: 105922 }]).points === 51 && C.readTalents([...raw, { id: 5, rank: 0, nodeID: 105922 }]).talents, 'a talent with no points');
  }
  const low = [[105891, 5], [105906, 5], [105901, 3], [105900, 1], [105896, 3], [105892, 1], [105893, 3], [105907, 5], [105903, 3], [105908, 1]].map(([nodeID, rank], i) => ({ id: 130621 + i, rank, nodeID }));
  const lowRec = rec({ combatant: { talents: low, gear: [], auras: [] } });
  ok(C.readTalents(low).points === 30 && !C.simSupported(lowRec) && C.simWhyNot(lowRec) === 'This Warlock had 30 talent points, so about level 39: the sim only knows level 60.', C.simWhyNot(lowRec));
  ok(!C.simSupported(rec({ combatant: { talents: [{ id: 0 }, { id: 30 }, { id: 0 }] } })) && C.levelOf(lowRec).level === 39, 'low level by tree totals');
  ok((await Promise.allSettled([client.simulate({ record: lowRec, character: C.makeCharacter({}) })]))[0].reason.message.includes('level 39'), 'the client refuses a low level');
  // no talents: the spell ranks tell
  const cast = (...l) => l.flatMap(([key, id, n = 3]) => Array.from({ length: n }, () => ({ key, id, status: 'done' })));
  const lvl = (...l) => rec({ casts: cast(...l) });
  const young = lvl(['shadowBolt', 7641, 20], ['corruption', 7648], ['baneOfAgony', 6217], ['searingPain', 17920]);
  ok(C.simWhyNot(young) === 'The spell ranks used are those of about level 36 to 37: the sim only knows level 60.', C.simWhyNot(young));
  const l38 = lvl(['shadowBolt', 7641, 20], ['corruption', 7648], ['baneOfAgony', 11711], ['searingPain', 17920]);
  ok(C.simWhyNot(l38) === 'The spell ranks used are those of about level 38 to 41: the sim only knows level 60.', C.simWhyNot(l38));
  ok(!C.simSupported(rec({ dmg: cast(['shadowBolt', 7641], ['immolate', 2941]).map((d) => ({ key: d.key, id: d.id, pet: null })) })), 'ranks from the damage');
  const full = lvl(['shadowBolt', 11661, 30], ['corruption', 11672], ['baneOfAgony', 11713], ['lifeTap', 1454], ['immolate', 25309]);
  ok(C.simSupported(full) && C.levelOf(full).level === 60 && C.levelOf(full).text === '', 'level 60 (Life Tap rank 1 does not matter)');
  const down = lvl(['shadowBolt', 705, 30], ['corruption', 11672], ['curseOfElements', 1311680], ['baneOfAgony', 11713]);
  ok(C.simSupported(down) && C.levelOf(down).sure === false && C.guessCharacter(down).notes.some((n) => /lower rank/.test(n)), 'one lower rank: compare, but say so');
  ok(C.simSupported(lvl(['shadowBolt', 705], ['corruption', 172], ['lifeTap', 11689])) && C.simSupported(lvl(['shadowBolt', 705, 1], ['corruption', 172, 1])), 'a high rank of anything, or too few casts: not refused');
  ok(C.simSupported(lvl(['wrack', 1316697, 50])) && C.levelOf(rec()).level === null && C.levelOf(null).level === null && C.levelOf({ casts: [null, 5, { key: {}, id: {} }], dmg: 'x' }).text === '', 'nothing to tell');
  ok(C.levelOf(lvl(['shadowBolt', 11660], ['corruption', 11672])).sure === false && C.simSupported(lvl(['shadowBolt', 11660], ['corruption', 11672])), 'level 54-59: unsure');
  ok(C.simSupported(young.casts && rec({ casts: young.casts, combatant: { talents: Object.entries(C.BUILDS[0].talents).map(([k, rank]) => ({ id: 1, rank, nodeID: C.TALENTS.get(k).wid })) } })), 'talents come before ranks');
  for (const k of ['shadowBolt', 'corruption', 'baneOfAgony', 'immolate', 'incinerate', 'searingPain', 'siphonLife', 'shadowburn', 'soulFire', 'deathCoil', 'drainLife', 'drainSoul', 'curseOfElements', 'lifeTap']) { const r = rankOf(k, WL.SPELLS[k].id); ok(r && r.next === null && r.level <= 60, k + ': the sim has the highest rank'); }
  for (const k of Object.keys(SPELLS)) { let last = 0; for (const id of SPELLS[k].ids) { const r = rankOf(k, id); if (r) { ok(r.level > last && (r.next === null || r.next > r.level), k + ' ' + id); last = r.level; } } }
  // the Incubus is the Succubus in another shape
  const inc = C.guessCharacter(rec({ pets: [{ id: 5, name: 'x', kind: 'incubus' }], totals: by({ lashOfPain: [9, 900], petMelee: [0, 900], shadowBolt: [40, 9999], demonicBrand: [0, 500] }) }));
  ok(inc.pet === 'succubus' && inc.buildKey === 'demo_pact_succ_sb' && inc.sure.build, 'Incubus');
  ok(spellOf(713, 'Summon Incubus').key === 'summonIncubus' && spellOf(11711, 'Curse of Agony').key === 'baneOfAgony', 'Incubus summon, Classic name');
  const half = C.readTalents([{ id: 105909, rank: 1 }, { id: 105921 }]);
  ok(half && !half.talents && half.seen.wrack === 1, 'a few talents: build only');
  for (const raw of [null, 5, true, '', 'x', [], {}, [null, null, null], [{}, {}, {}], [1, 2], [{ id: 'x' }, 5, 'y'], [[[]]], { talents: { talents: { talents: { talents: [1] } } } }, '99/99/99', [-1, 0, 5], { __proto__: null, a: 1 }]) ok(C.readTalents(raw) === null, `odd talents ${JSON.stringify(raw)}`);

  // gear, race and other fights
  const gear = Array.from({ length: 17 }, (_, i) => ({ slot: i, id: 1000 + i, enchant: i, ilvl: 60 }));
  const g = C.guessCharacter(rec({ combatant: { gear, talents: null, auras: [{ id: 18789, name: 'Burning Shadow' }], stats: {} }, totals: by({ wrack: [40, 1000] }) }));
  ok(g.gearMode === 'log' && g.items.length === 17 && g.sure.gear && g.sacrifice === 'imp' && g.race === 'none' && g.notes.some((n) => /race/.test(n)), 'gear and sacrifice');
  const a = rec({ dur: 10, totals: by({ lifeTap: [1, 0] }) }), b2 = rec({ dur: 200, totals: by({ incinerate: [50, 9999], touchOfTheGrave: [0, 50] }) });
  const g4 = C.guessCharacter(a, { records: [a, b2] }), g5 = C.guessCharacter(a);
  ok(g4.buildKey === 'destro_incin_ds' && g4.race === 'undead' && !g4.sure.build, 'other fights help');
  ok(!g5.sure.build && g5.notes.some((n) => /choose/.test(n)), 'nothing known: says so');
  ok(C.guessCharacter(a, { records: [rec({ player: { id: 2 }, totals: by({ incinerate: [50, 999] }) })] }).buildKey === g5.buildKey, 'another player\'s fights do not');
  for (const r of [null, undefined, 5, {}, { casts: 'x', totals: 5, buffs: [null], pets: [null], combatant: { gear: 'x', talents: [null], auras: [null] } }, { casts: [null, { key: 5 }], totals: { byKey: { constructor: 5, wrack: null } } }]) {
    const x = C.guessCharacter(r); ok(x && x.buildKey && Array.isArray(x.notes) && x.notes.every((n) => typeof n === 'string'), 'odd record');
  }
  // choices
  const m = C.makeCharacter({ buildKey: 'wrack_ds', race: 'troll', gearMode: 'maxBis' }, g4);
  ok(m.buildKey === 'wrack_ds' && m.buildName === 'Wrack DS' && m.race === 'troll' && m.gearMode === 'maxBis' && m.sure.build, 'choices');
  ok(C.makeCharacter({ gear: { sp: 700, junk: 1 } }, g).gearMode === 'custom' && C.makeCharacter({ gear: { sp: 700 } }).gear.sp === 700, 'own values');
  ok(C.makeCharacter({ gearMode: 'custom' }).gearMode === 'preBis' && C.makeCharacter({ gearMode: 'log' }).gearMode === 'preBis' && C.makeCharacter({ gearMode: 'preBis' }, g).gearMode === 'preBis' && C.makeCharacter({}, g).gearMode === 'log', 'gear modes need their data');
  ok(C.makeCharacter({ gearMode: 'log' }, C.makeCharacter({ gearMode: 'preBis' }, g)).gearMode === 'log', 'back to the gear of the log');
  for (const o of [null, 5, { buildKey: '__proto__', race: {}, gear: 'x', talents: 'y' }, { talents: { wrack: 99, x: 1 } }]) ok(C.makeCharacter(o).buildKey === C.BUILDS[0].key, 'odd choices');
  ok(C.makeCharacter({ talents: { wrack: 99 } }).talents.wrack === 1, 'ranks are capped');
  ok(C.simSupported(rec()) && !C.simSupported(rec({ game: 'classic' })) && !C.simSupported(rec({ dur: 2 })) && !C.simSupported(null) && C.simWhyNot(rec({ game: 'vanilla' })).includes('Forever'), 'only Forever');
}

// ---------- 6b. buffs ----------
{
  const cfg = WL.applyPageDefaults(JSON.parse(JSON.stringify(WL.DEFAULT_CONFIG)));
  const tables = { buff: cfg.buffs, consumable: cfg.consumables, debuff: cfg.debuffs };
  ok(BUFF_CLASHES.length === 0, 'buff ids: ' + BUFF_CLASHES);
  // every buff, consumable and debuff of the sim is on the list, with a way to see it or a reason why not
  for (const kind of Object.keys(tables)) for (const k of Object.keys(tables[kind])) {
    const x = BUFF_MAP.find((y) => y.kind === kind && y.key === k);
    ok(x, `${kind} ${k} is on the list (add it to js/buffs.js)`);
    if (!x) continue;
    ok(x.ids.length > 0 || (x.enchants && x.enchants.length > 0) || (x.why && x.why.length > 10), `${k}: a way to see it, or a reason`);
    ok(!!x.usual === tables[kind][k].on, `${k}: usual = the page's default`);
    if (kind === 'debuff' && k !== 'coeOther') ok(x.ids.includes(tables[kind][k].id), `${k}: the sim's own id`);
    if (kind === 'buff' && x.seen !== 'no' && !/^(manaSpring|manaTide)$/.test(k)) ok(x.ids.includes(tables[kind][k].id), `${k}: the sim's own id`);
  }
  ok(BUFF_MAP.every((x) => Object.hasOwn(tables[x.kind], x.key)), 'nothing on the list that the sim does not have');
  ok(DEBUFF_IDS.has(11597) && DEBUFF_IDS.has(1311680) && DEBUFF_IDS.has(11722) && !DEBUFF_IDS.has(17628), 'debuff ids');
  console.log('  not seen in a log: ' + BUFF_MAP.filter((x) => x.why || x.skip).map((x) => x.key + ' (' + (x.why || x.skip) + ')').join('; '));

  const au = (id, share = 1, name = '') => ({ id, name, share, atPull: true, stacks: 1 });
  const log = (o = {}) => rec({ auras: { known: true, at: 'pull', list: [] }, bossDebuffs: { known: true, list: [] }, used: [], weapon: { temporaryEnchant: null, permanentEnchant: null }, ...o });
  const usualAuras = BUFF_MAP.filter((x) => x.usual && x.kind !== 'debuff' && x.ids.length && x.seen !== 'use').map((x) => au(x.ids[0]));
  const raid = log({ auras: { known: true, at: 'pull', list: usualAuras }, bossDebuffs: { known: true, list: [au(11597), au(9907), au(20355)].map((d) => ({ ...d, mine: false })) },
    used: [{ id: 1251932, name: '', t: 5 }, { id: 27869, name: '', t: 60 }], weapon: { temporaryEnchant: 2627, permanentEnchant: null } });
  const full = buffsFrom(raid);
  ok(full.known && full.off.length === 0 && full.unknown.length === 0, 'the usual set is seen whole ' + full.off);
  for (const kind of ['buff', 'consumable', 'debuff']) ok(JSON.stringify(Object.keys(tables[kind]).filter((k) => tables[kind][k].on).sort()) === JSON.stringify(full[kind + 's'].slice().sort()), 'usual ' + kind + 's: ' + full[kind + 's']);
  const run = async (b, o = {}) => (await call({ type: 'run', id: 1, job: { character: { buildKey: b, race: 'none', gearMode: 'preBis', ...o }, dur: 120, iterations: QUICK ? 60 : 150 } })).sim;
  for (const b of C.BUILDS) {
    const usual = await run(b.key), same = await run(b.key, { buffs: simBuffs(full) }), bare = await run(b.key, { buffs: simBuffs(buffsFrom(log())) });
    ok(usual.buffMode === 'usual' && usual.buffsOff.length === 0 && usual.buffsUsed.length >= 20 && usual.buffsUsed.every((n) => typeof n === 'string'), `${b.key}: usual buffs listed`);
    ok(same.buffMode === 'log' && near(same.dps, usual.dps, 1e-9) && same.buffsOff.length === 0 && same.buffsUsed.join() === usual.buffsUsed.join(), `${b.key}: the usual set from a log = usual (${same.dps} / ${usual.dps})`);
    ok(bare.dps < usual.dps * 0.85 && bare.dps > usual.dps * 0.3 && bare.buffsUsed.length === 1 && /Spellstone/.test(bare.buffsUsed[0]) && bare.buffsOff.length === usual.buffsUsed.length - 1, `${b.key}: without buffs ${bare.dps}`);
    console.log(`  ${b.key.padEnd(18)} usual buffs ${usual.dps.toFixed(0)}, none ${bare.dps.toFixed(0)} (${(100 * bare.dps / usual.dps).toFixed(0)}%)`);
  }
  // what is in a real level 60 dungeon log
  const dungeon = log({ auras: { known: true, at: 'run', list: [[11348, 'Greater Armor'], [11390, 'Arcane Elixir'], [11405, 'Elixir of the Giants'], [17038, 'Winterfall Firewater'], [17538, 'Elixir of the Mongoose'],
    [17539, 'Greater Arcane Elixir'], [3593, 'Elixir of Fortitude'], [1249520, 'Well Fed'], [1243969, 'Well Fed XP Boost'], [1304678, 'Might of Stormwind'], [11735, 'Demon Armor'], [1243120, 'Demonic Knowledge'],
    [412732, 'Demonic Knowledge'], [425464, 'Demonic Pact'], [1293695, 'Demonic Brand'], [440873, 'Decimation'], [17941, 'Agony'], [18789, 'Burning Wish'], [1323392, 'Revelation'], [1326159, 'Dark Inspiration'],
    [1291101, 'Analyzing Weaknesses'], [20572, 'Blood Fury']].map(([id, n]) => au(id, 1, n)) } });
  const d = buffsFrom(dungeon);
  ok(d.consumables.slice().sort().join() === 'bakedSalmon,buildOil,elixirMongoose,greaterArcaneElixir,worldBuff' && d.buffs.length === 0, 'dungeon: ' + d.consumables + ' ' + d.buffs);   // Mongoose: in the sim since v260; the world buff (Might of Stormwind's hidden aura) since v268
  ok(d.unknown.join() === 'Arcane Elixir' && d.notes.some((n) => n === 'Not in the sim: Arcane Elixir.'), 'dungeon unknown: ' + d.unknown);
  const g = C.guessCharacter({ ...dungeon, totals: by({ lashOfPain: [9, 900], shadowBolt: [40, 9999] }) });
  ok(g.sacrifice === 'imp' && g.race === 'orc' && g.buildKey === 'demo_pact_succ_sb' && g.sure.build && g.buffMode === 'log', 'who it was: ' + g.sacrifice + ' ' + g.race + ' ' + g.buildKey);
  const only = (...l) => buffsFrom(log({ auras: { known: true, list: l } }));
  ok(only(au(16609, 1, "Warchief's Blessing")).consumables.includes('worldBuff') && only(au(18264, 1, "Headmaster's Charge")).buffs.join() === 'headmastersCharge', 'world buff, Headmaster\'s Charge');
  for (const id of [1249521, 1248421]) ok(only(au(id)).consumables.includes('soaringPamplona') && only(au(id)).notes.some((n) => /Well Fed/.test(n)), 'food ' + id);
  for (const id of [1248420, 1249927, 1294007]) ok(only(au(id, 1, 'Well Fed')).consumables.join() === 'buildOil' && !only(au(id, 1, 'Well Fed')).notes.some((n) => /Well Fed/.test(n)), 'food without an effect ' + id);
  ok(only(au(5, 1, 'Well Fed')).notes.some((n) => /which food|which the food|from which food/.test(n)), 'food not known');
  // shares
  const partly = (x) => x.partly.map((p) => p.kind + ':' + p.key + ' ' + p.share).join();
  ok([0.09, 0.91].map((s) => [only(au(23028, s)).buffs.join(), partly(only(au(23028, s)))].join('|')).join(' ') === '| arcaneIntellect|' && [0.1, 0.49, 0.51, 0.9].every((s) => { const x = only(au(23028, s)); return x.buffs.length === 0 && partly(x) === 'buff:arcaneIntellect ' + s && x.partly[0].name.length > 5 && !x.off.includes(x.partly[0].name) && !x.on.includes(x.partly[0].name); }) && partly(only(au(23028, 0.3), au(10157, 0.3))) === 'buff:arcaneIntellect 0.6', 'a part of the fight, versions together');
  ok(partly(only(au(5677, 0.4))) === 'buff:manaSpring 0.4,buff:restorativeTotems 0.4', 'totems for a part');
  ok(partly(only(au(17628, 0.3), au(1293741, 0.5))) === 'consumable:flaskNaturalAggression 0.8' && only(au(17628, 0.45), au(1293741, 0.5)).consumables.includes('flaskNaturalAggression') && partly(only(au(17628, 1), au(1293741, 0.5))) === '' && partly(only(au(1249520, 0.2), au(1249523, 0.4))) === 'consumable:hotSmokedBass 0.6', 'one flask, one food at a time');
  const dead = buffsFrom(log({ dur: 100, deaths: [{ t: 60, until: 100 }], auras: { known: true, list: [au(23028, 0.6), au(17628, 0.3)] }, buffs: [{ id: 23028, name: '', intervals: [{ start: 0, end: 60 }] }, { id: 17628, name: '', intervals: [{ start: 0, end: 30 }] }] }));
  ok(dead.buffs.join() === 'arcaneIntellect' && partly(dead) === 'consumable:flaskSupremePower 0.5', 'a death takes no buff away: ' + partly(dead));
  ok(partly(buffsFrom(log({ bossDebuffs: { known: true, list: [{ id: 11597, share: 0.4 }] } }))) === 'debuff:sunderArmor 0.4', 'a debuff for a part');
  ok(JSON.stringify(simBuffs({ known: true, partly: [{ kind: 'buff', key: 'arcaneIntellect', share: 0.4949 }, { kind: 'buff', key: '__proto__', share: 0.5 }, { kind: 'debuff', key: 'sunderArmor', share: 0.5 }, { kind: 'buff', key: 'fortitude', share: 2 }, null, 5] }).partly) === '[{"kind":"buff","key":"arcaneIntellect","share":0.49}]' && !('partly' in simBuffs({ known: true, partly: 'x' })), 'simBuffs: partly');
  ok(only(au(29166, 0.1)).buffs.join() === 'innervate' && only(au(10060, 0.25)).counts.powerInfusion === 3 && only(au(1325257, 0.05)).buffs.join() === 'manaTide', 'short buffs count once seen');
  ok(only(au(0, 1, 'Prayer of Fortitude')).buffs.join() === 'fortitude' && only(au(5677)).buffs.join() === 'manaSpring,restorativeTotems' && only(au(24907)).buffs.join() === 'moonkinAura', 'names, totems');
  ok(only(au(1293743, 1, 'Flask of Natural Accuracy')).consumables.includes('flaskNaturalSwiftness') && buffsFrom(log({ zone: 'Stratholme', auras: { known: true, list: [au(1293741)] } })).consumables.join() === 'buildOil' && buffsFrom(log({ zone: 'Hyjal Summit', auras: { known: true, list: [au(1293741)] } })).consumables.includes('flaskNaturalAggression'), 'Natural flasks');
  ok(buffsFrom(log({ pets: [{ kind: 'imp' }], auras: { known: true, list: [au(11767, 1, 'Blood Pact')] } })).buffs.length === 0 && only(au(11767)).buffs.join() === 'bloodPact', 'your own Imp\'s Blood Pact');
  // weapon
  const weapon = (temporaryEnchant) => buffsFrom(log({ weapon: { temporaryEnchant } })).consumables.join();
  ok(weapon(2628) === 'buildOil,brilliantWizardOil' && weapon(8061) === 'majorSpellstone' && weapon(1825) === 'majorFirestone' && weapon(2685) === 'buildOil' && weapon(99999) === 'buildOil' && weapon(null) === 'buildOil', 'weapon');
  ok(weaponKey(2627) === 'wizardOil' && weaponKey('x') === null, 'weaponKey');
  // used
  const usedIs = (...ids) => buffsFrom(log({ used: ids.map((id, i) => ({ id, name: '', t: i })) }));
  ok(usedIs(17531, 17531, 1251932).consumables.join() === 'buildOil,majorManaPotion' && usedIs(17531, 17531, 1251932).notes.some((n) => /one kind of potion/.test(n)), 'the potion used most');
  ok(buffsFrom(log({ used: [{ id: 17531, t: 999 }] })).consumables.join() === 'buildOil' && usedIs(13241).engineering && usedIs(13241).consumables.includes('goblinSapper'), 'after the fight; Sapper');
  ok(buffsFrom(log({ dmg: [{ id: 23063, key: 'other:23063', pet: null }] })).consumables.includes('denseDynamite') && usedIs(1252558).notes.some((n) => /Elementals/.test(n)), 'dynamite by its damage, what cannot count');
  const sap = await run('wrack_ds', { buffs: simBuffs(usedIs(13241)) });
  ok(sap.buffsUsed.includes('Goblin Sapper Charge') && Object.keys(sap.byKey).some((k) => k === 'item:goblinSapper'), 'the sim throws what you threw');
  // the boss
  const boss = (...l) => buffsFrom(log({ bossDebuffs: { known: true, list: l } })).debuffs.join();
  ok(boss({ id: 11722, name: '', share: 0.95, mine: false, other: true }) === 'coeOther' && boss({ id: 1311680, name: '', share: 0.9, mine: true, other: false }) === '' && boss({ id: 1311680, name: '', share: 0.4, mine: false, other: true }) === '', 'another\'s Curse of the Elements');
  const both = (own) => buffsFrom(log({ bossDebuffs: { known: true, list: [{ id: 1311680, name: '', share: 0.95, mine: true, other: true }] }, debuffs: [{ key: 'curseOfElements', id: 1311680, name: '', intervals: [{ start: 0, end: 180 * own }] }] })).debuffs.join();
  ok(both(0.02) === 'coeOther' && both(0.93) === '' && both(0.5) === '', 'a shared curse: whose it mostly was');
  ok(boss({ id: 5, name: 'Faerie Fire (Feral)', share: 1 }, { id: 8647, share: 1 }) === 'exposeArmor,faerieFire', 'armor');
  ok(buffsFrom(log({ bossDebuffs: { known: false, list: [] } })).debuffs === null, 'debuffs not known: usual');
  const other = await run('destro_incin_ds', { buffs: simBuffs(buffsFrom({ ...raid, bossDebuffs: { known: true, list: [{ id: 11722, share: 1, mine: false, other: true }] } })) });
  ok(!other.byKey.curseOfElements && other.buffsUsed.some((n) => /another Warlock/.test(n)) && other.buffsOff.length === 3, 'with another\'s curse the sim does not cast it ' + other.buffsOff);
  // not known, odd
  for (const r of [null, undefined, 5, {}, rec(), rec({ auras: { known: false, list: [au(23028)] } }), rec({ auras: 'x' })]) { const x = buffsFrom(r); ok(!x.known && simBuffs(x) === null && x.notes.length === 1, 'no buffs known'); }
  for (const l of ['x', [null, 5, {}], [{ id: '__proto__', name: '__proto__', share: 1 }], [{ id: {}, name: {}, share: 'x' }], [{ id: 1e99, name: 'constructor', share: 1 }]]) { const x = buffsFrom(log({ auras: { known: true, list: l }, used: l, bossDebuffs: { known: true, list: l }, dmg: l, debuffs: l, pets: l, weapon: l })); ok(x.known && x.buffs.length === 0 && x.consumables.join() === 'buildOil' && x.unknown.length <= 1, 'odd buffs'); }
  ok(simBuffs({ known: true, buffs: ['arcaneIntellect', 'x', '__proto__'], consumables: 5, counts: { innervate: 99, x: 1 } }).counts.innervate === 5 && simBuffs({ known: true, buffs: ['x'] }).buffs.length === 0, 'simBuffs');
  const odd = await run('wrack_ds', { buffs: { buffs: ['x', null, {}], consumables: 'y', debuffs: 5, counts: { innervate: 'x', __proto__: 5 } } });
  ok(odd.buffMode === 'log' && odd.dps > 100, 'odd buffs in the worker');
  // buffs for a part of the fight: between without and with, no step at half of the fight
  {
    const flaskRec = (s) => log({ dur: 120, auras: { known: true, list: [au(23028, 1), au(17628, s)] } }), chf = (s) => C.makeCharacter({ buildKey: 'demo_pact_succ_sb', race: 'orc', gearMode: 'preBis' }, C.guessCharacter(flaskRec(s)));
    client.setWorkerFactory(() => new FakeWorker());
    const it = QUICK ? 60 : 250, sm = (s) => client.simulate({ record: flaskRec(s), character: chf(s), iterations: it });
    const [none, a, b2, full2] = [await sm(0), await sm(0.49), await sm(0.51), await sm(1)];
    ok(none.buffsPartly.length === 0 && full2.buffsPartly.length === 0 && full2.dps > 1.05 * none.dps && a.buffsPartly.length === 1 && a.buffsPartly[0].share === 0.49 && a.buffsUsed.includes(a.buffsPartly[0].name) && !a.buffsOff.includes(a.buffsPartly[0].name), 'in part: listed');
    ok([[a, 0.49], [b2, 0.51]].every(([x, s]) => near(x.dps, none.dps + s * (full2.dps - none.dps), 1e-6) && near(x.sorted.reduce((m, v) => m + v, 0) / x.sorted.length, x.dps, 1e-6) && near(x.total, x.dps * 120, 0.01) && near(Object.values(x.byKey).reduce((m, r) => m + r.dmg, 0), x.total, 1) && x.sample.length > 20 && x.sd > 0) && Math.abs(a.dps / b2.dps - 1) < 0.01, 'in part: between ' + [none, a, b2, full2].map((x) => x.dps.toFixed(0)));
    console.log('  Flask of Supreme Power for 0 / 49 / 51 / 100% of the fight: ' + [none, a, b2, full2].map((x) => x.dps.toFixed(0)).join(', '));
    ok(a.notes.some((n) => /Up for a part of the fight: Flask of Supreme Power \(49%\)/.test(n)), 'in part: the note');
    const v = await client.review({ record: flaskRec(0.49), character: chf(0.49), iterations: it });
    ok(near(v.dps, a.dps, 0.01 * a.dps) && near(v.curve.mean[120], v.dps * 120, 0.01 * v.dps * 120) && Object.keys(v.rates).every((k) => !a.byKey[k] || near(v.rates[k].dmg, a.byKey[k].dmg, 0.03 * a.total)) && v.curve.lo.every((q, i) => q <= v.curve.hi[i]), 'in part: the review goes along ' + v.dps);
    // the record is a sim fight with the log's buffs (flask on): a fully buffed fight's casts replayed nearly unbuffed would be about +9%
    // above the sim (v262; +7.5% with v233): 9 Life Taps instead of 17, the casts in their place are played although the mana is short
    const pv = await client.review({ record: { ...simRecord('demo_pact_succ_sb', 120, 7001, { buffs: C.simCharacter(chf(1)).buffs }).rec, ...(({ auras, bossDebuffs, used, weapon }) => ({ auras, bossDebuffs, used, weapon }))(flaskRec(0.49)) }, character: chf(0.49), iterations: 40 });
    ok(pv.replay.ok && pv.replay.cautions.some((n) => /count by their share/.test(n)) && pv.replay.sorted.length === 20 && pv.replay.noise && near(pv.replay.dps / pv.dps, 1, 0.08), 'in part: the replay goes along ' + pv.replay.reason + ' ' + pv.replay.dps + ' / ' + pv.dps);
    const many = log({ dur: 60, auras: { known: true, list: [au(17628, 0.2), au(23028, 0.6), au(17539, 0.8), au(21564, 0.5)] }, bossDebuffs: { known: true, list: [{ id: 11722, share: 0.5, mine: false, other: true }] } });
    const mc = C.makeCharacter({ buildKey: 'wrack_ds', race: 'orc', gearMode: 'preBis' }, C.guessCharacter(many)), prog = [], m1 = await client.simulate({ record: many, character: mc, iterations: 60 }, (p) => prog.push(p));
    ok(m1.buffsPartly.length === 5 && m1.buffsWeight > 0.2 && m1.buffsWeight < 0.8 && m1.byKey.curseOfElements && m1.byKey.curseOfElements.casts > 0.3 && m1.byKey.curseOfElements.casts < 1 && prog.every((p, i) => !i || p >= prog[i - 1]), 'in part: several, weighed ' + m1.buffsWeight + ' ' + JSON.stringify(m1.byKey.curseOfElements));
    const wi = await client.whatIf({ record: flaskRec(0.49), character: chf(0.49), iterations: 40 }), w1 = wi.rows.find((r) => r.id === 'part:c:flaskSupremePower');
    ok(w1 && near(w1.delta / (0.51 * (full2.dps - none.dps)), 1, 0.4) && w1.err > 0 && !wi.rows.some((r) => r.id === 'c:flaskSupremePower') && wi.notes.some((n) => /only a part/.test(n)), 'in part: what if ' + (w1 && w1.delta));
    for (const p of ['x', [null, 5], [{ kind: 'buff', key: '__proto__', share: 0.5 }], [{ kind: '__proto__', key: 'x', share: 0.5 }], [{ kind: 'buff', key: 'arcaneIntellect', share: 'x' }]]) { const q = await run('wrack_ds', { buffs: { buffs: [], consumables: [], debuffs: [], partly: p } }); ok(q.dps > 100 && q.buffsPartly.length === 0, 'odd part'); }
  }
  // the visitor's choice
  const c1 = C.guessCharacter(raid), c2 = C.makeCharacter({ buffMode: 'usual' }, c1), c3 = C.makeCharacter({ buffMode: 'log' }, c2), c4 = C.makeCharacter({ buffMode: 'log' });
  ok(c1.buffMode === 'log' && c2.buffMode === 'usual' && c3.buffMode === 'log' && c4.buffMode === 'usual', 'buff modes');
  ok(client.simKey(c1, 100) !== client.simKey(c2, 100) && client.simKey(c1, 100) === client.simKey(c3, 100) && client.simKey(c2, 100) === client.simKey(C.makeCharacter({}, C.guessCharacter(rec())), 100), 'the cache knows the buffs');
  ok(c3.notes.length === new Set(c3.notes).size && c1.notes.slice().sort().join() === c3.notes.slice().sort().join() && c2.notes.some((n) => /not those of the log/.test(n)) && !c2.notes.some((n) => /those of the log\.$/.test(n) && !/not those/.test(n)), 'notes follow the choice');
  ok(C.guessCharacter(rec()).notes.some((n) => /does not hold your buffs/.test(n)) && C.guessCharacter(rec()).buffMode === 'usual', 'no buffs in the log: usual, and a note');
}

// ---------- 7. the client: queue, cache, cancel ----------
{
  client.setWorkerFactory(() => new FakeWorker());
  started = 0; runsStarted = 0;
  const ch = C.makeCharacter({ buildKey: 'demo_pact_fire', race: 'orc' });
  const seen = [];
  const [a, b] = await Promise.all([client.simulate({ record: rec({ dur: 60 }), character: ch, iterations: 60 }, (p) => seen.push(p)), client.simulate({ record: rec({ dur: 60.04 }), character: ch, iterations: 60 })]);
  ok(a.dps === b.dps && runsStarted === 1 && started === 1, 'same character and length: one run');
  ok(seen.length >= 3 && seen[seen.length - 1] === 1 && seen.every((p, i) => i === 0 || p >= seen[i - 1]), 'progress');
  a.dps = 1; ok((await client.simulate({ record: rec({ dur: 60 }), character: ch, iterations: 60 })).dps === b.dps && runsStarted === 1, 'a changed result does not reach the cache');
  await client.simulate({ record: rec({ dur: 61 }), character: ch, iterations: 60 }); ok(runsStarted === 2 && started === 1, 'another length: another run, same worker');
  const pet = C.makeCharacter({ ...ch, pet: 'imp' }, ch); await client.simulate({ record: rec({ dur: 61 }), character: pet, iterations: 60 }); ok(runsStarted === 2, 'what the sim does not use does not count');
  // cancel: the running one and a waiting one; a run two callers wait for goes on for the other
  const c1 = new AbortController(), c2 = new AbortController(), c3 = new AbortController();
  const p1 = client.simulate({ record: rec({ dur: 900 }), character: ch, iterations: 2000, signal: c1.signal });
  const p2 = client.simulate({ record: rec({ dur: 901 }), character: ch, iterations: 2000, signal: c2.signal });
  const p3 = client.simulate({ record: rec({ dur: 30 }), character: ch, iterations: 30, signal: c3.signal });
  const p4 = client.simulate({ record: rec({ dur: 30 }), character: ch, iterations: 30 });
  setTimeout(() => { c2.abort(); c3.abort(); c1.abort(); }, 120);
  const t0 = performance.now(), res = await Promise.allSettled([p1, p2, p3, p4]);
  ok(res.slice(0, 3).every((r) => r.status === 'rejected' && r.reason.name === 'AbortError') && res[3].status === 'fulfilled' && performance.now() - t0 < 5000, 'cancel');
  const p5 = client.simulate({ record: rec({ dur: 902 }), character: ch, iterations: 2000 }), p6 = client.simulate({ record: rec({ dur: 903 }), character: ch, iterations: 2000 });
  setTimeout(() => client.cancelAll(), 80);
  ok((await Promise.allSettled([p5, p6])).every((r) => r.status === 'rejected'), 'cancelAll');
  ok((await client.simulate({ record: rec({ dur: 31 }), character: ch, iterations: 30 })).dps > 0, 'works after a cancel');
  for (const o of [{ record: rec({ game: 'classic' }), character: ch }, { record: rec(), character: null }, { record: null, character: ch }]) ok((await Promise.allSettled([client.simulate(o)]))[0].status === 'rejected', 'refused');
  ok((await client.readGear([{ id: 22267 }])).known === 1 && (await client.readGear(null)).ok === false, 'readGear');
  ok(client.simSeconds(99999) === 1800 && client.simSeconds(1) === 5 && client.simSeconds(123.456) === 123.5 && client.simSeconds('x') === 0, 'simSeconds');
  client.setWorkerFactory(() => { throw new Error('no workers here'); });
  const r = (await Promise.allSettled([client.simulate({ record: rec({ dur: 33 }), character: ch })]))[0];
  ok(r.status === 'rejected' && /from the web/.test(r.reason.message), 'no worker: a plain message');
  client.setWorkerFactory(() => new FakeWorker());
  ok((await client.simulate({ record: rec({ dur: 33 }), character: ch, iterations: 20 })).dps > 0, 'a failed run is not cached');
  // a file that does not load once: a new worker, the same job; when it never loads: a plain message after three tries
  {
    let made = 0;
    class Unloaded { postMessage(m) { setTimeout(() => this.onmessage && this.onmessage({ data: { type: 'unloaded', id: m.id, message: 'The sim could not be loaded: test' } }), 5); } terminate() {} }
    class Broken { postMessage() { setTimeout(() => this.onerror && this.onerror({ preventDefault() {} }), 5); } terminate() {} }
    client.setWorkerFactory(() => { made++; return made === 1 ? new Unloaded() : made === 2 ? new Broken() : new FakeWorker(); });
    const two = await Promise.all([client.simulate({ record: rec({ dur: 34 }), character: ch, iterations: 20 }), client.simulate({ record: rec({ dur: 35 }), character: ch, iterations: 20 })]);
    ok(made === 3 && two.every((x) => x.dps > 0), 'a file that did not load is tried again ' + made);
    made = 0;
    client.setWorkerFactory(() => { made++; return new Unloaded(); });
    const never = (await Promise.allSettled([client.simulate({ record: rec({ dur: 36 }), character: ch, iterations: 20 })]))[0];
    ok(made === 3 && never.status === 'rejected' && /could not be loaded/.test(never.reason.message), 'never loads: three tries, a plain message ' + made);
    const stop = new AbortController(), waiting = client.simulate({ record: rec({ dur: 37 }), character: ch, iterations: 20, signal: stop.signal });
    setTimeout(() => stop.abort(), 200);
    ok((await Promise.allSettled([waiting]))[0].reason.name === 'AbortError', 'cancelled while it waits for another try');
    client.setWorkerFactory(() => new FakeWorker());
    ok((await client.simulate({ record: rec({ dur: 36 }), character: ch, iterations: 20 })).dps > 0, 'and works again later');
  }
  // a raid: 15 bosses, 120-360 s
  const t1 = performance.now();
  await Promise.all(Array.from({ length: 15 }, (_, i) => client.simulate({ record: rec({ dur: 120 + 17 * i }), character: C.makeCharacter({ buildKey: 'wrack_ds', race: 'orc' }) })));
  console.log(`  15 bosses of 120-358 s, ${client.ITERATIONS} fights each: ${((performance.now() - t1) / 1000).toFixed(1)} s`);
}

// ---------- 8. review: curves, rates, the replay of the player's own casts; what if ----------
// A sim fight as a record, the way a perfect log of it would look.

function simRecord(buildKey, dur, i, o = {}) {
  const x = CTX.ctx.setup({ character: { buildKey, race: o.race || 'orc', gearMode: 'preBis', ...(o.buffs ? { buffs: o.buffs } : {}) }, dur, iterations: 1 });
  const r = RWL.simulateOnce(x.build, x.race, x.cfg, { stats: x.stats, table: x.table, seed: RWL.fightParams(x.cfg, i).seed, duration: dur, log: true });
  const raw = r.log.filter((e) => e.type === 'cast' && !CTX.ctx.NO_CAST.test(e.spell)), boss = { id: 9, inst: 1, name: 'x', boss: true };
  const cons = Object.fromEntries(RWL.activeConsumables(x.cfg).map((c) => [c.name, c.key])), casts = [], used = [], iv = (r.auras['dot:immolate'] || []).map(([start, end]) => ({ start, end }));
  const item = (key, t) => { const id = BUFF_MAP.find((b) => b.key === key).ids[0]; used.push({ id, name: 'x', t }); casts.push({ t, end: t, key: null, id, name: 'x', status: 'done', instant: true, channel: false, offGcd: true, missed: false, target: null }); };
  CTX.ctx.sampleOf(r.log, dur).forEach((c, n) => {
    const e = raw[n], end = e.t + (e.castTime || 0);
    if (/^item:/.test(e.spell)) { item(e.spell.slice(5), e.t); return; }
    const missed = r.log.some((q) => q.type === 'miss' && q.spell === e.spell && q.n == null && Math.abs(q.t - (e.channel ? e.t : end)) < 0.002);
    casts.push({ t: c.t, end: c.end, key: c.key, id: 1, name: c.key, status: 'done', instant: !e.castTime, channel: !!e.channel, offGcd: false, missed, target: c.key === 'lifeTap' ? null : boss, ...(end > dur ? { cut: true } : {}) });
  });
  const press = (key, t) => casts.push({ t, end: t, key, id: 1, name: key, status: 'done', instant: true, channel: false, offGcd: true, missed: false, target: null });
  for (const e of r.log) {
    if (e.type === 'racial') press({ orc: 'bloodFury', troll: 'berserking', gnome: 'eureka' }[x.race], e.t);
    if (e.type === 'buff' && e.spell === 'amplifyCurse') press('amplifyCurse', e.t);
    if (e.type === 'consumable') item(cons[e.spell], e.t);
    if (e.type === 'trinket') used.push({ id: 1, name: e.spell, t: e.t });
  }
  casts.sort((a, b) => a.t - b.t);
  const byKey = {};
  for (const k of Object.keys(r.bySpell)) { const b = r.bySpell[k]; byKey[CTX.ctx.pageKey(k)] = { casts: b.casts, hits: b.hits, crits: b.crits, ticks: b.ticks, tickCrits: b.tickCrits, misses: b.misses, dmg: b.dmg }; }
  return { rec: rec({ dur, casts, used, debuffs: iv.length ? [{ key: 'immolate', target: boss, intervals: iv }] : [], pets: x.build.pet ? [{ id: 5, kind: x.build.pet }] : [],
    combatant: { gear: [], talents: null, stats: {}, auras: x.build.sacrifice ? [{ id: { imp: 18789, succubus: 18791 }[x.build.sacrifice], name: '' }] : [] }, totals: { damage: r.total, own: r.total - r.petDmg, pet: r.petDmg, byKey } }), dps: r.dps, r, x };
}
{
  client.setWorkerFactory(() => new FakeWorker());
  const D = 180, N = QUICK ? 5 : 14, IT = QUICK ? 12 : 20;
  const chOf = (buildKey, o = {}) => C.makeCharacter({ buildKey, race: 'orc', gearMode: 'preBis', ...o });
  for (const b of C.BUILDS) {
    // the replay adds nothing, loses nothing, and gives the sim's average
    const t0 = performance.now(), full = await client.review({ record: simRecord(b.key, D, 7000).rec, character: chOf(b.key) }), ms = performance.now() - t0;
    const sim = await client.simulate({ record: rec({ dur: D }), character: chOf(b.key), iterations: 200 });
    ok(near(full.dps, sim.dps, 1e-6) && full.iterations === 200 && full.step === 1, `${b.key}: the review plays the sim's own fights`);
    const c = full.curve, last = D;
    ok(c.mean.length === D + 1 && c.lo.length === D + 1 && c.hi.length === D + 1 && full.mana.mean.length === D + 1, `${b.key}: a point each second`);
    ok(['mean', 'lo', 'hi'].every((k) => c[k].every((v, i, a) => Number.isFinite(v) && (i === 0 || v >= a[i - 1] - 1e-6))) && c.lo.every((v, i) => v <= c.hi[i]) && c.lo[last] < c.mean[last] && c.mean[last] < c.hi[last], `${b.key}: the curves only rise`);
    ok(near(c.mean[last] / (full.dps * D), 1, 1e-9), `${b.key}: the curve ends at DPS times length (${c.mean[last]} / ${full.dps * D})`);
    ok(near(c.lo[last] / D, sim.sorted[20], 2) && near(c.hi[last] / D, sim.sorted[179], 2), `${b.key}: 10th and 90th percentile`);
    ok(full.mana.mean.every((v) => v >= 0 && v <= full.mana.max + 1) && full.mana.mean[0] > 0.8 * full.mana.max && Math.min(...full.mana.mean) < 0.7 * full.mana.max, `${b.key}: mana`);
    const R = full.rates;
    ok(Object.values(R).every((r) => Object.values(r).every((v) => Number.isFinite(v) && v >= 0) && r.critPct <= 100 && r.missPct <= 100 && r.crits <= r.hits && r.tickCrits <= r.ticks), `${b.key}: rates are numbers`);
    ok(Object.keys(R).every((k) => !sim.byKey[k] || (near(R[k].casts, sim.byKey[k].casts, 1e-6) && near(R[k].dmg, sim.byKey[k].dmg, 1e-3))), `${b.key}: rates = the sim's rows`);
    ok(Object.keys(R).every((k) => near(R[k].avgHit * R[k].hits + R[k].avgTick * R[k].ticks, R[k].dmg, 0.01 * R[k].dmg + 30)), `${b.key}: hits and ticks give the damage ${Object.keys(R).filter((k) => !near(R[k].avgHit * R[k].hits + R[k].avgTick * R[k].ticks, R[k].dmg, 0.01 * R[k].dmg + 30))}`);
    ok(R.corruption.critPct === R.corruption.tickCritPct && R.corruption.missPct > 0.5 && R.corruption.missPct < 18 && R.corruption.avgHit === 0 && R.corruption.castSeconds >= 1 && R.lifeTap.castSeconds >= 1, `${b.key}: Corruption ${JSON.stringify(R.corruption)}`);
    const tot = Object.keys(R).reduce((s, k) => s + (['petMelee', 'firebolt', 'lashOfPain', 'demonicBrand', 'lifeTap'].includes(k) ? 0 : R[k].casts * R[k].castSeconds), 0) + R.lifeTap.casts * R.lifeTap.castSeconds;
    ok(near(tot, sim.busy, 3), `${b.key}: the seconds of the casts are the busy time (${tot.toFixed(1)} / ${sim.busy.toFixed(1)})`);
    ok(full.execute.pct === 35 && near(0.65 * full.execute.dpsBefore + 0.35 * full.execute.dpsAfter, full.dps, 0.01), `${b.key}: before and below the execute line`);
    const cd = full.cooldowns;
    ok(cd.bloodFury && cd.bloodFury.uses >= 1 && cd.bloodFury.uses <= 2 && cd.bloodFury.first < 70 && cd.majorSpellblasting && cd.majorSpellblasting.name === 'Major Spellblasting Potion' && cd.demonicRune, `${b.key}: cooldowns ${Object.keys(cd)}`);
    ok(/destro/.test(b.key) ? cd.conflagrate.uses > 8 && cd.shadowburn.uses > 5 : !cd.conflagrate, `${b.key}: Conflagrate`);
    ok(Object.values(full.procs).every((p) => p.used <= p.gained && p.gained > 0) && (b.talents.nightfall ? full.procs.shadowTrance.gained > 2 && full.procs.shadowTrance.used > 0.6 * full.procs.shadowTrance.gained : !full.procs.shadowTrance) && (!b.talents.decimation || full.procs.decimation.gained > 1), `${b.key}: procs ${JSON.stringify(full.procs)}`);

    let own = 0, play = 0, worst = 0;
    for (let i = 0; i < N; i++) {
      const s = simRecord(b.key, D, 7000 + i), q = (await client.review({ record: s.rec, character: chOf(b.key), iterations: IT })).replay;
      ok(q.ok && q.skipped < 1 && q.moved < 1 && q.reason === '' && q.sorted.length === IT, `${b.key}: replay ${i}: ${q.reason} skipped ${q.skipped} moved ${q.moved}`);
      own += s.dps / N; play += q.dps / N; worst = Math.max(worst, Math.abs(q.dps / sim.dps - 1));
      if (i === 0) {
        const n = {};
        for (const a of client.replayInput(s.rec).casts) if (!(a[3] === 'miss' && !['direct'].includes(RWL.SPELLS[a[2]].kind))) n[a[2]] = (n[a[2]] || 0) + 1;
        const extra = Object.keys(q.byKey).filter((k) => RWL.SPELLS[k] && q.byKey[k].casts > (n[k] || 0) + 1e-9), lost = Object.keys(n).filter((k) => q.byKey[k] && q.byKey[k].casts < n[k] - 1.5 && k !== 'searingPain');
        ok(!extra.length && !lost.length, `${b.key}: the replay casts what the player cast, nothing else: ${extra} ${lost}`);
      }
    }
    console.log(`  ${b.key.padEnd(18)} sim ${sim.dps.toFixed(0)}, ${N} fights ${own.toFixed(0)}, their casts replayed ${play.toFixed(0)} (${(100 * (play / own - 1)).toFixed(2)}% / ${(100 * (play / sim.dps - 1)).toFixed(2)}%, one list at most ${(100 * worst).toFixed(1)}% off), review ${(ms / 1000).toFixed(1)} s`);
    ok(near(play / sim.dps, 1, QUICK ? 0.04 : 0.02), `${b.key}: the replay of the sim's casts is the sim`);

    // a hole of 20 s, only the filler out, stopped casts out
    const s = simRecord(b.key, D, 7003), whole = (await client.review({ record: s.rec, character: chOf(b.key), iterations: 60 })).replay;
    const cut = async (f) => (await client.review({ record: { ...s.rec, casts: s.rec.casts.map(f).filter(Boolean) }, character: chOf(b.key), iterations: 60 })).replay;
    const hole = await cut((q) => (q.t >= 80 && q.t < 100 ? null : q));
    const lost = (whole.dps - hole.dps) / whole.dps / (20 / D);
    ok(hole.ok && lost > 0.35 && lost < 1.5 && hole.casts < whole.casts, `${b.key}: a 20 s hole loses ${lost.toFixed(2)} of 20 s of damage`);
    const filler = { wrack_ds: 'wrack', demo_pact_succ_sb: 'shadowBolt', demo_pact_fire: 'searingPain' }[b.key] || 'incinerate';
    if (filler !== 'wrack' && filler !== 'searingPain') {
      let out = 0;
      const none = await cut((q) => (q.key === filler && q.t >= 60 && q.t < 100 ? (out++, null) : q)), each = (whole.dps - none.dps) * D / out;
      ok(out > 5 && near(each / R[filler].perCast, 1, 0.3), `${b.key}: each ${filler} left out costs ${each.toFixed(0)} (the sim's ${R[filler].perCast.toFixed(0)})`);
    }
    const few = await cut((q) => (q.t < 6 ? q : null));
    ok(few.ok && few.dps < 0.45 * whole.dps && Object.keys(few.byKey).every((k) => k !== 'lifeTap' || few.byKey[k].casts < 3), `${b.key}: the first 6 s alone: the sim does not play on (${few.dps})`);
    const stopped = await cut((q) => (q.t >= 80 && q.t < 100 && !q.offGcd ? { ...q, status: 'stopped' } : q));
    ok(near(stopped.dps / hole.dps, 1, 0.02), `${b.key}: stopped casts: their time stays empty`);
  }

  // luck and play of the sim itself; the weakest 10 s
  {
    const s = simRecord('demo_pact_succ_sb', 120, 7050), cs = chOf('demo_pact_succ_sb'), v = await client.review({ record: s.rec, character: cs }), nz = v.replay.noise, c = v.curve;
    ok(nz && nz.n >= 12 && nz.luckSd > 8 && nz.luckSd < 120 && nz.playSd > 0 && nz.playSd < 60 && Number.isFinite(nz.playMean) && Math.abs(nz.playMean) < 40, 'noise ' + JSON.stringify(nz));
    ok(c.windowLo.length === 121 && c.windowMean.length === 121 && c.windowSeconds === 10 && c.windowLo.every((q, i) => q >= 0 && q <= c.windowMean[i] + 1e-6) && near(c.windowMean[60], c.mean[60] - c.mean[50], 1e-6) && near(c.windowMean[7], c.mean[7], 1e-6) && c.windowLo[60] > 0.5 * c.windowMean[60], 'the weakest 10 s');
    ok(!(await client.review({ record: { ...s.rec, casts: s.rec.casts.slice(0, 2) }, character: cs, iterations: 20 })).replay.noise, 'no replay, no noise');

    // a demon that stands still is play, not luck
    const go = async (more) => (await client.review({ record: { ...s.rec, ...more }, character: cs, iterations: 60 })).replay, all = await go({ petHits: { first: 1, last: 119, gaps: [] } });
    const still = await go({ petHits: { first: 1, last: 119, gaps: [{ from: 30, to: 70 }] } });
    ok(all.petAway === 0 && near(all.demonDps, all.petDmg / 120, 1e-9) && all.demonDps > 100 && still.petAway === 40 && near(still.demonDps, all.demonDps * 80 / 120, 1e-6) && near(all.dps - still.dps, all.demonDps / 3, 1e-6) && near(still.byKey.lashOfPain.dmg, all.byKey.lashOfPain.dmg * 2 / 3, 1e-6) && still.notes.some((n) => /did nothing for 40 s/.test(n)), 'a demon away for 40 s: ' + all.dps + ' ' + still.dps);
    ok((await go({ petHits: { first: 1, last: 119, gaps: [{ from: 30, to: 35.9 }] } })).petAway === 0, 'less than 6 s is nothing');
    ok(near((await go({ petHits: { first: 20, last: 100, gaps: [] } })).petAway, 40, 1e-6) && near((await go({ petHits: { first: 20, last: 100, gaps: [{ from: 0, to: 20 }, { from: 100, to: 120 }] } })).petAway, 40, 1e-6), 'late and gone early, counted once');
    const died = await go({ deaths: [{ t: 60, until: 100 }], petHits: { first: 1, last: 119, gaps: [{ from: 50, to: 110 }] } });
    ok(near(died.petAway, 20, 1e-6) && near(died.demonDps, all.demonDps / 2, 1e-6), 'dead: no fault of the demon, but no damage either');
    const own = simRecord('demo_pact_fire', 120, 7051), oh = (await client.review({ record: own.rec, character: chOf('demo_pact_fire'), iterations: 10 })).replay;
    ok(oh.ok && oh.petAway === 0, 'no demon times known: it fights on');
  }
  // the demon is missing
  {
    const full = C.BUILDS.find((b) => b.key === 'demo_pact_succ_sb'), tree = (t) => Object.keys(t).map((k) => ({ id: 1, rank: t[k], nodeID: C.TALENTS.get(k).wid }));
    const x = CTX.ctx.setup({ character: { buildKey: full.key, race: 'orc', gearMode: 'preBis', talents: full.talents, pet: null, sacrifice: null }, dur: 120, iterations: 1 });
    ok(!x.build.pet && !x.build.sacrifice, 'the fight without a demon');
    const r0 = RWL.simulateOnce(x.build, x.race, x.cfg, { stats: x.stats, table: x.table, seed: 5, duration: 120, log: true }), lg = CTX.ctx.logOf(r0, x);
    const boss = { id: 9, inst: 1, name: 'x', boss: true };
    const make = (o = {}, build = full) => rec({ dur: 120, casts: lg.casts.map(([t, end, key, st]) => ({ t, end, key, id: 1, name: key, status: 'done', instant: t === end, channel: false, offGcd: false, missed: st === 'miss', target: key === 'lifeTap' ? null : boss })).concat(lg.racial.map((t) => ({ t, end: t, key: 'bloodFury', status: 'done', offGcd: true, target: null })), Object.entries(lg.items).flatMap(([k, l]) => l.map((t) => ({ t, end: t, key: null, id: BUFF_MAP.find((b) => b.key === k).ids[0], name: '', status: 'done', instant: true, offGcd: true, target: null })))),
      used: lg.used.map((u) => ({ id: 1, ...u })),
      dmg: [{ t: 1, key: 'shadowBolt', amount: r0.total, pet: null, hit: 'hit', target: boss }], totals: { damage: r0.total, own: r0.total, pet: 0, byKey: { shadowBolt: { casts: 40, dmg: r0.total } } }, petHits: { first: null, last: null, gaps: [] },
      auras: { known: true, at: 'pull', list: [] }, combatant: { gear: [], talents: tree(build.talents), auras: [], stats: {} }, ...o });
    const g = C.guessCharacter(make());
    ok(g.demonMissing === true && g.pet === 'succubus' && g.sure.talents && C.simCharacter(g).demonMissing === true && client.simKey(g, 100) !== client.simKey({ ...g, demonMissing: false }, 100), 'forgotten: the demon of the build stays');
    const use = (o) => C.makeCharacter({ race: 'orc', gearMode: 'preBis', buffMode: 'usual', ...o }, g), sim = await client.simulate({ record: make(), character: use() }), kept = await client.simulate({ record: rec({ dur: 120 }), character: chOf(full.key) });
    ok(sim.demonMissing === true && near(sim.dps, kept.dps, 1e-6) && sim.petDmg > 0 && sim.notes.some((n) => /No demon of yours/.test(n)) && !kept.demonMissing, 'forgotten: the sim ' + sim.dps + ' ' + kept.dps);
    const mean0 = Array.from({ length: 60 }, (_, i) => RWL.simulateOnce(x.build, x.race, x.cfg, { stats: x.stats, table: x.table, seed: RWL.fightParams(x.cfg, i).seed, duration: 120 }).dps).reduce((n, v) => n + v / 60, 0);
    const v = await client.review({ record: make(), character: use() }), q = v.replay;
    ok(q.ok && q.demonDps === 0 && q.byKey.lashOfPain === undefined && q.dps < 0.85 * sim.dps && near(q.dps / mean0, 1, 0.05) && q.notes.some((n) => /no demon out/.test(n)) && q.noise && q.noise.luckSd > 5, 'forgotten: the replay has none: ' + q.reason + ' ' + q.dps + ' / ' + mean0);
    ok(C.makeCharacter({ buildKey: 'wrack_ds' }, g).demonMissing === false && C.makeCharacter({ pet: 'imp' }, g).demonMissing === false, 'another choice ends it');
    const not = (label, o, more) => { const c = C.guessCharacter(make(o), more); ok(c.demonMissing === false && !C.simCharacter(c).demonMissing, 'not forgotten: ' + label); };
    const aura = (id, name = '') => ({ auras: { known: true, at: 'pull', list: [{ id, name, share: 1, atPull: true, stacks: 1 }] } });
    not('a sacrifice', aura(18789, 'Burning Wish')); not('an aura of a demon', aura(412732, 'Demonic Knowledge')); not('by its name', aura(1, 'Master Demonologist'));
    not('buffs not known', { auras: { known: false, at: null, list: [] } }); not('talents not known', { combatant: { gear: [], talents: null, auras: [], stats: {} } }); not('a short fight', { dur: 12 });
    not('a demon of the log without events', { pets: [{ id: 5, kind: 'succubus' }] });
    not('its casts are there', { petHits: { first: 3, last: 9, gaps: [] } }); not('its damage is there', { dmg: [{ t: 1, key: 'petMelee', amount: 5, pet: 5 }] }); not('no damage at all', { dmg: [] });
    const other = { ...make(), uid: 'o', totals: { damage: 10, own: 5, pet: 5, byKey: {} } };
    ok(C.guessCharacter(make({ pets: [{ id: 5, kind: 'succubus' }] }), { records: [other] }).demonMissing === true, 'forgotten: its damage is in the other fights of the log');
    for (const b of C.BUILDS.filter((y) => !y.pet)) ok(C.guessCharacter(make({}, b)).demonMissing === false, b.key + ' needs no demon');
  }
  // Amplify Curse
  {
    const cs = chOf('wrack_ds'), s = simRecord('wrack_ds', 60, 7200), plain = s.rec.casts.filter((c) => c.key !== 'amplifyCurse');
    ok(plain.length === s.rec.casts.length - 1, 'one Amplify Curse in this fight');
    const agony = async (o) => { const q = (await client.review({ record: { ...s.rec, casts: plain, ...o }, character: cs, iterations: 40 })).replay; return q.byKey.baneOfAgony.dmg; };
    const first = plain.find((c) => c.key === 'baneOfAgony').t, buff = (start, end) => ({ buffs: [{ key: 'amplifyCurse', id: 18288, name: '', intervals: [{ start, end }] }] }), press = (t) => ({ casts: [...plain, { t, end: t, key: 'amplifyCurse', status: 'done', offGcd: true, target: null }] });
    const none = await agony({}), atOnce = await agony(buff(first, first));
    ok(atOnce > 1.1 * none && near(await agony(press(first)), atOnce, 1e-9), 'Amplify Curse used up at once counts: ' + none + ' ' + atOnce);
    for (const [label, o] of [['buff up at the pull', buff(0, first)], ['buff gone at the pull', buff(0, 0)], ['pressed before the pull', press(-2.5)], ['pressed at 0:00', press(0)], ['both', { ...press(-1), ...buff(0, 0) }]]) ok(near(await agony(o), atOnce, 1e-9), 'Amplify Curse ' + label);
    ok(client.replayInput({ ...s.rec, casts: [...plain, { t: 185, end: 185, key: 'amplifyCurse', status: 'done', offGcd: true }], ...buff(0, 2) }).amplifyCurse.join() === '0,185', 'one before the first cast line, one later');
  }
  // several bosses, adds only, potions and trinkets, unknown mana
  {
    const key = 'destro_incin_ds', cs = chOf(key), s = simRecord(key, 120, 7060), go = async (o, it = 30) => client.review({ record: { ...s.rec, ...o }, character: cs, iterations: it });
    const on = (f) => s.rec.casts.map((c, i) => (c.target ? { ...c, target: f(c, i) } : c)), two = (i) => ({ id: i ? 10 : 9, inst: 1, name: 'y', boss: true }), whole = (await go({})).replay;
    const half = await go({ casts: on((c, i) => two(i % 2)), bosses: [{ id: 9 }, { id: 10 }] });
    // since the raid round: casts on another enemy keep their time but deal nothing; refused only below 40% on the main target
    ok(half.replay.ok && half.replay.left && half.replay.left.casts > 0 && half.replay.dps < 0.8 * whole.dps && half.curve.mean[120] > 0 && half.dps > 0, 'two bosses 50/50: played on the main boss alone ' + half.replay.reason + ' ' + half.replay.dps + ' / ' + whole.dps);
    const third = await go({ casts: on((c, i) => ({ id: 9 + (i % 3), inst: 1, name: 'z', boss: true })), bosses: [{ id: 9 }, { id: 10 }, { id: 11 }] });
    ok(!third.replay.ok && /on other enemies/.test(third.replay.reason) && third.replay.noise === null && third.curve.mean[120] > 0 && third.dps > 0, 'three bosses, a third each: no replay, the rest is there ' + third.replay.reason);
    const few = (await go({ casts: on((c, i) => two(i % 25 === 0 ? 1 : 0)) })).replay;
    ok(few.ok || /other enemies|could not be played/.test(few.reason), 'a few casts on a second boss: ' + few.reason);
    const add = (n) => ({ id: 20, inst: n, name: 'add', boss: false }), many = await go({ casts: on((c, i) => add(i % 5)), bosses: [] });
    ok(!many.replay.ok && /on other enemies/.test(many.replay.reason) && many.replay.demonDps === null, 'adds only: no replay');
    const one = (await go({ casts: on(() => add(1)), debuffs: s.rec.debuffs.map((d) => ({ ...d, target: add(1) })), bosses: [] })).replay;
    ok(one.ok && near(one.dps, whole.dps, 1e-9), 'one add all the time: like one boss');
    const apart = (await go({ casts: on((c) => (c.key === 'corruption' ? add(2) : { id: 9, inst: 1, name: 'x', boss: true })) })).replay;
    ok(apart.ok ? apart.skipped > 0 && apart.dps < whole.dps : /other enemies|could not be played/.test(apart.reason), 'one DoT on an add: counted ' + apart.reason);
    const noMana = (await go({ mana: [], casts: s.rec.casts.map((c) => ({ ...c, mana: null })) })).replay;
    ok(noMana.ok && near(noMana.dps, whole.dps, 1e-9), 'unknown mana changes nothing in the replay');
    // the potion and the trinket count at the player's times
    const pot = BUFF_MAP.find((b) => b.key === 'majorSpellblasting').ids[0], isPot = (c) => c.id === pot, potAt = (t) => go({ casts: s.rec.casts.filter((c) => !isPot(c)).concat(t === null ? [] : [{ t, end: t, key: null, id: pot, name: '', status: 'done', instant: true, offGcd: true, target: null }]), used: s.rec.used.filter((u) => u.id !== pot) }, 60).then((v) => v.replay.dps);
    const [none, early, end] = [await potAt(null), await potAt(5), await potAt(119.5)];
    ok(early > none + 2 && end < early - 2 && near(end, none, 2), 'potion: none ' + none + ', early ' + early + ', at the end ' + end);
    const fx = RWL.equippedTrinkets(s.x.cfg).find((w) => w.fx.use && w.fx.use.kind !== 'mana');
    if (fx) {
      const trk = (t) => go({ used: s.rec.used.filter((u) => u.name !== fx.fx.name).concat(t === null ? [] : [{ id: 1, name: fx.fx.name, t }]) }, 60).then((v) => v.replay.dps), [n, e, l] = [await trk(null), await trk(5), await trk(119.8)];
      ok(e > n + 0.5 && l < e, 'trinket: none ' + n + ', early ' + e + ', at the end ' + l);
      ok((await go({ used: s.rec.used.map((u) => (u.name === fx.fx.name ? { ...u, t: -4 } : u)) })).replay.ok, 'a trinket used just before the pull');
    } else console.log('  no trinket with a use in this gear');
  }

  // what makes the replay refuse
  const s = simRecord('destro_incin_succ', 60, 7100), ch = chOf('destro_incin_succ');
  const go = async (r, c = ch) => (await client.review({ record: r, character: c, iterations: 10 })).replay;
  const refused = async (label, r, re, c) => { const q = await go(r, c); ok(!q.ok && re.test(q.reason) && q.dps === null && q.sorted.length === 0 && Object.keys(q.byKey).length === 0, `${label}: ${q.ok} "${q.reason}"`); };
  ok((await go(s.rec)).ok, 'the short fight is played');
  await refused('no casts', { ...s.rec, noCasts: true, casts: [] }, /no casts of yours/);
  await refused('only stopped', { ...s.rec, casts: s.rec.casts.map((c) => ({ ...c, status: 'stopped' })) }, /Too few casts/);
  await refused('no demon', { ...s.rec, totals: { ...s.rec.totals, pet: 0, byKey: {} } }, /no demon did damage/);
  await refused('another demon', { ...s.rec, pets: [{ id: 5, kind: 'imp' }], totals: { ...s.rec.totals, byKey: by({ firebolt: [9, 900] }).byKey } }, /You had the Imp out, the sim has the Succubus/);
  await refused('demon against none', s.rec, /plays without a demon/, chOf('destro_incin_ds'));
  await refused('another build', s.rec, /talents that the sim's character does not have/, chOf('demo_pact_succ_sb'));
  // a third of the casts on another enemy: played on the main one; but an Immolate moved away leaves a Conflagrate without one there
  await refused('two targets, Immolates moved too', { ...s.rec, casts: s.rec.casts.map((c, i) => (c.target && i % 3 === 0 ? { ...c, target: { id: 10, inst: 1 } } : c)) }, /Conflagrate without Immolate/);
  {
    const moved = s.rec.casts.map((c, i) => (c.target && i % 3 === 0 && c.key !== 'immolate' && c.key !== 'conflagrate' ? { ...c, target: { id: 10, inst: 1 } } : c)), q = await go({ ...s.rec, casts: moved });
    ok(q.ok && q.left.casts === moved.filter((c) => c.target && c.target.id === 10).length && q.left.seconds > 0, 'two targets, a third elsewhere: played ' + q.reason + ' ' + JSON.stringify(q.left));
  }
  await refused('three targets', { ...s.rec, casts: s.rec.casts.map((c, i) => (c.target ? { ...c, target: { id: 9 + (i % 3), inst: 1 } } : c)) }, /on other enemies/);
  await refused('sacrifice', { ...s.rec, combatant: { gear: [], talents: null, stats: {}, auras: [{ id: 18789, name: 'Burning Wish' }] } }, /sacrificed the Imp/);
  await refused('Conflagrate without Immolate', { ...s.rec, casts: s.rec.casts.filter((c) => c.key !== 'immolate') }, /Conflagrate without Immolate/);
  ok((await go({ ...s.rec, casts: s.rec.casts.filter((c) => c.key !== 'immolate' && c.key !== 'conflagrate') })).ok, 'neither of them: played');
  const add = await go({ ...s.rec, casts: s.rec.casts.map((c) => (c.key === 'corruption' && c.t > 20 ? { ...c, target: { id: 10, inst: 1 } } : c)) });
  ok(add.skipped >= 1, 'a DoT on an add is left out and counted: ' + add.skipped);
  const tight = await go({ ...s.rec, casts: s.rec.casts.map((c) => ({ ...c, t: c.t * 0.97, end: c.end * 0.97 })) });
  ok(tight.ok && tight.moved === 0 && tight.castSpeed < 0.98 && tight.cautions.length === tight.notes.filter((n) => /No use of|haste/.test(n)).length, `3% faster than the sim: nothing is moved (${tight.reason} ${tight.moved} ${tight.castSpeed})`);
  const calm = simRecord('demo_pact_succ_sb', 60, 7100).rec, slow = await go({ ...calm, dur: 90, casts: calm.casts.map((c) => ({ ...c, t: c.t * 1.5, end: c.end * 1.5 })) }, chOf('demo_pact_succ_sb'));
  ok(slow.ok && slow.moved === 0 && slow.cautions.some((n) => /longer than the sim/.test(n)), 'slower than the sim: gaps stay gaps');
  const pre = await go({ ...s.rec, casts: [{ t: -1.2, end: 0.4, key: 'incinerate', status: 'done', target: null }, { t: -30, end: -29, key: 'shadowBolt', status: 'done' }, ...s.rec.casts.map((c) => ({ ...c, t: c.t + 0.4, end: c.end + 0.4 }))] });
  ok(pre.ok && pre.byKey.incinerate.casts === (await go(s.rec)).byKey.incinerate.casts + 1 - (s.rec.casts.some((c) => c.key === 'incinerate' && c.t + 0.4 >= 60) ? 1 : 0), 'a cast begun before the pull counts');
  const away = await go({ ...s.rec, petHits: { gaps: [{ from: 10, to: 30 }] } });
  ok(!away.cautions.some((n) => /demon/.test(n)) && away.ok && away.petAway === 20 && away.notes.some((n) => /did nothing for 20 s/.test(n)), 'a demon that was away: a note');
  const trinket = Object.values(s.x.cfg.gearBuilder.slots).map((e) => RWL.TRINKET_FX[e.id]).find((f) => f && f.use && f.use.kind !== 'mana');
  if (trinket) ok((await go({ ...s.rec, used: [] })).notes.some((n) => n.includes(trinket.name)), 'a trinket that was not used: a note');
  const shut = await go({ ...s.rec, debuffsRebuilt: true });
  ok(shut.ok && shut.cautions.some((n) => /Immolate was used up/.test(n)) && !(await go(s.rec)).cautions.length, 'cautions: a guessed Immolate; none in a plain replay ' + (await go(s.rec)).cautions);
  ok((await go({ ...s.rec, used: [] })).cautions.some((n) => /No use of/.test(n)) || !trinket, 'cautions: a trinket');
  const bare = await go({ ...s.rec, used: [], casts: s.rec.casts.filter((c) => !c.offGcd) });
  ok(bare.ok && bare.dps < (await go(s.rec)).dps, 'no racial, potion or trinket in the log: none in the replay');

  // odd input, straight to the worker and through the client
  const w = (job, type = 'review') => call({ type, id: 8, job: { character: { buildKey: 'wrack_ds' }, dur: 30, iterations: 4, ...job } });
  for (const log of [undefined, null, 5, 'x', {}, { casts: 'x' }, { casts: [null, 5, {}, ['a', 'b', 'c'], [NaN, 1, 'wrack'], [1, 2, '__proto__'], [1, 2, 'constructor'], [1, 2, {}], [1e9, 2, 'wrack']] }, { reason: 'no' }]) {
    const m = await w({ log }); ok(m.type === 'done' && m.sim.replay.ok === false && m.sim.replay.reason.length > 1 && m.sim.curve.mean.length === 31, 'odd log ' + JSON.stringify(log) + ' ' + (m.message || m.sim.replay.reason));
  }
  const odd = await w({ log: { casts: [[0, 0, 'corruption'], [0, 0, 'corruption', 5], [0, 99, 'wrack', {}], [0.5, 0.2, 'shadowBolt'], [9, 8, 'lifeTap'], [29.999, 40, 'shadowBolt'], ['1', null, 'wrack']], racial: 'x', powerInfusion: [null, 'y', 1e9], items: { demonicRune: [1, 2, 3], __proto__: 5, x: [1] }, used: [null, 5, { name: {}, t: 'x' }], elsewhere: 'x', petAway: {}, pet: 5, sacrifice: {} } });
  ok(odd.type === 'done' && Object.values(odd.sim.replay.byKey).every((r) => Number.isFinite(r.dmg)), 'odd casts ' + JSON.stringify(odd.message || odd.sim.replay.reason));
  for (const r of [null, undefined, 5, {}, rec(), { casts: 'x' }, { casts: [null, { status: 'done', key: 'wrack', t: 'x' }, { status: 'done', key: '__proto__', t: 1 }], buffs: [null, { key: 'bloodFury', intervals: 'x' }], dmg: [null, 5], debuffs: [{ key: 'immolate', intervals: [null] }], totals: 5, used: [null], petHits: 5 }, { casts: [{ status: 'done', key: 'wrack', t: 1, end: 'x', target: 5 }], totals: { byKey: { petMelee: null } } }]) {
    const x = client.replayInput(r); ok(Array.isArray(x.casts) && typeof x.reason === 'string' && x.casts.every((c) => c.length === 4 && Number.isFinite(c[0]) && Number.isFinite(c[1])), 'odd record');
  }
  const tricky = simRecord('wrack_ds', 60, 7200), w2 = startWorker(), before = JSON.stringify(w2.ctx.WL.SPELLS), acts = Object.keys(w2.ctx.WL.ACTIONS).length;
  const num2 = (b) => w2.ctx.WL.simulate(w2.ctx.WL.BUILDS.find((x) => x.key === b), 'orc', w2.ctx.WL.applyPageDefaults(JSON.parse(JSON.stringify(w2.ctx.WL.DEFAULT_CONFIG))), { iterations: 30, log: false }).dps, n0 = num2('wrack_ds');
  await new Promise((done) => { w2.on((m) => { if (m.type !== 'progress') done(); }); w2.send({ type: 'review', id: 1, job: { character: { buildKey: 'wrack_ds', race: 'orc' }, dur: 60, iterations: 10, log: client.replayInput(tricky.rec) } }); });
  ok(JSON.stringify(w2.ctx.WL.SPELLS) === before && Object.keys(w2.ctx.WL.ACTIONS).length === acts && num2('wrack_ds') === n0, 'a replay leaves the sim as it was');
  ok(JSON.stringify([...RWL.TIMELINE_SPELLS].sort()) === JSON.stringify(client.SPELL_KEYS ? [...client.SPELL_KEYS].sort() : []), 'the list of spells is the sim\'s');

  // the client: cached by character, length and casts; cancel
  const r0 = simRecord('wrack_ds', 45, 7300).rec, cw = chOf('wrack_ds'), seen = [];
  const [v1, v2] = await Promise.all([client.review({ record: r0, character: cw, iterations: 20 }, (p) => seen.push(p)), client.review({ record: { ...r0 }, character: cw, iterations: 20 })]);
  ok(JSON.stringify(v1) === JSON.stringify(v2) && seen.length > 2 && seen[seen.length - 1] === 1 && seen.every((p, i) => i === 0 || p >= seen[i - 1]), 'review: progress, one run for the same fight');
  v1.curve.mean[0] = -1; ok((await client.review({ record: r0, character: cw, iterations: 20 })).curve.mean[0] !== -1, 'a changed review does not reach the cache');
  ok((await client.review({ record: { ...r0, casts: r0.casts.slice(0, 20) }, character: cw, iterations: 20 })).replay.dps < v2.replay.dps, 'other casts: another review');
  const a1 = new AbortController(), a2 = new AbortController(), t1 = performance.now();
  const p1 = client.review({ record: { ...r0, dur: 900 }, character: cw, iterations: 500, signal: a1.signal }), p2 = client.whatIf({ record: { ...r0, dur: 901 }, character: cw, signal: a2.signal });
  setTimeout(() => { a1.abort(); setTimeout(() => a2.abort(), 400); }, 200);
  const res = await Promise.allSettled([p1, p2]);
  ok(res.every((x) => x.status === 'rejected' && x.reason.name === 'AbortError') && performance.now() - t1 < 6000, 'review and what if can be cancelled');
  ok((await client.simulate({ record: rec({ dur: 32 }), character: cw, iterations: 10 })).dps > 0, 'works after it');
  for (const f of [client.review, client.whatIf]) for (const o of [undefined, {}, { record: rec({ game: 'classic' }), character: cw }, { record: rec(), character: null }]) ok((await Promise.allSettled([f(o)]))[0].status === 'rejected', 'refused');

  // what if: nothing usual is there but Arcane Intellect
  const logRec = rec({ dur: 120, auras: { known: true, at: 'pull', list: [{ id: 23028, name: '', share: 1, atPull: true, stacks: 1 }] }, bossDebuffs: { known: true, list: [] }, used: [], weapon: { temporaryEnchant: null, permanentEnchant: null } });
  const cb = { ...C.makeCharacter({ buildKey: 'demo_pact_succ_sb', race: 'none', buffMode: 'log' }, C.guessCharacter(logRec)) }, prog = [];
  const t2 = performance.now(), q = await client.whatIf({ record: logRec, character: cb, ...(QUICK ? { iterations: 30 } : {}) }, (p) => prog.push(p)), secs = (performance.now() - t2) / 1000;
  const row = (id) => q.rows.find((x) => x.id === id) || {};
  ok(q.rows.every((x) => Number.isFinite(x.delta) && Number.isFinite(x.err) && x.err >= 0 && typeof x.note === 'string' && x.title && ['buffs', 'raid', 'stats', 'builds', 'race'].includes(x.group)) && new Set(q.rows.map((x) => x.group + x.id)).size === q.rows.length, 'what if: rows');
  ok(near(q.base, (await client.simulate({ record: logRec, character: cb, iterations: q.iterations })).dps, 1e-6), 'what if: the base is the sim');
  ok(['b:markOfTheWild', 'b:moonkinAura', 'c:flaskSupremePower', 'c:greaterArcaneElixir', 'c:shadowPower', 'c:bakedSalmon', 'c:wizardOil', 'd:sunderArmor', 'd:judgementOfWisdom'].every((k) => row(k).group === (k[0] === 'c' ? 'buffs' : 'raid')) && !q.rows.some((x) => ['b:arcaneIntellect', 'c:buildOil', 'b:restorativeTotems', 'b:powerInfusion'].includes(x.id)), 'what if: the missing ones ' + q.rows.filter((x) => x.group === 'buffs').map((x) => x.id));
  ok(row('c:flaskSupremePower').delta > 40 && row('b:moonkinAura').delta > 5 && row('d:sunderArmor').delta > 5 && row('b:fortitude').delta === 0 && /none of your damage/.test(row('b:fortitude').note), 'what if: signs of the buffs');
  ok(row('all').group === 'buffs' && row('all').delta > row('c:flaskSupremePower').delta && row('allRaid').group === 'raid' && row('allRaid').delta > row('b:moonkinAura').delta && row('all').delta + row('allRaid').delta > 150, 'what if: all together ' + row('all').delta + ' ' + row('allRaid').delta);
  const fr = { ...logRec, auras: { ...logRec.auras, list: [...logRec.auras.list, { id: 24932, name: 'Leader of the Pack', share: 1, atPull: true, stacks: 1 }] } }, cf = C.makeCharacter({ buildKey: 'demo_pact_succ_sb', race: 'none', buffMode: 'log' }, C.guessCharacter(fr));
  const qf = await client.whatIf({ record: fr, character: cf, iterations: 20 }), sf = await client.simulate({ record: fr, character: cf, iterations: 20 });
  ok(!qf.rows.some((x) => x.id === 'b:moonkinAura') && qf.rows.some((x) => x.id === 'b:markOfTheWild') && !sf.buffsOff.some((n) => /Moonkin/.test(n)) && sf.buffsUsed.includes('Moonkin or feral Druid aura'), 'what if: a feral\'s aura counts, no Moonkin asked for');
  ok(row('sp').delta > 3 && row('sp').delta < 15 && row('critPct').delta > 0 && row('hastePct').delta > 0 && row('int').delta > 0 && row('spi').delta > -2 && row('hitPct').delta > 0, 'what if: stats ' + ['sp', 'hitPct', 'critPct', 'hastePct', 'int', 'spi'].map((k) => row(k).delta.toFixed(1)));
  ok(q.rows.filter((x) => x.group === 'builds').length === 4 && !row('demo_pact_succ_sb').id && q.rows.filter((x) => x.group === 'race').length === 5, 'what if: builds and races');
  ok(q.rows.every((x) => x.sure || /margin of error/.test(x.note)) && q.iterations >= 20 && prog[prog.length - 1] === 1 && prog.every((p, i) => i === 0 || p >= prog[i - 1]), 'what if: margin, progress');
  console.log(`  what if: ${q.rows.length} rows, ${q.iterations} fights each of 120 s, ${secs.toFixed(1)} s`);
  ok(secs < 22, 'what if: under about 20 s');
  const usual = await client.whatIf({ record: rec({ dur: 40 }), character: chOf('wrack_ds'), iterations: 20 });
  ok(!usual.rows.some((x) => x.group === 'buffs' || x.group === 'raid' || x.group === 'race') && usual.notes.length === 1 && usual.iterations === 20, 'what if: usual buffs, known race');
  const same = await client.whatIf({ record: rec({ dur: 40 }), character: chOf('wrack_ds'), iterations: 20, budgetMs: 1e5 });
  ok(JSON.stringify(same.rows) === JSON.stringify(usual.rows), 'what if: the same dice, the same numbers');
  const capped = await client.whatIf({ record: rec({ dur: 20 }), character: C.makeCharacter({ buildKey: 'wrack_ds', race: 'orc', gear: { sp: 500, hitPct: 30, critPct: 10 } }), iterations: 20 });
  ok(capped.rows.find((x) => x.id === 'hitPct').delta === 0 && /hit cap/.test(capped.rows.find((x) => x.id === 'hitPct').note), 'what if: at the hit cap');
  const wj = await call({ type: 'whatIf', id: 3, job: { character: { buildKey: 'nope' } } }); ok(wj.type === 'error', 'what if: odd build');
}

console.log(`${bad ? 'FAILED' : 'OK'}: ${good} checks passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
