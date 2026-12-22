// Turns the raw log events of one fight into a Record (see docs/CONTRACT.md). Pure: no network, no page.
// All text in here comes from the log and is untrusted; it is only copied, never used as a property name.
import * as spellData from './spells.js';
import { ITEM_PROCS, isRaidBuff } from './buffs.js';

const PRE_SEC = 3;
const CHANNELS = new Set(['drainLife', 'drainSoul', 'drainMana', 'wrack', 'hellfire', 'rainOfFire']);
const CAST_SEC = { shadowBolt: 2.5, incinerate: 2.5, immolate: 1.5, searingPain: 1.5, soulFire: 4, corruption: 1.5 };
const CAST_SEC_OTHER = 2.5;
const LONGEST_CAST = 15;
const GCD = 1.5;
const MIN_GCD = 1;
const PET_GAP = 4; // seconds without anything from the demon
const MOST_HP = 600; // points of the boss health line
const PET_KINDS = new Map([[416, 'imp'], [1860, 'voidwalker'], [1863, 'succubus'], [417, 'felhunter'], [17252, 'felguard'],
  [89, 'infernal'], [11859, 'doomguard'], [184600, 'incubus'], [185317, 'incubus']]);
const PET_ABILITIES = new Map([['Firebolt', 'imp'], ['Lash of Pain', 'succubus'], ['Torment', 'voidwalker'],
  ['Consume Shadows', 'voidwalker'], ['Suffering', 'voidwalker'], ['Spell Lock', 'felhunter'], ['Devour Magic', 'felhunter']]);

const isObj = (v) => !!v && typeof v === 'object';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === 'string' ? v.slice(0, 200) : '');
const round = (v) => Math.round(v * 1000) / 1000;
const arr = (v) => (Array.isArray(v) ? v : []);

// ---- event access, tolerant about both known shapes (abilityGameID / ability:{guid}) ----
export const sourceOf = (e) => num(e.sourceID) ?? (isObj(e.source) ? num(e.source.id) : null);
export const targetOf = (e) => num(e.targetID) ?? (isObj(e.target) ? num(e.target.id) : null);
export const abilityOf = (e) => num(e.abilityGameID) ?? (isObj(e.ability) ? num(e.ability.guid) ?? num(e.ability.gameID) : null) ?? 0;
export const validEvent = (e) => isObj(e) && num(e.timestamp) !== null && typeof e.type === 'string';

function hitOf(e, amount) {
  const h = num(e.hitType);
  if (amount > 0) {
    if (h === 2 || h === 5 || h === 17) return 'crit';
    if (h === 0 || h === 10) return 'other'; // contradicts itself
    return h === null || [1, 3, 4, 6, 14, 15, 16].includes(h) ? 'hit' : 'other';
  }
  if (h === 0) return 'miss';
  if (h === 10) return 'immune';
  if (h === 14) return 'resist';
  return 'other';
}

function manaOf(e) {
  if (num(e.resourceActor) === 2) return null; // the target's
  const list = Array.isArray(e.classResources) ? e.classResources : isObj(e.classResources) ? [e.classResources] : [];
  for (const r of list) {
    // Classic Era logs write "0 of 0": the mana is unknown then, not zero
    if (isObj(r) && num(r.type) === 0 && num(r.amount) !== null && num(r.max) > 0) return { mana: r.amount, max: r.max };
  }
  return null;
}

// Health of the target after the hit in %. Some logs write it in points, some in % (of 100).
function healthOf(e) {
  if (num(e.resourceActor) !== 2) return null; // the attacker's own
  const hp = num(e.hitPoints);
  const max = num(e.maxHitPoints);
  if (hp === null || max === null || max <= 0 || hp < 0 || hp > max) return null;
  return Math.round((hp / max) * 1000) / 10;
}

const median = (list) => { const s = [...list].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]; };

// ---- the fight's surroundings ----
function petsOf(rep, fight, player, sources) {
  const listed = new Map(arr(fight.pets).filter(isObj).map((p) => [p.id, p]));
  const out = [];
  for (const a of rep.actors.values()) {
    const owner = num(a.petOwner) ?? (listed.has(a.id) ? num(listed.get(a.id).petOwner) : null);
    if (owner !== player.id || a.id === player.id) continue;
    if (listed.size && !listed.has(a.id) && !sources.has(a.id)) continue;
    out.push({ id: a.id, name: str(a.name), kind: PET_KINDS.get(num(a.gameID)) ?? null });
  }
  return out;
}

function bossesOf(rep, fight, hitIds, damageTo) {
  const enemies = arr(fight.enemies).filter(isObj).map((n) => num(n.id)).filter((id) => id !== null);
  const ids = [...new Set(enemies.length ? enemies : hitIds)];
  const actor = (id) => rep.actors.get(id) || { id, name: '', subType: '' };
  const named = ids.filter((id) => str(actor(id).name) && str(actor(id).name).toLowerCase() === str(fight.name).toLowerCase());
  let found = ids.filter((id) => actor(id).subType === 'Boss');
  // the enemy named like the fight is a boss too, whatever its type (Hyjal: Sylvestris Dusksong is an NPC, her Stormwraith the
  // Boss), unless a Boss-type enemy has that name already: then the NPCs of that name are its copies (Anara Chillwind's 15 images)
  if (!fight.isPull && found.length && !found.some((id) => named.includes(id))) found = [...new Set([...found, ...named])];
  if (fight.isPull) { // the list of a dungeon run holds the bosses of all its pulls
    const here = found.filter((id) => hitIds.has(id));
    found = named.length ? [...new Set([...named, ...here])] : here;
  }
  if (!found.length) found = named;
  let guessed = false;
  if (!found.length && damageTo.size && fight.encounterID > 0) {
    found = [[...damageTo].sort((a, b) => b[1] - a[1])[0][0]];
    guessed = true;
  }
  return { list: found.map((id) => ({ id, name: str(actor(id).name) })), guessed };
}

// Oil or stone on the weapon (slot 15, the 16th entry); else whatever item carries one.
function weaponOf(list) {
  const gear = arr(list).map((g, i) => (isObj(g) ? { slot: num(g.slot) ?? i, temp: num(g.temporaryEnchant) || null, perm: num(g.permanentEnchant) || null } : null)).filter(Boolean);
  const hand = gear.find((g) => g.slot === 15);
  const oiled = hand && hand.temp ? hand : gear.find((g) => g.temp) || hand;
  return { temporaryEnchant: oiled ? oiled.temp : null, permanentEnchant: (hand && hand.perm) || (oiled ? oiled.perm : null) };
}

function combatantOf(rep, fight, player, list) {
  const from = (num(fight.runStart) ?? fight.start) - 10000;
  let best = null;
  for (const e of arr(list)) {
    if (!validEvent(e) || e.type !== 'combatantinfo' || sourceOf(e) !== player.id) continue;
    if (e.timestamp > fight.end) continue;
    if (e.timestamp < from && num(e.fight) !== fight.reportFight) continue;
    if (!best || e.timestamp >= best.timestamp) best = e;
  }
  if (!best) return null;
  const gear = [];
  arr(best.gear).forEach((g, i) => {
    if (!isObj(g) || !(num(g.id) > 0)) return;
    gear.push({ slot: num(g.slot) ?? i, id: g.id, enchant: num(g.permanentEnchant) ?? null, ilvl: num(g.itemLevel) ?? null });
  });
  const auras = [];
  const sources = [];                       // who put each aura on (the list may only hold the player's own)
  for (const a of arr(best.auras)) {
    if (!isObj(a)) continue;
    const id = num(a.ability) ?? num(a.abilityGameID) ?? (isObj(a.ability) ? num(a.ability.guid) : null) ?? num(a.guid) ?? num(a.id);
    if (id === null) continue;
    const known = rep.abilities.get(id);
    auras.push({ id, name: str(a.name) || str(known && known.name), stacks: num(a.stacks) ?? 1 });
    sources.push(num(a.source) ?? (isObj(a.source) ? num(a.source.id) : null));
  }
  const stats = {};
  for (const [k, v] of Object.entries(best)) {
    if (num(v) === null || !/^[a-z][A-Za-z]{1,30}$/.test(k)) continue;
    if (['timestamp', 'fight', 'pin', 'expansion', 'faction', 'specID'].includes(k) || /ID$/.test(k) || k === 'constructor') continue;
    stats[k] = v;
  }
  // Forever: talents is empty, talentTree holds [{id, rank, nodeID}]
  const filled = (v) => isObj(v) && Object.keys(v).length > 0;
  const talents = filled(best.talents) ? best.talents : filled(best.talentTree) ? best.talentTree : best.talents ?? best.talentTree ?? null;
  return { ts: best.timestamp, aurasKnown: Array.isArray(best.auras), sources, weapon: weaponOf(best.gear), info: { gear, talents, specID: num(best.specID), auras, stats } };
}

// ---- main ----
// events: {casts, damage, debuffs, buffs, deaths, enemyDeaths, combatant}: raw lists, they may reach beyond the fight.
// buffs reach back to the start of a dungeon run. bossDebuffs (null = not known): the raid's debuffs on enemies, debuffIds: which ones.
export function buildRecord(rep, fight, player, events = {}, deps = spellData) {
  const SPELLS = deps.SPELLS || {};
  const known = new Map(); // id + name -> spell key or null
  const spell = (key) => (key && Object.hasOwn(SPELLS, key) ? SPELLS[key] : null);
  const abilityName = (e) => {
    const a = rep.abilities.get(abilityOf(e));
    return str(a && a.name) || str(isObj(e.ability) ? e.ability.name : '');
  };
  const keyOf = (id, name) => {
    const at = id + '|' + name;
    if (!known.has(at)) {
      let s = null;
      try { s = deps.spellOf ? deps.spellOf(id, name) : null; } catch { s = null; }
      const key = s && typeof s.key === 'string' && /^[A-Za-z][A-Za-z0-9]*$/.test(s.key) ? s.key : null;
      known.set(at, key && !Object.hasOwn(Object.prototype, key) ? key : null);
    }
    return known.get(at);
  };
  const isPetKey = (key) => { const s = spell(key); return !!s && s.kind === 'pet'; };
  const ownKey = (id, name) => { const key = keyOf(id, name); return key && !isPetKey(key) ? key : null; };
  // a demon's own spells and effects keep their key; a Warlock spell cast by a demon must not count as the player's
  const petKey = (id, name) => {
    const key = keyOf(id, name);
    const s = spell(key);
    return s && (s.kind === 'pet' || s.kind === 'aura') ? key : id === 1 ? 'petMelee' : 'petOther';
  };
  const other = (id) => 'other:' + id;

  const dur = Math.max(0.001, (fight.end - fight.start) / 1000);
  const warnings = [];
  let skipped = 0;
  const timeOf = (e) => round((e.timestamp - fight.start) / 1000);

  // the fight's own lines of one list, in time order (equal times keep the log's order)
  const slice = (list, types, again) => {
    const out = [];
    for (const e of arr(list)) {
      if (!validEvent(e)) { if (!again) skipped++; continue; }
      if (e.timestamp < fight.start - PRE_SEC * 1000 || e.timestamp > fight.end) continue;
      if (types && !types.has(e.type)) { if (!again) skipped++; continue; }
      out.push(e);
    }
    return out.sort((a, b) => a.timestamp - b.timestamp);
  };

  const castEvents = slice(events.casts, new Set(['cast', 'begincast'])).filter((e) => sourceOf(e) === player.id);
  const damageEvents = slice(events.damage, new Set(['damage', 'miss']));
  const debuffTypes = new Set(['applydebuff', 'refreshdebuff', 'removedebuff', 'applydebuffstack', 'removedebuffstack']);
  const allDebuffs = slice(events.debuffs, debuffTypes);
  const debuffEvents = allDebuffs.filter((e) => sourceOf(e) === player.id);
  const buffTypes = new Set(['applybuff', 'refreshbuff', 'removebuff', 'applybuffstack', 'removebuffstack', 'applydebuff', 'refreshdebuff', 'removedebuff', 'applydebuffstack', 'removedebuffstack']);
  const buffFrom = (num(fight.runStart) ?? fight.start) - 5000;
  const buffEvents = [...arr(events.buffs).filter((e) => validEvent(e) && e.timestamp >= buffFrom && e.timestamp < fight.start - PRE_SEC * 1000 && buffTypes.has(e.type)), ...slice(events.buffs, buffTypes)]
    .filter((e) => targetOf(e) === player.id && !/debuff/.test(e.type)).sort((a, b) => a.timestamp - b.timestamp);
  const deathTimes = slice(events.deaths, new Set(['death'])).filter((e) => targetOf(e) === player.id && e.timestamp >= fight.start).map(timeOf);
  const enemyDeaths = slice(events.enemyDeaths, new Set(['death'])).filter((e) => e.timestamp >= fight.start);

  // pets
  const sources = new Set(damageEvents.map(sourceOf));
  const pets = petsOf(rep, fight, player, sources);
  const petIds = new Set(pets.map((p) => p.id));
  const friendly = (id) => {
    if (id === player.id || petIds.has(id)) return true;
    const a = rep.actors.get(id);
    return !!a && a.type === 'Player';
  };

  // who was hit, then who the bosses are
  const mine = damageEvents.filter((e) => {
    const s = sourceOf(e);
    const t = targetOf(e);
    return (s === player.id || petIds.has(s)) && e.timestamp >= fight.start && e.targetIsFriendly !== true && !(t !== null && friendly(t));
  });
  const amountOf = (e) => Math.max(0, num(e.amount) ?? 0) + Math.max(0, num(e.absorbed) ?? 0);
  const damageTo = new Map();
  for (const e of mine) { const t = targetOf(e); if (t !== null && t >= 0) damageTo.set(t, (damageTo.get(t) || 0) + amountOf(e)); }
  const hitIds = new Set(damageTo.keys());
  for (const e of debuffEvents) { const t = targetOf(e); if (t !== null && !friendly(t)) hitIds.add(t); }
  const bosses = bossesOf(rep, fight, hitIds, damageTo);
  if (bosses.guessed) warnings.push('The log does not say who the boss is. The enemy you did the most damage to is taken.');
  const bossIds = new Set(bosses.list.map((b) => b.id));
  const targetFor = (e) => {
    const id = targetOf(e);
    if (id === null || id < 0) return null;
    const a = rep.actors.get(id);
    return { id, inst: num(e.targetInstance) ?? 1, name: str(a && a.name), boss: bossIds.has(id) };
  };
  const place = (t) => (t ? t.id + ':' + t.inst : '-');
  const enemyIds = new Set(arr(fight.enemies).filter(isObj).map((n) => n.id));
  const diedAt = new Map();
  for (const e of enemyDeaths) { const t = targetFor(e); if (t) diedAt.set(place(t), [...(diedAt.get(place(t)) || []), timeOf(e)]); }
  const deathWithin = (where, from, to) => (diedAt.get(where) || []).find((t) => t >= from && t <= to);

  // ---- damage ----
  const dmg = mine.map((e) => {
    const s = sourceOf(e);
    const pet = s === player.id ? null : s;
    const id = abilityOf(e);
    const name = abilityName(e);
    const amount = amountOf(e);
    return {
      t: timeOf(e), key: pet === null ? ownKey(id, name) ?? (ITEM_PROCS.has(id) ? 'trinket:' + ITEM_PROCS.get(id) : other(id)) : petKey(id, name), id, name, amount,
      hit: e.type === 'miss' && num(e.hitType) === null ? 'miss' : hitOf(e, amount), tick: e.tick === true, pet, target: targetFor(e),
      resisted: Math.max(0, num(e.resisted) ?? 0), hp: healthOf(e),
    };
  });
  for (const p of pets) {
    if (p.kind) continue;
    const hit = dmg.find((d) => d.pet === p.id && PET_ABILITIES.has(d.name));
    if (hit) p.kind = PET_ABILITIES.get(hit.name);
  }

  // ---- deaths: dead until the first own cast after it ----
  const deaths = [];
  for (const t of deathTimes) {
    if (deaths.length && t < deaths[deaths.length - 1].until) continue;
    const back = castEvents.find((e) => timeOf(e) > t + 1);
    deaths.push({ t, until: back ? timeOf(back) : dur });
  }
  const ownDeath = (from, to) => { const d = deaths.find((x) => x.t >= from && x.t <= to); return d ? d.t : null; };

  // ---- casts ----
  const mana = [];
  const running = new Map(); // channel -> its last start
  const items = castEvents.map((e) => {
    const id = abilityOf(e);
    const name = abilityName(e);
    const key = ownKey(id, name);
    const s = spell(key);
    const m = manaOf(e);
    const t = timeOf(e);
    if (m && t >= 0) mana.push({ t, mana: m.mana, max: m.max });
    const channel = !!key && (CHANNELS.has(key) || !!(s && s.kind === 'channel'));
    // the game also writes a "cast" line for what a spell sets off by itself (its ticks, its effect)
    if (/ Effect$/.test(name)) return null;
    if (channel && e.type === 'cast') {
      const r = running.get(key);
      if (r && (t - r.t < 0.5 || (r.id !== id && t - r.t < (num(s && s.duration) ?? 5) + 0.5))) return null;
      running.set(key, { t, id });
    }
    return {
      begin: e.type === 'begincast', t, id, name, key, target: targetFor(e), mana: m ? m.mana : null,
      offGcd: !!(s && (s.offGcd || s.kind === 'aura')), ability: key || other(id), channel,
    };
  }).filter(Boolean);
  // one of the player's spells on the global cooldown ends whatever cast was running
  const breaks = (it) => it.begin || (it.key !== null && !it.offGcd);
  // Lines of one moment come in any order. The cast that closes the bar already running goes first, then other casts,
  // then what begins anew.
  const seq = [];
  for (let i = 0, open = null; i < items.length;) {
    let n = i + 1;
    while (n < items.length && items[n].t - items[i].t <= 0.05) n++;
    const moment = items.slice(i, n);
    i = n;
    const closer = open && moment.find((c) => !c.begin && c.ability === open.ability && c.t - open.t > 0.3 && c.t - open.t <= LONGEST_CAST);
    const rest = moment.filter((it) => it !== closer);
    const begun = new Set(rest.filter((it) => it.begin).map((it) => it.ability));
    const others = rest.filter((it) => !it.begin && !begun.has(it.ability));
    const now = [...(closer ? [closer] : []), ...others, ...rest.filter((it) => !others.includes(it))];
    for (const it of now) {
      if (it.begin) open = it;
      else if (open && (it.ability === open.ability || breaks(it))) open = null;
      seq.push(it);
    }
  }

  const samples = new Map();
  seq.forEach((b, i) => {
    if (!b.begin) return;
    for (let j = i + 1; j < seq.length && seq[j].t - b.t <= LONGEST_CAST; j++) {
      const c = seq[j];
      if (!c.begin && c.ability === b.ability) {
        b.candidate = c;
        if (!samples.has(b.ability)) samples.set(b.ability, []);
        samples.get(b.ability).push(c.t - b.t);
        break;
      }
      if (breaks(c)) break;
    }
  });
  const usual = new Map();
  for (const [ability, list] of samples) usual.set(ability, median(list));
  const expected = (it) => {
    if (usual.has(it.ability)) return usual.get(it.ability);
    if (it.key && Object.hasOwn(CAST_SEC, it.key)) return CAST_SEC[it.key];
    const s = spell(it.key);
    return s && num(s.cast) > 0 ? s.cast : CAST_SEC_OTHER;
  };
  for (const b of seq) {
    if (!b.candidate) continue;
    const sec = b.candidate.t - b.t;
    const n = usual.get(b.ability);
    const few = samples.get(b.ability).length < 3;
    // far too fast = the cast was stopped and an instant one (a proc) of the same spell followed; far too late = not its end
    if ((few || sec >= 0.6 * n) && sec <= Math.max(2 * n, n + 3)) b.candidate.begunBy = b;
    else b.candidate = null;
  }

  const casts = [];
  seq.forEach((it, i) => {
    const base = { t: it.t, end: it.t, key: it.key, id: it.id, name: it.name, target: it.target, status: 'done', instant: false, channel: it.channel, offGcd: it.offGcd, missed: false, mana: it.mana };
    const next = seq.slice(i + 1).find(breaks);
    if (it.begin) {
      if (it.candidate) return; // written with its end
      const full = it.t + expected(it);
      const died = ownDeath(it.t, Math.min(full, next ? next.t : full));
      let end = Math.min(full, next ? next.t : Infinity, dur);
      base.channel = false;
      if (died !== null) { base.end = died; base.cut = true; }
      else if (full > dur - 0.1 && !next) { base.end = dur; base.cut = true; } // still running when the fight ended
      else {
        if (end < it.t) end = it.t;
        base.end = round(end);
        base.status = 'stopped';
        if (it.target && deathWithin(place(it.target), it.t, base.end + 0.5) !== undefined) base.targetDied = true;
      }
      casts.push(base);
      return;
    }
    if (it.begunBy) {
      base.t = it.begunBy.t;
      if (!base.target) base.target = it.begunBy.target;
      if (base.mana === null) base.mana = it.begunBy.mana;
      base.channel = false;
    } else {
      base.instant = !it.channel;
      // an unknown instant is a trinket, an item or a proc, not a spell on the global cooldown
      if (it.key === null) base.offGcd = true;
    }
    if (it.channel && !it.begunBy) base.limit = Math.min(dur, next ? next.t : dur, ownDeath(it.t, dur) ?? dur);
    casts.push(base);
  });
  casts.sort((a, b) => a.t - b.t);

  // misses: the first direct answer of the same spell on the same target
  const answers = dmg.filter((d) => d.pet === null && !d.tick);
  const taken = new Set();
  for (const c of [...casts].sort((a, b) => a.end - b.end)) {
    if (c.status !== 'done' || c.cut || !c.key) continue;
    const s = spell(c.key);
    const wait = s && (s.kind === 'dot' || s.kind === 'bane' || s.kind === 'curse' || s.kind === 'channel') && c.key !== 'immolate' ? 0.7 : 4;
    const hit = answers.find((d) => !taken.has(d) && d.key === c.key && d.t >= c.end - 0.05 && d.t <= c.end + wait
      && (!c.target || place(d.target) === place(c.target)));
    if (!hit) continue;
    taken.add(hit);
    if (hit.amount === 0 && (hit.hit === 'miss' || hit.hit === 'resist' || hit.hit === 'immune')) c.missed = true;
  }

  // ---- own debuffs on enemies ----
  const groups = new Map();
  const groupFor = (key, id, name, target) => {
    const at = key + '@' + place(target);
    if (!groups.has(at)) groups.set(at, { key, id, name, target, intervals: [], open: null });
    return groups.get(at);
  };
  let debuffSeen = 0;
  for (const e of debuffEvents) {
    const target = targetFor(e);
    if (!target || friendly(target.id) || e.targetIsFriendly === true) continue;
    const id = abilityOf(e);
    const name = abilityName(e);
    const t = timeOf(e);
    if (e.type.endsWith('stack')) continue;
    debuffSeen++;
    const g = groupFor(ownKey(id, name) ?? other(id), id, name, target);
    if (e.type === 'removedebuff') {
      if (g.open && g.open.id !== id) continue; // the rank that was just replaced comes off
      if (g.open) g.intervals.push({ ...g.open, end: t });
      else if (!g.intervals.length) g.intervals.push({ start: 0, end: t, applied: [], id }); // was on before the pull
      g.open = null;
    } else if (g.open && g.open.id !== id) { // another rank takes its place
      g.intervals.push({ ...g.open, end: t });
      g.open = { start: t, applied: [t], id };
    } else if (g.open) {
      const last = g.open.applied[g.open.applied.length - 1];
      if (!(Math.abs(t - last) < 0.05)) g.open.applied.push(t);
    } else if (e.type === 'refreshdebuff' && !g.intervals.length) {
      g.open = { start: 0, applied: [t], id };
    } else {
      const last = g.intervals[g.intervals.length - 1];
      if (last && last.id === id && t - last.end <= 0.02) { // taken off and put on again in the same moment
        g.intervals.pop();
        g.open = { start: last.start, applied: [...last.applied, t], id };
      } else g.open = { start: t, applied: [t], id };
    }
  }
  // low ranks of some DoTs are shorter
  const lengthOf = (key, id) => (deps.durationOf && num(deps.durationOf(key, id))) || num((spell(key) || {}).duration) || 0;
  const lastTick = (g) => dmg.reduce((m, d) => (d.pet === null && d.key === g.key && place(d.target) === place(g.target) && d.t > m ? d.t : m), -1);
  for (const g of groups.values()) {
    if (!g.open) continue;
    let end = dur;
    const len = lengthOf(g.key, g.open.id);
    const put = g.open.applied[g.open.applied.length - 1];
    const died = deathWithin(place(g.target), g.open.start, dur);
    if (died !== undefined) end = died;
    else if (len > 0 && put !== undefined && !g.target.boss) end = Math.min(dur, Math.max(put + len + 0.5, lastTick(g)));
    g.intervals.push({ ...g.open, end });
    g.open = null;
  }

  // no debuff lines although DoTs ticked: take casts and ticks instead
  const isDot = (key) => { const s = spell(key); return !!s && (s.kind === 'dot' || s.kind === 'bane' || s.kind === 'curse'); };
  const ticked = dmg.some((d) => d.pet === null && d.tick && isDot(d.key));
  const debuffsRebuilt = !debuffSeen && ticked;
  if (debuffsRebuilt) {
    warnings.push('The log gave no debuff lines. DoT times are rebuilt from casts and damage.');
    rebuild();
  }
  function rebuild() {
    for (const c of casts) {
      if (!isDot(c.key) || c.status !== 'done' || c.cut || c.missed || !c.target || friendly(c.target.id)) continue;
      const g = groupFor(c.key, c.id, c.name, c.target);
      const len = lengthOf(c.key, c.id);
      const last = g.intervals[g.intervals.length - 1];
      if (last && c.end <= last.end) { last.end = Math.max(last.end, c.end + len); last.applied.push(c.end); last.id = c.id; }
      else g.intervals.push({ start: c.end, end: c.end + len, applied: [c.end], id: c.id });
    }
    for (const d of dmg) {
      if (d.pet !== null || !d.tick || !isDot(d.key) || !d.target) continue;
      const s = spell(d.key);
      const every = num(s.tickEvery) > 0 ? s.tickEvery : 3;
      const g = groupFor(d.key, d.id, d.name, d.target);
      const near = g.intervals.find((iv) => d.t >= iv.start - 0.1 && d.t <= iv.end + every * 1.5);
      if (near) near.end = Math.max(near.end, d.t);
      else g.intervals.push({ start: Math.max(0, d.t - every), end: d.t, applied: [], id: d.id });
      g.intervals.sort((a, b) => a.start - b.start);
    }
    for (const g of groups.values()) {
      const died = deathWithin(place(g.target), 0, dur);
      if (died !== undefined) for (const iv of g.intervals) if (iv.start < died && iv.end > died) iv.end = died;
      for (let i = 1; i < g.intervals.length; i++) {
        const a = g.intervals[i - 1];
        const b = g.intervals[i];
        if (a.end >= b.start) { a.end = Math.max(a.end, b.end); a.applied.push(...b.applied); g.intervals.splice(i, 1); i--; }
      }
    }
  }
  const clip = (list) => list
    .map(({ start, end, ...more }) => ({ start: round(Math.max(0, start)), end: round(Math.min(dur, end)), ...more }))
    .filter((iv) => iv.end > iv.start);
  // a buff used up in the moment it came (Amplify Curse by its curse) keeps its moment; Amplify Curse also one just before the pull
  const moments = (list, key) => list.filter((iv) => iv.end - iv.start <= 0.0005 && Number.isFinite(iv.start) && iv.start >= (key === 'amplifyCurse' ? -PRE_SEC : 0) && iv.end <= dur)
    .map((iv) => { const t = round(Math.max(0, iv.start)); return { start: t, end: t }; });
  const debuffs = [];
  for (const g of groups.values()) {
    const intervals = clip(g.intervals);
    if (intervals.length) debuffs.push({ key: g.key, id: g.id, name: g.name, target: g.target, intervals });
  }

  // ---- other Warlocks: how many there are, and whether one of them had Curse of the Elements on the boss ----
  const locks = arr(fight.players).filter((id) => { const a = rep.actors.get(id); return !!a && a.type === 'Player' && a.subType === 'Warlock'; }).length;
  const warlocks = arr(fight.players).length ? locks : null;
  const foreign = allDebuffs.filter((e) => sourceOf(e) !== player.id && sourceOf(e) !== null && !petIds.has(sourceOf(e)));
  let otherCoe = null;
  if (foreign.some((e) => bossIds.has(targetOf(e)) && e.type !== 'removedebuff' && keyOf(abilityOf(e), abilityName(e)) === 'curseOfElements')) otherCoe = true;
  else if (warlocks !== null && warlocks <= 1) otherCoe = false;
  else if (new Set(foreign.map(sourceOf)).size > 1) otherCoe = false; // the list holds everybody's debuffs, and it is not in it

  // ---- channels: until the debuff came off, else the last tick ----
  // A recast of the same channel that missed does not end the one running (Forever, Wrack: its ticks go on, its debuff stays): the
  // running one goes on until the next cast after the miss, and the miss itself is over at once.
  const chans = casts.filter((c) => c.limit !== undefined);
  for (const c of chans) {
    if (c.missed) continue;
    for (let guard = 0; guard < 20; guard++) {
      const n = chans.find((x) => x !== c && x.missed && !x.swallowed && x.key === c.key && Math.abs(x.t - c.limit) <= 0.05 && place(x.target) === place(c.target));
      if (!n) break;
      c.limit = n.limit;
      n.swallowed = true;
    }
  }
  for (const c of casts) {
    if (c.limit === undefined) continue;
    const limit = c.limit;
    delete c.limit;
    if (c.swallowed) { delete c.swallowed; c.end = c.t; continue; }
    const iv = c.target ? debuffs.filter((d) => d.key === c.key && place(d.target) === place(c.target))
      .flatMap((d) => d.intervals).find((x) => x.start <= c.t + 0.5 && x.end > c.t + 0.5) : null;
    let end = null;
    for (const d of dmg) if (d.pet === null && d.key === c.key && d.t > c.t + 0.05 && d.t <= limit + 0.05 && (d.amount > 0 || d.tick)) end = d.t;
    if (iv && iv.end <= limit + 0.05) end = Math.max(end ?? 0, iv.end);
    else if (iv) end = limit;
    if (end === null) {
      const s = spell(c.key);
      if (c.missed) end = c.t;
      else if (c.key === 'healthFunnel' || (c.target && friendly(c.target.id))) end = c.t + (num(s && s.duration) ?? 1.5); // heals are not loaded
      else if (limit >= dur - 0.05 && dur - c.t < 3.5) { end = dur; c.cut = true; } // the fight ended before its first tick
      else { c.status = 'stopped'; end = Math.min(limit, c.t + 1.5); }
    }
    c.end = round(Math.max(c.t, Math.min(limit, end)));
  }

  // before the pull only what still belongs to this fight
  const finalCasts = casts.filter((c) => {
    if (c.end >= 0 && c.t >= 0) return true;
    if (c.status === 'stopped' && c.end <= 0) return false;
    const t = c.target;
    return c.end >= 0 || !t || friendly(t.id) || !enemyIds.size || enemyIds.has(t.id);
  });

  // ---- how long nothing was cast although the player could: since the last cast's end or its global cooldown ----
  const onGcd = finalCasts.filter((c) => !c.offGcd);
  // haste may make the global cooldown shorter than 1.5 s: instants one after the other show it
  const steps = [];
  onGcd.forEach((c, i) => { const s = i && onGcd[i - 1].instant ? c.t - onGcd[i - 1].t : 0; if (s >= MIN_GCD - 0.05 && s <= GCD + 0.1) steps.push(s); });
  steps.sort((a, b) => a - b);
  const gcd = steps.length >= 4 ? Math.max(MIN_GCD, Math.min(GCD, steps[Math.floor(steps.length / 4)])) : GCD;
  for (const c of finalCasts) c.wait = null;
  onGcd.forEach((c, i) => {
    if (!i) return;
    let free = 0;
    for (let j = i - 1; j >= 0 && j >= i - 3; j--) free = Math.max(free, onGcd[j].end, onGcd[j].t + gcd);
    const last = onGcd[i - 1].t;
    if (deaths.some((d) => d.t >= last - 0.05 && d.t <= c.t)) return; // back from the dead
    c.wait = round(Math.max(0, c.t - free));
  });

  // ---- buffs on the player: the list at the start of the pull (or of the dungeon run) and everything since ----
  const combatant = combatantOf(rep, fight, player, events.combatant);
  const buffMap = new Map();
  const buffFor = (id, name) => {
    if (!buffMap.has(id)) buffMap.set(id, { id, name, key: ownKey(id, name), intervals: [], open: null, seen: false, stacks: 1, most: 1 });
    return buffMap.get(id);
  };
  let listed = !combatant;
  const takeList = () => {
    listed = true;
    for (const a of combatant.info.auras) {
      const b = buffFor(a.id, a.name);
      b.seen = true;
      b.stacks = Math.max(1, a.stacks);
      if (b.open === null) b.open = -Infinity;
    }
  };
  for (const e of buffEvents) {
    if (!listed && e.timestamp >= combatant.ts) takeList();
    const t = timeOf(e);
    const b = buffFor(abilityOf(e), abilityName(e));
    const first = !b.seen;
    b.seen = true;
    if (e.type === 'removebuff') {
      if (b.open !== null) b.intervals.push({ start: b.open, end: t });
      else if (first) b.intervals.push({ start: -Infinity, end: t }); // it was up from the start
      b.open = null;
      b.stacks = 1;
    } else {
      if (b.open === null) b.open = e.type === 'applybuff' || !first ? t : -Infinity;
      if (num(e.stack) !== null) b.stacks = Math.max(1, e.stack);
    }
    if (t <= 0) b.most = b.stacks; else b.most = Math.max(b.most, b.stacks);
  }
  if (!listed) takeList();
  const share = (intervals) => round(Math.min(1, intervals.reduce((sum, iv) => sum + iv.end - iv.start, 0) / dur));
  const buffs = [];
  const auras = { known: !!combatant && combatant.aurasKnown, at: null, list: [], others: null };
  if (auras.known) auras.at = Math.abs(combatant.ts - fight.start) <= 5000 ? 'pull' : 'run';
  // Buffs of other players: Forever logs may hold only the player's own (every aura of the gear line and every buff line from
  // the player). others = false then: the raid's buffs are not in the log, which is not the same as missing.
  {
    const foreign = (s) => s !== null && s !== player.id && !petIds.has(s);
    const from = combatant ? combatant.sources : [];
    // The same for every pull of the report that is loaded: a pull with fewer than two buffs (after a wipe) tells nothing by
    // itself; the other pulls' gear lines tell whether this log shows other players' buffs at all. (Their stats are no help:
    // on Forever they are the same with and without buffs.)
    const mine = (s) => s === player.id || petIds.has(s) || (rep.actors.get(s) || {}).petOwner === player.id;
    const lines = arr(events.combatant).filter((e) => validEvent(e) && e.type === 'combatantinfo' && sourceOf(e) === player.id && Array.isArray(e.auras))
      .map((e) => e.auras.filter(isObj).map((a) => num(a.source) ?? (isObj(a.source) ? num(a.source.id) : null)));
    const ownOnly = (l) => l.length >= 2 && l.every(mine);
    if (buffEvents.some((e) => foreign(sourceOf(e))) || from.some(foreign)) auras.others = true;
    else if (auras.known && from.length >= 2 && from.every((s) => s === player.id)) auras.others = false;
    else if (auras.known && from.every((s) => s === null || mine(s)) && lines.some(ownOnly) && !lines.some((l) => l.some((s) => s !== null && !mine(s)))) {
      auras.others = false;
      auras.fromReport = true;           // decided from the report's other pulls
    }
    // then which raid buffs the report shows at all (its list of abilities: cast on anybody in it)
    if (auras.others === false) {
      auras.inReport = [];
      for (const a of rep.abilities.values()) if (auras.inReport.length < 60 && isRaidBuff(a.id, a.name)) auras.inReport.push({ id: a.id, name: str(a.name) });
    }
  }
  for (const b of buffMap.values()) {
    if (b.open !== null) b.intervals.push({ start: b.open, end: dur });
    const intervals = clip(b.intervals), short = moments(b.intervals, b.key);
    if (b.key === 'amplifyCurse') for (const iv of b.intervals) if (iv.start < 0 && iv.end <= 0 && iv.end >= -PRE_SEC && iv.end > iv.start) short.push({ start: 0, end: 0 });
    if (!intervals.length && !short.length) continue;
    buffs.push({ id: b.id, name: b.name, key: b.key, intervals: short.length ? [...intervals, ...short].sort((x, y) => x.start - y.start || x.end - y.end) : intervals });
    if (!intervals.length) continue;
    auras.list.push({ id: b.id, name: b.name, share: share(intervals), atPull: intervals[0].start === 0, stacks: Math.max(b.most, b.stacks) });
  }

  // ---- debuffs on the boss, by anyone ----
  const bossDebuffs = { known: Array.isArray(events.bossDebuffs), list: [] };
  const main = mainTarget();
  function mainTarget() {
    const sums = new Map();
    for (const d of dmg) if (d.target && d.target.boss) sums.set(place(d.target), (sums.get(place(d.target)) || 0) + d.amount);
    if (sums.size) return [...sums].sort((a, b) => b[1] - a[1])[0][0];
    return bosses.list.length ? bosses.list[0].id + ':1' : null;
  }
  const onBoss = new Map();
  const lines = slice(events.bossDebuffs, debuffTypes).filter((e) => { const tg = targetFor(e); return !!tg && place(tg) === main; });
  const own = (who) => who === player.id || petIds.has(who);
  // each source on its own: who had it up when (sources), and when the player's own was taken off as another put the same on (replaced)
  const bySource = new Map();
  const sourceFor = (id, who) => {
    const k = id + '|' + who;
    if (!bySource.has(k)) bySource.set(k, { id, who, intervals: [], open: null, seen: false });
    return bySource.get(k);
  };
  const same = (a, b) => a === b || (keyOf(a, '') !== null && keyOf(a, '') === keyOf(b, ''));
  for (const e of lines) {
    const id = abilityOf(e), who = sourceOf(e), t = timeOf(e), x = sourceFor(id, who), first = !x.seen;
    x.seen = true;
    if (e.type === 'removedebuff') {
      if (x.open !== null) x.intervals.push({ start: x.open, end: t }); else if (first) x.intervals.push({ start: 0, end: t });
      x.open = null;
      if (own(who) && lines.some((o) => o !== e && !own(sourceOf(o)) && (o.type === 'applydebuff' || o.type === 'refreshdebuff') && same(abilityOf(o), id) && Math.abs(timeOf(o) - t) <= 0.05)) {
        const d = onBoss.get(id) || { replaced: [] };
        if (!onBoss.has(id)) onBoss.set(id, { id, name: abilityName(e), intervals: [], open: null, by: new Set(), seen: false, mine: false, other: false, replaced: d.replaced });
        onBoss.get(id).replaced.push(t);
      }
    } else if (e.type !== 'removedebuffstack' && x.open === null) x.open = e.type === 'applydebuff' || !first ? t : 0;
  }
  for (const e of lines) {
    const id = abilityOf(e);
    const t = timeOf(e);
    if (!onBoss.has(id)) onBoss.set(id, { id, name: abilityName(e), intervals: [], open: null, by: new Set(), seen: false, mine: false, other: false, replaced: [] });
    const d = onBoss.get(id);
    const who = sourceOf(e);
    const first = !d.seen;
    d.seen = true;
    if (!d.name) d.name = abilityName(e);
    if (own(who)) d.mine = true; else d.other = true;
    if (e.type === 'removedebuff') {
      if (d.by.has(who)) d.by.delete(who); else d.by.clear(); // a debuff several players share comes off at once
      if (d.by.size) continue;
      if (d.open !== null) d.intervals.push({ start: d.open, end: t });
      else if (first) d.intervals.push({ start: 0, end: t });
      d.open = null;
    } else if (e.type !== 'removedebuffstack' || d.open === null) {
      if (d.open === null) d.open = e.type === 'applydebuff' || !first ? t : 0;
      if (e.type === 'applydebuff' || !d.by.size) d.by.add(who);
    }
  }
  for (const x of bySource.values()) if (x.open !== null) { x.intervals.push({ start: x.open, end: dur }); x.open = null; }
  for (const d of onBoss.values()) {
    if (d.open !== null) d.intervals.push({ start: d.open, end: dur });
    const intervals = clip(d.intervals);
    if (!intervals.length) continue;
    const sources = [...bySource.values()].filter((x) => x.id === d.id).map((x) => ({ id: x.who, share: share(clip(x.intervals)) }))
      .filter((x) => x.share > 0).sort((a, b) => b.share - a.share);
    bossDebuffs.list.push({ id: d.id, name: d.name, share: share(intervals), mine: d.mine, other: d.other, sources, replaced: [...new Set(d.replaced.map(round))].sort((a, b) => a - b) });
  }
  const isCoe = (id, name) => keyOf(id, name) === 'curseOfElements';
  if (bossDebuffs.known) {
    if (bossDebuffs.list.some((d) => d.other && isCoe(d.id, d.name))) otherCoe = true;
    else if (otherCoe === null && arr(events.debuffIds).some((id) => isCoe(id, ''))) otherCoe = false;
  }

  // ---- health of the main boss ----
  const bossHp = { known: false, list: [] };
  {
    const seen = dmg.filter((d) => d.hp !== null && d.target && place(d.target) === main).map((d) => ({ t: d.t, pct: d.hp }));
    const spread = seen.some((x) => x.pct !== seen[0].pct);
    // always the same number (0, or 100 all along) tells nothing
    if (seen.length && seen.some((x) => x.pct > 0) && (spread || seen.length < 3)) {
      bossHp.known = true;
      const every = Math.max(0.5, dur / (MOST_HP - 2));
      seen.forEach((x, i) => {
        const l = bossHp.list[bossHp.list.length - 1];
        if (l && i < seen.length - 1 && x.t - l.t < every) return;
        if (l && l.t === x.t) l.pct = x.pct; else bossHp.list.push(x);
      });
    }
  }

  // ---- when the demon did something ----
  const petHits = { first: null, last: null, gaps: [] };
  {
    const petTimes = [...damageEvents, ...slice(events.casts, new Set(['cast', 'begincast', 'damage', 'miss']), true)]
      .filter((e) => petIds.has(sourceOf(e)) && e.timestamp >= fight.start && !petIds.has(targetOf(e))).map(timeOf).sort((a, b) => a - b);
    if (petTimes.length) {
      petHits.first = petTimes[0];
      petHits.last = petTimes[petTimes.length - 1];
      const gaps = [];
      [...petTimes, dur].forEach((t, i) => { const from = i ? petTimes[i - 1] : 0; if (t - from > PET_GAP) gaps.push({ from: round(from), to: round(t) }); });
      petHits.gaps = gaps.sort((a, b) => b.to - b.from - (a.to - a.from)).slice(0, 40).sort((a, b) => a.from - b.from);
    }
  }

  // ---- potions, runes, trinkets: instant casts that are none of the Warlock's spells ----
  const used = finalCasts.filter((c) => c.key === null && c.instant && c.id > 0).map((c) => ({ id: c.id, name: c.name, t: c.t }));
  const weapon = combatant ? combatant.weapon : { temporaryEnchant: null, permanentEnchant: null };

  // ---- totals ----
  const totals = { damage: 0, own: 0, pet: 0, boss: 0, byKey: {} };
  const rowFor = (key, name) => {
    if (!Object.hasOwn(totals.byKey, key)) {
      const s = spell(key);
      totals.byKey[key] = { name: (s && s.name) || name, casts: 0, hits: 0, crits: 0, ticks: 0, tickCrits: 0, misses: 0, dmg: 0 };
    }
    return totals.byKey[key];
  };
  for (const c of finalCasts) if (c.status === 'done' && !c.cut) rowFor(c.key ?? other(c.id), c.name).casts++;
  for (const d of dmg) {
    const row = rowFor(d.key, d.name);
    totals.damage += d.amount;
    if (d.pet === null) totals.own += d.amount; else totals.pet += d.amount;
    if (d.target && d.target.boss) totals.boss += d.amount;
    row.dmg += d.amount;
    if (d.hit === 'miss' || d.hit === 'resist' || d.hit === 'immune') row.misses++;
    else if (d.amount > 0 || d.hit !== 'other') {
      if (d.tick) { row.ticks++; if (d.hit === 'crit') row.tickCrits++; }
      else { row.hits++; if (d.hit === 'crit') row.crits++; }
    }
  }

  // Some logs hold no cast lines at all. A hit in the first seconds may belong to a cast before the log's range.
  const noCasts = !castEvents.length && dmg.some((d) => {
    const s = d.pet === null && !d.tick && d.t > 4 ? spell(d.key) : null;
    return !!s && (s.kind === 'direct' || s.hybrid === true);
  });
  if (noCasts) warnings.push('The log has no cast lines for this fight, only damage.');

  if (skipped) warnings.push(`${skipped} log line${skipped === 1 ? '' : 's'} of an unknown kind ${skipped === 1 ? 'was' : 'were'} left out.`);
  if (!combatant) warnings.push('The log has no gear and talent information for this fight.');

  return {
    game: rep.game, code: rep.code, uid: fight.uid, name: fight.name, encounterID: fight.encounterID, kill: fight.kill,
    dur, start: fight.start, size: fight.size, bossPct: fight.bossPct,
    // the fight's own zone (a report can hold several raids); else the report's
    zone: str(fight.zone) || (rep.zone && str(rep.zone.name)) || null,
    player: { id: player.id, name: str(player.name), server: str(player.server) },
    pets, bosses: bosses.list, warlocks, otherCoe, noCasts, debuffsRebuilt, skipped, casts: finalCasts, dmg, debuffs, buffs, mana, deaths, bossHp, petHits, gcd: round(gcd),
    combatant: combatant ? combatant.info : null, auras, bossDebuffs, used, weapon, totals, dps: totals.damage / dur, warnings,
  };
}
