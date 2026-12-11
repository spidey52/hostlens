// The page is served by its hub (same origin), so there is exactly one hub: the one that served it. Its servers open
// through it at <hub>/agent/<id>. This browser keeps only the hub's session (never the password) and UI preferences.

/** The hub's WebSocket address. In `vite dev` the page is not served by a hub: VITE_HUB_URL, else a local one. */
export const HUB_URL: string = import.meta.env.DEV
  ? import.meta.env.VITE_HUB_URL || 'ws://localhost:9600'
  : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;

/** The hub's own http(s) address (for /hub.json). */
export const HUB_HTTP = HUB_URL.replace(/^ws/i, 'http');

/** One server, opened through the hub with the same session. */
export const serverUrl = (id: string) => `${HUB_URL}/agent/${id}`;

const SESSION = 'hostlens.session';

export const loadSession = () => localStorage.getItem(SESSION);
export const saveSession = (s: string | null) => (s ? localStorage.setItem(SESSION, s) : localStorage.removeItem(SESSION));
