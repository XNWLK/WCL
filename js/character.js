// Who is being compared: build, talents, race and gear, guessed from a log record (or chosen by the visitor).
import { rankOf } from './spells.js';
import { buffsFrom, simBuffs } from './buffs.js';
// Pure functions, no sim files needed: the small tables below are checked against the vendored sim by tools/check-sim.mjs.

/** The sim's ready builds (key, name, demon, sacrificed demon, talents). */
export const BUILDS = [
  { key: 'demo_pact_succ_sb', name: 'Shadow Demo', pet: 'succubus', sacrifice: 'imp',
    talents: { suppression: 1, improvedCorruption: 1, unholyPower: 5, felVitality: 3, demonicEnergies: 2, demonicSacrifice: 1, improvedSayaad: 2, masterSummoner: 2, decimation: 2, demonicBrand: 3, felDomination: 1, soulLink: 1, demonicKnowledge: 3, masterDemonologist: 5, demonicPact: 1, improvedShadowBolt: 5, bane: 5, ruin: 5, agonizingFlames: 3 } },
  { key: 'demo_pact_fire', name: 'Fire Demo', pet: 'imp', sacrifice: 'succubus',
    talents: { suppression: 1, improvedCorruption: 1, unholyPower: 5, improvedImp: 3, felVitality: 3, demonicEnergies: 2, demonicSacrifice: 1, masterSummoner: 2, decimation: 2, demonicBrand: 2, felDomination: 1, soulLink: 1, demonicKnowledge: 3, masterDemonologist: 5, demonicPact: 1, bane: 5, cataclysm: 3, aftermath: 2, ruin: 5, agonizingFlames: 3 } },
  { key: 'destro_incin_succ', name: 'Incinerate Pandemic', pet: 'succubus', sacrifice: null,
    talents: { suppression: 5, improvedCorruption: 5, pandemic: 3, improvedLifeTap: 2, amplifyCurse: 1, malevolence: 2, bane: 5, cataclysm: 3, aftermath: 5, ruin: 5, shadowburn: 1, agonizingFlames: 3, conflagrate: 1, baneOfHavoc: 1, fireAndBrimstone: 3, shadowAndFlame: 5, incinerate: 1 } },
  { key: 'destro_incin_ds', name: 'Incinerate DS', pet: null, sacrifice: 'succubus',
    talents: { suppression: 5, improvedCorruption: 1, improvedLifeTap: 2, demonicEmbrace: 5, felVitality: 3, demonicAegis: 2, demonicSacrifice: 1, bane: 5, cataclysm: 3, aftermath: 4, ruin: 5, shadowburn: 1, agonizingFlames: 3, conflagrate: 1, baneOfHavoc: 1, fireAndBrimstone: 3, shadowAndFlame: 5, incinerate: 1 } },
  { key: 'wrack_ds', name: 'Wrack DS', pet: null, sacrifice: 'imp',
    talents: { suppression: 5, improvedCorruption: 5, improvedLifeTap: 2, pandemic: 3, amplifyCurse: 1, malevolence: 5, siphonLife: 1, nightfall: 2, shadowMastery: 5, soulSiphon: 3, wrack: 1, improvedBaneOfAgony: 2, demonicEmbrace: 5, felVitality: 3, demonicAegis: 2, demonicSacrifice: 1, improvedShadowBolt: 5 } },
];
/** Races the sim knows ('none' = no racial ability). */
export const RACES = [['human', 'Human'], ['gnome', 'Gnome'], ['orc', 'Orc'], ['undead', 'Undead'], ['troll', 'Troll'], ['none', 'Not known']];
/** Gear choices: the sim's three lists (its page starts on Phase 1 BiS since v252), the gear of the log, own values. */
export const GEAR_MODES = [['preBis', 'Pre-BiS'], ['maxBis', 'Max Pre-BiS'], ['p1Bis', 'Phase 1 BiS'], ['log', 'From the log'], ['custom', 'Own values']];
/** Raid buffs, consumables and boss debuffs: those of the log, or the sim's usual set. */
export const BUFF_MODES = [['log', 'From the log'], ['usual', "The sim's usual"]];
export const GEAR_STATS = ['sp', 'shadowSp', 'fireSp', 'hitPct', 'critPct', 'hastePct', 'pierce', 'spellPen', 'int', 'spi', 'sta', 'mp5'];

// key, tree (0 Affliction, 1 Demonology, 2 Destruction), ranks, then the ids a log may carry for it: talent, definition, spell
const TALENT_ROWS = `improvedLifeTap 0 2 105921 135452 18182
suppression 0 5 105925 135456 18174
improvedCorruption 0 5 105924 135455 17810
grimReach 0 2 105923 135454 1225177
soulHarvesting 0 2 105922 135453 437032
improvedDrains 0 3 105920 135451 403511
improvedBaneOfAgony 0 2 105919 135450 18827
felConcentration 0 3 105918 135449 17783
amplifyCurse 0 1 105916 135447 18288
pandemic 0 3 105917 135448 427712
malevolence 0 5 110876 142628 1310949
nightfall 0 2 105914 135445 18094
curseOfExhaustion 0 1 105913 135444 18223
siphonLife 0 1 105912 135443 18265
soulSiphon 0 3 105911 135442 17804
shadowMastery 0 5 105910 135441 18271
wrack 0 1 105909 135440 1316697
improvedHealthFunnel 1 2 105905 135436 18703
improvedImp 1 3 105908 135439 18694
demonicEmbrace 1 5 105907 135438 18697
unholyPower 1 5 105906 135437 18769
demonicAegis 1 2 105902 135433 1235316
improvedVoidwalker 1 3 105904 135435 18705
felVitality 1 3 105903 135434 18731
demonicEnergies 1 2 105899 135430 1225214
improvedSayaad 1 3 105901 135432 18754
demonicSacrifice 1 1 105900 135431 18788
masterSummoner 1 2 105898 135429 18709
decimation 1 2 105897 135428 440870
felDomination 1 1 105895 135426 18708
demonicBrand 1 3 105896 135427 1293695
improvedFelhunter 1 3 105894 135425 1225217
soulLink 1 1 105892 135423 19028
demonicKnowledge 1 3 105893 135424 412732
masterDemonologist 1 5 105891 135422 23785
demonicPact 1 1 105890 135421 425464
destructiveReach 2 2 105881 135412 17917
improvedShadowBolt 2 5 105889 135420 17793
bane 2 5 105888 135419 17788
moltenSkin 2 5 105885 135416 1225220
cataclysm 2 3 105887 135418 17778
aftermath 2 5 105886 135417 18119
ruin 2 5 105883 135414 17959
shadowburn 2 1 105884 135415 17877
intensity 2 3 105882 135413 18135
agonizingFlames 2 3 105879 135410 17927
conflagrate 2 1 105880 135411 1293817
pyroclasm 2 2 105878 135409 18073
baneOfHavoc 2 1 105876 135407 1225228
fireAndBrimstone 2 3 105877 135408 412751
shadowAndFlame 2 5 105875 135406 426316
incinerate 2 1 105874 135405 412758`;
/** key -> { key, tree, ranks, wid } */
export const TALENTS = new Map();
const TALENT_BY_ID = new Map();
for (const line of TALENT_ROWS.split(/\r?\n/)) {
  const [key, tree, ranks, ...ids] = line.split(' ');
  TALENTS.set(key, { key, tree: +tree, ranks: +ranks, wid: +ids[0] });
  for (const id of ids) TALENT_BY_ID.set(+id, key);
}
const POINTS = 51;

const isObj = (x) => x !== null && typeof x === 'object';
const toNum = (x) => (typeof x === 'number' || (typeof x === 'string' && x.trim() !== '') ? Number(x) : NaN);
const buildOf = (key) => BUILDS.find((b) => b.key === key) || null;

/** Points per tree of a talent table: [Affliction, Demonology, Destruction]. */
export function talentSplit(talents) {
  const out = [0, 0, 0];
  if (isObj(talents)) for (const k of Object.keys(talents)) { const t = TALENTS.get(k), p = toNum(talents[k]); if (t && p > 0) out[t.tree] += p; }
  return out;
}

// ---------- which fights the sim covers ----------
/** Why the sim does not cover this fight ('' = it does). */
export function simWhyNot(record) {
  if (!isObj(record)) return 'There is no fight to compare.';
  if (record.game !== 'forever') return 'The sim only covers WoW: Forever. Other versions of the game have other spells and talents.';
  if (!(Number(record.dur) >= 5)) return 'This fight is too short to compare.';
  const lv = levelOf(record);
  if (lv.sure && lv.level < MAX_LEVEL) return lv.text;
  return '';
}
export function simSupported(record) { return simWhyNot(record) === ''; }

// ---------- level ----------
const MAX_LEVEL = 60;
// Spells a level-60 player keeps at the highest rank. Not Life Tap and curses (lower ranks are cast on purpose), which only
// show that a level has been reached.
const FULL_RANK = new Set(['shadowBolt', 'immolate', 'corruption', 'baneOfAgony', 'searingPain', 'soulFire', 'deathCoil', 'shadowburn', 'incinerate', 'siphonLife', 'drainLife']);
/**
 * The level of the character: from the talent points (points = level - 9), else from the ranks of the spells used.
 * -> { level: 10..60 | null, sure, text }. sure and below 60: the sim does not cover it. Not sure: compare, but say text.
 */
export function levelOf(record) {
  const info = isObj(record) && isObj(record.combatant) ? record.combatant : null, read = readTalents(info ? info.talents : null);
  if (read && read.points >= POINTS) return { level: MAX_LEVEL, sure: true, text: '' };
  if (read && read.points >= 1) {
    const level = read.points + 9;
    return { level, sure: true, text: `This Warlock had ${read.points} talent point${read.points === 1 ? '' : 's'}, so about level ${level}: the sim only knows level 60.` };
  }
  // Per spell: the highest rank used, and how often the spell was used at all.
  const used = new Map();
  const see = (key, id) => {
    const r = typeof key === 'string' ? rankOf(key, id) : null;
    if (!r) return;
    const u = used.get(key);
    if (!u) used.set(key, { n: 1, best: r }); else { u.n++; if (r.level > u.best.level) u.best = r; }
  };
  const rows = (x) => (isObj(record) && Array.isArray(record[x]) ? record[x] : []);
  for (const c of rows('casts')) if (c && c.status !== 'stopped') see(c.key, c.id);
  for (const d of rows('dmg')) if (d && (d.pet === null || d.pet === undefined)) see(d.key, d.id);
  let floor = 1, ceiling = MAX_LEVEL + 1, clear = 0, last = 0, top = 0;
  for (const [key, u] of used) {
    floor = Math.max(floor, u.best.level);                         // this rank can be cast, so at least this level
    if (!FULL_RANK.has(key) || u.n < 2) continue;
    if (u.best.next === null) { if (u.best.level === MAX_LEVEL) top++; continue; }
    ceiling = Math.min(ceiling, u.best.next);
    if (u.best.next <= 54) clear++; else if (u.best.next === MAX_LEVEL) last++;
  }
  const low = Math.min(floor, ceiling - 1);
  if (clear >= 2 && floor < 54) return { level: low, sure: true, text: floor < ceiling ? `The spell ranks used are those of about level ${floor} to ${ceiling - 1}: the sim only knows level 60.` : `The spell ranks used are those of about level ${floor}: the sim only knows level 60.` };
  if (clear >= 1 || (last >= 1 && !top)) return { level: null, sure: false, text: 'Some spells were cast at a lower rank than a level 60 Warlock has. If this Warlock was not level 60, the comparison is not fair: the sim only knows level 60.' };
  return { level: top ? MAX_LEVEL : null, sure: top > 0, text: '' };
}

// ---------- talents out of a log ----------
// Forever logs: [{ id, rank, nodeID }], nodeID being the sim's talent id. Other formats seen or thinkable: per-tree totals ([{id: 35}, {id: 11}, {id: 5}], [35, 11, 5], "35/11/5"), or one entry per talent
// with one of its ids and (perhaps) its rank. Anything else -> null.
/** -> { talents|null, split: [a, d, x]|null, seen|null, points|null } or null. talents only when exactly 51 known points. */
export function readTalents(raw) {
  try { return readTalentsInner(raw, 0); } catch { return null; }
}
function readTalentsInner(raw, depth) {
  if (raw == null || depth > 3) return null;
  if (typeof raw === 'string') {
    const m = /^\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*$/.exec(raw);
    return m ? splitResult([+m[1], +m[2], +m[3]]) : null;
  }
  if (!isObj(raw)) return null;
  const list = Array.isArray(raw) ? raw : null;
  if (list && list.length === 3) {
    const three = list.map((e) => toNum(isObj(e) ? (e.points ?? e.id) : e));
    if (three.every((n) => Number.isInteger(n) && n >= 0 && n <= POINTS + 10)) return splitResult(three);
  }
  const points = new Map();
  let ranksKnown = true, strange = 0;                           // strange: points in talents that are not on the list
  const note = (id, rank) => {
    const key = TALENT_BY_ID.get(id);
    if (!key) return false;
    const max = TALENTS.get(key).ranks;
    let p = toNum(rank);
    if (p === 0) return true;                                    // not taken
    if (!Number.isInteger(p) || p < 1) { p = max; if (max > 1) ranksKnown = false; }
    points.set(key, Math.min(max, Math.max(points.get(key) || 0, p)));
    return true;
  };
  if (list) {
    for (const e of list.slice(0, 300)) {
      if (!isObj(e)) { note(toNum(e)); continue; }
      const rank = e.rank ?? e.points ?? e.ranks ?? e.currentRank ?? e.pointsSpent;
      let hit = false;
      for (const f of ['nodeID', 'id', 'talentID', 'talentId', 'definitionID', 'definitionId', 'spellID', 'spellId', 'guid', 'abilityGameID', 'entryID']) if ((hit = note(toNum(e[f]), rank))) break;
      if (!hit && Number.isInteger(toNum(rank)) && toNum(rank) > 0 && toNum(rank) <= 5) strange += toNum(rank);
    }
  } else {
    for (const f of ['talents', 'talentTree', 'trees', 'list']) if (raw[f] != null) { const r = readTalentsInner(raw[f], depth + 1); if (r) return r; }
    for (const k of Object.keys(raw).slice(0, 300)) note(toNum(k), isObj(raw[k]) ? raw[k].rank ?? raw[k].points : raw[k]);
  }
  if (!points.size) return null;
  const talents = {};
  for (const [k, p] of [...points].sort((a, b) => (a[0] < b[0] ? -1 : 1))) talents[k] = p;
  const split = talentSplit(talents), total = split[0] + split[1] + split[2];
  const sum = ranksKnown ? total + strange : null;
  if (ranksKnown && total === POINTS && !strange) return { talents, split, seen: talents, points: sum };
  return { talents: null, split: null, seen: talents, points: sum };        // some of them: good for choosing the build, not for playing them
}
function splitResult(s) { const t = s[0] + s[1] + s[2]; return t >= 1 && t <= POINTS + 10 ? { talents: null, split: s, seen: null, points: t } : null; }

// ---------- evidence ----------
function emptyEvidence() { return { casts: new Map(), dmg: new Map(), buffs: new Set(), pets: new Map(), incubus: false, seconds: 0 }; }
function addEvidence(ev, record) {
  if (!isObj(record)) return ev;
  ev.seconds += Math.max(0, Number(record.dur) || 0);
  const by = isObj(record.totals) && isObj(record.totals.byKey) ? record.totals.byKey : {};
  const casts = new Map();
  for (const c of Array.isArray(record.casts) ? record.casts : []) if (c && typeof c.key === 'string' && c.status !== 'stopped') casts.set(c.key, (casts.get(c.key) || 0) + 1);
  for (const k of Object.keys(by)) {
    const r = by[k];
    if (!isObj(r)) continue;
    if (Number(r.dmg) > 0) ev.dmg.set(k, (ev.dmg.get(k) || 0) + Number(r.dmg));
    if (Number(r.casts) > (casts.get(k) || 0)) casts.set(k, Number(r.casts));
  }
  for (const [k, n] of casts) ev.casts.set(k, (ev.casts.get(k) || 0) + n);
  for (const b of Array.isArray(record.buffs) ? record.buffs : []) if (b && typeof b.key === 'string') ev.buffs.add(b.key);
  const auras = isObj(record.combatant) && Array.isArray(record.combatant.auras) ? record.combatant.auras : [];
  const during = isObj(record.auras) && Array.isArray(record.auras.list) ? record.auras.list : [];
  for (const a of [...auras, ...during]) if (a && AURA_IDS.has(toNum(a.id))) ev.buffs.add(AURA_IDS.get(toNum(a.id)));
  for (const d of Array.isArray(record.debuffs) ? record.debuffs : []) if (d && typeof d.key === 'string') ev.buffs.add(d.key);
  if (Array.isArray(record.pets)) for (const p of record.pets) {
    const m = /^(imp|succubus|incubus|felhunter|voidwalker)$/.exec(p && typeof p.kind === 'string' ? p.kind.toLowerCase() : '');
    if (!m) continue;
    if (m[0] === 'incubus') ev.incubus = true;
    const kind = m[0] === 'incubus' ? 'succubus' : m[0];         // the same demon in another shape
    ev.pets.set(kind, (ev.pets.get(kind) || 0) + 1);
  }
  return ev;
}
const AURA_IDS = new Map([[18789, 'sacrificedImp'], [18791, 'sacrificedSuccubus'], [18790, 'sacrificedVoidwalker'], [18792, 'sacrificedFelhunter'],
  [23759, 'masterDemonologistFire'], [23761, 'masterDemonologistShadow'], [20572, 'bloodFury'], [20554, 'berserking'], [1259821, 'eureka']]);

function petSeen(ev) {
  const d = (k) => ev.dmg.get(k) || 0;
  if (d('firebolt') > 0 && d('firebolt') >= d('lashOfPain') + d('petMelee')) return 'imp';
  if (d('lashOfPain') > 0) return 'succubus';
  if (d('firebolt') > 0) return 'imp';
  if (ev.buffs.has('masterDemonologistFire')) return 'imp';
  if (ev.buffs.has('masterDemonologistShadow')) return 'succubus';
  if (d('petMelee') > 0 || d('petOther') > 0) { const best = [...ev.pets].sort((a, b) => b[1] - a[1])[0]; return best ? best[0] : 'other'; }
  return null;
}
function sacrificeSeen(ev) {
  for (const p of ['imp', 'succubus', 'voidwalker', 'felhunter']) if (ev.buffs.has('sacrificed' + p[0].toUpperCase() + p.slice(1))) return p;
  return null;
}
// The build the spells speak for: { key, sure }.
function fromSpells(ev, pet, sac) {
  const c = (k) => ev.casts.get(k) || 0, d = (k) => ev.dmg.get(k) || 0;
  const used = (k) => c(k) >= 2 || d(k) > 0;
  const wrack = Math.max(c('wrack'), d('wrack') > 0 ? 1 : 0), inc = Math.max(c('incinerate'), d('incinerate') > 0 ? 1 : 0);
  if (wrack && wrack >= inc) return { key: 'wrack_ds', sure: !pet };
  if (inc) return pet ? { key: 'destro_incin_succ', sure: pet === 'succubus' } : { key: 'destro_incin_ds', sure: sac === 'succubus' || ev.seconds >= 30 };
  const brand = used('demonicBrand') || ev.buffs.has('demonicBrand');
  if (pet === 'imp') return { key: 'demo_pact_fire', sure: (brand || sac === 'succubus') && c('searingPain') >= c('shadowBolt') };
  if (pet) return c('searingPain') > 2 * c('shadowBolt') && c('searingPain') >= 8 ? { key: 'demo_pact_fire', sure: false } : { key: 'demo_pact_succ_sb', sure: pet === 'succubus' && (brand || sac === 'imp') && used('shadowBolt') };
  if (d('conflagrate') > 0 || c('conflagrate') > 0) return { key: 'destro_incin_ds', sure: false };
  if (c('searingPain') > c('shadowBolt') || c('soulFire') > 3) return { key: 'demo_pact_fire', sure: false };
  if (used('shadowBolt')) return { key: 'demo_pact_succ_sb', sure: false };
  if (used('siphonLife') || used('drainLife') || used('drainSoul')) return { key: 'wrack_ds', sure: false };
  return { key: 'demo_pact_succ_sb', sure: false, nothing: true };
}

// Auras that only come with a demon that is out.
const DEMON_AURAS = new Set([23759, 23760, 23761, 23762, 23785, 25228, 412732, 412735, 1243120, 425464]);
const DEMON_AURA_NAMES = new Set(['master demonologist', 'soul link', 'demonic knowledge', 'demonic pact']);
const DEMON_LEAST = 20;                                           // seconds: in a shorter fight a demon may not have hit yet
/**
 * The demon was forgotten: the build has one and the log says there was none. Only when the log can tell: talents and buffs
 * are known, no sacrifice and no aura of a demon is among them, nothing a demon did is in the log, and either the log lists
 * no demon of this player for the fight, or other fights of the same report (others) do hold its damage, so that its events
 * are not simply missing.
 */
function demonForgotten(record, build, talents, pet, sac, others) {
  if (!build.pet || pet || sac || !talents || (talents.demonicSacrifice && !talents.demonicPact)) return false;
  if (!isObj(record.auras) || record.auras.known !== true || !(Number(record.dur) >= DEMON_LEAST)) return false;
  const dmg = Array.isArray(record.dmg) ? record.dmg.filter(isObj) : [], hits = isObj(record.petHits) ? record.petHits : {};
  if (!dmg.length || dmg.some((d) => d.pet !== null && d.pet !== undefined) || (isObj(record.totals) && Number(record.totals.pet) > 0) || Number.isFinite(hits.first)) return false;
  const info = isObj(record.combatant) && Array.isArray(record.combatant.auras) ? record.combatant.auras : [];
  const auras = [...info, ...(Array.isArray(record.auras.list) ? record.auras.list : []), ...(Array.isArray(record.buffs) ? record.buffs : [])].filter(isObj);
  if (auras.some((a) => DEMON_AURAS.has(toNum(a.id)) || (typeof a.name === 'string' && DEMON_AURA_NAMES.has(a.name.trim().toLowerCase())))) return false;
  const listed = Array.isArray(record.pets) && record.pets.length > 0;
  return !listed || others.some((r) => isObj(r.totals) && Number(r.totals.pet) > 0);
}

const PET_NAME = { imp: 'Imp', succubus: 'Succubus', felhunter: 'Felhunter', voidwalker: 'Voidwalker' };

/**
 * The character of a record, as far as the log tells. records (optional) = more fights of the same player: what one fight
 * does not show (race, build) may be in another one.
 */
export function guessCharacter(record, { records } = {}) {
  const notes = [], sure = { build: false, talents: false, gear: false, race: false };
  const mine = isObj(record) ? record : {};
  const ev = addEvidence(emptyEvidence(), mine);
  const same = (r) => isObj(r) && r !== record && isObj(r.player) && isObj(mine.player) && r.player.id === mine.player.id && (!r.code || r.code === mine.code);
  const all = addEvidence(emptyEvidence(), mine);
  for (const r of Array.isArray(records) ? records : []) if (same(r)) addEvidence(all, r);

  const pet = petSeen(ev), sac = sacrificeSeen(ev) || null;
  let spells = fromSpells(ev, pet, sac);
  if (spells.nothing || (!spells.sure && ev.seconds < 30)) {    // too little in this fight: ask the other fights
    const wide = fromSpells(all, petSeen(all), sacrificeSeen(all));
    if (!wide.nothing) spells = { key: wide.key, sure: false };
  }
  const read = readTalents(isObj(mine.combatant) ? mine.combatant.talents : null);
  let key = spells.key, talents = null;
  if (read && read.seen) {
    const score = (b) => Object.keys(read.seen).reduce((n, k) => n + Math.min(read.seen[k], b.talents[k] || 0), 0) + (pet && b.pet === pet ? 0.5 : 0) + (b.key === spells.key ? 0.25 : 0);
    const ranked = BUILDS.map((b) => ({ b, s: score(b) })).sort((x, y) => y.s - x.s);
    key = ranked[0].b.key;
    talents = read.talents;
    sure.talents = !!talents;
    sure.build = !!talents && ranked[0].s >= 40;
    if (!talents) notes.push('Only a part of the talents is known: the sim uses the talents of the build.');
    if (talents && !sure.build) notes.push(`Your talents (${read.split.join('/')}) are closest to the build ${buildOf(key).name}; the sim plays your talents with that build's priority list.`);
  } else if (read && read.split) {
    const away = (b) => talentSplit(b.talents).reduce((n, p, i) => n + Math.abs(p - read.split[i]), 0);
    const least = Math.min(...BUILDS.map(away));
    if (away(buildOf(key)) > least + 4) key = BUILDS.find((b) => away(b) === least).key;
    sure.build = least <= 6 && (spells.sure || key !== spells.key) && away(buildOf(key)) <= 6;
    notes.push(`The log only holds the points per talent tree (${read.split.join('/')}): the sim uses the talents of the build ${buildOf(key).name}.`);
  } else {
    sure.build = spells.sure;
    notes.push('The log holds no talents: the sim uses the talents of the build.');
  }
  const build = buildOf(key);
  if (spells.nothing && !sure.build) notes.push('Too little was cast to tell the build: please choose it.');
  else if (!sure.build) notes.push(`The build is a guess from the spells used: ${build.name}.`);

  let race = 'none';
  const seen = (k) => all.buffs.has(k) || all.casts.has(k) || all.dmg.has(k);
  if (seen('bloodFury')) race = 'orc'; else if (seen('berserking')) race = 'troll'; else if (seen('eureka')) race = 'gnome'; else if (seen('touchOfTheGrave')) race = 'undead';
  sure.race = race !== 'none';
  if (!sure.race) notes.push('Your race is not known from the log: the sim uses no racial ability.');

  if (pet && pet !== 'other' && build.pet !== pet) notes.push(`Your ${pet === 'succubus' && ev.incubus ? 'Incubus' : PET_NAME[pet]} was out; ${build.name} is played with ${build.pet ? 'the ' + PET_NAME[build.pet] : 'no demon'} in the sim${talents ? ' by default, here with yours' : ''}.`);
  const forgotten = demonForgotten(mine, build, talents, pet, sac, (Array.isArray(records) ? records : []).filter(same));
  if (!pet && build.pet && ev.seconds >= 30 && !forgotten) notes.push(`No demon did damage; the sim's ${build.name} has the ${PET_NAME[build.pet]} out${talents ? ' by default, here none' : ''}.`);

  const lv = levelOf(mine);
  if (lv.text) notes.push(lv.text);

  const items = [];
  const gearList = isObj(mine.combatant) && Array.isArray(mine.combatant.gear) ? mine.combatant.gear : [];
  for (const g of gearList.slice(0, 24)) {
    if (!isObj(g)) continue;
    const id = toNum(g.id), enchant = toNum(g.enchant);
    if (Number.isInteger(id) && id > 0 && id < 1e9) items.push({ slot: Number.isInteger(toNum(g.slot)) ? toNum(g.slot) : null, id, enchant: Number.isInteger(enchant) && enchant > 0 && enchant < 1e9 ? enchant : 0, ilvl: toNum(g.ilvl) > 0 ? toNum(g.ilvl) : 0 });
  }
  const gearKnown = items.length >= 8;
  sure.gear = items.length >= 12;
  notes.push(gearKnown ? 'Gear: what you wore in the log.' : `Gear: not in the log; the sim uses its Pre-BiS gear for ${build.name}.`);
  const buffs = buffsFrom(mine), buffMode = buffs.known ? 'log' : 'usual', buffNotes = buffNotesOf(buffMode, buffs);
  notes.push(...buffNotes);

  return { buildKey: key, buildName: build.name, talents, race, gear: null, gearMode: gearKnown ? 'log' : 'preBis', items: gearKnown ? items : null,
    buffMode, buffs, buffNotes, pet: forgotten ? build.pet : pet === 'other' ? null : pet, demonMissing: forgotten, sacrifice: sac || (talents && talents.demonicSacrifice && ev.seconds >= 30 && build.sacrifice !== pet ? build.sacrifice : null), sure, notes };
}

function buffNotesOf(mode, buffs) {
  if (mode === 'log') return ['Raid buffs, consumables and boss debuffs: those of the log.', ...buffs.notes];
  return buffs && buffs.known ? ['Raid buffs, consumables and boss debuffs: the sim\'s usual ones, not those of the log.'] : buffs && buffs.notes.length ? buffs.notes.slice() : ['Raid buffs, consumables and boss debuffs: the sim\'s usual ones.'];
}

/** A full character from some choices (and a guessed one as the base). Everything is checked; unknown values keep the base's. */
export function makeCharacter(overrides, base) {
  const o = isObj(overrides) ? overrides : {}, b = isObj(base) ? base : {};
  const chosen = buildOf(o.buildKey), build = chosen || buildOf(b.buildKey) || BUILDS[0];
  const out = { buildKey: build.key, buildName: build.name, talents: null, race: 'none', gear: null, gearMode: 'preBis', items: Array.isArray(b.items) && b.items.length ? b.items.slice() : null,
    pet: PET_NAME[b.pet] ? b.pet : null, sacrifice: PET_NAME[b.sacrifice] ? b.sacrifice : null,
    sure: { build: false, talents: false, gear: false, race: false, ...(isObj(b.sure) ? b.sure : {}) }, notes: Array.isArray(b.notes) ? b.notes.filter((n) => typeof n === 'string') : [] };
  const raceOk = (r) => RACES.some(([k]) => k === r);
  if (raceOk(b.race)) out.race = b.race;
  if (raceOk(o.race)) { out.race = o.race; out.sure.race = o.race !== 'none'; }
  const cleanTalents = (t) => {
    if (!isObj(t)) return null;
    const r = {};
    for (const [k, d] of TALENTS) { const p = Object.prototype.hasOwnProperty.call(t, k) ? Math.floor(toNum(t[k])) : 0; if (p > 0) r[k] = Math.min(d.ranks, p); }
    return Object.keys(r).length ? r : null;
  };
  if (o.talents !== undefined) out.talents = cleanTalents(o.talents);
  else if (!chosen || chosen.key === b.buildKey) out.talents = cleanTalents(b.talents);   // another build chosen: that build's own talents
  out.sure.talents = !!out.talents && (o.talents !== undefined || !!out.sure.talents);
  if (chosen) out.sure.build = true;
  for (const f of ['pet', 'sacrifice']) if (o[f] !== undefined) out[f] = PET_NAME[o[f]] ? o[f] : null;
  out.demonMissing = b.demonMissing === true && !!out.talents && out.pet !== null && out.pet === b.pet;
  const modeOk = (m) => GEAR_MODES.some(([k]) => k === m);
  const gear = isObj(o.gear) ? o.gear : o.gear === undefined && isObj(b.gear) ? b.gear : null;
  if (gear) {
    out.gear = { critIncludesAll: !!gear.critIncludesAll };
    for (const k of GEAR_STATS) { const v = toNum(gear[k]); out.gear[k] = Number.isFinite(v) ? Math.max(0, Math.min(5000, v)) : 0; }
  }
  const mode = modeOk(o.gearMode) ? o.gearMode : isObj(o.gear) ? 'custom' : modeOk(b.gearMode) ? b.gearMode : 'preBis';
  out.gearMode = (mode === 'custom' && !out.gear) || (mode === 'log' && !out.items) ? 'preBis' : mode;
  // buffs: what the record showed stays with the character, so the visitor can go back and forth
  const strings = (l) => (Array.isArray(l) ? l.filter((n) => typeof n === 'string') : []);
  const sb = simBuffs(b.buffs);
  out.buffs = sb ? { known: true, ...sb, on: strings(b.buffs.on), off: strings(b.buffs.off), unknown: strings(b.buffs.unknown), notes: strings(b.buffs.notes) }
    : isObj(b.buffs) ? { known: false, notes: strings(b.buffs.notes), on: [], off: [], unknown: [] } : null;
  const want = BUFF_MODES.some(([k]) => k === o.buffMode) ? o.buffMode : BUFF_MODES.some(([k]) => k === b.buffMode) ? b.buffMode : 'log';
  out.buffMode = want === 'log' && sb ? 'log' : 'usual';
  const oldNotes = strings(b.buffNotes);
  out.buffNotes = buffNotesOf(out.buffMode, out.buffs);
  out.notes = [...out.notes.filter((n) => !oldNotes.includes(n)), ...out.buffNotes];
  if (o.gearMode !== undefined || o.gear !== undefined) out.sure.gear = out.gearMode === 'custom' || (out.gearMode === 'log' && out.items.length >= 12);
  return out;
}

/** What the sim needs of a character, in a fixed order (also the cache key). */
export function simCharacter(character) {
  const c = makeCharacter({}, character), out = { buildKey: c.buildKey, race: c.race, gearMode: c.gearMode };
  if (c.talents) { out.talents = c.talents; out.pet = c.pet; out.sacrifice = c.sacrifice; if (c.demonMissing) out.demonMissing = true; }
  if (c.buffMode === 'log') out.buffs = simBuffs(c.buffs);
  if (c.gearMode === 'custom') out.gear = c.gear;
  if (c.gearMode === 'log') out.items = c.items.map((i) => ({ id: Number(i && i.id) || 0, enchant: Number(i && i.enchant) || 0, ilvl: Number(i && i.ilvl) || 0 })).sort((x, y) => x.id - y.id || x.enchant - y.enchant);
  return out;
}
