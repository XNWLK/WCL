// All checks: tools/check-*.mjs side by side, and one end-to-end run per scenario of the fake Warcraft Logs
// (link -> report -> records -> character -> sim -> evaluation -> whole report).
//   node tools/check-all.mjs                 everything
// Runs at Idle priority with 4 threads, next to the check files (one at a time) with 3.
//   node tools/check-all.mjs --e2e           only the end-to-end runs
//   node tools/check-all.mjs --only raid     one scenario (prints more)
//   node tools/check-all.mjs --scenarios a,b several; --quiet: only problems
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker as Thread, isMainThread, parentPort } from 'node:worker_threads';
import { makeMockFetch, scenarioNames, loadWL, usualSet, BUILDS, BUFF_AURAS } from './mock-wcl.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : null;
const some = argv.includes('--scenarios') ? argv[argv.indexOf('--scenarios') + 1].split(',') : only ? [only] : null;
const quiet = argv.includes('--quiet');
const js = (f) => import(pathToFileURL(path.join(ROOT, 'js', f)).href);

// ---------- the page's sim worker, in this thread ----------
class FakeWorker {
  constructor() {
    const w = this, dir = path.join(ROOT, 'js');
    const read = (f) => fs.readFileSync(path.resolve(dir, String(f).split('?')[0]), 'utf8');
    const ctx = {
      console, setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout, performance, location: { search: '' }, structuredClone,
      XMLHttpRequest: class { open(m, u) { this.u = u; } send() { this.responseText = read(this.u); this.status = 200; } },
      postMessage: (m) => { const d = JSON.parse(JSON.stringify(m)); setTimeout(() => { if (!w.gone && w.onmessage) w.onmessage({ data: d }); }, 0); },
    };
    ctx.self = ctx;
    ctx.importScripts = (...l) => l.forEach((f) => vm.runInContext(read(f), ctx, { filename: String(f) }));
    vm.createContext(ctx);
    vm.runInContext(read('sim-worker.js'), ctx, { filename: 'sim-worker.js' });
    this.ctx = ctx;
  }
  postMessage(m) { const d = JSON.parse(JSON.stringify(m)); setTimeout(() => { if (!this.gone) this.ctx.self.onmessage({ data: d }); }, 0); }
  terminate() { this.gone = true; }
}

// ---------- one end-to-end run ----------
let M = null;
async function modules() {
  if (!M) {
    const [api, links, report, spells, character, simclient, evaluate, buffs] = await Promise.all(['api.js', 'links.js', 'report.js', 'spells.js', 'character.js', 'simclient.js', 'evaluate.js', 'buffs.js'].map(js));
    simclient.setWorkerFactory(() => new FakeWorker());
    const N = { api, links, report, spells, character, simclient, evaluate, buffs };
    // the review's parts, while they are not there yet their checks are skipped
    const maybe = async (f) => (fs.existsSync(path.join(ROOT, 'js', f)) ? js(f) : null);
    N.analyze = await maybe('analyze.js'); N.compare = await maybe('compare.js');
    N.review = typeof simclient.review === 'function' ? simclient.review : null;
    N.whatIf = typeof simclient.whatIf === 'function' ? simclient.whatIf : null;
    N.part = (name) => [N.analyze, N.compare].map((x) => x && x[name]).find((f) => typeof f === 'function') || null;
    M = N;
  }
  return M;
}

function noBadNumbers(v, where, bad, depth = 0) {
  if (depth > 8) return;
  if (typeof v === 'number' && !Number.isFinite(v)) bad.push(where);
  else if (Array.isArray(v)) v.slice(0, 400).forEach((x, i) => noBadNumbers(x, where + '[' + i + ']', bad, depth + 1));
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) noBadNumbers(v[k], where + '.' + k, bad, depth + 1);
}

// Opens a scenario the way the page does. Returns everything it made, for the expectations.
async function open(name, pick) {
  const m = await modules(), f = makeMockFetch({ scenario: name });
  const api = m.api.makeApi({ getToken: () => 'example-token', fetchFn: f, sleep: async () => {} });
  const link = m.links.parseLink(f.link);
  if (link.error) throw new Error('link: ' + link.error);
  const out = { f, truth: f.truth, players: [] };
  out.rep = await m.report.loadReport(api, link);
  for (const w of out.rep.warlocks) {
    const fights = out.rep.fights.filter((x) => x.encounterID > 0 && w.fights.includes(x.uid) && (!pick || pick.includes(x.uid)));
    if (!fights.length) continue;
    const list = await m.report.loadRecords(api, out.rep, fights, w.id, (p) => { if (p && !(p.done <= p.total)) throw new Error('progress ' + JSON.stringify(p)); });
    out.players.push({ w, fights, list: list.map((record) => ({ record })) });
  }
  return out;
}
async function judge(o, noSim) {
  const m = await modules();
  for (const p of o.players) {
    for (const x of p.list) {
      x.truth = o.truth.find((t) => t.player === p.w.id && t.uid === x.record.uid) || null;
      x.character = m.character.guessCharacter(x.record);
      x.sim = null;
      if (!noSim && m.character.simSupported(x.record) && x.character && x.character.buildKey) x.sim = await m.simclient.simulate({ record: x.record, character: x.character });
      x.ev = m.evaluate.evaluate(x.record, x.sim, m.spells.SPELLS);
      x.review = x.sim && m.review ? await m.review({ record: x.record, character: x.character }) : null;
      if (m.part('analyze')) { const before = JSON.stringify(x.record); x.A = m.part('analyze')({ record: x.record, sim: x.sim, review: x.review, ev: x.ev }, m.spells.SPELLS); x.pure = JSON.stringify(x.record) === before; }
    }
    p.raid = m.evaluate.evaluateRaid(p.list.map((x) => ({ record: x.record, sim: x.sim, ev: x.ev })), m.spells.SPELLS);
  }
  return o;
}

// what always has to hold
function always(o, t) {
  t.ok(!o.f.problems.length, 'requests the real API refuses: ' + [...new Set(o.f.problems)].slice(0, 3).join(' | '));
  t.ok(o.f.calls.every((c) => c.host === 'www.warcraftlogs.com' && !JSON.stringify(c.variables).includes('example-token')), 'token or host wrong');
  for (const p of o.players) for (const x of p.list) {
    const r = x.record, T = x.truth, at = p.w.name + ' ' + r.uid;
    const bad = []; noBadNumbers(r, 'record', bad); noBadNumbers(x.ev, 'ev', bad);
    t.ok(!bad.length, at + ': not a number: ' + bad.slice(0, 3).join(', '));
    if (!T) continue;
    t.near(r.totals.damage, T.total, 0.5, at + ' total damage');
    t.near(r.totals.own, T.own, 0.5, at + ' own damage');
    t.near(r.totals.pet, T.pet, 0.5, at + ' demon damage');
    t.near(r.totals.boss, T.bossDmg, 0.5, at + ' damage on the boss');
    t.near(r.dur, T.dur, 0.01, at + ' length');
    t.near(r.dps, T.total / T.dur, 0.2, at + ' dps');
    const casts = {};
    for (const c of r.casts) if (c.status === 'done' && c.key && !c.cut && !c.offGcd) casts[c.key] = (casts[c.key] || 0) + 1;
    for (const k of new Set([...Object.keys(T.casts), ...Object.keys(casts)])) t.ok((T.casts[k] || 0) === (casts[k] || 0), at + ' casts of ' + k + ': ' + (casts[k] || 0) + ', really ' + (T.casts[k] || 0));
    const stopped = r.casts.filter((c) => c.status === 'stopped').length;
    t.ok(Math.abs(stopped - T.stopped) <= T.deaths.length, at + ' stopped casts: ' + stopped + ', really ' + T.stopped);
    t.ok(r.deaths.length === T.deaths.length, at + ' deaths: ' + r.deaths.length + ', really ' + T.deaths.length);
    for (const d of r.debuffs) for (const iv of d.intervals) t.ok(iv.end >= iv.start && iv.end <= r.dur + 0.01, at + ' debuff interval of ' + d.key + ' ' + JSON.stringify(iv));
    logReview(r, T, t, at);
    if (x.review) reviewAlways(x, t, at);
    if (x.A) analysisAlways(x, t, at);
    for (const s of x.ev.facts) t.ok(typeof s.you === 'string' || typeof s.you === 'number', at + ' fact ' + s.id + ' has no value');
    const sum = x.ev.costs.reduce((a, c) => a + c.dps, 0);
    // a cost has the size of its cause: never more than the sim does at all, a demon's never more than the sim's demon
    const petMost = x.sim ? 1.05 * x.sim.petDmg / x.sim.dur : 0;
    if (x.sim) t.ok(x.ev.costs.every((c) => c.dps >= 0 && c.dps <= (/demon/i.test(c.id) ? petMost : x.sim.dps)) && sum <= x.sim.dps + 0.5, at + ' costs larger than their cause: ' + x.ev.costs.map((c) => c.id + ' ' + c.dps).join(', '));
    t.ok(x.ev.costs.every((c, i, a) => !i || a[i - 1].id === 'noDemon' || a[i - 1].dps >= c.dps), at + ' costs not sorted');
  }
}
// every text of a value: none may show the inside of the program
function badTexts(v, bad, where = '', depth = 0) {
  if (depth > 8) return;
  if (typeof v === 'string') { if (/\bundefined\b|\bNaN\b|\[object|\bInfinity\b|\bnull\b/.test(v)) bad.push(where + ': ' + v.slice(0, 80)); }
  else if (Array.isArray(v)) v.forEach((x, i) => badTexts(x, bad, where + '[' + i + ']', depth + 1));
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) badTexts(v[k], bad, where + '.' + k, depth + 1);
}
const part01 = (v) => v === null || v === undefined || (v >= -0.001 && v <= 100.001);

// the sim's side of a review
function reviewAlways(x, t, at) {
  const R = x.review, d = x.sim.dur || x.record.dur, c = R.curve, bad = [];
  noBadNumbers(R, 'review', bad); t.ok(!bad.length, at + ' review, not a number: ' + bad.slice(0, 3).join(', '));
  t.ok(R.step === 1 && c && c.mean.length >= d - 1 && c.mean.length <= d + 2 && c.lo.length === c.mean.length && c.hi.length === c.mean.length, at + ' curve of ' + (c && c.mean.length) + ' seconds for ' + d);
  t.ok(c.mean.every((v, i, a) => !i || v >= a[i - 1] - 1e-6), at + ' the curve falls');
  t.ok(c.mean.every((v, i) => c.lo[i] <= c.hi[i] + 1e-6), at + ' band upside down');
  t.near(c.mean[c.mean.length - 1] / (x.sim.dps * d), 1, 0.04, at + ' the curve ends at the average');
  t.ok(R.mana && R.mana.mean.length === c.mean.length && R.mana.mean.every((v) => v >= -1), at + ' mana of the sim');
  for (const [k, v] of Object.entries(R.rates || {})) for (const f of ['critPct', 'missPct']) t.ok(part01(v[f]), at + ' ' + k + ' ' + f + ' ' + v[f]);
  const r = R.replay;
  t.ok(r && typeof r.ok === 'boolean' && (r.ok || (typeof r.reason === 'string' && r.reason.length > 8)), at + ' replay without an answer or a reason: ' + JSON.stringify(r && { ok: r.ok, reason: r.reason }));
  if (r && r.ok) t.ok(r.dps > 0 && r.sd >= 0 && Array.isArray(r.sorted) && r.sorted.every((v, i, a) => !i || v >= a[i - 1]), at + ' replay ' + r.dps);
}

// what has to hold for every analysis, in every scenario
function analysisAlways(x, t, at) {
  const A = x.A, r = x.record, T = x.truth, bad = [], txt = [];
  t.ok(x.pure, at + ' analyze() changed the record');
  noBadNumbers(A, 'A', bad); t.ok(!bad.length, at + ' analysis, not a number: ' + bad.slice(0, 3).join(', '));
  badTexts(A, txt); t.ok(!txt.length, at + ' analysis, text ' + txt.slice(0, 2).join(' | '));
  const list = (v) => (Array.isArray(v) ? v : []);
  t.ok(list(A.scores).every((y) => y.id && y.title && typeof y.text === 'string' && y.text.length > 5 && (y.score === null || (y.score >= 0 && y.score <= 100))), at + ' scores ' + JSON.stringify(A.scores).slice(0, 160));
  t.ok(Array.isArray(A.focus) && A.focus.length <= 5 && A.focus.every((y, i, l) => y.id && y.title && typeof y.detail === 'string' && (y.dps === null || y.dps === undefined || (y.dps >= 0 && (!i || l[i - 1].dps == null || l[i - 1].dps >= y.dps - 1e-9)))), at + ' focus ' + JSON.stringify(A.focus).slice(0, 200));
  t.ok(list(A.focus).every((y) => list(y.times).every((q) => q >= -3.01 && q <= r.dur + 0.01)), at + ' focus times');
  t.ok(!list(A.focus).some((y) => /luck|crit/i.test(y.id) || /unlucky|bad luck/i.test(y.title)), at + ' luck is called a mistake: ' + list(A.focus).map((y) => y.id).join());
  t.ok(Array.isArray(A.good) && A.good.length <= 4, at + ' good');
  if (!x.sim) { t.ok(!A.split && !A.luck, at + ' split or luck without a sim'); t.ok(!A.curve || !list(A.curve.sim).length, at + ' a sim curve without a sim'); }
  for (const k of ['split', 'curve', 'phases', 'opener', 'gaps', 'waits', 'stopped', 'dots', 'cooldowns', 'procs', 'mana', 'luck', 'demon']) if (A[k] === null) t.ok(A.why && typeof A.why[k] === 'string' && A.why[k].length > 10, at + ' ' + k + ' is missing without a reason');
  if (A.split) { const S = A.split; if (S.replay != null) { t.near(S.luck, S.you - S.replay, 0.2, at + ' luck'); t.near(S.play, S.sim - S.replay, 0.2, at + ' play'); } const one = x.review && x.review.replay && x.review.replay.left && x.review.replay.left.casts > 0 && Number.isFinite(x.review.replay.youBossDps); t.near(S.you, one ? x.review.replay.youBossDps : r.dps, 0.6, at + ' your dps in the split' + (one ? ' (main target alone)' : '')); }
  if (A.curve && list(A.curve.you).length) {
    const y = A.curve.you; t.ok(y.every((v, i) => !i || v >= y[i - 1] - 1e-6), at + ' your curve falls');
    t.near(y[y.length - 1], r.totals.damage, 0.02 * r.totals.damage + 1, at + ' end of your curve');
    t.ok(list(A.curve.worst).every((w) => w.to > w.from && w.to <= r.dur + 1.01), at + ' worst windows');
  }
  t.ok(list(A.phases).every((p) => p.to >= p.from - 1e-9 && p.to <= r.dur + 0.01), at + ' phases');
  t.ok(list(A.gaps).length <= 12 && list(A.gaps).every((g) => g.to >= g.from && g.seconds >= 0 && g.to <= r.dur + 0.01), at + ' gaps');
  t.ok(list(A.dots).every((d) => [d.uptime, d.simUptime].every((u) => u == null || (u >= 0 && u <= 1.0001)) && list(d.applications).length <= 60), at + ' dots');
  t.ok(list(A.procs).every((p) => p.gained >= 0 && (p.used == null || p.used + (p.wasted || 0) <= p.gained + 0.01)), at + ' procs ' + JSON.stringify(A.procs));
  t.ok(list(A.cooldowns).every((c) => c.uses >= 0 && (c.possible == null || c.possible >= c.uses)), at + ' cooldowns ' + JSON.stringify(list(A.cooldowns).filter((c) => c.possible < c.uses)).slice(0, 200));
  if (r.noCasts) t.ok(!A.waits && !list(A.gaps).length && !list(A.stopped).length, at + ' judged by casts that are not in the log');
  if (!r.mana.length) t.ok(!A.mana, at + ' mana out of nothing');
  if (T && T.hp && (T.hp.mode === 'none' || T.hp.mode === 'zero')) t.ok(JSON.stringify(A.phases || '').length > 0, at + ' phases');
  const text = M.part('reviewText');
  if (text) { const s = text(A, x.ev, r), b = []; badTexts(s, b); t.ok(typeof s === 'string' && s.length > 20 && s.length < 1500 && !/^\s*\|/m.test(s), at + ' review text: ' + (s && s.length)); t.ok(!b.length, at + ' ' + b[0]); }
}

// what the reviews need from the log
function logReview(r, T, t, at) {
  t.ok(r.dmg.every((d) => typeof d.resisted === 'number' && d.resisted >= 0 && (d.hp === null || (d.hp >= 0 && d.hp <= 100))), at + ' resisted or health of a hit');
  if (T.hp) {
    t.near(r.dmg.reduce((a, d) => a + d.resisted, 0), T.resisted, 0.5, at + ' resisted');
    const known = T.hp.mode === 'points' || T.hp.mode === 'percent';
    t.ok(r.bossHp.known === known && (r.bossHp.list.length > 0) === known, at + ' boss health known: ' + r.bossHp.known);
    const off = r.bossHp.list.filter((x) => Math.abs(x.pct - T.hpAt(x.t)) > (T.hp.mode === 'percent' ? 0.6 : 0.2));
    t.ok(!off.length, at + ' boss health: ' + JSON.stringify(off[0]) + ', really ' + (off[0] && T.hpAt(off[0].t)));
    t.ok(r.bossHp.list.length <= 600 && r.bossHp.list.every((x, i, l) => !i || x.t > l[i - 1].t), at + ' boss health line');
  } else t.ok(!r.bossHp.known && !r.bossHp.list.length, at + ' boss health out of nothing');
  // the demon
  const times = (T.petTimes || []).slice().sort((a, b) => a - b), G = r.petHits, rest = [...times, T.dur].map((x, i) => [i ? times[i - 1] : 0, x]).filter(([a, b]) => b - a > 4.0005);
  if (times.length) {
    t.near(G.first, times[0], 0.002, at + ' first hit of the demon'); t.near(G.last, times[times.length - 1], 0.002, at + ' last hit of the demon');
    t.ok(G.gaps.length === rest.length && G.gaps.every((g, i) => Math.abs(g.from - rest[i][0]) < 0.002 && Math.abs(g.to - rest[i][1]) < 0.002), at + ' demon gaps ' + JSON.stringify(G.gaps) + ', really ' + JSON.stringify(rest));
  } else t.ok(G.first === null && G.last === null && !G.gaps.length, at + ' a demon out of nothing');
  // waits
  t.ok(r.casts.every((c) => c.wait === null || (c.wait >= 0 && c.wait <= r.dur)), at + ' waits');
  if (T.waits && !r.noCasts) {
    const mine = r.casts.filter((c) => !c.offGcd && c.t >= 0), real = new Map(T.waits.map((w) => [w.key + '@' + w.t.toFixed(2), w]));
    let off = 0, n = 0, sum = 0, really = 0, worst = '';
    for (const c of mine) {
      const w = real.get(c.key + '@' + c.t.toFixed(2)); if (!w) continue;
      n++; if ((w.wait === null) !== (c.wait === null)) { off++; worst = worst || c.key + '@' + c.t + ': ' + c.wait + ', really ' + w.wait; continue; }
      if (w.wait === null) continue;
      sum += c.wait; really += w.wait;
      if (Math.abs(c.wait - w.wait) > 0.08) { off++; worst = worst || c.key + '@' + c.t + ': ' + c.wait + ', really ' + w.wait; }
    }
    t.ok(n >= 0.85 * mine.length, at + ' casts found again: ' + n + ' of ' + mine.length);
    t.ok(off <= Math.max(1, 0.03 * n), at + ' ' + off + ' of ' + n + ' waits are wrong: ' + worst);
    t.near(sum, really, 1 + 0.03 * T.dur, at + ' waits together');
  }
}

const sorted = (o) => Object.entries(o || {}).filter(([, n]) => n > 0).sort((a, b) => (a[0] < b[0] ? -1 : 1));
const buildTalents = (key) => loadWL().BUILDS.find((b) => b.key === key).talents;
const one = (o) => o.players[0].list[0];
const costs = (x) => x.ev.costs.map((c) => c.id + ' ' + c.dps).join(', ') || 'none';
const top = (x) => (x.ev.costs[0] || {}).id;
const has = (x, re) => x.ev.costs.some((c) => re.test(c.id));
const fact = (x, id) => x.ev.facts.find((f) => f.id === id);

async function buffsOf(x, t, mode) {
  const m = await modules();
  t.ok(x.record.auras && Array.isArray(x.record.auras.list), 'record.auras is missing');
  t.ok(x.character.buffMode === mode, 'buffMode ' + x.character.buffMode + ', expected ' + mode);
  const b = m.buffs.buffsFrom(x.record);
  for (const a of x.record.auras.list) t.ok(a.share >= 0 && a.share <= 1, 'share of ' + a.name + ': ' + a.share);
  return b;
}
async function withMode(x, buffMode) { const m = await modules(); return m.simclient.simulate({ record: x.record, character: Object.assign({}, x.character, { buffMode }) }); }

// the analysis next to what the mock really did; skipped while js/analyze.js is not there
const row = (l, key) => (Array.isArray(l) ? l.find((y) => y.key === key) : null);
const focusIds = (x) => (x.A ? x.A.focus.map((y) => y.id + ' ' + y.dps).join(', ') : '');
const score = (x, id) => (x.A.scores.find((y) => y.id === id) || {}).score;
const reviewExpect = {
  perfect(o, t) {
    const x = one(o), A = x.A, sum = A.focus.reduce((a, y) => a + (y.dps || 0), 0);
    t.ok(sum <= 0.06 * x.sim.dps, 'perfect play is told to work on ' + sum.toFixed(1) + ' DPS: ' + focusIds(x));
    for (const id of ['activity', 'dots']) t.ok(score(x, id) === null || score(x, id) === undefined || score(x, id) >= 85, 'perfect play scores ' + id + ' ' + score(x, id));
    if (A.split && A.split.replay != null) t.ok(Math.abs(A.split.play) < 0.05 * x.sim.dps, 'perfect play split ' + JSON.stringify(A.split));
    if (x.review) t.ok(x.review.replay.ok, 'replay of a sim fight: ' + x.review.replay.reason);
    if (x.review) t.say('replay ' + Number(x.review.replay.dps).toFixed(0) + ', skipped ' + x.review.replay.skipped + ', focus ' + (focusIds(x) || 'none'));
    if (x.review && x.review.replay.ok) t.near(x.review.replay.dps / x.sim.dps, 1, 0.06, 'replay of a sim fight');
  },
  beginFirst(o, t) { reviewExpect.perfect(o, t); },
  idleHalf(o, t) { const x = one(o); t.ok(x.A.focus.some((y) => /idle|gap|wait|activ|cast/i.test(y.id)), 'focus ' + focusIds(x)); t.ok(x.A.gaps.some((g) => g.seconds > 60), 'gaps ' + JSON.stringify(x.A.gaps)); },
  stopped(o, t) { const x = one(o); t.ok(Math.abs(x.A.stopped.length - Math.min(40, x.truth.stopped)) <= 1, 'stopped ' + x.A.stopped.length + ', really ' + x.truth.stopped); },
  earlyRecasts(o, t) { const x = one(o), d = row(x.A.dots, 'corruption'); t.ok(d, 'no Corruption'); if (d) t.ok(Math.abs(d.lostTicks - x.truth.earlyTicks) <= 4, 'ticks lost ' + d.lostTicks + ', really ' + x.truth.earlyTicks); },
  death(o, t) { const x = one(o); t.ok(!x.A.gaps.some((g) => !g.dead && g.from < 85 && g.to > 95), 'the time dead is a gap: ' + JSON.stringify(x.A.gaps)); t.ok(x.A.waits.total < 40, 'waits ' + JSON.stringify(x.A.waits)); },
  dotResisted(o, t) { const d = row(one(o).A.dots, 'corruption'); t.ok(d && d.resists >= 1, 'resists ' + JSON.stringify(d && d.resists)); },
  procWasted(o, t) { const x = one(o), p = row(x.A.procs, 'shadowTrance'), T = x.truth.procs.shadowTrance; t.ok(p && p.gained === T.gained && Math.abs(p.used - T.used) <= 1 && Math.abs(p.wasted - (T.gained - T.used)) <= 1, 'Shadow Trance ' + JSON.stringify(p) + ', really ' + JSON.stringify(T)); },
  cooldownsHeld(o, t) { const x = one(o); for (const k of ['conflagrate', 'shadowburn']) { const c = row(x.A.cooldowns, k); t.ok(c && c.uses === x.truth.uses[k].length && c.possible > c.uses, k + ' ' + JSON.stringify(c) + ', really ' + x.truth.uses[k].length); } t.ok(score(x, 'cooldowns') == null || score(x, 'cooldowns') < 85, 'score for cooldowns ' + score(x, 'cooldowns')); t.say('focus ' + focusIds(x)); },
  manaDry(o, t) { const x = one(o), m = x.A.mana; t.ok(m && m.low <= 3, 'lowest mana ' + (m && m.low)); t.ok(x.A.gaps.some((g) => g.seconds > 9), 'gaps ' + JSON.stringify(x.A.gaps)); t.say('focus ' + focusIds(x) + '; dry ' + JSON.stringify(m && m.dry)); },
  tapsHigh(o, t) { const x = one(o), m = x.A.mana; t.ok(m && m.taps.filter((y) => y.over).length >= x.truth.extra.tapsHigh, 'taps ' + JSON.stringify(m && m.taps).slice(0, 200)); },
  demonGaps(o, t) { const x = one(o), d = x.A.demon, g = d && (Array.isArray(d.gaps) ? d.gaps.length : d.gaps); t.ok(g === 2, 'gaps of the demon ' + JSON.stringify(d).slice(0, 200)); t.say('focus ' + focusIds(x) + '; demon score ' + score(x, 'demon')); },
  longWaits(o, t) { const x = one(o), w = x.A.waits, real = x.truth.waits.filter((y) => y.wait !== null); t.near(w.total, real.reduce((a, y) => a + y.wait, 0), 3, 'waits together'); t.ok(Math.abs(w.over - real.filter((y) => y.wait > 0.3).length) <= 3, 'waits over 0.3 s: ' + w.over + ', really ' + real.filter((y) => y.wait > 0.3).length); t.say('focus ' + focusIds(x)); },
  lateStart(o, t) { const x = one(o); t.ok(x.A.opener.you.every((y) => y.t >= 5), 'opener ' + JSON.stringify(x.A.opener.you.slice(0, 2))); t.ok(!x.sim || x.A.focus.length, 'nothing to work on'); t.say('focus ' + focusIds(x)); },
  unlucky(o, t) { const x = one(o); if (x.A.luck && x.truth.extra.critsTaken > 10) t.ok(x.A.luck.crits.got < x.A.luck.crits.expected, 'crits ' + JSON.stringify(x.A.luck.crits)); if (x.A.split && x.A.split.replay != null) t.ok(Math.abs(x.A.split.play) < 0.06 * x.sim.dps, 'bad luck counts as play: ' + JSON.stringify(x.A.split)); t.ok(x.A.focus.reduce((a, y) => a + (y.dps || 0), 0) <= 0.06 * x.sim.dps, 'bad luck to work on: ' + focusIds(x)); },
  hpNone(o, t) { t.ok(/time|unknown|not/i.test(JSON.stringify([one(o).A.phases, one(o).A.notes])), 'nothing said about the missing health'); },
  async compare(o, t) {
    const m = await modules(), cmp = m.part('compare'), all = o.players.flatMap((p) => p.list);
    if (!cmp) return;
    for (const a of all) for (const b of all) {
      const C = cmp(a, b), bad = [], txt = []; noBadNumbers(C, 'C', bad); badTexts(C, txt);
      t.ok(!bad.length && !txt.length, 'compare: ' + bad.concat(txt).slice(0, 2).join(' | '));
      t.ok(Array.isArray(C.rows) && C.rows.length >= 3 && C.rows.every((q) => q.id && q.label), 'rows ' + JSON.stringify(C.rows).slice(0, 120));
      t.ok(Array.isArray(C.dots) && Array.isArray(C.spells), 'compare: dots, spells');
      const D = cmp(b, a);
      t.ok(C.rows.every((q) => { const z = D.rows.find((y) => y.id === q.id); return !z || (String(z.a) === String(q.b) && String(z.b) === String(q.a)); }), 'compare the other way round');
      const text = JSON.stringify([C.text, C.caveats]) || '';
      if (Math.abs(a.record.dur - b.record.dur) > 15) t.ok(/long|length|short|second/i.test(text), 'nothing said about the length: ' + text.slice(0, 200));
      if (a.character.buildKey !== b.character.buildKey) t.ok(/build|talent/i.test(text), 'nothing said about the build: ' + text.slice(0, 200));
    }
  },
};
// tools of the raid view and the what-if list
async function raidAlways(o, t) {
  const m = await modules(), f = m.part('raidReview');
  for (const p of o.players) {
    if (!f || !p.list.every((x) => x.A)) continue;
    const R = f(p.list.map((x) => ({ record: x.record, sim: x.sim, ev: x.ev, A: x.A }))), bad = [], txt = [];
    noBadNumbers(R, 'raidReview', bad); badTexts(R, txt);
    t.ok(!bad.length && !txt.length, 'raid review: ' + bad.concat(txt).slice(0, 2).join(' | '));
    t.ok(R.matrix && R.matrix.cols.length === p.list.length && R.matrix.cells.length === R.matrix.rows.length && R.matrix.cells.every((c) => c.length === R.matrix.cols.length && c.every((v) => v === null || v >= 0)), 'matrix ' + JSON.stringify(R.matrix).slice(0, 160));
    t.ok(Array.isArray(R.focus), 'raid focus');
  }
}
async function whatIfCheck(x, t) {
  const m = await modules(); if (!m.whatIf || !x.sim) return;
  const W = await m.whatIf({ record: x.record, character: x.character }), bad = []; noBadNumbers(W, 'whatIf', bad);
  t.ok(!bad.length, 'what if: ' + bad.slice(0, 3).join(', '));
  t.ok(W.rows.length > 4 && W.rows.every((q) => q.id && q.title && ['buffs', 'raid', 'stats', 'builds', 'race'].includes(q.group) && q.err >= 0), 'what if rows ' + JSON.stringify(W.rows.slice(0, 2)));
  t.near(W.base / x.sim.dps, 1, 0.05, 'what if: base');
  const st = W.rows.filter((q) => q.group === 'stats'); t.ok(st.length >= 4 && st.every((q) => q.delta > -2 * q.err - 1), 'stats ' + JSON.stringify(st.map((q) => [q.id, q.delta, q.err])));
  t.say('what if: ' + W.rows.map((q) => q.id + ' ' + q.delta.toFixed(0)).join(', ').slice(0, 300));
  return W;
}

const expect = {
  perfect(o, t, build) {
    const x = one(o), sum = x.ev.costs.reduce((a, c) => a + c.dps, 0);
    t.ok(x.character.buildKey === build, 'build guessed as ' + x.character.buildKey + ', really ' + build);
    t.ok(x.ev.judged && x.ev.dotsJudged, 'not judged');
    t.ok(x.character.sure && x.character.sure.talents && x.character.talents && JSON.stringify(sorted(x.character.talents)) === JSON.stringify(sorted(buildTalents(build))), 'talents not read from the log: ' + JSON.stringify(x.character.talents));
    t.ok(sum <= 0.02 * x.ev.simDps, 'perfect play costs ' + sum.toFixed(1) + ' of ' + x.ev.simDps.toFixed(1) + ': ' + costs(x));
    if (/^demo_pact/.test(build)) {
      const row = x.record.totals.byKey.demonicBrand, really = x.truth.byKey['pet:brand'] || 0;
      t.ok(really > 1000, 'the mock has no Demonic Brand damage'); t.near(row ? row.dmg : 0, really, 0.5, 'Demonic Brand');
      t.ok(x.record.debuffs.some((d) => d.id === 1293696), 'the Demonic Brand debuff is missing');
    }
    t.near(x.ev.dps / x.sim.dps, 1, 0.15, 'the fight next to the sim of it');
    t.say(x.ev.dps.toFixed(0) + ' / ' + x.sim.dps.toFixed(0) + ' (' + (100 * x.ev.dps / x.sim.dps).toFixed(0) + '%), costs: ' + costs(x));
  },
  beginFirst(o, t, build) { expect.perfect(o, t, build); },
  stoppedBegin(o, t) { expect.stopped(o, t); },
  idleHalf(o, t) {
    const x = one(o);
    t.ok(top(x) === 'idle', 'first cost: ' + costs(x));
    t.ok(x.ev.costs[0] && x.ev.costs[0].dps > 0.15 * x.ev.simDps, 'idle costs too little: ' + costs(x));
    t.say(x.ev.dps.toFixed(0) + ' / ' + x.sim.dps.toFixed(0) + '; ' + costs(x));
  },
  earlyRecasts(o, t) {
    const x = one(o), n = x.truth.early, early = fact(x, 'early');
    t.ok(n >= 4, 'the mock made only ' + n + ' early casts');
    t.ok(early && Math.abs(parseInt(early.you, 10) - n) <= 1, 'early recasts: ' + (early && early.you) + ', really ' + n);
    t.ok(early && Math.abs(Number((/(\d+) ticks? lost/.exec(early.you) || [])[1]) - x.truth.earlyTicks) <= 4, 'ticks lost: ' + (early && early.you) + ', really ' + x.truth.earlyTicks);
    t.say(n + ' early, ' + x.truth.earlyTicks + ' ticks; shown: ' + (early && early.you) + '; ' + costs(x));
  },
  stopped(o, t) {
    const x = one(o), f = fact(x, 'stopped');
    t.ok(f && parseInt(f.you, 10) >= x.truth.stopped - 1, 'stopped: ' + (f && f.you) + ', really ' + x.truth.stopped);
    t.ok(top(x) === 'stopped', 'first cost: ' + costs(x)); t.say(costs(x));
  },
  dotDropped(o, t) { const x = one(o); t.ok(has(x, /^dot:corruption$/) || x.ev.dps >= x.sim.dps, 'no cost for Corruption: ' + costs(x)); t.ok(fact(x, 'up:corruption') && fact(x, 'up:corruption').warn, 'no warning about Corruption'); t.say(costs(x)); },
  dotResisted(o, t) {
    const x = one(o), f = fact(x, 'resisted');
    t.ok(f, 'no fact about resisted casts');
    t.ok(x.record.casts.some((c) => c.key === 'corruption' && c.missed), 'the resisted Corruption is not marked as missed');
    t.say((f && f.you) + ' resisted; ' + costs(x));
  },
  death(o, t) {
    const x = one(o), d = x.record.deaths[0];
    t.ok(d && Math.abs(d.t - 75) < 0.1 && d.until > 104 && d.until < 110, 'death ' + JSON.stringify(d));
    t.ok(has(x, /^dead$/), 'no cost for being dead: ' + costs(x)); t.ok(!has(x, /^idle$/), 'the time dead counts as idle: ' + costs(x)); t.say(costs(x));
  },
  twoBosses(o, t) { const x = one(o); t.ok(x.record.bosses.length === 2, x.record.bosses.length + ' bosses'); const w = x.ev.dotWindow || {}, n = Array.isArray(w.bosses) ? w.bosses.length : w.bosses; t.ok(x.ev.dotsJudged && n === 2, 'DoTs on two bosses not judged together: ' + JSON.stringify({ judged: x.ev.dotsJudged, bosses: w.bosses })); /* since the raid round a DoT counts while on either boss */ t.ok(!has(x, /^dot:|^early:|^coe$/), costs(x)); t.say(costs(x)); },
  adds(o, t) { const x = one(o); t.ok(!x.ev.dotsJudged, 'DoTs judged with two thirds on adds'); t.ok(!has(x, /^dot:|^early:/), costs(x)); t.ok(x.record.totals.boss < 0.6 * x.record.totals.damage, 'damage on the boss'); },
  wipe(o, t) { const x = one(o); t.ok(x.record.kill === false, 'kill'); t.ok(x.ev.notes.some((n) => /wipe/i.test(n)), 'no note about the wipe'); t.ok(Math.abs(x.record.bossPct - 42.1) < 0.01, 'bossPct ' + x.record.bossPct); },
  petsApart(o, t) { t.ok(one(o).record.totals.pet > 0, 'no demon damage'); },
  auraHolder(o, t) { const x = one(o); t.ok(x.record.debuffs.some((d) => d.key === 'corruption'), 'no debuffs'); t.say('warnings: ' + (x.record.warnings.join(' ') || 'none')); },
  raid(o, t) {
    const p = o.players[0];
    t.ok(p.list.length === 15 && p.raid.rows.length === 15, p.list.length + ' fights, ' + p.raid.rows.length + ' rows');
    t.ok(p.raid.repeated.some((r) => r.id === 'idle' && r.count >= 3), 'repeated: ' + JSON.stringify(p.raid.repeated));
    t.ok(o.f.calls.length <= 40, o.f.calls.length + ' requests for 15 fights');
    t.ok(new Set(p.list.map((x) => x.record.uid)).size === 15, 'uids');
    t.say(o.f.calls.length + ' requests; ' + p.raid.repeated.map((r) => r.id + ' x' + r.count).join(', '));
  },
  dungeon(o, t) {
    const p = o.players[0];
    t.ok(p.list.map((x) => x.record.uid).join() === '1.2,1.4,1.5', p.list.map((x) => x.record.uid).join());
    t.ok(p.list.map((x) => x.record.name).join() === 'First Trainer,Second Trainer,Last Trainer', p.list.map((x) => x.record.name).join());
    t.ok(p.list.every((x) => x.record.bosses.length === 1 && x.record.bosses[0].name === x.record.name), 'bosses: ' + JSON.stringify(p.list.map((x) => x.record.bosses)));
    t.ok(p.fights.every((f) => f.isPull && f.parentName === 'Training Halls'), 'pulls');
    t.ok(p.list.every((x) => x.record.combatant), 'combatant info');
    t.say(p.list.map((x) => x.record.name + ' ' + x.ev.pct.toFixed(0) + '%').join(', '));
  },
  classic(o, t) {
    const x = one(o);
    t.ok(o.rep.game === 'vanilla', o.rep.game); t.ok(!fact(x, 'mana') && !has(x, /^taps$/), 'mana shown although the log has none: ' + JSON.stringify(fact(x, 'mana'))); t.ok(x.record.player.name === 'Opencoil', x.record.player.name); t.ok(!x.sim, 'a sim for Classic Era');
    t.ok(!x.ev.costs.length && !x.ev.judged && x.ev.simDps === null, 'costs without a sim'); t.ok(x.ev.facts.length >= 4, 'facts: ' + x.ev.facts.length);
    t.ok(/sim/i.test(x.ev.costNote + x.ev.notes.join()), 'no word about the missing sim');
    for (const k of ['searingPain', 'immolate', 'lifeTap', 'shadowburn', 'curseOfRecklessness']) t.ok(x.record.casts.some((c) => c.key === k), 'no cast of ' + k);
    t.ok(x.record.debuffs.some((d) => d.key === 'curseOfRecklessness'), 'Curse of Recklessness is not on the boss');
    t.say(x.ev.dps.toFixed(0) + ' dps; ' + x.ev.facts.map((f) => f.id + ' ' + f.you).join(', '));
  },
  dupPulls(o, t) {
    const p = o.players[0];
    t.ok(p.fights.map((f) => f.uid).join() === '1.2,1.3', 'fights ' + p.fights.map((f) => f.uid).join());
    t.ok(o.rep.fights.length === new Set(o.rep.fights.map((f) => f.uid)).size, 'the same fight twice: ' + o.rep.fights.map((f) => f.uid).join());
    t.say(p.list.map((x) => x.record.name + ' ' + x.ev.pct.toFixed(0) + '%').join(', '));
  },
  noCasts(o, t) {
    const [a, b] = o.players[0].list;
    t.ok(!a.record.noCasts && b.record.noCasts === true, 'noCasts: ' + a.record.noCasts + ', ' + b.record.noCasts);
    t.ok(b.record.totals.damage > 10000, 'damage'); t.ok(!has(b, /^idle$|^stopped$|^taps$|^early:/), 'judged by casts that are not in the log: ' + costs(b));
    t.ok(!b.ev.facts.some((f) => f.id === 'idle' && f.warn), 'idle time without casts: ' + JSON.stringify(fact(b, 'idle')));
    t.ok(b.ev.facts.concat(b.ev.notes, [b.ev.costNote]).some((x) => /cast/i.test(typeof x === 'string' ? x : x.label)), 'no word about the missing casts');
    t.ok(o.players[0].raid.rows.length === 2, 'rows');
    t.say('costs ' + costs(b) + '; ' + b.ev.costNote + ' ' + b.ev.notes.join(' '));
  },
  levelling(o, t) {
    const x = one(o);
    t.ok(!x.sim && !x.ev.judged && x.ev.simDps === null && !x.ev.costs.length, 'compared with the sim');
    t.ok(x.record.casts.some((c) => c.key === 'shadowBolt') && x.record.casts.some((c) => c.key === 'corruption'), 'low ranks are not known');
    t.ok(x.ev.facts.length >= 4, 'facts');
    t.say(x.ev.costNote + ' ' + x.ev.notes.join(' '));
  },
  wwwLink(o, t) { const x = one(o); t.ok(o.rep.game === 'forever', 'game ' + o.rep.game); t.ok(x.sim && x.ev.judged, 'no sim'); },
  foreverLink(o, t) { const x = one(o); t.ok(o.rep.game !== 'forever' && x.record.game !== 'forever', 'game ' + o.rep.game); t.ok(!x.sim && !x.ev.judged, 'a sim for Classic Era'); t.say('game ' + o.rep.game); },
  retAura(o, t) {
    const x = one(o), row = Object.values(x.record.totals.byKey).find((r) => r.name === 'Retribution Aura');
    t.ok(row && Math.abs(row.dmg - x.truth.aura) < 1 && row.casts === 0, 'Retribution Aura: ' + JSON.stringify(row) + ', really ' + x.truth.aura);
    t.ok(x.ev.spells.some((y) => y.name === 'Retribution Aura'), 'not among the spells'); t.ok(x.character.buildKey === 'wrack_ds', x.character.buildKey); t.say(costs(x));
  },
  // ---- buffs from the log ----
  async raidBuffed(o, t, build) {
    const x = one(o), b = await buffsOf(x, t, 'log');
    expect.perfect(o, t, build);
    t.ok(x.record.auras.at === 'pull', 'auras.at ' + x.record.auras.at);
    for (const k of Object.keys(BUFF_AURAS)) t.ok(b.buffs.concat(b.consumables).includes(k), k + ' is in the log but not on: ' + b.on.join(', '));
    t.ok(b.consumables.includes('wizardOil') && b.consumables.includes('majorSpellblasting') && b.consumables.includes('demonicRune'), 'oil, potion or rune: ' + b.consumables.join(', '));
    t.ok(b.debuffs && ['sunderArmor', 'faerieFire', 'judgementOfWisdom'].every((k) => b.debuffs.includes(k)), 'boss debuffs: ' + b.debuffs);
    const usual = await withMode(x, 'usual');
    t.near(x.sim.dps / usual.dps, 1, 0.05, 'sim with the log\'s full buffs next to the usual ones');
    t.say('log ' + x.sim.dps.toFixed(0) + ', usual ' + usual.dps.toFixed(0) + '; off: ' + b.off.join(', ') + '; unknown: ' + b.unknown.join(', '));
  },
  async unbuffed(o, t, build) {
    const says = [];
    for (const x of o.players[0].list) {
      const b = await buffsOf(x, t, 'log'), usual = await withMode(x, 'usual'), sum = x.ev.costs.reduce((a, c) => a + c.dps, 0);
      t.ok(x.character.buildKey === build, x.character.buildKey);
      const extra = b.buffs.concat(b.consumables, b.debuffs || []).filter((k) => k !== 'buildOil');
      t.ok(!extra.length, 'on although nothing is in the log: ' + extra.join(', '));
      t.ok(x.sim.dps < 0.85 * usual.dps, 'the sim does not drop: ' + x.sim.dps.toFixed(0) + ' next to ' + usual.dps.toFixed(0));
      t.near(x.ev.dps / x.sim.dps, 1, 0.12, x.record.name + ' next to the sim');
      t.ok(sum <= 0.02 * x.ev.simDps, x.record.name + ' costs ' + costs(x));
      says.push(x.ev.dps.toFixed(0) + ' / ' + x.sim.dps.toFixed(0) + ' (usual ' + usual.dps.toFixed(0) + ')');
    }
    t.say(says.join(', '));
  },
  async fading(o, t) {
    const x = one(o), b = await buffsOf(x, t, 'log'), share = (id) => (x.record.auras.list.find((a) => a.id === id) || {}).share;
    t.near(share(17628), 0.3, 0.01, 'share of the flask'); t.near(share(17539), 0.7, 0.01, 'share of the elixir');
    t.ok(JSON.stringify(b.partly.map((p) => [p.key, p.share])) === '[["flaskSupremePower",0.3],["greaterArcaneElixir",0.7]]' && !b.consumables.some((k) => /flaskS|greaterArcane/.test(k)), 'in part: ' + JSON.stringify(b.partly));
    t.ok(x.sim.buffsPartly.length === 2 && x.sim.buffsPartly.every((p) => x.sim.buffsUsed.includes(p.name)) && x.sim.buffsWeight > 0.3 && x.sim.buffsWeight < 0.7 && x.sim.notes.some((n) => /Up for a part of the fight/.test(n)), 'the sim: ' + JSON.stringify(x.sim.buffsPartly));
    t.near(x.ev.dps / x.sim.dps, 1, 0.12, 'next to the sim');
  },
  async runStart(o, t) {
    const has = (x, id) => x.record.auras.list.some((a) => a.id === id && a.share > 0.9);
    const later = await judge(await open('runStart', ['1.3']));
    for (const [what, x, flask] of [['first pull', o.players[0].list[0], true], ['last pull', o.players[0].list[1], false], ['last pull on its own', later.players[0].list[0], false]]) {
      t.ok(x && x.record.auras.known, what + ': not known'); if (!x) continue;
      t.ok(x.record.auras.at === 'run' || (flask && x.record.auras.at === 'pull'), what + ': at ' + x.record.auras.at);
      t.ok(has(x, 17628) === flask, what + ': the flask is ' + (flask ? 'missing' : 'still there')); t.ok(has(x, 25898) === !flask, what + ': Kings');
      t.ok(has(x, 23028), what + ': Arcane Brilliance');
      const b = await buffsOf(x, t, 'log');
      t.ok(b.consumables.includes('flaskSupremePower') === flask && b.buffs.includes('blessingOfKings') === !flask, what + ': on ' + b.on.join(', '));
      t.near(x.ev.dps / x.sim.dps, 1, 0.15, what + ' next to the sim');
    }
  },
  async noInfo(o, t) {
    const x = one(o); await buffsOf(x, t, 'usual');
    t.ok(x.record.auras.known === false, 'auras known without combatant info');
    t.near(x.ev.dps / x.sim.dps, 1, 0.12, 'next to the sim');
    t.ok(x.character.notes.some((n) => /buff/i.test(n)), 'no note about the buffs: ' + x.character.notes.join(' | '));
  },
  async otherCoe(o, t) {
    const x = o.players.find((y) => y.w.name === 'Voidella').list[0]; await buffsOf(x, t, 'log');
    const d = x.record.bossDebuffs.list.find((y) => y.id === 1311680);
    t.ok(x.record.bossDebuffs.known && d && d.mine === false && d.share > 0.95, 'Curse of the Elements of the other one: ' + JSON.stringify(x.record.bossDebuffs));
    t.ok(x.record.bossDebuffs.list.some((y) => y.id === 11597 && !y.mine), 'Sunder Armor');
    t.ok(!has(x, /^coe$/), 'the curse is held against you: ' + costs(x));
    t.ok(!(x.sim.byKey.curseOfElements && x.sim.byKey.curseOfElements.casts > 0.1), 'the sim casts the curse itself');
    t.near(x.ev.dps / x.sim.dps, 1, 0.12, 'next to the sim'); t.ok(x.ev.costs.reduce((a, c) => a + c.dps, 0) <= 0.02 * x.sim.dps, costs(x));
  },
  async worldBuff(o, t) {
    const x = one(o), b = await buffsOf(x, t, 'log');
    // the sim knows the world buff since v268 (its hidden auras 1304678 / 1304594 are on js/buffs.js); the dummy's blessing it does not
    // it has no effect in a raid instance: not counted in a raid fight (said so), counted in a group of 5
    const raid = Number(x.record.size) > 5, five = (await modules()).buffs.buffsFrom(Object.assign({}, x.record, { size: 5 }));
    t.ok(!b.unknown.some((n) => /Might of Stormwind|Warchief/.test(n)), 'the world buff is known');
    t.ok(raid ? !b.consumables.includes('worldBuff') && b.notes.some((n) => /no effect in a raid instance/.test(n)) && !x.sim.buffsUsed.some((n) => /Warchief/.test(n))
      : b.consumables.includes('worldBuff') && x.sim.buffsUsed.some((n) => /Warchief/.test(n)), 'world buff in a fight of ' + x.record.size + ': ' + b.consumables.join(', '));
    t.ok(five.consumables.includes('worldBuff'), 'world buff in a group of 5: ' + five.consumables.join(', '));
    t.ok(b.unknown.some((n) => /Training Dummy/.test(n)) && b.unknown.some((n) => /Arcane Elixir/.test(n)), 'unknown: ' + b.unknown.join(', '));
    t.ok(!b.unknown.includes('Demon Armor'), 'your own Demon Armor is listed as unknown');
    t.say('unknown: ' + b.unknown.join(', '));
  },
  // ---- for the reviews ----
  hpPercent(o, t) { const x = one(o); t.ok(x.record.bossHp.list.length > 30, x.record.bossHp.list.length + ' points of boss health'); },
  hpNone(o, t) { t.ok(one(o).record.dmg.every((d) => d.hp === null), 'health out of nothing'); },
  hpZero(o, t) { t.ok(one(o).record.dmg.every((d) => d.hp === null), 'health out of 0 of 0'); },
  procWasted(o, t) {
    const x = one(o), T = x.truth, b = x.record.buffs.find((y) => y.key === 'shadowTrance');
    t.ok(T.procs.shadowTrance && T.procs.shadowTrance.gained - T.procs.shadowTrance.used >= 2, 'the mock wastes ' + JSON.stringify(T.procs));
    t.ok(b && b.intervals.length === T.procs.shadowTrance.gained, 'Shadow Trance: ' + (b && b.intervals.length) + ', really ' + JSON.stringify(T.procs.shadowTrance));
    t.say(JSON.stringify(T.procs.shadowTrance));
  },
  cooldownsHeld(o, t) { const x = one(o); t.ok(x.truth.extra.cooldownsLeft >= 5, 'the mock left out ' + x.truth.extra.cooldownsLeft); for (const k of ['conflagrate', 'shadowburn']) t.ok(x.record.casts.filter((c) => c.key === k).length === x.truth.uses[k].length, 'uses of ' + k); t.say(costs(x)); },
  manaDry(o, t) { const x = one(o); t.near(Math.min(...x.record.mana.map((m) => m.mana)), x.truth.lowMana, 0.5, 'lowest mana'); t.ok(x.record.casts.some((c) => c.wait > 8), 'no long wait'); t.say(costs(x)); },
  tapsHigh(o, t) { const x = one(o); t.ok(x.record.casts.filter((c) => c.key === 'lifeTap' && c.mana >= 0.97 * x.record.mana[0].max).length >= x.truth.extra.tapsHigh, 'taps at full mana'); },
  demonGaps(o, t) { const g = one(o).record.petHits.gaps; t.ok(g.length === 2 && g[0].to - g[0].from > 14 && g[1].to - g[1].from > 9, JSON.stringify(g)); },
  demonStill(o, t) {
    const x = one(o), r = x.review.replay;
    t.ok(r.ok && r.petAway > 38 && r.petAway < 46 && r.demonDps > 0, 'the replay: demon away ' + r.petAway + ', ' + r.demonDps);
    t.ok(x.ev.dps - r.dps > -0.06 * x.sim.dps, 'a demon standing still is called luck: you ' + x.ev.dps.toFixed(0) + ', replay ' + r.dps.toFixed(0));
    t.say('you ' + x.ev.dps.toFixed(0) + ', replay ' + r.dps.toFixed(0) + ', sim ' + x.sim.dps.toFixed(0));
  },
  noDemon(o, t) {
    const x = one(o), r = x.review.replay;
    t.ok(x.sim.demonMissing === true && x.sim.petDmg > 0 && x.sim.dps > 800, 'the sim keeps its demon: ' + x.sim.dps.toFixed(0) + ' ' + x.sim.demonMissing);
    t.ok(r.ok && r.demonDps === 0 && r.dps < 0.9 * x.sim.dps, 'the replay has none: ' + r.reason + ' ' + r.dps);
    t.say('you ' + x.ev.dps.toFixed(0) + ', replay ' + Number(r.dps).toFixed(0) + ', sim ' + x.sim.dps.toFixed(0));
  },
  longWaits(o, t) {
    const x = one(o), long = x.record.casts.filter((c) => c.wait > 0.75).length, n = x.truth.extra.waitsAdded;
    t.ok(long >= 0.7 * n && long <= n + 3, long + ' long waits, really ' + n); t.say(long + ' of ' + n + '; ' + costs(x));
  },
  lateStart(o, t) { const x = one(o); t.ok(x.record.casts[0].t >= 5 && x.record.casts[0].wait === null, 'first cast ' + x.record.casts[0].t); t.ok(x.record.petHits.first >= 5 && x.record.petHits.gaps[0] && x.record.petHits.gaps[0].from === 0, 'demon ' + JSON.stringify(x.record.petHits)); },
  unlucky(o, t) { const x = one(o); t.ok(x.truth.extra.critsTaken > 10 || x.truth.build === 'wrack_ds', 'the mock took ' + x.truth.extra.critsTaken + ' crits'); t.say(x.ev.dps.toFixed(0) + ' / ' + x.sim.dps.toFixed(0) + '; ' + costs(x)); },
  compare(o, t) {
    // the page guesses a character from every loaded fight of the player, in the main view and in the comparison
    const calls = fs.readFileSync(path.join(ROOT, 'js', 'main.js'), 'utf8').match(/guessCharacter[(][^;]*;/g) || [];
    t.ok(calls.length === 2 && calls.every((c) => /records: (state[.]list[.]map|recordsOf[(])/.test(c)), 'guessCharacter with one fight only: ' + calls.join(' '));
    t.ok(o.players.length === 2 && o.players.map((p) => p.list.length).sort().join() === '2,3', o.players.map((p) => p.w.name + ' ' + p.list.length).join());
  },
  shortPull(o, t) { const x = one(o); t.ok(!x.sim || x.ev, 'evaluation'); },
  async filterRefused(o, t) { const x = one(o); t.ok(x.record.bossDebuffs, 'no bossDebuffs'); t.ok(x.ev.judged, 'not judged'); t.ok(o.f.calls.some((c) => c.variables.filterExpression), 'no filter was tried'); t.say('bossDebuffs known: ' + x.record.bossDebuffs.known); t.near(x.ev.dps / x.sim.dps, 1, 0.15, 'next to the sim'); },
  noWarlock(o, t) { t.ok(!o.rep.warlocks.length && !o.players.length, 'found a Warlock'); t.ok(o.rep.fights.length === 1, 'fights'); },
  noBoss(o, t) { t.ok(!o.players.length, 'trash taken for a boss'); },
  empty(o, t) { t.ok(!o.rep.fights.length && !o.players.length, 'fights in an empty report'); },
  twoWarlocks(o, t) {
    t.ok(o.players.length === 2, o.players.length + ' Warlocks');
    for (const p of o.players) {
      const x = p.list[0];
      t.ok(p.list.length === (p.w.name === 'Voidella' ? 1 : 2), p.w.name + ': ' + p.list.length + ' fights');
      t.ok(x.character.buildKey === x.truth.build, p.w.name + ' guessed as ' + x.character.buildKey);
      t.ok(x.record.debuffs.some((d) => d.key === 'siphonLife') === (x.truth.build === 'wrack_ds'), p.w.name + ': Siphon Life of the other one');
      for (const k of ['corruption', 'baneOfAgony', 'baneOfDoom']) {
        const n = x.record.debuffs.filter((d) => d.key === k).reduce((s, d) => s + d.intervals.reduce((q, iv) => q + Math.max(1, (iv.applied || []).length), 0), 0);
        const c = x.record.casts.filter((y) => y.key === k && y.status === 'done' && !y.missed).length;
        t.ok(Math.abs(n - c) <= 1, p.w.name + ' ' + k + ': applied ' + n + ', cast ' + c);
      }
      t.ok(x.record.dmg.every((d) => d.pet === null || x.record.pets.some((y) => y.id === d.pet)), p.w.name + ': a demon of the other one');
    }
  },
  twoLoose(o, t) { expect.twoWarlocks(o, t); },
  twoHolder(o, t) { expect.twoWarlocks(o, t); },
  odd(o, t) {
    const p = o.players.find((x) => x.w.name === '<b>Void</b>ella');
    t.ok(p, 'player lost'); if (!p) return;
    const x = p.list.find((y) => y.record.uid === '1'); t.ok(x, 'fight lost'); if (!x) return;
    t.ok(x.record.warnings.length > 0, 'no warning about odd lines');
    t.ok(({}).polluted === undefined && Object.keys(Object.prototype).length === 0 && Object.getPrototypeOf(x.record.totals.byKey) === Object.prototype, 'a prototype was changed');
    t.say(p.list.length + ' fights; ' + x.record.warnings.join(' '));
  },
  emptyPages(o, t) { t.ok(o.f.calls.filter((c) => c.isEvents).length > 10, 'paging not used'); t.ok(one(o).character.buildKey === 'wrack_ds', one(o).character.buildKey); t.say(o.f.calls.length + ' requests'); },
  huge(o, t) { t.ok(o.players.length === 2 && o.players.every((p) => p.list.length === 60), o.players.map((p) => p.list.length).join()); t.say(o.f.set.events.length + ' events, ' + o.f.calls.length + ' requests'); },
};
// the kind of ApiError every error has to end in
const ERR = { http401: ['auth'], http429: ['limit'], late429: ['limit'], http500: ['http'], http503: ['http'], private: ['report'], missing: ['report'], nullReport: ['report'], archived: ['archived'],
  graphql: ['query'], eventsError: ['query'], network: ['network'], notJson: ['http'], jsonNull: ['http'], stuck: ['query', 'size'] };

function tester(name) {
  const res = { name, n: 0, fails: [], says: [], ms: Date.now() };
  return { res,
    ok(x, text) { res.n++; if (!x) res.fails.push(text); },
    near(a, c, tol, text) { res.n++; if (!(Math.abs(a - c) <= tol)) res.fails.push(text + ': ' + a + ', really ' + c); },
    say(x) { res.says.push(x); },
    end(e) { if (e) res.fails.push('stopped: ' + (e && e.stack || e)); res.ms = Date.now() - res.ms; return res; } };
}
async function runScenario(name) {
  const [k, b] = name.split(':'), t = tester(name);
  try {
    if (ERR[k]) {
      const m = await modules();
      let err = null;
      try { await open(name); } catch (e) { err = e; }
      t.ok(err instanceof m.api.ApiError, 'no ApiError but ' + (err ? err.stack : 'no error at all'));
      if (err) {
        t.ok(ERR[k].includes(err.kind), 'kind ' + err.kind + ', expected ' + ERR[k].join(' or '));
        t.ok(typeof err.message === 'string' && err.message.length > 10 && !/example-token|<|\bundefined\b/.test(err.message), 'message: ' + err.message);
        t.say(err.kind + ': ' + err.message);
      }
    } else {
      const o = await open(name);
      await judge(o, k === 'huge');
      always(o, t);
      if (expect[k]) await expect[k](o, t, b);
      const m = await modules();
      if (m.part('analyze')) { if (reviewExpect[k]) await reviewExpect[k](o, t, b); await raidAlways(o, t); }
      if (m.whatIf && (name === 'raidBuffed:' + BUILDS[0] || k === 'shortPull' || name === 'unbuffed:wrack_ds')) {
        const x = one(o), W = await whatIfCheck(x, t);
        if (W && k === 'unbuffed') t.ok(W.rows.some((q) => q.group === 'buffs' && q.delta > 10), 'a fight without buffs gains nothing from them');
      }
      if (k === 'huge') t.ok(o.f.calls.length < 200, o.f.calls.length + ' requests');
    }
  } catch (e) { return t.end(e); }
  return t.end();
}

// the page's example
async function runSample() {
  const t = tester('(example)');
  try {
    const m = await modules(), s = await import(pathToFileURL(path.join(ROOT, 'mock', 'sample.js')).href);
    const text = fs.readFileSync(path.join(ROOT, 'mock', 'sample.json'), 'utf8');
    t.ok(text.length < 400 * 1024, 'sample.json is ' + text.length + ' bytes');
    s.setSampleData(JSON.parse(text));
    const src = fs.readFileSync(path.join(ROOT, 'mock', 'sample.js'), 'utf8') + fs.readFileSync(path.join(ROOT, 'mock', 'answer.js'), 'utf8');
    t.ok(!/from 'node:|require\(|process\./.test(src), 'the example needs node');
    const set = await s.makeSample(), link = m.links.parseLink(s.sampleLink);
    t.ok(!link.error && set.link === s.sampleLink, 'sampleLink');
    const api = m.api.makeApi({ getToken: () => 'sample', fetchFn: s.sampleFetch });
    const rep = await m.report.loadReport(api, link);
    t.ok(rep.warlocks.length === 2, rep.warlocks.length + ' Warlocks');
    for (const w of rep.warlocks) {
      const list = await m.report.loadRecords(api, rep, rep.fights.filter((f) => f.encounterID > 0 && w.fights.includes(f.uid)), w.id);
      for (const r of list) {
        const c = m.character.guessCharacter(r);
        t.ok(c && c.buildKey, w.name + ' ' + r.name + ': no build');
        const sim = await m.simclient.simulate({ record: r, character: c }), ev = m.evaluate.evaluate(r, sim, m.spells.SPELLS);
        t.ok(ev.judged, r.name + ' not judged');
        t.say(w.name + ', ' + r.name + ': ' + ev.dps.toFixed(0) + ' / ' + sim.dps.toFixed(0) + ' (' + c.buildKey + ') ' + ev.costs.map((x) => x.id + ' ' + x.dps).join(', '));
      }
    }
  } catch (e) { return t.end(e); }
  return t.end();
}

function runFile(file) {
  return new Promise((ok) => {
    const t0 = Date.now(), p = spawn(process.execPath, [path.join(HERE, file)], { cwd: ROOT, windowsHide: true });
    try { os.setPriority(p.pid, os.constants.priority.PRIORITY_LOW); } catch { /* too late or not allowed */ }
    let text = '';
    p.stdout.on('data', (d) => { text += d; }); p.stderr.on('data', (d) => { text += d; });
    p.on('close', (code) => ok({ name: file, code, text, ms: Date.now() - t0 }));
  });
}
const weight = (n) => (/^huge/.test(n) ? 100 : /^raid/.test(n) ? 50 : /^\(ex|^dungeon/.test(n) ? 20 : n.includes(':') ? 5 : 1);

if (!isMainThread) {
  parentPort.on('message', async (name) => { parentPort.postMessage(name === '(example)' ? await runSample() : await runScenario(name)); });
} else {
  const t0 = Date.now();
  const files = argv.includes('--e2e') || some ? [] : fs.readdirSync(HERE).filter((f) => /^check-.*\.mjs$/.test(f) && f !== 'check-all.mjs');
  const jobs = some || [...scenarioNames(), ...BUILDS.flatMap((b) => [17, 23, 31].map((s) => 'perfect:' + b + ':' + s)), '(example)'];
  const todo = jobs.slice().sort((a, b) => weight(b) - weight(a)), results = new Map();
  try { os.setPriority(os.constants.priority.PRIORITY_LOW); } catch { /* then at the usual one */ }   // children get it too
  let chain = Promise.resolve();
  const fileRuns = files.map((f) => (chain = chain.then(() => runFile(f))));                        // one check file at a time
  const n = Math.max(1, Math.min(todo.length, files.length ? 3 : 4));
  await Promise.all(Array.from({ length: n }, () => new Promise((ok) => {
    const th = new Thread(fileURLToPath(import.meta.url));
    let cur = null;
    const next = () => { cur = todo.shift(); if (cur === undefined) { th.terminate(); ok(); } else th.postMessage(cur); };
    th.on('message', (r) => { results.set(cur, r); next(); });
    th.on('error', (e) => { results.set(cur, { name: cur, n: 0, fails: ['thread: ' + (e && e.stack || e)], says: [], ms: 0 }); ok(); });
    next();
  })));
  let bad = 0, total = 0;
  for (const j of jobs) {
    const r = results.get(j) || { name: j, n: 0, fails: ['not run'], says: [], ms: 0 };
    total += r.n; if (r.fails.length) bad++;
    if (!quiet || r.fails.length) console.log((r.fails.length ? 'FAIL ' : 'ok   ') + r.name.padEnd(28) + String(r.n).padStart(5) + ' checks ' + String(r.ms).padStart(6) + ' ms' + (r.says.length && !r.fails.length ? '  ' + r.says.join('\n' + ' '.repeat(53)) : ''));
    const seen = only ? r.fails : r.fails.slice(0, 6);
    seen.forEach((f) => console.log('       - ' + f));
    if (r.fails.length > seen.length) console.log('       ... and ' + (r.fails.length - seen.length) + ' more');
    if (r.fails.length) r.says.forEach((s) => console.log('       ' + s));
  }
  for (const r of await Promise.all(fileRuns)) {
    const lines = r.text.trim().split('\n');
    console.log((r.code ? 'FAIL ' : 'ok   ') + r.name.padEnd(28) + ' '.repeat(13) + String(r.ms).padStart(6) + ' ms  ' + (lines[lines.length - 1] || '').slice(0, 160));
    if (r.code) { bad++; lines.filter((l) => /fail|error|not ok/i.test(l)).slice(0, 12).forEach((l) => console.log('       ' + l.slice(0, 220))); }
  }
  const absent = [['js/analyze.js'], ['js/compare.js'], ['js/simclient.js', 'function review('], ['js/simclient.js', 'function whatIf(']].filter(([f, w]) => !fs.existsSync(path.join(ROOT, f)) || (w && !fs.readFileSync(path.join(ROOT, f), 'utf8').includes(w)));
  if (absent.length) console.log('skipped, not there yet: ' + absent.map((x) => x.join(' ').replace(/\($/, '()')).join(', '));
  console.log((bad ? bad + ' FAILED' : 'all fine') + ', ' + total + ' end-to-end checks in ' + jobs.length + ' runs, ' + files.length + ' check files, ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
  process.exit(bad ? 1 : 0);
}
