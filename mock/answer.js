// Stand-in for the Warcraft Logs API (v2, GraphQL): answers requests from a data set held in memory.
// Pure ES module, works in the browser and in node (no node modules). Used by the page's example (mock/sample.js) and by
// the tests (tools/mock-wcl.mjs).
//
// makeAnswer(sets, opt) -> fetchFn(url, init) -> Promise<Response>
//   sets: { code: { game, report, gameVersion, events } }
//     report = the raw report object (code, title, startTime, fights, masterData, ...), events = raw API events sorted by time.
//   opt: { auraHolder: sourceID of aura lists is the carrier, looseAuras: debuff lists ignore sourceID, refuseFilter: an error for every filterExpression, stuck: the continuation never moves, pageSize: max events in a page (2000), emptyPages: answer some pages empty with a continuation,
//          petsInPlayer: a player's events also hold his pets' events (default true), delay: ms, points: rate points used so far,
//          fail: (info) -> null | {status, body, html, throw, errors, data}, strict: check fields and arguments }
// Every request is kept in fetchFn.calls; everything the real API would refuse in fetchFn.problems.

// ---------- the part of the schema a report page can ask for ----------
const S = (o) => o;
const T = {
  Query: { rateLimitData: S({ type: 'RateLimitData' }), reportData: S({ type: 'ReportData' }), userData: S({ type: 'UserData' }) },
  RateLimitData: { limitPerHour: 0, pointsSpentThisHour: 0, pointsResetIn: 0 },
  UserData: { currentUser: S({ type: 'User' }) },
  User: { id: 0, name: 0, avatar: 0, battleTag: 0 },
  ReportData: { report: S({ type: 'Report', args: { code: 'String', allowUnlisted: 'Boolean' } }) },
  Report: {
    code: 0, title: 0, startTime: 0, endTime: 0, revision: 0, segments: 0, exportedSegments: 0, visibility: 0,
    zone: S({ type: 'Zone' }), region: S({ type: 'Region' }), owner: S({ type: 'User' }), guild: S({ type: 'Guild' }),
    archiveStatus: S({ type: 'ReportArchiveStatus' }),
    masterData: S({ type: 'ReportMasterData', args: { translate: 'Boolean' } }),
    fights: S({ type: 'ReportFight', args: { difficulty: 'Int', encounterID: 'Int', fightIDs: '[Int]', killType: 'KillType', translate: 'Boolean' } }),
    table: S({ args: {
      abilityID: 'Float', dataType: 'TableDataType', death: 'Int', difficulty: 'Int', encounterID: 'Int', endTime: 'Float', fightIDs: '[Int]',
      filterExpression: 'String', hostilityType: 'HostilityType', killType: 'KillType', sourceID: 'Int', startTime: 'Float', targetID: 'Int',
      translate: 'Boolean', viewBy: 'ViewType', viewOptions: 'Int', wipeCutoff: 'Int' } }),
    playerDetails: S({ args: { difficulty: 'Int', encounterID: 'Int', endTime: 'Float', fightIDs: '[Int]', killType: 'KillType', startTime: 'Float', translate: 'Boolean', includeCombatantInfo: 'Boolean' } }),
    events: S({ type: 'ReportEventPaginator', args: {
      abilityID: 'Float', dataType: 'EventDataType', death: 'Int', difficulty: 'Int', encounterID: 'Int', endTime: 'Float',
      fightIDs: '[Int]', filterExpression: 'String', hostilityType: 'HostilityType', includeResources: 'Boolean',
      killType: 'KillType', limit: 'Int', sourceAurasAbsent: 'String', sourceAurasPresent: 'String', sourceClass: 'String',
      sourceID: 'Int', sourceInstanceID: 'Int', startTime: 'Float', targetAurasAbsent: 'String', targetAurasPresent: 'String',
      targetClass: 'String', targetID: 'Int', targetInstanceID: 'Int', translate: 'Boolean', useAbilityIDs: 'Boolean',
      useActorIDs: 'Boolean', viewOptions: 'Int', wipeCutoff: 'Int' } }),
  },
  ReportEventPaginator: { data: 0, nextPageTimestamp: 0 },
  Zone: { id: 0, name: 0, frozen: 0, difficulties: S({ type: 'Difficulty' }), expansion: S({ type: 'Expansion' }) },
  Difficulty: { id: 0, name: 0, sizes: 0 }, Expansion: { id: 0, name: 0 },
  Region: { id: 0, name: 0, slug: 0, compactName: 0 }, Guild: { id: 0, name: 0 },
  ReportArchiveStatus: { isArchived: 0, isAccessible: 0, archiveDate: 0 },
  ReportMasterData: { logVersion: 0, gameVersion: 0, lang: 0, abilities: S({ type: 'ReportAbility' }),
    actors: S({ type: 'ReportActor', args: { type: 'String', subType: 'String' } }) },
  ReportAbility: { gameID: 0, icon: 0, name: 0, type: 0 },
  ReportActor: { gameID: 0, icon: 0, id: 0, name: 0, petOwner: 0, server: 0, subType: 0, type: 0 },
  ReportFight: {
    id: 0, name: 0, encounterID: 0, originalEncounterID: 0, kill: 0, startTime: 0, endTime: 0, size: 0, difficulty: 0,
    averageItemLevel: 0, bossPercentage: 0, fightPercentage: 0, completeRaid: 0, inProgress: 0, lastPhase: 0,
    lastPhaseAsAbsoluteIndex: 0, lastPhaseIsIntermission: 0, hardModeLevel: 0, layer: 0, keystoneLevel: 0, keystoneAffixes: 0,
    keystoneBonus: 0, keystoneTime: 0, rating: 0, wipeCalledTime: 0, friendlyPlayers: 0, enemyPlayers: 0,
    boundingBox: S({ type: 'ReportMapBoundingBox' }), maps: S({ type: 'ReportMap' }), gameZone: S({ type: 'GameZone' }),
    phaseTransitions: S({ type: 'PhaseTransition' }), talentImportCode: S({ args: { actorID: 'Int' } }),
    enemyNPCs: S({ type: 'ReportFightNPC' }), enemyPets: S({ type: 'ReportFightNPC' }),
    friendlyNPCs: S({ type: 'ReportFightNPC' }), friendlyPets: S({ type: 'ReportFightNPC' }),
    dungeonPulls: S({ type: 'ReportDungeonPull' }),
  },
  ReportFightNPC: { gameID: 0, id: 0, instanceCount: 0, groupCount: 0, petOwner: 0 },
  ReportDungeonPull: { id: 0, name: 0, encounterID: 0, kill: 0, startTime: 0, endTime: 0, x: 0, y: 0,
    boundingBox: S({ type: 'ReportMapBoundingBox' }), maps: S({ type: 'ReportMap' }), enemyNPCs: S({ type: 'ReportDungeonPullNPC' }) },
  ReportDungeonPullNPC: { gameID: 0, id: 0, minimumInstanceID: 0, maximumInstanceID: 0, minimumInstanceGroupID: 0, maximumInstanceGroupID: 0 },
  ReportMapBoundingBox: { minX: 0, maxX: 0, minY: 0, maxY: 0 }, ReportMap: { id: 0 }, GameZone: { id: 0, name: 0 },
  PhaseTransition: { id: 0, startTime: 0 },
};
const ENUMS = {
  EventDataType: ['All', 'Buffs', 'Casts', 'CombatantInfo', 'DamageDone', 'DamageTaken', 'Deaths', 'Debuffs', 'Dispels', 'Healing', 'Interrupts', 'Resources', 'Summons', 'Threat'],
  HostilityType: ['Friendlies', 'Enemies'],
  KillType: ['All', 'Encounters', 'Kills', 'Trash', 'Wipes'],
  TableDataType: ['Summary', 'Buffs', 'Casts', 'DamageDone', 'DamageTaken', 'Deaths', 'Debuffs', 'Dispels', 'Healing', 'Interrupts', 'Resources', 'Summons', 'Survivability', 'Threat'],
  ViewType: ['Default', 'Ability', 'Source', 'Target'],
};

// ---------- a small GraphQL reader: one query operation, aliases, arguments, variables, fragments, @include / @skip ----------
function lex(src) {
  const out = [], re = /\s+|,|#[^\n]*|("""[\s\S]*?"""|"(?:\\.|[^"\\])*")|(\.\.\.|[!$():=@[\]{}|&])|([_A-Za-z]\w*)|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;
  let m;
  while (re.lastIndex < src.length) {
    const at = re.lastIndex; m = re.exec(src);
    if (!m) throw new Error('Syntax Error: Cannot parse the unexpected character ' + JSON.stringify(src[at]) + '.');
    if (m[1]) out.push({ k: 'str', v: m[1].startsWith('"""') ? m[1].slice(3, -3) : JSON.parse(m[1]) });
    else if (m[2]) out.push({ k: m[2], v: m[2] });
    else if (m[3]) out.push({ k: 'name', v: m[3] });
    else if (m[4] != null) out.push({ k: 'num', v: Number(m[4]), raw: m[4] });
  }
  out.push({ k: 'end' });
  return out;
}
export function parseQuery(src) {
  const a = lex(String(src)); let i = 0;
  const is = (k, v) => a[i].k === k && (v == null || a[i].v === v);
  const eat = (k, v) => { if (!is(k, v)) throw new Error('Syntax Error: Expected ' + (v || k) + ', found ' + (a[i].v == null ? '<EOF>' : a[i].v) + '.'); return a[i++]; };
  const value = () => {
    if (is('$')) { i++; return { var: eat('name').v }; }
    if (is('str')) return { v: a[i++].v };
    if (is('num')) { const t = a[i++]; return { v: t.v, num: /^-?\d+$/.test(t.raw) ? 'Int' : 'Float' }; }
    if (is('[')) { i++; const l = []; while (!is(']')) l.push(value()); i++; return { list: l }; }
    if (is('{')) { i++; const o = {}; while (!is('}')) { const k = eat('name').v; eat(':'); o[k] = value(); } i++; return { obj: o }; }
    const n = eat('name').v;
    if (n === 'true' || n === 'false') return { v: n === 'true' };
    if (n === 'null') return { v: null };
    return { v: n, enum: true };
  };
  const args = () => { const o = {}; if (!is('(')) return o; i++; while (!is(')')) { const k = eat('name').v; eat(':'); o[k] = value(); } i++; return o; };
  const dirs = () => { const l = []; while (is('@')) { i++; l.push({ name: eat('name').v, args: args() }); } return l; };
  const typeRef = () => { let s; if (is('[')) { i++; s = '[' + typeRef() + ']'; eat(']'); } else s = eat('name').v; if (is('!')) { i++; s += '!'; } return s; };
  const sel = () => {
    eat('{'); const l = [];
    while (!is('}')) {
      if (is('...')) {
        i++;
        if (is('name') && a[i].v !== 'on') l.push({ spread: eat('name').v, dirs: dirs() });
        else { if (is('name', 'on')) { i++; eat('name'); } const d = dirs(); l.push({ inline: sel(), dirs: d }); }
        continue;
      }
      let name = eat('name').v, alias = name;
      if (is(':')) { i++; name = eat('name').v; }
      const f = { name, alias, args: args(), dirs: dirs(), sel: null };
      if (is('{')) f.sel = sel();
      l.push(f);
    }
    i++; return l;
  };
  const doc = { ops: [], frags: {} };
  while (!is('end')) {
    if (is('{')) { doc.ops.push({ kind: 'query', vars: {}, sel: sel() }); continue; }
    const kind = eat('name').v;
    if (kind === 'fragment') { const n = eat('name').v; eat('name', 'on'); eat('name'); dirs(); doc.frags[n] = sel(); continue; }
    if (kind !== 'query') throw new Error('Schema is not configured for ' + kind + 's.');
    const op = { kind, name: is('name') ? a[i++].v : '', vars: {} };
    if (is('(')) {
      i++;
      while (!is(')')) { eat('$'); const n = eat('name').v; eat(':'); const t = typeRef(); let d; if (is('=')) { i++; d = value(); } op.vars[n] = { type: t, def: d }; }
      i++;
    }
    dirs(); op.sel = sel(); doc.ops.push(op);
  }
  if (!doc.ops.length) throw new Error('Must provide an operation.');
  return doc;
}

const bare = (t) => t.replace(/!/g, '');
function fits(value, type) {
  const t = bare(type);
  if (value === null || value === undefined) return !/!$/.test(type);
  if (t[0] === '[') { const inner = t.slice(1, -1); return Array.isArray(value) ? value.every((x) => fits(x, inner)) : fits(value, inner); }
  if (t === 'Int') return Number.isInteger(value) && Math.abs(value) <= 2147483647;
  if (t === 'Float') return typeof value === 'number' && isFinite(value);
  if (t === 'Boolean') return typeof value === 'boolean';
  if (t === 'String' || t === 'ID') return typeof value === 'string';
  if (ENUMS[t]) return ENUMS[t].includes(value);
  return false;
}
// A variable of type X may be used where Y is asked: same type (Int also fits Float), non-null fits null.
function varFits(vt, at, hasDef) {
  if (/!$/.test(at) && !/!$/.test(vt) && !hasDef) return false;
  const v = bare(vt), w = bare(at);
  return v === w || '[' + v + ']' === w;
}

class Refused extends Error {}

// ---------- events ----------
const KINDS = {
  Casts: ['cast', 'begincast'],
  DamageDone: ['damage', 'absorbed'], DamageTaken: ['damage'],
  Debuffs: ['applydebuff', 'refreshdebuff', 'removedebuff', 'applydebuffstack', 'removedebuffstack'],
  Buffs: ['applybuff', 'refreshbuff', 'removebuff', 'applybuffstack', 'removebuffstack'],
  Deaths: ['death'], CombatantInfo: ['combatantinfo'], Summons: ['summon', 'create'], Resources: ['resourcechange', 'energize'],
  Healing: ['heal'], Dispels: ['dispel'], Interrupts: ['interrupt'], Threat: [],
};

function friendlyIds(rep) {
  const set = new Set(), players = new Set();
  for (const a of rep.masterData.actors) if (a.type === 'Player') { set.add(a.id); players.add(a.id); }
  for (const a of rep.masterData.actors) if (a.type === 'Pet' && (a.petOwner == null || players.has(a.petOwner))) set.add(a.id);
  return set;
}
// Only what a log page needs of the filter language: type = "x", type in ("x","y"), source.id = n, target.id = n,
// source.owner.id = n, ability.id in (...), and / or / brackets. Anything else is refused, so nobody relies on it silently.
export function compileFilter(expr) {
  const toks = String(expr).match(/"[^"]*"|'[^']*'|<=|>=|!=|[()=,<>]|[\w.]+|\S/g) || []; let i = 0;
  const bad = () => { throw new Refused('mock: filter expression not supported: ' + expr); };
  const lit = () => { const t = toks[i++]; if (t == null) bad(); if (/^["']/.test(t)) return t.slice(1, -1); if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t); return bad(); };
  const field = { type: (e) => e.type, 'source.id': (e) => e.sourceID, 'target.id': (e) => e.targetID, 'ability.id': (e) => e.abilityGameID };
  const or = () => { let l = and(); while (/^or$/i.test(toks[i] || '')) { i++; const r = and(), p = l; l = (e, c) => p(e, c) || r(e, c); } return l; };
  const and = () => { let l = one(); while (/^and$/i.test(toks[i] || '')) { i++; const r = one(), p = l; l = (e, c) => p(e, c) && r(e, c); } return l; };
  const one = () => {
    if (toks[i] === '(') { i++; const f = or(); if (toks[i++] !== ')') bad(); return f; }
    if (/^not$/i.test(toks[i] || '')) { i++; const f = one(); return (e, c) => !f(e, c); }
    const name = String(toks[i++] || '').toLowerCase();
    let get = field[name];
    if (name === 'source.owner.id' || name === 'source.owner') get = (e, c) => { const a = c.actors.get(e.sourceID); return a && a.petOwner; };
    else if (name === 'source.name') get = (e, c) => { const a = c.actors.get(e.sourceID); return a && a.name; };
    else if (name === 'target.name') get = (e, c) => { const a = c.actors.get(e.targetID); return a && a.name; };
    else if (name === 'source.owner.name') get = (e, c) => { const a = c.actors.get(e.sourceID), o = a && c.actors.get(a.petOwner); return o && o.name; };
    if (!get) bad();
    const op = toks[i++];
    if (op === '=') { const v = lit(); return (e, c) => String(get(e, c)).toLowerCase() === String(v).toLowerCase(); }
    if (op === '!=') { const v = lit(); return (e, c) => String(get(e, c)).toLowerCase() !== String(v).toLowerCase(); }
    if (/^in$/i.test(op || '')) {
      if (toks[i++] !== '(') bad();
      const vals = [String(lit()).toLowerCase()]; while (toks[i] === ',') { i++; vals.push(String(lit()).toLowerCase()); }
      if (toks[i++] !== ')') bad();
      return (e, c) => vals.includes(String(get(e, c)).toLowerCase());
    }
    return bad();
  };
  const f = or(); if (i < toks.length) bad();
  return f;
}

function answerEvents(set, args, opt, st) {
  const rep = set.report, ctx = set._ctx || (set._ctx = { friendly: friendlyIds(rep), actors: new Map(rep.masterData.actors.map((a) => [a.id, a])) });
  const type = args.dataType || 'All', side = args.hostilityType || 'Friendlies';
  const from = args.startTime != null ? args.startTime : args.fightIDs ? 0 : null, to = args.endTime != null ? args.endTime : args.fightIDs ? Infinity : null;
  if (from == null || to == null) throw new Refused('You must either specify a start and end time or fight IDs to view events.');   // the real API answers with nothing
  const limit = Math.max(100, Math.min(10000, args.limit == null ? 300 : args.limit));
  const page = Math.min(limit, opt.pageSize || 2000);
  const kinds = type === 'All' ? null : KINDS[type];
  const fights = args.fightIDs ? new Set([].concat(args.fightIDs)) : null;
  const filter = args.filterExpression ? compileFilter(args.filterExpression) : null;
  const src = args.sourceID, owned = (id) => { const a = ctx.actors.get(id); return !!a && a.type === 'Pet' && a.petOwner === src; };
  const keep = (e) => {
    if (!e || e.timestamp < from || e.timestamp > to) return false;
    if (fights && !fights.has(e.fight)) return false;
    if (kinds && !kinds.includes(e.type) && !(e.odd && (e.odd === true || e.odd === type))) return false;
    if (e.type !== 'combatantinfo' && type !== 'All' && !e.odd) {
      // Debuffs: whose debuffs — hostility is the side that carries them; everything else: the side that acts
      const who = type === 'Debuffs' || type === 'Buffs' || type === 'DamageTaken' || type === 'Deaths' ? e.targetID : e.sourceID;
      const friend = ctx.friendly.has(who);
      if ((side === 'Friendlies') !== friend) return false;
    }
    // not certain of the real API: with auraHolder the source of an aura list is the one who carries it
    if (opt.looseAuras && type === 'Debuffs') return true;
    if (opt.auraHolder && (type === 'Debuffs' || type === 'Buffs')) return src == null || e.targetID === src ? (args.targetID == null || e.targetID === args.targetID) && (!filter || filter(e, ctx)) : false;
    if (src != null && e.sourceID !== src && !(opt.petsInPlayer && owned(e.sourceID)) && !(type === 'Deaths' && e.targetID === src) && !e.odd) return false;
    if (args.sourceInstanceID != null && (e.sourceInstance || 1) !== args.sourceInstanceID) return false;
    if (args.targetID != null && e.targetID !== args.targetID && !e.odd) return false;
    if (args.targetInstanceID != null && (e.targetInstance || 1) !== args.targetInstanceID) return false;
    if (args.abilityID != null && e.abilityGameID !== args.abilityID) return false;
    if (filter && !filter(e, ctx)) return false;
    return true;
  };
  const list = set.events;
  // now and then: an empty page that only says where to go on (the real API does that on long stretches)
  if (opt.emptyPages) {
    st.events = (st.events || 0) + 1;
    const key = type + from;
    if (st.events % 3 === 0 && !st.empty.has(key)) { st.empty.add(key); const e = list.find(keep); if (e && e.timestamp > from) return { data: [], nextPageTimestamp: e.timestamp }; }
  }
  if (opt.stuck) return { data: list.filter(keep).slice(0, 3).map((e) => out(e, args)), nextPageTimestamp: from };
  let lo = 0, hi = list.length;                           // first event at or after `from`
  while (lo < hi) { const m = (lo + hi) >> 1; const ts = list[m] ? list[m].timestamp : -Infinity; if (ts < from) lo = m + 1; else hi = m; }
  if (set.oddOrder) lo = 0;
  const data = [];
  let next = null;
  for (let i = lo; i < list.length; i++) {
    const e = list[i];
    if (e && e.timestamp > to) { if (set.oddOrder) continue; break; }
    if (!keep(e)) continue;
    if (data.length >= page && e.timestamp !== data[data.length - 1].timestamp) { next = e.timestamp; break; }   // a group of one timestamp stays together
    data.push(e);
  }
  return { data: data.map((e) => out(e, args)), nextPageTimestamp: next };
}
// A table of one kind (only DamageDone, Healing and DamageTaken): {data: {entries: [{name, id, guid, type, icon, total, pets?}], totalTime}}.
// Damage done and healing per player with the demons' part inside (and listed under pets), damage taken per player hit.
// The shape is the one Warcraft Logs is believed to send; not yet compared with a real answer.
function answerTable(set, args) {
  const rep = set.report, ctx = set._ctx || (set._ctx = { friendly: friendlyIds(rep), actors: new Map(rep.masterData.actors.map((a) => [a.id, a])) });
  const type = args.dataType || 'Summary';
  if (!['DamageDone', 'Healing', 'DamageTaken'].includes(type)) throw new Refused('mock: table ' + type + ' not supported');
  const from = args.startTime != null ? args.startTime : 0, to = args.endTime != null ? args.endTime : Infinity;
  const fights = args.fightIDs ? new Set([].concat(args.fightIDs)) : null;
  const owner = (id) => { const a = ctx.actors.get(id); return a && a.type === 'Pet' && a.petOwner != null ? a.petOwner : id; };
  const rows = new Map(), pets = new Map();
  for (const e of set.events) {
    if (!e || e.timestamp < from || e.timestamp > to || (fights && !fights.has(e.fight))) continue;
    let who, amount;
    if (type === 'Healing') { if (e.type !== 'heal' || !ctx.friendly.has(e.sourceID)) continue; who = e.sourceID; amount = e.amount || 0; }
    else if (type === 'DamageDone') { if (e.type !== 'damage' || !ctx.friendly.has(e.sourceID) || ctx.friendly.has(e.targetID)) continue; who = e.sourceID; amount = (e.amount || 0) + (e.absorbed || 0); }
    else { if (e.type !== 'damage' || !ctx.friendly.has(e.targetID)) continue; who = e.targetID; amount = (e.amount || 0) + (e.absorbed || 0); }
    const top = type === 'DamageTaken' ? who : owner(who);
    rows.set(top, (rows.get(top) || 0) + amount);
    if (top !== who) { const m = pets.get(top) || new Map(); m.set(who, (m.get(who) || 0) + amount); pets.set(top, m); }
  }
  const entry = (id, total) => { const a = ctx.actors.get(id) || {}; return { name: a.name, id, guid: a.gameID || id, type: a.subType || a.type, icon: a.icon || '', total }; };
  const entries = [...rows].map(([id, total]) => {
    const o = entry(id, total);
    if (pets.has(id)) o.pets = [...pets.get(id)].map(([p, t]) => entry(p, t));
    return o;
  }).sort((a, b) => b.total - a.total);
  return { data: { entries, totalTime: Number.isFinite(to) ? to - from : 0 } };
}
const RESOURCES = ['classResources', 'resourceActor', 'hitPoints', 'maxHitPoints', 'spellPower', 'attackPower', 'armor', 'x', 'y', 'facing', 'mapID', 'itemLevel'];
function out(e, args) {
  if (!e || typeof e !== 'object') return e;
  const o = Object.assign({}, e);
  delete o.odd;
  if (!args.includeResources) for (const k of RESOURCES) delete o[k];
  else if (Array.isArray(o.classResources)) o.classResources = o.classResources.map((r) => Object.assign({}, r));
  return o;
}

// ---------- the fetch function ----------
function reply(status, body, headers) {
  return new Response(body, { status, headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}) });
}

export function makeAnswer(sets, opt = {}) {
  opt = Object.assign({ petsInPlayer: true }, opt);
  const st = { empty: new Set(), spent: opt.points || 12.5, n: 0 };
  const calls = [], problems = [];
  const strict = opt.strict !== false;

  function select(typeName, obj, sel, vars, defs, frags, path) {
    const res = {};
    for (const f of sel) {
      let skip = false;
      for (const d of f.dirs || []) { const v = read(d.args.if, vars); if ((d.name === 'include' && !v) || (d.name === 'skip' && v)) skip = true; }
      if (skip) continue;
      if (f.spread) { if (!frags[f.spread]) throw new Refused('Unknown fragment "' + f.spread + '".'); Object.assign(res, select(typeName, obj, frags[f.spread], vars, defs, frags, path)); continue; }
      if (f.inline) { Object.assign(res, select(typeName, obj, f.inline, vars, defs, frags, path)); continue; }
      if (f.name === '__typename') { res[f.alias] = typeName; continue; }
      const def = T[typeName] && Object.prototype.hasOwnProperty.call(T[typeName], f.name) ? T[typeName][f.name] : undefined;
      if (def === undefined) throw new Refused('Cannot query field "' + f.name + '" on type "' + typeName + '".');
      if (def && def.type && !f.sel) throw new Refused('Field "' + f.name + '" of type "' + def.type + '" must have a selection of subfields.');
      if ((!def || !def.type) && f.sel) throw new Refused('Field "' + f.name + '" must not have a selection since it has no subfields.');
      const args = {}, known = (def && def.args) || {};
      for (const k of Object.keys(f.args)) {
        if (!known[k]) throw new Refused('Unknown argument "' + k + '" on field "' + typeName + '.' + f.name + '".');
        const a = f.args[k];
        if (a.var) {
          if (!defs[a.var]) throw new Refused('Variable "$' + a.var + '" is not defined.');
          if (strict && !varFits(defs[a.var].type, known[k], defs[a.var].def)) throw new Refused('Variable "$' + a.var + '" of type "' + defs[a.var].type + '" used in position expecting type "' + known[k] + '".');
        } else if (a.enum ? !ENUMS[bare(known[k])] : ENUMS[bare(known[k])] && typeof a.v === 'string') throw new Refused('Argument "' + k + '": enum or string mixed up.');
        const v = read(a, vars);
        if (v !== undefined && !fits(v, known[k])) throw new Refused('Argument "' + k + '" got invalid value ' + JSON.stringify(v) + ', expected type "' + known[k] + '".');
        if (v !== undefined && v !== null) args[k] = v;
      }
      res[f.alias] = field(typeName, f, obj, args, vars, defs, frags, def, path.concat(f.alias));
    }
    return res;
  }
  function field(typeName, f, obj, args, vars, defs, frags, def, path) {
    let v;
    if (typeName === 'Query') {
      v = f.name === 'rateLimitData' ? { limitPerHour: opt.limit || 3600, pointsSpentThisHour: st.spent, pointsResetIn: 1800 }
        : f.name === 'userData' ? { currentUser: { id: 1, name: 'ExampleUser' } } : {};
    } else if (typeName === 'ReportData') {
      const set = Object.prototype.hasOwnProperty.call(sets, args.code || '') ? sets[args.code] : null;
      if (!set) { st.errors.push({ message: 'This report does not exist.', locations: [{ line: 1, column: 1 }], path }); return null; }
      v = set.report; Object.defineProperty(v, '__set', { value: set, enumerable: false, configurable: true });
    } else if (typeName === 'Report' && f.name === 'events') {
      if (obj.archiveStatus && obj.archiveStatus.isArchived && !obj.archiveStatus.isAccessible) { st.errors.push({ message: 'This report has been archived. You must have a subscription to view it.', path }); return null; }
      if (opt.refuseFilter && args.filterExpression) { st.errors.push({ message: 'Invalid filter expression.', path }); return null; }
      v = answerEvents(obj.__set, args, opt, st);
    } else if (typeName === 'Report' && f.name === 'table') {
      if (obj.archiveStatus && obj.archiveStatus.isArchived && !obj.archiveStatus.isAccessible) { st.errors.push({ message: 'This report has been archived. You must have a subscription to view it.', path }); return null; }
      v = answerTable(obj.__set, args);
    } else if (typeName === 'Report' && f.name === 'fights') {
      v = obj.fights;
      if (v && args.fightIDs) v = v.filter((x) => args.fightIDs.includes(x.id));
      if (v && args.killType === 'Encounters') v = v.filter((x) => x.encounterID > 0 || x.dungeonPulls);
      if (v && args.killType === 'Kills') v = v.filter((x) => x.kill);
      if (v && args.killType === 'Wipes') v = v.filter((x) => x.encounterID > 0 && !x.kill);
      if (v && args.killType === 'Trash') v = v.filter((x) => !x.encounterID);
    } else if (typeName === 'ReportMasterData' && f.name === 'actors') {
      v = obj.actors.filter((a) => a == null || ((!args.type || a.type === args.type) && (!args.subType || a.subType === args.subType)));
    } else v = obj == null ? null : Object.prototype.hasOwnProperty.call(obj, f.name) ? obj[f.name] : null;
    if (!f.sel || v == null) return v === undefined ? null : v;
    if (Array.isArray(v)) return v.map((x) => x == null ? null : select(def.type, x, f.sel, vars, defs, frags, path));
    if (def.type === 'Report') return select(def.type, v, f.sel, vars, defs, frags, path);
    return select(def.type, v, f.sel, vars, defs, frags, path);
  }
  function read(a, vars) {
    if (!a) return undefined;
    if (a.var) return vars[a.var];
    if (a.list) return a.list.map((x) => read(x, vars));
    if (a.obj) { const o = {}; for (const k of Object.keys(a.obj)) o[k] = read(a.obj[k], vars); return o; }
    return a.v;
  }

  const fetchFn = async (url, init = {}) => {
    const u = new URL(String(url && url.url ? url.url : url));
    const no = (m) => problems.push(m);
    if (init.signal && init.signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    if (opt.delay) await new Promise((r) => setTimeout(r, opt.delay));
    if (u.protocol !== 'https:' || !/^[a-z]+\.warcraftlogs\.com$/.test(u.hostname) || u.port) no('request to ' + u.origin);
    if (/token|key|secret/i.test(u.search)) no('something secret in the address');
    if (!['www', 'vanilla', 'classic', 'fresh', 'sod'].includes(u.hostname.split('.')[0])) { no('request to ' + u.hostname + ', which has no API'); return reply(404, '<!doctype html><title>Not Found</title>', { 'Content-Type': 'text/html' }); }
    if (u.pathname !== '/api/v2/user') { no('request to ' + u.pathname); return reply(404, '{"error":"not found"}'); }
    if (String(init.method).toUpperCase() !== 'POST') no('method ' + init.method);
    const h = new Headers(init.headers || {});
    if (!/^Bearer \S+/.test(h.get('authorization') || '')) { no('no bearer token'); return reply(401, '{"error":"Unauthenticated."}'); }
    if (!/application\/json/.test(h.get('content-type') || '')) no('content type ' + h.get('content-type'));
    let body; try { body = JSON.parse(init.body); } catch { no('body is not JSON'); return reply(400, '{"error":"bad request"}'); }
    const vars = body.variables || {}, isEvents = /\bevents\s*\(/.test(body.query || '');
    const info = { n: ++st.n, host: u.hostname, game: u.hostname.split('.')[0], query: body.query, variables: vars, isEvents };
    calls.push(info);
    const f = opt.fail && opt.fail(info);
    if (f) {
      if (f.throw) throw f.throw;
      if (f.html != null) return reply(f.status || 200, f.html, { 'Content-Type': 'text/html' });
      return reply(f.status || 200, JSON.stringify(f.body), f.headers);
    }
    st.errors = [];
    st.spent = Math.round((st.spent + (isEvents ? 1 : 3)) * 10) / 10;
    let data = null;
    try {
      const doc = parseQuery(body.query || ''), op = body.operationName ? doc.ops.find((o) => o.name === body.operationName) : doc.ops[0];
      if (!op) throw new Refused('Unknown operation named "' + body.operationName + '".');
      const V = {};
      for (const k of Object.keys(op.vars)) {
        const d = op.vars[k], t = bare(d.type).replace(/[[\]]/g, '');
        if (!['Int', 'Float', 'String', 'Boolean', 'ID'].includes(t) && !ENUMS[t]) throw new Refused('Unknown type "' + t + '".');
        const v = Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : d.def ? read(d.def, {}) : undefined;
        if (v === undefined ? /!$/.test(d.type) : !fits(v, d.type)) throw new Refused('Variable "$' + k + '" got invalid value ' + JSON.stringify(v) + '; expected type "' + d.type + '".');
        if (v !== undefined) V[k] = v;
      }
      data = select('Query', {}, op.sel, V, op.vars, doc.frags, []);
    } catch (e) {
      if (!(e instanceof Refused) && !/^Syntax Error|^Schema is|^Must provide/.test(e.message)) throw e;
      no(e.message);
      return reply(200, JSON.stringify({ errors: [{ message: e.message, extensions: { category: 'graphql' }, locations: [{ line: 1, column: 1 }] }] }));
    }
    const res = { data };
    if (st.errors.length) res.errors = st.errors;
    info.bytes = JSON.stringify(res).length; return reply(200, JSON.stringify(res));
  };
  fetchFn.calls = calls;
  fetchFn.problems = problems;
  return fetchFn;
}

// ---------- short form of an event list (the example file) ----------
const COLS = ['type', 'sourceID', 'sourceInstance', 'targetID', 'targetInstance', 'abilityGameID', 'fight', 'hitType', 'amount', 'absorbed', 'tick', 'resisted'];
export function packEvents(events) {
  const types = [], rows = [], more = [];
  let last = 0;
  events.forEach((e, n) => {
    const row = [e.timestamp - last]; last = e.timestamp;
    let ti = types.indexOf(e.type); if (ti < 0) ti = types.push(e.type) - 1;
    row.push(ti);
    for (const c of COLS.slice(1)) row.push(e[c] === undefined ? null : e[c] === true ? 1 : e[c]);
    const target = e.resourceActor === 2, mana = !target && e.classResources && e.classResources[0];
    row.push(mana ? mana.amount : null, mana ? mana.max : null, target && e.maxHitPoints > 0 ? Math.round(1000 * e.hitPoints / e.maxHitPoints) : null);   // the target's health: 0 to 1000
    while (row.length && row[row.length - 1] === null) row.pop();
    rows.push(row);
    const rest = {};
    for (const k of Object.keys(e)) if (k !== 'timestamp' && !COLS.includes(k) && k !== 'classResources' && k !== 'resourceActor' && !(RESOURCES.includes(k) && (target || mana))) rest[k] = e[k];
    if (Object.keys(rest).length) more.push([n, rest]);
  });
  return { types, rows: rows.map((r) => JSON.stringify(r).replace(/null/g, '').slice(1, -1)).join(';'), more };
}
export function unpackEvents(p) {
  let last = 0;
  const list = p.rows.split(';').map((s) => {
    const r = s.split(',').map((x) => (x === '' ? null : Number(x))), e = {};
    last += r[0]; e.timestamp = last; e.type = p.types[r[1]];
    COLS.slice(1).forEach((c, i) => { const v = r[i + 2]; if (v !== null && v !== undefined) e[c] = c === 'tick' ? !!v : v; });
    const m = r[COLS.length + 1];
    if (m !== null && m !== undefined) { e.resourceActor = 1; e.classResources = [{ amount: m, max: r[COLS.length + 2], type: 0 }]; }
    const hp = r[COLS.length + 3];
    if (hp !== null && hp !== undefined) { e.resourceActor = 2; e.hitPoints = hp; e.maxHitPoints = 1000; }
    return e;
  });
  for (const [n, rest] of p.more) Object.assign(list[n], rest);
  return list;
}
