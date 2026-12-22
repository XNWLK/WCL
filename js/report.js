// Loads a report's overview and the events of the picked fights.
import { ApiError } from './api.js';
import * as spellData from './spells.js';
import { buildRecord, sourceOf, targetOf, validEvent } from './record.js';

const PRE_MS = 5000;
const AT_ONCE = 3; // event requests running side by side

const isObj = (v) => !!v && typeof v === 'object';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === 'string' ? v.slice(0, 200) : '');
const arr = (v) => (Array.isArray(v) ? v : []);
const ids = (v) => arr(v).filter((x) => num(x) !== null);

// Which game the report is of: the log says it itself, the link may not (www serves every report).
const FOREVER = 7;
const CLASSIC = 2;
function gameOf(version, linkGame) {
  if (version === FOREVER) return 'forever';
  if (version === CLASSIC) return ['vanilla', 'fresh', 'sod'].includes(linkGame) ? linkGame : 'vanilla';
  if (version !== null && linkGame === 'forever') return version === 1 ? 'www' : 'classic';
  return linkGame;
}

function fightsOf(list) {
  const out = [];
  for (const f of arr(list)) {
    if (!isObj(f) || num(f.id) === null || num(f.startTime) === null || !(f.endTime > f.startTime)) continue;
    const npcs = (l) => arr(l).filter((n) => isObj(n) && num(n.id) !== null)
      .map((n) => ({ id: n.id, gameID: num(n.gameID), instances: num(n.instanceCount) ?? 1, petOwner: num(n.petOwner) }));
    const base = {
      uid: String(f.id), reportFight: f.id, name: str(f.name) || 'Unknown', encounterID: num(f.encounterID) ?? 0,
      originalEncounterID: num(f.originalEncounterID) ?? 0, kill: f.kill === true, start: f.startTime, end: f.endTime,
      size: num(f.size) ?? 0, difficulty: num(f.difficulty) ?? 0, bossPct: num(f.bossPercentage),
      players: ids(f.friendlyPlayers), enemies: npcs(f.enemyNPCs), pets: npcs(f.friendlyPets),
      isPull: false, parentName: null, runStart: f.startTime, inProgress: f.inProgress === true,
      zone: isObj(f.gameZone) ? str(f.gameZone.name) || null : null,
    };
    const pulls = arr(f.dungeonPulls).filter((p) => isObj(p) && num(p.startTime) !== null && p.endTime > p.startTime);
    const bossPulls = pulls.filter((p) => p.encounterID > 0);
    if (!bossPulls.length) {
      // a dungeon run without a boss pull is trash, whatever number the run itself has
      out.push(pulls.length ? { ...base, encounterID: 0 } : base);
      continue;
    }
    pulls.forEach((p, i) => {
      if (!(p.encounterID > 0)) return;
      out.push({
        ...base, uid: `${f.id}.${num(p.id) ?? i + 1}`, name: str(p.name) || 'Unknown', encounterID: p.encounterID, originalEncounterID: 0,
        kill: p.kill === true, start: p.startTime, end: p.endTime, bossPct: p.kill === true ? 0 : null,
        isPull: true, parentName: base.name,
      });
    });
  }
  return once(out).sort((a, b) => a.start - b.start);
}

// The API lists the same dungeon pull several times: one per uid.
function once(fights) {
  const seen = new Set();
  return fights.filter((f) => !seen.has(f.uid) && seen.add(f.uid));
}

export async function loadReport(api, link) {
  const { report, rate } = await api.overview(link.game, link.code);
  const master = isObj(report.masterData) ? report.masterData : {};
  const actors = new Map();
  for (const a of arr(master.actors)) {
    if (!isObj(a) || num(a.id) === null) continue;
    actors.set(a.id, {
      id: a.id, gameID: num(a.gameID), name: str(a.name), type: str(a.type), subType: str(a.subType),
      server: str(a.server), petOwner: num(a.petOwner), icon: str(a.icon),
    });
  }
  const abilities = new Map();
  for (const a of arr(master.abilities)) {
    if (isObj(a) && num(a.gameID) !== null) abilities.set(a.gameID, { id: a.gameID, name: str(a.name), icon: str(a.icon), type: a.type ?? null });
  }
  const fights = fightsOf(report.fights);
  const warlocks = [];
  for (const a of actors.values()) {
    if (a.type !== 'Player' || a.subType !== 'Warlock') continue;
    const mine = fights.filter((f) => !f.players.length || f.players.includes(a.id)).map((f) => f.uid);
    if (mine.length) warlocks.push({ id: a.id, name: a.name, server: a.server, fights: mine });
  }
  warlocks.sort((a, b) => a.name.localeCompare(b.name));
  return {
    game: gameOf(num(master.gameVersion), link.game), gameVersion: num(master.gameVersion), code: link.code, title: str(report.title), startTime: num(report.startTime) ?? 0, endTime: num(report.endTime),
    zone: isObj(report.zone) ? { id: num(report.zone.id), name: str(report.zone.name) } : null,
    visibility: str(report.visibility), rate, fights, warlocks, actors, abilities,
  };
}

const escapeText = (name) => String(name).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

// The debuff ids the sim knows (js/buffs.js); without that file nothing is asked.
async function debuffIdsOf(deps) {
  let list = deps.DEBUFF_IDS;
  if (list === undefined) { try { list = (await import('./buffs.js')).DEBUFF_IDS; } catch { list = null; } }
  const all = list && typeof list[Symbol.iterator] === 'function' && typeof list !== 'string' ? [...list] : [];
  return [...new Set(all.filter((id) => Number.isInteger(id) && id > 0))];
}

// js/character.js knows the level of a Warlock (talent points, spell ranks); without it everybody counts as level 60.
async function levelOf(deps, record) {
  try {
    const f = deps.levelOf || (await import('./character.js')).levelOf;
    const lv = f(record);
    return lv && lv.sure === true && num(lv.level) !== null ? lv.level : null;
  } catch { return null; }
}

// Requests for one player, however many fights are picked (Warcraft Logs counts them against an hourly limit):
//   7  casts, damage, own debuffs, buffs, deaths, enemy deaths, gear and talents
//  +1  for each demon of the picked fights, unless the damage list holds demons already
//  +1  the raid's debuffs: only Forever, level 60, a boss fight, own damage and a known list of buffs (else the sim cannot use them)
//  +1  own debuffs by name, only when DoTs ticked and the first list had none
// A list longer than 10,000 lines takes one request per 10,000. Casts carry resources (mana); damage too on Forever reports (the boss's health), which
// makes that list two to three times as big and needs no more requests.
// onProgress({done, total, label, events}) while loading. Returns one Record per fight the player was in.
export async function loadRecords(api, rep, fights, playerId, onProgress, deps = spellData) {
  const picked = once(arr(fights).filter((f) => !f.players.length || f.players.includes(playerId))).sort((a, b) => a.start - b.start);
  if (!picked.length) return [];
  const actor = rep.actors.get(playerId);
  if (!actor) throw new ApiError('report', 'This player is not part of the report.');
  const player = { id: playerId, name: actor.name, server: actor.server };
  const warnings = [];

  const numbers = [...new Set(picked.map((f) => f.reportFight))];
  const first = Math.min(...picked.map((f) => f.start));
  const range = {
    startTime: Math.max(0, first - PRE_MS),
    endTime: Math.max(...picked.map((f) => f.end)),
  };
  // gear and buffs are known from the start of a dungeon run on
  const runFrom = Math.max(0, Math.min(...picked.map((f) => num(f.runStart) ?? f.start)) - PRE_MS);
  // one fight: the plain time range; several: only those fights. The API then leaves out everything before each pull (seen on a
  // real raid: a Searing Pain begun 1 s before the pull came as an instant cast), so casts and buffs (small lists) ask for the
  // whole time range, as one fight does; split() keeps 3 s before each pull and drops the rest.
  if (numbers.length > 1) range.fightIDs = numbers;
  const whole = (params) => { const o = { ...range, ...params }; delete o.fightIDs; return o; };

  let done = 0;
  let total = 7;
  let count = 0;
  let failed = false;
  const tell = (label) => { if (onProgress && !failed) onProgress({ done, total, label, events: count }); };
  const load = async (label, params, prePull = false) => {
    if (failed) return [];
    tell(label);
    let before = 0;
    const list = await api.events(rep.game, rep.code, prePull ? whole(params) : { ...range, ...params }, (n) => { count += n - before; before = n; tell(label); });
    done++;
    tell(label);
    return list;
  };
  const isPet = (id) => id !== null && rep.actors.has(id) && rep.actors.get(id).petOwner === playerId;
  const health = rep.game === 'forever' ? { includeResources: true } : {};
  const from = (list, id) => list.filter((e) => !validEvent(e) || sourceOf(e) === id);

  const steps = {
    // casts of the own demons stay in, if the API sends any
    casts: async () => (await load('Casts', { dataType: 'Casts', sourceID: playerId, includeResources: true }, true))
      .filter((e) => !validEvent(e) || sourceOf(e) === playerId || isPet(sourceOf(e))),
    damage: loadDamage,
    // other players' lines (if the API sends any) stay in: buildRecord keeps the own ones and looks for another Curse of the Elements
    debuffs: () => load('Debuffs', { dataType: 'Debuffs', hostilityType: 'Enemies', sourceID: playerId }),
    buffs: loadBuffs,
    deaths: () => load('Deaths', { dataType: 'Deaths', hostilityType: 'Friendlies' }),
    enemyDeaths: () => load('Deaths', { dataType: 'Deaths', hostilityType: 'Enemies' }),
    combatant: () => load('Gear and talents', { dataType: 'CombatantInfo', sourceID: playerId, startTime: runFrom }),
  };

  async function loadDamage() {
    const own = await load('Damage', { dataType: 'DamageDone', sourceID: playerId, ...health });
    const pets = new Set();
    for (const a of rep.actors.values()) if (a.petOwner === playerId && a.id !== playerId) pets.add(a.id);
    const inFights = new Set();
    for (const f of picked) for (const p of f.pets) { if (p.petOwner === playerId) pets.add(p.id); inFights.add(p.id); }
    const here = [...pets].filter((id) => !inFights.size || inFights.has(id));
    const mine = own.filter((e) => !validEvent(e) || sourceOf(e) === playerId || pets.has(sourceOf(e)));
    // the player's own list already has the demon's damage: asking again would count it twice
    if (own.some((e) => validEvent(e) && pets.has(sourceOf(e)))) return mine;
    total += here.length;
    for (const id of here) {
      const list = await load('Demon damage', { dataType: 'DamageDone', sourceID: id, ...health });
      for (const e of list) if (!validEvent(e) || sourceOf(e) === id) mine.push(e);
    }
    return mine;
  }

  async function loadBuffs() {
    const list = await load('Buffs', { dataType: 'Buffs', hostilityType: 'Friendlies', targetID: playerId, startTime: runFrom }, true);
    return list.filter((e) => !validEvent(e) || targetOf(e) === playerId);
  }

  const events = {};
  const queue = Object.keys(steps);
  const worker = async () => {
    while (queue.length && !failed) {
      const name = queue.shift();
      try { events[name] = await steps[name](); } catch (e) { failed = true; throw e; }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));

  // How the API reads sourceID for debuffs on enemies is not certain: when nothing came back, ask by name.
  const dots = events.damage.some((e) => validEvent(e) && e.tick === true && sourceOf(e) === playerId);
  const real = (list) => list.some((e) => validEvent(e) && /debuff/.test(e.type) && sourceOf(e) === playerId);
  if (!real(events.debuffs) && dots) {
    const filterExpression = `source.name = "${escapeText(player.name)}" AND type in ("applydebuff","refreshdebuff","removedebuff")`;
    total++;
    try {
      events.debuffs = [...events.debuffs, ...from(await load('Debuffs', { dataType: 'All', filterExpression }), playerId)];
    } catch (e) {
      if (!(e instanceof ApiError) || e.kind !== 'query') throw e;
    }
    if (!real(events.debuffs)) warnings.push('Warcraft Logs gave no debuff lines for this player.');
  }

  // a report that does not name its game: Forever logs say so in the gear lines
  if (num(rep.gameVersion) === null && events.combatant.some((e) => validEvent(e) && sourceOf(e) === playerId && e.expansion === 'forever')) rep.game = 'forever';

  // the raid's debuffs, only when the sim can use them
  events.bossDebuffs = null;
  let debuffIds = [];
  if (rep.game === 'forever' && picked.some((f) => f.encounterID > 0)
    && events.combatant.some((e) => validEvent(e) && sourceOf(e) === playerId && Array.isArray(e.auras))
    && events.damage.some((e) => validEvent(e) && sourceOf(e) === playerId)) {
    const parts = split(picked, events);
    const i = parts.reduce((best, o, k) => (o.casts.length > parts[best].casts.length ? k : best), 0);
    const level = await levelOf(deps, buildRecord(rep, picked[i], player, parts[i], deps));
    if (level === null || level >= 60) debuffIds = await debuffIdsOf(deps);
  }
  if (debuffIds.length) {
    total++;
    try {
      events.bossDebuffs = await load('Raid debuffs', { dataType: 'Debuffs', hostilityType: 'Enemies', filterExpression: `ability.id in (${debuffIds.join(', ')})` });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e; // nice to have: the evaluation goes on without it
    }
  }

  if (typeof api.rate === 'function') rep.rate = api.rate() ?? rep.rate; // what is left of the hourly limit, for the page
  done = total;
  tell('Done');
  const slices = split(picked, events);
  return picked.map((f, i) => {
    const rec = buildRecord(rep, f, player, { ...slices[i], debuffIds }, deps);
    rec.warnings.push(...warnings);
    return rec;
  });
}

// The events of every fight. A line inside one picked fight is not also the next one's "before the pull".
function split(fights, events) {
  const out = fights.map(() => ({}));
  for (const [name, list] of Object.entries(events)) {
    if (name === 'combatant') { out.forEach((o) => { o.combatant = list; }); continue; }
    if (name === 'buffs') { // they reach back to the start of the run
      out.forEach((o, i) => {
        const f = fights[i];
        const from = (num(f.runStart) ?? f.start) - PRE_MS;
        o.buffs = list.filter((e) => (validEvent(e) ? e.timestamp >= from && e.timestamp <= f.end : i === 0));
      });
      continue;
    }
    if (list === null) { out.forEach((o) => { o[name] = null; }); continue; }
    out.forEach((o) => { o[name] = []; });
    for (const e of list) {
      if (!validEvent(e)) { out[0][name].push(e); continue; }
      const t = e.timestamp;
      let home = fights.findIndex((f) => t >= f.start && t <= f.end);
      if (home < 0) home = fights.findIndex((f) => t < f.start && t >= f.start - 3000);
      if (home >= 0) out[home][name].push(e);
    }
  }
  return out;
}
