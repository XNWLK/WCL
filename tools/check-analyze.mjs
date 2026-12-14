// Checks js/analyze.js and js/compare.js: fights built by hand, and fights of the sim itself written down as a log (a perfect
// imitation must score 95 and more everywhere and have next to nothing to work on).
//   node tools/check-analyze.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { evaluate } from '../js/evaluate.js';
import { analyze, reviewText, raidReview } from '../js/analyze.js';
import { compare } from '../js/compare.js';
import { SPELLS } from '../js/spells.js';

try { os.setPriority(os.constants.priority.PRIORITY_LOW); } catch (e) { /* not allowed: run as is */ }
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let bad = 0, done = 0;
function assert(ok, what) { if (!ok) throw new Error(what === undefined ? 'wrong' : typeof what === 'string' ? what : JSON.stringify(what)); }
function step(name, fn) {
  try { const r = fn(); done++; console.log('ok   ' + name + (r === undefined ? '' : ': ' + r)); } catch (e) { bad++; console.log('FAIL ' + name + '\n     ' + (e && e.stack || e)); }
}
function sane(v, where) {
  if (typeof v === 'number') assert(Number.isFinite(v), 'not a number at ' + where);
  else if (typeof v === 'string') assert(!/NaN|undefined|Infinity|\[object|\bnull\b/.test(v), 'text at ' + where + ': ' + v);
  else if (Array.isArray(v)) v.forEach((x, i) => sane(x, where + '[' + i + ']'));
  else if (v && typeof v === 'object') Object.keys(v).forEach(k => sane(v[k], where + '.' + k));
  else assert(v !== undefined, 'undefined at ' + where);
}
const near = (a, b, d) => Math.abs(a - b) <= (d === undefined ? 0.05 : d);
const chr = (...n) => String.fromCharCode(...n), FLIP = chr(0x202e);
const KEYS = ['scores', 'focus', 'good', 'split', 'curve', 'phases', 'opener', 'gaps', 'waits', 'stopped', 'dots', 'cooldowns', 'procs', 'mana', 'spells', 'luck', 'demon', 'notes', 'why'];
const CAPS = { focus: 5, good: 4, gaps: 12, stopped: 40, dots: 12, cooldowns: 20, procs: 4, spells: 30, notes: 12, phases: 3 };
const INTERNAL = /replay|uptime|assumption|\bround \d|\bev\b|byKey/;
function an(record, sim, review, o) {
  const s = sim === undefined ? null : sim, ev = (o && o.ev) || evaluate(record, s, SPELLS), before = JSON.stringify([record, s, review, ev]);
  const A = analyze({ record, sim: s, review: review || null, ev }, SPELLS);
  assert(JSON.stringify([record, s, review, ev]) === before, 'the record, the sim, the review or the evaluation was changed');
  checkA(A, record);
  const text = reviewText(A, ev, record);
  sane(text, 'text'); assert(text.length <= 1500 && text.length > 10 && !/\|.*\|/.test(text), 'the text: ' + text.length);
  return Object.assign(A, { ev, text });
}
function checkA(A, record) {
  sane(A, 'A');
  for (const k of KEYS) assert(k in A, 'missing ' + k);
  for (const k of KEYS) if (A[k] === null) assert(typeof A.why[k] === 'string' && A.why[k].length > 10, 'no reason for ' + k);
  for (const k of Object.keys(A.why)) assert(A[k] === null, 'a reason although there is ' + k);
  for (const k of Object.keys(CAPS)) if (A[k]) assert(A[k].length <= CAPS[k], k + ' too long: ' + A[k].length);
  if (A.dots) A.dots.forEach(d => assert(d.applications.length <= 60 && d.gaps.length <= 12 && d.uptime >= 0 && d.uptime <= 1 && (d.simUptime === null || (d.simUptime >= 0 && d.simUptime <= 1)), d));
  if (A.mana) assert(A.mana.curve.length <= 301 && A.mana.taps.length <= 300, 'mana');
  if (A.curve) assert(A.curve.you.length <= 1802 && A.curve.you.length === A.curve.rolling.length && A.curve.worst.length <= 3 && A.curve.you.every((v, i) => !i || v >= A.curve.you[i - 1]), 'curve');
  if (A.cooldowns) A.cooldowns.forEach(c => assert(c.times.length <= 40));
  assert(A.scores.map(s => s.id).join() === 'activity,dots,cooldowns,mana,demon,survival', 'scores');
  A.scores.forEach(s => { assert(s.title && s.text.length > 10 && s.text.length <= 240 && (s.score === null || (s.score >= 0 && s.score <= 100 && s.score === Math.round(s.score))), s); assert(!/\. [A-Z]/.test(s.text), 'one sentence: ' + s.text); });
  A.focus.forEach(f => assert(f.id && f.title && f.title.length <= 70 && f.detail.length > 10 && f.detail.length <= 300 && f.times.length <= 12 && f.times.every((t, i) => !i || f.times[i - 1] <= t) && (f.dps === null || f.dps > 0), f));
  assert(new Set(A.focus.map(f => f.id)).size === A.focus.length, 'the same focus twice');
  const val = f => (f.dps === null ? -1 : f.dps);
  for (let i = 1; i < A.focus.length; i++) assert(val(A.focus[i - 1]) >= val(A.focus[i]) || (i === 1 && A.focus[0].id === 'noDemon'), 'order of focus');
  A.good.forEach(g => assert(typeof g === 'string' && g.length <= 160));
  [...A.scores.map(s => s.text), ...A.focus.map(f => f.title + ' ' + f.detail), ...A.good, ...A.notes, ...Object.values(A.why), A.costNote, ...(A.split ? A.split.reasons.concat(A.split.text) : ['']), A.luck ? A.luck.text : ''].forEach(t => assert(!INTERNAL.test(t), 'wording: ' + t));
  if (record && record.dur > 0 && A.phases.length) { assert(A.phases[0].from === 0 && near(A.phases[A.phases.length - 1].to, record.dur, 1e-6)); A.phases.forEach(p => assert(p.to > p.from && (p.active === null || (p.active >= 0 && p.active <= 1)), p)); }
}
const score = (A, id) => A.scores.find(s => s.id === id).score;
const focus = (A, id) => A.focus.find(f => f.id === id);
const dot = (A, k) => A.dots.find(d => d.key === k);
const cd = (A, k) => A.cooldowns.find(c => c.key === k);

// ---------------------------------------------------------------------------------------------------------------------
// fights by hand
// ---------------------------------------------------------------------------------------------------------------------
const BOSS = { id: 50, inst: 1, name: 'Ragnaros', boss: true }, ADD = { id: 60, inst: 1, name: 'Son of Flame', boss: false };
const nameOf = k => (Object.hasOwn(SPELLS, k) ? SPELLS[k].name : k);
class Fight {
  constructor(dur, o) {
    this.r = Object.assign({ game: 'forever', code: 'x', uid: '1', name: 'Ragnaros', encounterID: 663, kill: true, dur, start: 0, size: 40, bossPct: 0, player: { id: 1, name: 'You', server: 's' }, pets: [],
      bosses: [{ id: 50, name: 'Ragnaros' }], casts: [], dmg: [], debuffs: [], buffs: [], mana: [], deaths: [], used: [], combatant: null, totals: null, dps: 0, warnings: [] }, o);
    this.at = 0;
  }
  bar(key, len, o) { o = o || {}; const t = o.t === undefined ? this.at : o.t; this.r.casts.push({ t, end: t + len, key, id: 1, name: nameOf(key), target: o.target === undefined ? BOSS : o.target, status: o.stopped ? 'stopped' : 'done', instant: len === 0, channel: !!o.channel, offGcd: !!o.offGcd, missed: !!o.missed, mana: o.mana === undefined ? null : o.mana });
    if (!o.offGcd) this.at = Math.max(this.at, t + (o.stopped ? len : Math.max(len, 1.5))); return this; }
  now(key, o) { return this.bar(key, 0, o); }
  fill(until, o) { while (this.at + 2.5 <= until + 1e-9) { const t = this.at; this.bar('shadowBolt', 2.5, o); this.hit('shadowBolt', t + 2.5, 1000, o); } return this; }
  wait(s) { this.at += s; return this; }
  hit(key, t, amount, o) { o = o || {}; this.r.dmg.push({ t, key, id: 1, name: nameOf(key), amount, hit: o.hit || 'hit', tick: !!o.tick, pet: o.pet || null, target: o.target === undefined ? BOSS : o.target }); return this; }
  dot(key, intervals, target) { this.r.debuffs.push({ key, id: 1, name: nameOf(key), target: target || BOSS, intervals: intervals.map(i => ({ start: i[0], end: i[1], applied: i[2] || [i[0]] })) }); return this; }
  buff(key, intervals) { this.r.buffs.push({ key, id: 1, name: nameOf(key), intervals: intervals.map(i => ({ start: i[0], end: i[1] })) }); return this; }
  mana(list, max) { list.forEach(m => this.r.mana.push({ t: m[0], mana: m[1], max: max || 5000 })); return this; }
  done() {
    const r = this.r, by = {}; let damage = 0, pet = 0, boss = 0;
    const row = k => { if (!Object.hasOwn(by, k)) Object.defineProperty(by, k, { value: { name: nameOf(k), casts: 0, hits: 0, crits: 0, ticks: 0, tickCrits: 0, misses: 0, dmg: 0 }, enumerable: true }); return by[k]; };
    r.casts.forEach(c => { if (c.status === 'done' && c.key) row(c.key).casts++; });
    r.dmg.forEach(d => { row(d.key).dmg += d.amount; damage += d.amount; if (d.pet) pet += d.amount; if (d.target && d.target.boss) boss += d.amount; });
    r.totals = { damage, own: damage - pet, pet, boss, byKey: by };
    r.dps = r.dur > 0 ? damage / r.dur : 0;
    return r;
  }
}
function simOf(o) {
  return Object.assign({ dps: 600, sd: 30, sorted: [500, 550, 600, 650, 700], dur: 100, busy: 99, dead: 0, petDmg: 0, lifeTaps: 0, endMana: 500, total: 60000,
    byKey: { shadowBolt: { casts: 30, dmg: 40000, ticks: 0 }, corruption: { casts: 6, dmg: 12000, ticks: 33 } }, uptime: {}, sample: [{ t: 0, end: 2.5, key: 'shadowBolt' }, { t: 30, end: 31, key: 'shadowBolt' }], spells: {
      corruption: { tickDmg: 350, ticks: 6, tickEvery: 3, duration: 18, cast: 1.5 }, immolate: { tickDmg: 250, ticks: 5, tickEvery: 3, duration: 15, cast: 1.5 },
      baneOfAgony: { tickDmg: 250, ticks: 12, tickEvery: 2, duration: 24, cast: 0 }, baneOfDoom: { tickDmg: 5000, ticks: 1, tickEvery: 60, duration: 60, cast: 0 },
      curseOfElements: { dmgTakenPct: 10 }, shadowBolt: { cast: 2.5 } }, gcd: 1.5, minGcd: 1, manaPerTap: 600, buildKey: 'x', buildName: 'X' }, o);
}
function reviewOf(dur, dps, o) {
  const mean = []; for (let i = 0; i <= dur; i++) mean.push(i * dps);
  return Object.assign({ step: 1, curve: { mean, lo: mean, hi: mean }, mana: { mean: [] }, rates: {}, cooldowns: {}, procs: {}, execute: { pct: 35, dpsBefore: dps, dpsAfter: dps }, replay: null }, o);
}

step('a full fight: nothing to work on', () => {
  const A = an(new Fight(100).fill(100).done(), simOf({ dps: 400, busy: 100 }));
  assert(!A.focus.length && score(A, 'activity') === 100 && score(A, 'survival') === 100 && score(A, 'demon') === null && A.gaps.length === 0 && A.waits.over === 0 && A.waits.count === 39 && A.good.length >= 3, [A.focus, A.scores, A.waits, A.good]);
  assert(A.phases.map(p => p.id).join() === 'opener,middle,execute' && near(A.phases[0].dps, 400) && near(A.phases[1].dps, 400, 40) && near(A.phases[2].from, 65) && A.notes.some(n => n.includes('not in the log')), A.phases);
  assert(near(A.phases.reduce((s, p) => s + p.dps * (p.to - p.from), 0), 40000, 1), 'the phases hold all damage');
  assert(A.curve.you.length === 101 && A.curve.you[100] === 40000 && near(A.curve.rolling[50], 400, 1));
  const sb = A.spells[0]; assert(sb.key === 'shadowBolt' && sb.casts === 40 && near(sb.perMinute, 24) && sb.avgHit === 1000 && near(sb.perCastSecond, 400) && near(sb.share, 1) && sb.missPct === 0, sb);
  return A.good.join(' ');
});
step('an idle half: first in the list, at the right time', () => {
  const A = an(new Fight(100).fill(50).done(), simOf({ dps: 1000, busy: 100 })), f = A.focus[0];
  assert(f.id === 'idle' && near(f.dps, A.ev.costs[0].dps, 0.1) && f.times[0] === 50 && f.detail.includes('0:50 to 1:40') && score(A, 'activity') === 50, f);
  const g = A.gaps[0]; assert(g.from === 50 && g.to === 100 && g.after === 'Shadow Bolt' && g.before === null && !g.dead, g);
  const B = an(new Fight(100).fill(20).wait(6).fill(60).wait(3).fill(100).done(), simOf({ dps: 1000, busy: 100 })); assert(B.gaps.length >= 2 && near(B.gaps[0].from, 20) && near(B.gaps[0].seconds, 6) && B.gaps[0].before === 'Shadow Bolt' && near(focus(B, 'idle').times[0], 20), B.gaps);
  return f.detail;
});
step('slow reactions have their own place and are not counted twice', () => {
  const f = new Fight(100); while (f.at + 2.5 <= 100) { const t = f.at; f.bar('shadowBolt', 2.5).hit('shadowBolt', t + 2.5, 1000).wait(0.5); }
  const A = an(f.done(), simOf({ dps: 1000, busy: 100 })), w = focus(A, 'waits');
  assert(w && !focus(A, 'idle') && near(w.dps, A.ev.costs.find(c => c.id === 'idle').dps, 0.1) && A.waits.over >= 30 && near(A.waits.median, 0.5) && w.times.length === 8, [A.focus, A.waits]);
  const g = new Fight(100); while (g.at + 2.5 <= 80) { const t = g.at; g.bar('shadowBolt', 2.5).hit('shadowBolt', t + 2.5, 1000).wait(0.5); }
  const B = an(g.done(), simOf({ dps: 1000, busy: 100 })), cost = B.ev.costs.find(c => c.id === 'idle').dps; assert(focus(B, 'waits') && focus(B, 'idle') && near(focus(B, 'waits').dps + focus(B, 'idle').dps, cost, 0.15), B.focus);
  const r = f.done(); r.casts.forEach((c, i) => { c.wait = i ? 0.05 : null; }); assert(an(r, simOf({ dps: 1000, busy: 100 })).waits.median === 0.05, 'the log\'s own waits');
  const d = new Fight(60).fill(20); d.r.deaths.push({ t: 20, until: 30 }); d.at = 35; assert(an(d.fill(60).done(), simOf({ dur: 60, busy: 60 })).waits.over === 0, 'none after a death');
  return w.detail;
});
step('early recasts: the exact moments and ticks, as the evaluation counts them', () => {
  const f = new Fight(100).fill(100).dot('corruption', [[0, 58, [0, 17, 34, 40]]]), A = an(f.done(), simOf({ dps: 3000, busy: 100, uptime: { corruption: 58 } })), d = dot(A, 'corruption');
  assert(d.lostTicks === 6 && d.applications.map(a => a.lostTicks).join() === '0,1,1,4' && near(d.applications[3].left, 12) && focus(A, 'early:corruption').times.join() === '17,34,40' && focus(A, 'early:corruption').detail.includes('0:40 (12.0 s left, 4 ticks lost)'), [d, A.focus]);
  const run = iv => { const x = new Fight(100).fill(100).dot('corruption', iv), a = an(x.done(), simOf({ dps: 3000, busy: 100 })), fact = a.ev.facts.find(y => y.id === 'early'); return [dot(a, 'corruption').lostTicks, fact ? Number(/\((\d+) tick/.exec(fact.you)[1]) : 0]; };
  for (const iv of [[[0, 28, [0, 10]]], [[0, 18, [0]], [18, 36, [18]], [36.5, 54]], [[0, 10, [0]], [10.05, 28, [10.05]]], [[0, 10, [0]], [11, 29, [11]]], [[0, 22, [4]]], [[0, 22, [-1, 4]]], [[0, 18, []], [18, 40, []]]]) { const [a, b] = run(iv); assert(a === b, [iv, a, b]); }
  const im = new Fight(100).fill(100).now('conflagrate', { t: 8 }).dot('immolate', [[0, 8, [0]], [8.1, 23, [8.1]], [40, 70, [40, 48]]]), b = an(im.done(), simOf({ dps: 3000, busy: 100, uptime: { immolate: 90 } })); assert(dot(b, 'immolate').lostTicks === 3 && dot(b, 'immolate').applications[1].lostTicks === 0, dot(b, 'immolate'));
  const bn = an(new Fight(100).fill(100).dot('baneOfAgony', [[0, 20]]).dot('baneOfDoom', [[20, 80]]).done(), simOf({ dps: 3000, busy: 100, uptime: { baneOfDoom: 60, baneOfAgony: 38 } })); assert(!dot(bn, 'baneOfAgony').lostTicks && !dot(bn, 'baneOfDoom').lostTicks && dot(bn, 'baneOfDoom').note && dot(bn, 'baneOfAgony').gaps.length === 0, 'one Bane in the place of the other');
});
step('late DoTs: when they were down; a resist is no mistake', () => {
  const rec = new Fight(100).fill(100).dot('corruption', [[0, 18], [50, 68], [68, 86, [68]]]).done(), A = an(rec, simOf({ dps: 2000, busy: 100, uptime: { corruption: 95 } })), d = dot(A, 'corruption');
  assert(d.gaps.length === 2 && d.gaps[0].from === 18 && d.gaps[0].to === 50 && d.gaps[1].from === 86 && near(d.uptime, 0.54) && near(d.simUptime, 0.95) && d.first === 0, d);
  const f = focus(A, 'dot:corruption'); assert(f && f.title === 'Keep Corruption up' && f.times.join() === '18,86' && f.detail.includes('0:18 to 0:50') && score(A, 'dots') < 65, [f, A.scores]);
  const s = an(new Fight(100).fill(100).now('corruption', { t: 18, missed: true }).now('corruption', { t: 36, missed: true }).dot('corruption', [[0, 18], [54, 100]]).done(), simOf({ dps: 2000, busy: 100, uptime: { corruption: 95 } })); assert(score(s, 'dots') === 100 && dot(s, 'corruption').resists === 2 && dot(s, 'corruption').gaps[0].by === 'resist' && !focus(s, 'dot:corruption'), [s.scores, s.focus]);
  const c = an(new Fight(100).fill(100).now('conflagrate', { t: 8 }).dot('immolate', [[0, 8], [12, 100, [12]]]).done(), simOf({ dps: 2000, busy: 100, uptime: { immolate: 95 } })); assert(dot(c, 'immolate').gaps[0].by === 'conflagrate', dot(c, 'immolate'));
  const e = an(new Fight(100).fill(100).dot('corruption', [[0, 94]]).done(), simOf({ dps: 2000, busy: 100, uptime: { corruption: 95 } })); assert(dot(e, 'corruption').gaps.length === 0 && score(e, 'dots') === 100, 'the last seconds are not worth a cast');
  const p = new Fight(100).bar('corruption', 1.5, { t: -2 }); p.at = 0; const q = an(p.fill(100).done(), simOf({ dps: 2000, busy: 100, uptime: { corruption: 18 } })); assert(dot(q, 'corruption').applications.length === 1 && q.opener.you[0].t === -2 && score(q, 'dots') === 100, dot(q, 'corruption'));
  const bane = an(new Fight(100).fill(100).dot('baneOfAgony', [[0, 24]]).done(), simOf({ dps: 2000, busy: 100, uptime: { baneOfDoom: 60, baneOfAgony: 38 } })); assert(focus(bane, 'dot:bane').times[0] === 24 && !focus(bane, 'doom'), bane.focus);
  return f.detail;
});
step('Shadow Trance: used, wasted, not known', () => {
  const f = new Fight(100).fill(30).now('shadowBolt', { t: 31 }).fill(100).hit('shadowBolt', 31, 1000).buff('shadowTrance', [[30, 31], [50, 60], [70, 80], [95, 100]]), A = an(f.done(), simOf({ dps: 900, busy: 100 })), p = A.procs[0];
  assert(p.gained === 4 && p.used === 1 && p.wasted === 2 && near(p.delay, 1) && p.times.join() === '50,70', p);
  const x = focus(A, 'proc:shadowTrance'); assert(x && x.times.join() === '50,70' && x.dps > 0 && x.dps < 25 && x.detail.startsWith('2 procs of 4'), A.focus);
  const two = an(new Fight(130).fill(130).now('shadowBolt', { t: 113.64 }).buff('shadowTrance', [[110.83, 113.64], [113.83, 123.83]]).done(), simOf({ dps: 900, dur: 130, busy: 130 })).procs[0]; assert(two.used === 1 && two.wasted === 1, two);
  const d = new Fight(100).fill(55).buff('shadowTrance', [[50, 60]]); d.r.deaths.push({ t: 58, until: 100 }); assert(an(d.done(), simOf({ dps: 900, busy: 100 })).procs[0].wasted === 0, 'dead before it ran out');
  const n = an(new Fight(100).fill(100).done(), simOf({ dps: 900 })); assert(n.procs === null && n.why.procs.includes('no buffs'));
  const s = an(new Fight(100).fill(100).buff('bloodFury', [[1, 5]]).done(), simOf({ dps: 900 }), reviewOf(100, 900, { procs: { shadowTrance: { gained: 5, used: 5 } } })); assert(s.procs[0].gained === 0 && s.procs[0].simGained === 5 && !focus(s, 'proc:shadowTrance'), 'no procs: bad luck, no mistake');
  const c = an(new Fight(100).fill(100).bar('soulFire', 4, { t: 80 }).buff('decimation', [[70, 84], [85, 97]]).done(), simOf({ dps: 900 })); assert(c.procs[0].key === 'decimation' && c.procs[0].used === 1 && c.procs[0].wasted === 0, c.procs);
});
step('cooldowns: what can be expected, not more', () => {
  const s = o => simOf(Object.assign({ dps: 1000, busy: 100, byKey: { shadowBolt: { casts: 30, dmg: 40000, ticks: 0 }, conflagrate: { casts: 9.2, dmg: 9.2 * 1500, ticks: 0 }, shadowburn: { casts: 5.4, dmg: 5.4 * 1200, ticks: 0 } } }, o));
  const f = new Fight(100).fill(100); for (const t of [2, 12, 22]) f.now('conflagrate', { t }); const A = an(f.done(), s()), c = cd(A, 'conflagrate');
  assert(c.uses === 3 && c.possible === 10 && near(c.simUses, 9.2) && c.missed === 5 && c.first === 2 && c.times.join() === '2,12,22', c);
  const x = focus(A, 'cd:conflagrate'); assert(x && x.times[0] === 32 && x.detail.includes('0:32 to 1:40') && focus(A, 'cd:shadowburn') && score(A, 'cooldowns') < 40, [A.focus, A.scores]);
  const g = new Fight(100).fill(100); for (let t = 2; t < 90; t += 11) g.now('conflagrate', { t }); for (const t of [5, 25, 45, 65]) g.now('shadowburn', { t }); const B = an(g.done(), s()); assert(score(B, 'cooldowns') === 100 && !focus(B, 'cd:conflagrate') && B.good.some(y => y.includes('Conflagrate')), [B.cooldowns, B.good]);
  const r = new Fight(300).fill(300).now('bloodFury', { t: 10, offGcd: true, target: null }); r.r.used = [{ id: 13444, name: 'Major Mana Potion', t: 100 }, { id: 13444, name: 'Major Mana Potion', t: 230 }, { id: 77, name: 'Talisman', t: 5 }, null, { t: 5 }]; const C = an(r.done(), s({ dur: 300 }), reviewOf(300, 1000, { cooldowns: { bloodFury: { uses: 3, first: 5 } } }));
  assert(cd(C, 'bloodFury').missed === 2 && cd(C, 'bloodFury').possible === 3 && cd(C, 'other:13444').uses === 2 && cd(C, 'other:13444').possible === 3 && cd(C, 'other:13444').missed === null && cd(C, 'other:77').possible === null, C.cooldowns);
  const n = an(new Fight(300).fill(300).done(), s({ dur: 300 }), reviewOf(300, 1000, { cooldowns: { bloodFury: { uses: 3, first: 5 } } })); assert(!cd(n, 'bloodFury'), 'a racial never used: the race is not known');
  const w = an(new Fight(100, { kill: false, bossPct: 60 }).fill(100).done(), s({ byKey: { soulFire: { casts: 5, dmg: 9000 } }, spells: { soulFire: { cast: 4 } } })); assert(cd(w, 'soulFire').missed === null, 'the boss was never below 35%');
  const dm = an(new Fight(200).fill(200).dot('baneOfAgony', [[0, 200, [0, 24, 48, 72, 96, 120, 144, 168]]]).done(), simOf({ dps: 900, dur: 200, busy: 200, byKey: { baneOfDoom: { casts: 3, dmg: 15000 }, baneOfAgony: { casts: 1, dmg: 3000 } }, uptime: { baneOfDoom: 180, baneOfAgony: 18 }, spells: { baneOfAgony: { tickDmg: 250, ticks: 12, tickEvery: 2, duration: 24, cast: 0 }, baneOfDoom: { tickDmg: 8000, ticks: 1, tickEvery: 60, duration: 60, cast: 0 } } })); assert(focus(dm, 'doom') && cd(dm, 'baneOfDoom').missed === 3, [dm.focus, dm.cooldowns]);
  const idle = an(new Fight(100).fill(20).done(), s()); assert(!focus(idle, 'cd:conflagrate') || focus(idle, 'cd:conflagrate').dps === null || focus(idle, 'cd:conflagrate').dps < 0.3 * idle.focus[0].dps, 'what the idle time costs is not counted again');
  const bf = new Fight(300).fill(300); for (const t of [58.5, 179.1, 299.7]) bf.now('bloodFury', { t, offGcd: true, target: null }); bf.r.used = [{ id: 5, name: 'Dark Rune', t: 9 }]; const u = an(bf.done(), s({ dur: 300, byKey: { baneOfDoom: { casts: 2, dmg: 9 } } }), reviewOf(300, 1000, { cooldowns: { demonicRune: { uses: 2, first: 40, name: 'Demonic / Dark Rune' }, majorSpellblasting: { uses: 1.2, first: 1, name: 'Major Spellblasting Potion' }, powerInfusion: { uses: 1, name: 'Power Infusion' } } }));
  assert(cd(u, 'bloodFury').possible === 3 && cd(u, 'other:5').simUses === 2 && u.cooldowns.filter(y => y.uses === 0 && y.simUses === 1.2 && y.missed === null).length === 1 && !u.cooldowns.some(y => y.name === 'Power Infusion'), u.cooldowns);
  const d2 = new Fight(120).fill(119).now('baneOfDoom', { t: 0 }).now('baneOfDoom', { t: 60 }); assert(cd(an(d2.done(), s({ dur: 120, byKey: { baneOfDoom: { casts: 2, dmg: 9 } } })), 'baneOfDoom').possible === 2); const d3 = new Fight(100).fill(99).now('baneOfDoom', { t: 0 }).now('baneOfDoom', { t: 60 }); assert(cd(an(d3.done(), s()), 'baneOfDoom').possible === 2, 'what was done was possible');
  return x.detail;
});
step('Life Taps at high mana, mana left, out of mana', () => {
  const mk = (tapMana, end) => { const f = new Fight(100); f.mana([[0, tapMana]]); for (let i = 0; i < 4; i++) f.now('lifeTap', { target: null, mana: tapMana }); f.fill(100); f.mana([[7, tapMana]]).mana([[99, end]]); return f.done(); };
  const s = simOf({ dps: 3000, busy: 100, lifeTaps: 1 });
  const a = an(mk(4900, 100), s); assert(a.mana.taps.length === 4 && near(a.mana.taps[0].manaPct, 98) && focus(a, 'tapsFull') && focus(a, 'tapsFull').times[0] === 0 && score(a, 'mana') === 25 && near(a.mana.end, 2), [a.mana, a.focus, a.scores]);
  const b = an(mk(1000, 3000), s); assert(!focus(b, 'tapsFull') && focus(b, 'taps') && focus(b, 'taps').times.length === 3 && score(b, 'mana') === 25, [b.focus, b.scores]);
  const sm = new Fight(100).fill(10).now('lifeTap', { target: null }).fill(100); sm.mana([[7.5, 4800], [10, 3000], [99, 100]]); assert(an(sm.done(), s).mana.taps[0].manaPct === 60, 'a cast that ended in the same moment');
  const c = an(mk(4900, 100), simOf({ dps: 3000, busy: 100, lifeTaps: 4 })); assert(!focus(c, 'tapsFull') && score(c, 'mana') === 100, 'the sim taps as often (it may be for the demon)');
  const e = an(mk(4900, 3000), s); assert(focus(e, 'taps') && !focus(e, 'tapsFull') && score(e, 'mana') === 25, 'not counted twice');
  const d = new Fight(100).fill(50).wait(8).fill(100); d.mana([[0, 5000], [47.5, 200], [58, 900]]); const x = an(d.done(), simOf({ dps: 3000, busy: 100 })); assert(near(x.mana.dry, 8) && score(x, 'mana') === 92 && focus(x, 'idle').detail.includes('out of mana for 8.0 s') && near(x.mana.low, 4), [x.mana, x.focus, x.scores]);
  for (const l of [[], null, [{ t: 99, mana: 0, max: 0 }], [{ t: 50, mana: 0, max: 100 }]]) { const r = new Fight(100).fill(100).done(); r.mana = l; const y = an(r, s); assert(y.mana === null && y.why.mana.includes('not in the log') && score(y, 'mana') === null); }
  const many = new Fight(100).fill(100); for (let i = 0; i < 2000; i++) many.r.mana.push({ t: i / 20, mana: 100 + i, max: 5000 }); assert(an(many.done(), s).mana.curve.length <= 301);
});
step('the demon: gaps, first attack, none', () => {
  const mk = (skip, o) => { const f = new Fight(100, o).fill(100); for (let t = 2; t < 100; t += 2) if (!skip(t)) f.hit('firebolt', t, 200, { pet: 7 }); return f.done(); }, s = simOf({ dps: 3000, busy: 100, petDmg: 10000 });
  const a = an(mk(() => false), s); assert(a.demon.active === 1 && score(a, 'demon') === 100 && !a.demon.gaps.length && a.demon.first === 2 && near(a.demon.damage, 9800), a.demon);
  const b = an(mk(t => t > 30 && t < 80), s); assert(b.demon.gaps.length === 1 && near(b.demon.gaps[0].from, 30) && near(b.demon.gaps[0].to, 80) && score(b, 'demon') < 60 && focus(b, 'demon').times[0] === 30 && focus(b, 'demon').detail.includes('0:30 to 1:20'), [b.demon, b.focus]);
  const l = an(mk(() => false, { petHits: { first: 2, last: 98, gaps: [{ from: 40, to: 60 }] } }), s); assert(l.demon.gaps.length === 1 && l.demon.gaps[0].from === 40, 'the log\'s own gaps');
  const n = an(new Fight(100).fill(100).done(), simOf({ dps: 400 })); assert(n.demon === null && n.why.demon && score(n, 'demon') === null);
  const z = an(new Fight(100).fill(100).done(), s); assert(z.demon && z.demon.damage === 0 && score(z, 'demon') === null && z.scores[4].text.includes('no damage of a demon'), z.demon);
  const dd = new Fight(100).fill(50); for (let t = 2; t < 50; t += 2) dd.hit('firebolt', t, 200, { pet: 7 }); dd.r.deaths.push({ t: 50, until: 100 }); assert(score(an(dd.done(), s), 'demon') === 100, 'it went down with you');
});
step('a death, stopped casts', () => {
  const f = new Fight(100).fill(50); f.r.deaths.push({ t: 50, until: null }); const A = an(f.done(), simOf({ dps: 3000, busy: 100 }));
  assert(A.focus[0].id === 'dead' && A.focus[0].times[0] === 50 && A.focus[0].detail.includes('0:50') && score(A, 'survival') === 50 && score(A, 'activity') === 100 && A.gaps[0].dead && A.notes.some(n => n.includes('dead')), [A.focus, A.scores]);
  const g = new Fight(100).fill(50).bar('shadowBolt', 2, { stopped: true }).bar('immolate', 1, { stopped: true }).fill(98), B = an(g.done(), simOf({ dps: 1000, busy: 100 }));
  assert(B.stopped.length === 2 && B.stopped[0].t === 50 && near(B.stopped[0].seconds, 2) && B.stopped[1].name === 'Immolate' && focus(B, 'stopped').times.join() === '50,52' && score(B, 'activity') >= 95 && score(B, 'activity') <= 97, [B.stopped, B.focus, B.scores]);
  const r = new Fight(60).fill(60).done(); delete r.deaths; assert(score(an(r, simOf({ dur: 60 })), 'survival') === null);
});
step('a cost keeps its size: ahead of the sim, level, behind it', () => {
  const rec = new Fight(100).fill(50).buff('shadowTrance', [[5, 15], [20, 30], [31, 41]]).done(), rows = [3000, 300, 201, 200, 199, 120].map(d => JSON.stringify(an(rec, simOf({ dps: d, busy: 100 })).focus.map(x => [x.id, x.dps])));
  assert(rows.every(x => x === rows[0]) && JSON.parse(rows[0])[0][0] === 'idle' && JSON.parse(rows[0])[0][1] === 200 && JSON.parse(rows[0])[1][1] > 0, rows);
});
step('where you and the sim parted: luck and play, only beyond their noise', () => {
  const rec = new Fight(100).fill(100).done(), s = simOf({ dps: 500, busy: 100 }), run = (dps, o, r, sim) => an(r || rec, sim || s, reviewOf((r || rec).dur, 500, { replay: Object.assign({ ok: true, dps, sd: 15, sorted: [], skipped: 0, reason: null, notes: [], byKey: {} }, o) }));
  const A = run(420, { skipped: 1 }); assert(near(A.split.luck, -20) && near(A.split.play, 80) && A.split.text.includes('20 less') && A.split.text.includes('within normal luck') && A.split.text.includes('1 cast could not') && A.split.text.includes('procs and misses') && A.split.playClear === null && !A.split.text.includes('what was cast and when'), A.split);
  const B = run(0, { ok: false, reason: 'More than 5% of your casts could not be played.' }); assert(B.split === null && B.why.split.startsWith('More than 5%'));
  assert(an(rec, s).why.split && an(rec, null).why.split && run(0, { ok: false }).why.split);
  const C = run(300, { noise: { luckSd: 15, playSd: 12, n: 50 } }); assert(C.split.text.includes('more than luck usually does') && C.split.luck === 100 && C.split.luckClear && C.split.playClear && C.split.text.includes('what was cast and when, with your procs and misses in it') && C.costNote.includes('200 DPS more than yours') && !C.costNote.includes('luck'), [C.split, C.costNote]);
  const D = run(480, { noise: { luckSd: 60, playSd: 12, n: 50 } }); assert(D.split.playClear === false && D.split.luckClear === false && D.split.text.includes('No clear difference') && D.split.text.includes('within normal luck') && D.costNote.startsWith('What is left is luck'), [D.split, D.costNote]);
  for (const o of [{ notes: ['Your trinket is not known.'] }, { castSpeed: 0.9 }, { castSpeed: 1.1 }]) {
    const x = run(300, Object.assign({ noise: { luckSd: 15, playSd: 12, n: 50 } }, o));
    assert(x.split.reasons.length === 1 && x.split.playClear === null && x.split.luckClear === null && !/more than luck usually|what was cast and when/.test(x.split.text) && x.split.text.includes('see below') && x.costNote.includes(x.split.reasons[0]) && x.text.includes(x.split.reasons[0].slice(0, 20)), [x.split, x.costNote, x.text]);
  }
  assert(/11% faster/.test(run(300, { castSpeed: 0.9 }).split.reasons[0]) && /slower/.test(run(300, { castSpeed: 1.1 }).split.reasons[0]) && !run(300, { castSpeed: 1.03 }).split.reasons.length && run(300, { castSpeed: 0.9, notes: ['Your casts were 11% faster than the sim\'s: some of your haste is not known to it.'] }).split.reasons.length === 1);
  const short = new Fight(14).fill(14).done(), x = run(400, {}, short, simOf({ dps: 500, dur: 14, busy: 14 })); assert(x.split === null && x.why.split.includes('short'), x.split);
  const brief = run(300, { noise: { luckSd: 15, playSd: 12, n: 50 } }, new Fight(50).fill(50).done(), simOf({ dps: 500, dur: 50, busy: 50 })); assert(brief.split.text.includes('A fight this short says little') && brief.split.playClear === null, brief.split);
  const idle = run(250, { noise: { luckSd: 15, playSd: 12, n: 50 } }, new Fight(100).fill(50).done()); assert(idle.notes.some(n => n.includes('Of the 250 DPS') && n.includes('about 200')) && idle.costNote.includes('do not add them up'), [idle.notes, idle.costNote]);
  const still = run(400, { petAway: 25, demonDps: 100 }, null, simOf({ dps: 500, busy: 100, petDmg: 10000 })); assert(still.split.text.includes('your demon stood still (25.0 s)'), still.split);
  // adds: the replay played the boss alone (its casts on adds keep their time, deal nothing): you are your damage on the boss alone
  const adds = new Fight(100).fill(60).fill(100, { target: ADD }).done();   // 400 DPS in all, all of it from casts that took their time
  const one = run(340, { youBossDps: 360, target: { id: 50, inst: 1, name: 'Ragnaros', boss: true }, left: { casts: 16, seconds: 40, share: 0.6 }, skipped: 16, noise: { luckSd: 15, playSd: 12, n: 50 } }, adds);
  assert(near(one.split.you, 360) && near(one.split.luck, 20) && near(one.split.play, 160) && one.split.target === 'Ragnaros' && one.split.away === 40 && one.split.text.startsWith('On Ragnaros alone you did 360 DPS') && one.split.text.includes('within normal luck') && one.split.text.includes('40.0 s you spent on other enemies') && one.split.text.includes('no mistake when they had to die'), one.split);
  assert(one.split.playClear === null && !one.split.reasons.some(t => /counts like damage on the boss/.test(t)) && !/could not be played/.test(one.split.text) && !/what was cast and when/.test(one.split.text), one.split);
  const all = run(340, { noise: { luckSd: 15, playSd: 12, n: 50 } }, adds); assert(near(all.split.you, 400) && all.split.target === null && all.split.reasons.some(t => /counts like damage on the boss/.test(t)), 'without a one-target replay: as before');
  const longNote = 'Your DoT ticks (without crits) were 5% bigger than the sim\'s: spell power or a buff the sim does not know (gear, a world buff, another player\'s buff). That makes about 34 DPS of the difference, and it is not luck.';
  const ln = run(300, { cautions: [longNote], noise: { luckSd: 15, playSd: 12, n: 50 } }); assert(ln.split.reasons[0] === longNote && ln.split.text.includes('\n') && ln.split.text.includes('not just luck: see below'), ln.split);
  const pull = an(new Fight(100).wait(1.2).fill(100).done(), simOf({ dps: 500, busy: 100 })); const kc = pull.focus.find(f => f.id === 'idle'); assert(!kc || !/from 0:00/.test(kc.detail), kc);
  return A.split.text;
});
step('luck: crits and misses against the sim\'s chances', () => {
  const f = new Fight(100); for (let i = 0; i < 40; i++) f.bar('shadowBolt', 2.5).hit('shadowBolt', f.at, i < 10 ? 2000 : 1000, { hit: i < 10 ? 'crit' : 'hit' }); for (let i = 0; i < 4; i++) f.hit('shadowBolt', 10 + i, 0, { hit: 'miss' });
  const A = an(f.done(), simOf({ dps: 600, busy: 100 }), reviewOf(100, 600, { rates: { shadowBolt: { critPct: 10, missPct: 5, avgHit: 1100, avgTick: 0, perCast: 1000, castSeconds: 2.5 } } }));
  assert(A.luck.crits.got === 10 && near(A.luck.crits.expected, 4) && A.luck.misses.got === 4 && near(A.luck.misses.expected, 2.2) && near(A.luck.dps, (6 * 1000 - 1.8 * 1250) / 100, 0.06) && A.luck.text.includes('good luck'), A.luck);
  const sb = A.spells[0]; assert(near(sb.critPct, 25) && sb.simCrit === 10 && near(sb.missPct, 100 * 4 / 44) && sb.simMiss === 5 && sb.simAvgHit === 1100 && sb.avgHit === 1250, sb);
  assert(an(new Fight(100).fill(100).done(), simOf()).luck === null);
  return A.luck.text;
});
step('several targets: DoTs on adds make no early recast and are counted apart', () => {
  const f = new Fight(100).fill(100).dot('corruption', [[0, 96, [0, 18, 36, 54, 72]]]).dot('corruption', [[2, 30, [2, 6, 12]]], ADD).now('corruption', { t: 0 }).now('corruption', { t: 18 }).now('corruption', { t: 2, target: ADD }).now('corruption', { t: 6, target: ADD });
  const A = an(f.done(), simOf({ dps: 3000, busy: 100, uptime: { corruption: 96 } })), d = dot(A, 'corruption'); assert(d.lostTicks === 0 && d.applications.length === 5 && d.casts === 2 && d.castsAdds === 2 && !focus(A, 'early:corruption') && score(A, 'dots') === 100, d);
  const many = new Fight(1700).fill(1700), puts = []; for (let i = 0; i < 90; i++) { puts.push(18 * i); many.now('corruption', { t: 18 * i, missed: i === 5 }); } const b = dot(an(many.dot('corruption', [[0, 1620, puts]]).done(), null), 'corruption'); assert(b.applications.length === 60 && b.casts === 90, 'all casts, also a missed one ' + b.casts);
});
step('the real times of a DoT on the boss: a death, the end of the fight, the other Bane', () => {
  const f = new Fight(100).fill(60).dot('corruption', [[2, 40], [50, 68]]).dot('corruption', [[0, 99]], ADD).dot('baneOfAgony', [[0, 20], [80, 120]]).dot('baneOfDoom', [[20, 80]]); f.r.deaths.push({ t: 60, until: 100 });
  const A = an(f.done(), simOf({ dps: 3000, busy: 100, uptime: { corruption: 95, baneOfAgony: 40, baneOfDoom: 60 } })), iv = k => JSON.stringify(dot(A, k).intervals.map(v => [v.start, v.end]));
  assert(iv('corruption') === '[[2,40],[50,68]]' && iv('baneOfAgony') === '[[0,20],[80,100]]' && iv('baneOfDoom') === '[[20,80]]', A.dots);
});
step('a demon that stood still 25 s of 150, one that hits for less, none at all', () => {
  const mk = (away, hit) => { const f = new Fight(150).fill(150); for (let t = 1; t < 150; t += 1.5) if (!away(t)) f.hit('firebolt', t, hit, { pet: 7 }); return f.done(); }, s = simOf({ dps: 600, dur: 150, busy: 150, petDmg: 15000 });
  const a = an(mk(t => t > 60 && t < 86, 150), s), x = focus(a, 'demon'); assert(score(a, 'demon') <= 70 && x && near(x.dps, 100 * 25.5 / 150, 1.2) && x.times[0] > 58 && x.times[0] < 62 && x.title === 'Keep your demon attacking' && !a.good.some(g => g.includes('demon')), [a.scores, a.focus]);
  const b = an(mk(t => t > 60 && t < 86, 400), s); assert(focus(b, 'demon') && near(focus(b, 'demon').dps, x.dps), 'also when the demon did more than the sim\'s in all');
  const c = an(mk(() => false, 60), s); assert(!focus(c, 'demon') && score(c, 'demon') === 100 && c.ev.notes.some(n => n.includes('It attacked all the time but hit for less (buffs, armor or talents)')) && !c.costNote.includes('luck'), [c.focus, c.ev.notes, c.costNote]);
  const n = an(new Fight(150).fill(75).done(), Object.assign({}, s, { demonMissing: true })); assert(n.focus[0].id === 'noDemon' && n.focus[0].title === 'Bring a demon' && n.focus[0].dps === 100 && n.focus[1].id === 'idle' && score(n, 'demon') === 0 && n.demon, [n.focus, n.scores]);
});
step('curve and windows: where the sim pulled away', () => {
  const low = (o, v) => { const r = reviewOf(100, 400); r.curve.windowLo = r.curve.mean.map(() => v === undefined ? 3500 : v); return Object.assign(r, o); };
  const A = an(new Fight(100).fill(40).wait(20).fill(100).done(), simOf({ dps: 400, busy: 100 }), low()), w = A.curve.worst;
  assert(w.length >= 1 && w.every(x => x.from >= 34 && x.to <= 66 && x.why[0].startsWith('nothing cast for')) && w[0].behind > 3000, w);
  assert(!an(new Fight(100).fill(40).wait(20).fill(100).done(), simOf({ dps: 400, busy: 100 }), reviewOf(100, 400)).curve.worst.length && !an(new Fight(100).fill(40).wait(20).fill(100).done(), simOf({ dps: 400, busy: 100 }), low(null, 0)).curve.worst.length, 'not without the low end of the sim, not above it');
  const unlucky = new Fight(100); for (let t = 0; t < 100; t += 2.5) unlucky.bar('shadowBolt', 2.5).hit('shadowBolt', t + 2.5, t > 40 && t < 60 ? 100 : 1000); assert(!an(unlucky.done(), simOf({ dps: 400, busy: 100 }), low()).curve.worst.length, 'weak hits alone are no mistake');
  const why = (f, sim) => { const x = an(f.done(), simOf(Object.assign({ dps: 400, busy: 100 }, sim)), low({ curve: Object.assign(reviewOf(100, 500).curve, { windowLo: new Array(101).fill(1e6) }) })).curve.worst.map(y => y.why.join()).join('; '); return x; };
  assert(why(new Fight(100).fill(100).dot('corruption', [[0, 40], [70, 99]]), { uptime: { corruption: 99 } }).includes('Corruption down'), 'a DoT down');
  const dd = new Fight(100).fill(80); dd.r.deaths.push({ t: 80, until: 100 }); assert(why(dd).includes('dead for'), 'dead');
  const pt = new Fight(100).fill(100); for (let t = 1; t < 100; t += 2) if (t < 30 || t > 60) pt.hit('firebolt', t, 10, { pet: 7 }); assert(why(pt, { petDmg: 5000 }).includes('your demon stood still'), 'the demon');
  assert(near(A.phases[0].simDps, 400, 1) && near(A.phases[2].simDps, 400, 1), A.phases);
  const z = an(new Fight(100).fill(100).done(), simOf({ dps: 400, busy: 100 }), reviewOf(100, 400)); assert(!z.curve.worst.length);
  const off = reviewOf(100, 400); off.curve.mean = off.curve.mean.slice(1); assert(near(an(new Fight(100).fill(100).done(), simOf({ dps: 400 }), off).phases[0].simDps, 400, 1), 'a curve without a 0 in front');
  const long = an(new Fight(4000).fill(4000).done(), simOf({ dps: 400, dur: 1800, busy: 1800 }), reviewOf(1800, 400)); assert(long.curve.you.length <= 1802 && long.curve.step === 3 && long.gaps.length === 0);
});
step('the boss\'s health: below 35%', () => {
  const hp = []; for (let t = 0; t <= 100; t += 2) hp.push({ t, pct: 100 - 0.8 * t });
  const A = an(new Fight(100, { bossHp: { known: true, list: hp } }).fill(100).done(), simOf({ dps: 400 })); assert(near(A.phases[2].from, 82) && A.phases[2].name.includes('35%') && !A.notes.some(n => n.includes('health is not')), A.phases);
  const B = an(new Fight(100, { bossHp: { known: true, list: hp.slice(0, 20) }, kill: false, bossPct: 70 }).fill(100).done(), simOf({ dps: 400 })); assert(B.phases.length === 2 && near(B.phases[1].to, 100), B.phases);
  const C = an(new Fight(16).fill(16).done(), simOf({ dps: 400, dur: 16 })); assert(C.phases.length === 2, C.phases);
});
step('a log without casts: reasons, no zeros', () => {
  const f = new Fight(100, { noCasts: true }); for (let t = 2.5; t <= 100; t += 2.5) f.hit('shadowBolt', t, 1000); f.dot('corruption', [[1, 20, [1, 5]], [40, 58]]).mana([[99, 5000]]);
  const A = an(f.done(), simOf({ dps: 3000, busy: 100, uptime: { corruption: 95 } }), reviewOf(100, 3000));
  for (const k of ['gaps', 'waits', 'stopped', 'cooldowns', 'opener', 'mana', 'procs', 'split']) assert(A[k] === null && A.why[k], k);
  assert(score(A, 'activity') === null && score(A, 'cooldowns') === null && score(A, 'mana') === null && score(A, 'dots') !== null && dot(A, 'corruption').lostTicks === null && focus(A, 'dot:corruption') && A.spells[0].casts === null && A.phases[0].active === null, A.scores);
  const B = an(Object.assign(f.done(), { debuffsRebuilt: true }), simOf({ dps: 3000 })); assert(B.dots === null && B.why.dots, B.why);
});
step('no sim: the facts of the log, no numbers that need it', () => {
  const f = new Fight(100).fill(50).bar('shadowBolt', 2.4, { stopped: true }).dot('corruption', [[0, 28, [0, 10]]]).now('corruption', { t: 1 }).now('corruption', { t: 3 }).now('corruption', { t: 5 }).now('corruption', { t: 10 }).buff('shadowTrance', [[20, 30]]); f.r.deaths.push({ t: 90, until: 100 });
  for (const game of ['forever', 'classic']) {
    const A = an(Object.assign(f.done(), { game }), null);
    assert(A.focus.length >= 4 && A.focus.every(x => x.dps === null) && A.focus[0].id === 'idle' && focus(A, 'dead') && focus(A, 'stopped') && focus(A, 'early:corruption') && A.split === null && A.luck === null && score(A, 'activity') !== null && score(A, 'dots') === null && A.phases.every(p => p.simDps === null && p.simActive === null) && A.dots.every(d => d.simUptime === null) && A.opener.sim === null, A.focus);
    assert(!/about \d+ DPS/.test(A.text), A.text);
  }
});
step('raids: a late first cast, two Warlocks on the curse, Amplify Curse, adds and several bosses', () => {
  // first cast at 0:06: its own row, and "Keep casting" names another pause, not 0:00
  const f = new Fight(101); f.at = 6; f.fill(50).wait(4).fill(101);
  const A = an(f.done(), simOf({ dps: 400, busy: 101, dur: 101 })), o = focus(A, 'opener'), k = focus(A, 'idle');
  assert(o && o.title === 'Begin sooner after the pull' && o.detail.startsWith('First cast at 0:06; the sim starts at once') && o.dps > 0, A.focus);
  assert(!k || (!k.detail.includes('from 0:00') && k.detail.includes('after your first cast')), k);
  const n = an(f.done(), null); assert(focus(n, 'opener') && focus(n, 'opener').dps === null, 'no sim: said without a number');
  // another Warlock's curse took yours off: no "Keep Curse of the Elements up", a tip to agree
  const both = { id: 1, name: 'Curse of the Elements', share: 0.998, mine: true, other: true };
  const c = new Fight(100, { bossDebuffs: { known: true, list: [both] }, otherCoe: true, warlocks: 2 }).now('curseOfElements', { t: 0.3 }); c.at = 1.8; c.fill(100).dot('curseOfElements', [[0.3, 0.9]]);
  const C = an(c.done(), simOf({ dps: 3000, busy: 100, uptime: { curseOfElements: 99.8 } })), t = focus(C, 'coeTwice');
  assert(!focus(C, 'coe') && t && t.title === 'Agree who keeps Curse of the Elements up' && t.times.length === 1, C.focus);
  // Bane, Amplify Curse, Bane again: a row of its own, no ticks lost
  const g = new Fight(100).now('baneOfAgony', { t: 0 }).now('amplifyCurse', { t: 3, offGcd: true, target: null }).now('baneOfAgony', { t: 3.5 }); g.fill(100).dot('baneOfAgony', [[0, 100, [0, 3.5, 27.5, 51.5, 75.5]]]);
  [27.5, 51.5, 75.5].forEach(x => g.now('baneOfAgony', { t: x }));
  const G = an(g.done(), simOf({ dps: 3000, busy: 100, uptime: { baneOfAgony: 95 } }));
  assert(focus(G, 'amplify') && focus(G, 'amplify').title === 'Amplify Curse before the Bane' && !focus(G, 'early:baneOfAgony') && dot(G, 'baneOfAgony').lostTicks === 0 && dot(G, 'baneOfAgony').amplified === 1, G.focus);
  // 20 s on an add: the gap of the DoT meanwhile is not shown, the time judged is said
  const m = new Fight(100).fill(30).fill(50, { target: ADD }).fill(100).dot('corruption', [[0, 30], [50, 100]]);
  const M = an(m.done(), simOf({ dps: 3000, busy: 100, uptime: { corruption: 95 } }));
  assert(!focus(M, 'dot:corruption') && dot(M, 'corruption').gaps.length === 0 && dot(M, 'corruption').judgedUptime === 1 && score(M, 'dots') >= 95 && /judged/.test(A.scores.concat(M.scores).find(x => x.id === 'dots').text + M.scores.find(x => x.id === 'dots').text), [M.focus, dot(M, 'corruption')]);
  // adds: the boss alone in the text, "better than" from the boss alone
  const ad = new Fight(100).fill(70).fill(100, { target: ADD });
  const D = an(ad.done(), simOf({ dps: 1000, busy: 100, sorted: [200, 250, 300, 350] }));
  assert(/on the boss alone 280 DPS, 28%/.test(D.text) && /\(boss alone\)/.test(D.text) && D.notes.some(x => x.includes('on the boss alone: 28% of the sim')), D.text);
  const cmp = compare({ record: ad.done(), sim: simOf({ dps: 1000, busy: 100 }) }, { record: new Fight(100).fill(100).done(), sim: simOf({ dps: 1000, busy: 100 }) }, SPELLS);
  const bp = cmp.rows.find(x => x.id === 'bossPct'); assert(bp && bp.a === '28%' && bp.b === '40%' && cmp.rows.find(x => x.id === 'pct').label === 'Share of the sim, adds counted', cmp.rows);
  // two bosses: a DoT on each, each named
  const B2 = { id: 51, inst: 1, name: 'Second', boss: true }, two = new Fight(100, { bosses: [{ id: 50 }, { id: 51 }] }).fill(50).fill(100, { target: B2 }).dot('corruption', [[0, 50]]).dot('corruption', [[50, 100]], B2);
  const W = an(two.done(), simOf({ dps: 3000, busy: 100, uptime: { corruption: 95 } }));
  assert(W.ev.dotsJudged && !focus(W, 'dot:corruption') && dot(W, 'corruption').bosses.length === 2 && near(dot(W, 'corruption').uptime, 1), dot(W, 'corruption'));
  // Wracks cut short: "Let Wrack run longer", the shortest moments, ticks per cast in the spells
  const wf = new Fight(120); for (let i = 0; i < 40; i++) { const t0 = wf.at; wf.bar('wrack', 2.8, { channel: true }); for (let j = 1; j <= 2; j++) wf.hit('wrack', t0 + j, 300, { tick: true }); }
  wf.dot('corruption', [[0, 120]]);
  const WS = simOf({ dps: 2000, dur: 120, busy: 120, manaPerTap: 600, uptime: { corruption: 110 }, byKey: { wrack: { casts: 20, dmg: 36000, ticks: 120 } }, spells: Object.assign({}, simOf().spells, { wrack: { tickDmg: 300, ticks: 6, tickEvery: 1, duration: 6, cast: 0 } }) });
  const WA = an(wf.done(), WS), wr = focus(WA, 'channel:wrack'), ws = WA.spells.find(x => x.key === 'wrack');
  assert(wr && wr.title === 'Let Wrack run longer' && wr.detail.startsWith('Your Wracks gave 2.0 ticks each') && wr.detail.includes('The shortest at 0:00') && wr.times.length >= 4 && near(ws.ticksPerCast, 2) && near(ws.simTicksPerCast, 6) && near(ws.perCast, 600), [wr, ws]);
  return o.detail;
});
step('zero, short, empty and broken fights', () => {
  const s = simOf();
  for (const r of [new Fight(0).done(), new Fight(100).done(), new Fight(10).fill(10).done(), {}, { dur: NaN, casts: null, totals: {} }, { dur: 30, casts: [null, {}, { t: NaN }, { t: 1, key: 'corruption' }, { t: 2 }], dmg: [null, {}, { t: 1 }, { t: 3, key: 'x' }], debuffs: [null, {}, { key: 'corruption' }, { key: 'corruption', intervals: [null, { start: 1 }] }, { key: 'immolate', intervals: [{ start: NaN }] }], deaths: [null, {}], mana: [null, {}], bosses: [null], buffs: [null, { key: 'shadowTrance', intervals: [null, {}] }], used: [null], pets: [null], petHits: { first: 'x', gaps: [null, {}] }, bossHp: { known: true, list: [null] } }]) for (const sim of [s, null]) for (const rev of [null, {}, reviewOf(10, 5), { curve: { mean: [1, NaN] }, rates: { shadowBolt: null }, replay: {} }]) an(r, sim, rev);
  checkA(analyze(null)); checkA(analyze({})); checkA(analyze({ record: null, sim: 5, review: 'x', ev: 3 }, null)); sane(reviewText(null, null, null), 'text'); assert(reviewText({}, {}, {}).length < 1500);
  const z = an(new Fight(100).fill(60).done(), simOf({ busy: NaN, spells: null, uptime: null, byKey: null, sorted: null, sample: [null, {}, { t: 1 }], lifeTaps: undefined, gcd: NaN, petDmg: NaN })); assert(z.scores.length === 6);
  const sh = an(new Fight(10).fill(10).done(), s); assert(sh.scores.filter(x => x.score !== null).map(x => x.id).join() === 'survival' && !sh.focus.length && !sh.good.length);
});
step('hostile names are only text, and never in the chat message', () => {
  const evil = '<img src=x onerror=alert(1)> @everyone https://evil.example `x` *b*\n' + FLIP + 'abc' + chr(0xd83d, 0xdc80).repeat(90);
  const f = new Fight(100, { name: evil, player: { id: 1, name: '@here', server: evil } }).fill(50).hit('__proto__', 5, 10).hit('constructor', 5, 10).hit('toString', 6, 10).dot('__proto__', [[0, 50]]).dot('hasOwnProperty', [[0, 50]]).now('constructor', { t: 60 });
  f.r.dmg.push({ t: 5, key: 'other:9', id: 9, name: evil, amount: 5000, hit: 'hit', tick: false, pet: null, target: { id: 50, inst: 1, name: evil, boss: true } });
  f.r.casts.push({ t: 70, end: 73, key: null, id: 9, name: evil, target: null, status: 'stopped', instant: false, channel: false, offGcd: false, missed: false, mana: null });
  f.r.used = [{ id: 9, name: evil, t: 5 }, { id: 1, name: '__proto__', t: 6 }]; f.r.buffs.push({ key: '__proto__', name: evil, intervals: [{ start: 0, end: 5 }] });
  const r = f.done(); for (const sim of [simOf({ dps: 900, busy: 100 }), null]) {
    const A = an(r, sim); assert(!/[@<>`*|]|:\/\//.test(A.text) && !A.text.includes(FLIP), A.text); JSON.stringify(A);
    const names = [...A.spells.map(s => s.name), ...A.cooldowns.map(c => c.name), ...A.stopped.map(s => s.name)]; assert(names.every(n => n.length <= 60 && !n.includes('\n') && !n.includes(FLIP)), names);
    const c = compare({ record: r, sim, ev: A.ev, A }, { record: new Fight(100).fill(100).done(), sim: null }, SPELLS); sane(c, 'compare'); const all = c.text + c.names.a + c.caveats.join(''); assert(c.text.length <= 600 && !all.includes('\n') && !all.includes(FLIP));
    sane(raidReview([{ record: r, sim }]), 'raid');
  }
  assert(({}).dps === undefined && ({}).casts === undefined);
});
step('caps with very long logs', () => {
  const f = new Fight(1700, { name: 'x'.repeat(500) }); for (let i = 0; i < 400; i++) { f.bar('shadowBolt', 2.5).hit('shadowBolt', f.at, 1000).wait(1.7); if (i % 3 === 0) f.bar('immolate', 1, { stopped: true }); }
  const ap = []; for (let t = 0; t < 1700; t += 10) ap.push(t); f.dot('corruption', [[0, 1700, ap]]).dot('baneOfAgony', ap.map(t => [t, t + 4])); for (let i = 0; i < 120; i++) f.r.deaths.push({ t: i * 14 + 1, until: i * 14 + 2 }); for (let i = 0; i < 80; i++) f.hit('other:' + i, i, 5);
  f.buff('shadowTrance', ap.filter(t => t % 20 === 0).map(t => [t, t + 10])); for (let i = 0; i < 90; i++) f.r.used.push({ id: i, name: 'Thing ' + i, t: i });
  const A = an(f.done(), simOf({ dps: 3000, dur: 1700, busy: 1690, uptime: { corruption: 1600, baneOfAgony: 1600 } }), reviewOf(1700, 3000)); assert(A.gaps.length === 12 && dot(A, 'corruption').applications.length === 60 && A.stopped.length === 40 && A.spells.length === 30 && A.text.length <= 1500);
});

// ---------------------------------------------------------------------------------------------------------------------
// two fights, all fights
// ---------------------------------------------------------------------------------------------------------------------
function flip(c) {
  const turn = v => (v === 'a' ? 'b' : v === 'b' ? 'a' : v), rows = c.rows.map(r => ({ id: r.id, label: r.label, a: r.b, b: r.a, av: r.bv, bv: r.av, better: turn(r.better) }));
  const swap = o => { const x = {}; Object.keys(o).forEach(k => { const m = /^([ab])([A-Z].*)$/.exec(k); x[k === 'a' ? 'b' : k === 'b' ? 'a' : m ? turn(m[1]) + m[2] : k] = k === 'better' ? turn(o[k]) : o[k]; }); return x; };
  return { names: swap(c.names), rows, dots: c.dots.map(swap), spells: c.spells.map(swap), opener: c.opener && swap(c.opener), curve: c.curve && swap(c.curve) };
}
const sorted = v => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v);
const same = (x, y) => JSON.stringify(sorted(x)) === JSON.stringify(sorted(y));
function cmp(a, b) {
  const before = JSON.stringify([a, b]), c = compare(a, b, SPELLS), d = compare(b, a, SPELLS);
  assert(JSON.stringify([a, b]) === before, 'the inputs were changed');
  sane(c, 'compare');
  for (const k of ['names', 'rows', 'dots', 'spells', 'opener', 'curve', 'text', 'caveats']) assert(k in c, k);
  const pick = x => ({ names: x.names, rows: x.rows, dots: x.dots, spells: x.spells, opener: x.opener, curve: x.curve });
  const tie = /first$/.test(c.names.a), l = flip(c), r = pick(d);
  if (tie) { delete l.names; delete r.names; }
  for (const k of Object.keys(r)) assert(same(l[k], r[k]), 'not symmetric: ' + k + ' ' + JSON.stringify(l[k]).slice(0, 400) + ' / ' + JSON.stringify(r[k]).slice(0, 400));
  if (!tie) assert(c.text === d.text, c.text + ' / ' + d.text);
  assert(c.caveats.length === d.caveats.length && c.text.length <= 600 && c.rows.length <= 25 && c.spells.length <= 24 && c.dots.length <= 10 && c.caveats.length <= 8);
  return c;
}
step('two fights next to each other, both ways round', () => {
  const s = simOf({ dps: 900, busy: 100, uptime: { corruption: 95 } });
  const full = { record: new Fight(100, { player: { id: 1, name: 'Anna', server: '' } }).fill(100).dot('corruption', [[0, 96]]).mana([[0, 4000], [99, 500]]).done(), sim: s };
  const half = { record: new Fight(100, { player: { id: 2, name: 'Bert', server: '' } }).fill(60).bar('shadowBolt', 2, { stopped: true }).dot('corruption', [[0, 40, [0, 10]]]).done(), sim: s };
  const c = cmp(full, half), row = id => c.rows.find(r => r.id === id);
  assert(c.names.a === 'Anna' && row('dps').better === 'a' && row('activity').better === 'a' && row('dots').better === 'a' && row('dur').better === null && c.dots[0].better === 'a' && c.dots[0].bEarly === 3 && c.text.includes('Anna did') && c.opener.same > 5 && c.curve.a.length === 101, c);
  const longer = { record: new Fight(200, { player: { id: 3, name: 'Dora', server: '' } }).fill(60).bar('shadowBolt', 2, { stopped: true }).fill(200).dot('corruption', [[0, 190, [0, 10]]]).done(), sim: Object.assign({}, s, { dur: 200, busy: 200 }) }, lg = cmp(half, longer), lr = id => lg.rows.find(r => r.id === id);
  assert(lg.perMinute && lr('stopped').label === 'Casts stopped a minute' && near(lr('stopped').bv, 0.3) && near(lr('stopped').av, 0.6) && lr('early').label.endsWith('a minute') && lr('taps').label === 'Life Taps a minute' && lg.hint.includes('per minute') && !c.perMinute && lg.dots[0].bEarly === 0.9, [lg.rows, lg.dots]);
  const near1 = { record: new Fight(100, { player: { id: 4, name: 'Emil', server: '' } }).fill(95).dot('corruption', [[0, 96]]).done(), sim: s }, nr = cmp(full, near1); assert(nr.rows.find(r => r.id === 'dps').better === null && nr.rows.find(r => r.id === 'pct').better === null && nr.text.includes('luck alone can make that much') && nr.hint.includes('twice the spread'), [nr.text, nr.rows.slice(0, 3)]);
  const bare = o => ({ record: new Fight(100, { player: { id: 5, name: o.n, server: '' } }).fill(o.u).done(), sim: null }); assert(cmp(bare({ n: 'A', u: 100 }), bare({ n: 'B', u: 98 })).rows[0].better === null && cmp(bare({ n: 'A', u: 100 }), bare({ n: 'B', u: 80 })).rows[0].better === 'a' && cmp(bare({ n: 'A', u: 100 }), bare({ n: 'B', u: 80 })).hint.includes('fixed margin'));
  const same1 = cmp(full, full); assert(same1.rows.every(r => r.better === null) && same1.text.startsWith('Both did about the same') && !same1.caveats.length, same1);
  const other = { record: new Fight(200, { name: 'Onyxia', kill: false, size: 10, game: 'classic', auras: { known: true, list: [{ id: 1, name: 'Arcane Intellect', share: 1 }, { id: 2, name: 'Mark of the Wild', share: 0.9 }] } }).fill(150).fill(200, { target: ADD }).done(), sim: null };
  const d = cmp(full, other); assert(['different versions', 'different bosses', 'long', 'is a wipe', 'Only one of them', 'buffs of only one', 'adds', 'Groups of'].every(t => d.caveats.some(x => x.toLowerCase().includes(t.toLowerCase()))), d.caveats);
  const e = cmp(Object.assign({}, full, { sim: Object.assign({}, s, { buildName: 'Fire Demo', gear: { sp: 500 } }) }), Object.assign({}, half, { sim: Object.assign({}, s, { buildName: 'Wrack DS', gear: { sp: 300 } }) })); assert(e.caveats.some(x => x.startsWith('Different builds')) && e.caveats.some(x => x.startsWith('Different gear')), e.caveats);
  const no = new Fight(100, { noCasts: true, player: { name: 'Cora' } }); for (let t = 2.5; t <= 100; t += 2.5) no.hit('shadowBolt', t, 700); const g = cmp(full, { record: no.done(), sim: s }); assert(g.rows.find(r => r.id === 'activity').b === '-' && g.rows.find(r => r.id === 'activity').better === null && g.opener.b === null && g.caveats.some(x => x.includes('no casts')), g.rows);
  for (const x of [null, {}, { record: null }, { record: {} }]) { sane(compare(x, full), 'odd'); sane(compare(x, x), 'odd'); }
  return c.text;
});
step('all fights of a raid', () => {
  const s = simOf({ dps: 1000, busy: 100, uptime: { corruption: 95 } }), mk = (i, until, o) => ({ record: new Fight(100, Object.assign({ uid: String(i), name: 'Boss ' + i, start: i * 1000 }, o)).fill(until).dot('corruption', [[0, until]]).done(), sim: s });
  const list = [mk(1, 50), mk(2, 60), mk(3, 80), mk(4, 95), { record: new Fight(5, { uid: '5', start: 5000 }).done(), sim: null }, null, {}], before = JSON.stringify(list), r = raidReview(list, SPELLS); sane(r, 'raid'); assert(JSON.stringify(list) === before);
  assert(r.matrix.cols.length === 5 && r.matrix.rows.length === r.matrix.cells.length && r.matrix.cells.every(x => x.length === 5 && x[4] === null && x[0] !== null) && r.matrix.rows[0].id === 'idle', r.matrix);
  assert(r.focus[0].id === 'idle' && r.focus[0].count === 4 && r.focus[0].detail.includes('Boss 1') && r.best.name === 'Boss 4' && r.worst.name === 'Boss 1' && r.trend === null && r.scores.length === 6 && r.scores[0].list.length === 5 && r.scores[0].list[4].score === null && near(r.scores[0].score, 71, 1), [r.focus, r.best, r.worst, r.trend, r.scores[0]]);
  // the evening: six kills at least, and more than the fights vary among themselves
  const eve = (l, o) => raidReview(l.map((u, i) => mk(i, u, o)), SPELLS).trend;
  const up = eve([50, 52, 50, 90, 92, 90]); assert(up && up.change > 10 && up.text.startsWith('You got better') && up.text.includes('6 kills'), up); assert(eve([90, 92, 90, 50, 52, 50]).text.startsWith('You got worse'));
  assert(eve([50, 52, 90, 92, 90]) === null && eve([50, 90, 60, 95, 55, 90]) === null && eve([80, 80, 80, 82, 82, 82]) === null && eve([50, 52, 50, 90, 92, 90], { kill: false }) === null, 'too few, too different, too small, wipes');
  const n = raidReview(list.map(x => (x && x.record ? { record: x.record, sim: null } : x))); sane(n, 'raid'); assert(n.best && n.best.pct === null && n.best.score !== null && n.matrix.cells.every(x => x.every(v => v === null)), n.best);
  sane(raidReview([]), 'empty'); sane(raidReview(null), 'nothing'); assert(raidReview([mk(1, 50)]).trend === null && raidReview(new Array(90).fill(mk(1, 50))).matrix.cols.length === 60);
  return r.focus[0].detail + ' ' + up.text;
});

// ---------------------------------------------------------------------------------------------------------------------
// fights of the sim, written down as a log
// ---------------------------------------------------------------------------------------------------------------------
const VENDOR = path.join(ROOT, 'vendor', 'warlock-sim');
const read = p => { const s = fs.readFileSync(p, 'utf8'); return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s; };
let WL = null;
{
  const ctx = { console, Math, JSON, Date, btoa: s => Buffer.from(s, 'binary').toString('base64'), atob: s => Buffer.from(s, 'base64').toString('binary'), escape, unescape, encodeURIComponent, decodeURIComponent };
  ctx.window = ctx;
  vm.createContext(ctx);
  try { JSON.parse(read(path.join(VENDOR, 'manifest.json'))).files.forEach(f => vm.runInContext(read(path.join(VENDOR, f)), ctx, { filename: f })); WL = ctx.WL; } catch (e) { bad++; console.log('FAIL the sim could not be loaded: ' + e.message); }
}
// The page's own sim worker, run here: one job, its answer.
function worker(message) {
  let out = null, error = null;
  const todo = [], g = { console, location: { search: '' }, setTimeout: f => todo.push(f), postMessage: m => { if (m.type === 'done') out = m; if (m.type === 'error') error = m.message; } };
  g.self = g;
  g.XMLHttpRequest = function () { this.open = (m, url) => { this.url = url; }; this.send = () => { this.status = 200; this.responseText = read(path.join(ROOT, 'js', this.url.split('?')[0])); }; };
  g.importScripts = (...list) => list.forEach(p => vm.runInContext(read(path.join(ROOT, 'js', p.split('?')[0])), g, { filename: p }));
  vm.createContext(g);
  vm.runInContext(read(path.join(ROOT, 'js', 'sim-worker.js')), g, { filename: 'sim-worker.js' });
  g.onmessage({ data: Object.assign({ id: 1 }, message) });
  while (todo.length) todo.shift()();
  if (!out) throw new Error('the sim worker: ' + error);
  return JSON.parse(JSON.stringify(out));
}
const petKey = k => ({ 'pet:melee': 'petMelee', 'pet:firebolt': 'firebolt', 'pet:lashOfPain': 'lashOfPain', 'pet:brand': 'demonicBrand' })[k] || 'petOther';
const upKey = k => (k === 'coe' ? 'curseOfElements' : k.startsWith('dot:') ? k.slice(4) : null);
function recordOf(r, dur, o) {
  const f = new Fight(dur, Object.assign({ bossHp: { known: true, list: Array.from({ length: Math.floor(dur) + 1 }, (v, t) => ({ t, pct: 100 - 100 * t / dur })) } }, o)), log = r.log, max = Math.max(1, ...log.map(l => l.mana || 0));
  log.forEach((l, i) => {
    if (l.type === 'racial' && l.spell === 'Blood Fury') f.now('bloodFury', { t: l.t, offGcd: true, target: null });
    if (l.type === 'consumable') f.r.used.push({ id: 5, name: String(l.spell), t: l.t });
    if (l.type !== 'cast' || /^(summon:|demonicSacrifice|felDomination)/.test(l.spell)) return;
    let end = l.t + (l.channel || l.castTime || 0);
    if (l.channel) for (let j = i + 1; j < log.length; j++) if (((log[j].type === 'clip' || log[j].type === 'recast') && log[j].spell === l.spell && log[j].t > l.t) || (log[j].type === 'cast' && log[j].t > l.t)) { end = Math.min(end, log[j].t); break; }
    const missed = log.some(x => x.type === 'miss' && x.spell === l.spell && Math.abs(x.t - Math.max(l.t, l.channel ? l.t : end)) < 1.2);
    f.r.casts.push({ t: l.t, end, key: l.spell, id: 1, name: nameOf(l.spell), target: l.spell === 'lifeTap' ? null : BOSS, status: 'done', instant: end === l.t, channel: !!l.channel, offGcd: false, missed, mana: l.mana === undefined ? null : l.mana });
    if (l.mana !== undefined && l.mana !== null) f.r.mana.push({ t: l.t, mana: l.mana, max });
  });
  f.r.casts.sort((a, b) => a.t - b.t);
  let all = 0;
  log.forEach(l => {
    const pet = !!l.spell && l.spell.startsWith('pet:');
    if (l.type === 'miss') f.hit(pet ? petKey(l.spell) : l.spell, l.t, 0, { hit: l.resisted ? 'resist' : 'miss', pet: pet ? 7 : null });
    if (!(l.dmg > 0)) return;
    all += l.dmg;
    f.hit(pet ? petKey(l.spell) : l.spell, l.t, l.dmg, { tick: l.type === 'tick', hit: l.crit ? 'crit' : 'hit', pet: pet ? 7 : null });
  });
  const rest = r.total - all;                                  // what the log does not hold: the demon's swings
  if (rest > 1 && r.petDmg > 0) { const n = Math.floor(dur / 2); for (let i = 0; i < n; i++) f.hit('petMelee', 1 + 2 * i, rest / n, { pet: 7 }); }
  else if (rest > 1) f.hit('other', dur / 2, rest);
  f.r.dmg.sort((a, b) => a.t - b.t);
  f.r.mana.push({ t: dur, mana: r.endMana, max });
  for (const k of Object.keys(r.auras)) {
    const key = upKey(k);
    if (key) f.dot(key, r.auras[k].map(iv => [iv[0], iv[1], [iv[0]].concat(f.r.casts.filter(c => c.key === key && !c.missed && c.end > iv[0] + 0.3 && c.end < iv[1] - 0.05).map(c => c.end))]));
    else if (['shadowTrance', 'decimation', 'bloodFury'].includes(k)) f.buff(k, r.auras[k]);
  }
  return f.done();
}
// A review made here from the sim's own fights.
function makeReview(b, cfg, dur, sim) {
  const mean = new Array(dur + 1).fill(0), all = [], N = 30, rates = {}, st = { gained: 0, used: 0 };
  for (let i = 0; i < N; i++) {
    const r = WL.simulateOnce(b, 'orc', cfg, { seed: 9000 + 77 * i, duration: dur, log: true }), rec = recordOf(r, dur), per = new Array(dur + 1).fill(0);
    rec.dmg.forEach(d => { per[Math.min(dur, Math.ceil(d.t))] += d.amount; if (d.tick || d.pet) return; const x = rates[d.key] || (rates[d.key] = { n: 0, hits: 0, crits: 0, dmg: 0 }); x.n++; if (d.amount > 0) { x.hits++; x.dmg += d.amount; if (d.hit === 'crit') x.crits++; } });
    let s = 0; const one = []; per.forEach((v, t) => { s += v; mean[t] += s / N; one.push(s); }); all.push(one);
    st.gained += r.log.filter(l => l.type === 'proc' && l.spell === 'shadowTrance').length / N;
  }
  const out = {}; Object.keys(rates).forEach(k => { const x = rates[k]; out[k] = { critPct: x.hits ? 100 * x.crits / x.hits : 0, missPct: 100 * (x.n - x.hits) / x.n, avgHit: x.hits ? x.dmg / x.hits : 0, avgTick: 0, perCast: x.dmg / x.n, castSeconds: 1.5 }; });
  const windowLo = mean.map((v, t) => { if (t < 10) return 0; const l = all.map(x => x[t] - x[t - 10]).sort((x, y) => x - y); return l[Math.floor(0.1 * l.length)]; });
  return { step: 1, curve: { mean, lo: mean, hi: mean, windowLo }, mana: { mean: [] }, rates: out, cooldowns: {}, procs: { shadowTrance: st }, execute: { pct: 35, dpsBefore: 1, dpsAfter: 1 }, replay: { ok: true, dps: sim.dps, sd: sim.sd, sorted: sim.sorted, skipped: 0, reason: null, byKey: {} } };
}
if (WL) {
  const DUR = 150, made = {};
  const setup = b => {
    if (made[b.key]) return made[b.key];
    const cfg = WL.applyPageDefaults(JSON.parse(JSON.stringify(WL.DEFAULT_CONFIG))); cfg.fight.durationVarPct = 0; cfg.fight.durationVarSec = 0; cfg.gearMode = 'preBis'; cfg.fight.duration = DUR; cfg.fight.targets = 1; cfg.fight.multiDot = false;
    const sim = worker({ type: 'run', job: { character: { buildKey: b.key, race: 'orc' }, dur: DUR, iterations: 200 } }).sim;
    return (made[b.key] = { cfg, sim, review: makeReview(b, cfg, DUR, sim) });
  };
  const play = (b, seed) => recordOf(WL.simulateOnce(b, 'orc', setup(b).cfg, { seed, duration: DUR, log: true }), DUR);
  step('a perfect imitation of fights of the sim: 95 and more everywhere, nothing above 2% to work on', () => {
    const out = [];
    for (const b of WL.BUILDS) {
      const { sim, review } = setup(b);
      let low = 100, most = 0, rows = 0;
      for (const seed of [3, 11, 29, 57, 91, 123, 222]) {
        const rec = play(b, seed);
        for (const rev of [review, null]) {
          const A = an(rec, sim, rev);
          A.scores.forEach(s => { if (s.score !== null) { low = Math.min(low, s.score); assert(s.score >= 95, b.key + ' seed ' + seed + ': ' + s.title + ' ' + s.score + ' ' + s.text + JSON.stringify(A.cooldowns.map(c => [c.key, c.uses, c.simUses, c.possible, c.missed])) + JSON.stringify(A.mana.taps)); } });
          assert(score(A, 'activity') !== null && score(A, 'dots') !== null && score(A, 'mana') !== null && score(A, 'survival') === 100 && (score(A, 'demon') !== null) === !!b.pet, A.scores);
          if (A.curve) A.curve.worst.forEach(w => assert(w.why.length, w));
          A.focus.forEach(f => { most = Math.max(most, 100 * (f.dps || 0) / A.ev.dps); rows++; assert((f.dps || 0) <= 0.02 * A.ev.dps, b.key + ' seed ' + seed + ': ' + JSON.stringify(f)); });
          assert(A.good.length >= 3, A.good);
        }
      }
      out.push(b.key + ' lowest ' + low + ', most ' + most.toFixed(1) + '%, ' + rows + ' rows');
    }
    return out.join('; ');
  });
  step('an idle half of a sim fight comes first, at the right time', () => {
    const out = [];
    for (const b of WL.BUILDS) {
      const { sim, review } = setup(b), rec = play(b, 3), f = new Fight(DUR);
      rec.casts = rec.casts.filter(c => c.t < DUR / 2); rec.dmg = rec.dmg.filter(d => d.t < DUR / 2 + 10); Object.assign(f.r, rec);
      const A = an(f.done(), sim, review), x = A.focus[0], all = A.focus.reduce((s, y) => s + (y.dps || 0), 0);
      assert(x.id === 'idle' && x.times.some(t => Math.abs(t - DUR / 2) < 4) && score(A, 'activity') <= 53 && x.dps <= 1.35 * (sim.dps - A.ev.dps) && A.curve.worst.some(w => w.to > DUR / 2 && w.why.length), b.key + JSON.stringify([A.focus, A.scores, A.curve.worst]));
      out.push(b.key + ' ' + x.dps + ' of ' + Math.round(all));
    }
    return out.join(', ');
  });
  step('one DoT, Conflagrate, or the Shadow Trance procs taken out of a sim fight', () => {
    const out = [];
    for (const b of WL.BUILDS) {
      const { sim, review } = setup(b);
      if (sim.uptime.corruption > 0.5 * DUR) {
        const rec = play(b, 11), f = new Fight(DUR), co = rec.debuffs.find(d => d.key === 'corruption'); co.intervals = [{ start: co.intervals[0].start, end: 40, applied: co.intervals[0].applied.filter(t => t < 24) }];
        rec.casts = rec.casts.filter(c => c.key !== 'corruption' || c.t < 24); rec.dmg = rec.dmg.filter(d => d.key !== 'corruption' || d.t < 41); Object.assign(f.r, rec);
        const A = an(f.done(), sim, review), x = focus(A, 'dot:corruption'); assert(x && x.times.some(t => Math.abs(t - 40) < 0.5) && score(A, 'dots') < 90, b.key + JSON.stringify([A.focus, A.scores, dot(A, 'corruption')]));
        out.push(b.key + ' Corruption ' + x.dps);
      }
      if (sim.byKey.conflagrate && sim.byKey.conflagrate.casts > 5) {
        const rec = play(b, 11), f = new Fight(DUR); rec.casts.forEach(c => { if (c.key === 'conflagrate' && c.t > 40) c.key = 'incinerate'; }); rec.dmg.forEach(d => { if (d.key === 'conflagrate' && d.t > 40) { d.key = 'incinerate'; d.amount *= 0.5; } }); Object.assign(f.r, rec);
        const A = an(f.done(), sim, review); assert(cd(A, 'conflagrate').missed >= 5 && score(A, 'cooldowns') < 80, A.cooldowns); out.push(b.key + ' Conflagrate ' + (focus(A, 'cd:conflagrate') ? focus(A, 'cd:conflagrate').dps : 'no row'));
      }
      if (review.procs.shadowTrance.gained > 2) {
        const rec = play(b, 11), f = new Fight(DUR); rec.casts = rec.casts.filter(c => c.key !== 'shadowBolt'); rec.buffs.forEach(x => { if (x.key === 'shadowTrance') x.intervals = x.intervals.map(iv => ({ start: iv.start, end: Math.min(DUR, iv.start + 10) })); }); Object.assign(f.r, rec);
        const A = an(f.done(), sim, review); assert(A.procs[0].wasted >= 3 && A.procs[0].used === 0, A.procs); out.push(b.key + ' procs ' + A.procs[0].wasted);
      }
    }
    return out.join(', ');
  });
  step('with the review the page itself makes of these fights', () => {
    if (!/'review'/.test(read(path.join(ROOT, 'js', 'sim-worker.js')))) return 'not there yet';
    const out = [];
    for (const b of WL.BUILDS) {
      const { sim } = setup(b), rec = play(b, 29);
      const log = { casts: rec.casts.filter(c => c.target || c.key === 'lifeTap').map(c => [c.t, c.end, c.key, c.missed ? 'miss' : '']), petOut: !!b.pet, pet: b.pet, sacrifice: b.sacrifice, items: {} };
      const review = worker({ type: 'review', job: { character: { buildKey: b.key, race: 'orc' }, dur: DUR, iterations: 60, log } }).sim, A = an(rec, sim, review);
      assert(review.replay && review.curve.mean.length === A.curve.you.length, b.key + ' ' + (review.curve.mean.length - A.curve.you.length));
      assert(A.scores.every(x => x.score === null || x.score >= 95) && A.focus.every(x => (x.dps || 0) <= 0.02 * A.ev.dps), b.key + JSON.stringify([A.scores, A.focus, A.cooldowns]));
      assert(A.luck && Math.abs(A.luck.dps) < 0.15 * A.ev.dps && A.phases.every(p => p.simDps > 0) && A.spells.filter(x => x.simCrit !== null).length >= 3 && (A.split || A.why.split), [A.luck, A.why]);
      A.cooldowns.filter(c => c.simUses !== null && c.uses).forEach(c => assert(Math.abs(c.uses - c.simUses) < 4, c));
      out.push(b.key + ': ' + (A.split ? 'luck ' + A.split.luck.toFixed(0) + ', play ' + A.split.play.toFixed(0) : A.why.split) + ', crits and misses ' + A.luck.dps + ', ' + A.cooldowns.length + ' cooldowns' + (b === WL.BUILDS[0] ? ' ' + JSON.stringify(A.cooldowns.map(c => [c.name, c.uses, c.simUses])) : ''));
    }
    return out.join('; ');
  });
  step('two fights of the sim next to each other, and a raid of them', () => {
    const [b, c] = WL.BUILDS, x = { record: Object.assign(play(b, 3), { player: { id: 1, name: 'Anna' } }), sim: setup(b).sim, review: setup(b).review }, y = { record: Object.assign(play(c, 7), { player: { id: 2, name: 'Bert' } }), sim: setup(c).sim };
    const r = cmp(x, y); assert(r.caveats.some(t => t.startsWith('Different builds')), r.caveats);
    const raid = raidReview([3, 11, 29, 57].map((s, i) => ({ record: Object.assign(play(b, s), { uid: String(i), start: i }), sim: setup(b).sim, review: setup(b).review })), SPELLS); sane(raid, 'raid'); assert(raid.focus.every(f => f.dps <= 0.02 * setup(b).sim.dps) && raid.scores.every(s => s.score === null || s.score >= 95));
    return r.text;
  });
  step('the text of a review', () => {
    const b = WL.BUILDS[0], rec = play(b, 3), f = new Fight(DUR); rec.casts = rec.casts.filter(c => c.t < 60 || c.t > 90); rec.dmg = rec.dmg.filter(d => d.t < 70 || d.t > 92); Object.assign(f.r, rec);
    return '\n' + an(f.done(), setup(b).sim, setup(b).review).text.split('\n').map(l => '       ' + l).join('\n');
  });
}

console.log(bad ? 'FAIL: ' + bad + ' steps failed' : 'OK: ' + done + ' steps of the review pass');
process.exit(bad ? 1 : 0);
