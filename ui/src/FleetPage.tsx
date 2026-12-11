// A hub's own page: every server on it (up or not, RAM, CPU, services down) and, for hub admins, the audit log of
// changes made through the hub.
import { AddServerButton, HubServerMenu, HubSettings } from "./HubScreens";
import { UsersPage } from "./UsersPage";
import { GuideLink } from "./GuidePage";
import { useEffect, useState } from "react";
import {
  Alert,
  Badge,
  Group,
  Paper,
  Progress,
  SegmentedControl,
  Stack,
  Table,
  Text,
  Title,
} from "@mantine/core";
import type { Agent, AuditRow, HubAlert } from "./agent";
import { useAgent } from "./ServerView";
import { fmtBytes, fmtTime } from "./format";
import { useParam } from "./url";
import { TableFooter, Total, usePaged } from "./TableFooter";

const DETAIL_SKIP = new Set(["ts", "user", "role", "server", "t"]);
const detailOf = (r: AuditRow) =>
  Object.entries(r)
    .filter(([k]) => !DETAIL_SKIP.has(k))
    .map(
      ([k, v]) =>
        `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`,
    )
    .join(" ");

function Audit({ agent }: { agent: Agent }) {
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    agent
      .audit(1000)
      .then((r) => setRows(r.rows))
      .catch((e: Error) => setError(e.message));
  }, [agent]);
  const paged = usePaged(rows ?? []);
  if (error) return <Alert color="red">{error}</Alert>;
  const people = new Set((rows ?? []).map((r) => r.user)).size;
  return (
    <Paper withBorder className="table-fill">
      <Table stickyHeader verticalSpacing={5} fz="sm">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>When</Table.Th>
            <Table.Th>Who</Table.Th>
            <Table.Th>Server</Table.Th>
            <Table.Th>What</Table.Th>
            <Table.Th>Detail</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {paged.rows.map((r, i) => (
            <Table.Tr key={`${r.ts}-${i}`}>
              <Table.Td style={{ whiteSpace: "nowrap" }}>
                {fmtTime(r.ts, true)}
              </Table.Td>
              <Table.Td style={{ whiteSpace: "nowrap" }}>
                {r.user}{" "}
                <Text span size="xs" c="dimmed">
                  {r.role}
                </Text>
              </Table.Td>
              <Table.Td style={{ whiteSpace: "nowrap" }}>{r.server}</Table.Td>
              <Table.Td>
                <Text
                  size="xs"
                  ff="monospace"
                  fw={600}
                  style={{ whiteSpace: "nowrap" }}
                >
                  {r.t}
                </Text>
              </Table.Td>
              <Table.Td>
                <Text size="xs" ff="monospace" c="dimmed" lineClamp={2}>
                  {detailOf(r)}
                </Text>
              </Table.Td>
            </Table.Tr>
          ))}
          {rows && !rows.length && (
            <Table.Tr>
              <Table.Td colSpan={5}>
                <Text size="sm" c="dimmed" ta="center" py="sm">
                  Nothing changed yet.
                </Text>
              </Table.Td>
            </Table.Tr>
          )}
          {!rows && (
            <Table.Tr>
              <Table.Td colSpan={5}>
                <Text size="sm" c="dimmed" ta="center" py="sm">
                  Reading the audit log…
                </Text>
              </Table.Td>
            </Table.Tr>
          )}
        </Table.Tbody>
      </Table>
      <TableFooter paged={paged} noun="changes">
        {rows && <Total label="people" value={people} />}
      </TableFooter>
    </Paper>
  );
}

const LEVEL_COLOR = { critical: "red", warning: "orange", info: "blue" } as const;

function HubAlerts({ agent, onOpen }: { agent: Agent; onOpen: (serverId: string) => void }) {
  const list: HubAlert[] = agent.hub?.alerts ?? [];
  const paged = usePaged(list);
  const open = list.filter((a) => !a.closed).length;
  return (
    <Paper withBorder className="table-fill">
      <Table stickyHeader highlightOnHover verticalSpacing={6} fz="sm">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Level</Table.Th>
            <Table.Th>Alert</Table.Th>
            <Table.Th>Since</Table.Th>
            <Table.Th>Cleared</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {paged.rows.map((a) => (
            <Table.Tr key={a.id} className={a.server ? "row-click" : undefined} onClick={() => a.server && onOpen(a.server)} style={{ opacity: a.closed ? 0.6 : 1 }}>
              <Table.Td>
                <Badge size="sm" variant="light" color={LEVEL_COLOR[a.level]}>
                  {a.level}
                </Badge>
              </Table.Td>
              <Table.Td>
                <Text size="sm" fw={600}>
                  {a.title}
                </Text>
                {a.detail && (
                  <Text size="xs" c="dimmed">
                    {a.detail}
                  </Text>
                )}
              </Table.Td>
              <Table.Td style={{ whiteSpace: "nowrap" }}>{fmtTime(a.since, true)}</Table.Td>
              <Table.Td style={{ whiteSpace: "nowrap" }}>{a.closed ? fmtTime(a.closed, true) : "-"}</Table.Td>
            </Table.Tr>
          ))}
          {!list.length && (
            <Table.Tr>
              <Table.Td colSpan={4}>
                <Text size="sm" c="dimmed" ta="center" py="sm">
                  Nothing needs a look. The hub checks every server all the time, also when no page is open.
                </Text>
              </Table.Td>
            </Table.Tr>
          )}
        </Table.Tbody>
      </Table>
      <TableFooter paged={paged} noun="alerts">
        <Total label="open" value={open} color={open ? "red" : undefined} />
      </TableFooter>
    </Paper>
  );
}

export function FleetPage({
  agent,
  onOpen,
}: {
  agent: Agent;
  onOpen: (serverId: string) => void;
}) {
  useAgent(agent);
  const [tab, setTab] = useParam("htab", "servers");
  const hub = agent.hub;
  const fleetPaged = usePaged(hub?.servers ?? []);
  if (!hub) return null;
  const admin = hub.role === "admin";
  const up = hub.servers.filter((s) => s.state === "up").length;
  const svcs = hub.servers.reduce((a, s) => a + s.services, 0);
  const svcDown = hub.servers.reduce((a, s) => a + s.down, 0);
  const openAlerts = hub.alerts.filter((a) => !a.closed).length;
  return (
    <div className="page-fill">
      <Group justify="space-between" wrap="nowrap">
        <div>
          <Group gap={4}>
            <Title order={4}>Hub {hub.hub}</Title>
            <GuideLink sec="hub" />
          </Group>
          <Text size="xs" c="dimmed">
            {up} of {hub.servers.length} servers up · signed in as {hub.user} (
            {hub.role}) · hostlens {hub.version}
          </Text>
        </div>
        <Group gap="sm" wrap="nowrap">
          <AddServerButton agent={agent} />
          <SegmentedControl
            size="xs"
            value={tab}
            onChange={setTab}
            data={[
              { value: "servers", label: "Servers" },
              { value: "alerts", label: `Alerts${openAlerts ? ` (${openAlerts})` : ""}` },
              { value: "users", label: "Users" },
              ...(admin
                ? [
                    { value: "audit", label: "Audit log" },
                    { value: "settings", label: "Settings" },
                  ]
                : []),
            ]}
          />
        </Group>
      </Group>
      {tab === "audit" && admin ? (
        <Audit agent={agent} />
      ) : tab === "alerts" ? (
        <HubAlerts agent={agent} onOpen={onOpen} />
      ) : tab === "users" ? (
        <div className="page-scroll">
          <UsersPage agent={agent} />
        </div>
      ) : tab === "settings" && admin ? (
        <div className="page-scroll">
          <HubSettings agent={agent} />
        </div>
      ) : (
        <Paper withBorder className="table-fill">
          <Table highlightOnHover stickyHeader verticalSpacing={8}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Server</Table.Th>
                <Table.Th>State</Table.Th>
                <Table.Th>RAM</Table.Th>
                <Table.Th>CPU</Table.Th>
                <Table.Th>Disk</Table.Th>
                <Table.Th className="num">Services</Table.Th>
                {admin && <Table.Th w={40} />}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {fleetPaged.rows.map((s) => {
                const h = s.host;
                const ram = h ? (h.memUsedKb / h.memTotalKb) * 100 : 0;
                return (
                  <Table.Tr
                    key={s.id}
                    className="row-click"
                    onClick={() => onOpen(s.id)}
                  >
                    <Table.Td>
                      <Text size="sm" fw={600}>
                        {s.name}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {h?.hostname ?? (s.lastSeen ? "" : "never connected")}
                        {s.agent ? ` · ${s.agent}` : ""}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Badge
                        color={
                          s.state === "up"
                            ? "green"
                            : s.state === "down"
                              ? "red"
                              : "yellow"
                        }
                        variant="light"
                      >
                        {s.state}
                      </Badge>
                      {s.state === "down" && (
                        <Text size="xs" c="dimmed" maw={260}>
                          {s.error}
                          {s.since ? ` · since ${fmtTime(s.since, true)}` : ""}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td>
                      {h ? (
                        <>
                          <Text size="xs">
                            {fmtBytes(h.memUsedKb * 1024)} /{" "}
                            {fmtBytes(h.memTotalKb * 1024)}
                          </Text>
                          <Progress
                            size={4}
                            w={110}
                            value={ram}
                            color={
                              ram > 90 ? "red" : ram > 75 ? "orange" : "blue"
                            }
                          />
                        </>
                      ) : (
                        "-"
                      )}
                    </Table.Td>
                    <Table.Td>
                      {h?.cpu != null ? (
                        <>
                          <Text size="xs">
                            {Math.round(h.cpu)}% of {h.cpus}
                          </Text>
                          <Progress
                            size={4}
                            w={110}
                            value={h.cpu}
                            color={
                              h.cpu > 90
                                ? "red"
                                : h.cpu > 75
                                  ? "orange"
                                  : "blue"
                            }
                          />
                        </>
                      ) : (
                        "-"
                      )}
                    </Table.Td>
                    <Table.Td>
                      {h?.diskPct != null ? (
                        <Text
                          size="xs"
                          c={
                            h.diskPct > 90
                              ? "red"
                              : h.diskPct > 80
                                ? "orange"
                                : undefined
                          }
                        >
                          {Math.round(h.diskPct)}% {h.diskMount}
                        </Text>
                      ) : (
                        "-"
                      )}
                    </Table.Td>
                    <Table.Td className="num">
                      {s.services}
                      {s.down > 0 && (
                        <Text span size="sm" c="red">
                          {" "}
                          · {s.down} not running
                        </Text>
                      )}
                    </Table.Td>
                    {admin && (
                      <Table.Td>
                        <HubServerMenu agent={agent} name={s.name} />
                      </Table.Td>
                    )}
                  </Table.Tr>
                );
              })}
              {!hub.servers.length && (
                <Table.Tr>
                  <Table.Td colSpan={6}>
                    <Text size="sm" c="dimmed" ta="center" py="sm">
                      No servers yet: run the join command on a server.
                    </Text>
                  </Table.Td>
                </Table.Tr>
              )}
            </Table.Tbody>
          </Table>
          <TableFooter paged={fleetPaged} noun="servers">
            <Total
              label="up"
              value={up}
              color={up < hub.servers.length ? "orange" : undefined}
            />
            <Total label="services" value={svcs} />
            {svcDown > 0 && (
              <Total label="not running" value={svcDown} color="red" />
            )}
          </TableFooter>
        </Paper>
      )}
    </div>
  );
}
