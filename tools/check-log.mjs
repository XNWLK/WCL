// Checks of the log side: sign-in, links, API, report, record. Plain node, no network: node tools/check-log.mjs
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as config from '../js/config.js';
import * as auth from '../js/auth.js';
import { parseLink, pickFights, gameOfHost } from '../js/links.js';
import { makeApi, ApiError, OVERVIEW_QUERY, EVENTS_QUERY } from '../js/api.js';
import { loadReport, loadRecords as loadRecordsWith } from '../js/report.js';
import { buildRecord } from '../js/record.js';
import * as spellData from '../js/spells.js';
import { buffsFrom } from '../js/buffs.js';

// without the raid's debuffs, which have their own checks
const loadRecords = (api, rep, fights, id, onProgress) => loadRecordsWith(api, rep, fights, id, onProgress, { ...spellData, DEBUFF_IDS: [] });
let passed = 0;
let failed = 0;
let group = '';
const counts = {};
function ok(cond, what) {
  if (cond) { passed++; counts[group] = (counts[group] || 0) + 1; } else { failed++; console.log(`FAIL [${group}] ${what}`); }
}
const same = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const near = (a, b, what, by = 0.011) => ok(typeof a === 'number' && Math.abs(a - b) <= by, `${what}: got ${a}, want ${b}`);
async function fails(fn, kind, what) {
  try { await fn(); ok(false, `${what}: no error`); return null; } catch (e) {
    ok(e instanceof ApiError && e.kind === kind, `${what}: ${e.kind || e.stack}, want ${kind}`);
    ok(typeof e.message === 'string' && e.message.length > 10 && !/SECRET/.test(e.message + (e.detail || '')), `${what}: friendly message without the token`);
    return e;
  }
}

// ------------------------------------------------------------------ sign-in
group = 'auth';
function fakeStorage(broken) {
  const m = new Map();
  if (broken) { const no = () => { throw new Error('blocked'); }; return { getItem: no, setItem: no, removeItem: no, m }; }
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}
function fakeEnv(over = {}) {
  const env = {
    clientId: 'test-client-id', sessionStorage: fakeStorage(), localStorage: fakeStorage(), went: [], replaced: [], posts: [], time: 1e12,
    crypto: globalThis.crypto, now: () => env.time,
    location: { origin: 'https://xnwlk.github.io', pathname: '/WCL/', search: '', hash: '', assign: (u) => env.went.push(u) },
    history: { replaceState: (a, b, u) => { env.replaced.push(u); env.location.search = u.includes('?') ? u.slice(u.indexOf('?')).split('#')[0] : ''; } },
    answer: { ok: true, status: 200, json: async () => ({ access_token: 'SECRET.abc', token_type: 'Bearer', expires_in: 86400 }) },
    fetch: async (u, i) => { env.posts.push([u, i]); if (env.answer instanceof Error) throw env.answer; return env.answer; },
    ...over,
  };
  return env;
}
same(await auth.challengeOf('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', 'RFC 7636 appendix B');
ok(auth.configured({ clientId: '' }) === false, 'empty id is not configured');
ok(auth.configured({ clientId: 'abcdefgh-1234' }) === true, 'an id is configured');
ok(auth.configured({ clientId: '<script>' }) === false, 'odd id is not configured');
ok(typeof config.CLIENT_ID === 'string' && !/secret/i.test(config.CLIENT_ID), 'client id is text');
same((await auth.signIn({}, fakeEnv({ clientId: '' }))).error, 'The sign-in is not set up yet on this page.', 'no id, no sign-in');
for (const [origin, pathname, want] of [
  ['https://xnwlk.github.io', '/WCL/', 'https://xnwlk.github.io/WCL/'], ['https://xnwlk.github.io', '/WCL/index.html', 'https://xnwlk.github.io/WCL/'],
  ['https://xnwlk.github.io', '/WCL', 'https://xnwlk.github.io/WCL/'], ['http://localhost:4185', '/', 'http://localhost:4185/'],
  ['http://localhost:4185', '/index.html', 'http://localhost:4185/'],
]) same(auth.redirectUri({ location: { origin, pathname, search: '?code=1', hash: '#x' } }), want, 'redirect address');

async function started(opt = {}, over = {}) {
  const env = fakeEnv(over);
  const r = await auth.signIn(opt, env);
  const url = env.went.length ? new URL(env.went[0]) : null;
  return { env, r, url, pending: JSON.parse([...env.sessionStorage.m.values()][0] || 'null') };
}
{
  const { env, r, url, pending } = await started({ remember: false, link: 'https://www.warcraftlogs.com/reports/abcdefghABCDEFGH' });
  same(r, {}, 'signIn result');
  same(url.origin + url.pathname, config.AUTHORIZE_URL, 'authorize address');
  const q = Object.fromEntries(url.searchParams);
  same(Object.keys(q).sort(), ['client_id', 'code_challenge', 'code_challenge_method', 'redirect_uri', 'response_type', 'state'], 'authorize parameters');
  ok(q.response_type === 'code' && q.code_challenge_method === 'S256' && q.client_id === 'test-client-id' && q.redirect_uri === 'https://xnwlk.github.io/WCL/', 'authorize values');
  ok(/^[A-Za-z0-9._~-]{43,128}$/.test(pending.verifier), 'verifier length and letters');
  ok(/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge), 'challenge is base64url, no padding');
  same(q.code_challenge, createHash('sha256').update(pending.verifier).digest('base64url'), 'challenge = S256(verifier)');
  ok(q.state.length >= 32 && q.state === pending.state && !url.href.includes(pending.verifier), 'state random, verifier not in the address');
  ok(env.localStorage.m.size === 0 && env.posts.length === 0, 'nothing in localStorage, nothing sent');
  const second = await started();
  ok(second.pending.state !== pending.state && second.pending.verifier !== pending.verifier, 'every sign-in has its own values');
  // coming back
  env.location.search = `?code=def502%2Babc&state=${pending.state}&keep=1`;
  env.location.hash = '#part';
  const done = await auth.finishSignIn(env);
  same(done, { link: 'https://www.warcraftlogs.com/reports/abcdefghABCDEFGH' }, 'finishSignIn');
  same(env.replaced, ['/WCL/?keep=1#part'], 'code and state left the address bar');
  same(env.posts.length, 1, 'one token request');
  const [u, i] = env.posts[0];
  same(u, config.TOKEN_URL, 'token address');
  ok(i.method === 'POST' && i.body instanceof URLSearchParams && i.credentials === 'omit' && i.redirect === 'error', 'token request form');
  same(Object.fromEntries(i.body), { client_id: 'test-client-id', code_verifier: pending.verifier, redirect_uri: 'https://xnwlk.github.io/WCL/', grant_type: 'authorization_code', code: 'def502+abc' }, 'token request body');
  same(auth.token(env), 'SECRET.abc', 'token');
  ok([...env.sessionStorage.m.keys()].some((k) => /token/.test(k)) && env.localStorage.m.size === 0, 'token in sessionStorage only');
  ok(![...env.sessionStorage.m.keys()].some((k) => /pending/.test(k)), 'verifier is gone');
  same(await auth.finishSignIn(env), null, 'second call does nothing');
  env.location.search = `?code=again&state=${pending.state}`;
  ok(!!(await auth.finishSignIn(env)).error && env.posts.length === 1, 'a replayed answer is refused');
  auth.signOut(env);
  ok(auth.token(env) === null && env.sessionStorage.m.size === 0, 'signed out');
}
{
  const { env, pending } = await started({ remember: true, link: 'x'.repeat(5000) });
  ok(pending.link.length === 2000, 'pasted text is cut');
  env.location.search = `?state=${pending.state}&code=c`;
  await auth.finishSignIn(env);
  ok(env.localStorage.m.size === 1 && env.sessionStorage.m.size === 0 && auth.token(env) === 'SECRET.abc', 'remembered: localStorage only');
  env.time += 86400 * 1000 - 30000;
  same(auth.token(env), null, 'a token that is about to run out is not used');
  auth.signOut(env);
  ok(env.localStorage.m.size === 0, 'sign out clears localStorage');
}
for (const [what, search, change, want] of [
  ['wrong state', () => '?code=c&state=evil', null, /does not belong/], ['no state', () => '?code=c', null, /does not belong/],
  ['cancelled', (s) => `?error=access_denied&state=${s}`, null, /cancelled/], ['refused', (s) => `?error=server_error&state=${s}`, null, /did not accept/],
  ['too late', (s) => `?code=c&state=${s}`, (e) => { e.time += 3600e3; }, /too long/],
  ['http error', (s) => `?code=c&state=${s}`, (e) => { e.answer = { ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) }; }, /did not finish/],
  ['no json', (s) => `?code=c&state=${s}`, (e) => { e.answer = { ok: true, status: 200, json: async () => { throw new Error('x'); } }; }, /did not finish/],
  ['token with a line break', (s) => `?code=c&state=${s}`, (e) => { e.answer = { ok: true, status: 200, json: async () => ({ access_token: 'a\r\nb' }) }; }, /did not finish/],
  ['network', (s) => `?code=c&state=${s}`, (e) => { e.answer = new Error('offline'); }, /could not be reached/],
]) {
  const { env, pending } = await started({ link: 'L' });
  env.location.search = search(pending.state);
  if (change) change(env);
  const r = await auth.finishSignIn(env);
  ok(r && want.test(r.error) && !r.error.includes('SECRET'), `${what}: ${r && r.error}`);
  ok(env.location.search === '' && auth.token(env) === null, `${what}: address clean, no token`);
  ok(/state|belong/.test(r.error) ? true : r.link === 'L', `${what}: link kept`);
  if (/state/.test(what)) ok(env.posts.length === 0, `${what}: nothing sent`);
}
{
  const env = fakeEnv();
  env.location.search = '?code=c&state=s';
  ok(/not started/.test((await auth.finishSignIn(env)).error) && !env.posts.length, 'answer without a start');
  ok(/blocks storage/.test((await started({}, { sessionStorage: fakeStorage(true) })).r.error), 'blocked storage: clear error');
  ok(/secure/.test((await auth.signIn({}, fakeEnv({ crypto: {} }))).error), 'no crypto: clear error');
  // storage that breaks after the redirect: the token lives in memory
  const s = await started();
  s.env.location.search = `?code=c&state=${s.pending.state}`;
  s.env.sessionStorage.setItem = () => { throw new Error('full'); };
  await auth.finishSignIn(s.env);
  same(auth.token(s.env), 'SECRET.abc', 'token kept in memory');
  auth.signOut(s.env);
  const bad = fakeEnv();
  Object.defineProperty(bad, 'sessionStorage', { get() { throw new Error('denied'); } });
  same(auth.token(bad), null, 'storage getter that throws');
  bad.localStorage.setItem('xnwlk.wcl.token', '{bad json');
  same(auth.token(bad), null, 'broken stored token');
  bad.localStorage.setItem('xnwlk.wcl.token', JSON.stringify({ token: 'a b', until: 9e15 }));
  same(auth.token(bad), null, 'stored token with odd letters');
}

// ------------------------------------------------------------------ links
group = 'links';
const C = 'aBcDeFgH12345678';
const good = [
  [`https://www.warcraftlogs.com/reports/${C}`, { game: 'www', fight: null, source: null, boss: null, wipes: null }],
  [`https://forever.warcraftlogs.com/reports/${C}?fight=15&type=damage-done`, { game: 'forever', fight: 15 }],
  [`http://vanilla.warcraftlogs.com/reports/${C}/`, { game: 'vanilla' }],
  [`https://warcraftlogs.com/reports/${C}`, { game: 'www' }],
  [`https://de.warcraftlogs.com/reports/${C}`, { game: 'www' }],
  [`https://de.classic.warcraftlogs.com/reports/${C}`, { game: 'classic' }],
  [`https://fresh.de.warcraftlogs.com/reports/${C}`, { game: 'fresh' }],
  [`https://SOD.WarcraftLogs.com/reports/${C}`, { game: 'sod' }],
  [`forever.warcraftlogs.com/reports/${C}?fight=last`, { game: 'forever', fight: 'last' }],
  [`  <https://forever.warcraftlogs.com/reports/${C}?source=44>  `, { source: 44 }],
  [`https://forever.warcraftlogs.com/reports/${C}?fight=3&source=50.1`, { fight: 3, source: 50, sourceInstance: 1 }],
  [`https://forever.warcraftlogs.com/reports/${C}?type=damage-done&boss=-2&difficulty=0&wipes=2`, { boss: -2, wipes: 2, fight: null, difficulty: 0 }],
  [`https://forever.warcraftlogs.com/reports/${C}?boss=-3`, { boss: -3 }],
  [`https://forever.warcraftlogs.com/reports/${C}?boss=0`, { boss: 0 }],
  [`https://forever.warcraftlogs.com/reports/${C}?boss=663&wipes=1`, { boss: 663, wipes: 1 }],
  [`https://classic.warcraftlogs.com/reports/${C}#fight=7&source=12`, { fight: 7, source: 12 }],
  [`https://classic.warcraftlogs.com/reports/${C}#fight=last`, { fight: 'last' }],
  [`https://forever.warcraftlogs.com/reports/${C}?fight=3&pull=2`, { fight: 3, pull: 2 }],
  [`https://forever.warcraftlogs.com/reports/a:${C}?fight=2`, { code: 'a:' + C, fight: 2 }],
  [`https://forever.warcraftlogs.com/reports/a%3A${C}`, { code: 'a:' + C }],
  [`https://forever.warcraftlogs.com/reports/${C}?fight=abc&source=x&boss=1e9&wipes=7`, { fight: null, source: null, boss: null, wipes: null }],
  [`https://forever.warcraftlogs.com/reports/${C}?fight=-1&source=-5`, { fight: null, source: null }],
  [`https://forever.warcraftlogs.com/reports/${C}?__proto__=1&constructor=2&fight=4`, { fight: 4 }],
];
for (const [text, want] of good) {
  const r = parseLink(text);
  ok(!r.error, `${text}: ${r.error}`);
  if (!want.code) same(r.code, C, text);
  for (const k of Object.keys(want)) same(r[k], want[k], `${text} ${k}`);
}
const evil = [
  '', '   ', null, undefined, 'hello', '12345', {}, 'warcraftlogs.com',
  `https://evilwarcraftlogs.com/reports/${C}`, `evilwarcraftlogs.com/reports/${C}`, `https://warcraftlogs.com.evil.com/reports/${C}`,
  `https://www.warcraftlogs.com@evil.com/reports/${C}`, `https://user:pw@www.warcraftlogs.com/reports/${C}`, `https://www@warcraftlogs.com/reports/${C}`,
  `https://evil.com/https://www.warcraftlogs.com/reports/${C}`, `https://evil.com/?u=www.warcraftlogs.com/reports/${C}`, `https://evil.com#www.warcraftlogs.com/reports/${C}`,
  `https://evil.com\\@www.warcraftlogs.com/reports/${C}`, `https://www.warcraftlogs.com\\.evil.com/reports/${C}`, `https://evil.warcraftlogs.com/reports/${C}`,
  `https://www.evil.warcraftlogs.com/reports/${C}`, `https://www.warcraftlogs.com:8443/reports/${C}`, `https://www.warcraftlogs.com./reports/${C}`,
  `https://www.warcraftlogs.co/reports/${C}`, `https://www-warcraftlogs.com/reports/${C}`, `https://de.fr.warcraftlogs.com/reports/${C}`,
  `https://www.forever.warcraftlogs.com/reports/${C}`, `https://..warcraftlogs.com/reports/${C}`, `https://wаrcraftlogs.com/reports/${C}`,
  `https://www.warcraftlogѕ.com/reports/${C}`, `javascript:alert(1)//warcraftlogs.com/reports/${C}`, `data:text/html,https://www.warcraftlogs.com/reports/${C}`,
  `file:///www.warcraftlogs.com/reports/${C}`, `ftp://www.warcraftlogs.com/reports/${C}`, `//www.warcraftlogs.com/reports/${C}`, `https:www.warcraftlogs.com/reports/${C}`,
  `https:///www.warcraftlogs.com/reports/${C}`, `https://www.warcraft\nlogs.com/reports/${C}`, `https://www.warcraftlogs.com/reports/${C} and more`,
  `https://www.warcraftlogs.com/reports/${C}x`, 'https://www.warcraftlogs.com/reports/short', `https://www.warcraftlogs.com/reports/${C}/../../x`,
  'https://www.warcraftlogs.com/reports/<script>1234567', `https://www.warcraftlogs.com/reports/${C}"}){x`, `https://www.warcraftlogs.com/guild/reports-list/1/${C}`,
  `https://www.warcraftlogs.com/reports/b:${C}`, 'https://www.warcraftlogs.com/reports/compare/' + C, 'https://www.warcraftlogs.com/reports/' + C + '?x=' + 'y'.repeat(3000),
  `https://__proto__.warcraftlogs.com/reports/${C}`, `https://constructor.warcraftlogs.com/reports/${C}`,
];
for (const text of evil) {
  const r = parseLink(text);
  ok(typeof r.error === 'string' && r.code === undefined && r.game === undefined, `must be refused: ${String(text).slice(0, 90)}`);
}
for (const g of config.GAME_HOSTS) same(gameOfHost(`${g}.warcraftlogs.com`), g, 'game host');
same([gameOfHost(undefined), gameOfHost('warcraftlogs.com'), gameOfHost('com'), gameOfHost('')], [null, 'www', null, null], 'host pieces');

const F = (uid, reportFight, encounterID, kill, start, extra = {}) => ({ uid, reportFight, encounterID, kill, start, end: start + 10, difficulty: 3, isPull: false, players: [], ...extra });
const list = [F('1', 1, 0, false, 0), F('2', 2, 663, false, 100), F('3', 3, 663, true, 200), F('4', 4, 664, true, 300), F('5', 5, 0, false, 400),
  F('6.2', 6, 700, true, 500, { isPull: true }), F('6.5', 6, 701, false, 600, { isPull: true }), F('7', 7, 665, false, 700)];
const uids = (q) => pickFights(parseLink(`https://forever.warcraftlogs.com/reports/${C}${q}`), list).map((f) => f.uid).join(' ');
for (const [q, want] of [
  ['', '3 4 6.2'], ['?boss=-2&wipes=2', '3 4 6.2'], ['?boss=-2&wipes=1', '2 6.5 7'], ['?boss=-2', '2 3 4 6.2 6.5 7'], ['?boss=-3', '2 3 4 6.2 6.5 7'],
  ['?wipes=1', '2 6.5 7'], ['?boss=663', '2 3'], ['?boss=663&wipes=2', '3'], ['?boss=663&difficulty=3', '2 3'], ['?boss=663&difficulty=5', '2 3'], ['?boss=701', '6.5'], ['?boss=999', ''], ['?boss=0', ''],
  ['?fight=2', '2'], ['?fight=1', '1'], ['?fight=6', '6.2 6.5'], ['?fight=6&pull=5', '6.5'], ['?fight=6.2', '6.2'], ['?fight=6&pull=9', '6.2 6.5'], ['?fight=99', ''], ['?fight=last', '7'], ['?fight=2&wipes=2', '2'],
]) same(uids(q), want, `pickFights ${q}`);
same(pickFights({ fight: 'last' }, list.slice(0, 7)).map((f) => f.uid), ['6.2', '6.5'], 'last = the dungeon run');
same(pickFights({ fight: 'last' }, [list[0]]).map((f) => f.uid), ['1'], 'last when there is only trash');
same(pickFights({ fight: null, boss: null, wipes: null }, list.filter((f) => !f.kill)).map((f) => f.uid), ['2', '6.5', '7'], 'no kill at all: the wipes');
same([pickFights(null, []), pickFights({ fight: 'last' }, []), pickFights({ fight: 1 }, null)], [[], [], []], 'empty lists');

// ------------------------------------------------------------------ api
group = 'api';
const answer = (body, status = 200, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[k] ?? null }, json: async () => { if (body === undefined) throw new Error('no json'); return body; } });
const eventsAnswer = (data, next = null) => answer({ data: { rateLimitData: { limitPerHour: 3600, pointsSpentThisHour: 12.5, pointsResetIn: 900 }, reportData: { report: { events: { data, nextPageTimestamp: next } } } } });
function apiWith(...answers) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const a = answers.length > 1 ? answers.shift() : answers[0];
    const v = typeof a === 'function' ? a(calls.length, JSON.parse(init.body)) : a;
    if (v instanceof Error) throw v;
    return v;
  };
  return { api: makeApi({ getToken: () => 'SECRET', fetchFn, sleep: async () => {} }), calls };
}
{
  const { api, calls } = apiWith(eventsAnswer([{ a: 1 }]));
  same(await api.events('forever', C, { dataType: 'Casts', startTime: 5, endTime: 100, sourceID: 3 }), [{ a: 1 }], 'one page');
  const { url, init, body } = calls[0];
  same(url, 'https://www.warcraftlogs.com/api/v2/user', 'address');
  ok(init.method === 'POST' && init.headers.Authorization === 'Bearer SECRET' && init.headers['Content-Type'] === 'application/json', 'request head');
  ok(init.credentials === 'omit' && init.redirect === 'error' && init.referrerPolicy === 'no-referrer' && init.cache === 'no-store', 'no cookies, no redirects');
  ok(!url.includes('SECRET') && !init.body.includes('SECRET'), 'token only in the header');
  same(body.variables, { limit: 10000, dataType: 'Casts', startTime: 5, endTime: 100, sourceID: 3, code: C }, 'variables');
  same(api.rate(), { limit: 3600, spent: 12.5, resetIn: 900 }, 'rate');
}
for (const g of ['evil', 'evil.com/', 'www.evil', '', null, undefined, '__proto__', 'constructor', 'toString', 'forever.warcraftlogs.com@evil', ['www'], { toString: () => 'www' }]) {
  const { api, calls } = apiWith(eventsAnswer([]));
  await fails(() => api.query(g, 'x'), 'host', `game ${String(g)}`);
  same(calls.length, 0, 'nothing was sent');
}
for (const g of config.GAME_HOSTS) {
  const { api, calls } = apiWith(eventsAnswer([]));
  await api.query(g, 'x');
  same(calls.map((c) => c.url), ['https://www.warcraftlogs.com/api/v2/user'], `${g}: the token goes to one address only`);
}
{
  const pages = [eventsAnswer([1, 2], 50), eventsAnswer([], 60), eventsAnswer([3], null)];
  const { api, calls } = apiWith(...pages);
  const seen = [];
  same(await api.events('www', C, { dataType: 'Casts', startTime: 0, endTime: 100 }, (n) => seen.push(n)), [1, 2, 3], 'pages, one of them empty');
  same(calls.map((c) => c.body.variables.startTime), [0, 50, 60], 'continuations');
  same(seen, [2, 2, 3], 'onPage');
  same((await apiWith(eventsAnswer(null)).api.events('www', C, { startTime: 0 })), [], 'no data');
  same((await apiWith(eventsAnswer('[{"x":1}]')).api.events('www', C, { startTime: 0 })), [{ x: 1 }], 'data as text');
  same((await apiWith(eventsAnswer('{broken')).api.events('www', C, { startTime: 0 })), [], 'broken text');
}
await fails(() => apiWith(eventsAnswer([], 10)).api.events('www', C, { startTime: 10 }), 'query', 'page that does not advance');
await fails(() => apiWith(eventsAnswer([], 5)).api.events('www', C, { startTime: 10 }), 'query', 'page that goes back');
await fails(() => apiWith(eventsAnswer([], 'soon')).api.events('www', C, { startTime: 10 }), 'query', 'odd continuation');
{
  const w = apiWith((n) => eventsAnswer([], n * 10));
  await fails(() => w.api.events('www', C, { startTime: 0 }), 'size', 'endless pages');
  ok(w.calls.length === 60, 'page cap');
}
const gql = (message) => answer({ errors: [{ message }] });
for (const [what, a, kind] of [
  ['401', answer({ error: 'Unauthenticated.' }, 401), 'auth'], ['429', answer(undefined, 429, { 'retry-after': '600' }), 'limit'], ['403 page', answer(undefined, 403), 'http'],
  ['500', answer(undefined, 500), 'http'], ['404', answer({}, 404), 'http'], ['no json', answer(undefined), 'http'], ['json list', answer([]), 'http'], ['json null', answer(null), 'http'], ['no data', answer({ data: null }), 'http'],
  ['offline', new TypeError('Failed to fetch SECRET'), 'network'], ['gone', gql('This report does not exist.'), 'report'], ['private', gql('You do not have permission to view this report.'), 'report'],
  ['archived', gql('This report has been archived.'), 'archived'], ['unauthenticated', gql('Unauthenticated.'), 'auth'], ['bad query', gql('Cannot query field "x" on type "Report".'), 'query'],
  ['odd errors', answer({ errors: [null, 5, {}] }), 'query'], ['null report', answer({ data: { reportData: { report: null } } }), 'report'], ['no events', answer({ data: { reportData: { report: {} } } }), 'http'],
]) await fails(() => apiWith(a).api.events('www', C, { startTime: 0 }), kind, what);
ok(/about 10 minutes/.test((await fails(() => apiWith(answer(undefined, 429, { 'retry-after': '600' })).api.query('www', 'x'), 'limit', 'retry-after')).message), 'minutes named');
await fails(() => makeApi({ getToken: () => null, fetchFn: async () => ok(false, 'sent without a token') }).query('www', 'x'), 'auth', 'no token');
await fails(() => makeApi({ fetchFn: async () => ok(false, 'sent without a token') }).query('www', 'x'), 'auth', 'no getToken');
{
  const w = apiWith(new TypeError('x'), answer(undefined, 502), eventsAnswer([1]));
  await fails(() => w.api.events('www', C, { startTime: 0 }), 'http', 'two failures in a row');
  const v = apiWith(new TypeError('x'), eventsAnswer([1]));
  same(await v.api.events('www', C, { startTime: 0 }), [1], 'one failure is tried again');
  const t = makeApi({ getToken: () => 'SECRET', sleep: async () => {}, timeoutMs: 20, fetchFn: (u, i) => new Promise((_, no) => i.signal.addEventListener('abort', () => no(new Error('abort')))) });
  await fails(() => t.query('www', 'x'), 'network', 'timeout');
  const q = apiWith(gql('Cannot query field "dungeonPulls" on type "ReportFight".'), answer({ data: { reportData: { report: { title: 'T' } } } }));
  same((await q.api.overview('www', C)).report, { title: 'T' }, 'smaller overview when a field is gone');
  ok(/dungeonPulls/.test(q.calls[0].body.query) && !/dungeonPulls/.test(q.calls[1].body.query), 'second query is smaller');
  await fails(() => apiWith(answer({ data: { reportData: { report: { archiveStatus: { isArchived: true, isAccessible: false } } } } })).api.overview('www', C), 'archived', 'archive status');
  ok(!!(await apiWith(answer({ data: { reportData: { report: { archiveStatus: { isArchived: true, isAccessible: true } } } } })).api.overview('www', C)).report, 'archived but open to this account');
}
{
  // the injected variables never become part of the query text
  const w = apiWith(eventsAnswer([]));
  await w.api.events('www', '"}) { x }', { startTime: 0, filterExpression: '"}' });
  same(w.calls[0].body.query, EVENTS_QUERY, 'fixed query text');
  for (const q of [OVERVIEW_QUERY, EVENTS_QUERY]) ok(q.split('{').length === q.split('}').length && q.split('(').length === q.split(')').length, 'balanced query');
  for (const f of ['auth', 'api', 'report', 'record', 'links', 'config']) {
    const src = readFileSync(new URL(`../js/${f}.js`, import.meta.url), 'utf8');
    ok(!/innerHTML|console\.|eval\(|document\./.test(src), `${f}.js: no innerHTML, console, eval`);
  }
}

// ------------------------------------------------------------------ report
group = 'report';
const actors = [
  { id: 1, gameID: 100, name: 'Xn', type: 'Player', subType: 'Warlock', server: 'Soulseeker', petOwner: null },
  { id: 2, gameID: 101, name: 'Other', type: 'Player', subType: 'Warlock', server: 'Soulseeker', petOwner: null },
  { id: 3, gameID: 102, name: 'Mage', type: 'Player', subType: 'Mage' },
  { id: 4, gameID: 103, name: 'Absent', type: 'Player', subType: 'Warlock' },
  { id: 20, gameID: 416, name: 'Zigzag', type: 'Pet', subType: 'Pet', petOwner: 1 },
  { id: 21, gameID: 417, name: 'Dog', type: 'Pet', subType: 'Pet', petOwner: 2 },
  { id: 22, gameID: 999, name: 'Odd', type: 'Pet', subType: 'Pet', petOwner: 1 },
  { id: 50, gameID: 11502, name: 'Ragnaros', type: 'NPC', subType: 'Boss' },
  { id: 51, gameID: 11503, name: 'Son of Flame', type: 'NPC', subType: 'NPC' },
  { id: 52, gameID: 11504, name: 'Ragnaros', type: 'NPC', subType: 'NPC' },   // a copy of the boss (Hyjal: Anara Chillwind's images)
  { id: 60, gameID: 9001, name: 'First Boss', type: 'NPC', subType: 'Boss' },
  { id: 61, gameID: 9002, name: 'Second Boss', type: 'NPC', subType: 'Boss' },
  { id: 70, gameID: 1, name: '__proto__', type: 'NPC', subType: 'constructor' },
  null, 5, { name: 'no id' },
];
const abilities = [[11661, 'Shadow Bolt'], [11672, 'Corruption'], [11713, 'Bane of Agony'], [11668, 'Immolate'], [11689, 'Life Tap'], [11700, 'Drain Life'], [11675, 'Drain Soul'], [18932, 'Conflagrate'],
  [11763, 'Firebolt'], [1, 'Melee'], [11684, 'Hellfire'], [5857, 'Hellfire Effect'], [11722, 'Curse of the Elements'], [28200, 'Trinket'], [17941, 'Shadow Trance'], [777, '__proto__'], [778, 'constructor'],
].map(([gameID, name]) => ({ gameID, name, icon: 'x.jpg', type: '32' })).concat([null, { name: 'no id' }]);
const NPC = (id) => ({ id, gameID: 1, instanceCount: 1, groupCount: 1, petOwner: null });
const rawReport = () => ({
  code: C, title: 'Night <b>1</b>', startTime: 1.7e12, endTime: 1.7e12 + 1e7, visibility: 'public', zone: { id: 1000, name: 'Molten Core' },
  archiveStatus: { isArchived: false, isAccessible: true }, masterData: { actors, abilities },
  fights: [
    { id: 1, name: 'Trash', encounterID: 0, startTime: 1000, endTime: 50000, kill: null, friendlyPlayers: [1, 2, 3], enemyNPCs: [NPC(51)], friendlyPets: [] },
    { id: 2, name: 'Ragnaros', encounterID: 672, startTime: 100000, endTime: 160000, kill: true, difficulty: 3, size: 40, bossPercentage: 0.01, friendlyPlayers: [1, 2, 3], enemyNPCs: [NPC(50), NPC(51), NPC(70)], friendlyPets: [{ ...NPC(20), petOwner: 1 }, { ...NPC(21), petOwner: 2 }], dungeonPulls: [] },
    { id: 3, name: 'Dungeon', encounterID: 5000, startTime: 200000, endTime: 400000, kill: true, size: 5, friendlyPlayers: [1], enemyNPCs: [NPC(60), NPC(61), NPC(51)], friendlyPets: [],
      dungeonPulls: [{ id: 1, name: 'Trash', encounterID: 0, startTime: 200000, endTime: 240000, kill: true }, ...Array(4).fill({ id: 2, name: 'First Boss', encounterID: 901, startTime: 250000, endTime: 280000, kill: true }), ...Array(2).fill({ id: 3, name: 'Second Boss', encounterID: 902, startTime: 300000, endTime: 350000, kill: false }), null, { id: 4, encounterID: 5 }] },
    { id: 4, name: 'Dungeon without bosses', encounterID: 5001, startTime: 410000, endTime: 420000, friendlyPlayers: [2], dungeonPulls: [{ id: 1, name: 'x', encounterID: 0, startTime: 410000, endTime: 420000 }] },
    { id: 5, name: 'Broken', encounterID: 672, startTime: 500000, endTime: 500000 }, null, { id: 'x' }, { id: 6 },
  ],
});
const link = parseLink(`https://forever.warcraftlogs.com/reports/${C}`);
const reportApi = (raw) => ({ overview: async (g, c) => { same([g, c], ['forever', C], 'overview call'); return { report: raw, rate: { limit: 1 } }; } });
const rep = await loadReport(reportApi(rawReport()), link);
same([rep.game, rep.code, rep.title, rep.startTime, rep.zone, rep.rate], ['forever', C, 'Night <b>1</b>', 1.7e12, { id: 1000, name: 'Molten Core' }, { limit: 1 }], 'report head');
same(rep.fights.map((f) => f.uid), ['1', '2', '3.2', '3.3', '4'], 'fights: a dungeon run becomes its boss pulls');
const P = rep.fights[2];
same([P.reportFight, P.isPull, P.parentName, P.name, P.encounterID, P.kill, P.start, P.end, P.players, P.runStart], [3, true, 'Dungeon', 'First Boss', 901, true, 250000, 280000, [1], 200000], 'pull');
same([rep.fights[3].kill, rep.fights[4].encounterID, rep.fights[1].kill, rep.fights[1].bossPct, rep.fights[0].kill], [false, 0, true, 0.01, false], 'kill marks');
same(rep.warlocks, [{ id: 2, name: 'Other', server: 'Soulseeker', fights: ['1', '2', '4'] }, { id: 1, name: 'Xn', server: 'Soulseeker', fights: ['1', '2', '3.2', '3.3'] }], 'Warlocks (the absent one is left out)');
ok(rep.actors instanceof Map && rep.actors.get(70).name === '__proto__' && rep.abilities.get(777).name === '__proto__', 'odd names are plain text in Maps');
ok(({}).name === undefined && ({}).polluted === undefined && Object.prototype.casts === undefined, 'nothing polluted');
for (const [version, from, want] of [
  [7, 'www', 'forever'], [7, 'forever', 'forever'], [7, 'vanilla', 'forever'], [2, 'vanilla', 'vanilla'], [2, 'fresh', 'fresh'], [2, 'sod', 'sod'], [2, 'www', 'vanilla'], [2, 'classic', 'vanilla'], [2, 'forever', 'vanilla'],
  [1, 'www', 'www'], [1, 'forever', 'www'], [4, 'classic', 'classic'], [4, 'forever', 'classic'], [undefined, 'forever', 'forever'], [null, 'www', 'www'], ['7', 'fresh', 'fresh'],
]) {
  const r = await loadReport({ overview: async () => ({ report: { masterData: { gameVersion: version } }, rate: null }) }, { game: from, code: C });
  same(r.game, want, `game of version ${version} from a ${from} link`);
}
const empty = await loadReport(reportApi({ title: null }), link);
same([empty.title, empty.fights, empty.warlocks, empty.zone, empty.startTime], ['', [], [], null, 0], 'report with nothing in it');
const noPlayers = rawReport();
noPlayers.fights.forEach((f) => { if (f) delete f.friendlyPlayers; });
same((await loadReport(reportApi(noPlayers), link)).warlocks.length, 3, 'without player lists every Warlock is listed');
const proto = JSON.parse('{"title":"x","__proto__":{"polluted":1},"masterData":{"actors":[{"id":1,"name":"a","__proto__":{"polluted":1}}]},"fights":[{"id":1,"startTime":0,"endTime":5,"__proto__":{"polluted":2}}]}');
await loadReport(reportApi(proto), link);
ok(({}).polluted === undefined, 'no prototype pollution from a report');

// ------------------------------------------------------------------ record
group = 'record';
const B = rep.fights[1];
const at = (sec, base = B) => base.start + sec * 1000;
const ev = (t, type, abilityGameID, more = {}) => ({ timestamp: at(t), type, sourceID: 1, targetID: 50, abilityGameID, fight: 2, ...more });
const cast = (t, id, more) => ev(t, 'cast', id, more);
const begin = (t, id, more) => ev(t, 'begincast', id, more);
const hit = (t, id, amount, more) => ev(t, 'damage', id, { amount, hitType: 1, ...more });
const player = { id: 1, name: 'Xn', server: 'Soulseeker' };
const full = (events, fight = B) => buildRecord(rep, fight, player, events);
// the spell id of each interval has its own checks
const rec = (events, fight) => { const r = full(events, fight); for (const d of r.debuffs) for (const iv of d.intervals) delete iv.id; return r; };

{
  const r = rec({});
  same([r.game, r.code, r.uid, r.name, r.encounterID, r.kill, r.dur, r.start, r.size, r.bossPct], ['forever', C, '2', 'Ragnaros', 672, true, 60, 100000, 40, 0.01], 'record head');
  same([r.casts, r.dmg, r.debuffs, r.buffs, r.mana, r.deaths, r.combatant, r.dps], [[], [], [], [], [], [], null, 0], 'empty fight');
  same(r.bosses, [{ id: 50, name: 'Ragnaros' }], 'boss');
  same(r.pets, [{ id: 20, name: 'Zigzag', kind: 'imp' }], 'demon');
  rec(); rec({ casts: null, damage: 5, debuffs: 'x' });
  ok(true, 'missing lists');
}
{ // pairing
  const r = rec({ casts: [begin(0, 11661), cast(2.5, 11661, { classResources: [{ amount: 3000, max: 4000, type: 0, cost: 380 }] }), begin(2.5, 11661), cast(5, 11661), cast(5.1, 11689, { targetID: 1, classResources: [{ amount: 3400, max: 4000, type: 0 }], resourceActor: 1 }), cast(6.6, 11672), begin(8.1, 11661), cast(10.6, 11661, { resourceActor: 2, classResources: [{ amount: 9, max: 9, type: 0 }] })] });
  same(r.casts.map((c) => [c.t, c.end, c.key, c.status, c.instant]), [[0, 2.5, 'shadowBolt', 'done', false], [2.5, 5, 'shadowBolt', 'done', false], [5.1, 5.1, 'lifeTap', 'done', true], [6.6, 6.6, 'corruption', 'done', true], [8.1, 10.6, 'shadowBolt', 'done', false]], 'pairs');
  same(r.casts[0].target, { id: 50, inst: 1, name: 'Ragnaros', boss: true }, 'cast target');
  same(r.casts.map((c) => c.mana), [3000, null, 3400, null, null], 'mana of casts (not the target\'s)');
  same(r.mana, [{ t: 2.5, mana: 3000, max: 4000 }, { t: 5.1, mana: 3400, max: 4000 }], 'mana list');
  same([r.totals.byKey.shadowBolt.casts, r.totals.byKey.lifeTap.casts, r.totals.byKey.shadowBolt.name], [3, 1, 'Shadow Bolt'], 'cast counts');
}
{ // the next begincast written before the cast of the same moment
  const r = rec({ casts: [begin(0, 11661), begin(2.5, 11668), cast(2.5, 11661), cast(4, 11668)] });
  same(r.casts.map((c) => [c.t, c.end, c.key, c.status]), [[0, 2.5, 'shadowBolt', 'done'], [2.5, 4, 'immolate', 'done']], 'equal times');
}
{ // lines of one moment, in every order
  const shuffle = (l) => (l.length < 2 ? [l] : l.flatMap((x, i) => shuffle([...l.slice(0, i), ...l.slice(i + 1)]).map((r) => [x, ...r])));
  const want = [[0, 2.5, 'shadowBolt', 'done', false], [2.5, 5, 'shadowBolt', 'done', false], [5, 7.5, 'shadowBolt', 'done', false], [7.5, 9, 'immolate', 'done', false], [9, 10.5, 'immolate', 'done', false], [10.5, 13, 'shadowBolt', 'done', false]];
  const flat = (r) => r.casts.map((c) => [c.t, c.end, c.key, c.status, c.instant]);
  for (const swap of [false, true]) {
    const pair = (a, b) => (swap ? [b, a] : [a, b]);
    same(flat(rec({ casts: [begin(0, 11661), ...pair(cast(2.5, 11661), begin(2.5, 11661)), ...pair(cast(5, 11661), begin(5, 11661)), ...pair(cast(7.5, 11661), begin(7.5, 11668)), ...pair(cast(9, 11668), begin(9, 11668)), ...pair(cast(10.5, 11668), begin(10.5, 11661)), cast(13, 11661)] })), want, 'same moment, swapped ' + swap);
    // a few milliseconds the wrong way round
    const late = swap ? 0.004 : -0.004;
    const r = rec({ casts: [begin(0, 11661), ...pair(cast(2.5, 11661), begin(2.5 - late, 11661)), cast(5, 11661), begin(5.001, 11661), cast(7.5, 11661)] });
    same(r.casts.map((c) => [c.key, c.status, c.instant]), Array(3).fill(['shadowBolt', 'done', false]), 'almost the same moment, swapped ' + swap);
    // the first is stopped, then the second runs through and the third begins at its end
    const st = rec({ casts: [begin(0, 11661), ...pair(begin(1, 11661), cast(1, 28200)), ...pair(begin(3.5, 11661), cast(3.5, 11661)), cast(6, 11661)] });
    same(st.casts.filter((c) => c.key).map((c) => [c.t, c.end, c.status]), [[0, 1, 'stopped'], [1, 3.5, 'done'], [3.5, 6, 'done']], 'stopped first, swapped ' + swap);
    // the target dies: stopped, next target, then the same spell without a gap
    const td = rec({ casts: [begin(0, 11661, { targetID: 51 }), begin(1.2, 11661), ...pair(begin(3.7, 11661), cast(3.7, 11661)), ...pair(begin(6.2, 11668), cast(6.2, 11661)), cast(7.7, 11668)], enemyDeaths: [{ timestamp: at(1), type: 'death', targetID: 51 }] });
    same(td.casts.map((c) => [c.t, c.end, c.key, c.status, !!c.targetDied]), [[0, 1.2, 'shadowBolt', 'stopped', true], [1.2, 3.7, 'shadowBolt', 'done', false], [3.7, 6.2, 'shadowBolt', 'done', false], [6.2, 7.7, 'immolate', 'done', false]], 'target death, swapped ' + swap);
    // own death while the bar runs
    const od = rec({ casts: [begin(0, 11661), ...pair(begin(2.5, 11661), cast(2.5, 11661)), begin(40, 11661), cast(42.5, 11661)], deaths: [{ timestamp: at(3), type: 'death', targetID: 1 }] });
    same(od.casts.map((c) => [c.t, c.end, c.status, !!c.cut]), [[0, 2.5, 'done', false], [2.5, 3, 'done', true], [40, 42.5, 'done', false]], 'own death, swapped ' + swap);
    // an instant at the moment the next bar begins
    same(flat(rec({ casts: [...pair(cast(1, 11672), begin(1, 11661)), cast(3.5, 11661)] })), [[1, 1, 'corruption', 'done', true], [1, 3.5, 'shadowBolt', 'done', false]], 'instant and bar, swapped ' + swap);
  }
  for (const order of shuffle([cast(2.5, 11661), begin(2.5, 11661), cast(2.5, 28200), cast(2.5, 17941)])) {
    const r = rec({ casts: [begin(0, 11661), ...order, cast(5, 11661)] });
    same(r.casts.filter((c) => c.key === 'shadowBolt').map((c) => [c.t, c.end, c.status]), [[0, 2.5, 'done'], [2.5, 5, 'done']], 'every order of one moment');
  }
}
{ // other Warlocks
  const coe = { ...ev(3, 'applydebuff', 11722), sourceID: 2 };
  const alone = { ...B, players: [1, 3] };
  same([rec({}).warlocks, rec({}).otherCoe, rec({}, alone).warlocks, rec({}, alone).otherCoe, rec({}, { ...B, players: [] }).warlocks, rec({}, { ...B, players: [] }).otherCoe], [2, null, 1, false, null, null], 'Warlocks in the fight');
  same([rec({ debuffs: [coe] }).otherCoe, rec({ debuffs: [{ ...coe, targetID: 51 }, { ...coe, abilityGameID: 5, sourceID: 3 }] }).otherCoe, rec({ debuffs: [ev(3, 'applydebuff', 11722)] }).otherCoe], [true, false, null], 'another Curse of the Elements');
  same([rec({ debuffs: [coe] }).debuffs, rec({ debuffs: [{ ...coe, abilityGameID: 11672 }, { ...coe, abilityGameID: 5, sourceID: 3 }] }).otherCoe, rec({ debuffs: [{ ...coe, abilityGameID: 5 }] }).otherCoe], [[], false, null], 'other debuffs stay out of the own ones');
}
{ // stopped
  const sb = [0, 3, 6, 9].flatMap((t) => [begin(t, 11661), cast(t + 2.5, 11661)]);
  const r = rec({ casts: [...sb, begin(12, 11661), begin(13, 11661), cast(15.5, 11661), begin(20, 11661), cast(21, 11672), begin(30, 11661), begin(40, 11661), cast(42.5, 11661)] });
  const stopped = r.casts.filter((c) => c.status === 'stopped');
  same(stopped.map((c) => [c.t, c.end]), [[12, 13], [20, 21], [30, 32.5]], 'stopped casts end at the next own cast or at their full length');
  ok(r.casts.every((c) => !c.cut) && r.totals.byKey.shadowBolt.casts === 6, 'stopped casts are not counted');
  // a proc of the same spell after a stopped cast is an instant, not a very fast cast
  const n = rec({ casts: [...sb, begin(12, 11661), cast(12.8, 11661)] });
  same(n.casts.slice(-2).map((c) => [c.t, c.end, c.status, c.instant]), [[12, 12.8, 'stopped', false], [12.8, 12.8, 'done', true]], 'stopped cast, then an instant of the same spell');
  // trinket, proc or unknown instant in between does not stop it
  const x = rec({ casts: [begin(0, 11661), cast(1, 28200, { targetID: -1 }), cast(1.2, 17941, { targetID: 1 }), cast(2.5, 11661)] });
  same(x.casts.map((c) => [c.key, c.t, c.end, c.status, c.offGcd]), [['shadowBolt', 0, 2.5, 'done', false], [null, 1, 1, 'done', true], ['shadowTrance', 1.2, 1.2, 'done', true]], 'proc during a cast');
  same([x.casts[1].target, x.casts[1].name, x.totals.byKey['other:28200'].casts], [null, 'Trinket', 1], 'unknown cast');
  // pushback
  same(rec({ casts: [...sb, begin(12, 11661), cast(15.9, 11661)] }).casts.slice(-1).map((c) => [c.t, c.end, c.status])[0], [12, 15.9, 'done'], 'pushback is still one cast');
  // begin without end, at the fight end
  const e = rec({ casts: [...sb, begin(58.5, 11661)] });
  same(e.casts.slice(-1).map((c) => [c.t, c.end, c.status, c.cut]), [[58.5, 60, 'done', true]], 'running at the fight end is not stopped');
  same(e.totals.byKey.shadowBolt.casts, 4, 'and not counted');
  // own death
  const d = rec({ casts: [...sb, begin(20, 11661), cast(50, 11672)], deaths: [{ timestamp: at(21), type: 'death', targetID: 1, sourceID: 50 }, { timestamp: at(22), type: 'death', targetID: 2 }] });
  same(d.casts.filter((c) => c.t === 20).map((c) => [c.end, c.status, c.cut]), [[21, 'done', true]], 'cut by the own death');
  same(d.deaths, [{ t: 21, until: 50 }], 'dead until the first own cast');
  same(rec({ deaths: [{ timestamp: at(21), type: 'death', targetID: 1 }] }).deaths, [{ t: 21, until: 60 }], 'dead until the end');
  // target died
  const k = rec({ casts: [...sb, begin(20, 11661, { targetID: 51, targetInstance: 2 }), begin(21.2, 11661), cast(23.7, 11661)], enemyDeaths: [{ timestamp: at(21), type: 'death', targetID: 51, targetInstance: 2 }] });
  ok(k.casts.find((c) => c.t === 20).targetDied === true, 'target died during the cast');
}
{ // before the pull
  const r = rec({ casts: [begin(-3.5, 11661), begin(-2.5, 11661), cast(0.2, 11661), cast(-2.9, 11689, { targetID: 1 }), cast(-2.8, 11672, { targetID: 60 })], damage: [hit(-1, 11672, 500), hit(0.2, 11661, 900)] });
  same(r.casts.map((c) => [c.t, c.end, c.key]), [[-2.9, -2.9, 'lifeTap'], [-2.5, 0.2, 'shadowBolt']], 'casts before the pull');
  same(r.totals.damage, 900, 'damage before the pull is not counted');
  same(rec({ casts: [cast(60, 11672), cast(60.5, 11672), cast(-3.2, 11672)] }).casts.length, 1, 'range ends');
}
{ // damage, demon, hit kinds
  const r = rec({
    casts: [cast(1, 11672)],
    damage: [hit(1, 11661, 1000, { absorbed: 50 }), hit(2, 11661, 2000, { hitType: 2 }), hit(3, 11672, 100, { tick: true }), hit(4, 11672, 150, { tick: true, hitType: 2 }), hit(5, 11661, 0, { hitType: 0 }), hit(6, 11661, 0, { hitType: 14, resisted: 900 }), hit(7, 11661, 0, { hitType: 10 }), hit(8, 11661, 0, { hitType: 77 }), hit(9, 11661, 400, { hitType: 16, resisted: 400 }), hit(10, 11661, 0, { hitType: 3, absorbed: 300 }), hit(11, 11661, 5, { hitType: 88 }),
      hit(3, 11763, 200, { sourceID: 20 }), hit(4, 1, 50, { sourceID: 20 }), hit(4, 999999, 7, { sourceID: 20 }), hit(5, 11763, 999, { sourceID: 21 }), hit(5, 11661, 999, { sourceID: 2 }), hit(5, 28200, 60, { targetID: 51 }), hit(6, 11684, 500, { targetID: 1 }), hit(6, 11684, 500, { targetID: 3, targetIsFriendly: true }), hit(7, 1, 30), hit(8, 777, 1, { targetID: 70 }), hit(9, 778, 1, { targetID: 70 })],
  });
  same(r.dmg.filter((d) => d.key === 'shadowBolt').map((d) => [d.amount, d.hit]), [[1050, 'hit'], [2000, 'crit'], [0, 'miss'], [0, 'resist'], [0, 'immune'], [0, 'other'], [400, 'hit'], [300, 'hit'], [5, 'other']], 'hit kinds');
  same(r.dmg.filter((d) => d.pet !== null).map((d) => [d.key, d.pet, d.amount]), [['firebolt', 20, 200], ['petMelee', 20, 50], ['petOther', 20, 7]], 'own demon only');
  same([r.totals.pet, r.totals.own, r.totals.damage], [257, 4097, 4354], 'totals');
  same(r.totals.boss, 1050 + 2000 + 250 + 400 + 300 + 5 + 257 + 30, 'boss damage');
  near(r.dps, 4354 / 60, 'dps');
  same(r.totals.byKey.shadowBolt, { name: 'Shadow Bolt', casts: 0, hits: 5, crits: 1, ticks: 0, tickCrits: 0, misses: 3, dmg: 3755 }, 'per spell');
  same([r.totals.byKey.corruption.ticks, r.totals.byKey.corruption.tickCrits], [2, 1], 'ticks');
  same(r.totals.byKey['other:1'].dmg, 30, 'own melee is not the demon\'s');
  ok(r.totals.byKey['other:777'].name === '__proto__' && r.totals.byKey['other:778'].name === 'constructor' && ({}).dmg === undefined, 'odd ability names');
  same(r.dmg.find((d) => d.id === 777).target.name, '__proto__', 'odd target name');
  ok(r.dmg.every((d) => d.target && d.target.id !== 1 && d.target.id !== 3), 'damage to oneself and friends is left out');
  same(rec({ damage: [hit(1, 0, 5, { abilityGameID: undefined, ability: { guid: 11661, name: 'Shadow Bolt' } })] }).dmg[0].key, 'shadowBolt', 'older ability shape');
  same(rec({ damage: [hit(1, 555, 5, { abilityGameID: 0.5, ability: { name: 'constructor' } })] }).dmg[0].name, 'constructor', 'odd ability');
}
{ // mana that the log does not know
  const r = rec({ casts: [cast(1, 11672, { classResources: [{ amount: 0, max: 0, type: 0 }] }), cast(3, 11672, { classResources: [{ amount: 0, max: 4000, type: 0, cost: 300 }] }), cast(5, 11672, { classResources: [{ amount: 100, max: 100, type: 3 }] })] });
  same([r.casts.map((c) => c.mana), r.mana], [[null, 0, null], [{ t: 3, mana: 0, max: 4000 }]], '0 of 0 is unknown, 0 of 4000 is empty');
}
{ // damage but no cast lines
  const no = (events) => { const r = rec(events); return [r.noCasts, r.warnings.some((w) => /no cast lines/.test(w))]; };
  same(no({ damage: [hit(10, 11661, 900)] }), [true, true], 'hits of a cast spell, no casts');
  same(no({ damage: [hit(10, 11668, 900)] }), [true, true], 'the direct hit of Immolate counts too');
  same(no({ damage: [hit(10, 11661, 900)], casts: [cast(9, 11672)] }), [false, false], 'casts are there');
  same(no({ damage: [hit(10, 11661, 900)], casts: [{ ...cast(9, 11672), sourceID: 2 }] }), [true, true], 'only somebody else has casts');
  same(no({ damage: [hit(0.5, 11661, 900)] }), [false, false], 'a cast from before the pull');
  same(no({ damage: [hit(10, 11672, 90, { tick: true }), hit(10, 11763, 90, { sourceID: 20 }), hit(11, 28200, 5), hit(12, 10299, 5)] }), [false, false], 'ticks, demon, procs');
  same(no({}), [false, false], 'nothing at all');
}
{ // a Paladin's aura answers for the player or the demon
  const r = rec({ damage: [hit(1, 10299, 20), hit(2, 10299, 20, { sourceID: 20 }), hit(3, 0, 20, { abilityGameID: undefined, ability: { guid: 10299, name: 'Retribution Aura' } })] });
  same(r.dmg.map((d) => d.key), ['other:10299', 'petOther', 'other:10299'], 'Retribution Aura is not a Warlock spell');
}
{ // which spell a demon's hit is
  const r = rec({ damage: [[1293695, 'Demonic Brand'], [11763, 'Firebolt'], [1, 'Melee'], [123456, 'New Trick'], [11661, 'Shadow Bolt']].map(([guid, name], i) => hit(i + 1, 0, 10, { sourceID: 20, abilityGameID: undefined, ability: { guid, name } })) });
  same(r.dmg.map((d) => d.key), ['demonicBrand', 'firebolt', 'petMelee', 'petOther', 'petOther'], 'pet hit Demonic Brand -> demonicBrand');
  same([r.totals.pet, r.totals.byKey.demonicBrand.dmg, r.totals.byKey.shadowBolt], [50, 10, undefined], 'demon rows');
}
{ // missed casts
  const r = rec({ casts: [cast(1, 11672), cast(3, 11672), cast(5, 11713), begin(6, 11661), cast(8.5, 11661), begin(8.5, 11661), cast(11, 11661)], damage: [hit(1.05, 11672, 0, { hitType: 14 }), hit(9.2, 11661, 0, { hitType: 14 }), hit(11.7, 11661, 800)] });
  same(r.casts.map((c) => [c.key, c.missed]), [['corruption', true], ['corruption', false], ['baneOfAgony', false], ['shadowBolt', true], ['shadowBolt', false]], 'missed casts');
}
{ // debuffs
  const ad = (t, id, more) => ev(t, 'applydebuff', id, more);
  const rd = (t, id, more) => ev(t, 'removedebuff', id, more);
  const fd = (t, id, more) => ev(t, 'refreshdebuff', id, more);
  const r = rec({
    debuffs: [ad(1, 11672), fd(15, 11672), rd(33, 11672), ad(40, 11672), rd(2, 11713), ad(3, 11713), rd(10, 11713), ad(10.01, 11713), rd(20, 11713), fd(5, 11722), ad(5, 11668, { targetID: 51, targetInstance: 1 }), ad(6, 11668, { targetID: 51, targetInstance: 2 }), rd(12, 11668, { targetID: 51, targetInstance: 2 }), ad(5, 11672, { sourceID: 2 }), ad(5, 11672, { targetID: 3, targetIsFriendly: true }), ev(6, 'applydebuffstack', 11672)],
    enemyDeaths: [{ timestamp: at(9), type: 'death', targetID: 51, targetInstance: 1, sourceID: 3 }],
  });
  const g = (key, inst = 1) => r.debuffs.find((d) => d.key === key && d.target.inst === inst);
  same(g('corruption').intervals, [{ start: 1, end: 33, applied: [1, 15] }, { start: 40, end: 60, applied: [40] }], 'apply, refresh, remove; open at the end');
  same(g('baneOfAgony').intervals, [{ start: 0, end: 2, applied: [] }, { start: 3, end: 20, applied: [3, 10.01] }], 'on before the pull; taken off and on in one moment');
  same(g('curseOfElements').intervals, [{ start: 0, end: 60, applied: [5] }], 'refresh first: was on before');
  same([g('immolate').intervals, g('immolate', 2).intervals], [[{ start: 5, end: 9, applied: [5] }], [{ start: 6, end: 12, applied: [6] }]], 'per target instance; ends with the target');
  same(r.debuffs.length, 5, 'only own debuffs on enemies');
  const open = rec({ debuffs: [ad(5, 11668, { targetID: 51 })], damage: [hit(8, 11668, 5, { tick: true, targetID: 51 })] });
  near(open.debuffs[0].intervals[0].end, 20.5, 'an add without a death line: not longer than the spell lasts');
  const pre = rec({ debuffs: [ad(-1.5, 11672), rd(16.5, 11672), ad(-2, 11713), rd(-0.5, 11713)] });
  same(pre.debuffs.map((d) => [d.key, d.intervals]), [['corruption', [{ start: 0, end: 16.5, applied: [-1.5] }]]], 'put on before the pull');
}
{ // the rank of every interval
  const d = (t, type, id, more) => ev(t, type + 'debuff', id, more);
  const of = (debuffs) => full({ debuffs }).debuffs.map((x) => x.intervals);
  same(of([d(1, 'apply', 172), d(13, 'remove', 172), d(20, 'apply', 11672), d(30, 'refresh', 11672), d(48, 'remove', 11672), d(50, 'apply', 172)]),
    [[{ start: 1, end: 13, applied: [1], id: 172 }, { start: 20, end: 48, applied: [20, 30], id: 11672 }, { start: 50, end: 60, applied: [50], id: 172 }]], 'interval ids');
  const swap = [[{ start: 1, end: 5, applied: [1], id: 172 }, { start: 5, end: 23, applied: [5], id: 11672 }]];
  same(of([d(1, 'apply', 172), d(5, 'remove', 172), d(5, 'apply', 11672), d(23, 'remove', 11672)]), swap, 'another rank: off, then on');
  same(of([d(1, 'apply', 172), d(5, 'apply', 11672), d(5, 'remove', 172), d(23, 'remove', 11672)]), swap, 'another rank: on, then off');
  same(of([d(1, 'apply', 172), d(5, 'refresh', 11672), d(23, 'remove', 11672)]), swap, 'another rank: refresh');
  same(of([d(3, 'remove', 172), d(4, 'refresh', 11672)]), [[{ start: 0, end: 3, applied: [], id: 172 }, { start: 4, end: 60, applied: [4], id: 11672 }]], 'on before the pull');
  same(of([d(1, 'apply', 172, { targetID: 51 })]), [[{ start: 1, end: 13.5, applied: [1], id: 172 }]], 'an add: the length of that rank');
}
{ // rebuild without debuff lines
  const ticks = [];
  for (let t = 4; t <= 19; t += 3) ticks.push(hit(t, 11672, 100, { tick: true }));
  const r = rec({ casts: [cast(1, 11672), cast(30, 11672, {})], damage: [...ticks, hit(30.05, 11672, 0, { hitType: 14 }), hit(40, 11668, 9, { tick: true, targetID: 51 })] });
  same(r.debuffs.map((d) => [d.key, d.intervals]), [['corruption', [{ start: 1, end: 19, applied: [1] }]], ['immolate', [{ start: 37, end: 40, applied: [] }]]], 'rebuilt DoT times');
  ok(r.debuffsRebuilt === true && r.warnings.some((w) => /no debuff lines/.test(w)) && r.warnings.some((w) => /rebuilt/.test(w)), 'and says so');
  ok(rec({}).debuffsRebuilt === false && rec({ damage: ticks, debuffs: [ev(1, 'applydebuff', 11672)] }).debuffsRebuilt === false && rec({ damage: [hit(1, 11661, 5)] }).debuffsRebuilt === false, 'not rebuilt');
  same(full({ casts: [cast(1, 172), cast(30, 11672)], damage: [hit(4, 172, 5, { tick: true }), hit(33, 11672, 5, { tick: true }), hit(59, 11668, 5, { tick: true })] }).debuffs.flatMap((d) => d.intervals),
    [{ start: 1, end: 13, applied: [1], id: 172 }, { start: 30, end: 48, applied: [30], id: 11672 }, { start: 56, end: 59, applied: [], id: 11668 }], 'rebuilt: the rank and its own length');
  ok(!rec({ casts: [cast(1, 11661)] }).warnings.some((w) => /rebuilt/.test(w)), 'no DoT, no rebuild');
}
{ // channels
  const t1 = [2, 3, 4, 5, 6].map((t) => hit(t, 11700, 100, { tick: true }));
  let r = rec({ casts: [cast(1, 11700), begin(6.1, 11661), cast(8.6, 11661)], damage: t1, debuffs: [ev(1, 'applydebuff', 11700), ev(6, 'removedebuff', 11700)] });
  same(r.casts[0], { t: 1, end: 6, key: 'drainLife', id: 11700, name: 'Drain Life', target: { id: 50, inst: 1, name: 'Ragnaros', boss: true }, status: 'done', instant: false, channel: true, offGcd: false, missed: false, mana: null, wait: null }, 'channel, full');
  r = rec({ casts: [cast(1, 11675), cast(7.2, 11672)], damage: [hit(4, 11675, 100, { tick: true }), hit(7, 11675, 100, { tick: true })] });
  same([r.casts[0].end, r.casts[0].status], [7, 'done'], 'channel without debuff lines: last tick');
  r = rec({ casts: [cast(1, 11675), cast(3, 11672)], damage: [hit(6, 11672, 1, { tick: true })] });
  same([r.casts[0].end, r.casts[0].status], [2.5, 'stopped'], 'channel without any tick');
  r = rec({ casts: [cast(1, 11675), cast(3, 11672)], damage: [hit(1, 11675, 0, { hitType: 14 })] });
  same([r.casts[0].end, r.casts[0].missed, r.casts[0].status], [1, true, 'done'], 'channel resisted');
  r = rec({ casts: [cast(58, 11675)] });
  same([r.casts[0].end, r.casts[0].cut], [60, true], 'channel at the fight end');
  r = rec({ casts: [cast(1, 11684, { targetID: -1 }), ...[2, 3, 4, 5].map((t) => cast(t, 5857, { targetID: -1 })), cast(8, 11672)], damage: [2, 3, 4, 5].flatMap((t) => [hit(t, 5857, 80), hit(t, 5857, 80, { targetID: 51 })]) });
  same(r.casts.map((c) => [c.key, c.t, c.end]), [['hellfire', 1, 5], ['corruption', 8, 8]], 'the lines of its ticks are not casts');
  r = rec({ casts: [cast(1, 11700), cast(3.2, 11700), cast(40, 11672)], damage: [2, 3, 4.2, 5.2, 6.2, 7.2, 8.2].map((t) => hit(t, 11700, 1, { tick: true })) });
  same(r.casts.map((c) => [c.t, c.end]), [[1, 3], [3.2, 8.2], [40, 40]], 'channel cast again');
}
{ // buffs, combatant
  const info = { timestamp: at(0), type: 'combatantinfo', sourceID: 1, fight: 2, gear: [{ id: 16929, itemLevel: 76, permanentEnchant: 2588 }, { id: 0 }, null, { id: 18814, slot: 1, itemLevel: 78 }], talents: [{ id: 7 }, { id: 0 }, { id: 44 }], auras: [{ source: 1, ability: 25290, name: 'Blessing of Wisdom' }, { ability: 23768, stacks: 1 }, null, {}], intellect: 300, critSpell: 120, constructor: 5, specID: 3, __x: 4 };
  const r = rec({ combatant: [{ ...info, sourceID: 2, gear: [] }, info, { ...info, timestamp: at(900), gear: [] }], buffs: [ev(5, 'removebuff', 23768, { targetID: 1, sourceID: 3 }), ev(10, 'applybuff', 17941, { targetID: 1 }), ev(14, 'removebuff', 17941, { targetID: 1 }), ev(20, 'removebuff', 28200, { targetID: 1 }), ev(30, 'refreshbuff', 17941, { targetID: 1 }), ev(10, 'applybuff', 11, { targetID: 2 })] });
  same(r.combatant.gear, [{ slot: 0, id: 16929, enchant: 2588, ilvl: 76 }, { slot: 1, id: 18814, enchant: null, ilvl: 78 }], 'gear');
  same([r.combatant.talents, r.combatant.auras, r.combatant.stats], [[{ id: 7 }, { id: 0 }, { id: 44 }], [{ id: 25290, name: 'Blessing of Wisdom', stacks: 1 }, { id: 23768, name: '', stacks: 1 }], { intellect: 300, critSpell: 120 }], 'talents, auras, stats');
  same(r.combatant.specID, 3, 'spec');
  const tree = [{ id: 130621, rank: 5, nodeID: 105891 }, { id: 130622, rank: 1, nodeID: 105892 }];
  const talentsOf = (more) => rec({ combatant: [{ ...info, ...more }] }).combatant.talents;
  same([talentsOf({ talents: [], talentTree: tree }), talentsOf({ talents: undefined, talentTree: tree }), talentsOf({ talents: [], talentTree: [] }), talentsOf({ talents: undefined }), talentsOf({ talentTree: tree })], [tree, tree, [], null, info.talents], 'talentTree when talents is empty');
  same(rec({ combatant: [{ ...info, gear: [{ id: 16929, quality: 4, itemLevel: 76, bonusIDs: [5] }, {}, { id: 0 }, { id: 18814, quality: 4, itemLevel: 78 }] }] }).combatant.gear.map((g) => [g.slot, g.id, g.ilvl]), [[0, 16929, 76], [3, 18814, 78]], 'gear: the place in the list is the slot');
  const b = (id) => r.buffs.find((x) => x.id === id).intervals;
  same([b(25290), b(23768), b(17941), b(28200)], [[{ start: 0, end: 60 }], [{ start: 0, end: 5 }], [{ start: 10, end: 14 }, { start: 30, end: 60 }], [{ start: 0, end: 20 }]], 'buffs');
  ok(!r.buffs.some((x) => x.id === 11), 'other players\' buffs are left out');
  ok(!r.warnings.some((w) => /gear/.test(w)) && rec({}).warnings.some((w) => /gear/.test(w)), 'missing gear is said');
}
{ // a buff used up in the moment it came keeps its moment
  const bf = (t, type, id) => ({ timestamp: at(t), type, sourceID: 1, targetID: 1, abilityGameID: id, fight: 2 });
  const iv = (id, ...buffs) => { const r = rec({ buffs }), b = r.buffs.find((x) => x.id === id); return [b ? b.intervals : null, r.auras.list.some((a) => a.id === id)]; };
  same(iv(18288, bf(20, 'applybuff', 18288), bf(20, 'removebuff', 18288)), [[{ start: 20, end: 20 }], false], 'Amplify Curse used up at once');
  same(iv(18288, bf(0, 'applybuff', 18288), bf(0, 'removebuff', 18288), bf(40, 'applybuff', 18288), bf(41, 'removebuff', 18288)), [[{ start: 0, end: 0 }, { start: 40, end: 41 }], true], 'at 0:00');
  same([iv(18288, bf(-1, 'applybuff', 18288), bf(-1, 'removebuff', 18288)), iv(18288, bf(-2, 'applybuff', 18288), bf(-0.5, 'removebuff', 18288)), iv(18288, bf(-2, 'applybuff', 18288), bf(0, 'removebuff', 18288)), iv(18288, bf(-1, 'removebuff', 18288))],
    Array(4).fill([[{ start: 0, end: 0 }], false]), 'Amplify Curse just before the pull');
  same([iv(17941, bf(-1, 'applybuff', 17941), bf(-1, 'removebuff', 17941)), iv(17941, bf(-2, 'applybuff', 17941), bf(0, 'removebuff', 17941)), iv(18288, bf(-9, 'applybuff', 18288), bf(-8, 'removebuff', 18288))], Array(3).fill([null, false]), 'other buffs from before the pull stay out');
}
{ // auras, weapon, used
  const comb = (t, auras, more = {}) => ({ timestamp: t, type: 'combatantinfo', sourceID: 1, fight: 2, gear: [], auras, ...more });
  const A = (ability, name, stacks = 1) => ({ source: 3, ability, stacks, icon: 'x', name });
  const bf = (t, type, id, more) => ({ timestamp: t, type, sourceID: 3, targetID: 1, abilityGameID: id, fight: 2, ...more });
  let r = rec({ combatant: [comb(at(0), [A(1, 'Full'), A(2, 'Fades'), A(3, 'Stacks', 5), A(4, 'Gone')])], buffs: [bf(at(15), 'removebuff', 2), bf(at(30), 'applybuff', 5), bf(at(10), 'removebuff', 6), bf(at(12), 'applybuff', 6), bf(at(20), 'refreshbuff', 7), bf(at(-4), 'applybuff', 8), bf(at(-4), 'removebuff', 9), bf(at(0), 'removebuff', 4), bf(at(40), 'applybuffstack', 5, { stack: 3 }), bf(at(1), 'applybuff', 99, { targetID: 2 })] });
  same([r.auras.known, r.auras.at], [true, 'pull'], 'auras from the pull');
  same(r.auras.list.map((a) => [a.id, a.share, a.atPull, a.stacks]).sort((a, b) => a[0] - b[0]), [[1, 1, true, 1], [2, 0.25, true, 1], [3, 1, true, 5], [5, 0.5, false, 3], [6, 0.967, true, 1], [7, 1, true, 1], [8, 1, true, 1]], 'share, at the pull, stacks');
  same(r.auras.list.find((a) => a.id === 1).name, 'Full', 'aura name');
  r = rec({ buffs: [bf(at(15), 'removebuff', 2)] });
  same([r.auras, r.weapon], [{ known: false, at: null, list: [{ id: 2, name: '', share: 0.25, atPull: true, stacks: 1 }], others: true }, { temporaryEnchant: null, permanentEnchant: null }], 'no combatant info');
  same(rec({ combatant: [comb(at(0), [])] }).auras, { known: true, at: 'pull', list: [], others: null }, 'no buffs at all is known');
  same([rec({ combatant: [comb(at(0), undefined)] }).auras, rec({ combatant: [comb(at(0), 'x')] }).auras.known], [{ known: false, at: null, list: [], others: null }, false], 'combatant info without a list');
  ok(rec({ combatant: [comb(at(0), [A(1, '__proto__'), A('x', 'y'), null, 5, { ability: 2, stacks: 'many' }])] }).auras.list.length === 2, 'odd auras');
  { // Forever: only the player's own auras in the log (the real Hyjal report): the raid's buffs are not seen, not missing
    const own = (ability, name) => ({ source: 1, ability, stacks: 1, name });
    const alone = rec({ combatant: [comb(at(0), [own(17628, 'Supreme Power'), own(11474, 'Shadow Power'), own(1249520, 'Well Fed')])], buffs: [{ ...bf(at(5), 'applybuff', 17941), sourceID: 1 }, { ...bf(at(9), 'removebuff', 17941), sourceID: 1 }] });
    same(alone.auras.others, false, 'only own buffs in the log: others not seen');
    same(alone.auras.inReport, [], 'none of them in this report');
    const inRep = (l) => ({ ...alone, auras: { ...alone.auras, inReport: l } });
    const b = buffsFrom(inRep([{ id: 23028, name: 'Arcane Brilliance' }, { id: 21850, name: 'Gift of the Wild' }, { id: 25898, name: 'Greater Blessing of Kings' }, { id: 0, name: 'Moonkin Aura' }]));
    ok(b.othersSeen === false && ['arcaneIntellect', 'markOfTheWild', 'blessingOfKings', 'moonkinAura'].every((k) => b.buffs.includes(k)) && !b.off.includes('Arcane Intellect / Brilliance'), 'the raid buffs the report shows: ' + b.buffs);
    ok(!['manaSpring', 'restorativeTotems', 'concentrationAura', 'blessingOfWisdom', 'divineSpirit', 'fortitude'].some((k) => b.buffs.includes(k)) && b.notes.some((n) => /No sign of these in this report.*Mana Spring Totem/.test(n)), 'the others stay off, said so: ' + b.buffs);
    ok(buffsFrom(alone).buffs.length === 0, 'nothing of them in the report: none');
    { // and the record finds them in the report's list of abilities
      const rep2 = { ...rep, abilities: new Map([...rep.abilities, [23028, { id: 23028, name: 'Arcane Brilliance' }], [24907, { id: 24907, name: 'Moonkin Aura' }], [10497, { id: 10497, name: 'Mana Spring Totem' }]]) };
      const r2 = buildRecord(rep2, B, player, { combatant: [comb(at(0), [own(17628, 'Supreme Power'), own(11474, 'Shadow Power')])] });
      same(r2.auras.inReport.map((a) => a.id).sort((x, y) => x - y), [10497, 23028, 24907], 'raid buffs in the report\'s abilities');
      ok(['arcaneIntellect', 'moonkinAura', 'manaSpring', 'restorativeTotems'].every((k) => buffsFrom(r2).buffs.includes(k)), 'switched on from there');
    }
    { // a feral's Leader of the Pack gives the same 3% crit as a Moonkin's aura: either one counts, none is missing then
      const LOTP = { id: 24932, name: 'Leader of the Pack' }, AI = { id: 23028, name: 'Arcane Brilliance' }, MK = { id: 24907, name: 'Moonkin Aura' };
      const f1 = buffsFrom(inRep([AI, LOTP])), f2 = buffsFrom(inRep([AI, LOTP, MK])), f0 = buffsFrom(inRep([AI]));
      ok(f1.buffs.includes('moonkinAura') && !f1.off.some((n) => /feral/.test(n)) && !f1.notes.some((n) => /No sign of these.*feral/.test(n)), 'a feral and no Moonkin: the aura counts');
      ok(f2.buffs.filter((k) => k === 'moonkinAura').length === 1, 'both: once');
      ok(!f0.buffs.includes('moonkinAura') && f0.notes.some((n) => /No sign of these.*feral/.test(n)), 'neither: off');
      const rep3 = { ...rep, abilities: new Map([...rep.abilities, [24932, LOTP]]) };
      ok(buffsFrom(buildRecord(rep3, B, player, { combatant: [comb(at(0), [own(17628, 'Supreme Power'), own(11474, 'Shadow Power')])] })).buffs.includes('moonkinAura'), 'from the report\'s abilities');
    }
    ok(b.consumables.includes('flaskSupremePower') && b.consumables.includes('shadowPower') && b.notes.some((n) => /other players are not in this log/.test(n)), 'consumables still from the log, and said so');
    const seen = buffsFrom(rec({ combatant: [comb(at(0), [own(17628, 'Supreme Power'), A(10157, 'Arcane Intellect')])] }));
    ok(seen.othersSeen === true && seen.buffs.includes('arcaneIntellect') && !seen.buffs.includes('markOfTheWild'), 'others seen: only what the log shows');
    const five = buffsFrom({ ...alone, size: 5 });
    ok(five.othersSeen === false && !five.buffs.length && five.notes.some((n) => /none are counted/.test(n)), 'a group of 5 without others\' buffs: none counted');
    { // a pull after a wipe (fewer than two buffs): the report's other pulls decide
      const before = comb(at(-200), [own(17628, 'Supreme Power'), own(11474, 'Shadow Power')], { fight: 1 });
      const wiped = (l) => rec({ combatant: [before, comb(at(0), l)] }).auras;
      const one = wiped([own(17628, 'Supreme Power')]), none = wiped([]);
      same([one.others, one.fromReport, none.others, none.fromReport], [false, true, false, true], 'one or no buff after a wipe: the other pulls show only own buffs');
      same(rec({ combatant: [comb(at(-200), [own(17628, 'x'), A(10157, 'Arcane Intellect')], { fight: 1 }), comb(at(0), [own(17628, 'Supreme Power')])] }).auras.others, null, 'another pull shows others\' buffs: not decided from the report');
      same(rec({ combatant: [comb(at(-200), [own(17628, 'x')], { fight: 1 }), comb(at(0), [own(17628, 'Supreme Power')])] }).auras.others, null, 'no pull with two buffs: not known');
      same(rec({ combatant: [before, comb(at(0), [A(10157, 'Arcane Intellect')])] }).auras.others, true, 'this pull shows another\'s buff: seen');
    }
  }
  { // the fight's own zone (a report can hold several raids), else the report's
    const z = (fz, rz) => buildRecord({ ...rep, zone: rz === undefined ? rep.zone : rz }, { ...B, zone: fz }, player, {}).zone;
    same([z('Hyjal Summit', { id: 1, name: 'Onyxia\'s Lair' }), z(null, { id: 1, name: 'Onyxia\'s Lair' }), z(undefined, null), z(5, null)], ['Hyjal Summit', 'Onyxia\'s Lair', null, null], 'zone of the record');
    const flask = (zone) => buffsFrom({ ...rec({ combatant: [comb(at(0), [{ source: 1, ability: 1293741, stacks: 1, name: 'x' }, { source: 1, ability: 11474, stacks: 1, name: 'Shadow Power' }])] }), zone });
    const ony = flask('Onyxia\'s Lair'), hy = flask('Hyjal Summit');
    ok(!ony.consumables.includes('flaskNaturalAggression') && ony.notes.some((n) => /only works in Mount Hyjal/.test(n)), 'a Hyjal flask in Onyxia\'s Lair: not counted');
    ok(hy.consumables.includes('flaskNaturalAggression') && !hy.notes.some((n) => /as if the fight was/.test(n)), 'in Hyjal: counted, no note');
    const wb = (size) => buffsFrom({ ...rec({ combatant: [comb(at(0), [{ source: 1, ability: 1304678, stacks: 1, name: 'Might of Stormwind' }, { source: 1, ability: 11474, stacks: 1, name: 'Shadow Power' }])] }), size });
    const wr = wb(20), wd = wb(5);
    ok(!wr.consumables.includes('worldBuff') && wr.notes.some((n) => /no effect in a raid instance/.test(n)) && wd.consumables.includes('worldBuff'), 'world buff: not in a raid, counted in a dungeon');
  }
  // a dungeon run: the list comes once, at the first boss pull or at the run's start
  const [one, two] = [rep.fights[2], rep.fights[3]];
  const run = [bf(205000, 'applybuff', 10), bf(252000, 'removebuff', 2), bf(260000, 'applybuff', 11), bf(285000, 'removebuff', 11), bf(285000, 'applybuff', 12), bf(290000, 'removebuff', 3), bf(325000, 'removebuff', 1), bf(310000, 'applybuff', 13), bf(390000, 'removebuff', 12), bf(150000, 'applybuff', 14), bf(298000, 'removebuff', 15)];
  for (const [ts, atOne] of [[200000, 'run'], [250000, 'pull']]) {
    const events = { combatant: [comb(ts, [A(1, 'Mark'), A(2, 'Two'), A(3, 'Elixir'), A(4, 'Stay')], { fight: 3 })], buffs: run };
    const x = rec(events, one).auras;
    const y = rec(events, two).auras;
    same([x.at, y.at, x.known, y.known], [atOne, 'run', true, true], 'where the list is from');
    same(x.list.map((a) => [a.id, a.share]).sort((a, b) => a[0] - b[0]), [[1, 1], [2, 0.067], [3, 1], [4, 1], [10, 1], [11, 0.667]], 'first pull');
    same(y.list.map((a) => [a.id, a.share, a.atPull]).sort((a, b) => a[0] - b[0]), [[1, 0.5, true], [4, 1, true], [10, 1, true], [12, 1, true], [13, 0.8, false]], 'later pull: the list and what happened since');
  }
  // weapon
  const weapon = (gear) => rec({ combatant: [comb(at(0), [], { gear })] }).weapon;
  const row = (at15, rest = {}) => Array.from({ length: 18 }, (_, i) => (i === 15 ? at15 : { id: 100 + i, ...(rest[i] || {}) }));
  same(weapon(row({ id: 5, temporaryEnchant: 2628, permanentEnchant: 2504 })), { temporaryEnchant: 2628, permanentEnchant: 2504 }, 'oil on the weapon');
  same(weapon(row({ id: 5, permanentEnchant: 2504 }, { 0: { permanentEnchant: 1 } })), { temporaryEnchant: null, permanentEnchant: 2504 }, 'no oil');
  same(weapon(row({ id: 5, permanentEnchant: 2504 }, { 16: { temporaryEnchant: 7 } })), { temporaryEnchant: 7, permanentEnchant: 2504 }, 'oil found elsewhere');
  same(weapon([{ id: 9, temporaryEnchant: 2628, permanentEnchant: 3 }]), { temporaryEnchant: 2628, permanentEnchant: 3 }, 'short gear list');
  same([weapon('none'), weapon([null, 5, { id: 1, temporaryEnchant: 0 }])], Array(2).fill({ temporaryEnchant: null, permanentEnchant: null }), 'odd gear');
  // used
  r = rec({ casts: [cast(1, 28200, { targetID: 1 }), cast(2, 11672), begin(3, 11661), cast(5.5, 11661), cast(6, 16666, { targetID: -1 }), cast(7, 17941, { targetID: 1 }), begin(8, 4444), cast(10, 4444), cast(-2, 777, { targetID: 1 }), { ...cast(3, 28200), sourceID: 2 }, cast(9, 0)] });
  same(r.used, [{ id: 777, name: '__proto__', t: -2 }, { id: 28200, name: 'Trinket', t: 1 }, { id: 16666, name: '', t: 6 }], 'items used');
  same(rec({}).used, [], 'nothing used');
}
{ // an item's effect named by the effect: the sim's row of the item (real Hyjal log: Grounded Electroshock of Bolt's Charged Eyeball)
  const r = rec({ damage: [hit(2, 1315996, 60, { abilityGameID: 1315996 }), hit(3, 99999, 5)] });
  same(r.dmg.map((d) => d.key), ['trinket:280032', 'other:99999'], 'item effect keyed like the sim\'s item row');
  ok(r.totals.byKey['trinket:280032'] && r.totals.byKey['trinket:280032'].dmg === 60, 'and counted there');
}
{ // debuffs on the boss
  const d = (t, type, id, source, more) => ev(t, type + 'debuff', id, { sourceID: source, ...more });
  const of = (bossDebuffs, debuffIds) => rec({ bossDebuffs, debuffIds, damage: [hit(1, 11661, 10)] });
  let r = of([d(0, 'apply', 11722, 2), d(30, 'remove', 11722, 2), d(20, 'apply', 17800, 1), d(50, 'remove', 17800, 1), d(6, 'refresh', 22959, 3), d(36, 'remove', 22959, 3), d(12, 'remove', 100, 3), d(0, 'apply', 101, 20), d(0, 'apply', 102, 3, { targetID: 51 }), d(0, 'apply', 103, 3, { targetInstance: 2 })], [11722]);
  r.bossDebuffs.list.sort((a, b) => a.id - b.id);
  same(r.bossDebuffs.list.map((x) => [x.id, x.sources, x.replaced]), [[100, [{ id: 3, share: 0.2 }], []], [101, [{ id: 20, share: 1 }], []], [11722, [{ id: 2, share: 0.5 }], []], [17800, [{ id: 1, share: 0.5 }], []], [22959, [{ id: 3, share: 0.6 }], []]], 'debuffs on the boss by source');
  for (const x of r.bossDebuffs.list) { delete x.sources; delete x.replaced; }
  same(r.bossDebuffs, { known: true, list: [{ id: 100, name: '', share: 0.2, mine: false, other: true }, { id: 101, name: '', share: 1, mine: true, other: false }, { id: 11722, name: 'Curse of the Elements', share: 0.5, mine: false, other: true }, { id: 17800, name: '', share: 0.5, mine: true, other: false }, { id: 22959, name: '', share: 0.6, mine: false, other: true }] }, 'debuffs on the boss');
  same(r.otherCoe, true, 'another Curse of the Elements seen there');
  same(of([d(0, 'apply', 17800, 2), d(10, 'apply', 17800, 1), d(30, 'remove', 17800, 2), d(45, 'remove', 17800, 1), d(50, 'apply', 17800, 3)], [17800]).bossDebuffs.list, [{ id: 17800, name: '', share: 0.917, mine: true, other: true, sources: [{ id: 1, share: 0.583 }, { id: 2, share: 0.5 }, { id: 3, share: 0.167 }], replaced: [] }], 'union of two sources');
  // the real Hyjal log, fight 1: the player's Curse of the Elements at 0.3 s, another Warlock's at 0.9 s took it off
  const coe = of([d(0.3, 'apply', 1311680, 1), d(0.9, 'remove', 1311680, 1), d(0.9, 'apply', 1311680, 2), d(59, 'remove', 1311680, 2)], [1311680]).bossDebuffs.list[0];
  same([coe.share, coe.mine, coe.other, coe.sources, coe.replaced], [0.978, true, true, [{ id: 2, share: 0.968 }, { id: 1, share: 0.01 }], [0.9]], 'another\'s curse replaced the player\'s: by source, and when');
  same(of([d(0.3, 'apply', 1311680, 1), d(20, 'remove', 1311680, 1), d(25, 'apply', 1311680, 2)], [1311680]).bossDebuffs.list[0].replaced, [], 'taken off without another one coming: not replaced');
  same(of([d(0.3, 'apply', 11722, 1), d(5, 'remove', 11722, 1), d(5, 'apply', 1311680, 2)], [11722, 1311680]).bossDebuffs.list.find((x) => x.id === 11722).replaced, [5], 'replaced by another rank of the same curse');
  // one debuff that several players keep up: it comes off once, whoever is named
  same(of([d(0, 'apply', 22959, 3), { ...d(5, 'apply', 22959, 2), type: 'applydebuffstack', stack: 2 }, d(10, 'refresh', 22959, 2), d(30, 'remove', 22959, 2)], []).bossDebuffs.list.map((x) => x.share), [0.5], 'shared debuff');
  same([of([], []).bossDebuffs, rec({}).bossDebuffs, rec({ bossDebuffs: null }).bossDebuffs], [{ known: true, list: [] }, { known: false, list: [] }, { known: false, list: [] }], 'known or not');
  same([of([], [11722]).otherCoe, of([], [1]).otherCoe, of([d(0, 'apply', 11722, 1)], [11722]).otherCoe], [false, null, false], 'no other Curse of the Elements');
  ok(of([null, 5, { timestamp: at(1), type: 'applydebuff' }, d(1, 'apply', undefined, undefined)], ['x']).bossDebuffs.known, 'odd lines');
  // the boss that got the most damage counts
  r = rec({ bossDebuffs: [d(0, 'apply', 100, 3), d(0, 'apply', 101, 3, { targetInstance: 2 })], damage: [hit(1, 11661, 10), hit(2, 11661, 90, { targetInstance: 2 })] });
  same(r.bossDebuffs.list.map((x) => x.id), [101], 'main boss target');
}
{ // pulls
  const first = rep.fights[2];
  const second = rep.fights[3];
  const e = (t, id, target, f) => ({ timestamp: at(t, f), type: 'damage', sourceID: 1, targetID: target, abilityGameID: id, amount: 10, hitType: 1 });
  const r1 = rec({ damage: [e(1, 11661, 60, first), e(2, 11661, 51, first)] }, first);
  same([r1.uid, r1.dur, r1.bosses, r1.totals.damage, r1.totals.boss], ['3.2', 30, [{ id: 60, name: 'First Boss' }], 20, 10], 'pull: only its own boss');
  const r2 = rec({ damage: [e(1, 11661, 61, second)], combatant: [{ timestamp: 200000, type: 'combatantinfo', sourceID: 1, fight: 3, gear: [{ id: 5 }], auras: [{ ability: 9 }] }] }, second);
  same([r2.bosses, r2.combatant.gear.length, r2.buffs], [[{ id: 61, name: 'Second Boss' }], 1, [{ id: 9, name: '', key: null, intervals: [{ start: 0, end: 50 }] }]], 'pull: gear and auras from the start of the run');
  const unnamed = { ...first, name: 'Something else', enemies: [NPC(51)], isPull: false };
  const r3 = rec({ damage: [e(1, 11661, 51, first)] }, unnamed);
  ok(r3.bosses[0].id === 51 && r3.warnings.some((w) => /does not say who the boss is/.test(w)), 'guessed boss is called a guess');
  same(rec({}, { ...B, enemies: [NPC(51)], name: 'son of flame' }).bosses, [{ id: 51, name: 'Son of Flame' }], 'boss by name');
  // Hyjal, Sylvestris Dusksong: the Boss-type enemy is her mount, she herself is an NPC named like the fight
  same(rec({}, { ...B, enemies: [NPC(50), NPC(51)], name: 'Son of Flame' }).bosses.map((b) => b.id), [50, 51], 'the enemy named like the fight is a boss next to the Boss-type one');
  same(rec({}, { ...B, enemies: [NPC(50), NPC(51)] }).bosses.map((b) => b.id), [50], 'an add is no boss');
  same(rec({}, { ...B, enemies: [NPC(50), NPC(51), NPC(52)], name: 'ragnaros' }).bosses.map((b) => b.id), [50], 'copies of a boss are no bosses');
}
{ // odd events never crash
  const odd = [null, 5, 'x', [], {}, { type: 'cast' }, { timestamp: 'x', type: 'cast' }, { timestamp: at(1), type: 5 }, { timestamp: at(1), type: 'empowerstart', sourceID: 1 }, { timestamp: at(1), type: 'cast' }, { timestamp: at(1), type: 'cast', sourceID: 1 }, { timestamp: at(1), type: 'damage', sourceID: 1, amount: 'lots', target: { id: 50 } }, { timestamp: at(1), type: 'applydebuff', sourceID: 1 }, { timestamp: at(1), type: 'applybuff', targetID: 1 }, { timestamp: at(1), type: 'death' }, { timestamp: NaN, type: 'cast' }, { timestamp: at(1), type: 'combatantinfo', sourceID: 1, gear: 5, auras: {}, talents: 'x' }, JSON.parse('{"timestamp":101000,"type":"cast","sourceID":1,"__proto__":{"polluted":3},"abilityGameID":1e300}'), { timestamp: at(2), type: 'cast', sourceID: 1, classResources: 5 }, { timestamp: at(2), type: 'cast', sourceID: 1, classResources: [null, { type: 0 }] }, { timestamp: at(2), type: 'cast', sourceID: 1, abilityGameID: 11661, classResources: { type: 0, amount: 5 } }];
  const r = rec({ casts: odd, damage: odd, debuffs: odd, buffs: odd, deaths: odd, enemyDeaths: odd, combatant: odd });
  ok(r.skipped > 0 && r.warnings.some((w) => /unknown kind/.test(w)), 'left out lines are counted');
  ok(rec({}).skipped === 0 && rec({ damage: [hit(10, 11661, 9)] }).skipped === 0, 'no cast lines is not an unreadable line');
  ok(({}).polluted === undefined, 'no prototype pollution from events');
  ok(!/NaN|Infinity/.test(JSON.stringify(r, (k, v) => (typeof v === 'number' && !Number.isFinite(v) ? 'NaN' : v))), 'only real numbers');
  // another list of spells, one that throws, and none at all
  ok(buildRecord(rep, B, player, { casts: [cast(1, 11661)] }, { SPELLS: {}, spellOf: () => { throw new Error('x'); } }).casts[0].key === null, 'spell list that throws');
  ok(buildRecord(rep, B, player, { damage: [hit(1, 11661, 5)] }, {}).totals.byKey['other:11661'].dmg === 5, 'no spell list');
  for (const key of ['__proto__', 'constructor', 'hasOwnProperty', 'a b', '']) {
    const x = buildRecord(rep, B, player, { casts: [cast(1, 1)], damage: [hit(1, 1, 5)], debuffs: [ev(1, 'applydebuff', 1)] }, { SPELLS: {}, spellOf: () => ({ key }) });
    ok(x.casts[0].key === null && x.totals.byKey['other:1'].dmg === 5, `spell key ${key}`);
  }
}
{ // a random fight: nothing breaks, the sums agree
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const idsOf = [11661, 11672, 11713, 11668, 11689, 11700, 11675, 5857, 28200, 777, 1];
  for (let round = 0; round < 200; round++) {
    const L = { casts: [], damage: [], debuffs: [], buffs: [], deaths: [], enemyDeaths: [], combatant: [] };
    for (let i = 0; i < 120; i++) {
      const t = rnd(64000) / 1000 - 3;
      const id = idsOf[rnd(idsOf.length)];
      const more = { targetID: [50, 51, 1, -1][rnd(4)], targetInstance: rnd(3) || undefined, sourceID: [1, 1, 1, 20, 2][rnd(5)] };
      L.casts.push(ev(t, rnd(2) ? 'cast' : 'begincast', id, more));
      L.damage.push(hit(t, id, rnd(3) * 100, { ...more, tick: !rnd(2), hitType: rnd(18) }));
      L.debuffs.push(ev(t, ['applydebuff', 'refreshdebuff', 'removedebuff'][rnd(3)], id, more));
      L.buffs.push(ev(t, ['applybuff', 'refreshbuff', 'removebuff'][rnd(3)], id, more));
    }
    if (!rnd(3)) L.deaths.push(ev(rnd(60), 'death', 0, { targetID: 1 }));
    const r = rec(L);
    const sum = r.dmg.reduce((s, d) => s + d.amount, 0);
    const rows = Object.values(r.totals.byKey).reduce((s, x) => s + x.dmg, 0);
    const sane = r.casts.every((c) => c.t >= -3 && c.end >= c.t && c.end <= 60 && (c.status === 'done' || c.status === 'stopped') && !('limit' in c))
      && [...r.debuffs, ...r.buffs].every((d) => d.intervals.every((iv, i, l) => iv.start >= 0 && iv.end <= 60 && iv.end > iv.start && (!i || iv.start >= l[i - 1].end)));
    if (sum !== r.totals.damage || rows !== sum || r.totals.own + r.totals.pet !== sum || !sane) { ok(false, `random fight ${round}`); break; }
    if (round === 199) ok(true, 'random fights');
  }
}

{ // partial resists, health of the target
  const at2 = (hp, max, more) => ({ resourceActor: 2, hitPoints: hp, maxHitPoints: max, ...more });
  const r = rec({ damage: [hit(1, 11661, 500, { resisted: 100, ...at2(950, 1000) }), hit(3, 11661, 500, { resisted: 'x', ...at2(0, 0) }), hit(5, 11661, 500, { resisted: -5, ...at2(700, 1000, { resourceActor: 1 }) }),
    hit(7, 11661, 500, at2(70, 100)), hit(7.2, 11661, 500, at2(65, 100)), hit(9, 11763, 40, { sourceID: 20, ...at2(333, 1000) }), hit(10, 11661, 500, { targetID: 51, ...at2(10, 100) }), hit(11, 11661, 500, at2(1200, 1000)),
    hit(12, 11661, 500, at2(-1, 1000)), hit(13, 11661, 500, at2('5', 1000)), hit(14, 11661, 500, at2(NaN, 1000)), hit(15, 11661, 900, at2(0, 1000, { hitType: 2 }))] });
  same(r.dmg.map((d) => d.resisted), [100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 'resisted');
  same(r.dmg.map((d) => d.hp), [95, null, null, 70, 65, 33.3, 10, null, null, null, null, 0], 'health after the hit: points and percent, only the target\'s');
  same(r.bossHp, { known: true, list: [{ t: 1, pct: 95 }, { t: 7, pct: 70 }, { t: 9, pct: 33.3 }, { t: 15, pct: 0 }] }, 'boss health, from you and the demon, not the add\'s');
  const none = { known: false, list: [] };
  same([rec({}).bossHp, rec({ damage: [hit(1, 11661, 5)] }).bossHp], [none, none], 'no health in the log');
  same(rec({ damage: [1, 2, 3, 4].map((t) => hit(t, 11661, 5, at2(0, 100))) }).bossHp, none, 'always 0');
  same(rec({ damage: [1, 2, 3, 4].map((t) => hit(t, 11661, 5, at2(100, 100))) }).bossHp, none, 'always 100');
  same(rec({ damage: [1, 2].map((t) => hit(t, 11661, 5, at2(100, 100))) }).bossHp.known, true, 'two hits on a full boss');
  const many = rec({ damage: Array.from({ length: 6000 }, (_, i) => hit(i / 100, 11661, 5, at2(6000 - i, 6000))) });
  ok(many.bossHp.list.length <= 600 && many.bossHp.list.length > 100 && many.bossHp.list[many.bossHp.list.length - 1].t === 59.99, 'a thin line, with its end: ' + many.bossHp.list.length);
  ok(many.bossHp.list.every((x, i, l) => !i || (x.t > l[i - 1].t && x.pct <= l[i - 1].pct)), 'in time order');
  const long = rec({ damage: Array.from({ length: 4000 }, (_, i) => ({ ...hit(0, 11661, 5, at2(4000 - i, 4000)), timestamp: at(0) + i * 900 })) }, { ...B, end: B.start + 3600000 });
  ok(long.bossHp.list.length <= 600, 'an hour: ' + long.bossHp.list.length);
  same(rec({ damage: [hit(1, 11661, 5, at2(50, 100)), hit(2, 11661, 5, at2(40, 100))] }, { ...B, encounterID: 0, name: 'x', enemies: [{ id: 51 }] }).bossHp, none, 'no boss, no line');
}
{ // how long nothing was cast
  const waits = (casts, more) => rec({ casts, ...more }).casts.map((c) => c.wait);
  same(waits([begin(0, 11661), cast(2.5, 11661), begin(2.6, 11661), cast(5.1, 11661), cast(7.1, 11672), begin(8.6, 11661), cast(11.1, 11661)]), [null, 0.1, 2, 0, ], 'after a cast, after an instant');
  same(waits([begin(0, 11661), cast(1, 11661), begin(1, 11668), cast(2, 11668), begin(5, 11661), cast(7.5, 11661)]), [null, 0, 2.5], 'a cast shorter than the global cooldown');
  same(waits([cast(1, 11672), cast(2.0, 28200, { targetID: -1 }), cast(2.1, 17941, { targetID: 1 }), cast(3, 11672)]), [null, null, null, 0.5], 'off the global cooldown');
  same(waits([begin(-2.5, 11661), cast(0.2, 11661), cast(1.2, 11672)]), [null, 1], 'a precast is the first one');
  same(waits([begin(0, 11661), cast(2.5, 11661), cast(30, 11672), cast(31.5, 11672)], { deaths: [{ timestamp: at(10), type: 'death', targetID: 1 }] }), [null, null, 0], 'back from the dead');
  same(waits([begin(0, 11661), cast(2.5, 11661), begin(8, 11661), cast(30, 11672)], { deaths: [{ timestamp: at(9), type: 'death', targetID: 1 }] }), [null, 5.5, null], 'dead while casting');
  same(waits([cast(1, 11700), hit(2, 11700, 5), cast(9, 11672)], { damage: [2, 3, 4, 5, 6].map((t) => hit(t, 11700, 50, { tick: true })), debuffs: [ev(1, 'applydebuff', 11700), ev(6, 'removedebuff', 11700)] }), [null, 3], 'after a channel');
  same(waits([begin(0, 11661), cast(1, 11672), begin(5, 11661), cast(7.5, 11661)]), [null, 0, 2.5], 'after a stopped cast');
  // a shorter global cooldown, seen in the instants
  const fast = [0, 1.4, 2.8, 4.2, 5.6, 7.0, 9.0].map((t) => cast(t, 11672));
  same([waits(fast), rec({ casts: fast }).gcd, rec({}).gcd, rec({ casts: fast.slice(0, 3) }).gcd], [[null, 0, 0, 0, 0, 0, 0.6], 1.4, 1.5, 1.5], 'hasted');
  same(rec({ casts: [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => cast(t, 11672)) }).casts.map((c) => c.wait), [null, 0, 0, 0, 0, 0], 'never below 0');
}
{ // the demon
  const pet = (t, more) => hit(t, 11763, 40, { sourceID: 20, ...more });
  const ph = (damage, more, fight) => rec({ damage, ...more }, fight).petHits;
  const empty = { first: null, last: null, gaps: [] };
  same([ph([]), ph([hit(3, 11661, 5), pet(3, { sourceID: 21 })])], [empty, empty], 'no demon');
  same(ph([2, 4, 6, 8, 30, 34, 56].map((t) => pet(t))), { first: 2, last: 56, gaps: [{ from: 8, to: 30 }, { from: 34, to: 56 }] }, 'more than 4 s');
  same(ph([10, 12].map((t) => pet(t))).gaps, [{ from: 0, to: 10 }, { from: 12, to: 60 }], 'the start and the end of the fight count');
  same(ph([pet(1), pet(3, { hitType: 0, amount: 0 }), pet(5, { type: 'miss', amount: undefined }), pet(-2)]), { first: 1, last: 5, gaps: [{ from: 5, to: 60 }] }, 'misses count, hits before the pull do not');
  same(ph([pet(1)], { casts: [4, 8, 12].map((t) => ({ ...cast(t, 11763), sourceID: 20 })) }), { first: 1, last: 12, gaps: [{ from: 12, to: 60 }] }, 'casts count');
  same(rec({ casts: [{ ...cast(4, 11763), sourceID: 20 }] }).casts, [], 'but not among the player\'s');
  const lots = ph(Array.from({ length: 100 }, (_, i) => ({ ...pet(0), timestamp: at(i * 6) })), {}, { ...B, end: B.start + 600000 });
  ok(lots.gaps.length === 40 && lots.gaps.every((g, i, l) => g.to > g.from && (!i || g.from >= l[i - 1].to)), 'at most 40 gaps: ' + lots.gaps.length);
}

// ------------------------------------------------------------------ loadRecords
group = 'load';
function eventApi(all, { debuffsBySource = true, buffsByTarget = true, petsInPlayer = false, log = [] } = {}) {
  return {
    log,
    events: async (game, code, p, onPage) => {
      log.push(p);
      // as the real API: with fightIDs only what lies inside those fights, nothing before their pulls
      const inFight = (e) => !p.fightIDs || rep.fights.some((f) => p.fightIDs.includes(f.reportFight) && e.timestamp >= f.start && e.timestamp <= f.end);
      let out = all.filter((e) => e === null || typeof e.timestamp !== 'number' || (e.timestamp >= p.startTime && e.timestamp <= p.endTime && inFight(e)));
      const type = (...t) => out.filter((e) => e && t.includes(e.type));
      const src = (l) => (p.sourceID ? l.filter((e) => e.sourceID === p.sourceID || (petsInPlayer && p.sourceID === 1 && e.sourceID === 20)) : l);
      if (p.filterExpression) { if (p.dataType === 'All') out = type('applydebuff', 'removedebuff', 'refreshdebuff'); else out = []; } else if (p.dataType === 'Casts') out = src(type('cast', 'begincast'));
      else if (p.dataType === 'DamageDone') out = src(type('damage'));
      else if (p.dataType === 'Debuffs') out = debuffsBySource ? src(type('applydebuff', 'removedebuff', 'refreshdebuff')) : [];
      else if (p.dataType === 'Buffs') out = p.targetID ? (buffsByTarget ? type('applybuff', 'removebuff') : []) : src(type('applybuff', 'removebuff'));
      else if (p.dataType === 'Deaths') out = type('death');
      else if (p.dataType === 'CombatantInfo') out = src(type('combatantinfo'));
      if (onPage) onPage(out.length);
      return out;
    },
  };
}
const night = [
  { timestamp: 100000, type: 'combatantinfo', sourceID: 1, fight: 2, gear: [{ id: 7 }], auras: [] },
  cast(1, 11672), ev(1, 'applydebuff', 11672), hit(4, 11672, 100, { tick: true }), hit(4, 11672, 300, { tick: true, sourceID: 2 }), hit(5, 11763, 40, { sourceID: 20 }), ev(6, 'applybuff', 17941, { targetID: 1 }), ev(19, 'removedebuff', 11672), ev(20, 'applydebuff', 11672, { sourceID: 2 }),
  { ...cast(0, 11672), timestamp: 251000, targetID: 60, fight: 3 }, { ...hit(0, 11672, 70, { tick: true }), timestamp: 254000, targetID: 60, fight: 3 }, { ...hit(0, 11661, 70), timestamp: 290000, targetID: 51, fight: 3 }, { ...hit(0, 11661, 80), timestamp: 301000, targetID: 61, fight: 3 },
  { ...cast(0, 11672), timestamp: 298500, targetID: 61, fight: 3 },
];
{
  const api = eventApi(night);
  const steps = [];
  const out = await loadRecords(api, rep, rep.fights.slice(1, 4), 1, (p) => steps.push(p));
  same(out.map((r) => [r.uid, r.totals.damage, r.totals.pet]), [['2', 140, 40], ['3.2', 70, 0], ['3.3', 80, 0]], 'one load, three fights');
  same(out.map((r) => r.casts.length), [1, 1, 1], 'casts split by time, the one before the last pull included');
  same(out[2].casts[0].t, -1.5, 'cast before the pull');
  const perKind = {};
  for (const p of api.log) { const k = p.dataType + (p.hostilityType || '') + (p.sourceID || ''); perKind[k] = (perKind[k] || 0) + 1; }
  ok(Object.values(perKind).every((n) => n === 1), 'one request per kind for all fights: ' + JSON.stringify(perKind));
  const plain = (p) => p.dataType === 'Casts' || p.dataType === 'Buffs';
  ok(api.log.every((p) => (plain(p) ? p.fightIDs === undefined : JSON.stringify(p.fightIDs) === '[2,3]') && p.startTime === 95000 && p.endTime === 350000), 'range and fights of every request; casts and buffs over the whole range');
  ok(api.log.find((p) => p.dataType === 'Casts').includeResources === true, 'casts with resources');
  same(api.log.filter((p) => p.dataType === 'DamageDone').map((p) => p.sourceID), [1, 20], 'demon of the fights only');
  ok(steps.every((s) => s.done <= s.total) && steps[steps.length - 1].done === steps[steps.length - 1].total, 'progress');
  same(out[0].debuffs.map((d) => [d.key, d.intervals]), [['corruption', [{ start: 1, end: 19, applied: [1], id: 11672 }]]], 'only own debuffs');
}
{
  // the same pulls several times over (as the API lists them): every fight once, with its events once
  const many = eventApi(night);
  const four = await loadRecords(many, rep, [2, 2, 2, 3, 3].map((i) => ({ ...rep.fights[i] })), 1);
  same(four.map((r) => [r.uid, r.totals.damage, r.casts.length]), [['3.2', 70, 1], ['3.3', 80, 1]], 'doubled pulls');
  ok(many.log.length === new Set(many.log.map((q) => JSON.stringify(q))).size, 'and nothing asked for twice');
  const gear = { timestamp: 100000, type: 'combatantinfo', sourceID: 1, fight: 2, expansion: 'forever' };
  for (const [version, sign, want] of [[null, 'forever', 'forever'], [null, 'classic', 'www'], [2, 'forever', 'www']]) {
    const [x] = await loadRecords(eventApi([...night.slice(1), { ...gear, expansion: sign }]), { ...rep, game: 'www', gameVersion: version }, [B], 1);
    same(x.game, want, `second sign of the game: ${version} ${sign}`);
  }
  const api = eventApi(night);
  await loadRecords(api, rep, [rep.fights[1]], 1);
  ok(api.log.every((p) => p.fightIDs === undefined && p.startTime === 95000 && p.endTime === 160000), 'one fight: plain time range from 5 s before');
  const pullApi = eventApi(night);
  await loadRecords(pullApi, rep, [rep.fights[3]], 1);
  ok(pullApi.log.find((p) => p.dataType === 'CombatantInfo').startTime === 195000 && pullApi.log.find((p) => p.dataType === 'Casts').startTime === 295000, 'gear from the start of the dungeon run');
  const dup = eventApi(night, { petsInPlayer: true });
  same((await loadRecords(dup, rep, [rep.fights[1]], 1))[0].totals.pet, 40, 'demon damage counted once');
  same(dup.log.filter((p) => p.dataType === 'DamageDone').length, 1, 'and not asked for again');
  const fb = eventApi(night, { debuffsBySource: false, buffsByTarget: false });
  const [r] = await loadRecords(fb, rep, [rep.fights[1]], 1);
  same([r.debuffs.length, r.debuffs[0].target.id, r.buffs.length], [1, 50, 0], 'debuffs by name');
  same([fb.log.length, fb.log.filter((q) => q.dataType === 'Buffs').length, fb.log.filter((q) => q.filterExpression).length], [9, 1, 1], 'requests: 7, one demon, one more for the debuffs; no second list of buffs');
  const resourcesOf = (api) => [...new Set(api.log.filter((q) => q.includeResources === true).map((q) => q.dataType))].sort();
  same(resourcesOf(fb), ['Casts', 'DamageDone'], 'resources with casts and damage');
  ok(fb.log.filter((q) => q.dataType === 'DamageDone').every((q) => q.includeResources === true), 'also for the demon');
  const classicApi = eventApi(night);
  await loadRecords(classicApi, { ...rep, game: 'vanilla' }, [rep.fights[1]], 1);
  same(resourcesOf(classicApi), ['Casts'], 'other games: resources with the casts only');
  const twin = eventApi(night);
  await loadRecords(twin, rep, [rep.fights[1]], 1);
  same(twin.log.length, classicApi.log.length, 'health costs no request');
  // the demon's own cast lines, if the API sends them along with the player's
  const withPet = eventApi([...night, { ...cast(30, 11763), sourceID: 20 }, { ...cast(31, 11763), sourceID: 2 }], { petsInPlayer: true });
  const [pr] = await loadRecords(withPet, rep, [rep.fights[1]], 1);
  same([pr.petHits, pr.casts.length], [{ first: 5, last: 30, gaps: [{ from: 0, to: 5 }, { from: 5, to: 30 }, { from: 30, to: 60 }] }, 1], 'demon casts count for the demon only');
  // what the hourly limit says afterwards
  const limited = { ...rep, rate: { limit: 1000, spent: 10, resetIn: 5 } };
  const rated = eventApi(night);
  await loadRecords(rated, limited, [B], 1);
  same(limited.rate, { limit: 1000, spent: 10, resetIn: 5 }, 'rate kept');
  rated.rate = () => ({ limit: 1000, spent: 30, resetIn: 4 });
  await loadRecords(rated, limited, [B], 1);
  same(limited.rate, { limit: 1000, spent: 30, resetIn: 4 }, 'rate renewed');
  ok(fb.log.some((p) => p.filterExpression === 'source.name = "Xn" AND type in ("applydebuff","refreshdebuff","removedebuff")'), 'filter text');
  const none = eventApi(night.filter((e) => !/debuff/.test(e.type)));
  const [n] = await loadRecords(none, rep, [rep.fights[1]], 1);
  ok(n.debuffs.length === 1 && n.warnings.some((w) => /no debuff lines for this player/.test(w)) && n.warnings.some((w) => /rebuilt/.test(w)), 'no debuff lines anywhere: rebuilt, and said');
  const evilRep = { ...rep, actors: new Map(rep.actors) };
  evilRep.actors.set(1, { ...rep.actors.get(1), name: 'a" OR type="cast" \\' });
  const ev2 = eventApi(night, { debuffsBySource: false });
  await loadRecords(ev2, evilRep, [rep.fights[1]], 1);
  ok(ev2.log.some((p) => p.filterExpression && p.filterExpression.startsWith('source.name = "a\\" OR type=\\"cast\\" \\\\" AND type in')), 'name is escaped in the filter');
  same(await loadRecords(api, rep, [rep.fights[4]], 1), [], 'a fight without the player');
  same(await loadRecords(api, rep, [], 1), [], 'no fight');
  await fails(() => loadRecords(api, rep, [{ ...B, players: [] }], 12345), 'report', 'unknown player');
  let calls = 0;
  await fails(() => loadRecords({ events: async () => { calls++; throw new ApiError('limit', 'Please wait a little.'); } }, rep, [B], 1), 'limit', 'an API error reaches the page');
  ok(calls <= 3, 'and the rest is not asked for');
  ok((await loadRecords(eventApi([...night, null, 5, { x: 1 }]), rep, [B], 1)).length === 1, 'odd events');
}

{ // raid debuffs: one more request, never a reason to stop
  const withIds = (api, ids, rp = rep, fights = rep.fights.slice(1, 4), more = {}) => loadRecordsWith(api, rp, fights, 1, null, { ...spellData, DEBUFF_IDS: ids, ...more });
  const raid = (list, fail, log = night) => {
    const api = eventApi(log);
    const inner = api.events;
    api.events = async (g, c, q, onPage) => {
      if (!q.filterExpression) return inner(g, c, q, onPage);
      api.log.push(q);
      if (fail) throw fail;
      return list;
    };
    return api;
  };
  const line = (ts, target, source) => ({ timestamp: ts, type: 'applydebuff', sourceID: source, targetID: target, abilityGameID: 11722, fight: 2 });
  const lines = [line(100000, 50, 2), line(250000, 60, 1), line(325000, 61, 3)];
  const api = raid(lines);
  const out = await withIds(api, [11722, 17800, 17800, 'x', -1, null]);
  same(out.map((r) => r.bossDebuffs), [
    { known: true, list: [{ id: 11722, name: 'Curse of the Elements', share: 1, mine: false, other: true, sources: [{ id: 2, share: 1 }], replaced: [] }] }, { known: true, list: [{ id: 11722, name: 'Curse of the Elements', share: 1, mine: true, other: false, sources: [{ id: 1, share: 1 }], replaced: [] }] }, { known: true, list: [{ id: 11722, name: 'Curse of the Elements', share: 0.5, mine: false, other: true, sources: [{ id: 3, share: 0.5 }], replaced: [] }] },
  ], 'raid debuffs of every fight');
  const asked = api.log.filter((q) => q.filterExpression);
  same(asked.map((q) => [q.dataType, q.hostilityType, q.sourceID, q.filterExpression, q.fightIDs]), [['Debuffs', 'Enemies', undefined, 'ability.id in (11722, 17800)', [2, 3]]], 'one request for all fights');
  same(api.log.length, 9, 'requests for three fights: 8 and one demon');
  for (const e of [new ApiError('query', 'No such filter.'), new ApiError('http', 'Something broke.'), new ApiError('limit', 'Please wait a little.')]) {
    const r = await withIds(raid([], e), [11722]);
    ok(r.length === 3 && r.every((x) => x.bossDebuffs.known === false && x.totals.damage > 0), 'refused filter (' + e.kind + '): the load goes on');
  }
  for (const ids of [[], null, 5, 'abc', {}, new Set()]) {
    const a = raid(lines);
    ok((await withIds(a, ids))[0].bossDebuffs.known === false && !a.log.some((q) => q.filterExpression), 'no ids, no request');
  }
  ok((await withIds(raid(lines), new Set([11722])))[0].bossDebuffs.known === true, 'ids as a Set');
  const classic = raid(lines);
  ok((await withIds(classic, [11722], { ...rep, game: 'vanilla', gameVersion: 2 }))[0].bossDebuffs.known === false && classic.log.length === 8, 'not asked for outside Forever');
  // and not when the sim could not use it
  const unused = async (what, log, fights, more) => {
    const a = raid(lines, null, log);
    const out2 = await withIds(a, [11722], rep, fights, more);
    ok(out2.length > 0 && out2.every((x) => x.bossDebuffs.known === false) && !a.log.some((q) => q.filterExpression), 'not asked for: ' + what);
  };
  await unused('no combatant info', night.slice(1));
  await unused('combatant info without auras', [{ ...night[0], auras: undefined }, ...night.slice(1)]);
  await unused('somebody else has the combatant info', [{ ...night[0], sourceID: 2 }, ...night.slice(1)]);
  await unused('no own damage', night.filter((e) => e.type !== 'damage' || e.sourceID !== 1));
  await unused('trash', night.map((e) => ({ ...e, timestamp: Math.min(e.timestamp, 49000) - 10000 })).map((e) => ({ ...e, timestamp: 2000 + (e.timestamp % 40000) })), [rep.fights[0]]);
  await unused('level 39', night, undefined, { levelOf: () => ({ level: 39, sure: true, text: '' }) });
  await unused('30 talent points', [{ ...night[0], talents: [], talentTree: Array.from({ length: 30 }, (_, i) => ({ id: i + 1, rank: 1, nodeID: 105891 })) }, ...night.slice(1)], undefined, {});
  for (const f of [() => ({ level: 60, sure: true }), () => ({ level: 30, sure: false }), () => ({ level: null, sure: true }), () => null, () => { throw new Error('x'); }]) {
    const a = raid(lines);
    ok((await withIds(a, [11722], rep, undefined, { levelOf: f }))[0].bossDebuffs.known === true, 'asked for when the level is 60 or not known');
  }
  ok((await loadRecordsWith(raid(lines), rep, [B], 1)).length === 1, 'js/buffs.js there or not');
  // buffs reach back to the start of the run, and only there
  const buffLine = (ts, type, id) => ({ timestamp: ts, type, sourceID: 3, targetID: 1, abilityGameID: id, fight: 3 });
  const runApi = eventApi([...night, { timestamp: 200000, type: 'combatantinfo', sourceID: 1, fight: 3, gear: [], auras: [{ ability: 41, name: 'Kept' }, { ability: 42, name: 'Lost' }] }, buffLine(270000, 'removebuff', 42), buffLine(230000, 'applybuff', 43), buffLine(60000, 'applybuff', 44)]);
  const [last] = await loadRecords(runApi, rep, [rep.fights[3]], 1);
  same(last.auras, { known: true, at: 'run', list: [{ id: 43, name: '', share: 1, atPull: true, stacks: 1 }, { id: 41, name: 'Kept', share: 1, atPull: true, stacks: 1 }].sort((a, b) => a.id - b.id), others: true }, 'auras of a later pull alone');
  same(runApi.log.filter((q) => q.startTime === 195000).map((q) => q.dataType).sort(), ['Buffs', 'CombatantInfo'], 'only buffs and gear from the start of the run');
}

// ------------------------------------------------------------------
console.log(Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(', '));
console.log(failed ? `${failed} FAILED, ${passed} passed` : `OK: ${passed} checks passed`);
process.exitCode = failed ? 1 : 0;
