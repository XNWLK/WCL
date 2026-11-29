// The page: sign-in, loading a report, and showing the result. Everything it shows is built in ui.js and timeline.js.
import { configured, token, signIn, signOut, finishSignIn } from './auth.js';
import { parseLink, pickFights } from './links.js';
import { makeApi, ApiError } from './api.js';
import { loadReport, loadRecords } from './report.js';
import { SPELLS } from './spells.js';
import { guessCharacter, makeCharacter, simWhyNot } from './character.js';
import { simulate } from './simclient.js';
import { evaluate, evaluateRaid } from './evaluate.js';
import { reportHead, raidView, fightView, characterPanel, gameName } from './ui.js';
import { makeTimeline } from './timeline.js';

const $ = function (id) { return document.getElementById(id); };
const DRAFT = 'xnwlk.wcl.link', CHAR = 'xnwlk.wcl.character.', STAY = 'xnwlk.wcl.stay';

// What is on the page now. `job` counts up with every new load or change, so a late answer of an older one is dropped.
const state = { job: 0, simJob: 0, link: null, rep: null, api: null, sample: false, player: null, picked: new Set(), list: [], current: null, view: null, panel: null, edits: {}, abort: null };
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
  state.rep = null; state.player = null; state.list = []; state.current = null; state.view = null; state.picked = new Set();
  recordCache.clear();
  $('result').hidden = true;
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
  const job = state.job;
  state.api = api; state.link = link; state.sample = sample;
  $('go').disabled = true; $('demo').disabled = true;
  progress(sample ? 'Loading the example…' : 'Loading the report…');
  try {
    const rep = await loadReport(api, link);
    if (job !== state.job) return;
    state.rep = rep;
    $('sampleNote').hidden = !sample;
    if (!rep.warlocks.length) {
      message('No Warlock in this report', 'This page only looks at Warlocks. Try a report with one in it.', true);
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
  const key = function (f) { return state.player.id + '|' + f.uid; };
  const missing = fights.filter(function (f) { return !recordCache.has(key(f)); });
  try {
    if (missing.length) {
      progress('Loading ' + (missing.length === 1 ? missing[0].name : missing.length + ' fights') + '…');
      const records = await loadRecords(state.api, state.rep, missing, state.player.id, function (p) { if (job === state.job) progress(progressText(p)); });
      if (job !== state.job) return;
      records.forEach(function (r) { recordCache.set(state.player.id + '|' + r.uid, r); });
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
    return { record: r, ev: evaluate(r, null, SPELLS), sim: null, guess: null, simState: why ? 'none' : 'wait', simText: forever && !same ? why : '', timeline: null };
  });
  pickFight(state.list[0], false);
  raid();
  runSims();
}

function raid() {
  $('raid').hidden = state.list.length < 2;
  if (state.list.length < 2) return;
  const had = $('raid').contains(document.activeElement) ? Array.from($('raid').querySelectorAll('button')).indexOf(document.activeElement) : -1;
  const box = $('raid').querySelector('.scroll'), left = box ? box.scrollLeft : 0;
  $('raid').replaceChildren(raidView(state.list, evaluateRaid(state.list, SPELLS), state.current, function (x) { pickFight(x, true); raid(); }));
  const now = $('raid').querySelector('.scroll');
  if (now) now.scrollLeft = left;
  if (had >= 0) { const b = $('raid').querySelectorAll('button')[had]; if (b) b.focus(); }
}

function pickFight(x, move) {
  state.current = x;
  if (!x.timeline) x.timeline = makeTimeline({ record: x.record, sim: x.sim, spells: SPELLS });
  state.view = fightView(x, { spells: SPELLS, timeline: x.timeline });
  $('fight').replaceChildren(state.view.root);
  $('fight').hidden = false;
  character();
  if (move) {
    const t = $('fightTitle');
    t.focus({ preventScroll: true });
    t.scrollIntoView({ block: 'start' });
  }
}

// --- The sim, one fight after the other -----------------------------------------------
function stopSims() {
  state.simJob++;
  if (state.abort) state.abort.abort();
  state.abort = null;
  clearTimeout(wait);
}

async function runSims() {
  stopSims();
  const job = state.simJob, stop = new AbortController();
  state.abort = stop;
  const order = [state.current].concat(state.list.filter(function (x) { return x !== state.current; })).filter(function (x) { return x && x.simState !== 'none'; });
  if (!order.length) return;
  order.forEach(function (x) { x.simState = 'wait'; x.simText = ''; });
  refresh(state.current);
  raid();
  for (const x of order) {
    try {
      const sim = await simulate({ record: x.record, character: ownCharacter(x), signal: stop.signal }, function (p) {
        if (job !== state.simJob) return;
        x.simText = 'Simulating this fight… ' + Math.round(100 * p) + '%';
        if (x === state.current && state.view) state.view.say();
      });
      if (job !== state.simJob) return;
      x.sim = sim;
      x.ev = evaluate(x.record, sim, SPELLS);
      x.simState = 'done';
      if (x === state.current && state.panel) state.panel.setSim(sim);
      if (x.timeline) x.timeline.setSim(sim);
    } catch (e) {
      if (job !== state.simJob) return;
      console.error(e);
      x.sim = null;
      x.ev = evaluate(x.record, null, SPELLS);
      x.simState = 'failed';
      x.simText = (e && e.message ? e.message + ' ' : '') + 'The numbers from the log are complete.';
      if (x.timeline) x.timeline.setSim(null);
    }
    refresh(x);
    raid();
  }
}

function refresh(x) { if (x === state.current && state.view) state.view.update(); }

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
}

start();
