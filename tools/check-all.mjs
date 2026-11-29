// All checks: tools/check-*.mjs side by side, and one end-to-end run per scenario of the fake Warcraft Logs
// (link -> report -> records -> character -> sim -> evaluation -> whole report).
//   node tools/check-all.mjs                 everything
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
import { makeMockFetch, scenarioNames, loadWL, BUILDS } from './mock-wcl.mjs';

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
    const [api, links, report, spells, character, simclient, evaluate] = await Promise.all(['api.js', 'links.js', 'report.js', 'spells.js', 'character.js', 'simclient.js', 'evaluate.js'].map(js));
    simclient.setWorkerFactory(() => new FakeWorker());
    M = { api, links, report, spells, character, simclient, evaluate };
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
async function open(name) {
  const m = await modules(), f = makeMockFetch({ scenario: name });
  const api = m.api.makeApi({ getToken: () => 'example-token', fetchFn: f, sleep: async () => {} });
  const link = m.links.parseLink(f.link);
  if (link.error) throw new Error('link: ' + link.error);
  const out = { f, truth: f.truth, players: [] };
  out.rep = await m.report.loadReport(api, link);
  for (const w of out.rep.warlocks) {
    const fights = out.rep.fights.filter((x) => x.encounterID > 0 && w.fights.includes(x.uid));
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
    for (const s of x.ev.facts) t.ok(typeof s.you === 'string' || typeof s.you === 'number', at + ' fact ' + s.id + ' has no value');
    const sum = x.ev.costs.reduce((a, c) => a + c.dps, 0);
    if (x.sim && x.sim.dps > x.ev.dps) t.ok(sum <= x.sim.dps - x.ev.dps + 0.5, at + ' costs ' + sum.toFixed(1) + ' are more than the gap ' + (x.sim.dps - x.ev.dps).toFixed(1));
    t.ok(x.ev.costs.every((c, i, a) => !i || a[i - 1].dps >= c.dps), at + ' costs not sorted');
  }
}
const sorted = (o) => Object.entries(o || {}).filter(([, n]) => n > 0).sort((a, b) => (a[0] < b[0] ? -1 : 1));
const buildTalents = (key) => loadWL().BUILDS.find((b) => b.key === key).talents;
const one = (o) => o.players[0].list[0];
const costs = (x) => x.ev.costs.map((c) => c.id + ' ' + c.dps).join(', ') || 'none';
const top = (x) => (x.ev.costs[0] || {}).id;
const has = (x, re) => x.ev.costs.some((c) => re.test(c.id));
const fact = (x, id) => x.ev.facts.find((f) => f.id === id);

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
  twoBosses(o, t) { const x = one(o); t.ok(x.record.bosses.length === 2, x.record.bosses.length + ' bosses'); t.ok(!x.ev.dotsJudged, 'DoTs judged on two bosses'); t.ok(!has(x, /^dot:|^early:|^coe$/), costs(x)); t.say(costs(x)); },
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
      if (expect[k]) expect[k](o, t, b);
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
  const fileRuns = files.map(runFile);
  const n = Math.max(1, Math.min(todo.length, Math.max(2, os.cpus().length - files.length)));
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
  console.log((bad ? bad + ' FAILED' : 'all fine') + ', ' + total + ' end-to-end checks in ' + jobs.length + ' runs, ' + files.length + ' check files, ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
  process.exit(bad ? 1 : 0);
}
