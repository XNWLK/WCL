// Checks the vendored sim, its worker, the sim client, the spell map and the character guess. Plain node, no packages:
//   node tools/check-sim.mjs [--quick]
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { SPELLS, SPELL_CLASHES, spellOf, durationOf, keyFromSim, rankOf } from '../js/spells.js';
import * as C from '../js/character.js';
import * as client from '../js/simclient.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const QUICK = process.argv.includes('--quick');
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

// ---------- 2. the page's own numbers (180 s +-10%, 1000 fights, Orc) ----------
const PAGE = { wrack_ds: 944.9, demo_pact_fire: 922.2, demo_pact_succ_sb: 912.9, destro_incin_ds: 866.9, destro_incin_succ: 882.0 };
for (const b of WL.BUILDS) {
  const cfg = WL.applyPageDefaults(JSON.parse(JSON.stringify(WL.DEFAULT_CONFIG)));
  const n = QUICK ? 200 : 1000, r = WL.simulate(b, 'orc', cfg, { iterations: n, log: false });
  ok(near(r.dps, PAGE[b.key], QUICK ? 15 : 0.06), `${b.key} ${r.dps.toFixed(1)} (page ${PAGE[b.key]})`);
}

// ---------- 3. the worker's result ----------
const SHAPE = ['dps', 'sd', 'sorted', 'dur', 'busy', 'dead', 'petDmg', 'lifeTaps', 'endMana', 'total', 'byKey', 'uptime', 'sample', 'spells', 'gcd', 'minGcd', 'manaPerTap', 'buildKey', 'buildName'];
for (const b of C.BUILDS) {
  const t0 = performance.now();
  const m = await call({ type: 'run', id: 7, job: { character: { buildKey: b.key, race: 'orc', gearMode: 'preBis' }, dur: 180, iterations: 250 } });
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
  cfg.fight.durationVarPct = 0;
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
  ok(max.sim.gearUsed === 'maxBis' && max.sim.dps > pre.sim.dps, 'Max Pre-BiS is ahead of Pre-BiS');
  // gear of a log: the Pre-BiS lists as a log would show them give the sim's own sums, and the same DPS
  for (const b of WL.BUILDS) {
    const P = WL.PRE_BIS_GEAR[b.key] || WL.PRE_BIS_GEAR._common;
    const items = Object.keys(P.slots).map((s, i) => ({ slot: i, id: P.slots[s], enchant: (P.enchants[s] && P.enchants[s].id) || 0 }));
    const g = await call({ type: 'gear', id: 9, items });
    const r = g.result, bad2 = C.GEAR_STATS.filter((k) => Math.abs((P.sums[k] || 0) - r.sums[k]) > 0.005);
    ok(g.type === 'gear' && r.ok && r.known === items.length && !r.unknown.length && !bad2.length, `${b.key}: gear from ids ${bad2.map((k) => k + ' ' + P.sums[k] + '/' + r.sums[k])}`);
    const ch = { buildKey: b.key, race: 'orc', dur: 120 };
    const a = await call({ type: 'run', id: 1, job: { character: { ...ch, gearMode: 'log', items }, dur: 120, iterations: 60 } });
    const c = await call({ type: 'run', id: 1, job: { character: { ...ch, gearMode: 'preBis' }, dur: 120, iterations: 60 } });
    ok(a.sim.gearUsed === 'log' && near(a.sim.dps, c.sim.dps, 0.5), `${b.key}: same gear by id, same DPS (${a.sim.dps.toFixed(2)} / ${c.sim.dps.toFixed(2)})`);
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
  ok(msg && msg.type === 'error' && /could not be loaded/.test(msg.message), 'missing sim files: a message');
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

// ---------- 7. the client: queue, cache, cancel ----------
{
  client.setWorkerFactory(() => new FakeWorker());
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
  // a raid: 15 bosses, 120-360 s
  const t1 = performance.now();
  await Promise.all(Array.from({ length: 15 }, (_, i) => client.simulate({ record: rec({ dur: 120 + 17 * i }), character: C.makeCharacter({ buildKey: 'wrack_ds', race: 'orc' }) })));
  console.log(`  15 bosses of 120-358 s, ${client.ITERATIONS} fights each: ${((performance.now() - t1) / 1000).toFixed(1)} s`);
}

console.log(`${bad ? 'FAILED' : 'OK'}: ${good} checks passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
