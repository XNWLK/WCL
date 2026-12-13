// The raid log code for XNRT (js/xnrt.js): a made-up raid report goes through the fake Warcraft Logs, the page's loader and
// the converter; the code is then read by XNRT's own Lua (fengari) - its serializer, and its real import in XNRT's stand-in
// world (XNRT/tools/test.js, scenes "wcl"). Also: names, and the size of a code for a 20-player night.
//   node tools/check-xnrt.mjs            all checks
//   node tools/check-xnrt.mjs --fixture  also writes the code into XNRT/tools/fixtures/wcl-raid.txt (XNRT's test scenes use it)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeAnswer } from '../mock/answer.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '..');
const XNRT = path.resolve(ROOT, '..', 'XNRT');
const FENGARI = 'C:/Claude/warlock-sim-addon/tools/node_modules/fengari';
const js = (f) => import(pathToFileURL(path.join(ROOT, 'js', f)).href);
const { makeApi } = await js('api.js');
const { parseLink } = await js('links.js');
const { loadReport } = await js('report.js');
const X = await js('xnrt.js');

let bad = 0, done = 0;
function step(title, fn) {
  try { const say = fn(); done++; console.log('ok   ' + title + (say ? ': ' + say : '')); } catch (e) { bad++; console.log('FAIL ' + title + ': ' + (e && e.message || e)); }
}
async function stepAsync(title, fn) {
  try { const say = await fn(); done++; console.log('ok   ' + title + (say ? ': ' + say : '')); } catch (e) { bad++; console.log('FAIL ' + title + ': ' + (e && e.stack || e)); }
}
function eq(got, want, what) { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(what + ': got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want)); }
function assert(c, what) { if (!c) throw new Error(what); }

// ---------- names ----------
step('names: every spelling becomes "First Last"', () => {
  const cases = [
    [['Tyrant', 'Devilsaur-PvP-EU'], 'Tyrant Devilsaur'], [['Tyrant-Devilsaur', 'PvP-EU'], 'Tyrant Devilsaur'],
    [['Tyrant-Devilsaur-PvP-EU', null], 'Tyrant Devilsaur'], [['Tyrant Devilsaur', 'PvP-EU'], 'Tyrant Devilsaur'],
    [['Tyrant Devilsaur', null], 'Tyrant Devilsaur'], [['Tyrant', 'Devilsaur'], 'Tyrant Devilsaur'], [['Tyrant', 'Devilsaur-Normal-US'], 'Tyrant Devilsaur'],
    [['Tyrant', 'PvP-EU'], 'Tyrant'], [['Tyrant', null], 'Tyrant'], [['Tyrant', ''], 'Tyrant'], [['Mn-Mn-PvP-EU', null], 'Mn Mn'],
    [['Ïneffective', 'Holyshock-PvP-EU'], 'Ïneffective Holyshock'], [['Bob-Normal', null], 'Bob Normal'],
  ];
  for (const [[n, s], want] of cases) eq(X.xnrtName(n, s), want, n + ' / ' + s);
  eq(X.xnrtName('Tyrant', 'Stormreach', 'stormreach'), 'Tyrant', 'a realm is no surname');
  return cases.length + 1 + ' spellings';
});
step('names: a server most players share is a realm, not a surname', () => {
  const actors = new Map();
  ['Ann', 'Bob', 'Cid', 'Dee'].forEach((n, i) => actors.set(i + 1, { id: i + 1, name: n, server: 'Stormreach', type: 'Player', subType: 'Mage' }));
  actors.set(5, { id: 5, name: 'Eve', server: 'Vale-PvP-EU', type: 'Player', subType: 'Priest' });
  const { players, realm } = X.playersOf({ actors });
  eq(realm, 'stormreach', 'realm'); eq(players.get(1).name, 'Ann', 'first name only'); eq(players.get(5).name, 'Eve Vale', 'with surname');
  eq(players.get(5).c, 'PRIEST', 'class token');
});

// ---------- serializer = XNRT's X.Ser ----------
step('serializer: XNRT\'s number, string and table forms', () => {
  eq(X.serialize(5), 'n5;', 'integer'); eq(X.serialize(-3), 'n-3;', 'negative'); eq(X.serialize(1.5), 'n1.5;', 'decimal'); eq(X.serialize(0.1), 'n0.1;', 'decimal 0.1');
  eq(X.serialize('Ïa'), 's3:Ïa', 'length in bytes'); eq(X.serialize(true) + X.serialize(false), 'TF', 'booleans');
  eq(X.serialize(['a', 2]), 'tn1;s1:an2;n2;e', 'list keys 1..n'); eq(X.serialize({ k: { x: 1 } }), 'ts1:kts1:xn1;ee', 'nested');
  eq(X.b64(new TextEncoder().encode('Man')), 'TWFu', 'base64'); eq(X.b64(new TextEncoder().encode('Ma')), 'TWE=', 'base64 pad 1'); eq(X.b64(new TextEncoder().encode('M')), 'TQ==', 'base64 pad 2');
});

// ---------- a made-up raid ----------
// 7 players in four name spellings, a demon, a friendly NPC; trash, boss A wipe + kill, trash without Hex, boss B kill
// without Hex, boss C wipe + kill with Hex back.
const START = 1796000000000;
function raid() {
  const actors = [
    { id: 1, name: 'Amon', server: 'Raa-PvP-EU', type: 'Player', subType: 'Warlock' },
    { id: 2, name: 'Syphe-Ret', server: 'PvP-EU', type: 'Player', subType: 'Paladin' },
    { id: 3, name: 'Bear Spec', server: null, type: 'Player', subType: 'Druid' },
    { id: 4, name: 'Sesori', server: 'Sesori-PvP-EU', type: 'Player', subType: 'Priest' },
    { id: 5, name: 'Mn-Mn-PvP-EU', server: null, type: 'Player', subType: 'Mage' },
    { id: 6, name: 'Hex', server: 'Qt', type: 'Player', subType: 'Rogue' },
    { id: 7, name: 'Ïneffective', server: 'Holyshock-PvP-EU', type: 'Player', subType: 'Warrior' },
    { id: 8, name: 'Grimnak', server: null, type: 'Pet', subType: 'Pet', petOwner: 1, gameID: 417 },
    { id: 9, name: 'Guard Captain', server: null, type: 'NPC', subType: 'NPC', gameID: 5001 },
    { id: 20, name: 'Bandit Lord', type: 'NPC', subType: 'Boss', gameID: 9001 }, { id: 21, name: 'Old Shade', type: 'NPC', subType: 'Boss', gameID: 9002 },
    { id: 22, name: 'Twin Seer', type: 'NPC', subType: 'Boss', gameID: 9003 }, { id: 23, name: 'Raider', type: 'NPC', subType: 'NPC', gameID: 9000 },
    { id: -1, name: 'Environment', type: 'NPC', subType: 'NPC', gameID: 0 },
  ].map((a) => Object.assign({ gameID: null, icon: a.subType, petOwner: null, server: null }, a));
  const ALL = [1, 2, 3, 4, 5, 6, 7], NOHEX = [1, 2, 3, 4, 5, 7];
  const F = [
    [1, 'Raider', 0, null, 60, 120, ALL, 23], [2, 'Bandit Lord', 3337, false, 200, 260, ALL, 20], [3, 'Bandit Lord', 3337, true, 400, 520, ALL, 20],
    [4, 'Raider', 0, null, 600, 640, NOHEX, 23], [5, 'Old Shade', 3338, true, 700, 820, NOHEX, 21], [6, 'Twin Seer', 3341, false, 1000, 1030, ALL, 22],
    [7, 'Twin Seer', 3341, true, 1100, 1250, ALL, 22],
  ];
  const fights = F.map(([id, name, enc, kill, s, e, players, boss]) => ({ id, name, encounterID: enc, originalEncounterID: null, kill, startTime: s * 1000, endTime: e * 1000,
    size: 20, difficulty: enc ? 3 : null, bossPercentage: kill ? 0.01 : enc ? 40 : null, fightPercentage: null, inProgress: false, friendlyPlayers: players, enemyPlayers: [],
    enemyNPCs: [{ id: boss, gameID: 9000, instanceCount: 1, groupCount: 1, petOwner: null }], friendlyPets: players.includes(1) ? [{ id: 8, gameID: 417, instanceCount: 1, groupCount: 1, petOwner: 1 }] : [],
    friendlyNPCs: [], dungeonPulls: null }));
  const events = [], truth = {};
  const DPS = { 1: 400, 2: 150, 3: 60, 4: 40, 5: 500, 6: 450, 7: 300 }, HPS = { 2: 120, 3: 200, 4: 300 };
  for (const [id, , enc, , s, e, players, boss] of F) {
    const T = truth[id] = { d: {}, h: {}, t: {} };
    const add = (m, k, v) => { m[k] = (m[k] || 0) + v; };
    for (let t = s * 1000 + 500; t < e * 1000; t += 3000) {
      for (const p of players) {
        events.push({ timestamp: t, type: 'damage', sourceID: p, targetID: boss, abilityGameID: 100 + p, fight: id, hitType: 1, amount: DPS[p] * 3 }); add(T.d, p, DPS[p] * 3);
        if (HPS[p]) { events.push({ timestamp: t + 1, type: 'heal', sourceID: p, targetID: 3, abilityGameID: 200 + p, fight: id, amount: HPS[p] * 3 }); add(T.h, p, HPS[p] * 3); }
      }
      if (players.includes(1)) { events.push({ timestamp: t + 2, type: 'damage', sourceID: 8, targetID: boss, abilityGameID: 54053, fight: id, hitType: 1, amount: 90 }); add(T.d, 1, 90); }
      if (enc && (t - s * 1000) % 15000 === 500) {
        for (const p of players) {
          const absorbed = p === 3 ? 200 : 0;
          events.push({ timestamp: t + 3, type: 'damage', sourceID: boss, targetID: p, abilityGameID: 300, fight: id, hitType: 1, amount: 1000, absorbed }); add(T.t, p, 1000 + absorbed);
        }
        events.push({ timestamp: t + 4, type: 'damage', sourceID: boss, targetID: 9, abilityGameID: 300, fight: id, hitType: 1, amount: 5000 });   // the NPC: nobody's
      }
    }
  }
  const at = (fight, sec) => fights[fight - 1].startTime + Math.round(sec * 1000);
  events.push(
    { timestamp: at(1, 20), type: 'death', sourceID: 23, targetID: 6, fight: 1 },                     // trash: in no fight report
    { timestamp: at(2, 45), type: 'death', sourceID: 20, targetID: 4, fight: 2 },
    { timestamp: at(2, 30.4), type: 'death', sourceID: 20, targetID: 3, fight: 2 },
    { timestamp: at(6, 10.2), type: 'death', sourceID: 22, targetID: 5, fight: 6 },
    { timestamp: at(6, 20), type: 'death', sourceID: 22, targetID: 9, fight: 6 },                      // the NPC
    { timestamp: at(3, 12), type: 'interrupt', sourceID: 6, targetID: 20, abilityGameID: 1766, extraAbilityGameID: 4444, fight: 3 },
    { timestamp: at(3, 40), type: 'interrupt', sourceID: 6, targetID: 20, abilityGameID: 1766, extraAbilityGameID: 4444, fight: 3 },
    { timestamp: at(3, 50), type: 'interrupt', sourceID: 8, targetID: 20, abilityGameID: 19647, extraAbilityGameID: 4444, fight: 3 },  // the demon: its owner's
    { timestamp: at(7, 30), type: 'interrupt', sourceID: 5, targetID: 22, abilityGameID: 2139, extraAbilityGameID: 4445, fight: 7 },
    { timestamp: at(5, 33), type: 'dispel', sourceID: 4, targetID: 5, abilityGameID: 988, extraAbilityGameID: 5555, fight: 5 },
    { timestamp: at(5, 34), type: 'dispel', sourceID: 4, targetID: 7, abilityGameID: 988, extraAbilityGameID: 5555, fight: 5 },
  );
  events.sort((a, b) => a.timestamp - b.timestamp);
  const report = { code: 'XnrtRaid12345678', title: 'Made-up raid night', startTime: START, endTime: START + 1300000, visibility: 'public', zone: { id: 1047, name: 'Hyjal Summit' },
    archiveStatus: { isArchived: false, isAccessible: true, archiveDate: null }, fights,
    masterData: { logVersion: 22, gameVersion: 7, lang: 'en', actors, abilities: [{ gameID: 1, icon: '', name: 'Melee', type: '1' }] } };
  return { set: { game: 'forever', report, events }, truth };
}

const { set, truth } = raid();
const fetchFn = makeAnswer({ [set.report.code]: set });
const api = makeApi({ getToken: () => 'test', fetchFn, sleep: () => Promise.resolve() });
let made = null;
await stepAsync('a whole report: link -> report -> numbers -> log -> code', async () => {
  const rep = await loadReport(api, parseLink('https://forever.warcraftlogs.com/reports/' + set.report.code));
  const before = fetchFn.calls.length;
  const steps = [];
  const data = await X.loadXnrt(api, rep, (p) => steps.push(p.label));
  const asked = fetchFn.calls.length - before;
  eq(asked, X.requestsFor(rep), 'requests');
  eq(fetchFn.problems, [], 'requests the real API would refuse');
  made = X.makeXnrtCode(rep, data);
  made.rep = rep;
  return asked + ' requests (' + [...new Set(steps)].join(', ') + '), code ' + made.size + ' letters';
});

const N = { 1: 'Amon Raa', 2: 'Syphe Ret', 3: 'Bear Spec', 4: 'Sesori Sesori', 5: 'Mn Mn', 6: 'Hex Qt', 7: 'Ïneffective Holyshock' };
step('the log: head, bosses, tries', () => {
  const L = made.log, u = (ms) => Math.round((START + ms) / 1000);
  eq([L.by, L.wcl, L.zone, L.started, L.stopped, L.kills, L.team, L.loot], ['Warcraft Logs', 'XnrtRaid12345678', 'Hyjal Summit', START / 1000, (START + 1300000) / 1000, 3, undefined, []], 'head');
  eq(L.bosses.map((b) => [b.name, b.id, b.pulls, b.wipes, b.killed, b.dur, b.reps]),
    [['Bandit Lord', 3337, 2, 1, u(520000), 120, [1, 2]], ['Old Shade', 3338, 1, 0, u(820000), 120, [3]], ['Twin Seer', 3341, 2, 1, u(1250000), 150, [4, 5]]], 'bosses');
  eq(L.bosses[0].tries, [{ s: u(200000), e: u(260000) }, { s: u(400000), e: u(520000), k: true }], 'tries');
});
step('the fight reports: numbers per player = what the report holds', () => {
  const L = made.log, fightOf = [2, 3, 5, 6, 7];
  eq(L.reps.length, 5, 'one per boss attempt');
  L.reps.forEach((r, i) => {
    const t = truth[fightOf[i]];
    for (const [id, name] of Object.entries(N)) {
      const p = r.players[name];
      if (!set.report.fights[fightOf[i] - 1].friendlyPlayers.includes(Number(id))) { assert(!p, name + ' not in fight ' + fightOf[i]); continue; }
      assert(p, name + ' in fight ' + fightOf[i]);
      eq([p.d, p.h, p.dt], [t.d[id], t.h[id], t.t[id]], name + ' in ' + r.boss + ' #' + (i + 1));
    }
    assert(!r.players.Grimnak && !r.players['Guard Captain'], 'no demon, no NPC');
  });
  eq([L.reps[0].kill, L.reps[1].kill, L.reps[0].dur, L.reps[0].boss, L.reps[0].id], [false, true, 60, 'Bandit Lord', 3337], 'kill, length');
  eq(L.reps[0].first, { name: 'Bear Spec', t: 30 }, 'died first');
  eq([L.reps[0].players['Bear Spec'].x, L.reps[0].players['Bear Spec'].dt2, L.reps[0].players['Sesori Sesori'].dt2], [1, 30, 45], 'deaths');
  eq(L.reps[3].first, { name: 'Mn Mn', t: 10 }, 'wipe at Twin Seer');
  eq(L.reps[1].players['Hex Qt'].i, 2, 'interrupts'); eq(L.reps[1].players['Amon Raa'].i, 1, 'the demon\'s interrupt');
  eq(L.reps[4].players['Mn Mn'].i, 1, 'interrupt'); eq(L.reps[2].players['Sesori Sesori'].di, 2, 'dispels');
  assert(L.reps[1].first === undefined && L.reps[1].players['Hex Qt'].x === undefined, 'nobody died in the kill; the trash death is in no report');
  eq(L.reps[0].players['Amon Raa'].c, 'WARLOCK', 'class token');
});
step('attendance: minutes in stretches, kills present for', () => {
  const a = made.log.att, u = (s) => START / 1000 + s;
  eq(Object.keys(a).sort(), Object.values(N).sort(), 'everyone, by "First Last"');
  eq(a['Hex Qt'], { c: 'ROGUE', j: u(60), l: u(1250), m: 12, k: 2 }, 'Hex left after the first boss, back for the last');
  eq(a['Amon Raa'], { c: 'WARLOCK', j: u(60), l: u(1250), m: 20, k: 3 }, 'there all night');
  eq(made.notes.firstOnly, [], 'every name has a surname');
});

// ---------- XNRT's own Lua ----------
let fengari = null;
try { fengari = fs.existsSync(FENGARI) ? createRequire(import.meta.url)(FENGARI) : null; } catch { fengari = null; }
const serFile = path.join(XNRT, 'XNRT', 'Serialize.lua');
if (fengari && fs.existsSync(serFile)) {
  const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const run = (code, ...args) => {
    if (lauxlib.luaL_loadbuffer(L, to_luastring(code), null, to_luastring('=chunk')) !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
    for (const a of args) lua.lua_pushstring(L, to_luastring(a));
    if (lua.lua_pcall(L, args.length, 1, 0) !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
    const v = lua.lua_isnil(L, -1) ? null : to_jsstring(lua.lua_tolstring(L, -1)); lua.lua_pop(L, 1); return v;
  };
  run('XNRT = {} local f = assert(load(...)) f("XNRT", XNRT)', fs.readFileSync(serFile, 'utf8'));
  run(`function DUMP(v)
    local t = type(v)
    if t == "table" then
      local keys = {} for k in pairs(v) do keys[#keys + 1] = k end
      table.sort(keys, function(a, b) if type(a) ~= type(b) then return type(a) < type(b) end return a < b end)
      local out = {} for _, k in ipairs(keys) do out[#out + 1] = DUMP(k) .. "=" .. DUMP(v[k]) end
      return "{" .. table.concat(out, ",") .. "}"
    elseif t == "string" then return "s" .. #v .. ":" .. v
    elseif t == "number" then return string.format("%.10g", v)
    else return tostring(v) end
  end`);
  const dump = (v) => {                     // a key or a plain value, as DUMP writes it
    if (typeof v === 'string') return 's' + new TextEncoder().encode(v).length + ':' + v;
    if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(10)));
    return String(v);
  };
  step('XNRT\'s X.Deser reads what the page writes, value for value', () => {
    const values = [made.log, { a: 1.25, b: -7, c: 'Ïneffective Holyshock', d: [true, false, 'x', { y: [1, 2, 3] }], e: 0.25, f: 123456789 }, [], 'plain'];
    for (const v of values) {
      const got = run('local v, err = XNRT.Deser(...) if v == nil then error(err) end return DUMP(v)', X.serialize(v));
      eq(got, dumpLua(v), 'value');
    }
    return values.length + ' values, the whole log among them';
  });
  // lists are Lua tables with number keys: the JS dump sorts those numbers first
  function dumpLua(v) {
    if (Array.isArray(v)) {
      const parts = v.map((x, i) => [i + 1, x]).filter(([, x]) => x != null).map(([k, x]) => k + '=' + dumpLua(x));
      return '{' + parts.join(',') + '}';
    }
    if (v && typeof v === 'object') {
      return '{' + Object.keys(v).filter((k) => v[k] != null).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((k) => dump(k) + '=' + dumpLua(v[k])).join(',') + '}';
    }
    return dump(v);
  }
} else console.log('     XNRT or fengari not found: XNRT\'s serializer is not checked');

// ---------- XNRT's real import, in its stand-in world ----------
const testJs = path.join(XNRT, 'tools', 'test.js'), fixture = path.join(XNRT, 'tools', 'fixtures', 'wcl-raid.txt');
if (made && fs.existsSync(testJs) && fengari) {
  if (process.argv.includes('--fixture')) { fs.mkdirSync(path.dirname(fixture), { recursive: true }); fs.writeFileSync(fixture, made.code + '\n'); console.log('     wrote ' + fixture); }
  step('XNRT\'s test scenes have this code as their fixture', () => {
    assert(fs.existsSync(fixture), 'no fixture: run with --fixture');
    eq(fs.readFileSync(fixture, 'utf8').trim() === made.code, true, 'fixture is the code of today\'s converter (run with --fixture)');
  });
  const file = path.join(os.tmpdir(), 'xnrt-wcl-' + process.pid + '.txt');
  fs.writeFileSync(file, made.code);
  step('XNRT imports the code (X.ImportLogCode, History numbers, Raid tab) in its stand-in world', () => {
    const r = spawnSync(process.execPath, [testJs, 'wcl'], { encoding: 'utf8', env: Object.assign({}, process.env, { XNRT_WCL_CODE: file }), cwd: XNRT });
    const out = (r.stdout || '') + (r.stderr || '');
    const line = out.split('\n').find((l) => /checks passed/.test(l)) || out.trim().slice(-400);
    if (r.status !== 0) throw new Error(out.trim().split('\n').slice(0, 30).join(' | '));
    const n = Number((/(\d+) checks passed/.exec(line) || [])[1]);
    assert(n >= 20, 'too few checks ran: ' + line);
    return line.trim();
  });
  try { fs.unlinkSync(file); } catch { /* gone */ }
} else console.log('     XNRT\'s tools/test.js or fengari not found: the import is not checked');

// ---------- size of a real night ----------
step('size: 20 players, 21 boss attempts (a long raid night)', () => {
  const FIRST = ['Arvel', 'Brina', 'Corwin', 'Dalla', 'Eodric', 'Fenwyn', 'Garrick', 'Hesta', 'Ivor', 'Jessamy', 'Kellan', 'Lorna', 'Maddox', 'Nyssa', 'Oswin', 'Perrin', 'Quilla', 'Rowan', 'Sabeth', 'Tamsin'];
  const LAST = ['Ashby', 'Brightwater', 'Coldbrook', 'Dunmore', 'Emberly', 'Fairhollow', 'Greystone', 'Hallow', 'Ironwood', 'Juniper', 'Kestrel', 'Larkspur', 'Mosswood', 'Nettle', 'Oakheart', 'Pike', 'Quarry', 'Redfern', 'Stormwell', 'Thorne'];
  const CL = ['Warlock', 'Mage', 'Priest', 'Druid', 'Warrior', 'Rogue', 'Hunter', 'Shaman', 'Paladin'];
  const actors = new Map();
  FIRST.forEach((f, i) => actors.set(i + 1, { id: i + 1, name: f, server: LAST[i] + '-PvP-EU', type: 'Player', subType: CL[i % CL.length] }));
  const fights = [];
  let t = 400000;
  const seq = [[3337, 1], [3338, 0], [3346, 1], ...Array(6).fill([3341, 0]), [3341, 1], [3342, 0], [3342, 1], ...Array(7).fill([3343, 0]), [3343, 1]];
  seq.forEach(([enc, kill], i) => { const dur = 30000 + (i * 37000) % 240000; fights.push({ uid: String(i + 1), reportFight: i + 1, name: 'Boss ' + enc, encounterID: enc, kill: !!kill, start: t, end: t + dur, players: [...actors.keys()] }); t += dur + 240000; });
  const rep = { code: 'SizeTest12345678', startTime: START, endTime: START + t, zone: { name: 'Hyjal Summit' }, actors, fights };
  const tables = {};
  fights.forEach((f, k) => {
    const e = (f2) => ({ data: { entries: [...actors.keys()].map((id) => ({ id, total: f2(id) })) } });
    tables[f.uid] = { d: e((id) => 150000 + id * 23457 + k * 999), h: e((id) => (id % 4 === 0 ? 180000 + id * 1111 : id % 3 === 0 ? 2500 : 0)), t: e((id) => 15000 + id * 3210) };
  });
  const deaths = fights.filter((f) => !f.kill).map((f, i) => ({ timestamp: f.start + 20000 + i * 300, type: 'death', targetID: 1 + (i % 20), fight: f.reportFight }));
  const interrupts = fights.flatMap((f) => [6, 15].map((id) => ({ timestamp: f.start + 5000, type: 'interrupt', sourceID: id, fight: f.reportFight })));
  const m = X.makeXnrtCode(rep, { tables, deaths, interrupts, dispels: [] });
  assert(m.notes.firstOnly.length === 0, 'names');
  assert(m.size < 60000, 'size ' + m.size);
  return m.size.toLocaleString('en-US') + ' letters (' + Math.round(m.size / 21) + ' per boss attempt)';
});

console.log(bad ? 'FAIL: ' + bad + ' steps failed' : 'OK: ' + done + ' steps of the XNRT code pass');
process.exit(bad ? 1 : 0);
