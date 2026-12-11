// View state in the address bar (?server=…&page=…&q=…), so a reload, Back and a copied link show the same view.
// Defaults are left out of the URL. Typing (search) replaces the entry; moving somewhere (page, server, opening a
// service) pushes one, so Back goes to where you were.
import { useCallback, useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
window.addEventListener('popstate', notify);

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export const getParam = (key: string) => new URLSearchParams(location.search).get(key);

/** Change several params at once; null or '' removes one. */
export function setParams(changes: Record<string, string | null | undefined>, push = false) {
  const p = new URLSearchParams(location.search);
  for (const [k, v] of Object.entries(changes)) {
    if (v == null || v === '') p.delete(k);
    else p.set(k, v);
  }
  const qs = p.toString();
  const url = location.pathname + (qs ? `?${qs}` : '') + location.hash;
  if (url === location.pathname + location.search + location.hash) return;
  // every entry knows how many Hostlens steps lie behind it, so Esc goes back only within Hostlens
  const depth = (history.state as { hl?: number } | null)?.hl ?? 0;
  if (push) history.pushState({ hl: depth + 1 }, '', url);
  else history.replaceState(history.state, '', url);
  notify();
}

/** Esc goes back to the previous view (like the browser's Back), unless a dialog, menu or popup is open (Esc closes
 *  that first), the user is typing, this is the first view in this tab, or it is the Dashboard (home). */
export function escGoesBack() {
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest('input, textarea, select, [contenteditable="true"]')) return;
    // only what is showing: some pickers keep a hidden list in the page
    const open = [...document.querySelectorAll('[role="dialog"], [role="menu"], [role="listbox"], .mantine-Popover-dropdown')].some((el) => el.getClientRects().length > 0);
    if (open) return;
    if (((history.state as { hl?: number } | null)?.hl ?? 0) < 1) return;
    // the Dashboard (or a hub's page) is home: Esc there stays put
    const page = getParam('page');
    if ((!page || page === 'dashboard') && !getParam('svc')) return;
    e.preventDefault();
    history.back();
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}

/** One param as state: [value, set(value, push?)]. The default is shown when the param is missing, and not written. */
export function useParam(key: string, def = ''): [string, (v: string | null, push?: boolean) => void] {
  const value = useSyncExternalStore(subscribe, () => getParam(key) ?? def);
  const set = useCallback((v: string | null, push = false) => setParams({ [key]: v === def ? null : v }, push), [key, def]);
  return [value, set];
}
