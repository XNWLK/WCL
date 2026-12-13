// The page: sign-in, loading a report, and showing the result. Everything it shows is built in ui.js, reviewui.js and timeline.js.
// Order of a fight: the log's facts first, then the sim's comparison, then the review; what-if only on its button.
import { configured, token, signIn, signOut, finishSignIn } from './auth.js';
import { parseLink, pickFights } from './links.js';
import { GAME_HOSTS } from './config.js';
import { makeApi, ApiError } from './api.js';
import { loadReport, loadRecords } from './report.js';
import { SPELLS } from './spells.js';
import { guessCharacter, makeCharacter, simWhyNot } from './character.js';
import * as simclient from './simclient.js';
import { evaluate, evaluateRaid } from './evaluate.js';
import { reportHead, characterPanel, gameName } from './ui.js';
import { fightView, raidTabs } from './reviewui.js';
import { makeTimeline } from './timeline.js';
import { loadXnrt, makeXnrtCode } from './xnrt.js';
import { xnrtPanel } from './xnrtui.js';

// The review's parts; the page works without them.
const extra = { analyze: null, reviewText: null, raidReview: null, compare: null };
const extras = Promise.all([
  import('./analyze.js').then(function (m) { extra.analyze = m.analyze || null; extra.reviewText = m.reviewText || null; extra.raidReview = m.raidReview || null; }, function (e) { console.error(e); }),
  import('./compare.js').then(function (m) { extra.compare = m.compare || null; }, function (e) { console.error(e); })
]);

const $ = function (id) { return document.getElementById(id); };
const DRAFT = 'xnwlk.wcl.link', CHAR = 'xnwlk.wcl.character.', STAY = 'xnwlk.wcl.stay';

// What is on the page now. `job` counts up with every new load or change, so a late answer of an older one is dropped.
const state = { job: 0, simJob: 0, link: null, rep: null, api: null, sample: false, player: null, picked: new Set(), list: [], current: null, view: null, panel: null, edits: {}, abort: null, running: false, raidTab: 'table', shown: '' };
const recordCache = new Map();
let wait = 0;                                       // a short pause before the sim runs again after a change

// --- Small things ---------------------------------------------------------------
function stored(kind, key, value) {
  try {
    const s = window[kind];
    if (value === undefined) return s.getItem(key);
    if (value === null) s.removeItem(key); else s.setItem(key, value);
  } catch (e) { /* the page works without it */ }
  return null;
}

function progress(text) {
  $('progress').hidden = !text;
  if (text && $('progressText').textContent !== text) $('progressText').textContent = text;
}

function message(title, text, plain) {
  const box = $('message');
  box.textContent = '';
  box.hidden = !title;
  if (!title) return;
  box.className = 'message' + (plain ? ' plain' : '');
  const b = document.createElement('strong'); b.textContent = title; box.append(b);
  if (text) { const p = document.createElement('p'); p.textContent = text; box.append(p); }
}

const TITLES = { auth: 'Please connect Warcraft Logs again', limit: 'Warcraft Logs asks for a break', report: 'This report cannot be opened', archived: 'This report is archived',
  network: 'No connection to Warcraft Logs', size: 'Too much at once', http: 'Warcraft Logs has a problem', query: 'Warcraft Logs did not accept the request', host: 'Unknown game version' };
const HELP = { report: 'Check the link. A private report opens only for the people it is shared with.', archived: 'Try a newer report.', network: 'Then click Check again. A content blocker can also stop the connection.',
  size: 'Choose fewer fights below and try again.', limit: 'Then click Check again; the link stays here.', auth: 'Click Connect Warcraft Logs; the link stays here and loads by itself afterwards.' };

function showError(e) {
  if (e instanceof ApiError) {
    if (e.kind === 'auth' && !state.sample) { signOut(); account(true); }
    message(TITLES[e.kind] || 'That did not work', [e.message, HELP[e.kind]].filter(Boolean).join(' '));
  } else {
    console.error(e);
    message('That did not work', 'Something went wrong on this page. Reload it and try again; if it keeps happening, this log may hold something the page does not know yet.');
  }
}

// --- Sign-in ------------------------------------------------------------------------
function account(call) {
  const ready = configured(), inside = ready && !!token();
  $('notSetUp').hidden = ready;
  $('signedOut').hidden = !ready || inside;
  $('signedIn').hidden = !inside;
  $('connect').classList.toggle('call', !!call && !inside);
  if (call && !inside) $('connect').focus();
}

async function connect() {
  $('connect').disabled = true;
  stored('sessionStorage', DRAFT, $('link').value.trim() || null);
  stored('localStorage', STAY, $('stay').checked ? '1' : null);
  let r = null;
  try { r = await signIn({ remember: $('stay').checked, link: $('link').value.trim() }); } catch (e) { console.error(e); r = { error: 'The sign-in could not be started. Reload the page and try again.' }; }
  $('connect').disabled = false;
  if (r && r.error) message('Sign-in did not start', r.error);
}

// --- Loading --------------------------------------------------------------------------
function clearResult() {
  state.job++;
  stopSims();
  dropCompare();
  state.rep = null; state.player = null; state.list = []; state.current = null; state.view = null; state.picked = new Set();
  recordCache.clear();
  $('result').hidden = true;
  $('xnrt').hidden = true;
  $('xnrt').replaceChildren();
}

async function check() {
  message('');
  const link = parseLink($('link').value);
  $('link').setAttribute('aria-invalid', link && !link.error ? 'false' : 'true');
  if (!link || link.error) { message('This link does not work', (link && link.error) || 'Paste the link of a Warcraft Logs report.'); $('link').focus(); return; }
  if (!configured()) { message('Sign-in is not set up yet', 'The page cannot read logs until then.', true); return; }
  if (!token()) {
    message('Connect Warcraft Logs first', 'The link stays here and loads by itself afterwards.', true);
    account(true);
    return;
  }
  stored('sessionStorage', DRAFT, $('link').value.trim());
  await open(makeApi({ getToken: function () { return token(); } }), link, false);
}

async function open(api, link, sample) {
  clearResult();
  if (location.hash !== '#' + linkHash(link)) address('');
  const job = state.job;
  state.api = api; state.link = link; state.sample = sample;
  $('go').disabled = true; $('demo').disabled = true;
  progress(sample ? 'Loading the example…' : 'Loading the report…');
  try {
    const rep = await loadReport(api, link);
    await extras;
    if (job !== state.job) return;
    state.rep = rep;
    $('sampleNote').hidden = !sample;
    xnrt(api, rep);
    $('report').hidden = !rep.warlocks.length;
    if (!rep.warlocks.length) {
      message('No Warlock in this report', 'This page only looks at Warlocks. Try a report with one in it.' + (rep.fights.some(function (f) { return f.encounterID > 0; }) ? ' A raid log code for XNRT can still be made below.' : ''), true);
      $('result').hidden = false;
      return;
    }
    const bySource = rep.warlocks.find(function (w) { return w.id === ownerOf(rep, link.source); });
    const most = rep.warlocks.slice().sort(function (p, q) { return q.fights.length - p.fights.length; })[0];
    state.player = bySource || (rep.warlocks.length === 1 || sample ? most : null);
    if (link.source != null && !bySource && !state.player) message('That player is not a Warlock', 'Choose a Warlock below.', true);
    $('result').hidden = false;
    choosePlayer(state.player);
  } catch (e) {
    if (job === state.job) showError(e);
  } finally {
    if (job === state.job) progress('');
    $('go').disabled = false; $('demo').disabled = false;
  }
}

// --- For XNRT: the whole report as a raid log code (js/xnrt.js), on its button only ---------------
function xnrt(api, rep) {
  $('xnrt').replaceChildren(xnrtPanel({ rep: rep, make: async function (tell) {
    try {
      const data = await loadXnrt(api, rep, tell);
      return state.rep === rep ? makeXnrtCode(rep, data) : null;      // another report since: nothing
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.kind === 'auth' && !state.sample) { signOut(); account(true); }
        throw new Error(e.message + (e.kind === 'auth' ? ' ' + HELP.auth : ''));
      }
      console.error(e);
      throw new Error('Something went wrong on this page. Reload it and try again.');
    }
  } }));
  $('xnrt').hidden = false;
}

// A link can point at a Warlock's demon; then its owner is meant.
function ownerOf(rep, id) {
  const a = id != null && rep.actors && rep.actors.get ? rep.actors.get(id) : null;
  return a && a.petOwner != null ? a.petOwner : id;
}

function takesPart(f, w) {
  if (w.fights && w.fights.length) return w.fights.indexOf(f.uid) >= 0;
  return !f.players || !f.players.length || f.players.indexOf(w.id) >= 0;
}

function offered() {
  const picked = new Set(pickFights(state.link, state.rep.fights).map(function (f) { return f.uid; }));
  return state.rep.fights.filter(function (f) { return (f.encounterID > 0 || picked.has(f.uid)) && takesPart(f, state.player); });
}

function choosePlayer(w) {
  state.player = w;
  state.edits = w ? loadEdits() : {};
  if (w) {
    const may = new Set(offered().map(function (f) { return f.uid; }));
    const want = pickFights(state.link, state.rep.fights).filter(function (f) { return may.has(f.uid); });
    loadFights(want.map(function (f) { return f.uid; }));
  } else {
    head();
    $('raid').hidden = $('fight').hidden = $('character').hidden = $('noSim').hidden = true;
  }
}

function head(stale) {
  $('report').replaceChildren(reportHead({ rep: state.rep, player: state.player, picked: state.picked, stale: !!stale, fights: state.player ? offered() : [],
    onPlayer: function (id) { message(''); choosePlayer(state.rep.warlocks.find(function (x) { return x.id === id; })); },
    onFights: function (uids) { message(''); loadFights(uids); } }));
}

async function loadFights(uids) {
  const job = ++state.job;
  stopSims();
  dropCompare();
  state.picked = new Set(uids);
  state.list = []; state.current = null; state.view = null;
  $('raid').hidden = $('fight').hidden = $('character').hidden = $('noSim').hidden = true;
  head();
  const fights = state.rep.fights.filter(function (f) { return state.picked.has(f.uid); });
  if (!fights.length) {
    progress('');
    if (offered().length) message('Choose the boss fights', state.link.boss === 0 ? 'The link points at trash. Pick boss fights of this Warlock above.' : 'The link points at no boss fight of this Warlock. Pick some above.', true);
    else message('No boss fight', state.player.name + ' is in none of the boss fights of this report.', true);
    return;
  }
  const key = function (f) { return recordKey(state.rep, state.player.id, f.uid); };
  const missing = fights.filter(function (f) { return !recordCache.has(key(f)); });
  try {
    if (missing.length) {
      progress('Loading ' + (missing.length === 1 ? missing[0].name : missing.length + ' fights') + '…');
      const records = await loadRecords(state.api, state.rep, missing, state.player.id, function (p) { if (job === state.job) progress(progressText(p)); });
      if (job !== state.job) return;
      records.forEach(function (r) { recordCache.set(recordKey(state.rep, state.player.id, r.uid), r); });
    }
    const records = fights.map(function (f) { return recordCache.get(key(f)); }).filter(Boolean);
    progress('');
    if (!records.length) { message('Nothing to show', 'These fights hold no events of ' + state.player.name + '.', true); return; }
    showRecords(records);
  } catch (e) {
    if (job !== state.job) return;
    progress('');
    showError(e);
    head(true);
  }
}

// Every loaded fight of one player of a report.
function recordsOf(rep, player) {
  const out = [];
  rep.fights.forEach(function (f) { const r = recordCache.get(recordKey(rep, player, f.uid)); if (r) out.push(r); });
  return out;
}
function recordKey(rep, player, uid) { return rep.code + '|' + player + '|' + uid; }

function progressText(p) {
  if (typeof p === 'string') return p;
  if (p && typeof p === 'object') {
    if (typeof p.text === 'string') return p.text;
    if (p.total > 0) return 'Loading the log… ' + Math.round(100 * (p.done || 0) / p.total) + '%' + (p.events > 0 ? ', ' + p.events.toLocaleString('en-US') + ' events' : '');
  }
  return 'Loading the log…';
}

// --- Showing -------------------------------------------------------------------------
function showRecords(records) {
  const forever = state.rep.game === 'forever', reasons = records.map(simWhyNot);
  const same = forever && reasons[0] && reasons.every(function (w) { return w === reasons[0]; });      // such as a character below level 60
  $('noSim').hidden = forever && !same;
  if (same) $('noSim').textContent = reasons[0] + ' There is no comparison here: the page shows what the log holds.';
  else if (!forever) $('noSim').textContent = 'This is a report of another game version' + (gameName(state.rep.game) ? ' (' + gameName(state.rep.game) + ')' : '') +
    '. The sim only knows WoW: Forever, so there is no comparison here: the page shows what the log holds.';
  state.list = records.map(function (r, i) {
    const why = reasons[i];
    const x = { record: r, ev: evaluate(r, null, SPELLS), sim: null, guess: null, simState: why ? 'none' : 'wait', simText: forever && !same ? why : '', timeline: null,
      A: null, review: null, reviewState: why ? 'none' : 'wait', reviewText: '', wi: null, cmp: null };
    analyzeFight(x);
    return x;
  });
  pickFight(state.list[0], false);
  raid();
  runSims();
}

// The review's own numbers, made again whenever something new is there.
function analyzeFight(x) {
  x.A = null;
  if (!extra.analyze) return;
  try { x.A = extra.analyze({ record: x.record, sim: x.sim, review: x.review, ev: x.ev }, SPELLS); } catch (e) { console.error(e); }
  if (x.timeline) x.timeline.setReview(x.A);
}

function raid() {
  $('raid').hidden = state.list.length < 2;
  if (state.list.length < 2) return;
  const had = $('raid').contains(document.activeElement) ? Array.from($('raid').querySelectorAll('button')).indexOf(document.activeElement) : -1;
  const box = $('raid').querySelector('.scroll'), left = box ? box.scrollLeft : 0;
  let R = null;
  if (extra.raidReview) try { R = extra.raidReview(state.list, SPELLS); } catch (e) { console.error(e); }
  $('raid').replaceChildren(raidTabs({ list: state.list, sum: evaluateRaid(state.list, SPELLS), R: R, current: state.current, tab: state.raidTab,
    onTab: function (id) { state.raidTab = id; }, onPick: function (x) { pickFight(x, true); raid(); } }));
  const now = $('raid').querySelector('.scroll');
  if (now) now.scrollLeft = left;
  if (had >= 0) { const b = $('raid').querySelectorAll('button')[had]; if (b) b.focus(); }
}

function pickFight(x, move) {
  if (state.current && state.current !== x) { stopWhatIf(state.current); stopCompare(state.current); }
  state.current = x;
  if (!x.timeline) {
    x.timeline = makeTimeline({ record: x.record, sim: x.sim, spells: SPELLS });
    x.timeline.setReview(x.A);
  }
  state.view = fightView(x, { spells: SPELLS, timeline: x.timeline,
    link: function () { return state.sample ? null : permalink(x); },
    text: function () { return reviewOf(x); },
    canWhatIf: typeof simclient.whatIf === 'function', startWhatIf: function () { startWhatIf(x); }, stopWhatIf: function () { stopWhatIf(x); refresh(x); },
    compare: extra.compare ? compareApi(x) : null });
  $('fight').replaceChildren(state.view.root);
  $('fight').hidden = false;
  if (!state.sample) address(hashOf(x));
  character();
  if (move && !state.running && needsWork()) runLoop();
  if (move) {
    const t = $('fightTitle');
    t.focus({ preventScroll: true });
    t.scrollIntoView({ block: 'start' });
  }
}

function reviewOf(x) {
  if (!extra.reviewText || !x.A) return null;
  try { return String(extra.reviewText(x.A, x.ev, x.record) || '') || null; } catch (e) { console.error(e); return null; }
}

// --- The sim, one fight after the other: the fight on screen first -----------------------
function stopSims() {
  state.simJob++;
  state.running = false;
  state.list.forEach(stopWhatIf);
  if (state.abort) state.abort.abort();
  state.abort = null;
  clearTimeout(wait);
}

function runSims() {
  stopSims();
  const all = state.list.filter(function (x) { return x.simState !== 'none'; });
  if (!all.length) return;
  all.forEach(function (x) { x.simState = 'wait'; x.simText = ''; x.reviewState = typeof simclient.review === 'function' ? 'wait' : 'none'; x.reviewText = ''; x.wi = null; });
  refresh(state.current);
  raid();
  runLoop();
}

// The next thing to play: the fight on screen, its review, then the other fights (their reviews when they are looked at).
function needsWork() {
  const c = state.current;
  if (c && c.simState === 'wait') return { x: c, kind: 'sim' };
  if (c && c.simState === 'done' && c.reviewState === 'wait') return { x: c, kind: 'review' };
  const y = state.list.find(function (x) { return x.simState === 'wait'; });
  return y ? { x: y, kind: 'sim' } : null;
}

async function runLoop() {
  const job = state.simJob, stop = new AbortController();
  state.abort = stop;
  state.running = true;
  for (let w = needsWork(); w; w = needsWork()) {
    await (w.kind === 'sim' ? simFight(w.x, job, stop.signal) : reviewFight(w.x, job, stop.signal));
    if (job !== state.simJob) return;
    refresh(w.x);
    if (w.kind === 'sim' || state.list.length > 1) raid();
  }
  state.running = false;
}

async function reviewFight(x, job, signal) {
  x.reviewState = 'run';
  x.reviewText = '';
  const tell = function (p) {
    if (job !== state.simJob) return;
    x.reviewText = 'The review plays some more fights… ' + (p > 0 ? Math.round(100 * p) + '%' : '');
    if (x === state.current && state.view) state.view.say();
  };
  tell(0);
  try {
    const review = await simclient.review({ record: x.record, character: ownCharacter(x), signal: signal }, tell);
    if (job !== state.simJob) return;
    x.review = review;
    x.reviewState = 'done';
  } catch (e) {
    if (job !== state.simJob) return;
    console.error(e);
    x.review = null;
    x.reviewState = 'failed';
  }
  x.reviewText = '';
  analyzeFight(x);
  sideBySide(x);
}

async function simFight(x, job, signal) {
    try {
      const sim = await simclient.simulate({ record: x.record, character: ownCharacter(x), signal: signal }, function (p) {
        if (job !== state.simJob) return;
        x.simText = 'Simulating this fight… ' + Math.round(100 * p) + '%';
        if (x === state.current && state.view) state.view.say();
      });
      if (job !== state.simJob) return;
      x.sim = sim;
      x.ev = evaluate(x.record, sim, SPELLS);
      x.review = null;                                // belongs to the older character
      x.simState = 'done';
      if (x === state.current && state.panel) state.panel.setSim(sim);
      if (x.timeline) x.timeline.setSim(sim);
    } catch (e) {
      if (job !== state.simJob) return;
      console.error(e);
      x.sim = null;
      x.ev = evaluate(x.record, null, SPELLS);
      x.review = null;
      x.simState = 'failed';
      x.simText = (e && e.message ? e.message + ' ' : '') + 'The numbers from the log are complete.';
      if (x.timeline) x.timeline.setSim(null);
    }
    analyzeFight(x);
    if (x.cmp && x.cmp.redo && x.cmp.again) x.cmp.again(); else sideBySide(x);
}

function refresh(x) { if (x && x === state.current && state.view) state.view.update(); }

// --- What if: only on its button, only for the fight on screen -----------------------------
async function startWhatIf(x) {
  stopWhatIf(x);
  if (!x.sim || typeof simclient.whatIf !== 'function') return;
  const stop = new AbortController(), job = state.simJob, me = { state: 'run', progress: 0, result: null, text: '', stop: stop };
  x.wi = me;
  refresh(x);
  const here = function () { return x.wi === me && job === state.simJob; };
  let last = -1;
  try {
    const result = await simclient.whatIf({ record: x.record, character: ownCharacter(x), signal: stop.signal }, function (p) {
      if (!here()) return;
      me.progress = p;
      if (Math.round(50 * p) !== last) { last = Math.round(50 * p); if (x === state.current && state.view) state.view.sayWhatIf(); }
    });
    if (!here()) return;
    me.state = 'done'; me.result = result;
  } catch (e) {
    if (!here()) return;
    if (!e || e.name !== 'AbortError') console.error(e);
    me.state = 'failed'; me.text = e && e.name === 'AbortError' ? 'Stopped.' : 'The sim could not work this out. ' + (e && e.message ? e.message : '');
  }
  refresh(x);
}
function stopWhatIf(x) {
  const w = x && x.wi;
  if (!w || w.state !== 'run') return;
  w.stop.abort();
  x.wi = null;
}

// --- Compare with another fight ---------------------------------------------------------------
function dropCompare() { state.list.forEach(stopCompare); }
function stopCompare(x) {
  const m = x && x.cmp;
  if (!m) return;
  if (m.stop) m.stop.abort();
  if (m.state === 'load' || m.state === 'choose') x.cmp = null;
}

function compareApi(x) {
  const rep = state.rep, me = state.player, f = rep.fights.find(function (q) { return q.uid === x.record.uid; }), groups = [];
  const others = f ? rep.warlocks.filter(function (w) { return w.id !== me.id && takesPart(f, w); }) : [];
  if (others.length) groups.push({ title: 'Another Warlock in this fight', items: others.map(function (w) { return { value: w.id + '|' + f.uid, label: w.name }; }) });
  const again = f && f.encounterID > 0 ? rep.fights.filter(function (q) { return q.encounterID === f.encounterID && q.uid !== f.uid; }) : [], tries = [];
  again.forEach(function (q) { rep.warlocks.forEach(function (w) { if (takesPart(q, w) && (w.id === me.id || again.length * rep.warlocks.length <= 40)) tries.push({ own: w.id === me.id, value: w.id + '|' + q.uid, label: (w.id === me.id ? '' : w.name + ': ') + q.name + (q.kill ? ', kill' : ', wipe') + ' after ' + clockOf(q.end - q.start) + ', ' + ago(q, rep) }); }); });
  tries.sort(function (a, b) { return (b.own ? 1 : 0) - (a.own ? 1 : 0); });
  if (tries.length) groups.push({ title: 'This boss again', items: tries });
  return { groups: function () { return groups; },
    pick: function (value) {
      const p = value.split('|');
      loadCompare(x, state.api, rep, Number(p[0]), p[1]);
    },
    link: state.sample ? null : function (text) { linkCompare(x, text); },
    choose: function (who, uid) { const m = x.cmp; if (m && m.other) loadCompare(x, m.other.api, m.other.rep, who, uid); } };
}
function ago(f, rep) { return rep.startTime ? new Date(rep.startTime + f.start).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : clockOf(f.start); }
function clockOf(ms) { const s = Math.round(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }

function newCompare(x, text) {
  stopCompare(x);
  const m = { state: 'load', text: text, stop: new AbortController(), entry: null, result: null };
  x.cmp = m;
  refresh(x);
  return m;
}
function failCompare(x, m, e) {
  if (x.cmp !== m) return;
  m.state = 'failed';
  m.text = typeof e === 'string' ? e : e instanceof ApiError ? [e.message, HELP[e.kind] && e.kind !== 'limit' && e.kind !== 'network' ? HELP[e.kind] : ''].filter(Boolean).join(' ') : 'That did not work for these fights.';
  if (typeof e !== 'string' && !(e instanceof ApiError)) console.error(e);
  if (e instanceof ApiError && e.kind === 'auth' && !state.sample) { signOut(); account(true); }
  refresh(x);
}

async function linkCompare(x, text) {
  const link = parseLink(text);
  if (!link || link.error) { const m = newCompare(x, ''); failCompare(x, m, (link && link.error) || 'Paste the link of a Warcraft Logs report.'); return; }
  const m = newCompare(x, 'Loading the other report…');
  try {
    const api = link.code === state.rep.code ? state.api : makeApi({ getToken: function () { return token(); } });
    const rep = link.code === state.rep.code ? state.rep : await loadReport(api, link);
    if (x.cmp !== m) return;
    if (!rep.warlocks.length) { failCompare(x, m, 'There is no Warlock in that report.'); return; }
    const who = rep.warlocks.find(function (w) { return w.id === ownerOf(rep, link.source); }) || (rep.warlocks.length === 1 ? rep.warlocks[0] : null);
    const may = function (id) { const w = rep.warlocks.find(function (q) { return q.id === id; }); return w ? rep.fights.filter(function (q) { return takesPart(q, w) && q.encounterID > 0; }) : []; };
    const pointed = pickFights(link, rep.fights), here = who ? pointed.filter(function (q) { return takesPart(q, who); }) : [];
    const same = here.filter(function (q) { return q.encounterID > 0 && q.encounterID === x.record.encounterID; });
    const one = link.fight != null && here.length === 1 ? here[0] : same.length === 1 ? same[0] : null;
    if (who && one) { loadCompare(x, api, rep, who.id, one.uid); return; }
    const first = who || rep.warlocks[0], options = may(first.id), best = options.find(function (q) { return q.encounterID === x.record.encounterID; });
    m.state = 'choose'; m.other = { api: api, rep: rep };
    m.choices = { warlocks: rep.warlocks, who: first.id, fights: may, fight: best ? best.uid : null };
    refresh(x);
  } catch (e) { failCompare(x, m, e); }
}

async function loadCompare(x, api, rep, who, uid) {
  const m = newCompare(x, 'Loading the other fight…');
  const here = function () { return x.cmp === m; };
  try {
    const w = rep.warlocks.find(function (q) { return q.id === who; }), f = rep.fights.find(function (q) { return q.uid === uid; });
    if (!w || !f) { failCompare(x, m, 'That fight is not in the report.'); return; }
    const key = recordKey(rep, who, uid);
    let record = recordCache.get(key);
    if (!record) {
      record = (await loadRecords(api, rep, [f], who, function (p) { if (here() && m.state === 'load') { m.text = progressText(p); if (x === state.current && state.view) state.view.sayCompare(); } }))[0];
      if (!here()) return;
      if (!record) { failCompare(x, m, 'That fight holds no events of ' + w.name + '.'); return; }
      recordCache.set(key, record);
    }
    const noSim = simWhyNot(record), b = { record: record, sim: null, ev: evaluate(record, null, SPELLS), A: null, review: null, guess: null };
    m.entry = b;
    const sameWho = rep === state.rep && who === state.player.id, own = sameWho ? state.list.find(function (y) { return y.record.uid === uid; }) : null;
    m.again = sameWho ? function () { loadCompare(x, api, rep, who, uid); } : null;      // same player: a changed character counts for both
    m.state = 'done';
    m.text = noSim || 'The sim plays the other fight…';
    again();
    if (noSim) return;
    b.guess = sameWho && own ? guessOf(own) : guessCharacter(record, { records: recordsOf(rep, who) });   // the same character as in the main view
    const character = sameWho ? makeCharacter(state.edits, b.guess) : makeCharacter({}, b.guess);
    b.sim = await simclient.simulate({ record: record, character: character, signal: m.stop.signal }, function (p) { if (here()) { const t = 'The sim plays the other fight… ' + Math.round(100 * p) + '%'; if (t !== m.text) { m.text = t; if (x === state.current && state.view) state.view.sayCompare(); } } });
    if (!here()) return;
    b.ev = evaluate(record, b.sim, SPELLS);
    m.text = '';
    again();
  } catch (e) {
    if (!here()) return;
    if (m.state === 'done') { m.text = e && e.name === 'AbortError' ? '' : 'The sim could not play the other fight.'; if (!e || e.name !== 'AbortError') console.error(e); refresh(x); } else failCompare(x, m, e);
  }
  function again() {
    const b = m.entry;
    if (extra.analyze) try { b.A = extra.analyze({ record: b.record, sim: b.sim, review: null, ev: b.ev }, SPELLS); } catch (e) { console.error(e); }
    sideBySide(x);
    refresh(x);
  }
}
// Made again when one of the two has new numbers.
function sideBySide(x) {
  const m = x.cmp;
  if (!m || !m.entry || !extra.compare) return;
  try { m.result = extra.compare({ record: x.record, sim: x.sim, review: x.review, ev: x.ev, A: x.A }, { record: m.entry.record, sim: m.entry.sim, ev: m.entry.ev, A: m.entry.A }, SPELLS); } catch (e) { console.error(e); m.result = null; }
}

// --- The link to a fight: #report=<code>&fight=<uid>&player=<id>&game=<version> ---------------
function hashText(code, fight, player, game) { return 'report=' + code + '&fight=' + fight + '&player=' + player + (game && game !== 'www' ? '&game=' + game : ''); }
function hashOf(x) { return '#' + hashText(state.rep.code, x.record.uid, state.player.id, state.link && state.link.game); }
function linkHash(link) { return hashText(link.code, link.fight + (link.pull != null ? '.' + link.pull : ''), link.source, link.game); }
function permalink(x) { return location.origin + location.pathname.replace(/index\.html$/, '') + hashOf(x); }
function address(hash) {
  state.shown = hash;
  try { if (location.hash !== hash) history.replaceState(null, '', location.pathname + location.search + hash); } catch (e) { /* the page works without it */ }
}
// Strict: every part must look right, anything else is ignored.
function readHash(text) {
  const m = /^#report=((?:a:)?[A-Za-z0-9]{16})&fight=(\d{1,6}(?:\.\d{1,6})?)&player=(\d{1,9})(?:&game=([a-z]{2,10}))?$/.exec(text || '');
  if (!m || (m[4] && GAME_HOSTS.indexOf(m[4]) < 0)) return null;
  return { code: m[1], fight: m[2], player: Number(m[3]), game: m[4] || 'www',
    link: 'https://' + (m[4] || 'www') + '.warcraftlogs.com/reports/' + m[1] + '#fight=' + m[2] + '&source=' + m[3] };
}
function fromHash() {
  const h = readHash(location.hash);
  if (!h) return false;
  $('link').value = h.link;
  check();
  return true;
}

// --- Your character -------------------------------------------------------------------
function charKey() { return CHAR + state.rep.game + '.' + state.player.name + '.' + (state.player.server || ''); }
function loadEdits() {
  if (state.sample) return {};
  try { const e = JSON.parse(stored('localStorage', charKey()) || '{}'); return e && typeof e === 'object' && !Array.isArray(e) ? e : {}; } catch (e) { return {}; }
}
function saveEdits() {
  if (state.sample) return;
  stored('localStorage', charKey(), Object.keys(state.edits).length ? JSON.stringify(state.edits) : null);
}

function guessOf(x) {
  if (!x.guess) x.guess = guessCharacter(x.record, { records: state.list.map(function (y) { return y.record; }) });
  return x.guess;
}
function ownCharacter(x) { return makeCharacter(state.edits, guessOf(x)); }

function character() {
  const box = $('character'), x = state.current;
  box.hidden = !x || x.simState === 'none';
  if (box.hidden) return;
  let guess;
  try { guess = guessOf(x); } catch (e) { console.error(e); box.hidden = true; return; }
  state.panel = characterPanel({ guess: guess, edits: state.edits, name: state.player.name,
    onEdit: function (edits, redraw) {
      stopSims();
      state.list.forEach(function (x) { if (x.cmp) x.cmp.redo = true; if (x.simState !== 'none') { x.simState = 'wait'; x.reviewState = 'wait'; } });   // nothing of the old character may start again
      state.edits = edits;
      saveEdits();
      if (redraw) character();
      wait = setTimeout(runSims, 400);
    } });
  const at = box.contains(document.activeElement) ? document.activeElement.id : '', old = box.querySelector('details');
  const openBefore = !!old && old.open;
  box.replaceChildren(state.panel.root);
  if (openBefore) box.querySelector('details').open = true;
  if (at && $(at)) $(at).focus();
  if (x.sim) state.panel.setSim(x.sim);
}

// --- Example ---------------------------------------------------------------------------
async function demo() {
  message('');
  $('demo').disabled = true;
  progress('Loading the example…');
  let sample = null;
  try { sample = await import('../mock/sample.js'); } catch (e) { console.error(e); }
  $('demo').disabled = false;
  progress('');
  if (!sample) { message('The example is not available', 'Paste a link of your own instead.', true); return; }
  await open(makeApi({ getToken: function () { return 'example'; }, fetchFn: sample.sampleFetch }), parseLink(sample.sampleLink), true);
}

// --- Start -----------------------------------------------------------------------------
async function start() {
  $('stay').checked = stored('localStorage', STAY) === '1';
  $('linkForm').addEventListener('submit', function (e) { e.preventDefault(); check(); });
  $('connect').addEventListener('click', connect);
  $('signOut').addEventListener('click', function () { signOut(); account(); message('Signed out', 'This page no longer holds your sign-in.', true); });
  $('demo').addEventListener('click', demo);
  $('demoRow').hidden = false;

  const draft = stored('sessionStorage', DRAFT);
  if (draft) $('link').value = draft;
  let back = null;
  try { back = await finishSignIn(); } catch (e) { console.error(e); back = { error: 'The sign-in could not be finished. Please try again.' }; }
  if (back && back.link) $('link').value = back.link;
  account(!!(back && back.error));
  if (back && back.error) message('Not signed in', back.error);
  else if (back && $('link').value.trim()) check();
  else if (!back) fromHash();
  window.addEventListener('hashchange', function () { if (location.hash !== state.shown) fromHash(); });
}

start();
