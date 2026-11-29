// Runs the sim in one Web Worker: a queue, progress, cancelling, and a cache (same character + same fight length = same result).
// Workers need http(s): from a file:// page simulate() rejects with a plain message.
import { simCharacter, simSupported, simWhyNot } from './character.js';

/** Fights per sim. 250 fights: the average is within about 0.5% (95%). */
export const ITERATIONS = 250;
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

let worker = null, nextId = 1, current = null;
const queue = [];
const cache = new Map();                                    // key -> Promise of a Sim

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
    current = null;
    if (m.type === 'done') j.ok(m.sim);
    else if (m.type === 'gear') j.ok(m.result);
    else if (m.type === 'cancelled') j.fail(abortError());
    else j.fail(new Error(typeof m.message === 'string' ? m.message : 'The sim stopped.'));
    pump();
  };
  worker.onerror = (e) => { if (e && e.preventDefault) e.preventDefault(); stopWorker('The sim could not be loaded in this browser.'); };
}

function pump() {
  if (current || !queue.length) return;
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
export function simulate({ record, character, signal, iterations = ITERATIONS }, onProgress) {
  if (!simSupported(record)) return Promise.reject(new Error(simWhyNot(record) || 'The sim does not cover this fight.'));
  if (!character || !character.buildKey) return Promise.reject(new Error('No build chosen.'));
  if (signal && signal.aborted) return Promise.reject(abortError());
  const count = Math.max(1, Math.min(5000, Math.floor(Number(iterations)) || ITERATIONS));
  const key = simKey(character, record.dur, count);
  let entry = cache.get(key);
  if (entry) { cache.delete(key); cache.set(key, entry); }  // newest last
  else {
    entry = enqueue({ type: 'run', job: { character: simCharacter(character), dur: simSeconds(record.dur), iterations: count } });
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

/** Worn items -> the sim's gear values ({ok, gear, known, unknown, slots, enchants, ...}); for showing what was read. */
export function readGear(items) { return enqueue({ type: 'gear', items: Array.isArray(items) ? items : [] }).promise; }

/** Stops everything that is running or waiting (the cache of finished sims stays). */
export function cancelAll() {
  for (const [k, e] of cache) if (!e.settled) cache.delete(k);
  for (const j of queue.splice(0)) j.fail(abortError());
  if (current && worker) { const j = current; worker.postMessage({ type: 'cancel', id: j.id }); }
}
