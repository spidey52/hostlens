// Where you are lives in the URL, owned by TanStack Router (router.tsx): the server and page in the path
// (/s/<server>/nginx), each page's own view (a tab, a search, an open site) in the query (?site=…). A reload, Back and a
// copied link show the same view. Defaults are left out of the query. Typing (a search) replaces the entry; moving
// somewhere (a page, opening a service) pushes one, so Back goes to where you were.
import { useCallback } from 'react';
import { useSearch } from '@tanstack/react-router';
import { createStore, useSelector } from '@tanstack/react-store';
import type { AppRouter } from './router';
import { app, selectServer } from './state';

type Params = Record<string, string | null | undefined>;

let router: AppRouter;
export const bindRouter = (r: AppRouter) => {
  router = r;
  // a param just set shows at once (the router commits the URL a moment later): drop it once the URL has it
  r.subscribe('onResolved', () => {
    const now = r.state.location.search as Record<string, string | undefined>;
    pending.setState((p) => {
      const left = Object.fromEntries(Object.entries(p).filter(([k, v]) => (now[k] ?? null) !== v));
      return Object.keys(left).length === Object.keys(p).length ? p : left;
    });
  });
};

/** The open service (or '@host') and its dialog's own params. */
export const SVC_PARAMS = { svc: null, tab: null, range: null, logq: null, stream: null };
/** What stays when another server is picked: time ranges and how a list is sorted or filtered. */
const KEEP_ACROSS_SERVERS = ['show', 'sort', 'rrange', 'drange'];

export type Page = 'dashboard' | 'services' | 'nginx' | 'requests' | 'storage' | 'files' | 'guide';
/** Where a link goes: a page (none: the Dashboard) and its params; `server` to open another server's page. */
export type Go = { page?: string | null; server?: string | null } & Params;

const pending = createStore<Record<string, string | null>>({});

const clean = (p: Params) => Object.fromEntries(Object.entries(p).filter(([, v]) => v != null && v !== '')) as Record<string, string>;

/** The page a path shows: 'hub' for All servers. */
export function pageOf(path: string): Page | 'hub' {
  const m = /^\/s\/[^/]+(?:\/([^/]+))?/.exec(path);
  if (m) return (m[1] as Page | undefined) ?? 'dashboard';
  return path.startsWith('/guide') ? 'guide' : 'hub';
}

/** Change some of this page's params; null or '' removes one. */
export function setParams(changes: Params, push = false, dialog = false) {
  const norm = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v == null || v === '' ? null : v]));
  pending.setState((p) => ({ ...p, ...norm }));
  void router.navigate({
    to: '.',
    search: (prev: Params) => clean({ ...prev, ...norm }),
    replace: !push,
    resetScroll: false,
    // a replace (a tab, a search) keeps what the entry knows (that it opened a dialog)
    state: push ? (dialog ? { dialog: true } : undefined) : true,
  } as never);
}

/** Open a dialog on this page (a site, a service): a step Back undoes. */
export const openDialog = (changes: Params) => setParams(changes, true, true);

/** Close it: back to the entry it was opened from (so Back after closing does not show the same view again), or, when
 *  the page was opened with the dialog in it, drop its params. */
export function closeDialog(changes: Params) {
  const st = router.state.location.state as { dialog?: boolean } | undefined;
  if (st?.dialog && router.history.canGoBack()) router.history.back();
  else setParams(changes);
}

/** Go to a page (its own params fresh), on this server or another. */
export function go(to: Go, replace = false) {
  const { page, server, ...rest } = to;
  const search = clean(rest);
  pending.setState(() => ({}));
  if (page === 'guide') return void router.navigate({ to: '/guide', search, replace } as never);
  const id = server ?? app.state.server;
  if (!id) return void router.navigate({ to: '/', search, replace } as never);
  const p = !page || page === 'dashboard' ? '' : `/${page}`;
  void router.navigate({ to: `/s/$server${p}`, params: { server: id }, search, replace } as never);
}

/** Open another server ('' All servers) on the same page, keeping its time ranges and sort orders. On the Guide only
 *  the server picked changes. */
export function switchServer(id: string) {
  const loc = router.state.location;
  const page = pageOf(loc.pathname);
  if (page === 'guide') return selectServer(id);
  if (!id) return go({ page: null, server: '' });
  const now = loc.search as Params;
  const keep = id === app.state.server ? now : Object.fromEntries(KEEP_ACROSS_SERVERS.map((k) => [k, now[k]]));
  go({ ...keep, page: page === 'hub' ? null : page, server: id });
}

/** Esc goes back to the previous view (like the browser's Back), unless a dialog, menu or popup is open (Esc closes
 *  that first), the user is typing, this is the first view in this tab, or it is a home page (All servers, a
 *  server's Dashboard). */
export function escGoesBack() {
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest('input, textarea, select, [contenteditable="true"]')) return;
    // only what is showing: some pickers keep a hidden list in the page
    const open = [...document.querySelectorAll('[role="dialog"], [role="menu"], [role="listbox"], .mantine-Popover-dropdown')].some((el) => el.getClientRects().length > 0);
    if (open) return;
    if (!router.history.canGoBack()) return;
    const page = pageOf(router.state.location.pathname);
    if (page === 'hub' || page === 'dashboard') return;
    e.preventDefault();
    router.history.back();
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}

/** One param of this page as state: [value, set(value, push?)]. The default is shown when the param is missing, and
 *  not written. */
export function useParam(key: string, def = ''): [string, (v: string | null, push?: boolean) => void] {
  const inUrl = useSearch({ strict: false, select: (s: Params) => s[key] ?? null } as never) as string | null;
  const waiting = useSelector(pending, (p) => (key in p ? { v: p[key] } : null), { compare: (a, b) => a?.v === b?.v });
  const value = (waiting ? waiting.v : inUrl) ?? def;
  const set = useCallback((v: string | null, push = false) => setParams({ [key]: v === def ? null : v }, push), [key, def]);
  return [value, set];
}
