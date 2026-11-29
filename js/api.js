// Warcraft Logs' GraphQL API (v2, as the signed-in user). The token goes to these hosts only, see hostOf().
import { GAME_HOSTS } from './config.js';

const PAGE_LIMIT = 10000; // events per page, the API's own maximum
const MAX_PAGES = 60;
const TIMEOUT_MS = 60000;

export class ApiError extends Error {
  // kinds: auth limit http network query report archived size host
  constructor(kind, message) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
  }
}

const TEXT = {
  auth: 'You are signed out of Warcraft Logs (or the sign-in ran out). Please sign in again.',
  network: 'Warcraft Logs could not be reached. Check the connection and try again.',
  report: 'This report does not exist, or it is private and your Warcraft Logs account may not see it.',
  archived: 'This report is archived. Warcraft Logs only opens it for accounts with access to archived reports.',
  size: 'This selection is too large to load. Pick fewer fights.',
  host: 'This page does not know that game version of Warcraft Logs.',
  answer: 'Warcraft Logs sent an answer this page does not understand.',
};

export function hostOf(game) {
  if (typeof game !== 'string' || !GAME_HOSTS.includes(game)) throw new ApiError('host', TEXT.host);
  return `https://${game}.warcraftlogs.com/api/v2/user`;
}

const RATE = 'rateLimitData { limitPerHour pointsSpentThisHour pointsResetIn }';

const FIGHT_FIELDS = `id name encounterID originalEncounterID startTime endTime kill difficulty size
      bossPercentage fightPercentage friendlyPlayers inProgress
      enemyNPCs { gameID id instanceCount groupCount petOwner }
      friendlyPets { gameID id instanceCount groupCount petOwner }
      dungeonPulls { id name encounterID startTime endTime kill }`;

// Used when the API no longer knows one of the fields above.
const FIGHT_FIELDS_SMALL = `id name encounterID startTime endTime kill difficulty size bossPercentage
      friendlyPlayers enemyNPCs { gameID id } friendlyPets { gameID id petOwner }`;

const overviewQuery = (fields, archive) => `query Overview($code: String!) {
  ${RATE}
  reportData {
    report(code: $code, allowUnlisted: true) {
      code title startTime endTime visibility
      zone { id name }
      ${archive ? 'archiveStatus { isArchived isAccessible archiveDate }' : ''}
      masterData(translate: true) {
        logVersion gameVersion lang
        abilities { gameID icon name type }
        actors { gameID icon id name petOwner server subType type }
      }
      fights(translate: true) {
      ${fields}
      }
    }
  }
}`;

export const OVERVIEW_QUERY = overviewQuery(FIGHT_FIELDS, true);
export const OVERVIEW_QUERY_SMALL = overviewQuery(FIGHT_FIELDS_SMALL, false);

export const EVENTS_QUERY = `query Events($code: String!, $dataType: EventDataType, $startTime: Float, $endTime: Float,
  $fightIDs: [Int], $sourceID: Int, $targetID: Int, $hostilityType: HostilityType, $includeResources: Boolean,
  $filterExpression: String, $limit: Int) {
  ${RATE}
  reportData {
    report(code: $code, allowUnlisted: true) {
      events(dataType: $dataType, startTime: $startTime, endTime: $endTime, fightIDs: $fightIDs, sourceID: $sourceID,
        targetID: $targetID, hostilityType: $hostilityType, includeResources: $includeResources,
        filterExpression: $filterExpression, limit: $limit, translate: true) {
        data
        nextPageTimestamp
      }
    }
  }
}`;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function limitText(seconds) {
  const min = seconds > 0 ? Math.max(1, Math.ceil(seconds / 60)) : 0;
  return 'Your Warcraft Logs limit for this hour is used up. '
    + (min ? `It starts again in about ${min} minute${min === 1 ? '' : 's'}.` : 'Please try again later.');
}

function graphError(errors) {
  const text = errors.map((e) => String((e && e.message) || '')).join(' ');
  if (/unauthenticated|unauthorized|invalid token/i.test(text)) return new ApiError('auth', TEXT.auth);
  if (/archiv/i.test(text)) return new ApiError('archived', TEXT.archived);
  if (/no report|report.*(exist|found|private)|permission|not allowed|no access|private/i.test(text)) return new ApiError('report', TEXT.report);
  if (/rate limit|too many|points/i.test(text)) return new ApiError('limit', limitText(0));
  const err = new ApiError('query', 'Warcraft Logs refused the request. If this keeps happening, the page needs an update.');
  err.detail = text.slice(0, 300); // for the developer, never the token
  err.field = /cannot query field|unknown (argument|field|type)/i.test(text);
  return err;
}

export function makeApi({ getToken, fetchFn, sleep, timeoutMs = TIMEOUT_MS, retries = 1 } = {}) {
  const doFetch = fetchFn || ((...a) => globalThis.fetch(...a));
  const pause = sleep || ((ms) => new Promise((ok) => setTimeout(ok, ms)));
  let rate = null;

  async function once(url, token, body) {
    const abort = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = abort ? setTimeout(() => abort.abort(), timeoutMs) : null;
    try {
      const res = await doFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
        body,
        credentials: 'omit',
        redirect: 'error', // a redirect could carry the token to another host
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal: abort ? abort.signal : undefined,
      });
      let json = null;
      try { json = await res.json(); } catch (e) { if (abort && abort.signal.aborted) throw e; }
      return { res, json };
    } catch {
      throw new ApiError('network', TEXT.network);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function query(game, text, variables = {}) {
    const url = hostOf(game);
    const token = typeof getToken === 'function' ? await getToken() : null;
    if (!token) throw new ApiError('auth', TEXT.auth);
    const body = JSON.stringify({ query: text, variables });
    for (let attempt = 0; ; attempt++) {
      let answer;
      try {
        answer = await once(url, token, body);
        if (answer.res.status >= 500 && attempt < retries) { await pause(1500); continue; }
      } catch (e) {
        if (attempt < retries) { await pause(1500); continue; }
        throw e;
      }
      const { res, json } = answer;
      if (res.status === 401) throw new ApiError('auth', TEXT.auth);
      if (res.status === 429) {
        const after = Number(res.headers && res.headers.get ? res.headers.get('retry-after') : 0);
        throw new ApiError('limit', limitText(Number.isFinite(after) ? after : 0));
      }
      if (!json || typeof json !== 'object' || Array.isArray(json)) {
        if (!res.ok) throw new ApiError('http', `Warcraft Logs answered with an error (${Number(res.status) || 0}). Please try again later.`);
        throw new ApiError('http', TEXT.answer);
      }
      if (Array.isArray(json.errors) && json.errors.length) throw graphError(json.errors);
      if (!res.ok) throw new ApiError('http', `Warcraft Logs answered with an error (${Number(res.status) || 0}). Please try again later.`);
      if (!json.data || typeof json.data !== 'object') throw new ApiError('http', TEXT.answer);
      const r = json.data.rateLimitData;
      if (r && typeof r === 'object') {
        rate = { limit: num(r.limitPerHour), spent: num(r.pointsSpentThisHour), resetIn: num(r.pointsResetIn) };
      }
      return json.data;
    }
  }

  const reportIn = (data) => {
    const report = data.reportData && data.reportData.report;
    if (!report || typeof report !== 'object') throw new ApiError('report', TEXT.report);
    return report;
  };

  // Everything but the events: {report, rate}
  async function overview(game, code) {
    let data;
    try {
      data = await query(game, OVERVIEW_QUERY, { code });
    } catch (e) {
      if (!(e instanceof ApiError) || !e.field) throw e;
      data = await query(game, OVERVIEW_QUERY_SMALL, { code });
    }
    const report = reportIn(data);
    const a = report.archiveStatus;
    if (a && a.isArchived === true && a.isAccessible === false) throw new ApiError('archived', TEXT.archived);
    return { report, rate };
  }

  // All pages of one kind of event. params: dataType, startTime, endTime, fightIDs, sourceID, targetID,
  // hostilityType, includeResources, filterExpression. onPage(count so far) after every page.
  async function events(game, code, params, onPage) {
    const out = [];
    let start = params.startTime;
    for (let page = 1; ; page++) {
      if (page > MAX_PAGES) throw new ApiError('size', TEXT.size);
      const variables = { limit: PAGE_LIMIT, ...params, code, startTime: start };
      const found = reportIn(await query(game, EVENTS_QUERY, variables)).events;
      if (!found || typeof found !== 'object') throw new ApiError('http', TEXT.answer);
      let list = found.data;
      if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = null; } }
      if (Array.isArray(list)) for (const e of list) out.push(e);
      if (onPage) onPage(out.length);
      const next = found.nextPageTimestamp;
      if (next === null || next === undefined) return out;
      if (num(next) === null || !(next > start)) throw new ApiError('query', TEXT.answer);
      start = next;
    }
  }

  return { query, overview, events, rate: () => rate };
}
