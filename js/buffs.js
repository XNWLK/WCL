// Which of the sim's raid buffs, consumables and boss debuffs a log shows. Pure, no sim files needed; the keys and the
// "usual" marks are checked against the vendored sim by tools/check-sim.mjs. Log content is untrusted: ids and names are only
// looked up in Maps, and names that go on the page come from this file or as plain text from the log.

// Up for at least this part of the fight = worth naming when the sim does not know it.
export const SHARE = 0.5;
// Up for less than the first part of the fight: not counted. For more than the second: counted whole. In between: by its share.
export const PARTLY = Object.freeze([0.1, 0.9]);

// kind 'buff' | 'consumable' | 'debuff' (the sim's three lists). usual: on in the sim's own default setup.
// ids: every rank and the raid-wide version, WoW Forever and Classic. names: exact English names that mean only this.
// seen: 'aura' (default: by the share of the fight, see PARTLY) | 'any' (a short effect: once is enough) | 'use' (used during the fight) |
//       'weapon' (an enchant on the weapon) | 'no' (cannot be seen in a log, why) | 'skip' (seen, but not counted, why)
const B = (key, name, ids, more) => ({ kind: 'buff', key, name, ids, ...more });
const C = (key, name, ids, more) => ({ kind: 'consumable', key, name, ids, ...more });
const FLASKS = new Set(['flaskSupremePower', 'flaskNaturalAccuracy', 'flaskNaturalAggression', 'flaskNaturalSwiftness']);   // one at a time
const D = (key, name, ids, more) => ({ kind: 'debuff', key, name, ids, ...more });
export const BUFF_MAP = Object.freeze([
  B('arcaneIntellect', 'Arcane Intellect / Brilliance', [1459, 1460, 1461, 10156, 10157, 16876, 23028, 364161], { usual: true, names: ['Arcane Intellect', 'Arcane Brilliance'] }),
  B('markOfTheWild', 'Mark / Gift of the Wild', [1126, 5232, 5234, 6756, 8907, 9884, 9885, 16878, 21849, 21850, 24752, 364163, 1291335, 1310503], { usual: true, names: ['Mark of the Wild', 'Gift of the Wild'] }),
  B('fortitude', 'Power Word: Fortitude', [1243, 1244, 1245, 2791, 10937, 10938, 21562, 21564, 23947, 23948, 450086], { usual: true, names: ['Power Word: Fortitude', 'Prayer of Fortitude'] }),
  B('divineSpirit', 'Divine Spirit / Prayer of Spirit', [14752, 14818, 14819, 16875, 27841, 27681], { usual: true, names: ['Divine Spirit', 'Prayer of Spirit'] }),
  B('blessingOfKings', 'Blessing of Kings', [20217, 25898, 1213408], { usual: true, names: ['Blessing of Kings', 'Greater Blessing of Kings'] }),
  B('concentrationAura', 'Concentration Aura', [19746], { usual: true, names: ['Concentration Aura'] }),
  B('blessingOfWisdom', 'Blessing of Wisdom', [19742, 19850, 19852, 19853, 19854, 25290, 25894, 25918], { usual: true, names: ['Blessing of Wisdom', 'Greater Blessing of Wisdom'] }),
  B('manaSpring', 'Mana Spring Totem', [5677, 10491, 10493, 10494], { usual: true, names: ['Mana Spring', 'Mana Spring Totem'] }),
  B('restorativeTotems', 'Restorative Totems (on Mana Spring)', [], { usual: true, seen: 'no', with: 'manaSpring', why: 'a talent of the Shaman; counted together with Mana Spring Totem' }),
  B('manaTide', 'Mana Tide Totem', [16191, 17355, 17360, 1325257], { seen: 'any', names: ['Mana Tide', 'Mana Tide Totem'] }),
  B('innervate', 'Innervate', [29166, 456195], { seen: 'any', each: 20, names: ['Innervate'] }),
  B('moonkinAura', 'Moonkin Form aura', [24907, 24858], { usual: true, names: ['Moonkin Aura', 'Moonkin Form'] }),
  B('atieshWarlock', 'Atiesh aura (Warlock)', [28143, 1219552]),
  B('atieshMage', 'Atiesh aura (Mage)', [28142, 1219558]),
  B('atieshDruid', 'Atiesh aura (Druid)', [28145]),
  B('darkInspiration', 'Dark Inspiration', [1326168]),                                                // by id only: the Priest's talent has the same name
  B('bloodPact', 'Blood Pact (another Warlock)', [6307, 7804, 7805, 11766, 11767], { names: ['Blood Pact'] }),
  B('powerInfusion', 'Power Infusion', [10060], { seen: 'any', each: 15, names: ['Power Infusion'] }),

  C('flaskSupremePower', 'Flask of Supreme Power', [17628], { usual: true, names: ['Supreme Power', 'Flask of Supreme Power'] }),
  C('flaskNaturalAccuracy', 'Flask of Natural Accuracy', [1293740], { hyjal: true }),
  C('flaskNaturalAggression', 'Flask of Natural Aggression', [1293741], { hyjal: true, names: ['Flask of Natural Aggression'] }),
  C('flaskNaturalSwiftness', 'Flask of Natural Swiftness', [1293743], { hyjal: true, names: ['Flask of Natural Swiftness'] }),   // the game calls this buff Flask of Natural Accuracy as well: by id only
  C('greaterArcaneElixir', 'Greater Arcane Elixir', [17539, 16889], { usual: true, names: ['Greater Arcane Elixir'] }),
  C('shadowPower', 'Elixir of Shadow Power', [11474], { usual: true, names: ['Shadow Power', 'Elixir of Shadow Power'] }),
  C('firePower', 'Elixir of Fire Power', [7844], { usual: true, names: ['Fire Power', 'Elixir of Fire Power'] }),
  // one crit elixir at a time (the sim's group critElixir); the sim's page default is Mongoose (v262)
  C('elixirOwl', 'Elixir of the Owl', [1250940], { group: 'critElixir', names: ['Elixir of the Owl'] }),
  C('elixirSages', 'Elixir of Sages', [1250941], { group: 'critElixir', names: ['Elixir of Sages'] }),
  C('elixirMongoose', 'Elixir of the Mongoose', [17538], { usual: true, group: 'critElixir', names: ['Elixir of the Mongoose'] }),
  C('greaterMageblood', 'Greater Mageblood Elixir', [1250948], { usual: true, names: ['Greater Mageblood Elixir'] }),
  C('spiritOfZanza', 'Spirit of Zanza', [24382], { names: ['Spirit of Zanza'] }),
  // Blasted Lands: one at a time (the sim's group blastedLands). Spell ids and names checked in the game's spell table (SpellName).
  C('cerebralCortex', 'Cerebral Cortex Compound', [10690, 10692], { group: 'blastedLands', names: ['Infallible Mind', 'Cerebral Cortex Compound'] }),
  C('gizzardGum', 'Gizzard Gum', [10693], { group: 'blastedLands', names: ['Spiritual Domination', 'Gizzard Gum'] }),
  C('lungJuiceCocktail', 'Lung Juice Cocktail', [10668], { group: 'blastedLands', names: ['Spirit of Boar', 'Spirit of the Boar', 'Lung Juice Cocktail'] }),
  C('rumseyRumBlackLabel', 'Rumsey Rum Black Label', [25804], { group: 'rum', names: ['Rumsey Rum Black Label'] }),
  C('rumseyRumDark', 'Rumsey Rum Dark', [25722], { group: 'rum', names: ['Rumsey Rum Dark'] }),
  C('rumseyRum', 'Rumsey Rum', [20875], { group: 'rum', names: ['Rumsey Rum'] }),
  C('rumseyRumLight', 'Rumsey Rum Light', [25037], { group: 'rum', names: ['Rumsey Rum Light'] }),
  C('bakedSalmon', 'Baked Salmon / Lobster Stew', [1249520], { usual: true, food: true }),                                       // Well Fed: spell damage
  C('soaringPamplona', 'Soaring Pamplona / Bat Hachee / Prehistoric Pulled Raptor', [1249521, 1248421], { food: true }),         // Well Fed: Intellect
  C('hotSmokedBass', 'Hot Smoked Bass', [1249523], { food: true }),                                                              // Well Fed: crit
  C('kreegsStout', "Kreeg's Stout Beatdown", [22790], { names: ["Kreeg's Stout Beatdown"] }),
  C('buildOil', 'Spellstone / Firestone', [], { usual: true, seen: 'weapon', enchants: [], why: 'the build\'s own stone is assumed unless the log shows another' }),
  C('majorSpellstone', 'Major Spellstone', [], { seen: 'weapon', stone: true, enchants: [8059, 8060, 8061] }),
  C('majorFirestone', 'Major Firestone', [], { seen: 'weapon', stone: true, enchants: [1803, 1823, 1824, 1825] }),
  C('brilliantWizardOil', 'Brilliant Wizard Oil', [], { seen: 'weapon', enchants: [2628] }),
  C('wizardOil', 'Wizard Oil', [], { usual: true, seen: 'weapon', enchants: [2627] }),
  C('blessedWizardOil', 'Blessed Wizard Oil', [], { seen: 'weapon', skip: 'it only works against Undead, which the log does not tell', enchants: [2685] }),
  C('majorManaPotion', 'Major Mana Potion', [17531], { seen: 'use', group: 'potion', names: ['Major Mana Potion'] }),
  C('restoredManaPotion', 'Restored Mana Potion', [1312702], { seen: 'use', group: 'potion', names: ['Restored Mana Potion'] }),
  C('majorSpellblasting', 'Major Spellblasting Potion', [1251932], { usual: true, seen: 'use', group: 'potion', names: ['Major Spellblasting Potion'] }),
  C('elementalPurging', 'Potion of Elemental Purging', [1252558], { seen: 'use', skip: 'it only works against Elementals, which the log does not tell', names: ['Potion of Elemental Purging'] }),
  C('goblinSapper', 'Goblin Sapper Charge', [13241], { seen: 'use', engineering: true, names: ['Goblin Sapper Charge'] }),
  C('arcaniteDragonling', 'Arcanite Dragonling', [19804], { seen: 'use', engineering: true, names: ['Arcanite Dragonling'] }),
  C('denseDynamite', 'Dense Dynamite', [23063], { seen: 'use', group: 'explosive', engineering: true, names: ['Dense Dynamite'] }),
  C('thoriumGrenade', 'Thorium Grenade', [19769], { seen: 'use', group: 'explosive', engineering: true, names: ['Thorium Grenade'] }),
  C('demonicRune', 'Demonic / Dark Rune', [16666, 27869], { usual: true, seen: 'use', names: ['Demonic Rune', 'Dark Rune'] }),

  D('sunderArmor', 'Sunder Armor', [7386, 7405, 8380, 11596, 11597], { usual: true, names: ['Sunder Armor'] }),
  D('exposeArmor', 'Expose Armor', [8647, 8649, 8650, 11197, 11198], { names: ['Expose Armor'] }),
  D('faerieFire', 'Faerie Fire', [770, 778, 9749, 9907, 16857, 17390, 17391, 17392], { usual: true, names: ['Faerie Fire', 'Faerie Fire (Feral)'] }),
  D('curseOfRecklessness', 'Curse of Recklessness (another Warlock)', [704, 7658, 7659, 11717], { others: true, names: ['Curse of Recklessness'] }),
  D('coeOther', 'Curse of the Elements (another Warlock)', [440892, 1311676, 1311677, 1311680, 1490, 11721, 11722], { others: true, names: ['Curse of the Elements', 'Curse of Elements'] }),
  D('judgementOfWisdom', 'Judgement of Wisdom', [20186, 20354, 20355], { usual: true, names: ['Judgement of Wisdom'] }),
].map((x) => Object.freeze(x)));

/** Damage of an item's own effect that the log names by the effect: spell id -> the item (the sim's row 'trinket:<item>').
 *  1315996 Grounded Electroshock = Bolt's Charged Eyeball (seen on the real Hyjal log; the sim knows the trinket since v262). */
export const ITEM_PROCS = new Map([[1315996, 280032]]);

/** Ids or names listed under two keys of the same side (must be empty; tools/check-sim.mjs looks). */
export const BUFF_CLASHES = [];
const ON_YOU = { ids: new Map(), names: new Map() }, ON_BOSS = { ids: new Map(), names: new Map() }, WEAPON = new Map(), BY_KEY = new Map();
function put(map, k, entry, what) { if (map.has(k)) BUFF_CLASHES.push(`${what} ${k}: ${map.get(k).key} and ${entry.key}`); else map.set(k, entry); }
for (const x of BUFF_MAP) {
  const side = x.kind === 'debuff' ? ON_BOSS : ON_YOU;
  put(BY_KEY, x.kind + ':' + x.key, x, 'key');
  for (const id of x.ids) put(side.ids, id, x, 'id');
  for (const n of x.names || []) put(side.names, n.toLowerCase(), x, 'name');
  for (const id of x.enchants || []) put(WEAPON, id, x, 'enchant');
}
/** Is this ability one of the raid buffs of other players the sim knows (any rank, raid version, or its exact name)? */
export function isRaidBuff(id, name) { const x = find(ON_YOU, { id, name }); return !!x && x.kind === 'buff'; }
/** A feral Druid's Leader of the Pack: crit for melee and ranged attacks only, and exclusive with Moonkin Aura (the game's own text). */
export function isFeralAura(id, name) { return Number(id) === 24932 || String(name || '').trim().toLowerCase() === 'leader of the pack'; }
/** Every debuff id the sim knows on a boss (for the log's side: which debuffs of others are worth keeping). */
export const DEBUFF_IDS = new Set(ON_BOSS.ids.keys());

// Never switched by the log and never called unknown: your own spells, talents, demon and racials.
const OWN_IDS = new Set([17941, 18788, 18789, 18790, 18791, 18792, 412732, 412735, 1243120, 425464, 1293695, 1293696, 440870, 440873, 426311, 1293816, 17794, 23759, 23760, 23761, 23762, 23785,
  25228, 18288, 1260189, 1260198, 1260201, 20572, 20554, 1259821, 1291101, 1248808, 1323377, 1323392, 1323400, 1323410, 1323418, 1323419, 1326159, 1243969]);
const OWN = new Set(['demon skin', 'demon armor', 'fel armor', 'soul link', 'master demonologist', 'demonic knowledge', 'demonic pact', 'demonic sacrifice', 'burning shadow', 'burning wish',
  'touch of fire', 'touch of shadow', 'touch of the grave', 'fel stamina', 'fel energy', 'shadow trance', 'nightfall', 'decimation', 'shadow and flame', 'flame', 'shadow', 'amplify curse', 'fel domination',
  'shadow ward', 'unending breath', 'soulstone resurrection', 'detect invisibility', 'detect lesser invisibility', 'detect greater invisibility', 'sense demons', 'eye of kilrogg', 'health funnel', 'sacrifice',
  'fire shield', 'phase shift', 'paranoia', 'pyroclasm', 'demonic brand', 'hellfire', 'rain of fire', 'drain soul', 'life tap', 'lifetap', 'blood fury', 'berserking', 'eureka!', 'the human spirit', 'command',
  'will of the forsaken', 'escape artist', 'perception', 'shadowmeld', 'stoneform', 'cannibalize', 'masters call', 'felsteed', 'dreadsteed', 'summon felsteed', 'summon dreadsteed', 'ritual of summoning', 'curse of doom', 'bane of doom',
  'agony', 'revelation', 'analyzing weaknesses', 'well fed xp boost']);
// Other players' effects that change nothing for a caster's damage: not worth a note.
const NO_EFFECT = new Set(['battle shout', 'commanding shout', 'trueshot aura', 'leader of the pack', 'blessing of might', 'greater blessing of might', 'blessing of light', 'greater blessing of light',
  'blessing of sanctuary', 'greater blessing of sanctuary', 'blessing of salvation', 'greater blessing of salvation', 'blessing of protection', 'blessing of freedom', 'blessing of sacrifice', 'devotion aura',
  'retribution aura', 'sanctity aura', 'fire resistance aura', 'frost resistance aura', 'shadow resistance aura', 'fire resistance', 'frost resistance', 'nature resistance', 'shadow protection',
  'prayer of shadow protection', 'power word: shield', 'weakened soul', 'renew', 'rejuvenation', 'regrowth', 'abolish poison', 'abolish disease', 'thorns', 'windfury totem', 'grace of air', 'strength of earth',
  'stoneskin', 'stoneskin totem', 'healing stream', 'tranquil air', 'flametongue totem', 'earth shield', 'water breathing', 'water walking', 'ancestral fortitude', 'healing way', 'inspiration', 'blessed recovery',
  'dampen magic', 'amplify magic', 'slow fall', 'levitate', 'fear ward', 'aspect of the pack', 'aspect of the wild', 'mend pet', 'forbearance', 'resurrection sickness', 'recently bandaged', 'first aid', 'food', 'drink',
  'food & drink', 'elixir of fortitude', 'health ii', 'greater armor', 'greater strength', 'elixir of the giants', 'winterfall firewater', 'elixir of superior defense', 'gift of arthas', 'spirit tap', 'tree of life', 'honorless target', 'pvp flag', 'deserter']);

// Well Fed without an effect on a caster's damage (Stamina, Agility, Strength, healing, speed ...).
const OTHER_FOOD = new Set([1248406, 1248420, 1248422, 1248688, 1249927, 1294007, 24799, 1225778, 1225779, 1249519, 1249907]);

const isObj = (x) => x !== null && typeof x === 'object';
const list = (x) => (Array.isArray(x) ? x.filter(isObj) : []);
const idOf = (x) => (Number.isInteger(x.id) ? x.id : NaN);
const low = (x) => (typeof x.name === 'string' ? x.name.trim().toLowerCase() : '');
const find = (side, x) => side.ids.get(idOf(x)) || side.names.get(low(x)) || null;
const shareOf = (x) => { const s = Number(x.share); return Number.isFinite(s) ? Math.max(0, Math.min(1, s)) : 0; };

/** Does the sim count this weapon enchant (stone or oil)? Its key, or null. */
export function weaponKey(enchantId) { const x = WEAPON.get(Number(enchantId)); return x ? x.key : null; }

// The part of the fight your own curse of that kind was up (on the target it was longest on).
function ownShare(r, x, dur) {
  let best = 0;
  for (const d of list(r.debuffs)) {
    if (!dur || !(x.ids.includes(d.id) || (x.names || []).some((n) => n.toLowerCase() === low(d)))) continue;
    let t = 0;
    for (const iv of list(d.intervals)) { const l = Number(iv.end) - Number(iv.start); if (l > 0) t += l; }
    best = Math.max(best, Math.min(1, t / dur));
  }
  return best;
}

// The part of the time you were alive that a buff was up: what a death takes away is not the raid's doing.
function aliveShares(r, dur) {
  const deaths = list(r.deaths).map((d) => [Math.max(0, Number(d.t)), Math.min(dur, Number(d.until))]).filter(([a, b]) => b > a);
  if (!dur || !deaths.length) return new Map();
  const alive = dur - deaths.reduce((n, [a, b]) => n + b - a, 0), out = new Map();
  if (!(alive > 1)) return out;
  for (const b of list(r.buffs)) {
    let t = 0;
    for (const iv of list(b.intervals)) {
      const from = Number(iv.start), to = Number(iv.end);
      if (!(to > from)) continue;
      t += to - from - deaths.reduce((n, [p, q]) => n + Math.max(0, Math.min(to, q) - Math.max(from, p)), 0);
    }
    out.set(idOf(b), Math.max(0, Math.min(1, t / alive)));
  }
  return out;
}

/**
 * The raid buffs, consumables and boss debuffs of a record, in the sim's keys.
 * partly: [{kind, key, name, share}] = up for 10% to 90% of the fight (these are in none of the key lists).
 * -> { known, buffs: [key], counts: {key: n}, consumables: [key], debuffs: [key] | null (not known), partly, engineering,
 *      on: [names], off: [names of the sim's usual ones that were missing], unknown: [names the sim does not know], notes: [text] }
 * known false (the log does not hold the buffs): nothing is switched, the sim keeps its usual set.
 */
export function buffsFrom(record) {
  const r = isObj(record) ? record : {}, auras = isObj(r.auras) ? r.auras : {};
  const out = { known: auras.known === true, buffs: [], counts: {}, consumables: [], debuffs: null, partly: [], engineering: false, on: [], off: [], unknown: [], notes: [] };
  if (!out.known) {
    out.notes.push('The log does not hold your buffs: the sim uses its usual raid buffs and consumables.');
    return out;
  }
  const dur = Number(r.dur) > 0 ? Number(r.dur) : 0;
  const share = new Map(), times = new Map(), unknown = new Map(), on = new Set(), part = new Map(), alive = aliveShares(r, dur);
  let wellFed = false;
  for (const a of list(auras.list)) {
    const x = find(ON_YOU, a), s = alive.has(idOf(a)) ? alive.get(idOf(a)) : shareOf(a);
    if (x) { share.set(x, Math.min(1, (share.get(x) || 0) + s)); continue; }
    if (s < SHARE || OWN_IDS.has(idOf(a)) || OTHER_FOOD.has(idOf(a))) continue;
    const name = low(a);
    if (name === 'well fed') { wellFed = true; continue; }
    if (!name || OWN.has(name) || NO_EFFECT.has(name) || ON_BOSS.ids.has(idOf(a))) continue;
    if (!unknown.has(name)) unknown.set(name, a.name.trim().slice(0, 60));
  }
  for (const u of list(r.used)) {
    const x = find(ON_YOU, u), t = Number(u.t);
    if (x && (!Number.isFinite(t) || t <= dur + 1)) times.set(x, (times.get(x) || 0) + 1);
  }
  for (const d of list(r.dmg)) if (d.pet === null || d.pet === undefined) { const x = ON_YOU.ids.get(idOf(d)); if (x && x.engineering) times.set(x, (times.get(x) || 0) + 1); }   // thrown: no instant cast
  const ownImp = list(r.pets).some((p) => typeof p.kind === 'string' && p.kind.toLowerCase() === 'imp') || (isObj(r.totals) && isObj(r.totals.byKey) && isObj(r.totals.byKey.firebolt));
  const skipped = [], moonkin = BY_KEY.get('buff:moonkinAura');
  const feral = [...list(auras.inReport), ...list(auras.list)].some((a) => a && isFeralAura(a.id, a.name));   // Leader of the Pack in this raid
  for (const x of BUFF_MAP) {
    if (x.kind === 'debuff' || x.seen === 'weapon' || x.seen === 'no') continue;
    const s = share.get(x) || 0, n = times.get(x) || 0;
    const up = x.seen === 'use' ? n > 0 || s > 0 : x.seen === 'any' ? s > 0 || n > 0 : s >= PARTLY[0];
    if (!up) continue;
    if (x.skip) { skipped.push(`${x.name} is not counted: ${x.skip}.`); continue; }
    if (x.key === 'bloodPact' && ownImp) continue;                // your own Imp's
    if (x.hyjal && typeof r.zone === 'string' && r.zone && !/hyjal|barrow deeps/i.test(r.zone)) { skipped.push(`${x.name} is not counted: it only works in Mount Hyjal, Hyjal Summit and the Barrow Deeps.`); continue; }
    if (!x.seen && s <= PARTLY[1]) part.set(x, s); else on.add(x);
    if (x.each && dur) out.counts[x.key] = Math.max(1, Math.min(5, Math.round((s * dur) / x.each)));
    if (x.hyjal && !(typeof r.zone === 'string' && r.zone)) out.notes.push(`${x.name} is counted as if the fight was in Mount Hyjal or the Barrow Deeps.`);
  }
  // Forever logs may hold only the player's own buffs (record.auras.others === false): the raid's buffs are then not seen, which
  // does not mean they were missing (on the real Hyjal log the Intellect of the gear line matched the sim's with its usual raid
  // buffs to the point). The sim keeps its usual raid buffs then; what the player had of them is not known.
  // Only in a raid (more than 5 players): a group of 5 may really have had none. And only the usual ones the report shows
  // somewhere (auras.inReport: its list of abilities holds them, cast on anybody); the rest stays off.
  out.othersSeen = auras.others !== false;
  if (!out.othersSeen && Number(r.size) > 5) {
    const seen = new Set(list(auras.inReport).map((a) => find(ON_YOU, a)).filter(Boolean)), none = [];
    for (const x of BUFF_MAP) {
      if (x.kind !== 'buff' || !x.usual || part.has(x) || x.with) continue;
      if (seen.has(x)) on.add(x); else if (!(x === moonkin && feral)) none.push(x.name);
    }
    out.notes.push('Buffs from other players are not in this log (only your own are): the sim counts the raid buffs this report shows somewhere.');
    if (none.length) out.notes.push('No sign of these in this report, not counted: ' + none.join(', ') + '.');
  } else if (!out.othersSeen) out.notes.push('Buffs from other players are not in this log (only your own are): none are counted.');
  for (const x of BUFF_MAP) if (x.with) { const w = BY_KEY.get('buff:' + x.with); if (on.has(w)) on.add(x); else if (part.has(w)) part.set(x, part.get(w)); }
  // flasks and foods come one at a time: changed during the fight, the one that was up longest counts for all of it
  const unite = (test, what) => {
    const same = [...part].filter(([x]) => test(x)).sort((a, b) => b[1] - a[1]), full = [...on].filter(test).sort((a, b) => (share.get(b) || 0) - (share.get(a) || 0));
    if (full.length) {
      for (const [x] of same) part.delete(x);
      for (const x of full.slice(1)) on.delete(x);
      if (full.length > 1) out.notes.push(`You had more than one ${what}; the sim counts ${full[0].name}.`);
      return;
    }
    if (same.length < 2) return;
    const s = Math.min(1, same.reduce((n, [, v]) => n + v, 0));
    for (const [x] of same.slice(1)) part.delete(x);
    if (s > PARTLY[1]) { part.delete(same[0][0]); on.add(same[0][0]); } else part.set(same[0][0], s);
    out.notes.push(`You had more than one ${what}; the sim counts ${same[0][0].name}.`);
  };
  unite((x) => FLASKS.has(x.key), 'flask');
  unite((x) => x.food === true, 'food');
  unite((x) => x.group === 'critElixir', 'crit elixir');
  unite((x) => x.group === 'blastedLands', 'Blasted Lands consumable');
  unite((x) => x.group === 'rum', 'Rumsey Rum');
  // one of a kind: the potion and the explosive used most, one food
  for (const g of ['potion', 'explosive']) {
    const same = [...on].filter((x) => x.group === g).sort((a, b) => (times.get(b) || 0) - (times.get(a) || 0));
    for (const x of same.slice(1)) { on.delete(x); out.notes.push(`${x.name} was used too; the sim counts one kind of ${g}: ${same[0].name}.`); }
  }
  const foods = [...on, ...part.keys()].filter((x) => x.food);
  if (foods.length) out.notes.push('Well Fed is counted as the sim\'s food of that kind; another food may give less.');
  for (const x of foods.slice(1)) on.delete(x);
  if (wellFed && !foods.length) out.notes.push('You were Well Fed, but the log does not tell from which food: not counted.');
  out.engineering = [...on].some((x) => x.engineering);

  // weapon: a stone and an oil can be up together in Forever, the log shows one enchant at most
  const temp = isObj(r.weapon) && Number.isInteger(r.weapon.temporaryEnchant) && r.weapon.temporaryEnchant > 0 ? r.weapon.temporaryEnchant : null;
  const w = temp ? WEAPON.get(temp) : null;
  const stone = w && w.stone ? w : BY_KEY.get('consumable:buildOil');
  on.add(stone);
  if (w && !w.stone) { if (w.skip) skipped.push(`${w.name} is not counted: ${w.skip}.`); else on.add(w); }
  if (!w) out.notes.push(temp ? 'The enchant on your weapon is not known: the sim uses the build\'s own stone and no oil.' : 'The log does not show what was on your weapon: the sim uses the build\'s own stone and no oil.');
  else if (w.stone) out.notes.push('Whether an oil was on your weapon as well is not in the log: none is counted.');
  else out.notes.push('Whether a stone was on your weapon as well is not in the log: the sim uses the build\'s own.');

  const deb = isObj(r.bossDebuffs) ? r.bossDebuffs : {};
  if (deb.known === true) {
    const ds = new Map();
    for (const d of list(deb.list)) {
      const x = find(ON_BOSS, d);
      if (!x || (x.others && d.mine === true && d.other !== true)) continue;
      ds.set(x, Math.min(1, (ds.get(x) || 0) + shareOf(d) - (x.others && d.mine === true ? ownShare(r, x, dur) : 0)));   // a curse you share: the part that is not yours
    }
    for (const [x, s] of ds) if (s > PARTLY[1]) on.add(x); else if (s >= PARTLY[0]) part.set(x, s);
    out.debuffs = [];
  } else out.notes.push('The debuffs on the boss are not in the log: the sim uses its usual ones.');

  // a feral's aura and a Moonkin's are exclusive: with a feral in the raid the Moonkin's is not something you missed
  out.feral = feral && !on.has(moonkin) && !part.has(moonkin);
  if (out.feral) out.notes.push('Your raid had a feral Druid\'s Leader of the Pack. Its crit is for melee and ranged attacks, not for spells, and it is exclusive with Moonkin Aura, so a Moonkin is not listed as something you missed.');
  else if (feral) out.notes.push('This raid had both Moonkin Aura and Leader of the Pack. The game calls them exclusive, so you may not have had the Moonkin\'s 3% spell crit all the time; the sim counts it.');

  for (const x of BUFF_MAP) {
    if (x.kind === 'debuff' && !out.debuffs) continue;
    if (part.has(x)) out.partly.push({ kind: x.kind, key: x.key, name: x.name, share: Math.round(part.get(x) * 100) / 100 });
    else if (on.has(x)) { (x.kind === 'buff' ? out.buffs : x.kind === 'consumable' ? out.consumables : out.debuffs).push(x.key); out.on.push(x.name); }
    else if (x.usual && !(x.key === 'buildOil' && stone !== x) && !(x === moonkin && out.feral)) out.off.push(x.name);
  }
  out.unknown = [...unknown.values()].sort();
  out.notes.push(...skipped);
  if (out.unknown.length) out.notes.push('Not in the sim: ' + out.unknown.slice(0, 8).join(', ') + (out.unknown.length > 8 ? ` and ${out.unknown.length - 8} more` : '') + '.');
  return out;
}

/** Only what the sim needs, checked and in a fixed order (also a part of the cache key); null = the sim's usual set. */
export function simBuffs(b) {
  if (!isObj(b) || b.known !== true) return null;
  const keep = (kind, l) => BUFF_MAP.filter((x) => x.kind === kind && Array.isArray(l) && l.includes(x.key)).map((x) => x.key);
  const counts = {};
  for (const x of BUFF_MAP) if (x.each && isObj(b.counts) && Object.hasOwn(b.counts, x.key)) { const n = Math.round(Number(b.counts[x.key])); if (n >= 1) counts[x.key] = Math.min(5, n); }
  const out = { buffs: keep('buff', b.buffs), consumables: keep('consumable', b.consumables), debuffs: Array.isArray(b.debuffs) ? keep('debuff', b.debuffs) : null, counts, engineering: b.engineering === true };
  const partly = [];
  for (const x of BUFF_MAP) {
    const p = list(b.partly).find((y) => y.kind === x.kind && y.key === x.key), s = p ? Math.round(Number(p.share) * 100) / 100 : 0;
    if (s > 0 && s < 1 && (x.kind !== 'debuff' || out.debuffs) && !(out[x.kind + 's'] || []).includes(x.key)) partly.push({ kind: x.kind, key: x.key, share: s });
  }
  if (partly.length) out.partly = partly;
  if (b.feral === true && !out.buffs.includes('moonkinAura')) out.feral = true;
  return out;
}
