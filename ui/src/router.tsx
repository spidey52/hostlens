// The page's routes (TanStack Router). The path says which server and page: / is All servers (the hub's own page),
// /s/<server> a server's Dashboard and /s/<server>/<page> its other pages, /guide the Guide. Each route lists the query
// params its page reads (its tab, search, open dialog), as plain strings. (The router keeps other params in the query
// too; go() starts a page with only its own.)
import { Outlet, createRootRoute, createRoute, createRouter, redirect } from '@tanstack/react-router';
import { createStore, useSelector } from '@tanstack/react-store';
import { Alert } from '@mantine/core';
import { Shell } from './App';
import { DashboardPage } from './DashboardPage';
import { FilesPage } from './FilesPage';
import { FleetPage } from './FleetPage';
import { GuidePage } from './GuidePage';
import { NginxPage } from './NginxPage';
import { RequestsPage } from './RequestsPage';
import { ServerFrame, ServicesPage } from './ServerView';
import { StoragePage } from './StoragePage';
import { LAST, app, conns, connectionsStarted, selectServer, setRemoved, signInAgain, startConnections, whenRemoved } from './state';
import { SVC_PARAMS, bindRouter, closeDialog, openDialog, pageOf, switchServer, useParam } from './url';

/** validateSearch for a route: these keys, as non-empty strings. */
const keys =
  <K extends string>(...names: K[]) =>
  (s: Record<string, unknown>): { [k in K]?: string } => {
    const out: { [k in K]?: string } = {};
    for (const k of names) if (typeof s[k] === 'string' && s[k] !== '') out[k] = s[k] as string;
    return out;
  };

const rootRoute = createRootRoute({ component: Shell, notFoundComponent: NotFound });

/** All servers: the hub's own page. An old link (?page=nginx&…) goes to that page of the server open last. */
const hubRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  // page: an old link's (typed here for beforeLoad)
  validateSearch: (s: Record<string, unknown>) => ({ ...keys('htab')(s), ...(typeof s.page === 'string' ? { page: s.page } : {}) }),
  beforeLoad: ({ search, location }) => {
    const last = localStorage.getItem(LAST);
    if (search.page && last) {
      const { page, ...rest } = Object.fromEntries(new URLSearchParams(location.searchStr)) as Record<string, string>;
      const sub = page === 'dashboard' ? '' : page === 'guide' ? null : `/${page}`;
      if (sub === null) throw redirect({ to: '/guide', search: rest as never, replace: true });
      throw redirect({ href: `/s/${encodeURIComponent(last)}${sub}${Object.keys(rest).length ? `?${new URLSearchParams(rest)}` : ''}`, replace: true });
    }
    selectServer('');
  },
  component: HubHome,
});

const guideRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/guide',
  validateSearch: keys('gsec'),
  // opened fresh: the sidebar shows the server open last (moving here from a page keeps that page's server)
  beforeLoad: () => {
    if (!connectionsStarted()) selectServer(localStorage.getItem(LAST) ?? '');
  },
  component: GuidePage,
});

const serverRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/s/$server',
  beforeLoad: ({ params }) => selectServer(params.server),
  component: ServerLayout,
});

const dashboardRoute = createRoute({ getParentRoute: () => serverRoute, path: '/', component: () => <DashboardPage agent={useServer()} /> });
const servicesRoute = createRoute({
  getParentRoute: () => serverRoute,
  path: '/services',
  validateSearch: keys('q', 'show', 'sort', 'svc', 'tab', 'range', 'logq', 'stream'),
  component: ServicesRoute,
});
const nginxRoute = createRoute({
  getParentRoute: () => serverRoute,
  path: '/nginx',
  validateSearch: keys('ntab', 'nq', 'nshow', 'file', 'line', 'log', 'site', 'stab', 'slog', 'srange', 'logq', 'stream'),
  component: () => <NginxPage agent={useServer()} />,
});
const requestsRoute = createRoute({
  getParentRoute: () => serverRoute,
  path: '/requests',
  validateSearch: keys('rtab', 'rview', 'rrange', 'rhost', 'rdays'),
  component: () => <RequestsPage agent={useServer()} />,
});
const storageRoute = createRoute({
  getParentRoute: () => serverRoute,
  path: '/storage',
  validateSearch: keys('disk', 'drange', 'fsort', 'fq'),
  component: () => <StoragePage agent={useServer()} />,
});
const filesRoute = createRoute({
  getParentRoute: () => serverRoute,
  path: '/files',
  validateSearch: keys('fpath', 'ffile', 'fq', 'fsort', 'fdots'),
  component: () => <FilesPage agent={useServer()} />,
});

const routeTree = rootRoute.addChildren([
  hubRoute,
  guideRoute,
  serverRoute.addChildren([dashboardRoute, servicesRoute, nginxRoute, requestsRoute, storageRoute, filesRoute]),
]);

export const router = createRouter({
  routeTree,
  // every param is a plain string (no JSON in the query): ?line=12&site=a.in+www.a.in
  parseSearch: (s) => Object.fromEntries(new URLSearchParams(s)),
  stringifySearch: (o) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v != null && v !== '') p.set(k, String(v));
    const q = p.toString();
    return q ? `?${q}` : '';
  },
});
export type AppRouter = typeof router;

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

bindRouter(router);
// the connections open once the first route has said which server (not first to the one open last, then another)
const first = router.subscribe('onResolved', () => {
  first();
  startConnections();
});
setTimeout(startConnections, 3000); // (in case the first load never resolves)

// the server open was removed from the hub (or the link named one it does not know): back to All servers, with a note;
// on the Guide, only its sidebar changes. It is not remembered as the last one.
whenRemoved((name) => {
  if (localStorage.getItem(LAST) === app.state.server) localStorage.removeItem(LAST);
  selectServer('');
  setRemoved(name);
  if (pageOf(router.state.location.pathname) !== 'guide') void router.navigate({ to: '/', replace: true });
});

const NONE = createStore(0);

/** The connection to the server in the path (ServerLayout draws its pages only once there is one). */
const useServer = () => useSelector(conns, (c) => c.srv)!;

function ServerLayout() {
  const srv = useSelector(conns, (c) => c.srv);
  const hub = useSelector(conns, (c) => c.hub);
  const id = useSelector(app, (s) => s.server);
  const name = useSelector(hub?.changes ?? NONE, () => hub?.hub?.servers.find((f) => f.id === id)?.name ?? '');
  if (!srv) return null;
  return (
    <ServerFrame key={srv.url} agent={srv} name={name || 'This server'} onSignIn={signInAgain}>
      <Outlet />
    </ServerFrame>
  );
}

function ServicesRoute() {
  const [svc] = useParam('svc');
  return <ServicesPage agent={useServer()} detail={svc || null} setDetail={(k) => (k ? openDialog({ ...SVC_PARAMS, svc: k }) : closeDialog(SVC_PARAMS))} />;
}

function HubHome() {
  const hub = useSelector(conns, (c) => c.hub);
  const removed = useSelector(app, (s) => s.removed);
  const hubName = useSelector(hub?.changes ?? NONE, () => hub?.hub?.hub ?? 'Hub');
  if (!hub) return null;
  return (
    <ServerFrame agent={hub} name={hubName} onSignIn={signInAgain}>
      {removed && (
        <Alert color="orange" py={6} withCloseButton onClose={() => setRemoved(null)}>
          {removed} was removed from the hub.
        </Alert>
      )}
      <FleetPage agent={hub} onOpen={switchServer} />
    </ServerFrame>
  );
}

function NotFound() {
  return (
    <Alert color="gray" m="md">
      Nothing here. <a href="/">All servers</a>
    </Alert>
  );
}
