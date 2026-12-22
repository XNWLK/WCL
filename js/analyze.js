// The review of one fight, as an experienced Warlock would read the log: scores, what to work on first, what went well,
// and the details behind it. Pure functions, no page code: analyze({ record, sim, review, ev }, SPELLS),
// reviewText(A, ev, record), raidReview([{ record, sim, ev, A }]). Shapes: docs/CONTRACT.md and docs/REVIEW-CONTRACT.md.
//
// - Shares (uptime, active) are 0..1, names ending in Pct are 0..100, times are seconds from the start of the fight.
// - active (beside the contract's fields) = the share of the time alive with a cast or a global cooldown running.
// - What the log or a missing sim does not allow is null; A.why says why, by the name of the part.
// - Luck is never called a mistake: crits, misses, resists and procs gained are not judged.
// - The DPS in focus[] are evaluate's costs where those cover a thing, and own estimates only for what they leave out.
//   Each is an estimate of its own, the same whether you were ahead of the sim or behind it; a row without a number has dps null.
import { evaluate, demonAway } from './evaluate.js';
import { SPELLS as LIST } from './spells.js';

const SHORT = 15;                   // a shorter fight is not judged (seconds)
const OPENER = 20, EXECUTE = 35;    // the first seconds; the boss health (in %) below which Decimation counts
const GAP = 1;                      // a pause this long is a gap, a shorter one a wait between casts
const SLOW = 0.3;                   // a longer wait between casts counts as slow
const MAX = { gaps: 12, applications: 60, intervals: 80, casts: 40, rows: 30, times: 12, points: 300, curve: 1800, focus: 5, good: 4, notes: 12 };
const NO_CASTS = 'The log has no casts for this fight.';
const NO_SIM = 'This needs the comparison with the sim.';
const TOO_SHORT = 'Too short a fight to judge.';
const BANES = ['baneOfAgony', 'baneOfDoom'], COE = 'curseOfElements';
const CURSES = ['curseOfRecklessness', 'curseOfShadow', 'curseOfTongues', 'curseOfWeakness'];
const DOTS = ['immolate', 'corruption', 'siphonLife'];
const CHANNELS = ['drainLife', 'drainSoul', 'drainMana', 'wrack', 'hellfire', 'rainOfFire', 'healthFunnel'];
const PET_KEYS = ['petMelee', 'firebolt', 'lashOfPain', 'petOther', 'demonicBrand'];
const TIMES = { immolate: [15, 3], corruption: [18, 3], siphonLife: [30, 3], baneOfAgony: [24, 2], baneOfDoom: [60, 60] };
const COOLDOWNS = ['conflagrate', 'shadowburn', 'soulFire', 'baneOfDoom', 'deathCoil', 'amplifyCurse'];
const RACIALS = { bloodFury: 120, berserking: 180, eureka: 120 };
const ITEM_CD = 120;                // potions and runes
const LATE = 3;                     // a first cast this late is a point of its own (as in evaluate.js)
const AMPLIFY = 2.5;                // a Bane cast this soon after Amplify Curse was cast for it

// ---------------------------------------------------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------------------------------------------------
function num(v, or) { return typeof v === 'number' && isFinite(v) ? v : (or === undefined ? 0 : or); }
function isNum(v) { return typeof v === 'number' && isFinite(v); }
function arr(v) { return Array.isArray(v) ? v : []; }
function obj(v) { return v && typeof v === 'object' ? v : {}; }
function own(o, k) { return o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined; }
function sum(list, f) { return list.reduce((s, x) => s + num(f ? f(x) : x), 0); }
function round(v, d) { const p = Math.pow(10, d === undefined ? 1 : d); return isNum(v) ? Math.round(v * p) / p : null; }
function whole(n) { return Math.round(num(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function sec(n) { return round(num(n)).toFixed(1) + ' s'; }
function pct(x) { return Math.round(100 * num(x)) + '%'; }
function clock(s) { s = Math.floor(num(s) + 0.05); const m = s < 0 ? '-' : ''; s = Math.abs(s); return m + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
function times(n) { return n === 1 ? 'once' : n === 2 ? 'twice' : n + ' times'; }
function count(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
function listed(names) { return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]; }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function cut(text, n) { text = String(text); return text.length <= n ? text : text.slice(0, n - 3).replace(/[\ud800-\udbff]$/, '').trimEnd() + '...'; }
/** Text of the log on one line, without control or direction characters. */
export function plainText(v, n, or) {
  // eslint-disable-next-line no-control-regex
  const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return s ? cut(s, n) : or || '';
}
export function plainName(v, or) { return plainText(v, 60, or); }
// The union of intervals, clipped to [lo, hi], as a sorted list without overlaps.
function merge(list, lo, hi) {
  const c = list.map(iv => [Math.max(lo, num(iv[0])), Math.min(hi, num(iv[1]))]).filter(iv => iv[1] > iv[0]).sort((x, y) => x[0] - y[0]), out = [];
  for (const iv of c) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1]) { if (iv[1] > last[1]) last[1] = iv[1]; } else out.push(iv);
  }
  return out;
}
function total(list) { return list.reduce((s, iv) => s + iv[1] - iv[0], 0); }
function without(a, b) {
  const out = [];
  for (const iv of a) {
    let from = iv[0];
    for (const c of b) {
      if (c[1] <= from || c[0] >= iv[1]) continue;
      if (c[0] > from) out.push([from, c[0]]);
      from = Math.max(from, c[1]);
    }
    if (from < iv[1]) out.push([from, iv[1]]);
  }
  return out;
}
function within(a, b) { return without(a, without([[-1e9, 1e9]], b)); }
function median(sorted) { return quantile(sorted, 0.5); }
function quantile(sorted, q) { return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1) + 0.5))] : 0; }
// The n biggest of a list, back in the order of time.
function biggest(list, n, size, at) { return list.slice().sort((a, b) => size(b) - size(a)).slice(0, n).sort((a, b) => at(a) - at(b)); }
function plainKey(k) {
  k = String(k).replace(/^dot:/, '');
  if (k === 'pet:melee') return 'petMelee';
  if (k === 'pet:brand' || k === 'brand') return 'demonicBrand';
  if (k === 'coe') return COE;
  return k.indexOf('pet:') === 0 ? k.slice(4) : k;
}
function place(t) { return t ? t.id + ':' + (num(t.inst !== undefined && t.inst !== null ? t.inst : t.instance) || 1) : null; }
function isPet(d) { return d.pet !== null && d.pet !== undefined && d.pet !== false; }
function failedHit(d) { return d.hit === 'miss' || d.hit === 'resist' || d.hit === 'immune'; }
function clean(v) {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  if (v === undefined) return null;
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = clean(v[k]); return o; }
  return v;
}

// ---------------------------------------------------------------------------------------------------------------------
// what the log says
// ---------------------------------------------------------------------------------------------------------------------
function read(record, sim, SPELLS) {
  const T = Math.max(0, num(record.dur)), L = { T, record, sim, SPELLS };
  const simSpells = obj(sim && sim.spells), bosses = {};
  arr(record.bosses).forEach(b => { if (b) bosses[b.id] = true; });
  const boss = t => !!t && (t.boss === true || ((t.boss === undefined || t.boss === null) && own(bosses, t.id) === true));
  L.boss = boss;
  L.casts = arr(record.casts).filter(c => c && isNum(c.t)).slice().sort((a, b) => a.t - b.t);
  L.dmg = arr(record.dmg).filter(d => d && isNum(d.t) && typeof d.key === 'string');
  L.noCasts = record.noCasts === true;
  L.forever = record.game === undefined || record.game === null || /forever/i.test(String(record.game));
  L.rebuilt = record.debuffsRebuilt === true;
  L.scale = sim ? T / sim.dur : 1;

  const logNames = new Map();
  for (const list of [arr(record.debuffs), L.casts, L.dmg]) for (const x of list) {
    if (x && typeof x.key === 'string' && !logNames.has(x.key) && PET_KEYS.indexOf(x.key) < 0 && plainName(x.name)) logNames.set(x.key, plainName(x.name));
  }
  const simNames = obj(sim && sim.names);
  L.name = k => {
    const key = plainKey(k), s = own(SPELLS, key), row = own(obj(obj(record.totals).byKey), k);
    if (!L.forever && logNames.has(key)) return logNames.get(key);
    return (s && s.name) || logNames.get(key) || plainName(row && row.name) || plainName(own(simNames, key)) || plainName(key.replace(/^(trinket|item|id|other):/, '$1 ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, x => x.toUpperCase()), 'Unknown');
  };
  L.info = (k, id) => {
    const a = obj(own(simSpells, k)), b = obj(own(SPELLS, k)), c = own(TIMES, k) || [], low = num(own(obj(b.lowRanks), id));
    const duration = low || num(a.duration) || num(b.duration) || num(c[0]), every = num(a.tickEvery) || num(b.tickEvery) || num(c[1]);
    const ticks = (!low && (num(a.ticks) || num(b.ticks))) || (every > 0 ? Math.round(duration / every) : 0);
    return { duration, every, ticks, tickDmg: num(a.tickDmg), cast: num(a.cast) };
  };
  const kind = k => { const s = own(SPELLS, k); return s ? s.kind : null; };
  L.isDot = k => {
    if (CHANNELS.indexOf(k) >= 0 || ['channel', 'pet', 'curse', 'aura'].indexOf(kind(k)) >= 0 || k === COE) return false;
    if (BANES.indexOf(k) >= 0 || DOTS.indexOf(k) >= 0 || kind(k) === 'dot') return true;
    if (kind(k) === 'bane') return false;
    const a = own(simSpells, k);
    return !!(a && num(a.ticks) > 1 && num(a.duration) > 0 && num(a.tickDmg) > 0);
  };
  L.isPetKey = k => PET_KEYS.indexOf(plainKey(k)) >= 0 || kind(plainKey(k)) === 'pet';

  // damage
  const totals = obj(record.totals);
  L.total = Math.max(0, isNum(totals.damage) ? totals.damage : sum(L.dmg, d => d.amount));
  L.pet = isNum(totals.pet) ? totals.pet : sum(L.dmg.filter(isPet), d => d.amount);
  L.own = isNum(totals.own) ? totals.own : L.total - L.pet;
  L.bossDmg = isNum(totals.boss) ? totals.boss : sum(L.dmg.filter(d => boss(d.target)), d => d.amount);
  L.dps = isNum(record.dps) ? record.dps : T > 0 ? L.total / T : 0;
  const byTarget = new Map();
  for (const d of L.dmg) if (boss(d.target)) byTarget.set(place(d.target), num(byTarget.get(place(d.target))) + num(d.amount));
  const main = Array.from(byTarget).sort((a, b) => b[1] - a[1])[0];
  L.main = main ? main[0] : null;

  // dead: from each death to its end, at the latest to your next cast (without casts: your next hit)
  L.deathsKnown = Array.isArray(record.deaths);
  const dead = [];
  for (const d of arr(record.deaths)) {
    if (!d || !isNum(d.t)) continue;
    let until = isNum(d.until) ? d.until : T;
    for (const c of L.casts) if (c.key && c.t > d.t + 1 && c.t < until) { until = c.t; break; }
    if (L.noCasts) L.dmg.forEach(x => { if (!x.tick && !isPet(x) && num(x.amount) > 0 && x.t > d.t + 1 && x.t < until) until = x.t; });
    dead.push([d.t, until]);
  }
  L.dead = merge(dead, 0, T);
  L.alive = Math.max(0, T - total(L.dead));
  L.part = T > 0 ? L.alive / T : 0;

  // the global cooldown
  const stats = obj(obj(record.combatant).stats), haste = isNum(record.hastePct) ? record.hastePct : isNum(stats.hastePct) ? stats.hastePct : null;
  const least = num(sim && sim.minGcd) || 1;
  L.gcd = haste !== null && haste > -90 ? Math.max(least, 1.5 / (1 + haste / 100)) : num(sim && sim.gcd) > 0 ? Math.max(least, sim.gcd) : 1.5;

  // every cast with the time it took: [from, to]
  L.bars = [];
  L.stopped = [];
  L.casts.forEach((c, i) => {
    const s = own(SPELLS, c.key), known = !!(c.key && (s || own(simSpells, c.key)));
    if (c.offGcd || (s && s.offGcd)) return;
    if (c.status === 'stopped') {
      let end = isNum(c.end) ? c.end : L.casts[i + 1] ? L.casts[i + 1].t : c.t;
      const len = L.info(c.key).cast;
      end = Math.min(end, c.t + (len > 0 ? len + 0.5 : 10));
      const a = Math.max(0, c.t), b = Math.min(T, end);
      if (b <= a) return;
      L.bars.push({ c, a, b, stopped: true });
      const died = c.targetDied || L.dead.some(d => Math.abs(end - d[0]) < 0.5 || (c.t <= d[0] && d[0] <= end));
      if (b - a > 0.05 && end < T - 1 && !died) L.stopped.push({ t: c.t, key: c.key || null, name: L.name(c.key || c.name || 'cast'), seconds: b - a });
      return;
    }
    const end = isNum(c.end) ? Math.max(c.t, c.end) : c.t;
    if (!known && end - c.t < 0.05 && !c.channel) return;                  // a trinket, a potion or a proc
    L.bars.push({ c, a: c.t, b: Math.max(end, c.t + L.gcd) });
  });
  L.busy = without(merge(L.bars.map(b => [b.a, b.b]), 0, T), L.dead);
  L.busySec = total(L.busy);
  L.rate = L.noCasts || !(L.busySec > 1) || !(L.own > 0) ? 0 : L.own / Math.max(L.busySec, 0.1 * L.alive);   // what a second of your casting did
  L.pauses = L.noCasts ? [] : without(without([[0, T]], L.busy), L.dead);
  const firstBar = L.bars[0];
  L.late = !L.noCasts && firstBar && firstBar.a >= LATE && !L.dead.some(d => d[0] <= firstBar.a) ? Math.min(T, firstBar.a) : 0;
  L.idle = total(L.pauses);
  L.simIdle = sim ? Math.max(0, sim.dur - num(sim.busy, sim.dur)) * L.scale * L.part : null;

  // failed DoTs and curses on the boss, and your casts per spell
  L.failed = new Map();
  const failAt = (k, t) => { const l = L.failed.get(k) || []; if (!l.some(x => Math.abs(x - t) < 1)) l.push(t); L.failed.set(k, l); };
  L.done = L.casts.filter(c => c.status !== 'stopped' && !c.cut);
  for (const c of L.done) if (c.missed && boss(c.target) && (L.isDot(c.key) || c.key === COE)) failAt(c.key, isNum(c.end) && !c.channel ? c.end : c.t);
  for (const d of L.dmg) if (!isPet(d) && boss(d.target) && !d.tick && num(d.amount) <= 0 && failedHit(d) && (L.isDot(d.key) || d.key === COE)) failAt(d.key, d.t);
  L.count = k => L.done.filter(c => c.key === k).length;

  // mana
  const manas = arr(record.mana).filter(m => m && isNum(m.t) && isNum(m.mana) && !(isNum(m.max) && m.max <= 0)).slice().sort((a, b) => a.t - b.t);
  const most = manas.reduce((m, x) => Math.max(m, num(x.max), x.mana), 0);
  L.mana = manas.some(m => m.mana > 0) ? manas.filter(m => m.t <= T + 1).map(m => ({ t: m.t, mana: Math.max(0, m.mana), max: num(m.max) > 0 ? m.max : most })) : [];
  L.manaAt = (t, back) => { let found = null; for (const m of L.mana) { if (m.t > t + 1e-6) break; if (m.t >= t - back) found = m; } return found; };
  return L;
}
function simUp(sim, k) {
  const u = obj(sim && sim.uptime), v = [own(u, k), own(u, 'dot:' + k), k === COE ? own(u, 'coe') : undefined].find(isNum);
  return isNum(v) ? v : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// casting: gaps, waits, the opener
// ---------------------------------------------------------------------------------------------------------------------
function readGaps(L) {
  const list = L.pauses.filter(p => p[1] - p[0] >= GAP).map(p => {
    const prev = L.bars.filter(b => b.a < p[0] + 0.01).pop(), next = L.bars.find(b => b.a >= p[1] - 0.01);
    return { from: p[0], to: p[1], seconds: p[1] - p[0], after: prev ? L.name(prev.c.key || prev.c.name) : null, before: next ? L.name(next.c.key || next.c.name) : null, dead: false };
  });
  const dead = L.dead.map(d => ({ from: d[0], to: d[1], seconds: d[1] - d[0], after: null, before: null, dead: true }));
  return biggest(list.concat(dead), MAX.gaps, g => g.seconds, g => g.from);
}
// Seconds between being free and the next cast: the log's own numbers, or worked out from the casts.
function readWaits(L) {
  let list = L.casts.filter(c => isNum(c.wait)).map(c => ({ t: c.t, wait: Math.max(0, c.wait) }));
  if (!list.length) {
    let free = null;
    const fresh = L.dead.map(d => d[1]);
    for (const b of L.bars) {
      if (free !== null && b.a >= 0 && !fresh.some(t => t > free - 0.01 && t <= b.a + 0.01)) list.push({ t: b.a, wait: Math.max(0, b.a - free) });
      free = Math.max(free === null ? -Infinity : free, b.b);
    }
  }
  const s = list.map(x => x.wait).sort((a, b) => a - b), slow = list.filter(x => x.wait > SLOW);
  return { median: median(s), p90: quantile(s, 0.9), over: slow.length, count: s.length, total: sum(s), list: slow.filter(x => x.wait < GAP + 0.5) };
}
function readOpener(L) {
  return {
    you: L.noCasts ? null : L.casts.filter(c => c.t < OPENER).slice(0, MAX.casts).map(c => ({ t: c.t, key: c.key || null, name: L.name(c.key || plainName(c.name) || 'cast'), status: c.status === 'stopped' ? 'stopped' : c.missed ? 'missed' : 'done' })),
    sim: L.sim ? arr(L.sim.sample).filter(c => c && isNum(c.t) && c.t < OPENER && typeof c.key === 'string').slice(0, MAX.casts).map(c => ({ t: c.t, key: c.key, name: L.name(c.key) })) : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// DoTs and curses
// ---------------------------------------------------------------------------------------------------------------------
function readDots(L, ev) {
  const T = L.T, sim = L.sim, onBoss = new Map(), puts = new Map(), bossName = new Map(), perBoss = new Map();
  const conflag = L.done.filter(c => c.key === 'conflagrate').map(c => c.t), amps = L.done.filter(c => c.key === 'amplifyCurse').map(c => c.t);
  // a DoT put on again without a cast of yours (a boss that renews debuffs) is nobody's recast (as in evaluate.js)
  const castAt = (k, t) => !L.count(k) || L.done.some(c => c.key === k && num(c.end, c.t) >= t - 0.7 && c.t <= t + 0.3);
  // the time DoTs are judged in (evaluate.js): gaps outside it are not shown
  const dw = obj(ev && ev.dotWindow), win = dw.full === false && Array.isArray(dw.spans) ? merge(dw.spans.filter(x => Array.isArray(x)), 0, T) : null;
  L.win = win;
  for (const d of arr(L.record.debuffs)) {
    if (!d || typeof d.key !== 'string' || !Array.isArray(d.intervals)) continue;
    const curse = d.key === COE || CURSES.indexOf(d.key) >= 0;
    if (!curse && !L.isDot(d.key)) continue;
    const ivs = d.intervals.filter(iv => iv && isNum(iv.start)).map(iv => ({ start: iv.start, end: isNum(iv.end) ? iv.end : T, applied: arr(iv.applied).filter(isNum).sort((a, b) => a - b) })).sort((a, b) => a.start - b.start);
    if (!L.boss(d.target)) continue;                        // the table is about the boss; adds are only counted (castsAdds)
    { const l = onBoss.get(d.key) || []; ivs.forEach(iv => l.push([iv.start, iv.end])); onBoss.set(d.key, l); if (!bossName.has(d.key)) bossName.set(d.key, plainName(d.name)); }
    { const m = perBoss.get(d.key) || new Map(), who = plainName(d.target.name, 'Boss'), l = m.get(who) || []; ivs.forEach(iv => l.push([iv.start, iv.end])); m.set(who, l); perBoss.set(d.key, m); }
    const list = [], f = L.info(d.key, d.id);
    ivs.forEach((iv, i) => {
      const at = iv.applied.slice();
      if (!at.length || at[0] > iv.start + 0.3) at.unshift(iv.start);
      at.forEach((t, j) => {
        let known = true, from = t;
        if (j === 0 && t <= 0.05 && iv.applied.indexOf(t) < 0) {       // on at the pull: only known from a cast before it
          const pre = L.done.filter(c => c.key === d.key && !c.missed && (!c.target || L.boss(c.target)) && (isNum(c.end) ? c.end : c.t) <= 0.3);
          if (pre.length) { const c = pre[pre.length - 1]; from = isNum(c.end) ? Math.min(c.end, t) : Math.min(c.t, t); } else known = false;
        }
        const prev = list[list.length - 1];
        if (prev && t - prev.t < 0.3) return;
        const gap = j === 0 && i > 0 ? iv.start - ivs[i - 1].end : 0;
        list.push({ t: from, known, fresh: j === 0 && (i === 0 || gap > 0.15), before: j === 0 && i > 0 ? ivs[i - 1].end : null, cast: castAt(d.key, t) });
      });
    });
    const ticked = L.dmg.filter(x => x.key === d.key && x.tick && place(x.target) === place(d.target)).map(x => x.t);
    const rows = list.map((q, i) => {
      const p = list[i - 1], row = { t: q.t, left: 0, lostTicks: 0 };
      if (!p || q.fresh || !p.known || !q.cast || curse || !(f.every > 0) || !(f.ticks > 0) || L.noCasts) return row;
      if (BANES.indexOf(d.key) >= 0 && q.t - p.t < f.duration && amps.some(t => t >= q.t - AMPLIFY && t <= q.t + 0.1)) { row.amplified = true; return row; }   // cast again for Amplify Curse
      if (d.key === 'immolate' && q.before !== null && conflag.some(t => Math.abs(t - q.before) < 0.5)) return row;   // Conflagrate took it
      const ran = q.t - p.t;
      if (!(ran > 0) || ran >= f.duration) return row;
      // a tick due at the very moment counts when the log has it
      let came = Math.floor((ran + 0.02) / f.every);
      const due = Math.round(ran / f.every), off = ran - due * f.every;
      if (due > 0 && Math.abs(off) < 0.3) {
        const seen = ticked.some(t => t > q.t - 0.45 && t < q.t + 0.3);
        came = ticked.length ? (seen ? due : due - 1) : off > -0.1 ? due : due - 1;
      }
      row.left = f.duration - ran;
      row.lostTicks = Math.max(0, f.ticks - came);
      return row;
    });
    const l = puts.get(d.key) || [];
    rows.forEach(r => l.push(r));
    puts.set(d.key, l);
  }
  // your own casts before the pull count, also when the log begins with the fight
  for (const c of L.done) {
    if (!(c.t < 0) || c.missed || !L.boss(c.target) || !L.isDot(c.key)) continue;
    const at = isNum(c.end) ? c.end : c.t, len = L.info(c.key, c.id).duration, l = onBoss.get(c.key) || [];
    if (len > 0 && !l.some(iv => iv[1] > 0 && iv[0] <= Math.max(0, at) + 1)) { l.push([at, at + len]); onBoss.set(c.key, l); const p = puts.get(c.key) || []; p.push({ t: at, left: 0, lostTicks: 0 }); puts.set(c.key, p); }
  }
  const up = k => merge(onBoss.get(k) || [], 0, T);
  L.up = up;
  L.upFair = keys => {                                        // a resisted cast is judged as if it had landed
    const list = [];
    keys.forEach(k => {
      (onBoss.get(k) || []).forEach(iv => list.push(iv));
      const len = k === COE ? 10 : Math.min(60, L.info(k).duration || 10);
      (L.failed.get(k) || []).forEach(t => list.push([t, t + len]));
    });
    return merge(list, 0, T);
  };
  const keys = [];
  const note = k => { if (keys.indexOf(k) < 0) keys.push(k); };
  onBoss.forEach((v, k) => note(k));
  if (sim) { Object.keys(obj(sim.uptime)).forEach(k => { k = plainKey(k); if (L.isDot(k) || k === COE) note(k); }); }
  const banes = BANES.filter(k => onBoss.has(k) || simUp(sim, k) > 0), mainBane = banes.slice().sort((a, b) => total(up(b)) - total(up(a)))[0];
  const rows = [];
  for (const k of keys) {
    const you = total(up(k)), theirs = sim ? Math.min(T, num(simUp(sim, k)) * L.scale) : null, failed = (L.failed.get(k) || []).length;
    if (you < 0.02 * T && !(theirs >= 0.05 * T) && !failed) continue;
    const f = L.info(k), bane = BANES.indexOf(k) >= 0, all = (puts.get(k) || []).slice().sort((a, b) => a.t - b.t);
    let gaps = [];
    if (!bane || k === mainBane) {                            // the two Banes stand in for each other
      gaps = without(without([[0, T]], merge([].concat(...(bane ? BANES : [k]).map(up)), 0, T)), L.dead)
        .filter(g => g[1] - g[0] >= GAP && !(g[1] > T - 0.05 && g[0] > 0 && g[1] - g[0] < 0.6 * Math.min(60, f.duration || 10)))   // not worth a new cast at the end
        .filter(g => !(g[0] === 0 && g[1] < 5 && you > 0))
        .map(g => (win ? within([g], win) : [g])).reduce((a, b) => a.concat(b), []).filter(g => g[1] - g[0] >= GAP)
        .map(g => ({ from: g[0], to: g[1], by: k === 'immolate' && conflag.some(t => Math.abs(t - g[0]) < 0.5) ? 'conflagrate' : (L.failed.get(k) || []).some(t => t > g[0] - 0.5 && t < g[1]) ? 'resist' : null }));
      gaps = biggest(gaps, MAX.gaps, g => g.to - g.from, g => g.from);
    }
    const lost = L.noCasts ? null : sum(all, a => a.lostTicks);
    rows.push({ key: k, name: L.forever ? L.name(k) : bossName.get(k) || L.name(k), uptime: T > 0 ? you / T : 0, simUptime: theirs === null ? null : T > 0 ? theirs / T : 0, first: all.length ? all[0].t : null,
      applications: L.noCasts ? [] : keepApplications(all), intervals: biggest(up(k), MAX.intervals, iv => iv[1] - iv[0], iv => iv[0]).map(iv => ({ start: iv[0], end: iv[1] })), gaps, lostTicks: lost, resists: failed,
      casts: L.noCasts ? null : L.done.filter(c => c.key === k && (!c.target || L.boss(c.target))).length, castsAdds: L.noCasts ? null : L.done.filter(c => c.key === k && c.target && !L.boss(c.target)).length, curse: !L.isDot(k),
      judgedUptime: win ? (total(without(win, L.dead)) > 0 ? clamp(total(within(merge([].concat(...(bane ? BANES : [k]).map(up)), 0, T), win)) / total(without(win, L.dead)), 0, 1) : null) : null,
      amplified: all.filter(a => a.amplified).length,
      bosses: perBoss.has(k) && perBoss.get(k).size > 1 ? Array.from(perBoss.get(k)).map(([name, l]) => ({ name, uptime: T > 0 ? total(merge(l, 0, T)) / T : 0 })).sort((a, b) => b.uptime - a.uptime).slice(0, 6) : null,
      note: bane && banes.length > 1 ? 'A Bane takes the place of the other one, so the two count together.' : null });
  }
  return rows.sort((a, b) => Math.max(num(b.simUptime), b.uptime) - Math.max(num(a.simUptime), a.uptime) || (a.key < b.key ? -1 : 1)).slice(0, 12);
}
// At most 60, and none that lost ticks is left out for one that did not.
function keepApplications(all) {
  if (all.length <= MAX.applications) return all;
  return biggest(all.map((a, i) => ({ a, i })), MAX.applications, x => x.a.lostTicks * 1000 - x.i / 1e6, x => x.i).map(x => x.a);
}

// ---------------------------------------------------------------------------------------------------------------------
// cooldowns and procs
// ---------------------------------------------------------------------------------------------------------------------
// What can fairly be expected when the sim's average is n: luck (shards, procs) moves it, a steady number does not.
function expected(n) {
  if (!(n > 0)) return 0;
  return n < 4 && Math.abs(n - Math.round(n)) < 0.05 ? Math.round(n) : Math.floor(n - 0.35 * Math.sqrt(n) + 0.1);
}
function readCooldowns(L, review) {
  const rows = [], T = L.T, rc = obj(review && review.cooldowns), cdOf = k => num(obj(own(L.SPELLS, k)).cd);
  const simUses = k => {
    if (!L.sim) return null;
    const r = own(rc, k), b = own(obj(L.sim.byKey), k), n = r && isNum(r.uses) ? r.uses : b && isNum(b.casts) ? b.casts : null;
    if (n === null) return own(obj(L.sim.spells), k) || own(rc, k) ? 0 : null;
    return n * L.scale * L.part;
  };
  const belowExecute = L.execute && L.execute.known ? L.execute.from !== null : !(L.record.kill === false && num(L.record.bossPct) > EXECUTE);
  const add = (key, name, casts, o) => {
    const at = casts.map(c => c.t), theirs = o.sim === undefined ? null : o.sim;
    if (!at.length && !(theirs >= 0.5)) return;
    const possible = o.possible === null ? null : Math.max(o.possible, at.length);      // what was done was possible
    let missed = null;
    if (o.judge && theirs !== null && T >= SHORT) missed = Math.max(0, Math.min(expected(theirs), possible === null ? Infinity : possible) - at.length);
    rows.push({ key, name, uses: at.length, possible, simUses: theirs === null ? null : round(theirs), first: at.length ? at[0] : null, times: at.slice(0, MAX.casts), missed });
  };
  for (const k of COOLDOWNS) {
    const cd = cdOf(k), casts = L.done.filter(c => c.key === k), s = simUses(k);
    const possible = k === 'baneOfDoom' ? Math.floor((L.alive + 0.5) / 60) : k === 'soulFire' || k === 'deathCoil' || !(cd > 0) ? null : 1 + Math.floor(Math.max(0, L.alive - 0.5) / cd);
    const judge = k === 'deathCoil' ? false : k === 'soulFire' ? belowExecute : k === 'amplifyCurse' ? casts.length > 0 : true;
    add(k, L.name(k), casts, { sim: s, possible, judge });
  }
  for (const k of Object.keys(RACIALS)) {                     // the race is only known once you used it
    const casts = L.done.filter(c => c.key === k);
    if (casts.length) add(k, L.name(k), casts, { sim: simUses(k), possible: 1 + Math.floor(Math.max(0, T - casts[0].t - 5) / RACIALS[k]), judge: true });
  }
  const items = new Map(), matched = new Set();
  const plain = n => n.toLowerCase().replace(/[^a-z]/g, '');
  const simItem = name => {
    const x = Object.keys(rc).map(k => obj(rc[k])).find(y => typeof y.name === 'string' && !matched.has(y) && (plain(y.name) === plain(name) || (/\brune$/i.test(name) && /\brune$/i.test(y.name))));
    if (x) matched.add(x);
    return x;
  };
  for (const u of arr(L.record.used)) {
    if (!u || !isNum(u.t)) continue;
    const name = plainName(u.name);
    if (!name || OTHER_SPELLS.test(name)) continue;            // a Warlock's other spells are no cooldowns of this kind
    if (!items.has(name)) items.set(name, []);
    items.get(name).push(u);
  }
  Array.from(items).slice(0, 12).forEach(([name, list]) => {
    list.sort((a, b) => a.t - b.t);
    const shared = /\b(potion|rune)\b/i.test(name), theirs = simItem(name);
    add('other:' + Math.round(num(list[0].id)), name, list, { sim: theirs ? num(theirs.uses) * L.scale * L.part : null, possible: shared ? 1 + Math.floor(Math.max(0, T - 5) / ITEM_CD) : null, judge: false });
  });
  // what the sim used beside that (its potions, runes and trinkets)
  for (const k of Object.keys(rc)) {
    const x = obj(rc[k]), name = plainName(x.name);
    if (name && !own(L.SPELLS, k) && k !== 'powerInfusion' && k !== 'racial' && !matched.has(x) && num(x.uses) >= 0.5) rows.push({ key: 'sim:' + plainName(k), name, uses: 0, possible: null, simUses: round(x.uses * L.scale * L.part), first: null, times: [], missed: null });
  }
  return rows.slice(0, 20);
}

const OTHER_SPELLS = /^(drain mana|shadow ward|banish|fear|howl of terror|health funnel|dark pact|unending breath|detect .*invisibility|demon (armor|skin)|fel armor|create .*|summon .*|inferno|ritual of .*|enslave demon|subjugate demon|sense demons|eye of kilrogg|soulstone resurrection|shoot|auto attack|fel domination)$/i;
function procBuff(L, key) {
  const list = arr(L.record.buffs).filter(b => b && b.key === key).map(b => arr(b.intervals));
  return merge([].concat(...list).filter(iv => iv && isNum(iv.start)).map(iv => [iv.start, isNum(iv.end) ? iv.end : L.T]), 0, L.T);
}
function readProcs(L, review) {
  const rows = [], rp = obj(review && review.procs);
  const row = (key, list, find, full, excuse) => {
    const s = own(rp, key);
    if (!list.length && !(s && num(s.gained) >= 0.5)) return;
    let used = 0, wasted = 0, delay = 0;
    const at = [], taken = new Set();                        // a cast uses one proc
    for (const iv of list) {
      const c = find(iv, taken);
      if (c) { taken.add(c); used++; delay += Math.max(0, c.t - iv[0]); continue; }
      const died = L.dead.some(d => d[0] >= iv[0] - 0.1 && d[0] <= iv[1] + 0.5);
      if (!died && !(excuse && excuse(iv)) && iv[1] < L.T - 0.5 && iv[1] - iv[0] >= full - 0.5) { wasted++; at.push(iv[0]); }
    }
    rows.push({ key, name: L.name(key), gained: list.length, used, wasted, delay: used ? delay / used : null, times: at.slice(0, MAX.times),
      simGained: s && isNum(s.gained) ? round(s.gained * L.scale) : null, simUsed: s && isNum(s.used) ? round(s.used * L.scale) : null });
  };
  row('shadowTrance', procBuff(L, 'shadowTrance'), (iv, taken) => L.done.find(c => c.key === 'shadowBolt' && !taken.has(c) && num(c.end, c.t) - c.t < 0.2 && c.t >= iv[0] - 0.05 && c.t <= iv[1] + 0.35), num(obj(own(L.SPELLS, 'shadowTrance')).duration) || 10);
  // Decimation is renewed by every filler, and Soul Fire has a cooldown: only a whole buff without any Soul Fire near it is wasted
  const fires = L.done.filter(c => c.key === 'soulFire');
  row('decimation', procBuff(L, 'decimation'), (iv, taken) => fires.find(c => { const e = num(c.end, c.t); return !taken.has(c) && e >= iv[0] - 0.1 && e <= iv[1] + 0.4; }), num(obj(own(L.SPELLS, 'decimation')).duration) || 10, iv => fires.some(c => num(c.end, c.t) >= iv[0] - 7 && num(c.end, c.t) <= iv[1] + 0.4));
  return rows;
}

// ---------------------------------------------------------------------------------------------------------------------
// mana, the demon
// ---------------------------------------------------------------------------------------------------------------------
function readMana(L) {
  if (!L.mana.length) return null;
  const T = L.T, list = L.mana.filter(m => m.t >= -3), last = list[list.length - 1];
  const step = Math.max(1, Math.ceil(list.length / MAX.points));
  const curve = list.filter((m, i) => i % step === 0 || i === list.length - 1).map(m => ({ t: m.t, pct: 100 * m.mana / m.max })).slice(0, MAX.points + 1);
  const gain = num(L.sim && L.sim.manaPerTap);
  const taps = L.done.filter(c => c.key === 'lifeTap' && c.t >= 0).map(c => {
    // the mana at that very moment (a cast that ended just then is counted), else the last one known before it
    const now = L.mana.filter(m => Math.abs(m.t - c.t) < 0.02), prev = L.manaAt(c.t - 0.02, 5), max = now.length ? now[0].max : prev ? prev.max : list[0] ? list[0].max : 0;
    const vals = now.map(m => m.mana).concat(isNum(c.mana) && c.mana > 0 ? [c.mana] : []), v = !(max > 0) ? null : vals.length ? Math.min(...vals) : prev ? prev.mana : null;
    // too full: also by the number before it, as a full bar may be the log's number after the tap
    const full = x => (gain > 0 ? x + 0.7 * gain > max : x >= 0.95 * max);
    return { t: c.t, manaPct: v === null ? null : clamp(100 * v / max, 0, 100), over: v !== null && full(v) && (!prev || full(prev.mana)) };
  });
  let dry = 0;
  const dryAt = [];
  for (const p of L.pauses) {
    const m = L.manaAt(p[0] + 0.3, 5);
    if (p[1] - p[0] >= 0.5 && m && m.mana < 0.07 * m.max) { dry += p[1] - p[0]; dryAt.push(p[0]); }
  }
  return { curve, taps: taps.slice(0, MAX.points), low: list.length ? Math.min(...list.map(m => 100 * m.mana / m.max)) : null, end: last && last.t >= T - 20 ? 100 * last.mana / last.max : null,
    endMana: last && last.t >= T - 20 ? last.mana : null, dry, dryAt: dryAt.slice(0, MAX.times) };
}
function readDemon(L) {
  const simDamage = L.sim ? num(L.sim.petDmg) * L.scale * L.part : null;
  if (!L.demonMissing && !(L.pet > 0) && !arr(L.record.pets).length && !(simDamage > 0)) return null;
  const T = L.T, hits = L.dmg.filter(d => isPet(d) && !d.tick).map(d => d.t).sort((a, b) => a - b), ph = obj(L.record.petHits);
  const first = isNum(ph.first) ? ph.first : hits.length ? hits[0] : null, away = demonAway(L.record, L.dead);
  let last = isNum(ph.last) ? ph.last : hits.length ? hits[hits.length - 1] : null, gaps = null;
  if (Array.isArray(ph.gaps)) gaps = ph.gaps.filter(g => g && isNum(g.from) && isNum(g.to)).map(g => [g.from, g.to]);
  else if (hits.length >= 10) { gaps = []; for (let i = 1; i < hits.length; i++) if (hits[i] - hits[i - 1] > 4) gaps.push([hits[i - 1], hits[i]]); }
  if (first !== null && gaps) {                                          // before the first and after the last hit
    if (first > 5) gaps.push([0, first]);
    if (last !== null && T - last > 5) gaps.push([last, T]);
    gaps = without(merge(gaps, 0, T), L.dead).filter(g => g[1] - g[0] > 4);
  }
  // gaps: shown from 4 s; away (what is judged): the seconds without an attack for 6 s and more
  return { damage: L.pet, simDamage, active: away.known && L.alive > 0 ? clamp(1 - away.seconds / L.alive, 0, 1) : null, away: away.known ? away.seconds : null, still: away.list.slice(0, MAX.gaps).map(g => ({ from: g[0], to: g[1] })),
    gaps: gaps ? biggest(gaps.map(g => ({ from: g[0], to: g[1] })), MAX.gaps, g => g.to - g.from, g => g.from) : null, first };
}

// ---------------------------------------------------------------------------------------------------------------------
// curve and phases
// ---------------------------------------------------------------------------------------------------------------------
function readCurve(L, review, A, ev) {
  const T = L.T, step = Math.max(1, Math.ceil(T / MAX.curve)), n = Math.ceil(T / step - 1e-9) + 1, per = new Array(n).fill(0);
  for (const d of L.dmg) { const i = clamp(Math.ceil(Math.max(0, d.t) / step - 1e-9), 0, n - 1); per[i] += Math.max(0, num(d.amount)); }
  const you = [];
  per.reduce((s, v, i) => (you[i] = Math.round(s + v)), 0);
  const w = Math.max(1, Math.round(10 / step));
  const rolling = you.map((v, i) => { const j = Math.max(0, i - w); return i === 0 ? 0 : Math.round(10 * (v - you[j]) / ((i - j) * step)) / 10; });
  return { step, you, rolling, worst: readWorst(L, review, A, ev, you, step, n) };
}
// The 10 s in which you lost the most on the sim: below what 9 of 10 of its fights do in the same 10 s, and with a reason
// that is yours (a pause, a DoT down, dead, the demon standing still). A low number alone may be luck or the boss.
function readWorst(L, review, A, ev, you, step, n) {
  const T = L.T, sim = simCurve(L, review, n, step), rc = obj(review && review.curve), low = arr(rc.windowLo), worst = [], found = [];
  if (!sim || !low.length || step !== 1 || num(review.step, 1) !== 1 || T < 20) return worst;
  const shift = arr(rc.mean)[0] > 0 && rc.mean.length <= Math.floor(T + 0.5) ? 1 : 0;       // a curve that begins with second 1
  const lostDots = ev && ev.dotsJudged ? [].concat(...arr(A.dots).filter(d => !d.curse && (d.simUptime >= 0.3 || BANES.indexOf(d.key) >= 0)).map(d => d.gaps.filter(g => !g.by).map(g => ({ name: BANES.indexOf(d.key) >= 0 ? 'no Bane' : d.name + ' down', iv: [[g.from, g.to]] })))) : [];
  const part = (list, from, to) => total(merge(list, from, to));
  for (let i = 10; i < n; i++) {
    const least = low[i - shift], from = i - 10, to = Math.min(T, i), mine = you[i] - you[i - 10], theirs = sim[i] - sim[i - 10];
    if (!isNum(least) || !(mine < least) || !(theirs > mine)) continue;
    const why = [], dead = part(L.dead, from, to), idle = part(L.pauses.filter(p => p[1] - p[0] >= GAP), from, to), still = part(arr(A.demon && A.demon.still).map(g => [g.from, g.to]), from, to);
    if (dead >= 0.5) why.push('dead for ' + sec(dead));
    if (idle >= GAP) why.push('nothing cast for ' + sec(idle));
    const names = [];
    lostDots.forEach(d => { if (part(d.iv, from, to) >= 2 && names.indexOf(d.name) < 0) names.push(d.name); });
    why.push(...names.slice(0, 3));
    if (still >= 3 && num(L.sim && L.sim.petDmg) > 0) why.push('your demon stood still');
    if (why.length) found.push({ from, to, behind: Math.round(theirs - mine), why: why.slice(0, 4) });
  }
  found.sort((x, y) => y.behind - x.behind || x.from - y.from);
  for (const f of found) if (worst.length < 3 && !worst.some(x => f.from < x.to && f.to > x.from)) worst.push(f);
  return worst;
}
// The sim's average damage by second i * step (the review's curve), with a 0 in front when it has none.
function simCurve(L, review, n, step) {
  const c = obj(review && review.curve), mean = arr(c.mean).filter(isNum);
  if (mean.length < 2 || mean.length !== arr(c.mean).length) return null;
  const list = mean[0] > 0 && mean.length <= Math.floor(L.T + 0.5) ? [0].concat(mean) : mean, s = num(review.step) || 1, out = [];
  const last = list.length - 1, slope = L.sim && L.sim.dps > 0 ? L.sim.dps : list[last] / Math.max(1, last * s);
  for (let i = 0; i < n; i++) {
    const x = i * step / s, j = Math.min(last, Math.floor(x));
    out.push(j >= last ? list[last] + Math.max(0, x - last) * s * slope : list[j] + (list[j + 1] - list[j]) * (x - j));
  }
  return out;
}
function readExecute(L) {
  const h = obj(L.record.bossHp);
  if (h.known === true && arr(h.list).length) {
    const p = h.list.filter(x => x && isNum(x.t) && isNum(x.pct)).sort((a, b) => a.t - b.t).find(x => x.pct <= EXECUTE);
    return { known: true, from: p ? clamp(p.t, 0, L.T) : null };
  }
  if (L.record.kill === false) return { known: false, from: null };
  return { known: false, from: L.T * (1 - EXECUTE / 100) };
}
function readPhases(L, review) {
  const T = L.T, x = L.execute.from !== null && L.execute.from > 1 && L.execute.from < T - 1 ? L.execute.from : null;
  const open = Math.min(OPENER, T, x === null ? T : x), end = x === null ? T : x, list = [];
  if (open > 0) list.push(['opener', 'Opener (first ' + Math.round(open) + ' s)', 0, open]);
  if (end - open > 1) list.push(['middle', 'Middle', open, end]);
  if (x !== null) list.push(['execute', L.execute.known ? 'Boss below 35% health' : 'Last 35% of the time', x, T]);
  const n = Math.ceil(T - 1e-9) + 1, sc = simCurve(L, review, n + 1, 1);
  const at = t => { if (t > T - 1e-6) return sc[Math.ceil(T - 1e-9)]; const i = Math.min(Math.floor(t), sc.length - 2); return sc[Math.max(0, i)] + (sc[Math.max(0, i) + 1] - sc[Math.max(0, i)]) * (t - Math.max(0, i)); };
  return list.map(([id, name, from, to], i) => {
    const len = to - from, alive = len - total(merge(L.dead, from, to)), last = i === list.length - 1;
    const dmg = sum(L.dmg.filter(d => (i === 0 || d.t > from) && (d.t <= to || last)), d => d.amount);
    return { id, name, from, to, dps: len > 0 ? dmg / len : 0, simDps: sc && len > 0 ? (at(to) - at(from)) / len : null,
      active: L.noCasts || !(alive > 0) ? null : clamp(total(merge(L.busy, from, to)) / alive, 0, 1), simActive: L.sim ? clamp(num(L.sim.busy, L.sim.dur) / L.sim.dur, 0, 1) : null };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// spells, luck, split
// ---------------------------------------------------------------------------------------------------------------------
function tally(L) {
  const map = new Map();
  const get = k => { const key = plainKey(k); if (!map.has(key)) map.set(key, { key, hits: 0, crits: 0, ticks: 0, tickCrits: 0, misses: 0, hitDmg: 0, critDmg: 0, tickDmg: 0, tickCritDmg: 0, dmg: 0, casts: 0, seconds: 0, pet: false, raw: k }); return map.get(key); };
  for (const d of L.dmg) {
    const x = get(d.key), n = Math.max(0, num(d.amount));
    if (isPet(d)) x.pet = true;
    x.dmg += n;
    if (failedHit(d)) { if (!d.tick) x.misses++; continue; }
    if (d.tick) { x.ticks++; x.tickDmg += n; if (d.hit === 'crit') { x.tickCrits++; x.tickCritDmg += n; } }
    else if (n > 0) { x.hits++; x.hitDmg += n; if (d.hit === 'crit') { x.crits++; x.critDmg += n; } }
  }
  for (const c of L.done) if (typeof c.key === 'string' && !(c.t < 0 && num(c.end, c.t) < 0 && (obj(own(L.SPELLS, c.key)).kind === 'utility'))) get(c.key).casts++;
  for (const b of L.bars) if (!b.stopped && typeof b.c.key === 'string') get(b.c.key).seconds += Math.max(0, b.b - b.a);
  return map;
}
function readSpells(L, review, map, ev) {
  const per = new Map(arr(ev && ev.spells).map(x => [x.key, x]));
  const rates = obj(review && review.rates), rows = [];
  map.forEach(x => {
    const r = obj(own(rates, x.key)), s = obj(own(obj(L.sim && L.sim.spells), x.key));
    const n = x.hits + x.misses, direct = x.hits > 0, dot = x.ticks > 0 || L.isDot(x.key);
    if (!(x.dmg > 0) && !(x.casts > 0)) return;
    const attempts = direct || !dot ? n : x.casts > 0 ? Math.max(x.casts, x.misses) : 0;
    rows.push({ key: x.key, name: L.name(x.raw), casts: L.noCasts || x.pet ? null : x.casts, perMinute: L.noCasts || x.pet || !(L.T > 0) ? null : 60 * x.casts / L.T,
      critPct: direct ? 100 * x.crits / x.hits : x.ticks ? 100 * x.tickCrits / x.ticks : null, simCrit: isNum(r.critPct) ? r.critPct : null,
      missPct: attempts > 0 ? 100 * x.misses / attempts : null, simMiss: isNum(r.missPct) ? r.missPct : null,
      avgHit: direct ? x.hitDmg / x.hits : null, simAvgHit: num(r.avgHit) > 0 ? r.avgHit : null,
      avgTick: x.ticks ? x.tickDmg / x.ticks : null, simAvgTick: num(r.avgTick) > 0 ? r.avgTick : num(s.tickDmg) > 0 && num(s.ticks) > 0 ? s.tickDmg : null,
      perCastSecond: x.seconds > 0.5 && x.dmg > 0 ? x.dmg / x.seconds : null, share: L.total > 0 ? x.dmg / L.total : 0, dmg: x.dmg,
      perCast: isNum(obj(per.get(x.key)).perCast) ? per.get(x.key).perCast : null, simPerCast: isNum(obj(per.get(x.key)).simPerCast) ? per.get(x.key).simPerCast : null,
      ticksPerCast: isNum(obj(per.get(x.key)).ticksPerCast) ? per.get(x.key).ticksPerCast : null, simTicksPerCast: isNum(obj(per.get(x.key)).simTicksPerCast) ? per.get(x.key).simTicksPerCast : null });
  });
  return rows.sort((a, b) => b.dmg - a.dmg || num(b.casts) - num(a.casts) || (a.key < b.key ? -1 : 1)).slice(0, MAX.rows);
}
function readLuck(L, review, map) {
  const rates = obj(review && review.rates);
  let got = 0, exp = 0, missed = 0, missExp = 0, dmg = 0, hits = 0, casts = 0;
  map.forEach(x => {
    const r = own(rates, x.key);
    if (!r || x.pet || L.isPetKey(x.key)) return;
    // what a crit adds: from your own hits, or half a hit more
    const crit = (n, crits, all, critDmg, chance) => {
      if (!isNum(chance) || !(n > 0)) return;
      const plain = n > crits ? (all - critDmg) / (n - crits) : 0, more = crits > 0 && plain > 0 ? Math.max(0, critDmg / crits - plain) : 0.5 * (plain || all / n);
      got += crits; exp += n * chance / 100; hits += n;
      dmg += (crits - n * chance / 100) * more;
    };
    crit(x.hits, x.crits, x.hitDmg, x.critDmg, x.hits ? r.critPct : null);
    crit(x.ticks, x.tickCrits, x.tickDmg, x.tickCritDmg, isNum(r.tickCritPct) ? r.tickCritPct : null);
    // a miss: the hit, or for a DoT the time of the cast
    const n = x.hits + x.misses, dot = !x.hits && L.isDot(x.key);
    if (isNum(r.missPct) && (dot ? x.casts > 0 && !L.noCasts : x.hits > 0)) {
      const tries = dot ? Math.max(x.casts, x.misses) : n;
      missed += x.misses; missExp += tries * r.missPct / 100; casts += tries;
      dmg += (tries * r.missPct / 100 - x.misses) * (dot ? L.rate * Math.max(L.gcd, L.info(x.key).cast) : x.hitDmg / x.hits);
    }
  });
  if (!hits && !casts) return null;
  const dps = L.T > 0 ? dmg / L.T : 0, noise = num(obj(obj(review).replay).noise && review.replay.noise.luckSd), normal = noise > 0 && Math.abs(dps) <= 2 * noise && Math.abs(dps) >= 0.5 ? ', within normal luck' : '', dir = Math.abs(dps) < 0.5 ? 'about even' : (dps > 0 ? 'good' : 'bad') + ' luck worth about ' + whole(Math.abs(dps)) + ' DPS';
  return { crits: { got, expected: round(exp) }, misses: { got: missed, expected: round(missExp) }, dps: round(dps),
    text: cut('You crit ' + times(got) + ' (about ' + whole(exp) + ' to be expected) and ' + (missed ? count(missed, 'cast', 'casts') + ' missed or ' + (missed === 1 ? 'was' : 'were') + ' resisted' : 'nothing missed') + ' (about ' + whole(missExp) + '): ' + dir + normal + ', an estimate. Procs are not in it.', 260) };
}
function readSplit(L, review, why, ev) {
  const rep = review && review.replay;
  if (!L.sim) { why.split = NO_SIM; return null; }
  if (L.noCasts) { why.split = NO_CASTS; return null; }
  if (!rep) { why.split = 'Your own casts have not been played by the sim yet.'; return null; }
  if (rep.ok !== true || !(num(rep.dps) > 0)) { why.split = plainText(rep.reason, 200) || 'Your casts could not be played by the sim.'; return null; }
  if (L.T < SHORT) { why.split = TOO_SHORT; return null; }
  // the replay played one target of several (adds): you are your damage on that target alone, and the time on the others sits in "play"
  const left = obj(rep.left), one = isNum(rep.youBossDps) && rep.youBossDps >= 0 && (num(left.casts) > 0 || num(left.seconds) > 0);
  const where = one ? plainName(obj(rep.target).name, 'the main target') : null, away = one ? num(left.seconds) : 0;
  const you = one ? rep.youBossDps : L.dps, luck = you - rep.dps, play = L.sim.dps - rep.dps, noise = obj(rep.noise), luckSd = num(noise.luckSd) > 0 ? noise.luckSd : num(rep.sd) > 0 ? rep.sd : null, playSd = num(noise.playSd) > 0 ? noise.playSd : null;
  // what else the difference is made of: then it is neither called luck nor play
  const reasons = arr(Array.isArray(rep.cautions) ? rep.cautions : rep.notes).map(t => plainText(t, 320)).filter(Boolean).slice(0, 6), speed = num(rep.castSpeed, 1);
  if (speed > 0 && Math.abs(speed - 1) > 0.04 && !reasons.some(t => /(faster|slower) than the sim/i.test(t))) reasons.unshift('Your casts were ' + Math.round(100 * Math.abs(1 / speed - 1)) + '% ' + (speed < 1 ? 'faster' : 'slower') + ' than the sim\'s, so it does not have your haste right.');
  if (!one && L.total > 0 && L.bossDmg < 0.95 * L.total) reasons.push(pct(1 - L.bossDmg / L.total) + ' of your damage was on adds; here it counts like damage on the boss.');
  const brief = L.T < 60, judgedLuck = luckSd !== null && !reasons.length && !brief, judgedPlay = playSd !== null && !reasons.length && !brief && !(away >= 5);
  const luckIn = luckSd !== null && Math.abs(luck) <= 2 * luckSd, playIn = playSd !== null && Math.abs(play) <= 2 * playSd;
  // Two short parts: luck (you against your own casts with average luck), then play (your casts against the sim's).
  let text = (one ? 'On ' + where + ' alone you did ' + whole(you) + ' DPS. Your own casts on it, with average luck, make ' : 'You did ' + whole(you) + ' DPS. Your own casts, with average luck, make ') + whole(rep.dps) + ' DPS. ';
  const gotText = 'You got ' + whole(Math.abs(luck)) + ' ' + (luck > 0 ? 'more' : 'less');
  text += Math.abs(luck) < 1 ? 'You got about that. ' : luckIn ? gotText + ': within normal luck' + (reasons.length ? ' (but see below). ' : '. ')
    : gotText + (reasons.length ? '. That is not just luck: see below. ' : luckSd === null || brief ? ': luck and what the sim cannot know. ' : ': more than luck usually does (buffs that came and went count here too). ');
  text += '\n' + (Math.abs(play) < 1 ? 'The sim\'s casts make about the same' + (one ? ' on one target' : '') + '. '
    : 'The sim\'s casts make ' + whole(L.sim.dps) + ' DPS' + (one ? ' on one target' : '') + ': ' + whole(Math.abs(play)) + (play > 0 ? ' more than yours. ' : ' less than yours. '));
  if (Math.abs(play) >= 1) text += playIn ? 'No clear difference between your casts and the sim\'s: that much is within what it varies by itself' + (reasons.length ? ' (but see below). ' : '. ')
    : reasons.length ? 'Not all of that is how you played: see below. '
    : away >= 5 ? '' : playSd === null ? 'How much that says is not known (procs and misses are in it too). ' : 'That is what was cast and when, with your procs and misses in it. ';
  if (one && away >= 1) text += 'The ' + sec(away) + ' you spent on other enemies are part of it: no mistake when they had to die. ';
  if (num(rep.petAway) >= 6 && num(L.sim.petDmg) > 0 && !reasons.some(t => /demon did nothing/i.test(t))) text += 'The time your demon stood still (' + sec(rep.petAway) + ') is in it. ';
  if (brief) text += 'A fight this short says little. ';
  const unplayed = Math.round(num(rep.skipped) - (one ? num(left.casts) : 0));
  if (unplayed > 0) text += count(unplayed, 'cast', 'casts') + ' could not be played. ';
  text = cut(text + 'Estimates.', 560);
  return { you, replay: rep.dps, sim: L.sim.dps, luck, play, luckSd, playSd, target: where, away: one ? away : null, luckClear: judgedLuck ? !luckIn : null, playClear: judgedPlay ? !playIn : null, reasons: reasons.map(t => cut(t, 320)), text };
}

// ---------------------------------------------------------------------------------------------------------------------
// scores
// ---------------------------------------------------------------------------------------------------------------------
function readScores(L, A, ev) {
  const T = L.T, out = [], short = T < SHORT, sim = L.sim;
  const add = (id, title, score, text) => out.push({ id, title, score: score === null ? null : Math.round(clamp(score, 0, 100)), text: cut(text, 240) });
  // activity
  if (L.noCasts) add('activity', 'Activity', null, NO_CASTS);
  else if (short) add('activity', 'Activity', null, TOO_SHORT);
  else if (!(L.alive > 0)) add('activity', 'Activity', null, 'You were dead for the whole fight.');
  else {
    const spent = Math.max(0, L.busySec - sum(L.stopped, s => s.seconds)), could = Math.max(1, L.alive - num(L.simIdle));
    add('activity', 'Activity', Math.min(1, spent / could) * 100, sec(spent) + ' of ' + sec(L.alive) + (T - L.alive > 0.5 ? ' alive' : '') + ' went into casts that were finished' + (sim ? '; the sim: ' + sec(could) + '.' : '.'));
  }
  // DoTs
  const judged = ev && ev.dotsJudged;
  if (short) add('dots', 'DoTs', null, TOO_SHORT);
  else if (!sim) add('dots', 'DoTs', null, NO_SIM);
  else if (!judged) add('dots', 'DoTs', null, 'Your DoTs are not judged in this fight (several bosses, adds or no DoT lines).');
  else {
    let have = 0, could = 0;
    const win = L.win || [[0, T]], winAlive = total(without(win, L.dead));      // the time judged (evaluate.js)
    const groups = [BANES].concat(DOTS.map(k => [k]), A.dots.filter(d => !d.curse && BANES.indexOf(d.key) < 0 && DOTS.indexOf(d.key) < 0).map(d => [d.key]));
    for (const g of groups) {
      const theirs = (T > 0 ? Math.min(T, sum(g, k => num(simUp(sim, k))) * L.scale) / T : 0) * winAlive;
      if (theirs < 0.05 * winAlive) continue;
      const k = g.slice().sort((a, b) => num(simUp(sim, b)) - num(simUp(sim, a)))[0], f = L.info(k), w = f.duration > 0 && f.tickDmg > 0 ? f.tickDmg * f.ticks / f.duration : 1;
      const need = Math.max(1, theirs - 0.02 * winAlive), got = Math.min(need, total(without(within(L.upFair(g), win), L.dead)));
      have += w * got; could += w * need;
      g.forEach(key => { const d = A.dots.find(x => x.key === key), fi = L.info(key); if (d) have -= num(d.lostTicks) * (fi.tickDmg || 0); });
    }
    if (!(could > 0)) add('dots', 'DoTs', null, 'The sim keeps no DoT up with this build.');
    else add('dots', 'DoTs', 100 * have / could, 'Your DoTs had ' + pct(clamp(have / could, 0, 1)) + ' of the time on the boss the sim gives them' + (L.win ? ' (in the ' + clock(winAlive) + ' judged)' : '') + ', weighted by their damage and less the ticks cut off; resists are not held against you.');
  }
  // cooldowns
  const cds = arr(A.cooldowns).filter(c => c.missed !== null && c.key !== 'baneOfDoom' && (c.uses > 0 || c.missed > 0));
  if (L.noCasts) add('cooldowns', 'Cooldowns', null, NO_CASTS);
  else if (short) add('cooldowns', 'Cooldowns', null, TOO_SHORT);
  else if (!sim) add('cooldowns', 'Cooldowns', null, NO_SIM);
  else if (!cds.length) add('cooldowns', 'Cooldowns', null, 'You have no cooldowns that can be judged here.');
  else {
    const could = sum(cds, c => c.uses + c.missed), missed = sum(cds, c => c.missed), names = listed(cds.slice(0, 4).map(c => c.name));
    add('cooldowns', 'Cooldowns', 100 * (could - missed) / could, missed ? 'You used ' + (could - missed) + ' of the ' + could + ' casts to be expected of ' + names + '.' : 'You used ' + names + ' as often as can be expected.');
  }
  // mana
  if (L.noCasts) add('mana', 'Mana', null, NO_CASTS);
  else if (short) add('mana', 'Mana', null, TOO_SHORT);
  else if (!A.mana) add('mana', 'Mana', null, 'Your mana is not in the log.');
  else {
    const n = A.mana.taps.length, bad = L.wasted, dry = A.mana.dry;
    // with few taps one spare tap is a small thing: it counts as one of four at most
    const part = (n ? 1 - Math.min(1, bad / Math.max(n, 4)) : 1) *(L.alive > 0 ? 1 - Math.min(1, dry / L.alive) : 1);
    add('mana', 'Mana', 100 * part, (!n ? 'You cast no Life Tap' : bad ? (n - bad) + ' of your ' + n + ' Life Taps were needed' : n === 1 ? 'Your one Life Tap was needed' : 'Your ' + n + ' Life Taps were needed') +
      (dry >= 0.5 ? ', and you stood out of mana for ' + sec(dry) + '.' : ', and you did not stand about without mana.'));
  }
  // demon
  const d = A.demon;
  if (short) add('demon', 'Demon', null, TOO_SHORT);
  else if (!d) add('demon', 'Demon', null, 'You fought without a demon.');
  else if (L.demonMissing) add('demon', 'Demon', 0, 'Your build needs a demon and the log shows none.');
  else if (!(d.damage > 0)) add('demon', 'Demon', null, 'The log shows no damage of a demon of yours' + (num(d.simDamage) > 0 ? ' (the sim has one).' : '.'));
  else if (d.active !== null) add('demon', 'Demon', (1 - 2 * (1 - d.active)) * 100, 'Your demon was attacking for ' + pct(d.active) + ' of the time you were alive' + (d.away > 0 ? '; it stood still for ' + sec(d.away) + ', and each percent of that takes two points.' : '.'));
  else if (num(d.simDamage) > 0) add('demon', 'Demon', Math.min(1, d.damage / (0.9 * d.simDamage)) * 100, 'Your demon did ' + whole(d.damage) + ' damage; the sim\'s: ' + whole(d.simDamage) + '.');
  else add('demon', 'Demon', null, 'Too few attacks of your demon are in the log.');
  // survival
  if (!L.deathsKnown || !(T > 0)) add('survival', 'Survival', null, 'Deaths are not in the log.');
  else { const dead = T - L.alive; add('survival', 'Survival', 100 * L.part, dead > 0.05 ? 'You were dead for ' + sec(dead) + ' of ' + sec(T) + '.' : 'You were alive for the whole fight.'); }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// what to work on first
// ---------------------------------------------------------------------------------------------------------------------
function readFocus(L, A, ev) {
  const T = L.T, costs = arr(ev && ev.costs).filter(c => c && isNum(c.dps)), rows = [], extra = [];
  const least = Math.max(1, 0.002 * L.dps), moments = list => list.filter(isNum).slice(0, MAX.times).sort((a, b) => a - b);
  const say = list => { const s = list.slice(0, 4).map(clock); return s.length ? ' At ' + listed(s) + (list.length > 4 ? ' and ' + (list.length - 4) + ' more.' : '.') : ''; };
  const spans = list => { const s = list.slice(0, 3).map(g => clock(g.from) + ' to ' + clock(g.to)); return listed(s) + (list.length > 3 ? ' and ' + (list.length - 3) + ' more' : ''); };
  const put = (id, title, detail, dps, at, size) => rows.push({ id, title: cut(title, 70), detail: cut(detail, 300), dps: dps === null ? null : round(dps), times: moments(at || []), size: size || 0 });
  const cost = id => costs.find(c => c.id === id);
  // a late first cast is a point of its own: its pause is not in "Keep casting"
  const opening = g => L.late > 0 && g.from < 0.05 && g.to <= L.late + 0.05;
  const longGaps = arr(A.gaps).filter(g => !g.dead && !opening(g) && !(g.from < 0.05 && g.to < 3)),   // the first moment of a pull is not named
    longest = longGaps.slice().sort((a, b) => b.seconds - a.seconds)[0];
  const idle = Math.max(0, L.idle - L.late);
  const long = sum(L.pauses.filter(p => p[1] - p[0] >= GAP && !opening({ from: p[0], to: p[1] })), p => p[1] - p[0]), shortWaits = Math.max(0, idle - long);
  const dotRow = k => arr(A.dots).find(d => d.key === k);
  const early = arr(A.dots).filter(d => num(d.lostTicks) > 0);

  const idleRows = dps => {
    // the pauses, and beside them the slow moments between casts, share what the time not casting cost
    const slow = idle > 0 ? shortWaits / idle : 0, w = A.waits, both = slow > 0.2 && slow < 0.8 && long > 0;
    const simSays = L.sim ? ' The sim: ' + sec(L.simIdle) + '.' : '';
    if (slow < 0.8) {
      const d = dps === null ? null : both ? dps * (1 - slow) : dps;
      put('idle', 'Keep casting', 'Nothing was cast for ' + sec(both ? long : idle) + (L.late ? ' after your first cast' : '') + (longGaps.length ? ', the longest from ' + clock(longest.from) + ' to ' + clock(longest.to) + (longest.after ? ' (after ' + longest.after + ')' : '') : '') + '.' + simSays +
        (A.mana && A.mana.dry >= 1 ? ' You were out of mana for ' + sec(A.mana.dry) + ' of it.' : ''), d, longGaps.slice().sort((a, b) => b.seconds - a.seconds).slice(0, 8).map(g => g.from), both ? long : idle);
    }
    if (slow >= 0.8 || both) {
      const d = dps === null ? null : both ? dps * slow : dps;
      put('waits', 'Start the next cast sooner', 'Short waits between casts add up to ' + sec(shortWaits) + (w && w.over ? ': ' + w.over + ' of ' + w.count + ' casts began more than ' + SLOW + ' s late' : '') + '. Press the next spell while the last one still runs.' + (both ? '' : simSays), d,
        arr(w && w.list).slice().sort((a, b) => b.wait - a.wait).slice(0, 8).map(x => x.t), shortWaits);
    }
  };
  const gapText = g => { const list = g.filter(x => x.by !== 'resist'); return list.length ? ' Down from ' + spans(list.slice().sort((a, b) => (b.to - b.from) - (a.to - a.from))) + '.' : ''; };
  const earlyText = d => {
    const list = d.applications.filter(a => a.lostTicks > 0);
    return list.slice(0, 3).map(a => clock(a.t) + ' (' + sec(a.left) + ' left, ' + count(a.lostTicks, 'tick', 'ticks') + ' lost)').join(', ') + (list.length > 3 ? ' and ' + (list.length - 3) + ' more' : '');
  };

  if (ev && ev.judged) {
    for (const c of costs) {
      const id = String(c.id), m = /^(dot|early):(.+)$/.exec(id);
      if (id === 'idle') idleRows(c.dps);
      else if (/^channel:/.test(id)) { const ch = arr(ev.channels).find(x => 'channel:' + x.key === id) || {}; const at = arr(ch.shortest).filter(isNum); put(id, 'Let ' + L.name(id.slice(8)) + ' run longer', String(c.detail) + '.' + (at.length ? ' The shortest at ' + listed(at.slice(0, 4).map(clock)) + '.' : ''), c.dps, at); }
      else if (id === 'opener') put(id, 'Begin sooner after the pull', String(c.detail) + '.', c.dps, [0]);
      else if (id === 'coeTwice') put(id, 'Agree who keeps Curse of the Elements up', String(c.detail) + '.', c.dps, arr(ev.coe && ev.coe.replaced).filter(isNum));
      else if (id === 'amplify') { const at = [].concat(...BANES.map(dotRow).filter(Boolean).map(d => d.applications.filter(a => a.amplified).map(a => a.t))); put(id, 'Amplify Curse before the Bane', String(c.detail) + '.' + say(at), c.dps, at); }
      else if (id === 'dead') put(id, 'Stay alive', 'You died at ' + listed(L.dead.slice(0, 3).map(d => clock(d[0]))) + ' and missed ' + sec(T - L.alive) + '.', c.dps, L.dead.map(d => d[0]));
      else if (id === 'stopped') put(id, 'Finish your casts', String(c.detail) + '.' + say(L.stopped.map(s => s.t)), c.dps, L.stopped.slice().sort((a, b) => b.seconds - a.seconds).map(s => s.t));
      else if (id === 'coe') { const d = dotRow(COE); put(id, 'Keep Curse of the Elements up', String(c.detail) + '.' + (d ? gapText(d.gaps) : ''), c.dps, d ? d.gaps.map(g => g.from) : []); }
      else if (m && m[1] === 'dot') {
        const list = m[2] === 'bane' ? BANES.map(dotRow).filter(Boolean) : [dotRow(m[2])].filter(Boolean), g = [].concat(...list.map(d => d.gaps));
        put(id, m[2] === 'bane' ? 'Keep a Bane up' : 'Keep ' + L.name(m[2]) + ' up', String(c.detail) + '.' + gapText(g), c.dps, g.map(x => x.from));
      } else if (m) {
        const d = dotRow(m[2]);
        put(id, 'Do not cast ' + L.name(m[2]) + ' too early', String(c.detail) + '.' + (d && d.lostTicks ? ' At ' + earlyText(d) + '.' : ''), c.dps, d ? d.applications.filter(a => a.lostTicks > 0).map(a => a.t) : []);
      } else if (id === 'taps') {
        const over = arr(A.mana && A.mana.taps).filter(t => t.over), all = arr(A.mana && A.mana.taps);
        put(id, 'Fewer Life Taps', String(c.detail) + '.' + (over.length ? ' You tapped with nearly full mana at ' + listed(over.slice(0, 4).map(t => clock(t.t))) + '.' : ''), c.dps, (over.length ? over : all.slice(-Math.max(1, Math.min(L.spare, 6)))).map(t => t.t));
      } else if (id === 'noDemon') put(id, 'Bring a demon', String(c.detail) + '.', c.dps > 0 ? c.dps : null, []);
      else if (id === 'demon') {
        const g = arr(A.demon && A.demon.still);
        put(id, 'Keep your demon attacking', String(c.detail) + '.' + (g.length ? ' No attack from ' + spans(g.slice().sort((a, b) => (b.to - b.from) - (a.to - a.from))) + '.' : ''), c.dps, g.map(x => x.from));
      } else put(id, String(c.title), String(c.detail) + '.', c.dps, []);
    }
    // what the costs leave out
    const more = (id, title, detail, lost, at) => { const d = T > 0 ? lost / T : 0; if (d >= least) extra.push({ id, title: cut(title, 70), detail: cut(detail, 300), dps: d, times: moments(at || []) }); };
    const tr = arr(A.procs).find(p => p.key === 'shadowTrance');
    if (tr && tr.wasted > 0 && L.rate > 0) {
      const sb = A.spells.find(x => x.key === 'shadowBolt'), hit = sb && sb.avgHit ? sb.avgHit * (1 - num(sb.missPct) / 100) : num(obj(own(obj(L.sim.byKey), 'shadowBolt')).dmg) / Math.max(1, num(obj(own(obj(L.sim.byKey), 'shadowBolt')).casts));
      const cast = L.info('shadowBolt').cast || 2.5;
      more('proc:shadowTrance', 'Use your Shadow Trance procs', count(tr.wasted, 'proc', 'procs') + ' of ' + tr.gained + ' ran out without an instant Shadow Bolt.' + say(tr.times), tr.wasted * Math.max(0, (cast - L.gcd) * L.rate, hit - L.gcd * L.rate), tr.times);
    }
    for (const c of arr(A.cooldowns)) {
      if (!(c.missed > 0) || ['conflagrate', 'shadowburn', 'soulFire'].indexOf(c.key) < 0 || !(L.rate > 0)) continue;
      const b = obj(own(obj(L.sim.byKey), c.key)), per = num(b.casts) > 0 ? b.dmg / b.casts : 0;
      // an idle player misses casts too: those seconds are already counted
      const fresh = Math.max(0, c.missed - Math.round(num(c.simUses) * clamp((L.idle - num(L.simIdle)) / Math.max(1, L.alive), 0, 1)));
      const gain = per - L.rate * Math.max(L.gcd, L.info(c.key).cast);
      if (fresh > 0 && gain > 0) more('cd:' + c.key, 'Use ' + c.name + ' more often', 'You used it ' + times(c.uses) + '; the sim ' + c.simUses.toFixed(1) + ' times. About ' + count(fresh, 'cast', 'casts') + ' more could be expected' + (c.key === 'shadowburn' ? ' (your Soul Shards are not in the log)' : '') + '.' + longestBreak(c, L), fresh * gain, breakTimes(c, L));
    }
    const doom = arr(A.cooldowns).find(c => c.key === 'baneOfDoom'), sp = obj(L.sim.spells), dm = obj(sp.baneOfDoom), ag = obj(sp.baneOfAgony);
    if (doom && doom.missed > 0 && ev.dotsJudged && !cost('dot:bane') && num(dm.tickDmg) > 0 && num(ag.tickDmg) > 0) {
      const per = dm.tickDmg - ag.tickDmg * num(ag.ticks) * 60 / (num(ag.duration) || 24) + L.rate * L.gcd * (60 / (num(ag.duration) || 24) - 1);
      if (per > 0) more('doom', 'Cast Bane of Doom while it has time to go off', 'You cast it ' + (doom.uses ? times(doom.uses) : 'not at all') + '; the sim ' + doom.simUses.toFixed(1) + ' times. It takes the place of Bane of Agony and needs 60 s.', doom.missed * per, []);
    }
    const over = arr(A.mana && A.mana.taps).filter(t => t.over);
    if (!cost('taps') && L.overTaps >= 1) more('tapsFull', 'Tap later', 'You tapped ' + times(over.length) + ' with nearly full mana, so part of it was lost.' + say(over.map(t => t.t)), 0.5 * L.overTaps * L.gcd * L.rate, over.map(t => t.t));
    extra.forEach(r => rows.push(Object.assign(r, { dps: round(r.dps), size: 0 })));
  } else if (T >= SHORT && L.total > 0) {
    // without the sim: what the log alone shows, the most time first, without numbers
    if (L.late) put('opener', 'Begin sooner after the pull', 'First cast at ' + clock(L.late) + '. Waiting for the tank\'s threat is fine, but the first seconds are your easiest DoT time.', null, [0], L.late);
    if (!L.noCasts && idle > Math.max(3, 0.1 * L.alive)) idleRows(null);
    if (T - L.alive > 0.5) put('dead', 'Stay alive', 'You died at ' + listed(L.dead.slice(0, 3).map(d => clock(d[0]))) + ' and missed ' + sec(T - L.alive) + '.', null, L.dead.map(d => d[0]), T - L.alive);
    const s = sum(L.stopped, x => x.seconds);
    if (s > 0.02 * T) put('stopped', 'Finish your casts', count(L.stopped.length, 'cast', 'casts') + ' stopped after ' + sec(s) + ' in all.' + say(L.stopped.map(x => x.t)), null, L.stopped.map(x => x.t), s);
    if (ev && ev.dotsJudged) {
      for (const d of early) {
        const lost = d.lostTicks;
        if (lost >= 2) put('early:' + d.key, 'Do not cast ' + d.name + ' too early', 'Cut off ' + count(lost, 'tick', 'ticks') + ' that were still to come. At ' + earlyText(d) + '.', null, d.applications.filter(a => a.lostTicks > 0).map(a => a.t), lost * L.info(d.key).every * 0.5);
      }
      for (const d of arr(A.dots)) {
        const fair = total(without(L.upFair(BANES.indexOf(d.key) >= 0 ? BANES : [d.key]), L.dead));
        if (!d.curse && num(d.casts) >= 3 && fair < 0.75 * L.alive && d.gaps.length) put('dot:' + (BANES.indexOf(d.key) >= 0 ? 'bane' : d.key), 'Keep ' + d.name + ' up', 'On the boss for ' + pct(d.uptime) + ' of the fight.' + gapText(d.gaps), null, d.gaps.map(g => g.from), 0.5 * (L.alive - fair));
      }
    }
    const tr = arr(A.procs).find(p => p.key === 'shadowTrance');
    if (tr && tr.wasted > 0) put('proc:shadowTrance', 'Use your Shadow Trance procs', count(tr.wasted, 'proc', 'procs') + ' of ' + tr.gained + ' ran out without an instant Shadow Bolt.' + say(tr.times), null, tr.times, tr.wasted);
  }
  rows.sort((a, b) => (b.id === 'noDemon') - (a.id === 'noDemon') || (b.dps === null ? -1 : b.dps) - (a.dps === null ? -1 : a.dps) || b.size - a.size || (a.id < b.id ? -1 : 1));
  return rows.filter((r, i) => rows.findIndex(x => x.id === r.id) === i).slice(0, MAX.focus).map(r => ({ id: r.id, title: r.title, detail: r.detail, dps: r.dps, times: r.times }));
}
// The longest time a cooldown spell lay ready.
function breaks(c, L) {
  const cd = num(obj(own(L.SPELLS, c.key)).cd);
  if (!(cd > 0) || !c.times.length) return [];
  const pts = [-cd].concat(c.times, [L.T]), out = [];
  for (let i = 1; i < pts.length; i++) { const from = Math.max(0, pts[i - 1] + cd); if (pts[i] - from > 4) out.push({ from, to: pts[i] }); }
  return out.sort((a, b) => (b.to - b.from) - (a.to - a.from));
}
function longestBreak(c, L) { const b = c.key === 'soulFire' ? null : breaks(c, L)[0]; return b ? ' It lay ready from ' + clock(b.from) + ' to ' + clock(b.to) + '.' : ''; }
function breakTimes(c, L) { return c.key === 'soulFire' ? [] : breaks(c, L).slice(0, 5).map(b => b.from); }

// ---------------------------------------------------------------------------------------------------------------------
// what went well
// ---------------------------------------------------------------------------------------------------------------------
function readGood(L, A, ev) {
  const out = [], T = L.T, sim = L.sim;
  if (T < SHORT || !(L.total > 0)) return out;
  const add = (rank, text) => out.push({ rank, text: cut(text, 160) });
  if (sim && ev && isNum(ev.better) && ev.better >= 60) add(10, 'You did better than ' + Math.round(ev.better) + '% of the sim\'s fights' + (ev.betterOf === 'boss' ? ' with your damage on the boss alone.' : '.'));
  if (!L.noCasts && L.alive > 0.9 * T) {
    const limit = sim ? num(L.simIdle) + 0.01 * T : 0.04 * T;
    if (L.idle <= limit) add(9, sim ? 'You were casting as much as the sim: only ' + sec(L.idle) + ' without a cast.' : 'You hardly ever stood about: only ' + sec(L.idle) + ' without a cast.');
  }
  if (sim && ev && ev.dotsJudged) {
    const up = d => (isNum(d.judgedUptime) ? d.judgedUptime : d.uptime);           // in the time judged, when that is not the whole fight
    const dots = A.dots.filter(d => !d.curse && num(d.simUptime) >= 0.3 && BANES.indexOf(d.key) < 0 && up(d) >= d.simUptime - 0.015);
    if (dots.length) add(8, listed(dots.slice(0, 3).map(d => d.name)) + (dots.length === 1 ? ' was' : ' were') + ' on the boss as long as the sim keeps ' + (dots.length === 1 ? 'it' : 'them') + ' up (' + listed(dots.slice(0, 3).map(d => pct(up(d)))) + ').');
    const bane = total(merge([].concat(...BANES.map(k => L.up(k))), 0, T)), theirs = Math.min(T, sum(BANES, k => num(simUp(sim, k))) * L.scale);
    if (theirs > 0.3 * T && bane >= theirs - 0.015 * T) add(6, 'A Bane was on the boss for ' + pct(bane / T) + ' of the fight.');
  } else if (ev && ev.dotsJudged) {
    const dots = A.dots.filter(d => !d.curse && d.uptime >= 0.9);
    if (dots.length) add(8, listed(dots.slice(0, 3).map(d => d.name)) + (dots.length === 1 ? ' was' : ' were') + ' on the boss for ' + listed(dots.slice(0, 3).map(d => pct(d.uptime))) + ' of the fight.');
  }
  const cds = arr(A.cooldowns).filter(c => c.missed === 0 && c.uses >= 2 && c.key !== 'baneOfDoom' && c.key !== 'deathCoil');
  if (cds.length) add(7, 'You used ' + listed(cds.slice(0, 3).map(c => c.name)) + ' as often as can be expected.');
  const tr = arr(A.procs).find(p => p.key === 'shadowTrance');
  if (tr && tr.gained >= 2 && !tr.wasted && tr.used >= tr.gained - 1) add(7, 'You used your Shadow Trance procs.');
  if (!L.noCasts) {
    const puts = sum(A.dots ? A.dots.filter(d => !d.curse) : [], d => d.applications.length);
    if (puts >= 6 && !sum(arr(A.dots), d => d.lostTicks)) add(5, 'No DoT was cast again too early.');
    if (A.waits && A.waits.count >= 20 && A.waits.p90 <= 0.15) add(5, 'Your next cast came at once: 9 of 10 within ' + Math.max(0.05, round(A.waits.p90, 2)).toFixed(2) + ' s.');
    if (!L.stopped.length && L.casts.length >= 20) add(3, 'You stopped no cast.');
    if (A.mana && A.mana.taps.length >= 2 && !L.wasted && A.mana.dry < 0.5 && num(A.mana.end, 100) < 30) add(4, 'Your mana was used up well: ' + Math.round(A.mana.end) + '% left at the end.');
  }
  if (A.demon && A.demon.active !== null && A.demon.active >= 0.97) add(2, 'Your demon was attacking all the time.');
  if (L.deathsKnown && L.alive >= T && L.record.kill === true) add(1, 'You lived to see the boss die.');
  return out.sort((a, b) => b.rank - a.rank).slice(0, MAX.good).map(x => x.text);
}

// ---------------------------------------------------------------------------------------------------------------------
// one fight
// ---------------------------------------------------------------------------------------------------------------------
export function analyze(input, SPELLS) {
  const { record: r0, sim: s0, review: v0, ev: e0 } = obj(input);
  const record = obj(r0), sim = s0 && num(s0.dps) > 0 && num(s0.dur) > 0 ? s0 : null, review = sim && v0 && typeof v0 === 'object' ? v0 : null;
  SPELLS = SPELLS && typeof SPELLS === 'object' ? SPELLS : LIST;
  const ev = e0 && typeof e0 === 'object' ? e0 : evaluate(record, sim, SPELLS);
  const L = read(record, sim, SPELLS), why = {}, notes = [], T = L.T;
  L.execute = readExecute(L);
  L.demonMissing = !!sim && sim.demonMissing === true && !(L.pet > 0);
  const A = { active: L.noCasts || !(L.alive > 0) ? null : L.busySec / L.alive, scores: [], focus: [], good: [], split: null, curve: null, phases: [], opener: null, gaps: null, waits: null, stopped: null, dots: null, cooldowns: null, procs: null, mana: null, spells: [], luck: null, demon: null, notes, why };

  if (L.noCasts) for (const k of ['gaps', 'waits', 'stopped', 'cooldowns', 'opener']) why[k] = NO_CASTS;
  else {
    A.gaps = readGaps(L);
    A.waits = readWaits(L);
    if (!A.waits.count) { A.waits = null; why.waits = 'The log has too few casts to see waits between them.'; }
    A.stopped = biggest(L.stopped, MAX.casts, s => s.seconds, s => s.t);
    A.cooldowns = readCooldowns(L, review);
    A.opener = readOpener(L);
  }
  if (L.noCasts && L.rebuilt) { why.dots = 'The log has no casts and no debuffs for this fight.'; A.dots = []; readDots(L, ev); } else A.dots = readDots(L, ev);
  if (L.noCasts || !arr(record.buffs).length) why.procs = L.noCasts ? NO_CASTS : 'The log shows no buffs of yours in this fight.'; else A.procs = readProcs(L, review);
  A.mana = L.noCasts ? null : readMana(L);
  if (!A.mana) why.mana = L.noCasts ? NO_CASTS : 'Your mana is not in the log.';
  A.demon = readDemon(L);
  if (!A.demon) why.demon = 'You fought without a demon.';
  A.curve = T > 0 && L.dmg.length ? readCurve(L, review, A, ev) : null;
  if (!A.curve) why.curve = 'The log shows no damage of yours in this fight.';
  if (T > 0) A.phases = readPhases(L, review);

  // Life Taps beyond what was needed: mana left at the end, or lost because the bar was full; only beyond the sim's own number
  const taps = L.count('lifeTap') ? L.done.filter(c => c.key === 'lifeTap' && c.t >= 0).length : 0, excess = sim ? Math.max(0, Math.floor(taps - num(sim.lifeTaps) * L.scale)) : taps;
  const over = arr(A.mana && A.mana.taps).filter(t => t.over).length;
  L.spare = sim && A.mana && A.mana.endMana !== null && num(sim.manaPerTap) > 0 && T >= SHORT ? Math.max(0, Math.min(excess, Math.floor(A.mana.endMana / sim.manaPerTap))) : 0;
  L.overTaps = Math.min(over, Math.max(0, excess - L.spare));
  L.wasted = Math.min(taps, L.spare + L.overTaps);
  if (sim && L.wasted <= 1 && L.wasted < 0.15 * taps) L.wasted = 0;                // one more than the sim's average is no mistake

  const map = tally(L);
  A.spells = readSpells(L, review, map, ev);
  A.luck = review ? readLuck(L, review, map) : null;
  if (!A.luck) why.luck = !sim ? NO_SIM : !review ? 'The sim\'s hit and crit chances are not there yet.' : 'There are too few hits to compare.';
  A.split = readSplit(L, review, why, ev);
  A.scores = readScores(L, A, ev);
  if (why.dots) A.dots = null;
  A.focus = readFocus(L, A, ev);
  A.good = readGood(L, Object.assign({}, A, { dots: arr(A.dots) }), ev);

  if (T > 0 && !L.execute.known && L.execute.from !== null && T >= SHORT) notes.push('The boss\'s health is not in the log: the last 35% of the time stand for the part below 35% health.');
  if (record.kill === false && L.execute.from === null && T >= SHORT) notes.push('The log does not show the boss below 35% health.');
  A.costNote = readCostNote(A, ev);
  // how much of a clear difference the time rows explain (they do not overlap: idle, stopped, dead and the demon's own time)
  if (A.split && A.split.playClear && A.split.play > 0 && ev.judged) {
    const plain = arr(ev.costs).filter(c => ['idle', 'stopped', 'dead', 'demon'].indexOf(c.id) >= 0), x = sum(plain, c => c.dps);
    if (x >= 1) notes.push('Of the ' + whole(A.split.play) + ' DPS the sim\'s casts do more than yours, ' + (x >= 0.9 * A.split.play ? 'the time lost (not casting, stopped casts, dead, the demon standing still) explains about all.' : 'the time lost (not casting, stopped casts, dead, the demon standing still) explains about ' + whole(x) + '.'));
  }
  if (sim && ev.judged && L.total > 0 && L.bossDmg < 0.95 * L.total) notes.push(pct(1 - L.bossDmg / L.total) + ' of your damage was on adds: the sim has none, so compare with care' + (isNum(ev.bossPct) ? ' (on the boss alone: ' + Math.round(ev.bossPct) + '% of the sim).' : '.'));
  if (T > 0 && T - L.alive > 0.5) notes.push('The time you were dead counts for survival only.');
  // internal extras do not leave this file
  if (A.waits) delete A.waits.list;
  if (A.mana) { delete A.mana.dryAt; delete A.mana.endMana; }
  return clean(A);
}

// What stands under the costs: "what is left is luck" only when nothing speaks against it.
function readCostNote(A, ev) {
  const text = String(obj(ev).costNote || ''), sp = A.split;
  if (!/^What is left is luck/.test(text)) return text;
  if (A.focus.length) return 'None of the usual costs. The points to work on are above.';
  if (!sp || (sp.play <= 0 && !sp.reasons.length) || (sp.playSd !== null && Math.abs(sp.play) <= 2 * sp.playSd)) return text;
  if (sp.reasons.length) return 'No single mistake stands out. What is left is not only luck: ' + sp.reasons[0];
  return 'No single mistake stands out, but the sim\'s casts do about ' + whole(sp.play) + ' DPS more than yours: look at what you cast and when.';
}

// ---------------------------------------------------------------------------------------------------------------------
// the review as text for a chat
// ---------------------------------------------------------------------------------------------------------------------
// Nothing of the log may ping somebody, become a link or change how the message looks.
function chat(v, n) { return cut(plainName(v).replace(/[@`*_~|<>[\]\\#]/g, '').replace(/:\/\//g, ' ').replace(/\s+/g, ' ').trim(), n || 40); }
export function reviewText(A, ev, record) {
  A = obj(A); ev = obj(ev); record = obj(record);
  const lines = [], T = num(record.dur), who = chat(obj(record.player).name), boss = chat(record.name) || 'Fight';
  lines.push((who ? who + ', ' : '') + boss + (record.kill === true ? ' (kill, ' : record.kill === false ? ' (wipe, ' : ' (') + clock(T) + ')');
  const adds = num(ev.simDps) > 0 && isNum(ev.bossPct) && num(ev.adds) >= 0.05;
  lines.push(whole(ev.dps) + ' DPS' + (num(ev.simDps) > 0 ? ', ' + Math.round(num(ev.pct)) + '% of the sim (' + whole(ev.simDps) + (ev.gearNote ? ', its usual gear' : '') + ')' + (adds ? ' with adds; on the boss alone ' + whole(ev.bossDps) + ' DPS, ' + Math.round(ev.bossPct) + '%' : '') : '') + (isNum(ev.better) ? ', better than ' + Math.round(ev.better) + '% of its fights' + (ev.betterOf === 'boss' ? ' (boss alone)' : '') : ''));
  const sc = arr(A.scores).filter(s => s && isNum(s.score));
  if (sc.length) lines.push('Scores: ' + sc.map(s => s.title + ' ' + s.score).join(', '));
  if (A.split) lines.push(cut(String(A.split.text).replace(/\n/g, ' '), 560) + (arr(A.split.reasons).length ? ' ' + chatText(A.split.reasons[0], 160) : ''));
  const f = arr(A.focus);
  if (f.length) {
    lines.push('', 'What to work on first:');
    f.slice(0, 4).forEach((x, i) => lines.push((i + 1) + '. ' + chat(x.title, 70) + (isNum(x.dps) ? ' (about ' + whole(x.dps) + ' DPS)' : '') + ': ' + chatText(x.detail, 170)));
  } else if (ev.judged) lines.push('', 'Nothing stands out to work on.');
  const g = arr(A.good);
  if (g.length) { lines.push('', 'Went well:'); g.slice(0, 3).forEach(x => lines.push('- ' + chatText(x, 130))); }
  if (f.some(x => isNum(x.dps))) lines.push('', 'DPS numbers are estimates.');
  let text = lines.join('\n');
  while (text.length > 1490 && lines.length > 4) { lines.pop(); text = lines.join('\n'); }
  return cut(text, 1490).trim();
}
function chatText(v, n) { return cut(String(v).replace(/[@`*_~|<>[\]\\#]/g, '').replace(/:\/\//g, ' ').replace(/\s+/g, ' ').trim(), n); }

// ---------------------------------------------------------------------------------------------------------------------
// all fights of a report
// ---------------------------------------------------------------------------------------------------------------------
export function raidReview(list, SPELLS) {
  const fights = arr(list).filter(x => x && x.record).slice(0, 60).map(x => {
    const ev = x.ev || evaluate(x.record, x.sim || null, SPELLS || LIST);
    return { r: x.record, sim: x.sim || null, ev, A: x.A || analyze({ record: x.record, sim: x.sim || null, review: x.review || null, ev }, SPELLS) };
  });
  const order = fights.map((f, i) => ({ f, i })).sort((a, b) => num(a.f.r.start) - num(b.f.r.start) || a.i - b.i).map(x => x.f);
  const uid = f => String(f.r.uid === undefined || f.r.uid === null ? '' : f.r.uid).slice(0, 20);
  const cols = order.map(f => ({ uid: uid(f), name: plainName(f.r.name, 'Fight'), kill: f.r.kill === undefined || f.r.kill === null ? null : !!f.r.kill }));
  // the problems: evaluate's costs, and what the review adds to them
  const seen = new Map();
  order.forEach((f, i) => {
    const here = new Map();
    arr(f.A.focus).forEach(x => { if (isNum(x.dps)) here.set(x.id, { dps: x.dps, title: x.title }); });
    arr(f.ev.costs).forEach(c => { if (c && isNum(c.dps) && !here.has(c.id)) here.set(c.id, { dps: c.dps, title: titleOf(c) }); });
    here.forEach((v, id) => { if (!seen.has(id)) seen.set(id, { id, title: v.title, cells: new Map() }); seen.get(id).cells.set(i, v.dps); });
  });
  const judged = order.map(f => !!f.ev.judged);
  const rows = Array.from(seen.values()).map(s => ({ s, sum: sum(Array.from(s.cells.values())) })).sort((a, b) => b.sum - a.sum || (a.s.id < b.s.id ? -1 : 1)).slice(0, 12).map(x => x.s);
  const matrix = { rows: rows.map(s => ({ id: s.id, title: s.title })), cols, cells: rows.map(s => order.map((f, i) => (judged[i] ? (s.cells.has(i) ? round(s.cells.get(i)) : 0) : null))) };
  // what to work on over the raid: what it cost per fight judged, weighted by length
  const time = sum(order.filter((f, i) => judged[i]), f => f.r.dur), n = judged.filter(Boolean).length;
  const focus = rows.map(s => {
    const at = Array.from(s.cells.keys()).filter(i => judged[i]), worst = at.slice().sort((a, b) => s.cells.get(b) - s.cells.get(a))[0];
    const avg = time > 0 ? sum(at, i => s.cells.get(i) * num(order[i].r.dur)) / time : 0;
    return { id: s.id, title: s.title, dps: round(avg), count: at.length, uids: at.map(i => cols[i].uid),
      detail: at.length ? cut('In ' + (at.length === n ? (n === 1 ? 'the one fight' : 'all ' + n + ' fights') : at.length + ' of ' + n + ' fights') + '; about ' + whole(avg) + ' DPS on average, the most on ' + cols[worst].name + ' (' + whole(s.cells.get(worst)) + ').', 220) : '' };
  }).filter(f => f.count && f.dps > 0).sort((a, b) => b.dps - a.dps || (a.id < b.id ? -1 : 1)).slice(0, 5);
  // scores over the raid
  const ids = [];
  order.forEach(f => arr(f.A.scores).forEach(s => { if (!ids.some(x => x.id === s.id)) ids.push({ id: s.id, title: s.title }); }));
  const scores = ids.map(({ id, title }) => {
    const list = order.map((f, i) => ({ uid: cols[i].uid, score: (arr(f.A.scores).find(s => s.id === id) || {}).score })).map(x => ({ uid: x.uid, score: isNum(x.score) ? x.score : null }));
    let w = 0, s = 0;
    list.forEach((x, i) => { if (x.score !== null) { w += num(order[i].r.dur); s += x.score * num(order[i].r.dur); } });
    return { id, title, score: w > 0 ? Math.round(s / w) : null, list };
  });
  // best and worst: next to the sim, without one by the average of the scores
  const rank = f => { if (f.ev.judged && isNum(f.ev.pct)) return f.ev.pct; return null; };
  const alone = f => { const l = arr(f.A.scores).map(s => s.score).filter(isNum); return num(f.r.dur) >= SHORT && l.length ? sum(l) / l.length : null; };
  const bySim = order.some(f => rank(f) !== null), value = bySim ? rank : alone;
  const pick = i => ({ uid: cols[i].uid, name: cols[i].name, pct: bySim ? round(value(order[i])) : null, score: bySim ? null : Math.round(value(order[i])), dps: round(num(order[i].ev.dps)) });
  const usable = order.map((f, i) => i).filter(i => value(order[i]) !== null);
  const sorted = usable.slice().sort((a, b) => value(order[b]) - value(order[a]));
  // from the first kills to the last: only when it is more than the kills vary among themselves
  let trend = null;
  const kills = usable.filter(i => order[i].r.kill === true);
  if (kills.length >= 6) {
    const half = Math.floor(kills.length / 2), a = kills.slice(0, half).map(i => value(order[i])), b = kills.slice(-half).map(i => value(order[i])), mean = l => sum(l) / l.length;
    // the error of a half's average: the spread of its fights, at the least what luck does in one fight
    const luckOf = i => { const x = obj(order[i].sim); return bySim && num(x.dps) > 0 && num(x.sd) > 0 ? 100 * x.sd / x.dps : 2; };
    const least = mean(kills.map(luckOf)), err = l => { const m = mean(l), v = l.length > 1 ? sum(l, x => (x - m) * (x - m)) / (l.length - 1) : 0; return Math.max(v, least * least) / l.length; };
    const first = mean(a), last = mean(b), d = last - first, se = Math.sqrt(err(a) + err(b));
    if (Math.abs(d) > 2 * se && Math.abs(d) >= 2) {
      const what = bySim ? '% of the sim' : ' points';
      trend = { first: round(first), last: round(last), change: round(d), err: round(se), text: (d > 0 ? 'You got better over the evening: from ' : 'You got worse over the evening: from ') + Math.round(first) + what + ' to ' + Math.round(last) + what + ' (' + kills.length + ' kills; more than luck usually makes).' };
    }
  }
  return clean({ matrix, focus, scores, best: sorted.length ? pick(sorted[0]) : null, worst: sorted.length > 1 ? pick(sorted[sorted.length - 1]) : null, trend, fights: order.length });
}
function titleOf(c) {
  const id = String(c.id), T = { idle: 'Keep casting', 'channel:wrack': 'Let Wrack run longer', opener: 'Begin sooner after the pull', coeTwice: 'Agree who keeps Curse of the Elements up', amplify: 'Amplify Curse before the Bane', dead: 'Stay alive', stopped: 'Finish your casts', coe: 'Keep Curse of the Elements up', taps: 'Fewer Life Taps', demon: 'Keep your demon attacking', noDemon: 'Bring a demon', 'dot:bane': 'Keep a Bane up' };
  return own(T, id) || cut(plainName(c.title, 'Other'), 60);
}
