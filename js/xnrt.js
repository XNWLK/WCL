// A whole Warcraft Logs report as a raid log for XNRT (Xn's raid addon), shared as the code its History tab imports:
// "XNRTLOG1:<check>:<base64>", written exactly as XNRT's own X.Ser / check / base64 write it (XNRT: Serialize.lua, Tools.lua).
//   loadXnrt(api, rep, onProgress) -> data      the numbers per boss attempt: a few requests for the whole report
//   buildLog(rep, data) -> {log, notes}         pure: the log table XNRT keeps (no DOM, no requests)
//   logCode(log) -> "XNRTLOG1:..."              pure
// log = {by, wcl, started, stopped, zone, bosses, reps, loot, att, kills}: XNRT's layout (XNRT/Log.lua), times in unix seconds.
import { ApiError } from './api.js';
import { sourceOf, targetOf, validEvent } from './record.js';

export const BY = 'Warcraft Logs';
const CHUNK = 8;                     // boss attempts per table request (3 tables each)

const isObj = (v) => !!v && typeof v === 'object';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const arr = (v) => (Array.isArray(v) ? v : []);

// ---------- names ----------
// WoW: Forever names are "First Last" (first name + surname), unique in the region, no realm. The game's combat log writes them
// "First-Last-PvP-EU" (the realm type and region at the end). How Warcraft Logs splits that into name and server is not known
// yet, so the name and the server are read together: every spelling becomes "First Last".
const REGION = /^(eu|us|kr|tw|cn|oc|na)$/i;
const KIND = /^(pvp|pve|normal|rp|rppvp|hardcore|hc)$/i;
const words = (s) => String(s || '').split(/[\s-]+/).filter(Boolean);
function label(w) {                 // drops "PvP-EU" / "EU" at the end
  if (w.length > 1 && REGION.test(w[w.length - 1])) {
    w.pop();
    if (w.length > 1 && KIND.test(w[w.length - 1])) w.pop();
  }
  return w;
}
// name and server of a Warcraft Logs actor -> "First Last" (or "First" when no surname is anywhere); realm = a server that
// is the same for most players, so it is a realm and not a surname
export function xnrtName(name, server, realm) {
  let w = label(words(name));
  if (w.length < 2 && server && (!realm || serverTail(server) !== realm)) w = label(w.concat(words(server)));
  return w.slice(0, 2).join(' ');
}
const serverTail = (server) => label(words(server)).join(' ').toLowerCase();

const CLASSES = ['WARRIOR', 'ROGUE', 'HUNTER', 'MAGE', 'WARLOCK', 'PRIEST', 'DRUID', 'SHAMAN', 'PALADIN', 'DEATHKNIGHT', 'MONK', 'DEMONHUNTER', 'EVOKER'];
export function classToken(subType) {
  const t = String(subType || '').replace(/[\s_-]/g, '').toUpperCase();
  return CLASSES.includes(t) ? t : null;
}

// Every player of the report: Map(actor id -> {name, c}). Two actors with the same name are one player.
export function playersOf(rep) {
  const list = [...rep.actors.values()].filter((a) => a.type === 'Player');
  // a realm: the same server text for at least half of the players whose name has no surname of its own (at least 3)
  const single = list.filter((a) => label(words(a.name)).length < 2 && a.server);
  const count = new Map();
  for (const a of single) { const t = serverTail(a.server); if (t) count.set(t, (count.get(t) || 0) + 1); }
  let realm = null;
  for (const [t, n] of count) if (n >= 3 && n * 2 >= single.length && (!realm || n > count.get(realm))) realm = t;
  const out = new Map();
  for (const a of list) {
    const name = xnrtName(a.name, a.server, realm);
    if (name) out.set(a.id, { name, c: classToken(a.subType) });
  }
  return { players: out, realm };
}

// ---------- loading ----------
const TABLES = [['d', 'DamageDone'], ['h', 'Healing'], ['t', 'DamageTaken']];
const bossFights = (rep) => rep.fights.filter((f) => f.encounterID > 0).sort((a, b) => a.start - b.start);

function tableQuery(fights) {
  const parts = [];
  fights.forEach((f, i) => {
    for (const [k, type] of TABLES) {
      parts.push(`${k}${i}: table(dataType: ${type}, fightIDs: [${f.reportFight}], startTime: ${Math.floor(f.start)}, endTime: ${Math.ceil(f.end)}, translate: true)`);
    }
  });
  return `query XnrtTables($code: String!) {
  rateLimitData { limitPerHour pointsSpentThisHour pointsResetIn }
  reportData {
    report(code: $code, allowUnlisted: true) {
      ${parts.join('\n      ')}
    }
  }
}`;
}

// How many requests the code costs: tables of 8 attempts per request, deaths, interrupts and dispels.
export function requestsFor(rep) {
  const n = bossFights(rep).length;
  return n ? Math.ceil(n / CHUNK) + 3 : 0;
}

// data = {tables: {uid: {d, h, t}}, deaths, interrupts, dispels}: tables as Warcraft Logs sent them, events as lists
export async function loadXnrt(api, rep, onProgress) {
  const fights = bossFights(rep);
  const data = { tables: {}, deaths: [], interrupts: [], dispels: [] };
  if (!fights.length) return data;
  let done = 0;
  const total = requestsFor(rep);
  const tell = (label) => { if (onProgress) onProgress({ done, total, label }); };
  async function tables(list) {
    const answer = await api.query(rep.game, tableQuery(list), { code: rep.code });
    const report = answer.reportData && answer.reportData.report;
    if (!isObj(report)) throw new ApiError('report', 'This report does not exist, or it is private and your Warcraft Logs account may not see it.');
    list.forEach((f, i) => { data.tables[f.uid] = { d: report['d' + i], h: report['h' + i], t: report['t' + i] }; });
  }
  for (let i = 0; i < fights.length; i += CHUNK) {
    const list = fights.slice(i, i + CHUNK);
    tell('Damage, healing and damage taken');
    try {
      await tables(list);
    } catch (e) {
      // a request too big for the API: one boss attempt at a time
      if (!(e instanceof ApiError) || e.kind !== 'query' || list.length < 2) throw e;
      for (const f of list) await tables([f]);
    }
    done++;
  }
  const range = { startTime: Math.max(0, Math.floor(fights[0].start)), endTime: Math.ceil(Math.max(...fights.map((f) => f.end))),
    fightIDs: [...new Set(fights.map((f) => f.reportFight))], hostilityType: 'Friendlies' };
  for (const [key, type, label] of [['deaths', 'Deaths', 'Deaths'], ['interrupts', 'Interrupts', 'Interrupts'], ['dispels', 'Dispels', 'Dispels']]) {
    tell(label);
    data[key] = await api.events(rep.game, rep.code, { ...range, dataType: type });
    done++;
  }
  tell('Done');
  return data;
}

// ---------- the log ----------
// Totals per actor id from one table answer: {"data": {"entries": [{id, total, pets?}]}} (also without "data", or as text).
export function tableTotals(raw, rep) {
  let o = raw;
  if (typeof o === 'string') { try { o = JSON.parse(o); } catch { o = null; } }
  const d = isObj(o) && isObj(o.data) ? o.data : o;
  const out = new Map();
  if (!isObj(d)) return out;
  const entries = arr(d.entries);
  const listed = new Set();
  for (const e of entries) for (const p of arr(isObj(e) && e.pets)) if (isObj(p) && num(p.id) !== null) listed.add(p.id);
  for (const e of entries) {
    if (!isObj(e) || num(e.id) === null || num(e.total) === null) continue;
    let id = e.id;
    const a = rep.actors.get(id);
    // a demon listed on its own (not inside its owner's line): its owner's
    if (a && a.petOwner != null && rep.actors.has(a.petOwner)) { if (listed.has(id)) continue; id = a.petOwner; }
    out.set(id, (out.get(id) || 0) + e.total);
  }
  return out;
}

const sec = (ms) => Math.round(ms / 1000);

// The attempt an event belongs to (by its time, and by its fight number when it has one).
function attemptOf(fights, e) {
  const t = e.timestamp;
  return fights.findIndex((f) => t >= f.start - 1000 && t <= f.end + 1000 && (num(e.fight) === null || e.fight === f.reportFight));
}

export function buildLog(rep, data) {
  const { players, realm } = playersOf(rep);
  const base = num(rep.startTime) ?? 0;
  const unix = (ms) => Math.round((base + ms) / 1000);
  const fights = bossFights(rep);
  const all = [...rep.fights].sort((a, b) => a.start - b.start);
  const whoOf = (id) => {               // a player, or the owner of a demon
    if (id === null) return null;
    if (players.has(id)) return id;
    const a = rep.actors.get(id);
    return a && a.petOwner != null && players.has(a.petOwner) ? a.petOwner : null;
  };
  const inFight = (f) => f.players.filter((id) => players.has(id));

  // counts per attempt: deaths, interrupts, dispels
  const per = fights.map(() => ({ died: new Map(), i: new Map(), di: new Map() }));
  for (const e of arr(data && data.deaths)) {
    if (!validEvent(e) || e.type !== 'death') continue;
    const who = players.has(targetOf(e)) ? targetOf(e) : null, k = attemptOf(fights, e);
    if (who === null || k < 0) continue;
    const list = per[k].died.get(who) || [];
    list.push(e.timestamp - fights[k].start);
    per[k].died.set(who, list);
  }
  for (const [key, type] of [['interrupts', 'i'], ['dispels', 'di']]) {
    for (const e of arr(data && data[key])) {
      if (!validEvent(e) || !(type === 'i' ? e.type === 'interrupt' : e.type === 'dispel')) continue;
      const who = whoOf(sourceOf(e)), k = attemptOf(fights, e);
      if (who === null || k < 0) continue;
      per[k][type].set(who, (per[k][type].get(who) || 0) + 1);
    }
  }

  // bosses and their attempts
  const bosses = [], byId = new Map(), reps = [];
  let kills = 0;
  fights.forEach((f, k) => {
    let b = byId.get(f.encounterID);
    if (!b) { b = { name: f.name, id: f.encounterID, pulls: 0, wipes: 0, tries: [], reps: [] }; byId.set(f.encounterID, b); bosses.push(b); }
    b.pulls++;
    b.tries.push(f.kill ? { s: unix(f.start), e: unix(f.end), k: true } : { s: unix(f.start), e: unix(f.end) });
    if (f.kill) { b.killed = unix(f.end); b.dur = Math.max(1, sec(f.end - f.start)); kills++; } else b.wipes++;

    const tab = (data && data.tables && data.tables[f.uid]) || {};
    const d = tableTotals(tab.d, rep), h = tableTotals(tab.h, rep), t = tableTotals(tab.t, rep);
    const ids = new Set(inFight(f));
    for (const m of [d, h, t, per[k].i, per[k].di, per[k].died]) for (const id of m.keys()) if (players.has(id)) ids.add(id);
    const list = {};
    let first = null;
    for (const id of ids) {
      const pl = players.get(id), p = list[pl.name] || (list[pl.name] = pl.c ? { c: pl.c } : {});
      const add = (key, v) => { if (v > 0) p[key] = (p[key] || 0) + Math.round(v); };
      add('d', d.get(id) || 0); add('h', h.get(id) || 0); add('dt', t.get(id) || 0);
      add('i', per[k].i.get(id) || 0); add('di', per[k].di.get(id) || 0);
      const died = per[k].died.get(id);
      if (died && died.length) {
        add('x', died.length);
        const at = Math.min(...died);
        const s = Math.max(0, sec(at));
        if (p.dt2 === undefined || s < p.dt2) p.dt2 = s;
        if (!first || at < first.at) first = { name: pl.name, at };
      }
    }
    const r = { boss: f.name, id: f.encounterID, dur: Math.max(1, sec(f.end - f.start)), t: unix(f.end), kill: !!f.kill, players: list };
    if (first) r.first = { name: first.name, t: Math.max(0, sec(first.at)) };
    reps.push(r);
    b.reps.push(reps.length);
  });

  // attendance: every player of every fight (trash too). Minutes = from the first fight to the last one, counted in
  // stretches: a stretch ends at the player's last fight before a fight they were not in (left the raid, came back).
  const att = {};
  for (const [id, pl] of players) {
    let j = null, l = null, from = null, last = null, ms = 0, k = 0;
    for (const f of all) {
      if (!f.players.length) continue;                    // a fight without a player list says nothing
      if (f.players.includes(id)) {
        if (j === null) j = f.start;
        l = f.end;
        if (from === null) from = f.start;
        last = f.end;
        if (f.encounterID > 0 && f.kill) k++;
      } else if (from !== null) { ms += last - from; from = null; }
    }
    if (from !== null) ms += last - from;
    if (j === null) continue;
    const a = att[pl.name];
    if (a) {                                              // the same name twice: one player
      a.j = Math.min(a.j, unix(j)); a.l = Math.max(a.l, unix(l)); a.m += Math.round(ms / 60000); a.k = Math.max(a.k, k);
    } else att[pl.name] = Object.assign(pl.c ? { c: pl.c } : {}, { j: unix(j), l: unix(l), m: Math.round(ms / 60000), k });
  }

  const ends = all.map((f) => f.end);
  const started = Math.round(base / 1000);
  const stopped = Math.max(num(rep.endTime) !== null ? Math.round(rep.endTime / 1000) : started, ends.length ? unix(Math.max(...ends)) : started);
  const log = { by: BY, wcl: rep.code, started, stopped, bosses, reps, loot: [], att, kills };
  if (rep.zone && rep.zone.name) log.zone = rep.zone.name;
  else { const z = all.find((f) => f.encounterID > 0); if (z && z.parentName) log.zone = z.parentName; }

  const names = Object.keys(att);
  const notes = {
    players: names.length, attempts: fights.length, kills, bosses: bosses.length, realm,
    firstOnly: names.filter((n) => !n.includes(' ')).sort(),
    noNumbers: fights.filter((f) => !(data && data.tables && data.tables[f.uid])).length,
  };
  return { log, notes };
}

// ---------- the code: XNRT's X.Ser, check and base64 ----------
// n<number>;  s<length in bytes>:<bytes>  T / F  t<key value ...>e   (lists: keys 1..n)
function put(out, v, depth) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) v = 0;
    if (Number.isInteger(v) && v > -1e15 && v < 1e15) out.push('n' + (Object.is(v, -0) ? 0 : v) + ';');
    else out.push('n' + v.toFixed(6).replace(/0+$/, '').replace(/\.$/, '') + ';');
  } else if (typeof v === 'string') {
    out.push('s' + utf8(v).length + ':' + v);
  } else if (typeof v === 'boolean') {
    out.push(v ? 'T' : 'F');
  } else if (isObj(v)) {
    if (depth > 20) throw new Error('table too deep');
    out.push('t');
    if (Array.isArray(v)) v.forEach((x, i) => { if (x !== undefined && x !== null) { put(out, i + 1, depth + 1); put(out, x, depth + 1); } });
    else for (const k of Object.keys(v)) { if (v[k] !== undefined && v[k] !== null && typeof v[k] !== 'function') { put(out, k, depth + 1); put(out, v[k], depth + 1); } }
    out.push('e');
  } else out.push('F');
}
const utf8 = (s) => new TextEncoder().encode(s);
export function serialize(v) { const out = []; put(out, v, 0); return out.join(''); }

export function check(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) sum = (sum * 31 + bytes[i]) % 16777213;
  return sum;
}
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    const n = a * 65536 + (b ?? 0) * 256 + (c ?? 0);
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (b === undefined ? '=' : B64[(n >> 6) & 63]) + (c === undefined ? '=' : B64[n & 63]);
  }
  return s;
}

// The same wrapper as X.ExportLogCode: {v = 3, log = log}
export function logCode(log) {
  const body = utf8(serialize({ v: 3, log }));
  return 'XNRTLOG1:' + check(body) + ':' + b64(body);
}

export function makeXnrtCode(rep, data) {
  const { log, notes } = buildLog(rep, data);
  const code = logCode(log);
  return { code, log, notes, size: code.length };
}
