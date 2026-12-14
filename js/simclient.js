// Runs the sim in one Web Worker: a queue, progress, cancelling, and a cache (same character + same fight length = same result).
// Workers need http(s): from a file:// page simulate() rejects with a plain message.
import { guessCharacter, simCharacter, simSupported, simWhyNot } from './character.js';
import { BUFF_MAP } from './buffs.js';

/** Fights per sim. 250 fights: the average is within about 0.5% (95%). */
export const ITERATIONS = 250;
/** Logged fights (and replays of the player's casts) per review. */
export const REVIEW_ITERATIONS = 200;
const WHATIF_ITERATIONS = 300;
export const MAX_SECONDS = 1800;
const MIN_SECONDS = 5;
const CACHE_MAX = 200;

const here = import.meta.url;
let makeWorker = () => {
  const url = new URL('./sim-worker.js', here);
  url.search = new URL(here).search;                       // this file's own ?v=..., so the worker's files match
  return new Worker(url);
};
/** For tests: another way to make the worker. Drops the current one. */
export function setWorkerFactory(f) { stopWorker('The sim was restarted.'); makeWorker = f; }

let worker = null, nextId = 1, current = null, resting = false;
const RETRIES = [1000, 4000];                               // a file that did not load: new worker, same job, after this many ms
const queue = [];
const cache = new Map();                                    // key -> a run and its promise (Sim, Review, what-if)

function abortError(text) { const e = new Error(text || 'The sim was cancelled.'); e.name = 'AbortError'; return e; }

function stopWorker(text) {
  if (worker) { try { worker.terminate(); } catch { /* already gone */ } worker = null; }
  const jobs = current ? [current, ...queue] : queue.slice();
  current = null; queue.length = 0;
  for (const j of jobs) j.fail(new Error(text));
}

function ensureWorker() {
  if (worker) return;
  worker = makeWorker();
  worker.onmessage = (e) => {
    const m = e.data || {};
    if (!current || m.id !== current.id) return;
    const j = current;
    if (m.type === 'progress') { j.progress(m.done, m.total); return; }
    if (m.type === 'unloaded') { reload(typeof m.message === 'string' ? m.message : 'The sim could not be loaded.'); return; }
    current = null;
    if (m.type === 'done') j.ok(m.sim);
    else if (m.type === 'gear') j.ok(m.result);
    else if (m.type === 'cancelled') j.fail(abortError());
    else j.fail(new Error(typeof m.message === 'string' ? m.message : 'The sim stopped.'));
    pump();
  };
  worker.onerror = (e) => { if (e && e.preventDefault) e.preventDefault(); reload('The sim could not be loaded in this browser.'); };
}

// The worker or one of its files did not load (a bad moment of the network): drop it and try the job again in a new one.
function reload(text) {
  if (worker) { worker.onmessage = null; worker.onerror = null; try { worker.terminate(); } catch { /* already gone */ } worker = null; }
  const j = current;
  current = null;
  if (!j) return;
  const wait = RETRIES[j.tries || 0];
  if (wait === undefined) { j.fail(new Error(text)); pump(); return; }
  j.tries = (j.tries || 0) + 1;
  queue.unshift(j);
  resting = true;
  setTimeout(() => { resting = false; pump(); }, wait);
}

function pump() {
  if (current || resting || !queue.length) return;
  current = queue.shift();
  try {
    ensureWorker();
    worker.postMessage({ ...current.message, id: current.id });
  } catch (err) {
    const j = current;
    current = null;
    j.fail(new Error('The sim cannot run here (this page has to be opened from the web, not as a file).', { cause: err }));
    pump();
  }
}

function enqueue(message) {
  const listeners = new Set();
  const job = { id: nextId++, message, progress: (d, t) => { for (const f of listeners) { try { f(d, t); } catch { /* the page's own problem */ } } } };
  const promise = new Promise((ok, fail) => { job.ok = ok; job.fail = fail; });
  queue.push(job);
  Promise.resolve().then(pump);
  return { job, promise, listeners };
}

function drop(entry) {
  const i = queue.indexOf(entry.job);
  if (i >= 0) { queue.splice(i, 1); entry.job.fail(abortError()); }
  else if (current === entry.job && worker) worker.postMessage({ type: 'cancel', id: entry.job.id });
}

/** Seconds the sim plays for a fight: the fight's own length, at most 30 minutes, to a tenth of a second. */
export function simSeconds(dur) {
  const d = Number(dur);
  return Number.isFinite(d) ? Math.round(Math.max(MIN_SECONDS, Math.min(MAX_SECONDS, d)) * 10) / 10 : 0;
}
/** The cache key of a character and a fight length. */
export function simKey(character, dur, iterations = ITERATIONS) { return JSON.stringify([simCharacter(character), simSeconds(dur), iterations]); }

/**
 * The sim's result for this character and this fight's length (see docs/CONTRACT.md, "Character and sim").
 * options.signal (AbortSignal) cancels; options.iterations (default 250). onProgress(0..1).
 * Rejects for fights the sim does not cover (simSupported).
 */
export function simulate({ record, character, signal, iterations = ITERATIONS } = {}, onProgress) {
  return start({ record, character, signal, onProgress, type: 'run', count: whole(iterations, 5000, ITERATIONS), extra: null });
}

/**
 * The sim's fights second by second, its rates, and the player's own casts played by the sim (docs/REVIEW-CONTRACT.md, W).
 * options.signal cancels; options.iterations (default 200). onProgress(0..1). Cached per character, length and casts.
 */
export function review({ record, character, signal, iterations = REVIEW_ITERATIONS } = {}, onProgress) {
  return start({ record, character, signal, onProgress, type: 'review', count: whole(iterations, 1000, REVIEW_ITERATIONS), extra: () => ({ log: replayInput(record) }) });
}

/**
 * One change at a time, always the same dice: { base, rows: [{id, group, title, delta, err, sure, note}], iterations, seconds, notes }.
 * Takes up to about 20 s. options.iterations: at most this many fights each (default 300; fewer when the time is up),
 * options.budgetMs: the time. onProgress(0..1).
 */
export function whatIf({ record, character, signal, iterations = WHATIF_ITERATIONS, budgetMs } = {}, onProgress) {
  const extra = Number(budgetMs) > 0 ? { budgetMs: Math.min(600000, Number(budgetMs)) } : {};
  return start({ record, character, signal, onProgress, type: 'whatIf', count: whole(iterations, 2000, WHATIF_ITERATIONS), extra: () => extra });
}

const whole = (v, most, or) => Math.max(1, Math.min(most, Math.floor(Number(v)) || or));
function start({ record, character, signal, onProgress, type, count, extra }) {
  if (!simSupported(record)) return Promise.reject(new Error(simWhyNot(record) || 'The sim does not cover this fight.'));
  if (!character || !character.buildKey) return Promise.reject(new Error('No build chosen.'));
  if (signal && signal.aborted) return Promise.reject(abortError());
  const more = extra ? extra() : {};
  const key = simKey(character, record.dur, count) + (extra ? '|' + type + JSON.stringify(more) : '');
  let entry = cache.get(key);
  if (entry) { cache.delete(key); cache.set(key, entry); }  // newest last
  else {
    entry = enqueue({ type, job: { character: simCharacter(character), dur: simSeconds(record.dur), iterations: count, ...more } });
    entry.users = 0;
    cache.set(key, entry);
    entry.promise.then(() => { entry.settled = true; }, () => { entry.settled = true; if (cache.get(key) === entry) cache.delete(key); });   // a failed run is not kept
    if (cache.size > CACHE_MAX) for (const [k, e] of cache) { if (e.settled) { cache.delete(k); break; } }
  }
  const mine = entry;
  mine.users++;
  const listen = typeof onProgress === 'function' ? (d, t) => onProgress(t ? d / t : 0) : null;
  if (listen) mine.listeners.add(listen);
  return new Promise((ok, fail) => {
    let over = false;
    const end = (f, v) => {
      if (over) return;
      over = true;
      if (signal) signal.removeEventListener('abort', stop);
      if (listen) mine.listeners.delete(listen);
      mine.users--;
      f(v);
    };
    const stop = () => {
      end(fail, abortError());
      if (mine.users === 0 && !mine.settled) {              // nobody else waits for this run
        if (cache.get(key) === mine) cache.delete(key);
        drop(mine);
      }
    };
    if (signal) signal.addEventListener('abort', stop);
    mine.promise.then((sim) => { if (listen) listen(1, 1); end(ok, structuredClone(sim)); }, (err) => end(fail, err));
  });
}

// ---------- the player's casts, as the replay needs them ----------
const arr = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const numOr = (v, or) => (typeof v === 'number' && Number.isFinite(v) ? v : or);
const AREA = new Set(['hellfire', 'rainOfFire']);
// the spells the sim can play at a set time (the worker's own list, checked by tools/check-sim.mjs)
export const SPELL_KEYS = new Set(['curseOfElements', 'curseOfExhaustion', 'baneOfDoom', 'baneOfAgony', 'corruption', 'siphonLife', 'immolate', 'conflagrate', 'shadowburn', 'soulFire',
  'shadowBolt', 'incinerate', 'searingPain', 'drainLife', 'drainSoul', 'wrack', 'hellfire', 'rainOfFire', 'deathCoil', 'lifeTap']);
const PET_IDLE = 6;
const CHANNEL_EVERY = { wrack: 1, drainLife: 1, drainSoul: 3, drainMana: 1 };
/** The replay plays one target: below this part of the casts on it, there is no replay. */
export const MAIN_LEAST = 0.4;                                         // seconds without anything from the demon that count as standing still
const RACIALS = new Set(['bloodFury', 'berserking', 'eureka']);
const ITEMS = BUFF_MAP.filter((x) => x.kind === 'consumable' && x.seen === 'use');

/**
 * What the replay needs of a record: { casts: [[start, end, spell key, '' | 'miss' | 'kept', a channel's ticks on its beat, its ticks off it]], racial, powerInfusion, amplifyCurse,
 * items: {key: [t]}, used: [{name, t}], petOut, pet, sacrifice, petAway, petIdle, guessed, elsewhere, awaySec, share, target, youDps, petOnMain, ticks, reason }.
 * ticks: {key: [average plain tick, how many]} of the DoTs and channels on that enemy (5 ticks and more).
 * Raids have adds: the replay plays the casts on one enemy (the one most of them went to, a boss first). A cast on another
 * enemy keeps its time (the player was busy there) but is not played: elsewhere = how many, awaySec = their seconds (cast bar
 * or global cooldown), share = the part of the aimed casts on the one enemy, target = {id, inst, name, boss}, youDps = the
 * player's and the demon's damage on it per second of the fight (what the replay is compared with), petOnMain = the part of
 * the demon's damage that went to it.
 * guessed: whether an Immolate stayed is taken from the order of the casts, not from the debuff's times.
 * petAway: seconds the demon did nothing (pieces of 6 s and more) while the player was alive; petIdle: dead or alive.
 * 'kept': the Immolate stayed on the target after this Conflagrate. reason is not empty when there can be no replay.
 */
export function replayInput(record) {
  const r = record && typeof record === 'object' ? record : {};
  const out = { casts: [], racial: [], powerInfusion: [], amplifyCurse: [], items: {}, used: [], petOut: false, pet: null, sacrifice: null, petAway: 0, petIdle: 0, guessed: false, elsewhere: 0, awaySec: 0, share: 1, target: null, youDps: null, petOnMain: 1, reason: '' };
  const all = arr(r.casts), done = all.filter((c) => c.status === 'done' && !c.cut && typeof c.key === 'string' && Number.isFinite(c.t));
  if (r.noCasts === true || !all.length) { out.reason = 'The log has no casts of yours for this fight.'; return out; }
  if (done.length > 4000) { out.reason = 'Too many casts in the log.'; return out; }
  const place = (t) => (t && typeof t === 'object' ? t.id + ':' + t.inst : null);

  // one target: the enemy most of the casts went to (a boss before an add with as many). The player herself and her demons are
  // no enemies: Life Tap, items and the like on them count as on the target.
  const me = new Set([numOr(r.player && r.player.id, NaN), ...arr(r.pets).map((p) => numOr(p.id, NaN))]);
  const hostile = (t) => !!t && typeof t === 'object' && !me.has(t.id);
  const aimed = done.filter((c) => !c.offGcd && c.key !== 'lifeTap' && SPELL_KEYS.has(c.key) && !AREA.has(c.key) && hostile(c.target)), at = new Map();
  for (const c of aimed) { const p = place(c.target); if (p) { const o = at.get(p) || { n: 0, boss: c.target.boss === true, target: c.target }; o.n++; at.set(p, o); } }
  const best = [...at.values()].sort((a, b) => b.n - a.n || (b.boss ? 1 : 0) - (a.boss ? 1 : 0))[0] || null, main = best ? place(best.target) : null;
  const onTarget = aimed.filter((c) => place(c.target)), mainN = best ? best.n : 0;
  out.share = onTarget.length ? Math.round((1000 * mainN) / onTarget.length) / 1000 : 1;
  if (best) out.target = { id: numOr(best.target.id, 0), inst: numOr(best.target.inst, 1), name: typeof best.target.name === 'string' ? best.target.name.slice(0, 80) : '', boss: best.boss };
  if (onTarget.length && out.share < MAIN_LEAST) {
    out.reason = 'Only ' + mainN + ' of your ' + onTarget.length + ' casts were on ' + (out.target.name || 'one enemy') + ', the rest on other enemies: the sim plays one target.';
    return out;
  }
  const dur = Math.max(0.001, numOr(r.dur, 0));
  let mainDmg = 0, petAll = 0, petMain = 0;
  for (const d of arr(r.dmg)) {
    const a = numOr(d.amount, 0), pet = d.pet !== null && d.pet !== undefined, here = !main || place(d.target) === main;
    if (here) mainDmg += a;
    if (pet) { petAll += a; if (here) petMain += a; }
  }
  out.youDps = mainDmg / dur;
  out.petOnMain = petAll > 0 ? petMain / petAll : 1;
  // the average plain tick (no crit) of each DoT and channel on that enemy: the replay compares its own with them
  const plain = new Map();
  for (const d of arr(r.dmg)) {
    if (d.pet !== null && d.pet !== undefined) continue;
    if (d.tick !== true || d.hit !== 'hit' || !(numOr(d.amount, 0) > 0) || !SPELL_KEYS.has(d.key) || (main && place(d.target) !== main)) continue;
    if (!plain.has(d.key)) plain.set(d.key, []);
    plain.get(d.key).push(d.amount);
  }
  out.ticks = {};
  for (const [k, l] of plain) if (l.length >= 5) out.ticks[k] = [l.reduce((a, b) => a + b, 0) / l.length, l.length];

  // Conflagrate: did the Immolate stay? From the debuff's times; without them from the order of the casts
  const immolates = arr(r.debuffs).filter((d) => d.key === 'immolate' && (!main || place(d.target) === main)).flatMap((d) => arr(d.intervals));
  const timed = immolates.length > 0 && r.debuffsRebuilt !== true;
  const kept = (c) => {
    if (timed) return immolates.some((iv) => iv.start <= c.t + 0.05 && iv.end > c.t + 0.5);
    const next = done.find((n) => n.t > c.t && (n.key === 'immolate' || n.key === 'conflagrate'));
    return !!next && next.key === 'conflagrate';
  };
  out.guessed = !timed && done.some((c) => c.key === 'conflagrate');
  // a channel's own ticks in the log, [on its beat, off it]: a channel ended just before a tick (a full Wrack often ends at 5.97 s
  // with 5 ticks) has not got it; a Wrack cut short or cast again ticks once more at that moment (off the beat, a whole tick)
  const own = arr(r.dmg).filter((d) => (d.pet === null || d.pet === undefined) && d.tick === true && Number.isFinite(d.t));
  const ticked = new Set(own.map((d) => d.key));                // a log without the ticks of a channel tells nothing about them
  const ticksOf = (c) => {
    const every = CHANNEL_EVERY[c.key] || 1;
    let on = 0, off = 0;
    for (const d of own) {
      if (d.key !== c.key || !(d.t > c.t + 0.3 && d.t <= numOr(c.end, c.t) + 0.05) || (c.target && place(d.target) !== place(c.target))) continue;
      const x = d.t - c.t;
      if (Math.abs(x - Math.round(x / every) * every) <= 0.08) on++; else off++;
    }
    return [on, off];
  };
  const gcd = numOr(r.gcd, 1.5);
  for (const c of done) {
    if (c.offGcd || !SPELL_KEYS.has(c.key)) continue;
    const p = place(c.target);
    if (p && main && p !== main && !AREA.has(c.key) && c.key !== 'lifeTap' && hostile(c.target)) { out.elsewhere++; out.awaySec += Math.max(numOr(c.end, c.t) - c.t, gcd); continue; }   // busy there: its time stays empty here
    const row = [c.t, numOr(c.end, c.t), c.key, c.key === 'conflagrate' && kept(c) ? 'kept' : c.missed === true ? 'miss' : ''];
    if (c.channel === true && !AREA.has(c.key) && ticked.has(c.key)) row.push(...ticksOf(c));
    out.casts.push(row);
  }

  // cooldowns, potions, trinkets
  const starts = (test) => arr(r.buffs).filter(test).flatMap((b) => arr(b.intervals)).map((iv) => numOr(iv.start, NaN)).filter(Number.isFinite);
  const pressed = (test) => done.filter((c) => test(c.key)).map((c) => c.t);
  out.racial = pressed((k) => RACIALS.has(k));
  if (!out.racial.length) out.racial = starts((b) => RACIALS.has(b.key));
  // Amplify Curse waits for its curse: one that was up at the pull was used before the log's first cast lines
  out.amplifyCurse = pressed((k) => k === 'amplifyCurse');
  for (const t of starts((b) => b.key === 'amplifyCurse')) if (!out.amplifyCurse.some((p) => Math.abs(p - t) < 1 || (t <= 0 && p <= 0))) out.amplifyCurse.push(t);
  out.amplifyCurse.sort((a, b) => a - b);
  out.powerInfusion = starts((b) => b.id === 10060 || b.name === 'Power Infusion');
  for (const x of ITEMS) {
    const is = (e) => x.ids.includes(e.id);
    let t = all.filter((c) => is(c) && c.status !== 'stopped').map((c) => numOr(c.end, c.t));
    if (!t.length) t = arr(r.used).filter(is).map((u) => u.t);
    if (!t.length && x.engineering) t = arr(r.dmg).filter((d) => is(d) && !d.tick).map((d) => d.t).filter((v, i, l) => i === 0 || v - l[i - 1] > 0.5);
    t = t.filter(Number.isFinite).slice(0, 60);
    if (t.length) out.items[x.key] = t;
  }
  out.used = arr(r.used).filter((u) => typeof u.name === 'string' && Number.isFinite(u.t)).slice(0, 200).map((u) => ({ name: u.name.slice(0, 80), t: u.t }));

  // the demon
  const rows = r.totals && r.totals.byKey && typeof r.totals.byKey === 'object' ? r.totals.byKey : {};
  const dealt = (k) => (Object.hasOwn(rows, k) && rows[k] ? numOr(rows[k].dmg, 0) : 0);
  const pet = Math.max(numOr(r.totals && r.totals.pet, 0), dealt('petMelee') + dealt('firebolt') + dealt('lashOfPain') + dealt('petOther'));
  out.petOut = pet > 0.01 * Math.max(1, numOr(r.totals && r.totals.damage, 0));
  const who = guessCharacter(r);
  out.pet = out.petOut && typeof who.pet === 'string' ? who.pet : null;
  out.sacrifice = typeof who.sacrifice === 'string' ? who.sacrifice : null;
  if (out.petOut && r.petHits && typeof r.petHits === 'object') [out.petAway, out.petIdle] = petIdle(r);
  return out;
}

// [seconds the demon stood still while the player was alive, the same dead or alive]: gaps of 6 s and more, from the pull to the end
function petIdle(r) {
  const dur = numOr(r.dur, 0), h = r.petHits, gaps = arr(h.gaps).map((g) => [numOr(g.from, 0), numOr(g.to, 0)]);
  if (Number.isFinite(h.first)) gaps.push([0, h.first]);
  if (Number.isFinite(h.last)) gaps.push([h.last, dur]);
  const cut = (l) => {
    const out = [];
    for (const [a, b] of l.map(([x, y]) => [Math.max(0, x), Math.min(dur, y)]).filter(([x, y]) => y - x >= PET_IDLE).sort((x, y) => x[0] - y[0])) {
      const last = out[out.length - 1];
      if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
    }
    return out;
  };
  const idle = cut(gaps), all = idle.reduce((n, [a, b]) => n + b - a, 0);
  let dead = 0, until = 0;
  for (const [a, b] of arr(r.deaths).map((d) => [numOr(d.t, 0), Math.min(dur, numOr(d.until, dur))]).sort((x, y) => x[0] - y[0])) {
    const from = Math.max(a, until);
    for (const [p, q] of idle) dead += Math.max(0, Math.min(b, q) - Math.max(from, p));
    until = Math.max(until, b);
  }
  return [Math.max(0, all - dead), all];
}

/** Worn items -> the sim's gear values ({ok, gear, known, unknown, slots, enchants, ...}); for showing what was read. */
export function readGear(items) { return enqueue({ type: 'gear', items: Array.isArray(items) ? items : [] }).promise; }

/** Stops everything that is running or waiting (the cache of finished sims stays). */
export function cancelAll() {
  for (const [k, e] of cache) if (!e.settled) cache.delete(k);
  for (const j of queue.splice(0)) j.fail(abortError());
  if (current && worker) { const j = current; worker.postMessage({ type: 'cancel', id: j.id }); }
}
