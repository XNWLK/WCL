// Settings of the page. The client id is public (there is no secret): it only names this page to Warcraft Logs.
export const CLIENT_ID = '01a2259e-5e5a-703e-b62f-3b03c54e1dcf';
export const AUTHORIZE_URL = 'https://www.warcraftlogs.com/oauth/authorize';
export const TOKEN_URL = 'https://www.warcraftlogs.com/oauth/token';

// The only address the sign-in token is ever sent to. It serves the reports of every game version
// (forever.warcraftlogs.com does not answer API requests).
export const API_URL = 'https://www.warcraftlogs.com/api/v2/user';

// The game versions a report link may name: <one of these>.warcraftlogs.com
export const GAME_HOSTS = Object.freeze(['www', 'forever', 'vanilla', 'classic', 'fresh', 'sod']);

// Language parts Warcraft Logs uses in front of its address.
export const LANGUAGES = Object.freeze(['de', 'es', 'fr', 'it', 'br', 'ru', 'ko', 'tw', 'cn']);
