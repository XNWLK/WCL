// The whole page pipeline on a real raid, answered from saved Warcraft Logs answers (private, never committed):
//   node tools/check-real.mjs [file]            default private/real/hyjal-xmGbqvJQtW6PfjVk.json
//   --player 16   one Warlock only        --fights 1,5   these report fights only        --threads 8
// loadReport -> loadRecords -> guessCharacter -> simulate -> review -> evaluate -> analyze -> raidReview -> reviewText, for every
// Warlock and every boss pull. Sims run in worker threads (the page's own worker code, as in check-all). Skips when the file is absent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker as Thread, isMainThread, parentPort } from 'node:worker_threads';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '..');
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

// ---------- the saved answers as the API ----------
const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
// fields asked for since the answers were saved: left out of the match (the saved answers simply lack them)
const ADDED = [/\s*gameZone \{ id name \}/g];
const keyOf = (body) => JSON.stringify([ADDED.reduce((q, re) => q.replace(re, ''), String(body.query || '')), sortKeys(body.variables || {})]);
const short = (v) => JSON.stringify(v).replace(/"code":"[^"]*",?/, '').slice(0, 260);

function savedFetch(saved, misses, calls) {
  const answers = new Map();
  for (const r of saved.requests) answers.set(keyOf(r.body), r);
  // casts and buffs are asked for over the whole range since 2026-12-22 (nothing before the pulls is lost); answers saved
  // before that were asked with fightIDs: they stand in (without what lay before the pulls)
  for (const r of saved.requests) {
    const v = r.body.variables || {};
    if (!v.fightIDs || !['Casts', 'Buffs'].includes(v.dataType)) continue;
    const o = { ...v }; delete o.fightIDs;
    const k = keyOf({ query: r.body.query, variables: o });
    if (!answers.has(k)) answers.set(k, r);
  }
  return async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.variables);
    const r = answers.get(keyOf(body));
    if (!r) {
      const sameVars = saved.requests.find((q) => JSON.stringify(sortKeys(q.body.variables)) === JSON.stringify(sortKeys(body.variables)));
      misses.push((sameVars ? 'query text changed for ' : 'no saved answer for ') + short(body.variables));
      return { status: 599, ok: false, headers: { get: () => null }, json: async () => ({ errors: [{ message: 'check-real: no saved answer for this request' }] }) };
    }
    return { status: r.status, ok: r.status >= 200 && r.status < 300, headers: { get: () => null }, json: async () => (typeof r.json === 'string' ? JSON.parse(r.json) : r.json) };
  };
}

// ---------- checks ----------
function noBadNumbers(v, where, bad, depth = 0) {
  if (depth > 9) return;
  if (v === undefined) bad.push(where + ' undefined');
  else if (typeof v === 'number' && !Number.isFinite(v)) bad.push(where + ' ' + v);
  else if (Array.isArray(v)) v.slice(0, 600).forEach((x, i) => noBadNumbers(x, where + '[' + i + ']', bad, depth + 1));
  else if (v && typeof v === 'object' && !(v instanceof Map)) for (const k of Object.keys(v)) noBadNumbers(v[k], where + '.' + k, bad, depth + 1);
}
function badTexts(v, bad, where = '', depth = 0) {
  if (depth > 9) return;
  if (typeof v === 'string') { if (/\bundefined\b|\bNaN\b|\[object|\bInfinity\b|\bnull\b/.test(v)) bad.push(where + ': ' + v.slice(0, 90)); }
  else if (Array.isArray(v)) v.forEach((x, i) => badTexts(x, bad, where + '[' + i + ']', depth + 1));
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) badTexts(v[k], bad, where + '.' + k, depth + 1);
}

// Warcraft Logs' own damage table of player 16, kills only (measured on the site)
const TABLE = { 16: { 1: 96301, 5: 97057, 11: 102756, 14: 166143, 17: 112946, 21: 158428, 25: 191560, 30: 74483, 36: 251818, 41: 153111, 46: 201567, 48: 208171 } };
const PULLS = 19, KILLS = 12;

async function main() {
  const argv = process.argv.slice(2), opt = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : null);
  const file = path.resolve(ROOT, argv.find((a, i) => !a.startsWith('--') && !(i && argv[i - 1].startsWith('--'))) || 'private/real/hyjal-xmGbqvJQtW6PfjVk.json');
  if (!fs.existsSync(file)) { console.log('skipped: ' + path.relative(ROOT, file) + ' is not there (private real report, not in the repository)'); process.exit(0); }
  const onlyPlayer = opt('--player') ? Number(opt('--player')) : null, onlyFights = opt('--fights') ? opt('--fights').split(',').map(Number) : null;
  const fails = [], ok = (x, text) => { if (!x) fails.push(text); }, t0 = Date.now(), times = {};
  const lap = (name, since) => { times[name] = (times[name] || 0) + Date.now() - since; };

  try { os.setPriority(os.constants.priority.PRIORITY_LOW); } catch { /* at the usual one */ }
  let s = Date.now();
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [api, links, report, spells, character, evaluate, analyze] = await Promise.all(['api.js', 'links.js', 'report.js', 'spells.js', 'character.js', 'evaluate.js', 'analyze.js'].map(js));
  const { SPELLS } = spells;
  lap('read the file', s);
  const misses = [], calls = [];
  const A = api.makeApi({ getToken: () => 'example-token', fetchFn: savedFetch(saved, misses, calls), sleep: async () => {} });
  const link = links.parseLink('https://forever.warcraftlogs.com/reports/' + saved.code);
  ok(!link.error, 'link: ' + link.error);

  s = Date.now();
  let rep;
  try { rep = await report.loadReport(A, link); } catch (e) { console.log('FAIL loadReport: ' + (e.message || e) + (misses.length ? '\n  ' + misses.join('\n  ') : '')); process.exit(1); }
  lap('loadReport', s);
  ok(rep.game === 'forever', 'game ' + rep.game);
  const players = (saved.players || []).filter((id) => onlyPlayer == null || id === onlyPlayer);
  const people = [];
  for (const id of players) {
    const w = rep.warlocks.find((q) => q.id === id);
    ok(!!w, 'Warlock ' + id + ' not found among ' + rep.warlocks.map((q) => q.id + ' ' + q.name).join(', '));
    if (!w) continue;
    const fights = rep.fights.filter((f) => f.encounterID > 0 && w.fights.includes(f.uid) && (!onlyFights || onlyFights.includes(f.reportFight)));
    if (!onlyFights) {
      ok(fights.length === PULLS, w.name + ': ' + fights.length + ' boss pulls, expected ' + PULLS);
      ok(fights.filter((f) => f.kill).length === KILLS, w.name + ': ' + fights.filter((f) => f.kill).length + ' kills, expected ' + KILLS);
    }
    s = Date.now();
    let records;
    try { records = await report.loadRecords(A, rep, fights, id); } catch (e) { fails.push(w.name + ' loadRecords: ' + (e.message || e)); continue; }
    lap('loadRecords', s);
    ok(records.length === fights.length, w.name + ': ' + records.length + ' records for ' + fights.length + ' fights');
    s = Date.now();
    ok(records.every((r) => r.zone === 'Hyjal Summit'), w.name + ': zones ' + [...new Set(records.map((r) => r.zone))].join(', '));
    // only own buffs in this log: every pull, also those after a wipe with fewer than two buffs at the pull
    ok(records.every((r) => r.auras.others === false), w.name + ': others\' buffs decided per pull: ' + records.filter((r) => r.auras.others !== false).map((r) => r.uid).join(', '));
    const list = records.map((record) => ({ record, character: character.guessCharacter(record, { records }) }));
    lap('guessCharacter', s);
    people.push({ w, list });
  }
  ok(!misses.length, 'requests without a saved answer (' + misses.length + '):\n    ' + [...new Set(misses)].slice(0, 8).join('\n    '));

  // simulate and review in threads, the longest fights first
  s = Date.now();
  const jobs = [];
  people.forEach((p) => p.list.forEach((x, i) => { if (character.simSupported(x.record) && x.character && x.character.buildKey) jobs.push({ key: p.w.id + '|' + i, record: x.record, character: x.character }); }));
  jobs.sort((a, b) => b.record.dur - a.record.dur);
  const n = Math.max(1, Math.min(jobs.length, Number(opt('--threads')) || Math.max(1, os.cpus().length - 2)));
  const done = new Map();
  await Promise.all(Array.from({ length: n }, () => new Promise((resolve) => {
    const th = new Thread(fileURLToPath(import.meta.url));
    const next = () => { const j = jobs.shift(); if (!j) { th.terminate(); resolve(); } else th.postMessage(j); };
    th.on('message', (r) => { done.set(r.key, r); next(); });
    th.on('error', (e) => { fails.push('thread: ' + (e && e.stack || e)); resolve(); });
    next();
  })));
  lap('simulate + review (threads, wall)', s);
  let simMs = 0, reviewMs = 0;
  done.forEach((r) => { simMs += r.simMs; reviewMs += r.reviewMs; });

  for (const p of people) {
    for (let i = 0; i < p.list.length; i++) {
      const x = p.list[i], r = x.record, at = p.w.name + ' ' + r.uid + ' ' + r.name + (r.kill ? '' : ' (wipe)'), d = done.get(p.w.id + '|' + i);
      ok(!!d, at + ': no sim');
      if (d && d.error) fails.push(at + ': sim failed: ' + d.error.split('\n')[0]);
      x.sim = d && d.sim || null; x.review = d && d.review || null;
      s = Date.now(); x.ev = evaluate.evaluate(r, x.sim, SPELLS); lap('evaluate', s);
      s = Date.now();
      const before = JSON.stringify(r);
      try { x.A = analyze.analyze({ record: r, sim: x.sim, review: x.review, ev: x.ev }, SPELLS); } catch (e) { fails.push(at + ' analyze: ' + (e.stack || e)); }
      ok(JSON.stringify(r) === before, at + ': analyze changed the record');
      lap('analyze', s);
      let text = '';
      try { text = analyze.reviewText(x.A, x.ev, r); } catch (e) { fails.push(at + ' reviewText: ' + e.message); }
      ok(typeof text === 'string' && text.length > 20 && text.length <= 1500, at + ': review text of ' + text.length + ' characters');
      const bad = [], words = [];
      noBadNumbers(r, 'record', bad); noBadNumbers(x.ev, 'ev', bad); noBadNumbers(x.A, 'A', bad); if (x.sim) noBadNumbers(x.sim, 'sim', bad); if (x.review) noBadNumbers(x.review, 'review', bad);
      ok(!bad.length, at + ': not a number or undefined: ' + bad.slice(0, 4).join(', '));
      badTexts(x.ev, words, 'ev'); badTexts(x.A, words, 'A'); badTexts(text, words, 'text');
      ok(!words.length, at + ': text shows the program: ' + words.slice(0, 2).join(' | '));
      ok(x.ev.dps > 0 && Math.abs(x.ev.dps - r.dps) < 0.01, at + ': dps ' + x.ev.dps + ' / ' + r.dps);
      if (x.sim) ok(x.ev.simDps > 0 && x.ev.pct > 0, at + ': no comparison');
      const want = TABLE[p.w.id] && r.kill ? TABLE[p.w.id][Number(r.uid)] : undefined;
      if (r.kill && TABLE[p.w.id]) ok(want !== undefined, at + ': a kill the table does not have (fight ' + r.uid + ')');
      if (want !== undefined) ok(Math.abs(r.totals.damage - want) <= 0.5, at + ': damage ' + r.totals.damage + ', Warcraft Logs says ' + want);
      x.line = (r.kill ? 'kill ' : 'wipe ') + String(r.uid).padStart(2) + ' ' + r.name.slice(0, 26).padEnd(26) + ' ' + String(Math.round(r.dur)).padStart(4) + ' s  '
        + String(Math.round(x.ev.dps)).padStart(5) + ' dps' + (x.sim ? ' ' + String(Math.round(x.ev.pct)).padStart(4) + '% of ' + Math.round(x.sim.dps) : '')
        + (x.review && x.review.replay ? (x.review.replay.ok ? '  replay ' + Math.round(x.review.replay.dps) : '  replay refused') : '');
    }
    s = Date.now();
    let R = null;
    try { R = analyze.raidReview(p.list, SPELLS); } catch (e) { fails.push(p.w.name + ' raidReview: ' + (e.stack || e)); }
    lap('raidReview', s);
    if (R) {
      const bad = [], words = [];
      noBadNumbers(R, 'raid', bad); badTexts(R, words, 'raid');
      ok(!bad.length, p.w.name + ' raid: not a number or undefined: ' + bad.slice(0, 4).join(', '));
      ok(!words.length, p.w.name + ' raid text: ' + words.slice(0, 2).join(' | '));
      ok(R.matrix && R.matrix.cols.length === p.list.length && R.matrix.cells.every((row) => row.length === p.list.length), p.w.name + ': heat map has ' + (R.matrix && R.matrix.cols.length) + ' columns');
      ok(R.fights === p.list.length, p.w.name + ': raid review of ' + R.fights + ' fights');
    }
    let sum = null;
    try { sum = evaluate.evaluateRaid(p.list, SPELLS); } catch (e) { fails.push(p.w.name + ' evaluateRaid: ' + e.message); }
    if (sum) { const bad = []; noBadNumbers(sum, 'evaluateRaid', bad); ok(!bad.length, p.w.name + ' evaluateRaid: ' + bad.slice(0, 3).join(', ')); }
    console.log(p.w.name + ' (' + p.w.id + '), ' + p.list.length + ' pulls' + (R && R.trend ? ', ' + R.trend.text : ''));
    p.list.forEach((x) => console.log('  ' + x.line));
  }

  console.log('times: ' + Object.entries(times).map(([k, v]) => k + ' ' + (v / 1000).toFixed(1) + ' s').join(', ') + '; inside the threads: simulate ' + (simMs / 1000).toFixed(1) + ' s, review ' + (reviewMs / 1000).toFixed(1) + ' s (' + n + ' threads); ' + calls.length + ' requests');
  fails.forEach((f) => console.log('FAIL ' + f));
  console.log((fails.length ? fails.length + ' FAILED' : 'all fine') + ', real report ' + saved.code + ', ' + people.reduce((a, p) => a + p.list.length, 0) + ' fights of ' + people.length + ' Warlocks in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
  process.exit(fails.length ? 1 : 0);
}

// ---------- a thread: simulate and review one fight after the other ----------
if (!isMainThread) {
  const simclient = await js('simclient.js');
  simclient.setWorkerFactory(() => new FakeWorker());
  parentPort.on('message', async (job) => {
    const t0 = Date.now(), out = { key: job.key, sim: null, review: null, error: null, simMs: 0, reviewMs: 0 };
    try {
      out.sim = await simclient.simulate({ record: job.record, character: job.character });
      out.simMs = Date.now() - t0;
      if (typeof simclient.review === 'function') out.review = await simclient.review({ record: job.record, character: job.character });
      out.reviewMs = Date.now() - t0 - out.simMs;
    } catch (e) { out.error = String(e && e.stack || e); }
    parentPort.postMessage(out);
  });
} else {
  await main();
}
