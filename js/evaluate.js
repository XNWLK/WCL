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
const ADDS_BOSS = 0.1;        // more than this share on adds: "better than x% of the sim's fights" counts the boss alone
const LATE = 3;               // a first cast this late (seconds) is a point of its own, not a pause
const AT_PULL = 15;           // a boss first attacked within this many seconds was there at the pull
const AWAY = 8;               // this long without hitting a boss, casting at other enemies: time on adds, DoTs not judged
const AMPLIFY = 2.5;          // a Bane cast this soon after Amplify Curse was cast for it
const CHANNEL_KEYS = ['wrack', 'drainLife', 'drainSoul', 'hellfire', 'rainOfFire'];
const CHANNEL_MANA = { wrack: 200 };   // mana per cast, from the sim's spell data (others: not known here, so not counted)
const CHANNEL_SPEEDS = { wrack: ['corruption', 'baneOfAgony', 'siphonLife'] };   // while Wrack channels these tick twice as fast (sim data, patch of 2026-11-10)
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
// What of a (merged) is also in b (merged).
function within(a, b) { return without(a, without([[-1e9, 1e9]], b)); }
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
  const A = { T, casts, boss, noCasts: record.noCasts === true, forever: isForever(record), dmgList: allDmg };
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
  const amps = casts.filter(c => c.key === 'amplifyCurse' && c.status !== 'stopped').map(c => c.t);
  const onBoss = Object.create(null);                                         // key -> intervals
  A.early = Object.create(null);                                              // key -> { n, ticks }
  A.amplified = [];                                                           // Banes cast again right after Amplify Curse: [t]
  // a DoT put on again without a cast of yours (a boss that renews debuffs) is nobody's recast; a log without such casts is taken as it is
  const castAt = (k, t) => !(num(A.castsOf[k]) > 0) || casts.some(c => c.key === k && c.status !== 'stopped' && (isNum(c.end) ? c.end : c.t) >= t - 0.7 && c.t <= t + 0.3);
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
        puts.push({ t: from, known, fresh: j === 0 && (i === 0 || gap > 0.15), before: j === 0 && i > 0 ? ivs[i - 1].end : null, cast: castAt(d.key, t) });
      });
    });
    const f = A.info(d.key, d.id);
    if (!(f.every > 0) || !(f.ticks > 0)) continue;
    const ticked = allDmg.filter(x => x.key === d.key && x.tick && targetId(x.target) === targetId(d.target)).map(x => num(x.t));
    for (let i = 1; i < puts.length; i++) {
      const p = puts[i - 1], q = puts[i];
      if (q.fresh || !p.known || !q.cast) continue;
      if (A.isBane(d.key) && q.t - p.t < f.duration && amps.some(t => t >= q.t - AMPLIFY && t <= q.t + 0.1)) { A.amplified.push(q.t); continue; }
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
  A.upFairList = keys => {
    const list = [];
    keys.forEach(k => {
      (onBoss[k] || []).forEach(iv => list.push(iv));
      const len = k === COE ? 10 : Math.min(60, A.info(k).duration || 10);
      (A.failed[k] || []).forEach(t => list.push([t, t + len]));
    });
    return merge(list, 0, T);
  };
  A.upFair = keys => total(A.upFairList(keys));

  // the first cast: one that comes late is a point of its own (waiting for the tank's threat is fine, but it costs)
  const first = casts.find(c => c.key && !c.offGcd && !(own(SPELLS, c.key) && SPELLS[c.key].offGcd));
  A.late = !A.noCasts && first && first.t >= LATE && !A.deadIv.some(d => d[0] <= first.t) ? Math.min(T, first.t) : 0;

  // the time DoTs are judged in: from when each boss was there (at the pull, or when you first went for it) to its end or yours,
  // without the stretches on adds (no hit on a boss for 8 s and more while casting at other enemies) and without a late start
  const ownHit = d => !(d.pet !== null && d.pet !== undefined && d.pet !== false);
  const marks = new Map(), names = new Map(), hitsOn = new Map();
  const mark = (tg, a, b) => {
    if (!tg || !boss(tg) || !isNum(a)) return;
    const p = targetId(tg), m = marks.get(p);
    if (!names.has(p) && typeof tg.name === 'string') names.set(p, tg.name);
    if (!m) marks.set(p, [a, isNum(b) ? b : a]); else { m[0] = Math.min(m[0], a); m[1] = Math.max(m[1], isNum(b) ? b : a); }
  };
  for (const c of casts) if (c.status !== 'stopped' && c.target && c.target.id !== mine) mark(c.target, c.t);
  for (const x of allDmg) if (ownHit(x) && (num(x.amount) > 0 || x.tick) && isNum(x.t)) { mark(x.target, x.t); if (boss(x.target)) hitsOn.set(targetId(x.target), num(hitsOn.get(targetId(x.target))) + num(x.amount)); }
  for (const d of debuffs) for (const iv of d.intervals) if (iv && isNum(iv.start)) mark(d.target, iv.start, isNum(iv.end) ? iv.end : T);
  // the boss you went for last stood to the end (the fight ends with it); one before it, until your last hit on it
  const lastOf = Math.max(...Array.from(marks.values()).map(m => m[1]), -1);
  // a boss that comes later gets the time of three casts to put the curse and the DoTs on (the sim needs those at the pull too)
  let win = marks.size ? merge(Array.from(marks.values()).map(m => [m[0] <= AT_PULL ? 0 : m[0] + 3 * A.gcd, m[1] >= T - 10 || m[1] >= lastOf ? T : m[1]]), 0, T) : [[0, T]];
  const onBossAt = casts.filter(c => c.status !== 'stopped' && boss(c.target)).map(c => c.t)
    .concat(allDmg.filter(x => ownHit(x) && boss(x.target) && isNum(x.t)).map(x => x.t)).sort((a, b) => a - b);
  const away = [];
  for (const span of win) {
    const pts = [span[0]].concat(onBossAt.filter(t => t > span[0] && t < span[1]), [span[1]]);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (b - a >= AWAY && casts.some(c => c.status !== 'stopped' && c.t > a && c.t < b && c.target && c.target.id !== mine && !boss(c.target) && c.key !== 'lifeTap')) away.push([a, b]);
    }
  }
  win = without(win, merge(away, 0, T));
  if (A.late) win = without(win, [[0, A.late]]);
  A.win = win;
  A.winAlive = total(without(win, A.deadIv));
  A.winFull = A.winAlive >= A.alive - 1;
  A.awaySec = total(merge(away, 0, T));
  const why = [];
  if (Array.from(marks.values()).some(m => m[0] > AT_PULL)) why.push('from when you first attacked each boss');
  if (A.late) why.push('from your first cast');
  if (A.awaySec > 0) why.push('without ' + sec(A.awaySec) + ' on other enemies');
  if (A.dead > 0.5) why.push('while alive');
  A.winWhy = why.length ? why.join(', ') : 'while the boss was there';
  const mainAt = Array.from(hitsOn).sort((a, b) => b[1] - a[1])[0];
  A.mainBoss = mainAt ? names.get(mainAt[0]) || null : null;
  A.mainPlace = mainAt ? mainAt[0] : null;
  A.bossesHit = hitsOn.size;

  // Curse of the Elements of another Warlock: yours taken off by theirs, or theirs there first
  A.coeReplaced = [];
  const coeDur = num(obj(own(SPELLS, COE)).duration) || 300;
  const coeOther = record.otherCoe === true || arr(obj(record.bossDebuffs).list).some(x => x && x.other === true && isCoeEntry(x, SPELLS));
  if (coeOther) for (const d of debuffs) {
    if (d.key !== COE || !boss(d.target)) continue;
    const last = num(obj(marks.get(targetId(d.target)))[1], T);
    for (const iv of d.intervals) {
      const end = isNum(iv.end) ? iv.end : T;
      if (isNum(iv.start) && end < T - 1 && end < last - 2 && end - iv.start < coeDur - 3) A.coeReplaced.push(end);
    }
  }

  // mana at the end: the last the log shows, when that is near the end
  A.endMana = null;
  A.otherCoe = otherCoe(record, SPELLS, A, debuffs, boss);
  // Curse of the Elements per enemy: it only raises the damage on the enemy it is on, so each boss is judged on its own,
  // in the time it was there (as for the DoTs, without the stretches on adds), weighted by your damage on it
  // Several bosses at the pull cannot all be cursed at once: a global cooldown each for the others. Another Warlock's curse is
  // only known on the main boss: when one was cursing in this fight, the other bosses are left out (whose curse it was is not known).
  A.coeTargets = [];
  const atPull = Array.from(hitsOn.keys()).filter(p => marks.has(p) && marks.get(p)[0] <= AT_PULL).length;
  for (const [p, dmg] of hitsOn) {
    const m = marks.get(p);
    if (!m || !(dmg > 0)) continue;
    if (coeOther && p !== A.mainPlace) continue;
    let live = without([[m[0] <= AT_PULL ? Math.max(0, atPull - 1) * A.gcd : m[0] + 3 * A.gcd, m[1] >= T - 10 || m[1] >= lastOf ? T : m[1]]], A.deadIv);
    if (A.late) live = without(live, [[0, A.late]]);
    const on = [];
    for (const d of debuffs) if (d.key === COE && targetId(d.target) === p) d.intervals.forEach(iv => { if (iv && isNum(iv.start)) on.push([iv.start, isNum(iv.end) ? iv.end : T]); });
    for (const c of casts) if (c.key === COE && c.missed && c.status !== 'stopped' && targetId(c.target) === p) on.push([num(c.end, c.t), num(c.end, c.t) + 10]);
    const seconds = total(live);
    if (seconds >= 1) A.coeTargets.push({ place: p, name: names.get(p) || 'the boss', dmg, seconds, up: total(within(merge(on, 0, T), live)), other: p === A.mainPlace ? num(A.otherCoe) : 0 });
  }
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
  // several bosses: judged together (a DoT counts while it is on any of them), in the time they were there
  A.dotsJudged = T >= SHORT && A.total > 0 && A.winAlive >= SHORT && !A.offBoss && !A.noBoss && !A.noDebuffs;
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
    // in the time judged (A.win): what you had, and what counts as fair
    const winYou = total(within(merge([].concat(...group.map(k => A.up(k))), 0, T), A.win)), winFair = total(within(A.upFairList(group), A.win));
    if (you >= 0.05 * T || (theirs || 0) >= 0.05 * T || failed) out.push({ id, key, name, you, fair: A.upFair(group), winYou, winFair, sim: theirs, failed, group });
  };
  const both = BANES.filter(k => A.up(k).length || (sim && simUp(sim, k)));
  add('bane', 'baneOfAgony', both.length === 1 ? A.name(both[0]) : both.every(k => A.name(k).startsWith('Bane')) ? 'A Bane' : both.map(A.name).join(' / '), BANES);
  keys.forEach(k => add(k, k, A.name(k), [k]));
  add('coe', COE, A.name(COE), [COE]);
  CURSES.forEach(k => { if (A.up(k).length) out.push({ id: k, key: k, name: A.name(k), you: total(A.up(k)), fair: total(A.up(k)), sim: null, failed: 0, group: [k], fact: true }); });
  return out;
}

// The part of the fight another Warlock's Curse of the Elements was on the boss (0..1); null when the log does not say.
// The list is about the main boss and merges everybody's: when you had it there too, theirs is the rest (one curse takes
// the place of the other, so the two do not overlap).
function isCoeEntry(d, SPELLS) {
  const s = obj(own(SPELLS, COE)), ids = arr(s.ids), name = (s.name || NAMES[COE]).toLowerCase();
  return ids.indexOf(d.id) >= 0 || String(d.name).toLowerCase() === name;
}
function otherCoe(record, SPELLS, A, debuffs, boss) {
  const b = obj(record.bossDebuffs);
  if (b.known !== true) return null;
  const T = A.T, list = [];
  for (const d of debuffs) if (d.key === COE && boss(d.target) && (A.mainPlace === null || targetId(d.target) === A.mainPlace)) d.intervals.forEach(iv => { if (iv && isNum(iv.start)) list.push([iv.start, isNum(iv.end) ? iv.end : T]); });
  const mine = T > 0 ? total(merge(list, 0, T)) / T : 0;
  return Math.min(1, arr(b.list).reduce((m, d) => !d || !isCoeEntry(d, SPELLS) ? m : !d.mine ? Math.max(m, num(d.share)) : d.other === true ? Math.max(m, num(d.share) - mine) : m, 0));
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

// Channels cut short: per channel spell { key, name, casts, landed, ticksPerCast, simTicksPerCast, full, avgSeconds, shortest:[t],
// dmgPerCast, simDmgPerCast, lost } (lost = damage, an estimate; null without the sim). Resisted casts are left out of yours.
// What a short channel costs, without what the pauses already count: the time after its last tick, the mana of the casts
// started again (a Life Tap each, a global cooldown), and for Wrack the faster DoT ticks of the seconds it did not channel.
function channelsOf(A, sim, scale) {
  const out = [], simBy = obj(sim && sim.byKey), simSp = obj(sim && sim.spells);
  for (const k of CHANNEL_KEYS) {
    const list = A.casts.filter(c => c.key === k && c.status !== 'stopped' && !c.cut && c.t >= 0);
    if (list.length < 3) continue;
    const f = A.info(k), every = f.every || 1, full = f.ticks || Math.round((f.duration || 0) / every);
    const mine = A.dmgList.filter(d => d.key === k && (d.pet === null || d.pet === undefined || d.pet === false) && isNum(d.t));
    const ticks = mine.filter(d => d.tick).map(d => d.t), fails = mine.filter(d => !d.tick && num(d.amount) <= 0 && (d.hit === 'miss' || d.hit === 'resist' || d.hit === 'immune')).map(d => d.t);
    const rows = list.map((c, i) => {
      const next = list[i + 1] ? list[i + 1].t : Infinity, until = Math.min(next, c.t + (f.duration || 10) + 0.5);
      const n = ticks.filter(t => t > c.t + 0.05 && t <= until + 0.001).length, missed = c.missed === true || fails.some(t => Math.abs(t - c.t) < 0.6 || Math.abs(t - num(c.end, c.t)) < 0.3);
      const len = isNum(c.end) && c.end > c.t + 0.05 ? c.end - c.t : n * every;
      return { t: c.t, n, missed: missed && n === 0, len, partial: isNum(c.end) && c.end > c.t + 0.05 && n < full ? Math.max(0, c.end - (c.t + n * every) - 0.2) : 0 };
    });
    const landed = rows.filter(r => !r.missed), got = landed.reduce((s, r) => s + r.n, 0);
    if (landed.length < 3) continue;
    const sb = obj(own(simBy, k)), simPer = num(sb.casts) > 0 ? num(sb.ticks) / sb.casts : null;
    const per = got / landed.length, dmg = mine.reduce((s, d) => s + num(d.amount), 0);
    const short = landed.filter(r => r.n < full).sort((a, b) => a.n - b.n || a.t - b.t).slice(0, 6).map(r => r.t).sort((a, b) => a - b);
    let lost = null, parts = null;
    if (sim && simPer !== null && simPer - per > 0.3) {
      // the time after the last tick: no tick of its own (the DoTs still tick faster then); valued at your own average tick
      const tickDmg = got > 0 ? mine.filter(d => d.tick).reduce((s, d) => s + num(d.amount), 0) / got : 0;
      const partial = landed.reduce((s, r) => s + r.partial, 0) * tickDmg / every;
      const extra = Math.max(0, landed.length - got / simPer), mana = num(own(CHANNEL_MANA, k));
      const taps = mana > 0 && num(sim.manaPerTap) > 0 ? extra * mana / sim.manaPerTap * A.gcd * A.rate : 0;
      // the DoTs that tick faster while it channels: what the missing channel seconds would have added
      // the seconds the sim channels it in all (for the time you were alive) beyond yours: shorter channels mean less of that time
      // (less the pauses and stopped casts beyond the sim's: those are counted as time not casting already)
      const counted = Math.max(0, num(A.idle) - num(A.late) - num(A.simIdle)) + num(A.stopped && A.stopped.s);
      const missingSec = Math.max(0, num(sb.ticks) * every * scale * (A.T > 0 ? A.alive / A.T : 0) - landed.reduce((s, r) => s + r.len, 0) - counted);
      const bonus = arr(own(CHANNEL_SPEEDS, k)).reduce((s, d) => { const x = obj(own(simSp, d)); return s + (num(x.tickEvery) > 0 ? num(x.tickDmg) / x.tickEvery : 0) * (A.T > 0 ? total(A.up(d)) / A.T : 0); }, 0);
      lost = partial + taps + missingSec * bonus;
      parts = { afterLastTick: partial, mana: taps, fasterDots: missingSec * bonus, seconds: missingSec };
    }
    out.push({ key: k, name: A.name(k), casts: list.length, landed: landed.length, ticksPerCast: per, simTicksPerCast: simPer, fullTicks: full, full: landed.filter(r => r.n >= full).length,
      avgSeconds: landed.reduce((s, r) => s + r.len, 0) / landed.length, shortest: short, dmgPerCast: dmg / landed.length, simDmgPerCast: num(sb.casts) > 0 ? num(sb.dmg) / sb.casts : null, lost, parts });
  }
  return out;
}
// Curse of the Elements judged per enemy: { seconds: damage-weighted (missing seconds x your damage per second there), text } or
// null when nothing is missing beyond 1 s and 2% of the fight.
function coePerEnemy(A, u) {
  const frac = A.T > 0 ? u.sim / A.T : 0, all = A.coeTargets.reduce((s, x) => s + x.dmg, 0);
  if (!(all > 0)) return null;
  const rows = A.coeTargets.map(x => Object.assign({ missing: Math.max(0, frac * x.seconds - x.up - x.other * x.seconds) }, x));
  const weighted = rows.reduce((s, x) => s + x.missing * x.dmg / all, 0), lost = rows.reduce((s, x) => s + x.missing * x.dmg / x.seconds, 0);
  if (!(weighted >= 1) || 100 * weighted / A.T < 2) return null;
  const shown = rows.filter(x => x.missing >= 1).sort((a, b) => b.missing * b.dmg / b.seconds - a.missing * a.dmg / a.seconds).slice(0, 3);
  const one = x => 'on ' + x.name + ' for ' + share(Math.min(x.up + x.other * x.seconds, x.seconds), x.seconds) + ' of the ' + clock(x.seconds) + (rows.length > 1 ? ' it was there' : A.winFull && !A.dead ? '' : ' judged');
  const text = (rows.length > 1 ? 'Judged on each boss, weighted by your damage on it: ' : '') + shown.map(one).join(', ').replace(/^o/, rows.length > 1 ? 'o' : 'O') + '; the sim: ' + share(u.sim, A.T);
  return { seconds: lost, text };
}
// The seconds a DoT or curse was down beyond the sim's, in the time judged (another Warlock's curse counts too).
function missingOf(A, u) {
  return (A.T > 0 ? u.sim / A.T : 0) * A.winAlive - u.winFair - (u.id === 'coe' ? num(A.otherCoe) * A.winAlive : 0);
}
// "On the boss for x% ...": of the fight, or of the time judged and why that is shorter.
function upText(A, u) {
  if (A.winFull && A.dead > 0.5) return 'On the boss for ' + share(Math.min(u.winYou, A.winAlive), A.winAlive) + ' of the ' + clock(A.winAlive) + ' you were alive; the sim: ' + share(u.sim, A.T);
  if (A.winFull) return 'On the boss for ' + share(u.you, A.T) + ' of the fight; the sim: ' + share(u.sim, A.T);
  return 'On the boss for ' + share(Math.min(u.winYou, A.winAlive), A.winAlive) + ' of the ' + clock(A.winAlive) + ' judged (' + A.winWhy + '); the sim: ' + share(u.sim, A.T);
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

  // 1. a late first cast, and the time not casting after it beyond the sim's
  if (A.late) add('opener', 'Late first cast', 'First cast at ' + clock(A.late) + '; the sim starts at once. Waiting for the tank\'s threat is fine, but the first seconds are your easiest DoT time', A.late * A.rate);
  if (!A.noCasts && A.idle - A.late - A.simIdle > 0.3) {
    add('idle', 'Time not casting', sec(A.idle - A.late) + ' with no cast and no global cooldown running' + (A.late ? ' after your first cast' : '') + '; the sim: ' + sec(A.simIdle), (A.idle - A.late - A.simIdle) * A.rate);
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
      const missing = missingOf(A, u);
      if (u.id !== 'coe' && (!(missing >= 1) || 100 * missing / T < 2)) continue;
      let said = upText(A, u);
      if (u.failed) said += '. ' + count(u.failed, 'One resisted or missed cast is', 'resisted or missed casts are') + ' not held against you';
      if (u.id === 'coe') {
        const s = obj(own(obj(sim.spells), COE));
        const pct = [s.dmgTakenPct, s.pct].find(isNum);
        if (pct > 0 && coeJudged(A, u, record, sim)) {
          const c = coePerEnemy(A, u);
          if (c) add('coe', u.name + ' down', c.text + (u.failed ? '. ' + count(u.failed, 'One resisted or missed cast is', 'resisted or missed casts are') + ' not held against you' : '') + '. Your own damage only; at least this much, as the curse also takes away resistance', c.seconds * pct / 100);
          else if (!A.coeTargets.length) add('coe', u.name + ' down', said + '. Your own damage only; at least this much, as the curse also takes away resistance', missing * (A.total / T) * pct / 100);
        }
        continue;
      }
      add('dot:' + u.id, u.id === 'bane' ? 'No Bane on the boss' : u.name + ' down', said, dotLoss(A, u, missing));
    }
    // 6. cast again too early
    for (const k of Object.keys(A.early)) {
      const e = A.early[k], f = A.info(k);
      add('early:' + k, A.name(k) + ' cast again too early', count(e.n, 'Once', 'times') + ', cutting off ' + count(e.ticks, '1 tick that was', 'ticks that were') + ' still to come', e.ticks * f.tickDmg);
    }
    // a Bane cast again for Amplify Curse: the first cast was the one too many
    if (A.amplified.length) add('amplify', 'Amplify Curse after the Bane', count(A.amplified.length, 'Once', 'times') + ' you cast a Bane, then Amplify Curse and the Bane again: Amplify Curse first saves a global cooldown and its mana', A.amplified.length * A.gcd * A.rate);
  }
  // 6a. channels cut short
  for (const c of A.channels) {
    if (!(c.lost > 0) || !(c.simTicksPerCast - c.ticksPerCast > 0.3)) continue;
    add('channel:' + c.key, c.name + ' cut short', 'Your ' + c.name + 's gave ' + one(c.ticksPerCast) + ' ticks each, the sim\'s ' + one(c.simTicksPerCast) + '; ' + c.full + ' of ' + c.landed + ' ran their full ' + c.fullTicks + ' ticks' +
      (c.key === 'wrack' ? '. While it channels your DoTs tick twice as fast, and each one started again costs its mana again' : '. Each one started again costs its mana again'), c.lost);
  }
  // 6b. two Warlocks on Curse of the Elements: a cast taken off by the other one's, or put over theirs
  if (A.coeTwice) {
    add('coeTwice', 'Curse of the Elements cast by two Warlocks', A.coeTwice.text + ': a global cooldown and its mana spent for nothing each time. Agree who keeps it up', Math.max(1, A.coeTwice.n) * A.gcd * A.rate);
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
      const missing = missingOf(A, u);
      const lost = u.id === 'coe' ? null : dotLoss(A, u, missing);   // a DoT that hardly pays is no reason for orange
      warn = missing >= 1 && 100 * missing / T >= 5 && (u.id !== 'coe' || coeJudged(A, u, record, sim)) && (lost === null || lost / T >= Math.max(1, 0.002 * A.dps));
    } else if (!sim && A.dotsJudged && !u.fact && u.id !== 'coe') {
      // a DoT you kept casting, down for a good part of the fight
      const n = u.group.reduce((s, k) => s + num(A.castsOf[k]), 0);
      warn = n >= 3 && u.fair < 0.75 * A.alive;
    }
    // judged on a part of the fight: the share of that part
    const inPart = !A.winFull && A.dotsJudged && !u.fact && isNum(u.winYou);
    add('up:' + u.id, u.name + ' on the boss' + (inPart ? ' (in the ' + clock(A.winAlive) + ' judged)' : ''), inPart ? share(Math.min(u.winYou, A.winAlive), A.winAlive) : share(u.you, T), u.sim !== null ? share(u.sim, T) : null, warn);
  }
  for (const c of A.channels) add('channel:' + c.key, c.name + ' ticks per cast', one(c.ticksPerCast) + ' (' + c.full + ' of ' + c.landed + ' to the end)', c.simTicksPerCast !== null ? one(c.simTicksPerCast) : null,
    sim && c.simTicksPerCast !== null && c.simTicksPerCast - c.ticksPerCast > 0.5 && num(c.lost) / T >= Math.max(1, 0.002 * A.dps));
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
    // per cast: damage, and for channels the ticks (resisted casts left out of yours)
    const ch = arr(A.channels).find(c => c.key === x.key);
    x.perCast = ch ? ch.dmgPerCast : num(x.casts) > 0 && !isPetKey(x.key, SPELLS) ? x.dmg / x.casts : null;
    x.simPerCast = ch ? ch.simDmgPerCast : num(x.simCasts) > 0 && x.simDmg !== null ? x.simDmg / x.simCasts : null;
    x.ticksPerCast = ch ? ch.ticksPerCast : null;
    x.simTicksPerCast = ch ? ch.simTicksPerCast : null;
  }
  return list.filter(x => x.dmg > 0 || num(x.casts) > 0 || x.simCasts !== null || x.simDmg !== null)
    .sort((a, b) => b.dmg - a.dmg || num(b.simDmg) - num(a.simDmg) || num(b.casts) - num(a.casts) || (a.key < b.key ? -1 : 1));
}

// Two Warlocks on Curse of the Elements: { n, text } (n = your casts spent for nothing), or null.
// Yours taken off by another's while you kept attacking that boss; or another's on the main boss before yours.
function coeTwice(A, record, SPELLS) {
  if (A.noCasts) return null;
  if (A.coeReplaced.length) {
    const at = A.coeReplaced.slice().sort((a, b) => a - b);
    return { n: at.length, text: 'Another Warlock\'s Curse of the Elements took yours off the boss at ' + at.slice(0, 3).map(clock).join(', ') + (at.length > 3 ? ' and ' + (at.length - 3) + ' more times' : '') };
  }
  const b = obj(record.bossDebuffs), e = arr(b.list).find(x => x && x.mine === true && x.other === true && isCoeEntry(x, SPELLS));
  if (b.known !== true || !e || !(num(A.castsOf[COE]) > 0) || !(A.otherCoe * A.T > 0.2)) return null;
  const firstMine = A.casts.find(c => c.key === COE && c.status !== 'stopped' && !c.missed && A.boss(c.target));
  const from = A.T * (1 - num(e.share));             // the curse was on from about then to the end
  if (!firstMine || !(num(firstMine.end, firstMine.t) - from > 0.2)) return null;
  return { n: 1, text: 'Another Warlock\'s Curse of the Elements was already on the boss when you cast yours at ' + clock(firstMine.t) };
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
  A.coeTwice = coeTwice(A, record, SPELLS);
  A.channels = A.noCasts ? [] : channelsOf(A, sim, scale);
  const ups = uptimes(A, sim, scale);
  const judged = !!sim && T >= SHORT && A.total > 0;

  const ev = { dps: A.dps, simDps: sim ? sim.dps : null, pct: sim ? 100 * A.dps / sim.dps : null, better: null, judged,
    dotsJudged: A.dotsJudged, noCasts: A.noCasts, rate: A.rate, costs: [], costNote: '', facts: findFacts(A, record, sim, scale, ups), spells: findSpells(A, record, sim, scale, SPELLS), notes: [] };
  // your damage on the boss(es) alone next to the sim's one target; with many adds "better than" counts the boss alone
  const adds = A.bossDmg !== null && A.total > 0 ? Math.max(0, 1 - A.bossDmg / A.total) : null;
  ev.adds = adds;
  ev.bossDps = A.bossDmg !== null && T > 0 ? A.bossDmg / T : null;
  ev.bossPct = sim && ev.bossDps !== null ? 100 * ev.bossDps / sim.dps : null;
  ev.betterOf = adds !== null && adds > ADDS_BOSS ? 'boss' : 'all';
  const sorted = arr(sim && sim.sorted).filter(isNum), mark = ev.betterOf === 'boss' ? ev.bossDps : A.dps;
  if (sorted.length) ev.better = 100 * sorted.filter(x => x < mark).length / sorted.length;
  ev.pctNote = sim && adds !== null && adds >= 0.05 ? Math.round(ev.pct) + '% of the sim counts your damage on adds too (' + share(A.total - A.bossDmg, A.total) + ' of it); on the boss alone: ' + Math.round(ev.bossPct) + '%.' : '';
  // the log's gear could not be turned into the sim's: the sim played with its usual gear for the build, and the % compares with that
  const gi = sim && sim.gearInfo && typeof sim.gearInfo === 'object' ? sim.gearInfo : null;
  ev.gearNote = gi && sim.gearUsed !== 'log' ? 'The gear in the log could not be read (' + num(gi.known) + ' items found in the sim\'s list, ' + arr(gi.unknown).length + ' not): the sim played with its usual gear for this build, so the % compares you with that.' : '';
  ev.opener = !A.noCasts ? { late: A.late > 0, first: A.late > 0 ? A.late : null } : null;
  ev.dotWindow = { seconds: A.winAlive, full: A.winFull, spans: A.win.slice(0, 20).map(iv => [Math.round(iv[0] * 10) / 10, Math.round(iv[1] * 10) / 10]), why: A.winFull ? '' : A.winWhy, bosses: A.bossesHit, main: A.mainBoss };
  ev.channels = A.channels.map(c => Object.assign({}, c, { shortest: c.shortest.slice(0, 6) }));
  ev.coe = { other: A.otherCoe, replaced: A.coeReplaced.slice(0, 12), twice: !!A.coeTwice };

  const forever = A.forever;
  if (judged) {
    const rows = ev.costs = findCosts(A, record, sim, scale, ups);
    const unjudged = A.winAlive < SHORT && !A.noBoss && !A.offBoss ? 'DoTs were not judged, because you were on the boss for too short a time.' : A.noBoss ? 'DoTs were not judged, because the log shows none of your casts on the boss.'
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
    if (A.noDebuffs) { /* said above */ } else if (A.dotsJudged && A.bosses > 1) n.push('You attacked ' + A.bosses + ' bosses: a DoT counts as up while it was on any of them' + (A.mainBoss ? ' (most of your damage went to ' + A.mainBoss + ')' : '') + '.');
    else if (A.noBoss) n.push('The log shows none of your casts on the boss: DoTs are not judged.');
    else if (A.offBoss) n.push('Much of what you did was not on the boss: DoTs are not judged.');
    else if (!A.dotsJudged && A.winAlive < SHORT) n.push('You were on the boss for too short a time: DoTs are not judged.');
    if (A.dotsJudged && !A.winFull) n.push('DoTs are judged on ' + clock(A.winAlive) + ' of the fight (' + A.winWhy + ').');
  }
  if (sim) {
    n.push('The sim fights one target for the same time, without moving.');
    const buffs = buffNote(record, sim);
    if (buffs) n.push(buffs);
    if (A.bossDmg !== null && A.total > 0 && A.bossDmg < 0.95 * A.total) n.push(share(A.total - A.bossDmg, A.total) + ' of your damage was on other targets than the boss; it raises your number next to the sim (' + Math.round(ev.pct) + '%; on the boss alone ' + Math.round(ev.bossPct) + '%)' + (ev.betterOf === 'boss' ? ', so the sim\'s fights are compared with your damage on the boss alone.' : '.'));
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
      simDps: isNum(ev.simDps) ? ev.simDps : null, pct: isNum(ev.pct) ? ev.pct : null, bossPct: isNum(ev.bossPct) ? ev.bossPct : null, adds: isNum(ev.adds) ? ev.adds : null, better: isNum(ev.better) ? ev.better : null, judged: !!ev.judged,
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
