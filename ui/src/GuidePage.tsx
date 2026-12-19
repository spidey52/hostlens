// The Guide: Hostlens's documentation, laid out like a docs site. Grouped pages on the left (with search), the page
// in the middle (breadcrumb, title, lead, sections), "On this page" on the right, Previous / Next at the bottom.
// Works without a server. Pages link here with <GuideLink sec="root" /> (/guide?gsec=root).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActionIcon, Alert, Anchor, Box, Breadcrumbs, Code, CopyButton, Group, Kbd, List, NavLink, Paper, Stack, Table, Text, TextInput, Title, Tooltip, UnstyledButton } from '@mantine/core';
import { IconAlertTriangle, IconBulb, IconCheck, IconCopy, IconHelpCircle, IconInfoCircle, IconSearch } from '@tabler/icons-react';
import { go as goTo, setParams, useParam } from './url';

/** A small "?" link to a Guide page (or a text link with label). */
export function GuideLink({ sec, label }: { sec: string; label?: string }) {
  const go = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    goTo({ page: 'guide', gsec: sec });
  };
  if (label)
    return (
      <Anchor size="xs" href={`/guide?gsec=${sec}`} onClick={go}>
        {label}
      </Anchor>
    );
  return (
    <Tooltip label="How this works (Guide)">
      <ActionIcon component="a" href={`/guide?gsec=${sec}`} variant="subtle" color="gray" size="sm" onClick={go} aria-label="How this works">
        <IconHelpCircle size={15} />
      </ActionIcon>
    </Tooltip>
  );
}

// ---- building blocks of a page

/** A command to run on the server, with a copy button. */
function Cmd({ children }: { children: string }) {
  return (
    <Box pos="relative" my="sm">
      <Code block className="doc-code">
        {children}
      </Code>
      <CopyButton value={children.replace(/\s+#.*$/gm, '')}>
        {({ copied, copy }) => (
          <Tooltip label={copied ? 'Copied' : 'Copy'}>
            <ActionIcon variant="subtle" color={copied ? 'teal' : 'gray'} onClick={copy} aria-label="Copy" pos="absolute" top={6} right={6}>
              {copied ? <IconCheck size={15} /> : <IconCopy size={15} />}
            </ActionIcon>
          </Tooltip>
        )}
      </CopyButton>
    </Box>
  );
}

function Callout({ kind, title, children }: { kind: 'note' | 'tip' | 'warning'; title?: string; children: ReactNode }) {
  const c = { note: { color: 'blue', icon: <IconInfoCircle size={18} />, t: 'Note' }, tip: { color: 'teal', icon: <IconBulb size={18} />, t: 'Tip' }, warning: { color: 'orange', icon: <IconAlertTriangle size={18} />, t: 'Careful' } }[kind];
  return (
    <Alert variant="light" color={c.color} icon={c.icon} title={title ?? c.t} my="sm">
      <Text size="sm">{children}</Text>
    </Alert>
  );
}

const P = ({ children }: { children: ReactNode }) => (
  <Text size="sm" my="xs" lh={1.65}>
    {children}
  </Text>
);
const Ui = ({ children }: { children: ReactNode }) => <b>{children}</b>; // a button or page name as it reads in the UI
const Steps = ({ children }: { children: ReactNode }) => (
  <List type="ordered" size="sm" spacing={6} my="xs">
    {children}
  </List>
);
const Rows = ({ rows, head }: { rows: ReactNode[][]; head?: string[] }) => (
  <Table withTableBorder withColumnBorders fz="sm" my="sm" verticalSpacing={6}>
    {head && (
      <Table.Thead>
        <Table.Tr>
          {head.map((h) => (
            <Table.Th key={h}>{h}</Table.Th>
          ))}
        </Table.Tr>
      </Table.Thead>
    )}
    <Table.Tbody>
      {rows.map((r, i) => (
        <Table.Tr key={i}>
          {r.map((c, j) => (
            <Table.Td key={j}>{c}</Table.Td>
          ))}
        </Table.Tr>
      ))}
    </Table.Tbody>
  </Table>
);
const Go = ({ to, children }: { to: string; children: ReactNode }) => (
  <Anchor size="sm" href={`/guide?gsec=${to}`} onClick={(e) => (e.preventDefault(), setParams({ gsec: to }, true))}>
    {children}
  </Anchor>
);

interface Section {
  id: string;
  title: string;
  body: ReactNode;
}
interface DocPage {
  id: string;
  group: string;
  title: string;
  lead: string;
  keywords?: string;
  sections: Section[];
}

// ---- the pages

export const DOC_PAGES: DocPage[] = [
  {
    id: 'intro',
    group: 'Getting started',
    title: 'Introduction',
    lead: 'Hostlens shows what runs on your servers (pm2 apps, Docker containers, systemd services) live in the browser, with history, logs, nginx, requests and disks, and lets you restart and change things with a role.',
    keywords: 'overview what is how do i tasks',
    sections: [
      {
        id: 'how',
        title: 'How it fits together',
        body: (
          <>
            <P>
              A small program, the <Ui>agent</Ui>, runs on each server (npm package <Code>hostlens</Code>). It opens no port: it connects out to a{' '}
              <Go to="hub">hub</Go>. The hub serves this page: you sign in to it once, and every server opens through it.
            </P>
            <Code block className="doc-code">
              {'browser (this page) ──ws──▶ hub (users, history, alerts) ◀──ws── agent on each server ──▶ pm2, Docker, systemd, nginx, disks'}
            </Code>
            <P>
              The agent keeps nothing long-term: it sends everything to the hub. While the hub is unreachable it keeps up to 1 day in files on the server
              (<Code>buffer-days</Code>, up to 7; oldest dropped first) and sends it when the hub is back.
            </P>
          </>
        ),
      },
      {
        id: 'tasks',
        title: 'How do I …',
        body: (
          <Rows
            head={['I want to', 'Do this']}
            rows={[
              ['Go back to where I was', <><Kbd size="xs">Esc</Kbd> (or the browser's Back). In a dialog, Esc closes it first.</>],
              ['Find a page, service, domain or server', <><Kbd size="xs">⌘K</Kbd> (Ctrl K on Windows and Linux), type, Enter.</>],
              ['See what needs my attention', <>The bell (top right), or the <Ui>Dashboard</Ui>. <Go to="dashboard">More</Go></>],
              ['Add a server', <>Start the agent there and run the join command from the hub's page. <Go to="install">More</Go></>],
              ['Give someone access', <>The hub's <Ui>Users</Ui> tab → Add user, pick a role. <Go to="roles">More</Go></>],
              ['Restart a pm2 app or container', <>Open it on <Ui>Services</Ui> → Actions. <Go to="actions">More</Go></>],
              ['Restart mongod / mysql / redis', <>Same, once the unit is on the units list. <Go to="root">More</Go></>],
              ["Change an app's environment variables", <>Open it → gear → Environment → Save and restart. <Go to="actions">More</Go></>],
              ['Find a memory leak', <><Ui>Services</Ui> → RAM growing. <Go to="services">More</Go></>],
              ['See requests per domain and route', <><Ui>Requests</Ui>. <Go to="requests">More</Go></>],
              ['Find domains or routes nobody uses', <><Ui>Requests</Ui> → Unused. <Go to="requests">More</Go></>],
              ['Remove an old nginx site (and undo it)', <><Ui>Nginx</Ui> → Archive… / Archived → Restore. <Go to="nginx">More</Go></>],
              ['See what fills a disk', <><Ui>Storage</Ui>. <Go to="storage">More</Go></>],
              ['See who changed what', <>A service's Events; the hub's Audit log. <Go to="hub">More</Go></>],
              ['Change an option (files, actions)', <>The settings file on the server. <Go to="settings">More</Go></>],
            ]}
          />
        ),
      },
    ],
  },
  {
    id: 'install',
    group: 'Getting started',
    title: 'Install and add a server',
    lead: 'Start the agent on a server and join it to the hub with the hub’s join command.',
    keywords: 'npm pm2 start join hub token update upgrade sign in',
    sections: [
      {
        id: 'agent',
        title: 'Start the agent',
        body: (
          <>
            <P>On the server (Node 20 or newer):</P>
            <Cmd>{'npm install -g hostlens && pm2 start hostlens --name hostlens && pm2 save'}</Cmd>
            <P>It opens no port. Until it joins a hub it only waits.</P>
          </>
        ),
      },
      {
        id: 'join',
        title: 'Join it to the hub',
        body: (
          <Steps>
            <List.Item>
              On the hub's page (admins): <Ui>Add a server</Ui>, or the hub's <Ui>Settings</Ui>. Copy the join command.
            </List.Item>
            <List.Item>
              Run it on the server: <Code>echo 'hlt_…' | hostlens hub join wss://hostlens.example.com</Code>. The agent connects within 30 seconds, no restart.
            </List.Item>
            <List.Item>
              The server shows up by itself on the hub's page and in the server picker at the top, under its hostname. Add <Code>--name &lt;name&gt;</Code> to the join to
              choose another.
            </List.Item>
          </Steps>
        ),
      },
      {
        id: 'open',
        title: 'Open the hub',
        body: (
          <>
            <P>
              This page is served by the hub: open the hub's address (e.g. <Code>https://hostlens.example.com</Code>) and sign in with your hub user. The
              browser keeps the session the hub gives it (30 days without use), never the password.
            </P>
            <P>
              No user yet? On the hub: <Code>docker exec -it hostlens-hub hostlens-hub user add &lt;name&gt;</Code> (the first user is an admin).
            </P>
          </>
        ),
      },
      {
        id: 'update',
        title: 'Update the agent',
        body: (
          <>
            <P>Install the new version and restart. The hub link and settings stay.</P>
            <Cmd>{'npm install -g hostlens\npm2 restart hostlens --update-env && pm2 save\nhostlens --version'}</Cmd>
          </>
        ),
      },
    ],
  },
  {
    id: 'settings',
    group: 'Getting started',
    title: 'Settings file',
    lead: 'Options live in a file on the server instead of a long command line.',
    keywords: 'config conf options flags hostlens.conf init',
    sections: [
      {
        id: 'file',
        title: 'The file',
        body: (
          <>
            <P>
              <Code>~/.hostlens/hostlens.conf</Code>: one <Code>key = value</Code> a line, <Code>#</Code> starts a comment. The keys are the command-line
              options without <Code>--</Code>. Switches take on or off.
            </P>
            <Code block className="doc-code">
              {'files = /\nactions = on\n# docker = off\n# buffer-days = 1'}
            </Code>
            <P>After a change: <Code>pm2 restart hostlens</Code>.</P>
          </>
        ),
      },
      {
        id: 'commands',
        title: 'Write and check it',
        body: (
          <>
            <Cmd>{'hostlens config init --files / --actions   # writes it from these options\nhostlens config                            # shows what is in effect'}</Cmd>
            <Callout kind="tip">A flag on the command line wins over the file. A key Hostlens does not know stops the start and names the line, so a typo never goes unnoticed.</Callout>
            <P>
              Every key: <Go to="options">Settings keys</Go>.
            </P>
          </>
        ),
      },
    ],
  },
  {
    id: 'dashboard',
    group: 'Using Hostlens',
    title: 'Dashboard and alerts',
    lead: 'One page with everything about a server, and alerts for what needs your attention.',
    keywords: 'alerts notifications bell attention overview warning critical desktop',
    sections: [
      {
        id: 'dashboard',
        title: 'Dashboard',
        body: (
          <P>
            Six cards: <Ui>Needs a look</Ui>, the server (RAM, CPU, disks), services (how many run, most RAM), requests in the last 24 hours, nginx (sites,
            nothing listening, domains pointing elsewhere, unused domains) and disks. Click a card's title, a number or a row to open the page with the
            details.
          </P>
        ),
      },
      {
        id: 'alerts',
        title: 'What raises an alert',
        body: (
          <Rows
            head={['Level', 'When']}
            rows={[
              [<Text c="red" fw={600} size="sm">Critical</Text>, 'pm2 not running, Docker unreachable; a service errored or restarting in a loop; RAM 95%+; a disk 95%+ full or full within 7 days; a domain with 20%+ server errors in the last hour; on a hub, a server that cannot be reached.'],
              [<Text c="orange" fw={600} size="sm">Warning</Text>, 'A service stopped or restarted in the last 15 minutes; RAM growing steadily (a leak?); RAM 90%+, CPU 90%+; a disk 85%+ full or full within 3 weeks; 5%+ server errors on a domain; an nginx site forwarding to a port where nothing runs.'],
              [<Text c="blue" fw={600} size="sm">Info</Text>, 'Domains whose DNS points to another server; domains nobody called for 30 days.'],
            ]}
          />
        ),
      },
      {
        id: 'bell',
        title: 'The bell and notifications',
        body: (
          <>
            <P>
              The bell (top right) counts critical and warning alerts for the server you are looking at; click one to go where it points. When a new one comes
              up while the page is open, it pops up in the corner.
            </P>
            <P>
              <Ui>Desktop notifications</Ui> (at the bottom of the bell's list) also shows it as a system notification while this tab is in the background.
              The browser asks once.
            </P>
            <Callout kind="note">
              The hub also works out alerts when no page is open, and can send them to a webhook (the hub's <Ui>Settings</Ui>). <Go to="hub">More</Go>
            </Callout>
          </>
        ),
      },
    ],
  },
  {
    id: 'services',
    group: 'Using Hostlens',
    title: 'Services',
    lead: 'pm2 apps, Docker containers, systemd units and programs you started by hand, with real RAM, CPU, restarts, logs and history.',
    keywords: 'pm2 docker systemd process rules watch ram cpu leak growing history logs events',
    sections: [
      {
        id: 'list',
        title: 'What is listed',
        body: (
          <>
            <P>
              The agent reads pm2 and Docker every second and sends only what changed. RAM is <Ui>real RAM</Ui>: for pm2 the whole process tree (pm2's own
              column counts only the first process, e.g. a <Code>bun start</Code> launcher). For a container it is what <Code>docker stats</Code> shows:
              memory in RAM, without the file cache Linux can drop and without what is swapped out. An idle database or Redis can really be a few MB;
              on a Mac, Docker Desktop's small Linux VM swaps idle containers out when it runs short.
            </P>
            <P>
              Running <Ui>systemd units</Ui> are listed too, with the RAM and CPU of all their processes, except plumbing such as ssh, containerd and pm2's
              own unit.
            </P>
          </>
        ),
      },
      {
        id: 'watch',
        title: 'Choose units, track programs',
        body: (
          <>
            <P>
              The sliders button on <Ui>Services</Ui> (admins) opens <Ui>Watch</Ui>: which systemd units to show (all running ones, or only those you tick),
              and <Ui>process rules</Ui>: a name and a pattern on the command line, for programs started by hand (a <Code>node</Code> in a{' '}
              <Code>screen</Code>). It also lists the processes nothing counts yet, with a Track button.
            </P>
          </>
        ),
      },
      {
        id: 'history',
        title: 'History and RAM growing',
        body: (
          <>
            <P>The hub keeps each server's history:</P>
            <Rows
              head={['Kept', 'For']}
              rows={[
                ['every 10 seconds', '7 days'],
                ['5-minute averages', '90 days'],
                ['hourly', '1 year'],
                ['daily', '5 years'],
              ]}
            />
            <P>
              A service whose RAM climbs steadily since it started (at least 5 MB an hour, over up to 6 hours) gets an orange <Ui>RAM growing</Ui> tag and an
              alert: often a memory leak.
            </P>
          </>
        ),
      },
    ],
  },
  {
    id: 'requests',
    group: 'Using Hostlens',
    title: 'Requests',
    lead: 'Requests per domain and route from nginx’s logs: errors, response times, traffic, and what nobody uses.',
    keywords: 'nginx access log api routes domains 5xx 4xx unused request log json import',
    sections: [
      {
        id: 'counting',
        title: 'What is counted',
        body: (
          <>
            <P>
              The agent reads nginx's access logs every 5 seconds and sends <Ui>counts</Ui>, not log lines, to the hub, which keeps them per minute for 7
              days, per hour for 90 days, per day for 5 years, with the first and last call of every route. Per domain and route: requests, 2xx to
              5xx, bytes, average and slowest time.
            </P>
            <P>
              Ids, numbers and dates in paths are folded, so <Code>GET /api/v1/orders/123</Code> and <Code>/orders/456</Code> are one route:{' '}
              <Code>GET /api/v1/orders/:n</Code>.
            </P>
            <Callout kind="note" title="Privacy">IP addresses, user agents and query strings are never stored.</Callout>
          </>
        ),
      },
      {
        id: 'views',
        title: 'Table and Chart',
        body: (
          <P>
            <Ui>Routes</Ui> and <Ui>Domains</Ui> are tables with a totals row under the header; click a domain to see only its routes. <Ui>Chart</Ui> shows
            requests, server errors and average time over the chosen time. The ⓘ button shows what is counted and the set-up steps.
          </P>
        ),
      },
      {
        id: 'log',
        title: 'The request log',
        body: (
          <>
            <P>
              nginx's default line (access.log) does not say which domain a request was for, and most sites share that one file. The <Ui>Add the request log</Ui>{' '}
              button (in ⓘ, admins, needs the <Go to="root">root helper</Go>) writes <Code>/etc/nginx/conf.d/hostlens-log.conf</Code>:
            </P>
            <Code block className="doc-code">
              {"log_format hostlens escape=json '{\"t\":\"$time_iso8601\",\"host\":\"$host\",…}';\naccess_log /var/log/nginx/hostlens.log hostlens;"}
            </Code>
            <Steps>
              <List.Item>
                nginx already includes <Code>conf.d/*.conf</Code> inside <Code>http {'{ }'}</Code> and writes every request to each <Code>access_log</Code> listed
                there, so it starts writing <Code>hostlens.log</Code> next to access.log. Your existing logs stay as they are.
              </List.Item>
              <List.Item>nginx -t runs first; only if it passes does nginx reload (no downtime). If it fails, the file is removed again.</List.Item>
              <List.Item>logrotate rotates it with the other nginx logs (daily, 14 days).</List.Item>
              <List.Item>Once it exists, Hostlens counts from it and stops reading access.log, so nothing is counted twice.</List.Item>
            </Steps>
            <Cmd>{'sudo hostlens-root nginx-logformat off   # remove it again (tests, then reloads)'}</Cmd>
          </>
        ),
      },
      {
        id: 'unused',
        title: 'Unused domains and routes',
        body: (
          <>
            <P>
              <Ui>Unused</Ui> lists every domain in the nginx config with its last successful call, and the routes nobody called successfully for 7, 30, 60 or 90
              days: candidates to remove.
            </P>
            <Callout kind="warning" title="Only as old as the counting">
              “Not called for 30 days” is certain only after Hostlens has counted for 30 days. <Ui>Import the old log files</Ui> (in ⓘ, once) counts the rotated
              logs nginx still keeps (about 14 days) to get a head start; those old lines have no domain.
            </Callout>
          </>
        ),
      },
    ],
  },
  {
    id: 'nginx',
    group: 'Using Hostlens',
    title: 'Nginx',
    lead: 'Every site nginx serves, where it forwards to, whether its domain points here, live logs and the config files.',
    keywords: 'sites dns domain not here nothing listening certificate https ssl expiry archive restore reload config logs',
    sections: [
      {
        id: 'sites',
        title: 'Sites',
        body: (
          <P>
            One row per domain: its HTTPS certificate, where it forwards to (the pm2 app or container on that port) and its requests in the last 24 h. Click a
            row for the site: every location, the certificate and DNS, its traffic and routes, its logs (narrowed to the domain) and its own server blocks.
            <Ui>Nothing listening</Ui>: nginx forwards to a port where nothing runs. <Ui>Domain not here</Ui>: the domain's DNS points to another server or
            nowhere, so that site gets no traffic here. <Ui>Certificate</Ui>: expired, under 20 days left (Let's Encrypt renews at 30, so renewal is failing),
            self-signed, or not for that name. The agent asks nginx itself for the certificate, so it needs no root.
          </P>
        ),
      },
      {
        id: 'archive',
        title: 'Archive, restore, reload',
        body: (
          <>
            <P>With the <Go to="root">root helper</Go>, admins can:</P>
            <List size="sm" spacing={4} my="xs">
              <List.Item>
                <Ui>Archive…</Ui> under a site: moves its file to <Code>/var/backups/hostlens-nginx/&lt;time&gt;/</Code>, runs nginx -t, reloads. If the test
                fails, the file is put back.
              </List.Item>
              <List.Item>
                <Ui>Archived</Ui> tab → <Ui>Restore</Ui>: moves it back, tests, reloads.
              </List.Item>
              <List.Item>The test-and-reload button in the toolbar.</List.Item>
            </List>
            <Callout kind="warning">Archiving moves the whole file: every site in it stops being served here.</Callout>
          </>
        ),
      },
    ],
  },
  {
    id: 'storage',
    group: 'Using Hostlens',
    title: 'Storage and files',
    lead: 'Disks over time, what fills them, and a read-only file browser.',
    keywords: 'disk full folder size scan files browser read',
    sections: [
      {
        id: 'disks',
        title: 'Disks',
        body: (
          <P>
            Used space every minute (7 days) and every 5 minutes (90 days), with a forecast of when a disk fills up. Folder sizes two levels deep every night
            after 03:00 (the <Code>scan</Code> setting), so you can see which folder grew.
          </P>
        ),
      },
      {
        id: 'files',
        title: 'Files',
        body: (
          <>
            <P>
              Only with <Code>files = /</Code> (or some folders) in the settings file, for operators and admins. Read only: view, search, download.
            </P>
            <Callout kind="note" title="Never shown">.env files, private keys (also recognised by their content), ~/.ssh, credentials and shell histories.</Callout>
          </>
        ),
      },
    ],
  },
  {
    id: 'roles',
    group: 'Administration',
    title: 'Users and roles',
    lead: 'Who can sign in, and what each person may do.',
    keywords: 'users password admin operator viewer permissions access',
    sections: [
      {
        id: 'roles',
        title: 'Roles',
        body: (
          <>
            <Rows
              head={['Role', 'May']}
              rows={[
                [<b>viewer</b>, 'see services, history, logs, nginx, requests, storage. No files, no buttons.'],
                [<b>operator</b>, 'also restart / reload / stop / start, the file browser and folder sizes.'],
                [<b>admin</b>, "also the hub's users and servers, app settings, what is watched, nginx changes, the request log."],
              ]}
            />
            <P>Users and roles live on the hub. The hub and the agent check the role on every request, not only in this page.</P>
          </>
        ),
      },
      {
        id: 'manage',
        title: 'Manage users',
        body: (
          <>
            <P>
              On the hub's <Ui>Users</Ui> tab (admins): add, rename, set a role, set a new password, remove. Anyone can change their own password. Or on
              the hub:
            </P>
            <Cmd>{'docker exec -it hostlens-hub hostlens-hub user add <name> --role operator\ndocker exec -it hostlens-hub hostlens-hub user role <name> viewer\ndocker exec -it hostlens-hub hostlens-hub user passwd <name>\ndocker exec -it hostlens-hub hostlens-hub user list'}</Cmd>
            <Callout kind="note">The first user is an admin. The last admin cannot be demoted or removed. Five wrong passwords from one address lock it out for 10 minutes.</Callout>
          </>
        ),
      },
    ],
  },
  {
    id: 'actions',
    group: 'Administration',
    title: 'Restarts and app settings',
    lead: 'Restart, stop and start services, edit pm2 apps and containers, start new ones.',
    keywords: 'restart reload stop start remove delete container env environment variables pm2 docker compose rename new service actions',
    sections: [
      {
        id: 'actions',
        title: 'Restart, reload, stop, start',
        body: (
          <>
            <P>
              Needs <Code>actions = on</Code> in the settings file. Operators and admins get <Ui>Actions</Ui> on a service: restart, reload (pm2 cluster apps,
              no downtime), stop, start. Every action asks first and is recorded with who did it.
            </P>
            <P>
              Admins also get <Ui>Remove container</Ui> on a stopped Docker container: <Code>docker rm</Code>, for good. Its image and named volumes stay;
              tick the box to delete its unnamed volumes too.
            </P>
            <P>systemd units go through the root helper, and only those on its <Go to="root">units list</Go>.</P>
          </>
        ),
      },
      {
        id: 'settings',
        title: 'Edit an app',
        body: (
          <>
            <P>The gear in a service's dialog (admins):</P>
            <List size="sm" spacing={4} my="xs">
              <List.Item>
                <Ui>pm2 app</Ui>: name, folder, command, arguments, instances, its own environment variables. Saving restarts it; if the start fails the old
                settings are put back. Then <Code>pm2 save</Code>.
              </List.Item>
              <List.Item>
                <Ui>Docker container</Ui>: rename. For a compose service, environment variables go into an override file in{' '}
                <Code>~/.hostlens/compose/</Code> and the service is recreated with it.
              </List.Item>
              <List.Item>
                <Ui>New service</Ui> (Services toolbar): start a pm2 app or a compose file.
              </List.Item>
            </List>
            <Callout kind="tip">Your compose files are never edited. Values of environment variables are masked on screen and never written to the audit log.</Callout>
          </>
        ),
      },
    ],
  },
  {
    id: 'root',
    group: 'Administration',
    title: 'Root helper and units',
    lead: 'How Hostlens restarts systemd units and changes nginx without the agent running as root.',
    keywords: 'sudo root setup units systemctl sudoers hostlens-root mongod mysql redis',
    sections: [
      {
        id: 'why',
        title: 'Why a helper',
        body: (
          <P>
            The agent runs as a normal user (e.g. <Code>dev</Code>). A few buttons need root: restarting a systemd unit, testing and reloading nginx, archiving
            a site file, adding the request log. The helper is the only door to root, and it only opens for a fixed list of things.
          </P>
        ),
      },
      {
        id: 'setup',
        title: 'Set it up',
        body: (
          <>
            <P>Once, on the server (sudo asks for the password once):</P>
            <Cmd>{'hostlens root setup --units mongod,mongod-arbiter,mysql,redis-server,nginx,promtail,danted'}</Cmd>
            <P>It installs three things:</P>
            <Rows
              rows={[
                [<Code>/usr/local/sbin/hostlens-root</Code>, 'a short shell script owned by root: nginx test / reload / archive / restore / request log, and restart / stop / start / reload of listed units. Anything else is refused.'],
                [<Code>/etc/sudoers.d/hostlens</Code>, 'one line: the agent’s user may run that script as root, and nothing else.'],
                [<Code>/etc/hostlens/units</Code>, 'the units list.'],
              ]}
            />
            <P>The agent picks it up within a minute, without a restart.</P>
          </>
        ),
      },
      {
        id: 'units',
        title: 'The units list',
        body: (
          <>
            <P>
              The systemd services the page may restart, stop, start or reload. Run the same command with the new full list to change it. Units not on it are
              still shown, with their buttons greyed out.
            </P>
            <Callout kind="warning" title="Leave these out">
              <Code>tailscaled</Code> (the page reaches the server through it), <Code>ssh</Code> (you could lock yourself out) and <Code>docker</Code>{' '}
              (restarts every container).
            </Callout>
            <Callout kind="note" title="Why only on the server">
              The list decides what the agent may do as root. If this page could change it, any admin here (or anyone who broke into the agent) could add ssh
              and restart it. Changing it needs sudo on the server, on purpose.
            </Callout>
            <Cmd>{'hostlens root status   # what is installed, the units list\nhostlens root remove   # take all three away again'}</Cmd>
          </>
        ),
      },
    ],
  },
  {
    id: 'hub',
    group: 'Administration',
    title: 'Hub: many servers, one place',
    lead: 'Every server connects out to the hub. The hub holds the users, keeps every server’s history in Postgres and watches for alerts all the time.',
    keywords: 'hub central fleet join token audit postgres alerts webhook offline servers',
    sections: [
      {
        id: 'how',
        title: 'How it works',
        body: (
          <>
            <P>
              Each server’s agent keeps one connection open <b>to</b> the hub, so servers need no open port. You sign in to the hub once; every server
              opens through it. The agent sends its history, disk readings, request counts, events and audit log to the hub, which keeps them in Postgres,
              so a server’s past stays readable when it is down (the page then says <Ui>offline</Ui> and shows the last state it had).
            </P>
            <P>
              The agent still decides what may happen on its server: actions on or off, which folders the file browser shows, what the root helper may do.
              The hub only says who you are and your role; the agent checks the role and records the change as <Code>name@hub</Code>.
            </P>
          </>
        ),
      },
      {
        id: 'add',
        title: 'Add a server',
        body: (
          <Steps>
            <List.Item>
              On the server: <Code>npm install -g hostlens && pm2 start hostlens --name hostlens</Code>.
            </List.Item>
            <List.Item>
              On the hub’s page: <Ui>Add a server</Ui> (or <Ui>Settings</Ui>) shows the join command with the hub’s join token. Run it on the server. The
              token stays hidden until you press show; <Ui>New token</Ui> makes another (servers already joined keep working).
            </List.Item>
            <List.Item>The server shows up by itself under its hostname (<Code>--name</Code> to choose another), on the hub’s page and in the server picker at the top.</List.Item>
          </Steps>
        ),
      },
      {
        id: 'alerts',
        title: 'Alerts',
        body: (
          <P>
            The hub works out alerts every 30 seconds, also when no page is open: a server offline, pm2 or Docker down, a service stopped, failing or
            restarting, RAM growing, the server’s RAM full, a disk filling up, server errors on a domain. They are on the hub’s <Ui>Alerts</Ui> tab and
            behind the bell. Under <Ui>Settings</Ui> a webhook gets each new alert (and when it clears) as JSON.
          </P>
        ),
      },
      {
        id: 'buffer',
        title: 'When the hub is unreachable',
        body: (
          <P>
            The agent keeps running and stores what it would have sent in files on the server: 1 day by default (<Code>buffer-days</Code>, up to 7), the
            oldest dropped first. When the hub is back it sends them, so the history has no gap.
          </P>
        ),
      },
      {
        id: 'remove',
        title: 'Rename or remove a server',
        body: (
          <P>
            On the hub’s page, a server’s <Ui>⋯</Ui> menu: <Ui>Rename</Ui>, or <Ui>Remove from the hub</Ui> (also deletes its history on the hub). On the
            server, <Code>hostlens hub leave</Code> stops the link.
          </P>
        ),
      },
    ],
  },
  {
    id: 'commands',
    group: 'Reference',
    title: 'Commands',
    lead: 'Everything that runs on a server’s command line, and on the hub’s.',
    keywords: 'cli command line terminal',
    sections: [
      {
        id: 'all',
        title: 'All commands',
        body: (
          <Rows
            head={['Command', 'What it does']}
            rows={[
              [<Code>hostlens</Code>, 'start the agent (under pm2: pm2 start hostlens --name hostlens)'],
              [<Code>hostlens hub join &lt;url&gt; [--name &lt;name&gt;]</Code>, "join this server to a hub (the hub's join token on stdin: copy the whole command from the hub's page)"],
              [<Code>hostlens hub status | leave</Code>, 'how the link is doing / stop using the hub'],
              [<Code>hostlens config</Code>, 'show the settings in effect'],
              [<Code>hostlens config init [options]</Code>, 'write the settings file'],
              [<Code>hostlens root setup --units a,b</Code>, 'the root helper and the units list (sudo; only here)'],
              [<Code>hostlens root status | remove</Code>, 'what the helper may do / take it away'],
              [<Code>hostlens-hub start | migrate</Code>, 'the hub itself (in Docker with Postgres) / only bring its database up to date'],
              [<Code>hostlens-hub server remove &lt;name&gt;</Code>, "forget a server and its history (also on the hub's page)"],
              [<Code>hostlens-hub user add|passwd|role|remove|list</Code>, "the hub's users (also on the hub's Users tab)"],
              [<Code>hostlens --help</Code>, 'every option'],
              [<Code>docker exec -it hostlens-hub hostlens-hub …</Code>, 'how to run a hub command when the hub runs in Docker'],
            ]}
          />
        ),
      },
    ],
  },
  {
    id: 'options',
    group: 'Reference',
    title: 'Settings keys',
    lead: 'Every key of ~/.hostlens/hostlens.conf (the same as the command-line options).',
    keywords: 'options keys files actions buffer scan',
    sections: [
      {
        id: 'keys',
        title: 'Keys',
        body: (
          <Rows
            head={['Key', 'Default', 'What it does']}
            rows={[
              ['files', 'off', 'the file browser for these folders (/ = everything), read only'],
              ['actions', 'off', 'restart / stop / start buttons and app settings'],
              ['requests', 'on', 'count requests from nginx logs'],
              ['system', 'on', 'systemd units and process rules'],
              ['pm2 / docker / nginx', 'found by itself', 'off to leave one out, or where it is'],
              ['buffer-days', '1', 'while the hub is unreachable, keep this many days in files (up to 7), oldest dropped first'],
              ['scan', 'every disk', 'folders whose sizes are recorded nightly'],
              ['disk-every', '60', 'seconds between disk readings'],
              ['public-ip', 'found on Google Cloud', 'this server’s public address, for “domain not here”'],
              ['redact', 'on', 'mask passwords and tokens in log lines'],
              ['interval', '1000', 'ms between readings of pm2 and processes'],
            ].map(([k, d, w]) => [<Code>{k}</Code>, d, w])}
          />
        ),
      },
    ],
  },
];

const ALIAS: Record<string, string> = { start: 'install', howto: 'intro' };
const PAGES = DOC_PAGES;
const GROUPS = [...new Set(PAGES.map((p) => p.group))];

export function GuidePage() {
  const [secParam, setSec] = useParam('gsec', 'intro');
  const [q, setQ] = useState('');
  const page = PAGES.find((p) => p.id === (ALIAS[secParam] ?? secParam)) ?? PAGES[0];
  const idx = PAGES.indexOf(page);
  const content = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(page.sections[0]?.id);

  useEffect(() => {
    content.current?.scrollTo({ top: 0 });
    setActive(page.sections[0]?.id);
  }, [page]);

  // "On this page" follows the scrolling
  const onScroll = () => {
    const box = content.current;
    if (!box) return;
    let cur = page.sections[0]?.id;
    for (const s of page.sections) {
      const el = box.querySelector(`#doc-${s.id}`) as HTMLElement | null;
      if (el && el.offsetTop - box.offsetTop - 80 <= box.scrollTop) cur = s.id;
    }
    setActive(cur);
  };
  const jump = (id: string) => {
    const box = content.current;
    const el = box?.querySelector(`#doc-${id}`) as HTMLElement | null;
    if (box && el) box.scrollTo({ top: el.offsetTop - box.offsetTop - 12, behavior: 'smooth' });
  };

  const needle = q.trim().toLowerCase();
  const hits = useMemo(
    () =>
      needle
        ? PAGES.flatMap((p) => {
            const inPage = `${p.title} ${p.lead} ${p.keywords ?? ''}`.toLowerCase().includes(needle);
            const secs = p.sections.filter((s) => s.title.toLowerCase().includes(needle));
            return inPage || secs.length ? [{ p, secs }] : [];
          })
        : [],
    [needle],
  );

  return (
    <div className="doc">
      <nav className="doc-nav">
        <TextInput
          size="xs"
          placeholder="Search the guide"
          leftSection={<IconSearch size={14} />}
          rightSection={q ? undefined : <Kbd size="xs">/</Kbd>}
          value={q}
          onChange={(e) => setQ(e.currentTarget.value)}
          mb="sm"
        />
        {needle ? (
          <Stack gap={2}>
            {hits.map(({ p, secs }) => (
              <UnstyledButton
                key={p.id}
                className="doc-hit"
                onClick={() => {
                  setSec(p.id, true);
                  setQ('');
                  if (secs[0]) setTimeout(() => jump(secs[0].id), 50);
                }}
              >
                <Text size="sm" fw={600}>
                  {p.title}
                </Text>
                <Text size="xs" c="dimmed" lineClamp={2}>
                  {secs.length ? secs.map((s) => s.title).join(' · ') : p.lead}
                </Text>
              </UnstyledButton>
            ))}
            {!hits.length && (
              <Text size="sm" c="dimmed" px="xs">
                Nothing found.
              </Text>
            )}
          </Stack>
        ) : (
          GROUPS.map((g) => (
            <div key={g}>
              <Text size="xs" fw={700} c="dimmed" tt="uppercase" mt="sm" mb={4} px="xs">
                {g}
              </Text>
              {PAGES.filter((p) => p.group === g).map((p) => (
                <NavLink key={p.id} label={p.title} active={p.id === page.id} onClick={() => setSec(p.id, true)} className="doc-link" />
              ))}
            </div>
          ))
        )}
      </nav>

      <div className="doc-main" ref={content} onScroll={onScroll}>
        <article className="doc-article">
          <Breadcrumbs separator="›" mb="xs">
            <Text size="xs" c="dimmed">
              Guide
            </Text>
            <Text size="xs" c="dimmed">
              {page.group}
            </Text>
          </Breadcrumbs>
          <Title order={1} size="h2">
            {page.title}
          </Title>
          <Text size="md" c="dimmed" mt={6} mb="lg" lh={1.6}>
            {page.lead}
          </Text>
          {page.sections.map((s) => (
            <section key={s.id} id={`doc-${s.id}`} className="doc-section">
              <Title order={2} size="h4" mb={4}>
                {s.title}
              </Title>
              {s.body}
            </section>
          ))}
          <Group justify="space-between" mt="xl" grow>
            {idx > 0 ? (
              <Paper component="button" withBorder p="sm" className="doc-pn" onClick={() => setSec(PAGES[idx - 1].id, true)}>
                <Text size="xs" c="dimmed">
                  ← Previous
                </Text>
                <Text size="sm" fw={600}>
                  {PAGES[idx - 1].title}
                </Text>
              </Paper>
            ) : (
              <span />
            )}
            {idx < PAGES.length - 1 ? (
              <Paper component="button" withBorder p="sm" className="doc-pn" style={{ textAlign: 'right' }} onClick={() => setSec(PAGES[idx + 1].id, true)}>
                <Text size="xs" c="dimmed">
                  Next →
                </Text>
                <Text size="sm" fw={600}>
                  {PAGES[idx + 1].title}
                </Text>
              </Paper>
            ) : (
              <span />
            )}
          </Group>
        </article>
      </div>

      <aside className="doc-toc">
        <Text size="xs" fw={700} c="dimmed" tt="uppercase" mb={6}>
          On this page
        </Text>
        {page.sections.map((s) => (
          <UnstyledButton key={s.id} onClick={() => jump(s.id)} className={`doc-toc-item${active === s.id ? ' active' : ''}`}>
            {s.title}
          </UnstyledButton>
        ))}
      </aside>
    </div>
  );
}
