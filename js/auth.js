// Sign-in with Warcraft Logs: OAuth authorization code + PKCE (S256). No client secret anywhere.
// Nothing here touches the browser until a function is called, so the module loads in node too.
import { CLIENT_ID, AUTHORIZE_URL, TOKEN_URL } from './config.js';

const PENDING = 'xnwlk.wcl.pending';
const TOKEN = 'xnwlk.wcl.token';
const PENDING_MAX_MS = 30 * 60 * 1000;
const EARLY_MS = 60 * 1000;

let memory = null; // used when the browser refuses storage

// ---- surroundings (replaceable in tests) ----
function store(env, name) {
  try { return (env && name in env ? env[name] : globalThis[name]) || null; } catch { return null; }
}
const read = (s, key) => { try { return s ? s.getItem(key) : null; } catch { return null; } };
const write = (s, key, value) => {
  try { if (!s) return false; s.setItem(key, value); return s.getItem(key) === value; } catch { return false; }
};
const drop = (s, key) => { try { if (s) s.removeItem(key); } catch { /* nothing to remove */ } };
const parse = (text) => { try { return text ? JSON.parse(text) : null; } catch { return null; } };
const pick = (env, name) => (env && env[name] !== undefined ? env[name] : globalThis[name]);
const clientOf = (env) => (env && env.clientId !== undefined ? env.clientId : CLIENT_ID);
const nowOf = (env) => (env && env.now ? env.now() : Date.now());

// ---- PKCE ----
function base64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomText(bytes, env) {
  const buf = new Uint8Array(bytes);
  pick(env, 'crypto').getRandomValues(buf);
  return base64url(buf);
}

export async function challengeOf(verifier, env) {
  const hash = await pick(env, 'crypto').subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(hash));
}

// The page's own address, the same with and without index.html, without query and hash.
export function redirectUri(env) {
  const loc = pick(env, 'location');
  const path = loc.pathname.replace(/index\.html$/, '');
  return loc.origin + (path.endsWith('/') ? path : path + '/');
}

export function configured(env) {
  return /^[\w-]{8,}$/.test(clientOf(env) || '');
}

// ---- token ----
const usable = (t, env) => !!t && typeof t.token === 'string' && /^[\x21-\x7e]+$/.test(t.token)
  && Number.isFinite(t.until) && t.until - EARLY_MS > nowOf(env);

// The current token, or null when signed out or run out.
export function token(env) {
  for (const t of [memory, parse(read(store(env, 'sessionStorage'), TOKEN)), parse(read(store(env, 'localStorage'), TOKEN))]) {
    if (usable(t, env)) return t.token;
  }
  return null;
}

export function signOut(env) {
  memory = null;
  for (const name of ['sessionStorage', 'localStorage']) {
    drop(store(env, name), TOKEN);
    drop(store(env, name), PENDING);
  }
}

function keep(value, remember, env) {
  memory = value;
  const session = store(env, 'sessionStorage');
  const local = store(env, 'localStorage');
  drop(session, TOKEN);
  drop(local, TOKEN);
  write(remember ? local : session, TOKEN, JSON.stringify(value));
}

// Leaves the page for Warcraft Logs. Returns {error} only when that is not possible.
export async function signIn({ remember = false, link = '' } = {}, env) {
  if (!configured(env)) return { error: 'The sign-in is not set up yet on this page.' };
  const crypto = pick(env, 'crypto');
  if (!crypto || !crypto.subtle) return { error: 'This browser cannot sign in here: the page needs a secure (https) address.' };
  const verifier = randomText(64, env); // 86 characters
  const state = randomText(32, env);
  const pending = { verifier, state, remember: !!remember, link: String(link || '').slice(0, 2000), at: nowOf(env) };
  if (!write(store(env, 'sessionStorage'), PENDING, JSON.stringify(pending))) {
    return { error: 'The browser blocks storage for this page, so the sign-in cannot be completed. Allow it and try again.' };
  }
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: clientOf(env),
    code_challenge: await challengeOf(verifier, env),
    code_challenge_method: 'S256',
    state,
    redirect_uri: redirectUri(env),
    response_type: 'code',
  }).toString();
  pick(env, 'location').assign(url.toString());
  return {};
}

// Call once when the page loads. null = this is no return from the sign-in.
export async function finishSignIn(env) {
  const loc = pick(env, 'location');
  const params = new URLSearchParams(loc.search || '');
  const code = params.get('code');
  const problem = params.get('error');
  if (!code && !problem) return null;
  const state = params.get('state');

  // Out of the address bar (and the history) before anything else happens.
  for (const name of ['code', 'state', 'error', 'error_description', 'error_uri', 'message', 'hint']) params.delete(name);
  const rest = params.toString();
  try {
    pick(env, 'history').replaceState(null, '', loc.pathname + (rest ? '?' + rest : '') + (loc.hash || ''));
  } catch { /* the address bar stays, the sign-in still works */ }

  const session = store(env, 'sessionStorage');
  const pending = parse(read(session, PENDING));
  drop(session, PENDING); // one try only
  if (!pending || typeof pending.verifier !== 'string' || !pending.state) {
    return { error: 'This sign-in was not started in this tab. Please sign in again.', link: '' };
  }
  const link = typeof pending.link === 'string' ? pending.link : '';
  if (state !== pending.state) {
    return { error: 'The sign-in answer does not belong to this page. Please sign in again.', link: '' };
  }
  if (!(nowOf(env) - pending.at < PENDING_MAX_MS)) return { error: 'The sign-in took too long. Please try again.', link };
  if (problem) {
    return {
      error: problem === 'access_denied' ? 'The sign-in was cancelled.' : 'Warcraft Logs did not accept the sign-in. Please try again.',
      link,
    };
  }

  let res;
  try {
    res = await pick(env, 'fetch')(TOKEN_URL, {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: new URLSearchParams({
        client_id: clientOf(env),
        code_verifier: pending.verifier,
        redirect_uri: redirectUri(env),
        grant_type: 'authorization_code',
        code,
      }),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
    });
  } catch {
    return { error: 'Warcraft Logs could not be reached to finish the sign-in. Please try again.', link };
  }
  let body = null;
  try { body = await res.json(); } catch { /* handled below */ }
  const access = body && body.access_token;
  if (!res.ok || typeof access !== 'string' || !/^[\x21-\x7e]+$/.test(access)) {
    return { error: 'Warcraft Logs did not finish the sign-in. Please try again.', link };
  }
  const seconds = Number(body.expires_in);
  const life = Number.isFinite(seconds) && seconds > 0 ? seconds : 3600;
  keep({ token: access, until: nowOf(env) + life * 1000 }, pending.remember === true, env);
  return { link };
}
