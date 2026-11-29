// The evaluation of one fight: what happened (facts), and next to the sim what it cost (estimates).
// Pure functions, no page code: evaluate(record, sim | null, SPELLS) and evaluateRaid([{ record, sim, ev }]).
// The shapes of record, sim and SPELLS are in docs/CONTRACT.md.
//
// How a thing is valued:
//   - a second you did not cast: what a second of your own casting did in this fight (your damage without the
//     demon's, over the time you were casting, channelling or on the global cooldown);
//   - a second a DoT was down: its ticks per second, less the casting it saves; a tick cut off: one tick;
//   - a second your demon stood still: what the sim's demon does in a second.
// A cost is an estimate of its own: as big whether you were ahead of the sim or behind it. It is limited by its own cause
// only (the seconds, ticks or attacks lost). Costs overlap, so nothing adds them up.
// Never judged: crits, misses and procs, the exact order of casts, how procs were timed, threat.

const SHORT = 15;             // a shorter fight is not judged (seconds)
const STOP_IGNORE = 1;        // a cast stopped in the last second does not count
const ADDS = 0.4;             // more than this share off the boss: DoTs are not judged
const MAX_ROWS = 6;
const STILL = 6;              // a demon without an attack for this long stood still (seconds)
const NO_CASTS = 'This log holds no casts for this fight, so your casting cannot be judged.';
const BANES = ['baneOfAgony', 'baneOfDoom'];
const CURSES = ['curseOfRecklessness', 'curseOfShadow', 'curseOfTongues', 'curseOfWeakness'];
const COE = 'curseOfElements';
const DOTS = ['immolate', 'corruption', 'siphonLife'];       // beside what SPELLS and the sim name as DoTs
const CHANNELS = ['drainLife', 'drainSoul', 'drainMana', 'wrack', 'hellfire', 'rainOfFire', 'healthFunnel'];
const NAMES = { immolate: 'Immolate', corruption: 'Corruption', siphonLife: 'Siphon Life', curseOfElements: 'Curse of the Elements',
  baneOfAgony: 'Bane of Agony', baneOfDoom: 'Bane of Doom', shadowBolt: 'Shadow Bolt', lifeTap: 'Life Tap', petMelee: 'Demon melee',
  petOther: 'Demon (other)', firebolt: 'Firebolt', lashOfPain: 'Lash of Pain', demonicBrand: 'Demonic Brand', touchOfTheGrave: 'Touch of the Grave' };
const PET_KEYS = ['petMelee', 'firebolt', 'lashOfPain', 'petOther', 'demonicBrand'];
// Only used when neither the sim nor SPELLS says how long a DoT runs.
const TIMES = { immolate: [15, 3], corruption: [18, 3], siphonLife: [30, 3], baneOfAgony: [24, 2], baneOfDoom: [60, 60] };

// ---------------------------------------------------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------------------------------------------------
function num(v, or) { return typeof v === 'number' && isFinite(v) ? v : (or === undefined ? 0 : or); }
function isNum(v) { return typeof v === 'number' && isFinite(v); }
function arr(v) { return Array.isArray(v) ? v : []; }
function obj(v) { return v && typeof v === 'object' ? v : {}; }
function own(o, k) { return o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined; }
function whole(n) { return Math.round(num(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function one(n) { return (Math.round(num(n) * 10) / 10).toFixed(1); }
function sec(n) { return one(n) + ' s'; }
function share(x, T) { return Math.round(T > 0 ? 100 * x / T : 0) + '%'; }
function timeShare(x, T) { return sec(x) + ' (' + share(x, T) + ')'; }
function count(n, single, many) { return n === 1 ? single : n + ' ' + many; }
function clock(s) { s = Math.round(num(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }

// The union of intervals [a, b], clipped to [lo, hi], as a sorted list without overlaps.
function merge(list, lo, hi) {
  const c = [];
  for (const iv of list) {
    const a = Math.max(lo, num(iv[0])), b = Math.min(hi, num(iv[1]));
    if (b > a) c.push([a, b]);
  }
  c.sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const iv of c) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1]) { if (iv[1] > last[1]) last[1] = iv[1]; } else out.push(iv);
  }
  return out;
}
function total(list) { return list.reduce((s, iv) => s + iv[1] - iv[0], 0); }
// The times your demon did not attack: { known, list: [[from, to]], seconds }, without the time you were dead (dead: merged).
export function demonAway(record, dead) {
  const T = Math.max(0, num(record.dur)), ph = obj(record.petHits);
  let first = ph.first, last = ph.last, gaps = null;
  if (isNum(first) && Array.isArray(ph.gaps)) gaps = ph.gaps.filter(g => g && isNum(g.from) && isNum(g.to)).map(g => [g.from, g.to]);
  else {
    const hits = arr(record.dmg).filter(d => d && d.pet !== null && d.pet !== undefined && d.pet !== false && !d.tick && isNum(d.t)).map(d => d.t).sort((a, b) => a - b);
    if (hits.length >= 10) { first = hits[0]; last = hits[hits.length - 1]; gaps = []; for (let i = 1; i < hits.length; i++) gaps.push([hits[i - 1], hits[i]]); }
  }
  if (!gaps) return { known: false, list: [], seconds: 0 };
  gaps.push([0, first]);
  if (isNum(last)) gaps.push([last, T]);
  const long = merge(gaps.filter(g => Math.min(T, g[1]) - Math.max(0, g[0]) >= STILL), 0, T);
  const list = without(long, dead).filter(g => g[1] - g[0] >= STILL);
  return { known: true, list, seconds: total(list) };
}
// What of a (merged) is not in b (merged).
function without(a, b) {
  const out = [];
  for (const iv of a) {
    let from = iv[0];
    for (const cut of b) {
      if (cut[1] <= from || cut[0] >= iv[1]) continue;
      if (cut[0] > from) out.push([from, cut[0]]);
      from = Math.max(from, cut[1]);
    }
    if (from < iv[1]) out.push([from, iv[1]]);
  }
  return out;
}
// Is it a report of WoW Forever? (A record that does not say is taken for one.)
function isForever(record) { return record.game === undefined || record.game === null || /forever/i.test(String(record.game)); }
// No NaN and no infinite number ever leaves this file.
function clean(v) {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = clean(v[k]); return o; }
  return v;
}
// One key for the demon's attacks, whichever way they are written.
function plainKey(k) {
  k = String(k);
  if (k === 'pet:melee') return 'petMelee';
  if (k === 'pet:brand' || k === 'brand') return 'demonicBrand';
  return k.indexOf('pet:') === 0 ? k.slice(4) : k;
}
function isPetKey(k, SPELLS) { const s = own(SPELLS, plainKey(k)); return String(k).indexOf('pet:') === 0 || PET_KEYS.indexOf(plainKey(k)) >= 0 || !!(s && s.kind === 'pet'); }
function targetId(t) { return t ? t.id + ':' + (num(t.inst !== undefined && t.inst !== null ? t.inst : t.instance) || 1) : null; }

// ---------------------------------------------------------------------------------------------------------------------
// what the log says
// ---------------------------------------------------------------------------------------------------------------------
function analyse(record, sim, SPELLS) {
  const T = Math.max(0, num(record.dur));
  const simSpells = obj(sim && sim.spells);
  const totals = obj(record.totals);
  const allDmg = arr(record.dmg).filter(Boolean);
  const casts = arr(record.casts).filter(c => c && isNum(c.t)).slice().sort((a, b) => a.t - b.t);
  const bosses = {};
  arr(record.bosses).forEach(b => { if (b) bosses[b.id] = true; });
  const mine = obj(record.player).id;
  const boss = t => !!t && (t.boss === true || (t.boss === undefined && !!bosses[t.id]));
  // a log without casts: only what damage and debuff lines say
  const A = { T, casts, boss, noCasts: record.noCasts === true, forever: isForever(record) };
  const rebuilt = record.debuffsRebuilt === true || arr(record.warnings).some(w => /no debuff lines/i.test(String(w)));

  // the log's own names (Classic calls some spells differently; a Forever log comes with the Classic names, so there
  // only for what is not in the list); the demon's attacks keep theirs
  const logNames = Object.create(null);
  for (const list of [arr(record.debuffs), casts, allDmg]) for (const x of list) {
    if (x && x.key && !logNames[x.key] && typeof x.name === 'string' && x.name.trim() && !isPetKey(x.key, SPELLS)) logNames[x.key] = x.name;
  }
  // what is known of a spell
  A.name = k => {
    const key = plainKey(k), s = own(SPELLS, key), row = own(totals.byKey, k), simRow = own(obj(sim && sim.byKey), k);
    const said = logNames[k] || logNames[key];
    return (!A.forever && said) || (s && s.name) || own(NAMES, key) || (row && typeof row.name === 'string' && row.name) || (typeof own(obj(sim && sim.names), key) === 'string' && sim.names[key]) || (simRow && typeof simRow.name === 'string' && simRow.name) || said || niceKey(key);
  };
  A.info = (k, id) => {
    const a = obj(own(simSpells, k)), b = obj(own(SPELLS, k)), c = own(TIMES, k) || [];
    const low = num(own(obj(b.lowRanks), id));                // a low rank is shorter
    const duration = low || num(a.duration) || num(b.duration) || num(c[0]), every = num(a.tickEvery) || num(b.tickEvery) || num(c[1]);
    const ticks = (!low && (num(a.ticks) || num(b.ticks))) || (every > 0 ? Math.round(duration / every) : 0);
    return { duration, every, ticks, tickDmg: num(a.tickDmg), cast: num(a.cast) };
  };
  A.kind = k => { const s = own(SPELLS, k); return s ? s.kind : null; };
  A.isBane = k => BANES.indexOf(k) >= 0;
  A.isDot = k => {
    if (CHANNELS.indexOf(k) >= 0 || A.kind(k) === 'channel' || A.kind(k) === 'pet' || A.kind(k) === 'curse' || k === COE) return false;
    if (A.isBane(k) || DOTS.indexOf(k) >= 0 || A.kind(k) === 'dot') return true;
    if (A.kind(k) === 'bane') return false;                  // a Bane without ticks of its own (Havoc)
    const a = own(simSpells, k);
    return !!(a && num(a.ticks) > 1 && num(a.duration) > 0 && num(a.tickDmg) > 0);
  };

  // damage
  let dmgAll = 0, dmgPet = 0, dmgBoss = 0, anyBoss = false;
  for (const d of allDmg) {
    const n = num(d.amount);
    dmgAll += n;
    if (d.pet !== null && d.pet !== undefined && d.pet !== false) dmgPet += n;
    if (boss(d.target)) { dmgBoss += n; anyBoss = true; }
  }
  A.total = Math.max(0, isNum(totals.damage) ? totals.damage : dmgAll);
  A.pet = isNum(totals.pet) ? totals.pet : dmgPet;
  A.own = isNum(totals.own) ? totals.own : A.total - A.pet;
  A.bossDmg = isNum(totals.boss) ? totals.boss : anyBoss ? dmgBoss : null;
  A.dps = isNum(record.dps) ? record.dps : T > 0 ? A.total / T : 0;

  // dead: from each death to its end, at the latest to your next cast
  const dead = [];
  for (const d of arr(record.deaths)) {
    if (!d || !isNum(d.t)) continue;
    let until = isNum(d.until) ? d.until : T;
    for (const c of casts) if (c.key && c.t > d.t + 1 && c.t < until) { until = c.t; break; }
    // without casts: until you hit something again
    if (A.noCasts) allDmg.forEach(x => { if (!x.tick && (x.pet === null || x.pet === undefined) && num(x.amount) > 0 && num(x.t) > d.t + 1 && x.t < until) until = x.t; });
    dead.push([d.t, until]);
  }
  A.deadIv = merge(dead, 0, T);
  A.dead = total(A.deadIv);
  A.alive = Math.max(0, T - A.dead);

  // the global cooldown
  const stats = obj(obj(record.combatant).stats);
  const haste = isNum(record.hastePct) ? record.hastePct : isNum(stats.hastePct) ? stats.hastePct : null;
  const least = num(sim && sim.minGcd) || 1;
  A.gcd = haste !== null && haste > -90 ? Math.max(least, 1.5 / (1 + haste / 100)) : num(sim && sim.gcd) > 0 ? Math.max(least, sim.gcd) : 1.5;

  // time spent casting; stopped casts
  const busy = [];
  A.stopped = { n: 0, s: 0 };
  casts.forEach((c, i) => {
    const s = own(SPELLS, c.key);
    if (c.offGcd || (s && s.offGcd)) return;
    if (c.status === 'stopped') {
      // without a seen end: at the latest when the next cast began or the bar would have been full
      let end = isNum(c.end) ? c.end : casts[i + 1] ? casts[i + 1].t : c.t;
      const len = A.info(c.key).cast;
      end = Math.min(end, c.t + (len > 0 ? len + 0.5 : 10));
      const a = Math.max(0, c.t), b = Math.min(T, end);
      if (b <= a) return;
      busy.push([a, b]);
      const died = c.targetDied || A.deadIv.some(d => Math.abs(end - d[0]) < 0.5 || (c.t <= d[0] && d[0] <= end));
      if (b - a > 0.05 && end < T - STOP_IGNORE && !died) { A.stopped.n++; A.stopped.s += b - a; }
      return;
    }
    const end = isNum(c.end) ? Math.max(c.t, c.end) : c.t;
    // an instant that is none of your spells (a trinket, a potion, a proc) is not on the global cooldown
    if (!s && !own(simSpells, c.key) && end - c.t < 0.05 && !c.channel && Object.keys(obj(SPELLS)).length > 0) return;
    busy.push([c.t, Math.max(end, c.t + A.gcd)]);
  });
  A.busy = total(without(merge(busy, 0, T), A.deadIv));
  // without casts: at least this much; a few casts with long DoTs say little of a second of casting (at least a tenth of the time)
  A.rate = A.noCasts ? (A.alive > 1 && A.own > 0 ? A.own / A.alive : 0) : A.busy > 1 && A.own > 0 ? A.own / Math.max(A.busy, 0.1 * A.alive) : 0;

  // casts done, per spell; what was cast at the boss
  A.castsOf = Object.create(null);
  const hitBosses = {}, castTargets = { boss: 0, off: 0 };
  A.failed = Object.create(null);                                             // key -> times of resisted / missed casts on the boss
  const failAt = (k, t) => { const l = A.failed[k] || (A.failed[k] = []); if (!l.some(x => Math.abs(x - t) < 1)) l.push(t); };
  for (const c of casts) {
    if (c.status === 'stopped' || c.cut) continue;             // cut: the fight or your life ended first
    const at = isNum(c.end) && c.end > c.t && !c.channel ? c.end : c.t;
    const s = own(SPELLS, c.key), utility = c.key === 'lifeTap' || (s && s.kind === 'utility');
    if (c.key && (at >= 0 || !utility)) A.castsOf[c.key] = num(A.castsOf[c.key]) + 1;
    if (!c.target || utility || !c.key || c.target.id === mine) continue;
    if (boss(c.target)) {
      castTargets.boss++; hitBosses[targetId(c.target)] = true;
      if (c.missed && (A.isDot(c.key) || c.key === COE)) failAt(c.key, at);
    } else castTargets.off++;
  }
  for (const d of allDmg) {
    if (!boss(d.target)) continue;
    const pet = d.pet !== null && d.pet !== undefined && d.pet !== false;
    if (!pet && num(d.amount) > 0) hitBosses[targetId(d.target)] = true;
    if (!pet && !d.tick && d.key && num(d.amount) <= 0 && (d.hit === 'miss' || d.hit === 'resist' || d.hit === 'immune') && (A.isDot(d.key) || d.key === COE)) failAt(d.key, num(d.t));
  }
  A.bosses = Object.keys(hitBosses).length;
  A.targetsCast = castTargets;

  // DoTs and curses on the boss, and DoTs cast again on it while they still had ticks left
  const conflag = casts.filter(c => c.key === 'conflagrate' && c.status !== 'stopped').map(c => c.t);
  const onBoss = Object.create(null);                                         // key -> intervals
  A.early = Object.create(null);                                              // key -> { n, ticks }
  const debuffs = A.noCasts && rebuilt ? [] : arr(record.debuffs).filter(d => d && d.key && Array.isArray(d.intervals));
  for (const d of debuffs) {
    const ivs = d.intervals.filter(iv => iv && isNum(iv.start)).map(iv => ({ start: iv.start, end: isNum(iv.end) ? iv.end : T, applied: arr(iv.applied).filter(isNum) }))
      .sort((a, b) => a.start - b.start);
    const isBoss = boss(d.target);
    if (isBoss) { const l = onBoss[d.key] || (onBoss[d.key] = []); ivs.forEach(iv => l.push([iv.start, iv.end])); }
    if (!isBoss || !A.isDot(d.key) || A.noCasts) continue;
    // every time it was put on this target, and whether that moment is really known
    const puts = [];
    ivs.forEach((iv, i) => {
      const times = iv.applied.slice().sort((a, b) => a - b);
      if (!times.length || times[0] > iv.start + 0.3) times.unshift(iv.start);
      times.forEach((t, j) => {
        // open at the pull: when it was really put on is only known from a cast before the fight
        let known = true, from = t;
        if (j === 0 && t <= 0.05 && iv.applied.indexOf(t) < 0) {
          const pre = casts.filter(c => c.key === d.key && c.status !== 'stopped' && !c.cut && !c.missed && (!c.target || boss(c.target)) && (isNum(c.end) ? c.end : c.t) <= 0.3);
          if (pre.length) { const c = pre[pre.length - 1]; from = isNum(c.end) ? Math.min(c.end, t) : Math.min(c.t, t); } else known = false;
        }
        const prev = puts[puts.length - 1];
        if (prev && t - prev.t < 0.3) return;
        const gap = j === 0 && i > 0 ? iv.start - ivs[i - 1].end : 0;
        puts.push({ t: from, known, fresh: j === 0 && (i === 0 || gap > 0.15), before: j === 0 && i > 0 ? ivs[i - 1].end : null });
      });
    });
    const f = A.info(d.key, d.id);
    if (!(f.every > 0) || !(f.ticks > 0)) continue;
    const ticked = allDmg.filter(x => x.key === d.key && x.tick && targetId(x.target) === targetId(d.target)).map(x => num(x.t));
    for (let i = 1; i < puts.length; i++) {
      const p = puts[i - 1], q = puts[i];
      if (q.fresh || !p.known) continue;
      if (d.key === 'immolate' && q.before !== null && conflag.some(t => Math.abs(t - q.before) < 0.5)) continue;
      const ran = q.t - p.t;
      if (!(ran > 0) || ran >= f.duration) continue;
      // a tick due at the very moment counts when the log has it
      let done = Math.floor((ran + 0.02) / f.every);
      const due = Math.round(ran / f.every), off = ran - due * f.every;
      if (due > 0 && Math.abs(off) < 0.3) {
        const seen = ticked.some(t => t > q.t - 0.45 && t < q.t + 0.3);
        done = ticked.length ? (seen ? due : due - 1) : off > -0.1 ? due : due - 1;
      }
      const left = f.ticks - done;
      if (left > 0) { const e = A.early[d.key] || (A.early[d.key] = { n: 0, ticks: 0 }); e.n++; e.ticks += left; }
    }
  }
  // your own casts before the pull count, also when the log begins with the fight
  for (const c of casts) {
    if (!(c.t < 0) || c.status === 'stopped' || c.cut || c.missed || !boss(c.target) || !(A.isDot(c.key) || c.key === COE)) continue;
    const at = isNum(c.end) ? c.end : c.t, len = c.key === COE ? 0 : A.info(c.key, c.id).duration;
    const l = onBoss[c.key] || (onBoss[c.key] = []);
    if (len > 0 && !l.some(iv => iv[1] > 0 && iv[0] <= Math.max(0, at) + 1)) l.push([at, at + len]);
  }
  A.up = k => merge(onBoss[k] || [], 0, T);
  A.upKeys = Object.keys(onBoss);
  // a resisted or missed cast is no mistake: judged as if it had landed
  A.upFair = keys => {
    const list = [];
    keys.forEach(k => {
      (onBoss[k] || []).forEach(iv => list.push(iv));
      const len = k === COE ? 10 : Math.min(60, A.info(k).duration || 10);
      (A.failed[k] || []).forEach(t => list.push([t, t + len]));
    });
    return total(merge(list, 0, T));
  };

  // mana at the end: the last the log shows, when that is near the end
  A.endMana = null;
  A.otherCoe = otherCoe(record, SPELLS);
  let lastMana = null;
  const manas = arr(record.mana).filter(m => m && isNum(m.mana) && !(isNum(m.max) && m.max <= 0));
  // nothing but zeros: the log does not hold your mana
  if (manas.some(m => m.mana > 0)) for (const m of manas) if (isNum(m.t) && m.t <= T + 1 && (!lastMana || m.t >= lastMana.t)) lastMana = m;
  if (lastMana && lastMana.t >= T - 20) A.endMana = Math.max(0, lastMana.mana);

  // judged or not
  const n = castTargets.boss + castTargets.off;
  A.offBoss = (n > 0 && castTargets.off / n > ADDS) || (A.bossDmg !== null && A.total > 0 && 1 - A.bossDmg / A.total > ADDS);
  A.noBoss = castTargets.boss === 0 && A.bosses === 0 && !A.upKeys.length;
  A.noDebuffs = A.noCasts && !A.upKeys.length;               // nothing to see DoTs by
  A.dotsJudged = T >= SHORT && A.total > 0 && A.bosses <= 1 && !A.offBoss && !A.noBoss && !A.noDebuffs;
  return A;
}

function niceKey(k) {
  const s = String(k).replace(/^(trinket|item|id):/, '$1 ').replace(/([a-z])([A-Z])/g, '$1 $2');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// A DoT's or curse's seconds in the sim.
function simUp(sim, k) {
  const u = obj(sim && sim.uptime);
  const v = [own(u, k), own(u, 'dot:' + k), k === COE ? own(u, 'coe') : undefined].find(isNum);
  return isNum(v) ? v : null;
}
// The DoTs and curses to show and judge: { id, key, name, you, fair, sim }, the two Banes as one. Seconds; sim for the
// time you were alive in is worked out where it is judged.
function uptimes(A, sim, scale) {
  const T = A.T, out = [], keys = [];
  const note = k => { if (keys.indexOf(k) < 0) keys.push(k); };
  DOTS.forEach(note);
  A.upKeys.forEach(k => { if (A.isDot(k) && !A.isBane(k)) note(k); });
  if (sim) Object.keys(obj(sim.uptime)).forEach(k => { k = k.replace(/^dot:/, ''); if (A.isDot(k) && !A.isBane(k)) note(k); });
  const add = (id, key, name, group) => {
    const you = total(merge([].concat(...group.map(k => A.up(k))), 0, T));
    const parts = group.map(k => simUp(sim, k)).filter(v => v !== null);
    const theirs = sim && parts.length ? Math.min(T, parts.reduce((s, v) => s + v, 0) * scale) : sim ? 0 : null;
    const failed = group.reduce((s, k) => s + (A.failed[k] || []).length, 0);
    if (you >= 0.05 * T || (theirs || 0) >= 0.05 * T || failed) out.push({ id, key, name, you, fair: A.upFair(group), sim: theirs, failed, group });
  };
  const both = BANES.filter(k => A.up(k).length || (sim && simUp(sim, k)));
  add('bane', 'baneOfAgony', both.length === 1 ? A.name(both[0]) : both.every(k => A.name(k).startsWith('Bane')) ? 'A Bane' : both.map(A.name).join(' / '), BANES);
  keys.forEach(k => add(k, k, A.name(k), [k]));
  add('coe', COE, A.name(COE), [COE]);
  CURSES.forEach(k => { if (A.up(k).length) out.push({ id: k, key: k, name: A.name(k), you: total(A.up(k)), fair: total(A.up(k)), sim: null, failed: 0, group: [k], fact: true }); });
  return out;
}

// The part of the fight another Warlock's Curse of the Elements was on the boss (0..1); null when the log does not say.
function otherCoe(record, SPELLS) {
  const b = obj(record.bossDebuffs);
  if (b.known !== true) return null;
  const s = obj(own(SPELLS, COE)), ids = arr(s.ids), name = (s.name || NAMES[COE]).toLowerCase();
  return Math.min(1, arr(b.list).reduce((m, d) => d && !d.mine && (ids.indexOf(d.id) >= 0 || String(d.name).toLowerCase() === name) ? Math.max(m, num(d.share)) : m, 0));
}
// What the sim's buffs are: { text } for the notes, or null when the sim does not say.
function buffNote(record, sim) {
  const used = sim.buffsUsed;
  if (!used || typeof used !== 'object') return null;
  const names = arr(Array.isArray(used) ? used : used.on).map(x => (x && typeof x === 'object' ? x.name : x)).filter(x => typeof x === 'string' && x);
  const mode = sim.buffMode || used.mode, auras = obj(record.auras);
  const listed = names.slice(0, 8).join(', ') + (names.length > 8 ? ' and ' + (names.length - 8) + ' more' : '');
  if (mode === 'usual') {
    if (auras.known !== true) return 'The log does not say which buffs you had: the sim has its usual raid buffs and consumables.';
    const inLog = arr(auras.list).filter(a => a && typeof a.name === 'string' && a.name.length > 3 && num(a.share, 1) >= 0.5).map(a => a.name.toLowerCase());
    const missing = names.filter(n => { const l = n.toLowerCase(); return !inLog.some(x => l.indexOf(x) >= 0 || x.indexOf(l) >= 0); });
    if (names.length && missing.length > names.length / 2) return 'The sim had raid buffs and consumables the log does not show (its usual ones were chosen), so it is ahead for that too.';
    return 'The sim has its usual raid buffs and consumables, not exactly those of the log.';
  }
  if (!names.length) return mode === 'log' ? 'The sim has the buffs of the log: none that count were found, so it has none.' : 'The sim has no buffs.';
  return mode === 'log' ? null : 'The sim has these buffs: ' + listed + '.';   // the page lists the log's own buffs itself
}

// Is Curse of the Elements yours to answer for?
function coeJudged(A, u, record, sim) {
  if (!sim || !(u.sim >= 0.05 * A.T)) return false;
  if (A.otherCoe !== null && A.otherCoe >= 0.5) return false;   // another Warlock had it
  if (u.you >= 0.05 * A.T || num(A.castsOf[COE]) > 0 || u.failed) return true;
  if (A.otherCoe !== null) return !CURSES.some(k => A.up(k).length);
  if (record.otherCoe === true || (isNum(record.warlocks) && record.warlocks > 1)) return false;
  if (CURSES.some(k => A.up(k).length)) return false;
  return record.otherCoe === false || record.warlocks === 1 || (num(record.size) > 0 && record.size <= 5);
}

// What a DoT's missing seconds were worth: its ticks, less the casting it saves; null when the ticks are not known.
function dotLoss(A, u, missing) {
  let f = A.info(u.key);
  if (u.id === 'bane' && !(f.tickDmg > 0)) f = A.info('baneOfDoom');
  if (!(f.tickDmg > 0) || !(f.duration > 0)) return null;
  return missing * (f.tickDmg * f.ticks / f.duration - A.rate * Math.max(A.gcd, f.cast) / f.duration);
}

// ---------------------------------------------------------------------------------------------------------------------
// what it cost
// ---------------------------------------------------------------------------------------------------------------------
function findCosts(A, record, sim, scale, ups) {
  const T = A.T, rows = [], part = T > 0 ? A.alive / T : 0;
  const add = (id, title, detail, lost) => { if (isNum(lost) && lost > 0) rows.push({ id, title, detail, dps: lost / T }); };

  // 1. time not casting beyond the sim's
  if (!A.noCasts && A.idle - A.simIdle > 0.3) {
    add('idle', 'Time not casting', sec(A.idle) + ' with no cast and no global cooldown running; the sim: ' + sec(A.simIdle), (A.idle - A.simIdle) * A.rate);
  }
  // 2. dead
  if (A.dead > 0.5) add('dead', 'Dead', 'You were dead for ' + sec(A.dead), A.dead * A.rate);
  // 3. casts stopped
  if (!A.noCasts && A.stopped.s > 0.3) {
    add('stopped', 'Casts you stopped', count(A.stopped.n, 'One cast', 'casts') + ' stopped (by moving, by hand or by an enemy) after ' + sec(A.stopped.s) + ' of casting in all', A.stopped.s * A.rate);
  }
  if (A.dotsJudged) {
    // 4. and 5. DoTs and Curse of the Elements
    for (const u of ups) {
      if (u.fact || u.sim === null) continue;
      const missing = u.sim * part - u.fair - (u.id === 'coe' ? num(A.otherCoe) * T : 0);   // another Warlock's counts too
      if (!(missing >= 1) || 100 * missing / T < 2) continue;
      let said = 'On the boss for ' + share(u.you, T) + ' of the fight; the sim: ' + share(u.sim, T);
      if (u.failed) said += '. ' + count(u.failed, 'One resisted or missed cast is', 'resisted or missed casts are') + ' not held against you';
      if (u.id === 'coe') {
        const s = obj(own(obj(sim.spells), COE));
        const pct = [s.dmgTakenPct, s.pct].find(isNum);
        if (pct > 0 && coeJudged(A, u, record, sim)) {
          add('coe', u.name + ' down', said + '. Your own damage only; at least this much, as the curse also takes away resistance', missing * (A.total / T) * pct / 100);
        }
        continue;
      }
      add('dot:' + u.id, u.id === 'bane' ? 'No Bane on the boss' : u.name + ' down', said, dotLoss(A, u, missing));
    }
    // 6. cast again too early
    for (const k of Object.keys(A.early)) {
      const e = A.early[k], f = A.info(k);
      add('early:' + k, A.name(k) + ' cast again too early', count(e.n, 'Once', 'times') + ', cutting off ' + count(e.ticks, '1 tick', 'ticks') + ' that were still to come', e.ticks * f.tickDmg);
    }
  }
  // 7. Life Taps
  if (A.spare >= 1) {
    add('taps', 'Life Taps you did not need', 'You ended with ' + whole(A.endMana) + ' mana: about ' + count(A.spare, 'one tap', 'taps') + ' more than the sim, a global cooldown each', A.spare * A.gcd * A.rate);
  }
  // 8. the demon
  if (A.petStill) {
    add('demon', 'Your demon stood still', 'No attack of your demon for ' + sec(A.away.seconds) + ' while you were alive: it stood about, was out of range or dead', A.away.seconds * A.demonDps);
  }

  const least = Math.max(1, 0.002 * A.dps);
  const kept = rows.filter(r => r.dps >= least).sort((a, b) => b.dps - a.dps || (a.id < b.id ? -1 : 1));
  // a build that needs a demon, and none in the log: before everything else
  if (A.demonMissing) kept.unshift({ id: 'noDemon', title: 'No demon', detail: 'Your build needs a demon and the log shows none. The number is what the sim\'s demon does itself; what it gives you comes on top', dps: T > 0 ? A.demonDps * A.alive / T : 0 });
  kept.forEach(r => { r.dps = Math.round(r.dps * 10) / 10; });
  return kept.slice(0, MAX_ROWS);
}

// ---------------------------------------------------------------------------------------------------------------------
// facts and spells
// ---------------------------------------------------------------------------------------------------------------------
function findFacts(A, record, sim, scale, ups) {
  const T = A.T, facts = [], part = T > 0 ? A.alive / T : 0;
  const add = (id, label, you, theirs, warn) => facts.push({ id, label, you, sim: sim && theirs !== undefined ? theirs : null, warn: !!warn });

  if (!A.noCasts) add('idle', 'Time not casting', timeShare(A.idle, T), sim ? timeShare(A.simIdle, T) : null,
    T >= SHORT && (sim ? A.idle - A.simIdle > Math.max(1, 0.02 * T) : A.idle > Math.max(3, 0.1 * A.alive)));
  if (A.dead > 0.5) add('dead', 'Dead', timeShare(A.dead, T), '-', true);
  if (!A.noCasts && A.stopped.n > 0) add('stopped', 'Casts stopped', A.stopped.n + ' (' + sec(A.stopped.s) + ')', '0', A.stopped.s > 0.02 * T);
  if (!A.noDebuffs) for (const u of ups) {
    let warn = false;
    if (sim && !u.fact && u.sim !== null && A.dotsJudged) {
      const missing = u.sim * part - u.fair - (u.id === 'coe' ? num(A.otherCoe) * T : 0);
      const lost = u.id === 'coe' ? null : dotLoss(A, u, missing);   // a DoT that hardly pays is no reason for orange
      warn = missing >= 1 && 100 * missing / T >= 5 && (u.id !== 'coe' || coeJudged(A, u, record, sim)) && (lost === null || lost / T >= Math.max(1, 0.002 * A.dps));
    } else if (!sim && A.dotsJudged && !u.fact && u.id !== 'coe') {
      // a DoT you kept casting, down for a good part of the fight
      const n = u.group.reduce((s, k) => s + num(A.castsOf[k]), 0);
      warn = n >= 3 && u.fair < 0.75 * A.alive;
    }
    add('up:' + u.id, u.name + ' on the boss', share(u.you, T), u.sim !== null ? share(u.sim, T) : null, warn);
  }
  const failed = Object.keys(A.failed).reduce((s, k) => s + A.failed[k].length, 0);
  if (failed) add('resisted', 'DoT and curse casts resisted or missed', String(failed), null, false);
  const early = Object.keys(A.early).reduce((s, k) => ({ n: s.n + A.early[k].n, ticks: s.ticks + A.early[k].ticks }), { n: 0, ticks: 0 });
  if (early.n) add('early', 'DoTs cast again too early', early.n + ' (' + count(early.ticks, '1 tick', 'ticks') + ' lost)', null, A.dotsJudged && early.ticks >= 3);
  const taps = num(A.castsOf.lifeTap);
  if (!A.noCasts && (taps > 0 || (sim && num(sim.lifeTaps) >= 0.5))) add('taps', 'Life Taps', String(taps), sim ? one(num(sim.lifeTaps) * scale) : null, A.spare >= 1);
  if (A.endMana !== null) add('mana', 'Mana at the end', whole(A.endMana), sim && isNum(sim.endMana) ? whole(sim.endMana) : null, false);
  if (A.bossDmg !== null && A.total > 0) {
    add('boss', 'Your damage on the boss', whole(A.bossDmg) + ' (' + share(A.bossDmg, A.total) + ')', null, false);
    if (A.bossDmg < 0.95 * A.total && T > 0) add('bossDps', 'DPS on the boss alone', one(A.bossDmg / T), sim ? one(sim.dps) : null, false);
  }
  if (A.pet > 0 || A.simPet > 0) add('demon', 'Damage of your demon', whole(A.pet) + (A.total > 0 ? ' (' + share(A.pet, A.total) + ')' : ''), sim ? whole(A.simPet) : null, A.petStill || A.petLow || A.demonMissing);
  if (A.away.seconds > 0) add('demonAway', 'Your demon stood still', timeShare(A.away.seconds, T), '0.0 s (0%)', A.petStill);
  return facts;
}

function findSpells(A, record, sim, scale, SPELLS) {
  const rows = new Map();
  const get = k => { const key = plainKey(k); if (!rows.has(key)) rows.set(key, { key, name: A.name(k), casts: null, simCasts: null, dmg: 0, simDmg: null, share: 0, behind: false }); return rows.get(key); };
  const by = obj(obj(record.totals).byKey);
  // an item or proc the log names like a row of the sim
  const simNames = obj(sim && sim.names), sameName = n => Object.keys(simNames).find(k => simNames[k] === n);
  for (const k of Object.keys(by)) {
    const r = obj(by[k]), x = get((!own(SPELLS, k) && typeof r.name === 'string' && sameName(r.name)) || k);
    x.dmg += num(r.dmg);
    if (!A.noCasts && isNum(r.casts) && (r.casts > 0 || !isPetKey(k, SPELLS))) x.casts = num(x.casts) + r.casts;
  }
  for (const k of Object.keys(A.castsOf)) { const x = get(k); if (!(x.casts >= A.castsOf[k])) x.casts = A.castsOf[k]; }
  if (sim) {
    for (const k of Object.keys(obj(sim.byKey))) {
      const r = obj(sim.byKey[k]), c = num(r.casts) * scale, d = num(r.dmg) * scale;
      if (c < 0.05 && d < 0.5) continue;
      const x = get(k);
      if (c > 0 && !isPetKey(k, SPELLS)) x.simCasts = Math.round((num(x.simCasts) + c) * 10) / 10;
      if (d > 0) x.simDmg = num(x.simDmg) + d;
      if (!A.noCasts && x.casts === null && x.simCasts !== null && own(SPELLS, x.key)) x.casts = 0;
    }
  }
  const list = Array.from(rows.values());
  for (const x of list) {
    x.share = A.total > 0 ? x.dmg / A.total : 0;
    x.behind = !!(A.total > 0 && x.simDmg !== null && x.dmg < 0.9 * x.simDmg && x.simDmg - x.dmg > 0.01 * A.total);
  }
  return list.filter(x => x.dmg > 0 || num(x.casts) > 0 || x.simCasts !== null || x.simDmg !== null)
    .sort((a, b) => b.dmg - a.dmg || num(b.simDmg) - num(a.simDmg) || num(b.casts) - num(a.casts) || (a.key < b.key ? -1 : 1));
}

// ---------------------------------------------------------------------------------------------------------------------
// one fight
// ---------------------------------------------------------------------------------------------------------------------
export function evaluate(record, sim, SPELLS) {
  record = obj(record);
  SPELLS = obj(SPELLS);
  if (!(sim && num(sim.dps) > 0 && num(sim.dur) > 0)) sim = null;
  const A = analyse(record, sim, SPELLS), T = A.T;
  const scale = sim ? T / sim.dur : 1, part = T > 0 ? A.alive / T : 0;
  A.idle = Math.max(0, A.alive - A.busy);
  A.simIdle = sim ? Math.max(0, sim.dur - num(sim.busy, sim.dur)) * scale * part : null;
  // the demon: the time it stood still is judged; that it hit for less is only said (and not when it went down with you)
  A.simPet = sim ? num(sim.petDmg) * scale * part : 0;
  A.demonDps = sim ? num(sim.petDmg) / sim.dur : 0;
  A.away = demonAway(record, A.deadIv);
  A.petStill = !!sim && T >= SHORT && A.pet > 0 && A.simPet > 0 && A.away.seconds > 0;
  A.petLow = !!sim && T >= SHORT && A.pet > 0 && A.simPet > 0 && A.dead < 5 && A.pet < 0.7 * (A.simPet - A.away.seconds * A.demonDps);
  A.demonMissing = !!sim && sim.demonMissing === true && !(A.pet > 0);
  A.spare = 0;
  if (sim && !A.noCasts && T >= SHORT && A.endMana !== null && num(sim.manaPerTap) > 0) {
    A.spare = Math.max(0, Math.min(Math.floor(num(A.castsOf.lifeTap) - num(sim.lifeTaps) * scale), Math.floor(A.endMana / sim.manaPerTap)));
  }
  const ups = uptimes(A, sim, scale);
  const judged = !!sim && T >= SHORT && A.total > 0;

  const ev = { dps: A.dps, simDps: sim ? sim.dps : null, pct: sim ? 100 * A.dps / sim.dps : null, better: null, judged,
    dotsJudged: A.dotsJudged, noCasts: A.noCasts, rate: A.rate, costs: [], costNote: '', facts: findFacts(A, record, sim, scale, ups), spells: findSpells(A, record, sim, scale, SPELLS), notes: [] };
  const sorted = arr(sim && sim.sorted).filter(isNum);
  if (sorted.length) ev.better = 100 * sorted.filter(x => x < A.dps).length / sorted.length;

  const forever = A.forever;
  if (judged) {
    const rows = ev.costs = findCosts(A, record, sim, scale, ups);
    const unjudged = A.bosses > 1 ? 'DoTs were not judged, because you attacked several bosses.' : A.noBoss ? 'DoTs were not judged, because the log shows none of your casts on the boss.'
      : A.bossDmg !== null && A.bossDmg < 0.95 * A.total ? 'DoTs were not judged, because ' + share(A.total - A.bossDmg, A.total) + ' of your damage was on adds, not on the boss.'
      : 'DoTs were not judged, because much of what you cast was not on the boss.';
    ev.costNote = rows.length ? 'Estimates. They overlap, so do not add them up. What the boss made you do counts too.'
      : !A.dotsJudged ? unjudged + ' So this is only part of the picture.'
      : A.petLow ? 'Nothing you cast stands out; your demon did less than the sim\'s.'
      : 'What is left is luck (crits, misses, procs) and the order of your casts.';
    if (rows.length && !A.dotsJudged && !A.noDebuffs) ev.costNote += ' ' + unjudged;
    if (A.noCasts) ev.costNote = rows.length ? ev.costNote + ' ' + NO_CASTS : NO_CASTS;
  } else if (T < SHORT) ev.costNote = 'Too short a fight to judge.';
  else if (!(A.total > 0)) ev.costNote = 'The log shows no damage of yours in this fight, so nothing can be put into numbers.';
  else if (!forever) ev.costNote = 'No sim comparison: the sim plays WoW Forever, and spells and talents differ in this version of the game.';
  else ev.costNote = 'There is no sim of this fight, so nothing is put into numbers. The facts come from the log alone.';

  // notes
  const n = ev.notes;
  if (A.noCasts) n.push(NO_CASTS + (A.noDebuffs ? ' It holds no debuffs of yours either, so DoTs are not judged.' : ''));
  if (!sim && !forever && ev.costNote.indexOf('No sim comparison') !== 0) n.push('No sim comparison: the sim plays WoW Forever, and spells and talents differ in this version of the game.');
  if (record.kill === false && record.encounterID !== 0) n.push('A wipe: the fight ended early, so compare with care.' + (sim ? ' The sim ends its fight on purpose, yours was cut off.' : ''));
  if (judged && A.dead > 0.5) n.push('You died: the rest is judged on the ' + clock(A.alive) + ' you were alive.');
  if (T >= SHORT && A.total > 0) {
    if (A.noDebuffs) { /* said above */ } else if (A.bosses > 1) n.push('You attacked ' + A.bosses + ' different bosses: DoTs are not judged.');
    else if (A.noBoss) n.push('The log shows none of your casts on the boss: DoTs are not judged.');
    else if (A.offBoss) n.push('Much of what you did was not on the boss: DoTs are not judged.');
  }
  if (sim) {
    n.push('The sim fights one target for the same time, without moving.');
    const buffs = buffNote(record, sim);
    if (buffs) n.push(buffs);
    if (A.bossDmg !== null && A.total > 0 && A.bossDmg < 0.95 * A.total) n.push(share(A.total - A.bossDmg, A.total) + ' of your damage was on other targets than the boss; it raises your number next to the sim.');
    if (sim.dur < 0.98 * T) n.push('A very long fight: the sim played ' + clock(sim.dur) + ' of it, its numbers are scaled up.');
    const coe = ups.find(u => u.id === 'coe');
    if (A.dotsJudged && coe && coe.sim >= 0.05 * T && coe.you < 0.05 * T && !coeJudged(A, coe, record, sim)) {
      n.push(A.otherCoe >= 0.5 ? 'Another Warlock kept Curse of the Elements on the boss, so it was not your job.'
        : A.otherCoe !== null ? 'You did not keep Curse of the Elements up (the sim does): fine if you were to keep another curse.'
        : 'You did not keep Curse of the Elements up (the sim does): fine if another Warlock did or you had another curse.');
    }
    if (A.petLow) {
      n.push('Your demon did ' + whole(A.pet) + ' damage; the sim\'s: ' + whole(A.simPet) + '. ' + (!A.away.known ? 'The log has too few of its attacks to say why.'
        : A.away.seconds <= 0.05 * A.alive ? 'It attacked all the time but hit for less (buffs, armor or talents).' : 'Beside the time it stood still it hit for less (buffs, armor or talents).'));
    }
    if (A.demonMissing) n.push('Your build needs a demon, but the log shows none: bring one, or choose the build you played if this is not it.');
    else if (A.total > 0 && num(sim.petDmg) > 0 && !(A.pet > 0)) n.push('The log shows no damage of a demon of yours (the sim has one).');
  }
  if (num(record.skipped) > 0) n.push('Some lines of the log could not be read; the numbers may be a little off.');
  return clean(ev);
}

// ---------------------------------------------------------------------------------------------------------------------
// all fights of a report
// ---------------------------------------------------------------------------------------------------------------------
export function evaluateRaid(list, SPELLS) {
  const rows = [], seen = new Map();
  for (const x of arr(list)) {
    if (!x || !x.record) continue;
    const r = x.record, ev = x.ev || evaluate(r, x.sim || null, SPELLS);
    const top = arr(ev.costs)[0];
    rows.push({ uid: r.uid, name: typeof r.name === 'string' ? r.name : '', kill: r.kill === undefined || r.kill === null ? null : !!r.kill, dur: num(r.dur), time: clock(r.dur), dps: num(ev.dps),
      simDps: isNum(ev.simDps) ? ev.simDps : null, pct: isNum(ev.pct) ? ev.pct : null, better: isNum(ev.better) ? ev.better : null, judged: !!ev.judged,
      biggest: top ? { id: top.id, title: top.title, dps: top.dps } : null });
    for (const c of arr(ev.costs)) {
      if (!seen.has(c.id)) seen.set(c.id, { id: c.id, title: c.title, count: 0, sum: 0 });
      const s = seen.get(c.id);
      s.count++; s.sum += num(c.dps);
    }
  }
  // the average, weighted by length: kills, or the wipes when there is no kill; very short fights say nothing
  const usable = rows.filter(r => r.pct !== null && r.judged);
  const kills = usable.filter(r => r.kill !== false), from = kills.length ? kills : usable;
  const time = from.reduce((s, r) => s + r.dur, 0);
  const repeated = Array.from(seen.values()).filter(s => s.count >= 2).map(s => ({ id: s.id, title: s.title, count: s.count, avgDps: Math.round(10 * s.sum / s.count) / 10, totalDps: Math.round(10 * s.sum) / 10 }))
    .sort((a, b) => b.totalDps - a.totalDps || b.count - a.count || (a.id < b.id ? -1 : 1));
  return clean({ rows, repeated, avgPct: time > 0 ? from.reduce((s, r) => s + r.pct * r.dur, 0) / time : null, avgOf: from.length ? (kills.length ? 'kills' : 'wipes') : null, fights: rows.length });
}
