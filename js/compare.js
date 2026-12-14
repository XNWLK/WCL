// Two fights next to each other: another Warlock in the same fight, the same boss again, or a fight of another report.
// Pure: compare(a, b, SPELLS) with a, b = { record, sim, ev, A } (ev and A are worked out when missing).
// Swapping a and b gives the same answer with the sides swapped. Values are ready to show (a, b) and as numbers (av, bv;
// null when not known). better: 'a', 'b' or null: better only beyond the error, which is twice the luck of the two fights
// where the sim tells it (its spread, sim.sd, or the spread of the own casts' replay), else a fixed margin (hint says which).
import { evaluate } from './evaluate.js';
import { analyze, plainName } from './analyze.js';
import { SPELLS as LIST } from './spells.js';

const MAX_SPELLS = 24, MAX_DOTS = 10, MAX_OPENER = 24;

function num(v, or) { return typeof v === 'number' && isFinite(v) ? v : (or === undefined ? 0 : or); }
function isNum(v) { return typeof v === 'number' && isFinite(v); }
function arr(v) { return Array.isArray(v) ? v : []; }
function obj(v) { return v && typeof v === 'object' ? v : {}; }
function whole(n) { return Math.round(num(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function one(n) { return (Math.round(num(n) * 10) / 10).toFixed(1); }
function pct(x) { return Math.round(100 * num(x)) + '%'; }
function clock(s) { s = Math.round(num(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
function listed(names) { return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]; }
function clean(v) {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  if (v === undefined) return null;
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = clean(v[k]); return o; }
  return v;
}

function side(x, SPELLS) {
  x = obj(x);
  const record = obj(x.record), sim = x.sim && num(x.sim.dps) > 0 && num(x.sim.dur) > 0 ? x.sim : null;
  const ev = x.ev && typeof x.ev === 'object' ? x.ev : evaluate(record, sim, SPELLS);
  const A = x.A && typeof x.A === 'object' ? x.A : analyze({ record, sim, review: x.review || null, ev }, SPELLS);
  const t = obj(record.totals), total = num(t.damage), score = id => { const s = arr(A.scores).find(y => y.id === id); return s && isNum(s.score) ? s.score : null; };
  const auras = obj(record.auras), known = auras.known === true;
  return {
    record, sim, ev, A, score, dur: num(record.dur), noCasts: record.noCasts === true,
    who: plainName(obj(record.player).name, 'Unknown'), boss: plainName(record.name, 'Fight'),
    adds: total > 0 && isNum(t.boss) ? Math.max(0, Math.min(1, 1 - t.boss / total)) : null,
    bossDps: isNum(t.boss) && num(record.dur) > 0 ? t.boss / record.dur : null,
    buffs: known ? arr(auras.list).filter(a => a && num(a.share) >= 0.5).map(a => ({ id: a.id, name: plainName(a.name) })).filter(a => a.name) : null,
  };
}
// The same player or the same fight need no name each: what tells the two apart.
function labels(a, b) {
  const player = a.who !== b.who, boss = a.boss !== b.boss;
  const of = (x, n) => (player && boss ? x.who + ', ' + x.boss : player ? x.who : boss ? x.boss : x.boss + ' (' + clock(x.dur) + ')');
  let l = { a: of(a), b: of(b) };
  if (l.a === l.b) l = { a: l.a + ', first', b: l.b + ', second' };
  return l;
}

// Twice the luck of one fight on both sides together; of(side) is its standard deviation or null, else a fixed share of v.
function margin(a, b, of, fixed) { const x = of(a), y = of(b); return x !== null && y !== null ? 2 * Math.sqrt(x * x + y * y) : fixed; }
const sdOf = s => (s.sim && num(s.sim.sd) > 0 ? s.sim.sd : null);
const sdPct = s => (sdOf(s) !== null ? 100 * sdOf(s) / s.sim.dps : null);
const playSd = s => (s.A.split && num(s.A.split.playSd) > 0 ? s.A.split.playSd : null);
// Fights of different length: counts are shown per minute.
function perMinute(a, b) { return a.dur > 0 && b.dur > 0 && Math.max(a.dur, b.dur) / Math.min(a.dur, b.dur) >= 1.05; }

function readRows(a, b) {
  const rows = [], each = perMinute(a, b), n = (v, s) => (isNum(v) ? (each ? 60 * v / s.dur : v) : null), shown = v => (each ? one(v) : String(v)), said = label => label + (each ? ' a minute' : '');
  // o.up: more is better (true), less is better (false), neither (undefined); o.by: the smallest difference that counts
  const add = (id, label, x, y, show, o) => {
    x = isNum(x) ? x : null; y = isNum(y) ? y : null;
    if (x === null && y === null) return;
    let better = null;
    if (o && o.up !== undefined && x !== null && y !== null && Math.abs(x - y) >= (o.by || 0) && x !== y) better = (x > y) === o.up ? 'a' : 'b';
    rows.push({ id, label, a: x === null ? '-' : show(x), b: y === null ? '-' : show(y), av: x, bv: y, better });
  };
  const both = f => [f(a), f(b)], row = (id, label, f, show, o) => { const [x, y] = both(f); add(id, label, x, y, show, o); };
  const top = Math.max(num(a.ev.dps), num(b.ev.dps));
  const byDps = margin(a, b, sdOf, 0.05 * top), byPct = margin(a, b, sdPct, 5);
  row('dps', 'DPS, pet included', s => s.ev.dps, one, { up: true, by: byDps });
  if ([a, b].some(s => num(s.adds) > 0.05)) row('bossDps', 'DPS on the boss alone', s => s.bossDps, one, { up: true, by: byDps });
  const adds = [a, b].some(s => num(s.adds) > 0.05);
  row('pct', adds ? 'Share of the sim, adds counted' : 'Share of the sim', s => s.ev.pct, v => Math.round(v) + '%', { up: true, by: byPct });
  // the sim plays one target: with adds, the damage on the boss(es) alone is the fair comparison
  if (adds) row('bossPct', 'Share of the sim, boss alone', s => s.ev.bossPct, v => Math.round(v) + '%', { up: true, by: byPct });
  row('replay', 'Your casts with average luck (estimate)', s => s.A.split && s.A.split.replay, v => whole(v) + ' DPS', { up: true, by: margin(a, b, playSd, 0.05 * top) });
  row('dur', 'Length', s => (s.dur > 0 ? s.dur : null), clock);
  row('activity', 'Activity score', s => s.score('activity'), String, { up: true, by: 5 });
  row('idle', 'Time not casting', s => (s.noCasts || !isNum(s.A.active) ? null : 1 - s.A.active), pct, { up: false, by: 0.02 });
  row('waits', 'Usual wait between casts', s => s.A.waits && s.A.waits.median, v => (Math.round(v * 100) / 100).toFixed(2) + ' s', { up: false, by: 0.05 });
  row('cpm', 'Casts a minute', s => (s.noCasts || !(s.dur > 0) ? null : 60 * arr(s.record.casts).filter(c => c && c.status !== 'stopped' && !c.cut && c.key && !c.offGcd && c.t >= 0).length / s.dur), one);
  row('stopped', said('Casts stopped'), s => (Array.isArray(s.A.stopped) ? n(s.A.stopped.length, s) : null), shown, { up: false, by: each ? 0.5 : 2 });
  row('dots', 'DoT score', s => s.score('dots'), String, { up: true, by: 5 });
  row('early', said('Ticks lost to early recasts'), s => (Array.isArray(s.A.dots) && !s.noCasts ? n(arr(s.A.dots).reduce((x, d) => x + num(d.lostTicks), 0), s) : null), shown, { up: false, by: each ? 1 : 2 });
  row('cooldowns', 'Cooldown score', s => s.score('cooldowns'), String, { up: true, by: 5 });
  row('taps', said('Life Taps'), s => (s.noCasts ? null : n(arr(s.record.casts).filter(c => c && c.key === 'lifeTap' && c.status !== 'stopped' && c.t >= 0).length, s)), shown);
  row('mana', 'Mana left at the end', s => s.A.mana && s.A.mana.end, v => Math.round(v) + '%');
  if ([a, b].some(s => s.A.demon && s.A.demon.damage > 0)) {
    row('demon', 'Damage of the demon a second', s => (s.A.demon && s.dur > 0 ? s.A.demon.damage / s.dur : null), one);
    row('demonActive', 'Demon attacking', s => s.A.demon && s.A.demon.active, pct, { up: true, by: 0.03 });
  }
  row('crit', 'Crit luck (estimate)', s => s.A.luck && s.A.luck.dps, v => (v >= 0 ? '+' : '') + one(v) + ' DPS');
  row('dead', 'Time dead', s => (Array.isArray(s.record.deaths) && s.dur > 0 && s.score('survival') !== null ? Math.max(0, 1 - s.score('survival') / 100) : null), pct, { up: false, by: 0.01 });
  return rows;
}

function readDots(a, b) {
  const each = perMinute(a, b), lost = (v, s) => (isNum(v) && each ? Math.round(600 * v / s.dur) / 10 : v);
  const da = arr(a.A.dots), db = arr(b.A.dots), keys = [];
  da.concat(db).forEach(d => { if (d && keys.indexOf(d.key) < 0) keys.push(d.key); });
  return keys.map(k => {
    const x = da.find(d => d.key === k), y = db.find(d => d.key === k), of = (d, s) => (Array.isArray(s.A.dots) ? { uptime: d ? d.uptime : 0, early: d ? d.lostTicks : s.noCasts ? null : 0, resists: d ? d.resists : 0 } : { uptime: null, early: null, resists: null });
    const p = of(x, a), q = of(y, b), bane = k === 'baneOfAgony' || k === 'baneOfDoom';
    const better = p.uptime === null || q.uptime === null || bane || Math.abs(p.uptime - q.uptime) < 0.03 ? null : p.uptime > q.uptime ? 'a' : 'b';
    return { key: k, name: (x || y).name, a: p.uptime, b: q.uptime, aEarly: lost(p.early, a), bEarly: lost(q.early, b), aResists: p.resists, bResists: q.resists, better };
  }).sort((x, y) => Math.max(num(y.a), num(y.b)) - Math.max(num(x.a), num(x.b)) || (x.key < y.key ? -1 : 1)).slice(0, MAX_DOTS);
}

function readSpells(a, b) {
  const of = s => { const m = new Map(); arr(s.A.spells).forEach(x => m.set(/^other:/.test(x.key) ? x.name : x.key, x)); return m; };
  const ma = of(a), mb = of(b), keys = Array.from(new Set(Array.from(ma.keys()).concat(Array.from(mb.keys()))));
  return keys.map(k => {
    const x = ma.get(k), y = mb.get(k), dps = (r, s) => (r && s.dur > 0 ? r.dmg / s.dur : 0), p = dps(x, a), q = dps(y, b);
    const casts = (r, s) => (s.noCasts ? null : r ? r.casts : (x || y).casts === null ? null : 0), perMin = (n, s) => (n === null || !(s.dur > 0) ? null : 60 * n / s.dur);
    const ca = casts(x, a), cb = casts(y, b);
    return { key: (x || y).key, name: (x || y).name, aCasts: ca, bCasts: cb, aPerMinute: perMin(ca, a), bPerMinute: perMin(cb, b), aDps: p, bDps: q,
      aShare: x ? x.share : 0, bShare: y ? y.share : 0, aHit: x ? x.avgHit : null, bHit: y ? y.avgHit : null, aTick: x ? x.avgTick : null, bTick: y ? y.avgTick : null, aCrit: x ? x.critPct : null, bCrit: y ? y.critPct : null };
  }).sort((x, y) => Math.max(y.aDps, y.bDps) - Math.max(x.aDps, x.bDps) || (x.name < y.name ? -1 : x.name > y.name ? 1 : x.key < y.key ? -1 : 1)).slice(0, MAX_SPELLS);
}

function readOpener(a, b) {
  const of = s => (s.A.opener && Array.isArray(s.A.opener.you) ? s.A.opener.you.slice(0, MAX_OPENER) : null);
  const x = of(a), y = of(b);
  let same = null;
  if (x && y) {
    const p = x.filter(c => c.status !== 'stopped'), q = y.filter(c => c.status !== 'stopped');
    same = 0;
    while (same < p.length && same < q.length && (p[same].key || p[same].name) === (q[same].key || q[same].name)) same++;
  }
  return { a: x, b: y, same };
}

function readCurve(a, b) {
  const x = a.A.curve, y = b.A.curve;
  if (!x || !y) return null;
  const step = Math.max(num(x.step, 1), num(y.step, 1)), thin = c => arr(c.you).filter((v, i) => i % Math.max(1, Math.round(step / num(c.step, 1))) === 0);
  return { step, a: thin(x), b: thin(y) };
}

// What makes the two hard to compare.
function caveats(a, b) {
  const out = [], add = t => out.push(t), name = labels(a, b);
  if (String(a.record.game) !== String(b.record.game)) add('They are from different versions of the game: spells and talents differ.');
  if (a.boss !== b.boss) add('Two different bosses.');
  const ratio = Math.max(a.dur, b.dur) / Math.max(1, Math.min(a.dur, b.dur));
  if (a.dur > 0 && b.dur > 0 && ratio >= 1.15) add('The fights were ' + clock(Math.min(a.dur, b.dur)) + ' and ' + clock(Math.max(a.dur, b.dur)) + ' long: cooldowns and buffs weigh more in the short one.');
  if (a.record.kill === false && b.record.kill === false) add('Both are wipes.');
  else if (a.record.kill === false || b.record.kill === false) add((a.record.kill === false ? name.a : name.b) + ' is a wipe.');
  const build = s => (s.sim && typeof s.sim.buildName === 'string' ? plainName(s.sim.buildName) : '');
  if (build(a) && build(b) && build(a) !== build(b)) add('Different builds: ' + name.a + ' ' + build(a) + ', ' + name.b + ' ' + build(b) + '.');
  else if ((!build(a) || !build(b)) && !a.sim !== !b.sim) add('Only one of them has a comparison with the sim.');
  if (a.buffs && b.buffs) {
    const ids = l => new Set(l.map(x => x.name)), ia = ids(a.buffs), ib = ids(b.buffs), only = (l, o) => Array.from(new Set(l.map(x => x.name))).filter(n => !o.has(n)).sort();
    const pa = only(a.buffs, ib), pb = only(b.buffs, ia), show = l => l.slice(0, 4).join(', ') + (l.length > 4 ? ' and ' + (l.length - 4) + ' more' : '');
    if (pa.length + pb.length >= 2) add('Different buffs.' + (pa.length ? ' Only ' + name.a + ': ' + show(pa) + '.' : '') + (pb.length ? ' Only ' + name.b + ': ' + show(pb) + '.' : ''));
  } else if (a.buffs || b.buffs) add('The buffs of only one of them are in the log.');
  if (a.adds !== null && b.adds !== null && Math.abs(a.adds - b.adds) > 0.1) add('Damage on adds: ' + name.a + ' ' + pct(a.adds) + ', ' + name.b + ' ' + pct(b.adds) + '.');
  if (num(a.record.size) > 0 && num(b.record.size) > 0 && a.record.size !== b.record.size) add('Groups of ' + Math.min(a.record.size, b.record.size) + ' and ' + Math.max(a.record.size, b.record.size) + ' players.');
  if (a.noCasts || b.noCasts) add(a.noCasts && b.noCasts ? 'Neither log has casts.' : 'The log of ' + (a.noCasts ? name.a : name.b) + ' has no casts.');
  const gear = s => num(s.sim && s.sim.gear && s.sim.gear.sp);
  if (gear(a) > 0 && gear(b) > 0 && Math.abs(gear(a) - gear(b)) >= 40) add('Different gear: ' + whole(gear(a)) + ' and ' + whole(gear(b)) + ' spell power.');
  return out.slice(0, 8).map(t => (t.length > 260 ? t.slice(0, 257) + '...' : t));
}

// Two or three sentences: who was ahead, and why.
function say(a, b, rows, dots, spells, name) {
  const real = rows.find(r => r.id === 'dps');
  const x = num(a.ev.dps), y = num(b.ev.dps);
  if (!(x > 0) || !(y > 0)) return 'One of the two did no damage, so there is nothing to compare.';
  const ahead = x >= y ? { s: a, o: b, n: name.a, m: name.b, k: 'a' } : { s: b, o: a, n: name.b, m: name.a, k: 'b' };
  const diff = Math.abs(x - y), lines = [];
  if (diff < 0.01 * Math.max(x, y)) lines.push('Both did about the same: ' + whole(Math.max(x, y)) + ' DPS.');
  else lines.push(ahead.n + ' did ' + whole(diff) + ' DPS more (' + whole(ahead.s.ev.dps) + ' against ' + whole(ahead.o.ev.dps) + ')' + (real && real.better ? '.' : ', but luck alone can make that much over fights of this length.'));
  if (diff >= 0.01 * Math.max(x, y)) {
    const up = spells.map(s => ({ name: s.name, d: (s.aDps - s.bDps) * (ahead.k === 'a' ? 1 : -1) })).filter(s => s.d > 0.1 * diff).sort((p, q) => q.d - p.d || (p.name < q.name ? -1 : 1)).slice(0, 3);
    if (up.length) lines.push('Most of it: ' + listed(up.map(s => s.name + ' (' + whole(s.d) + ')')) + '.');
    const why = rows.filter(r => r.better === ahead.k && ['activity', 'dots', 'cooldowns', 'stopped', 'demonActive', 'dead', 'waits'].indexOf(r.id) >= 0).slice(0, 3);
    if (why.length) lines.push('Better there: ' + listed(why.map(r => r.label.toLowerCase().replace(/^dot/, 'DoT') + ' (' + (ahead.k === 'a' ? r.a + ' against ' + r.b : r.b + ' against ' + r.a) + ')')) + '.');
    const p = rows.find(r => r.id === 'bossPct') || rows.find(r => r.id === 'pct');
    if (p && p.better && p.better !== ahead.k) lines.push('Next to the sim, which knows gear and buffs, ' + ahead.m + ' did better, by more than luck usually makes.');
  }
  return lines.join(' ').slice(0, 600);
}

export function compare(a, b, SPELLS) {
  SPELLS = SPELLS && typeof SPELLS === 'object' ? SPELLS : LIST;
  a = side(a, SPELLS); b = side(b, SPELLS);
  const names = labels(a, b), rows = readRows(a, b), dots = readDots(a, b), spells = readSpells(a, b), notes = caveats(a, b);
  const sd = sdOf(a) !== null && sdOf(b) !== null, hint = 'Bold: better by more than ' + (sd ? 'luck usually makes (twice the spread of the sim\'s fights)' : '5% of the DPS (a fixed margin: how much luck makes is not known here)') + '; scores by 5 points, DoTs by 3% of the fight.' + (perMinute(a, b) ? ' The fights differ in length, so counts are per minute.' : '');
  return clean({ hint, perMinute: perMinute(a, b), names, rows, dots, spells, opener: readOpener(a, b), curve: readCurve(a, b), caveats: notes, text: say(a, b, rows, dots, spells, names) });
}
