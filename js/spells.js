// Warlock spells: the ids of every rank (WoW Forever and Classic) -> one key per spell. The keys are the ones of the sim.
// No other file is needed, so the page can name spells before the sim is loaded.
// Log content is untrusted: ids and names are only ever looked up in Maps.

// kind: 'direct' | 'dot' | 'channel' | 'curse' | 'bane' | 'utility' | 'pet' | 'aura' (aura: only ever seen as a buff / debuff / proc)
// duration, tickEvery in seconds (for `lowRanks`: shorter at low ranks, { id: seconds }); cast = base cast time (a fallback:
// talents and haste make it shorter); cd = cooldown; offGcd = no global cooldown; hybrid = a direct hit and a DoT.
// forever: exists in WoW Forever only. names: every English name the game uses for it.
const LIST = {
  shadowBolt: { name: 'Shadow Bolt', kind: 'direct', school: 'shadow', cast: 3, ids: [686, 695, 705, 1088, 1106, 7641, 11659, 11660, 11661, 25307] },
  immolate: { name: 'Immolate', kind: 'dot', hybrid: true, school: 'fire', cast: 2, duration: 15, tickEvery: 3, ids: [348, 707, 1094, 2941, 11665, 11667, 11668, 25309] },
  corruption: { name: 'Corruption', kind: 'dot', school: 'shadow', cast: 2, duration: 18, tickEvery: 3, lowRanks: { 172: 12, 6222: 15 }, ids: [172, 6222, 6223, 7648, 11671, 11672, 25311] },
  baneOfAgony: { name: 'Bane of Agony', kind: 'bane', school: 'shadow', cast: 0, duration: 24, tickEvery: 2, names: ['Curse of Agony'], ids: [980, 1014, 6217, 11711, 11712, 11713] },
  baneOfDoom: { name: 'Bane of Doom', kind: 'bane', school: 'shadow', cast: 0, duration: 60, tickEvery: 60, cd: 60, names: ['Curse of Doom'], effects: ['Bane of Doom Effect', 'Curse of Doom Effect'], ids: [603, 18662] },
  baneOfHavoc: { name: 'Bane of Havoc', kind: 'bane', school: 'shadow', cast: 0, duration: 300, forever: true, ids: [1225228, 1243338, 1243339, 1324473] },
  searingPain: { name: 'Searing Pain', kind: 'direct', school: 'fire', cast: 1.5, ids: [5676, 17919, 17920, 17921, 17922, 17923] },
  soulFire: { name: 'Soul Fire', kind: 'direct', school: 'fire', cast: 6, cd: 60, ids: [6353, 17924] },
  deathCoil: { name: 'Death Coil', kind: 'direct', school: 'shadow', cast: 0, cd: 120, ids: [6789, 17925, 17926] },
  shadowburn: { name: 'Shadowburn', kind: 'direct', school: 'shadow', cast: 0, cd: 15, ids: [17877, 18867, 18868, 18869, 18870, 18871] },
  conflagrate: { name: 'Conflagrate', kind: 'direct', school: 'fire', cast: 0, cd: 10, ids: [17962, 18930, 18931, 18932, 1293817, 1293818] },
  incinerate: { name: 'Incinerate', kind: 'direct', school: 'fire', cast: 2.5, forever: true, ids: [412758, 1293812, 1293813] },
  siphonLife: { name: 'Siphon Life', kind: 'dot', school: 'shadow', cast: 0, duration: 30, tickEvery: 3, ids: [18265, 18879, 18880, 18881] },
  drainLife: { name: 'Drain Life', kind: 'channel', school: 'shadow', cast: 0, duration: 5, tickEvery: 1, ids: [689, 699, 709, 7651, 11699, 11700] },
  drainSoul: { name: 'Drain Soul', kind: 'channel', school: 'shadow', cast: 0, duration: 15, tickEvery: 3, ids: [1120, 8288, 8289, 11675] },
  wrack: { name: 'Wrack', kind: 'channel', school: 'shadow', cast: 0, duration: 6, tickEvery: 1, forever: true, ids: [1316697] },
  rainOfFire: { name: 'Rain of Fire', kind: 'channel', school: 'fire', cast: 0, duration: 8, tickEvery: 2, ids: [5740, 6219, 11677, 11678, 1282380, 1282381, 1282383, 1282384, 1282385] },
  hellfire: { name: 'Hellfire', kind: 'channel', school: 'fire', cast: 0, duration: 15, tickEvery: 1, effects: ['Hellfire Effect'], ids: [1949, 11683, 11684, 5857, 11681, 11682] },
  curseOfElements: { name: 'Curse of the Elements', kind: 'curse', school: 'shadow', cast: 0, duration: 300, ids: [440892, 1311676, 1311677, 1311680, 1490, 11721, 11722] },
  curseOfRecklessness: { name: 'Curse of Recklessness', kind: 'curse', school: 'shadow', cast: 0, duration: 120, ids: [704, 7658, 7659, 11717] },
  curseOfShadow: { name: 'Curse of Shadow', kind: 'curse', school: 'shadow', cast: 0, duration: 300, ids: [17862, 17937] },
  curseOfTongues: { name: 'Curse of Tongues', kind: 'curse', school: 'shadow', cast: 0, duration: 30, ids: [1714, 11719] },
  curseOfWeakness: { name: 'Curse of Weakness', kind: 'curse', school: 'shadow', cast: 0, duration: 120, ids: [702, 1108, 6205, 7646, 11707, 11708] },
  curseOfExhaustion: { name: 'Curse of Exhaustion', kind: 'curse', school: 'shadow', cast: 0, duration: 12, ids: [18223] },
  curseOfIdiocy: { name: 'Curse of Idiocy', kind: 'curse', school: 'shadow', cast: 0, duration: 120, ids: [1010] },
  lifeTap: { name: 'Life Tap', kind: 'utility', school: 'shadow', cast: 0, ids: [1454, 1455, 1456, 11687, 11688, 11689] },
  darkPact: { name: 'Dark Pact', kind: 'utility', school: 'shadow', cast: 0, ids: [18220, 18937, 18938] },
  fear: { name: 'Fear', kind: 'utility', school: 'shadow', cast: 1.5, ids: [5782, 6213, 6215] },
  howlOfTerror: { name: 'Howl of Terror', kind: 'utility', school: 'shadow', cast: 2, ids: [5484, 17928] },
  banish: { name: 'Banish', kind: 'utility', school: 'shadow', cast: 1.5, ids: [710, 18647] },
  healthFunnel: { name: 'Health Funnel', kind: 'channel', school: 'shadow', cast: 0, duration: 10, tickEvery: 1, ids: [755, 3698, 3699, 3700, 11693, 11694, 11695] },
  shadowWard: { name: 'Shadow Ward', kind: 'utility', school: 'shadow', cast: 0, ids: [6229, 11739, 11740, 28610] },
  amplifyCurse: { name: 'Amplify Curse', kind: 'utility', school: 'shadow', cast: 0, cd: 180, offGcd: true, ids: [18288] },
  felDomination: { name: 'Fel Domination', kind: 'utility', school: 'shadow', cast: 0, offGcd: true, ids: [18708] },
  demonicSacrifice: { name: 'Demonic Sacrifice', kind: 'utility', school: 'shadow', cast: 0, ids: [18788] },
  soulLink: { name: 'Soul Link', kind: 'utility', school: 'shadow', cast: 0, ids: [19028, 25228] },
  summonImp: { name: 'Summon Imp', kind: 'utility', school: 'shadow', cast: 10, ids: [688] },
  summonVoidwalker: { name: 'Summon Voidwalker', kind: 'utility', school: 'shadow', cast: 10, ids: [697] },
  summonSuccubus: { name: 'Summon Succubus', kind: 'utility', school: 'shadow', cast: 10, ids: [712] },
  summonIncubus: { name: 'Summon Incubus', kind: 'utility', school: 'shadow', cast: 10, ids: [713] },
  summonFelhunter: { name: 'Summon Felhunter', kind: 'utility', school: 'shadow', cast: 10, ids: [691] },
  inferno: { name: 'Inferno', kind: 'utility', school: 'shadow', cast: 2, ids: [1122] },
  bloodFury: { name: 'Blood Fury', kind: 'utility', school: 'physical', cast: 0, duration: 15, offGcd: true, ids: [20572] },
  berserking: { name: 'Berserking', kind: 'utility', school: 'physical', cast: 0, duration: 15, offGcd: true, ids: [20554] },
  eureka: { name: 'Eureka!', kind: 'utility', school: 'physical', cast: 0, duration: 8, offGcd: true, forever: true, ids: [1259821] },
  shoot: { name: 'Shoot', kind: 'utility', school: 'physical', cast: 0, offGcd: true, ids: [5019] },
  // seen as buffs, debuffs and procs
  touchOfTheGrave: { name: 'Touch of the Grave', kind: 'aura', school: 'shadow', forever: true, ids: [1260189, 1260198, 1260201] },
  demonicBrand: { name: 'Demonic Brand', kind: 'aura', school: 'shadow', duration: 10, forever: true, ids: [1293695, 1293696, 1293697, 1293698, 1293699] },
  isb: { name: 'Improved Shadow Bolt', kind: 'aura', school: 'shadow', duration: 12, names: ['Shadow Vulnerability'], ids: [17794, 17797, 17798, 17799, 17800] },
  shadowTrance: { name: 'Shadow Trance', kind: 'aura', school: 'shadow', duration: 10, ids: [17941] },
  decimation: { name: 'Decimation', kind: 'aura', school: 'fire', duration: 10, forever: true, ids: [440873] },
  snfFire: { name: 'Shadow and Flame (Fire)', kind: 'aura', school: 'fire', duration: 20, forever: true, ids: [426311] },
  snfShadow: { name: 'Shadow and Flame (Shadow)', kind: 'aura', school: 'shadow', duration: 20, forever: true, ids: [1293816] },
  sacrificedImp: { name: 'Burning Shadow', kind: 'aura', school: 'shadow', names: ['Burning Wish'], ids: [18789] },
  sacrificedSuccubus: { name: 'Touch of Fire', kind: 'aura', school: 'fire', names: ['Touch of Shadow'], ids: [18791] },
  sacrificedVoidwalker: { name: 'Fel Stamina', kind: 'aura', school: 'shadow', ids: [18790] },
  sacrificedFelhunter: { name: 'Fel Energy', kind: 'aura', school: 'shadow', ids: [18792] },
  // the demon
  petMelee: { name: 'Demon melee', kind: 'pet', school: 'physical', ids: [1], names: ['Melee'] },
  firebolt: { name: 'Firebolt', kind: 'pet', school: 'fire', cast: 2, ids: [3110, 7799, 7800, 7801, 7802, 11762, 11763] },
  lashOfPain: { name: 'Lash of Pain', kind: 'pet', school: 'shadow', cast: 0, cd: 12, ids: [7814, 7815, 7816, 11778, 11779, 11780] },
  petOther: { name: 'Demon (other)', kind: 'pet', school: 'shadow', noName: true,
    ids: [3716, 7809, 7810, 7811, 11774, 11775, 17735, 17750, 17751, 17752, 19244, 19647, 24259, 19505, 19731, 19734, 19736,
      19478, 19655, 19656, 19660, 6358, 6360, 7813, 11784, 11785, 2947, 8316, 8317, 11770, 11771, 4511, 6307, 7804, 7805, 11766, 11767],
    effects: ['Torment', 'Suffering', 'Spell Lock', 'Devour Magic', 'Tainted Blood', 'Seduction', 'Soothing Kiss', 'Fire Shield', 'Phase Shift', 'Blood Pact', 'Consuming Shadows', 'Cleave', 'Immolation'] },
};

/** key -> what is known of the spell (no prototype, so a strange key finds nothing). */
export const SPELLS = Object.create(null);
const BY_ID = new Map();
const BY_NAME = new Map();   // lower case -> { key, show }
/** Ids or names listed under two keys (must be empty; tools/check-sim.mjs looks). */
export const SPELL_CLASHES = [];

for (const key of Object.keys(LIST)) {
  const s = LIST[key];
  const entry = { key, name: s.name, kind: s.kind, school: s.school, ids: s.ids.slice() };
  for (const f of ['cast', 'duration', 'tickEvery', 'cd', 'offGcd', 'hybrid', 'forever', 'lowRanks']) if (s[f] !== undefined) entry[f] = s[f];
  if (entry.duration && entry.tickEvery) entry.ticks = Math.round(entry.duration / entry.tickEvery);
  SPELLS[key] = Object.freeze(entry);
  for (const id of s.ids) {
    if (BY_ID.has(id)) SPELL_CLASHES.push(`${id}: ${BY_ID.get(id)} and ${key}`);
    else BY_ID.set(id, key);
  }
  const names = [].concat(s.noName ? [] : [[s.name, s.name]], (s.names || []).map((n) => [n, n]), (s.effects || []).map((n) => [n, s.noName ? n : s.name]));
  for (const [n, show] of names) {
    const low = n.toLowerCase();
    if (BY_NAME.has(low)) SPELL_CLASHES.push(`${n}: ${BY_NAME.get(low).key} and ${key}`);
    else BY_NAME.set(low, { key, show });
  }
}
Object.freeze(SPELLS);

/**
 * The spell of a log ability: by id (all ranks, Forever and Classic), then by its exact English name; null when unknown.
 * name = what to show (the log's own name when it is one the game uses for this spell, such as Curse of Agony).
 */
export function spellOf(abilityId, name) {
  const id = typeof abilityId === 'number' ? abilityId : typeof abilityId === 'string' && /^\d{1,9}$/.test(abilityId) ? Number(abilityId) : NaN;
  const named = typeof name === 'string' ? BY_NAME.get(name.trim().toLowerCase()) : undefined;
  const key = BY_ID.get(id) || (named && named.key);
  if (!key) return null;
  if (key === 'petMelee') return { key, name: SPELLS[key].name };
  return { key, name: named && named.key === key ? named.show : SPELLS[key].name };
}

// The level a rank is learned at (the client's own numbers), for telling how far a character has levelled. Lists go from
// the lowest rank to the highest trainer rank; ranks from books are not in it.
const LEARNED = new Map(Object.entries({
  shadowBolt: [686, 1, 695, 6, 705, 12, 1088, 20, 1106, 28, 7641, 36, 11659, 44, 11660, 52, 11661, 60],
  immolate: [348, 1, 707, 10, 1094, 20, 2941, 30, 11665, 40, 11667, 50, 11668, 60],
  corruption: [172, 4, 6222, 14, 6223, 24, 7648, 34, 11671, 44, 11672, 54],
  baneOfAgony: [980, 8, 1014, 18, 6217, 28, 11711, 38, 11712, 48, 11713, 58],
  searingPain: [5676, 18, 17919, 26, 17920, 34, 17921, 42, 17922, 50, 17923, 58],
  soulFire: [6353, 48, 17924, 56],
  deathCoil: [6789, 42, 17925, 50, 17926, 58],
  shadowburn: [17877, 20, 18867, 24, 18868, 32, 18869, 40, 18870, 48, 18871, 56],
  incinerate: [412758, 40, 1293812, 50, 1293813, 60],
  siphonLife: [18265, 30, 18879, 38, 18880, 48, 18881, 58],
  drainLife: [689, 14, 699, 22, 709, 30, 7651, 38, 11699, 46, 11700, 54],
  drainSoul: [1120, 10, 8288, 24, 8289, 38, 11675, 52],
  lifeTap: [1454, 6, 1455, 16, 1456, 26, 11687, 36, 11688, 46, 11689, 56],
  curseOfElements: [440892, 20, 1311676, 30, 1311677, 40, 1311680, 50],
}).map(([key, l]) => [key, l.filter((x, i) => i % 2 === 0).map((id, i) => ({ id, level: l[2 * i + 1] }))]));
/** { level, next } of a rank: the level it is learned at, and the level of the next trainer rank (null = the highest). */
export function rankOf(key, abilityId) {
  const list = LEARNED.get(key), i = list && typeof abilityId === 'number' ? list.findIndex((r) => r.id === abilityId) : -1;
  return i < 0 ? null : { level: list[i].level, next: i + 1 < list.length ? list[i + 1].level : null };
}

/** Length of a spell's effect in seconds for the rank cast (low ranks of Corruption are shorter), 0 when it has none. */
export function durationOf(key, abilityId) {
  const s = typeof key === 'string' ? SPELLS[key] : undefined;
  if (!s) return 0;
  const low = s.lowRanks && Object.prototype.hasOwnProperty.call(s.lowRanks, abilityId) ? s.lowRanks[abilityId] : undefined;
  return low || s.duration || 0;
}

// The sim's names of a few things differ from the keys above.
const FROM_SIM = new Map([['pet:melee', 'petMelee'], ['pet:firebolt', 'firebolt'], ['pet:lashOfPain', 'lashOfPain'], ['pet:brand', 'demonicBrand'],
  ['coe', 'curseOfElements'], ['brand', 'demonicBrand']]);
/** The page's key of a sim damage row or uptime (the sim's worker uses the same rules; checked by tools/check-sim.mjs). */
export function keyFromSim(k) {
  const key = String(k).replace(/^dot:/, '');
  return FROM_SIM.get(key) || key;
}
