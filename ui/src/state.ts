// The page's own state, in TanStack stores (no React context): the hub session, the server open, and the two
// connections (to the hub, and to that server through it). The connections are opened and closed here, outside React,
// whenever the session or the server changes; components read them with useSelector.
import { createStore } from '@tanstack/react-store';
import { Agent } from './agent';
import { HUB_URL, loadSession, saveSession, serverUrl } from './servers';

/** A password typed on the sign-in screen: `n` changes with each try. In memory only, never saved. */
export interface Login {
  user: string;
  password: string;
  n: number;
}

interface AppState {
  session: string | null; // the hub's session, the only thing kept (in this browser)
  login: Login | null; // a password being tried
  server: string; // the server open ('' the hub's own page); the URL decides it, the Guide keeps the last one
  removed: string | null; // the name of the server just removed from the hub (its page went back to All servers)
  cmdOpen: boolean; // ⌘K
}

/** The server open last (kept in this browser): a fresh Guide shows its pages, an old ?page= link goes to it. */
export const LAST = 'hostlens.selected';

// no server until the route says which (the connections start once the first route is in)
export const app = createStore<AppState>({ session: loadSession(), login: null, server: '', removed: null, cmdOpen: false });

export const conns = createStore<{ hub: Agent | null; srv: Agent | null }>({ hub: null, srv: null });

const set = (patch: Partial<AppState>) => app.setState((s) => (Object.entries(patch).every(([k, v]) => s[k as keyof AppState] === v) ? s : { ...s, ...patch }));

/** The session the hub gave (after a password) or took away (signed out, ended). */
export function setSession(s: string | undefined) {
  saveSession(s ?? null);
  set(s ? { session: s, login: null } : { session: null });
}
export function signIn(user: string, password: string) {
  saveSession(null);
  set({ session: null, login: { user, password, n: Date.now() } });
}
/** Back to the sign-in screen. */
export function signInAgain() {
  saveSession(null);
  set({ session: null, login: null });
}
export function selectServer(id: string) {
  if (id) localStorage.setItem(LAST, id);
  set(id ? { server: id, removed: null } : { server: '' });
}
export const setRemoved = (name: string | null) => set({ removed: name });
export const setCmdOpen = (open: boolean | ((o: boolean) => boolean)) => set({ cmdOpen: typeof open === 'function' ? open(app.state.cmdOpen) : open });

// what to do when this server is removed from the hub: set by the router (it goes back to All servers)
let onRemoved: (name: string) => void = () => {};
export const whenRemoved = (fn: (name: string) => void) => (onRemoved = fn);

let hubKey = '';
let srvKey = '';

/** Open, keep or close the two connections to match the session and the server. */
function sync() {
  const { session, login, server } = app.state;
  let { hub, srv } = conns.state;

  const hk = `${session ?? ''}|${login?.n ?? ''}`;
  if (!hub || hub.isClosed || hk !== hubKey) {
    // the session this connection just got (after a password): keep it
    if (!(hub && !hub.isClosed && session && hub.session === session)) {
      hub?.close();
      hub = new Agent(HUB_URL, session ? { session } : login ? { user: login.user, password: login.password } : {}, { session: setSession });
    }
    hubKey = hk;
  }

  const sk = session && server ? `${session}|${server}` : '';
  if (sk !== srvKey) {
    if (!(srv && !srv.isClosed && sk && srv.url === serverUrl(server) && srv.session === session)) {
      srv?.close();
      srv = sk
        ? new Agent(serverUrl(server), { session: session! }, {
            session: setSession,
            removed: () => onRemoved(conns.state.hub?.hub?.servers.find((f) => f.id === server)?.name || 'That server'),
          })
        : null;
    }
    srvKey = sk;
  }

  if (hub !== conns.state.hub || srv !== conns.state.srv) conns.setState(() => ({ hub, srv }));
}

let started = false;
export const connectionsStarted = () => started;
export function startConnections() {
  if (started) return;
  started = true;
  app.subscribe(sync);
  sync();
}
