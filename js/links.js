// Reads a pasted Warcraft Logs report link and picks the fights it points at.
import { GAME_HOSTS, LANGUAGES } from './config.js';

const DOMAIN = 'warcraftlogs.com';
const NOT_A_LINK = 'That is not a Warcraft Logs report link. It looks like https://www.warcraftlogs.com/reports/ followed by 16 letters and numbers.';

// 'forever.warcraftlogs.com' -> 'forever'; null when the host is not one of Warcraft Logs' own.
export function gameOfHost(host) {
  if (typeof host !== 'string') return null;
  const labels = host.toLowerCase().split('.');
  if (labels.slice(-2).join('.') !== DOMAIN) return null;
  let game = null;
  let lang = null;
  for (const label of labels.slice(0, -2)) {
    if (GAME_HOSTS.includes(label) && !game) game = label;
    else if (LANGUAGES.includes(label) && !lang) lang = label;
    else return null;
  }
  return game || 'www';
}

const intOf = (text) => (typeof text === 'string' && /^-?\d{1,9}$/.test(text) ? Number(text) : null);

export function parseLink(text) {
  const raw = String(text ?? '').trim().replace(/^<(.*)>$/, '$1').trim();
  if (!raw) return { error: 'Paste the link of a Warcraft Logs report.' };
  // eslint-disable-next-line no-control-regex
  if (raw.length > 2000 || /[\s\u0000-\u001f\u007f]/.test(raw)) return { error: NOT_A_LINK };
  const full = /^[a-z0-9.-]*warcraftlogs\.com\//i.test(raw) ? 'https://' + raw : raw;
  if (!/^https?:\/\/[^/\\]/i.test(full)) return { error: NOT_A_LINK };
  let url;
  try { url = new URL(full); } catch { return { error: NOT_A_LINK }; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { error: NOT_A_LINK };
  if (url.username || url.password || url.port) return { error: NOT_A_LINK };
  const game = gameOfHost(url.hostname);
  if (!game) return { error: 'That link does not lead to Warcraft Logs (or to a game version this page does not know).' };

  // a:<code> = an anonymous report; the API takes the same form.
  const path = url.pathname.replace(/%3a/i, ':');
  const m = /^\/reports\/((?:a:)?[A-Za-z0-9]{16})\/?$/.exec(path);
  if (!m) return { error: NOT_A_LINK };

  const query = url.searchParams;
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  const get = (name) => query.get(name) ?? hash.get(name);

  const out = {
    code: m[1], game, fight: null, boss: intOf(get('boss')), wipes: null, source: null,
    sourceInstance: null, pull: null, difficulty: intOf(get('difficulty')),
  };
  const wipes = intOf(get('wipes'));
  if (wipes === 1 || wipes === 2) out.wipes = wipes;
  const fight = get('fight');
  const fm = /^(\d{1,6})(?:\.(\d{1,6}))?$/.exec(fight ?? '');
  if (fight === 'last') out.fight = 'last';
  else if (fm && Number(fm[1]) > 0) {
    out.fight = Number(fm[1]);
    if (fm[2]) out.pull = Number(fm[2]);
  }
  const pull = intOf(get('pull'));
  if (typeof out.fight === 'number' && pull !== null && pull > 0) out.pull = pull;
  const sm = /^(\d{1,9})(?:\.(\d{1,9}))?$/.exec(get('source') ?? '');
  if (sm) {
    out.source = Number(sm[1]);
    if (sm[2]) out.sourceInstance = Number(sm[2]);
  }
  return out;
}

const isBoss = (f) => f.encounterID > 0;

function byResult(list, wipes) {
  if (wipes === 2) return list.filter((f) => f.kill);
  if (wipes === 1) return list.filter((f) => !f.kill);
  return list;
}

// The fights of a loaded report a link points at, in report order.
export function pickFights(link, fights) {
  const all = [...(fights || [])].sort((a, b) => a.start - b.start);
  const bosses = all.filter(isBoss);
  if (!link) return bosses;
  if (link.fight === 'last') {
    const last = bosses[bosses.length - 1] || all[all.length - 1];
    if (!last) return [];
    return last.isPull ? all.filter((f) => f.reportFight === last.reportFight) : [last];
  }
  if (typeof link.fight === 'number') {
    const same = all.filter((f) => f.reportFight === link.fight);
    if (link.pull != null) {
      const one = same.filter((f) => f.uid === `${link.fight}.${link.pull}`);
      if (one.length) return one;
    }
    return same;
  }
  if (link.boss === 0) return []; // trash of the whole night: nothing to evaluate, a single trash fight can be picked by its number
  if (typeof link.boss === 'number' && link.boss > 0) {
    const same = bosses.filter((f) => f.encounterID === link.boss || f.originalEncounterID === link.boss);
    const hard = link.difficulty > 0 ? same.filter((f) => f.difficulty === link.difficulty) : [];
    return byResult(hard.length ? hard : same, link.wipes);
  }
  if (link.wipes || typeof link.boss === 'number') return byResult(bosses, link.wipes);
  const kills = bosses.filter((f) => f.kill);
  return kills.length ? kills : bosses;
}
