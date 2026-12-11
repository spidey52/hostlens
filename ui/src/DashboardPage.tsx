// Everything about one server at a glance. One row of number tiles; below it the requests chart with what needs a
// look beside it; at the bottom the services using most RAM and CPU, and the busiest domains. It fills the page and never
// scrolls; every tile, row and card title opens the page with the details.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Anchor,
  Badge,
  Box,
  Group,
  Paper,
  Progress,
  Stack,
  Text,
  UnstyledButton,
} from "@mantine/core";
import { IconChevronRight, IconCircleCheck } from "@tabler/icons-react";
import type { Agent, Svc } from "./agent";
import { AlertRow, openAlert } from "./Alerts";
import { insightsOf } from "./insights";
import { dnsOf, notHere, rowsOf } from "./NginxPage";
import { fmtMs, fmtN, hostLabel, pct } from "./RequestsPage";
import { useAgent } from "./ServerView";
import { TimeChart } from "./TimeChart";
import { fmtCpu, fmtDur, fmtMem } from "./format";
import { setParams } from "./url";

const go = (params: Record<string, string | null>) =>
  setParams({ svc: null, tab: null, ...params }, true);
const tone = (p: number, warn = 80, bad = 90) =>
  p >= bad ? "red" : p >= warn ? "orange" : undefined;

function Card({
  title,
  to,
  extra,
  children,
  area,
}: {
  title: string;
  to?: Record<string, string | null>;
  extra?: React.ReactNode;
  children: React.ReactNode;
  area: string;
}) {
  return (
    <Paper withBorder p="sm" className="dash-card" style={{ gridArea: area }}>
      <Group justify="space-between" mb={6} wrap="nowrap">
        {to ? (
          <UnstyledButton onClick={() => go(to)}>
            <Group gap={2}>
              <Text fw={700} size="sm">
                {title}
              </Text>
              <IconChevronRight size={14} />
            </Group>
          </UnstyledButton>
        ) : (
          <Text fw={700} size="sm">
            {title}
          </Text>
        )}
        {extra}
      </Group>
      <div className="dash-body">{children}</div>
    </Paper>
  );
}

/** A number tile in the top row. */
function Tile({
  label,
  value,
  note,
  color,
  bar,
  to,
}: {
  label: string;
  value: string | number;
  note?: string;
  color?: string;
  bar?: number;
  to?: Record<string, string | null>;
}) {
  return (
    <UnstyledButton
      className="dash-tile"
      onClick={to ? () => go(to) : undefined}
      disabled={!to}
    >
      <Text size="xs" c="dimmed" truncate>
        {label}
      </Text>
      <Text fw={700} size="xl" lh={1.15} c={color}>
        {value}
      </Text>
      {bar != null ? (
        <Progress
          value={Math.min(100, bar)}
          color={color ?? "blue"}
          size={4}
          mt={4}
        />
      ) : (
        <Text size="xs" c="dimmed" truncate>
          {note || " "}
        </Text>
      )}
    </UnstyledButton>
  );
}

/** A list of services with a bar each (most RAM, most CPU). */
function Ranked({
  rows,
  value,
  fmt,
  color,
}: {
  rows: Svc[];
  value: (s: Svc) => number;
  fmt: (v: number) => string;
  color?: (s: Svc) => string;
}) {
  const max = Math.max(1e-9, ...rows.map(value));
  return (
    <Stack gap={5} style={{ overflow: "hidden" }}>
      {rows.map((s) => (
        <UnstyledButton
          key={s.key}
          onClick={() => go({ page: "services", svc: s.key })}
          className="dash-rank"
        >
          <Group gap="xs" wrap="nowrap">
            <Text size="xs" truncate style={{ flex: "0 0 44%" }} title={s.name}>
              {s.name}
            </Text>
            <Box style={{ flex: 1 }}>
              <Progress
                value={(value(s) / max) * 100}
                size={6}
                color={color?.(s) ?? "blue"}
              />
            </Box>
            <Text size="xs" fw={600} w={62} ta="right">
              {fmt(value(s))}
            </Text>
          </Group>
        </UnstyledButton>
      ))}
    </Stack>
  );
}

/** Gives a chart the height left in its card. */
export function Fill({ children }: { children: (h: number) => React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setH(Math.floor(el.clientHeight)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} style={{ flex: 1, minHeight: 60 }}>
      {h >= 60 && children(h)}
    </div>
  );
}

export function DashboardPage({
  agent,
  onServer,
}: {
  agent: Agent;
  onServer: (id: string) => void;
}) {
  useAgent(agent);
  const ins = insightsOf(agent);
  useSyncExternalStore(ins.subscribe, () => ins.version);
  const { alerts, slow } = ins;
  const h = agent.host;
  const svcs = Object.values(agent.services);
  const running = svcs.filter((s) => s.status === "online").length;
  const notRunning = svcs.length - running;
  const growing = svcs.filter((s) => s.growKbH).length;
  const ram = h ? (h.memUsedKb / h.memTotalKb) * 100 : 0;
  const svcRam = svcs.reduce((a, s) => a + s.ramKb, 0);
  const svcCpu = h
    ? svcs.reduce((a, s) => a + s.cpu, 0) / Math.max(1, h.cpus)
    : 0;
  const disks = slow.disks?.disks ?? [];
  const fullest = [...disks].sort((a, b) => b.pct - a.pct)[0];

  const r24 = slow.req24h;
  const tot = r24
    ? r24.series.reduce((a, p) => ({ n: a.n + p[1], s5: a.s5 + p[3] }), {
        n: 0,
        s5: 0,
      })
    : null;
  const worst = r24
    ? [...r24.hosts]
        .filter((x) => x.s5 > 0)
        .sort((a, b) => b.s5 - a.s5)
        .slice(0, 3)
    : [];
  const timed = r24?.routes.filter((r) => r.avgMs != null) ?? [];
  const tn = timed.reduce((a, r) => a + r.n, 0);
  const avg = tn
    ? Math.round(timed.reduce((a, r) => a + (r.avgMs ?? 0) * r.n, 0) / tn)
    : null;

  const rows = slow.nginx ? rowsOf(slow.nginx.sites) : null;
  const down = rows?.filter((r) => r.down).length ?? 0;
  const away =
    rows && slow.dns
      ? rows.filter((r) => notHere(dnsOf(r, slow.dns!)?.verdict)).length
      : null;
  const now = Date.now();
  const loud = alerts.filter((a) => a.level !== "info").length;
  const reqs = Boolean(agent.hello?.requests);
  const top = reqs ? 8 : 18;

  return (
    <div className="dash">
      {/* RAM, CPU, disk and uptime are in the bar at the top already: the tiles show what it does not */}
      <div className="dash-tiles">
        <Tile
          label="Services running"
          value={`${running}/${svcs.length}`}
          color={notRunning ? "orange" : undefined}
          to={{ page: "services" }}
        />
        <Tile
          label="Not running"
          value={notRunning}
          note="stopped or failing"
          color={notRunning ? "red" : undefined}
          to={{ page: "services", show: "down" }}
        />
        <Tile
          label="RAM growing"
          value={growing}
          note="a leak?"
          color={growing ? "orange" : undefined}
          to={{ page: "services", show: "growing" }}
        />
        {fullest && (
          <Tile
            label="Disk full in"
            value={
              fullest.forecast?.daysLeft != null
                ? `${Math.round(fullest.forecast.daysLeft)} days`
                : "—"
            }
            note={
              fullest.forecast?.daysLeft != null
                ? `${fullest.mount} · +${fmtMem(fullest.forecast.kbPerDay)} a day`
                : `${fullest.mount} is not filling up`
            }
            color={
              fullest.forecast?.daysLeft != null &&
              fullest.forecast.daysLeft < 21
                ? "orange"
                : undefined
            }
            to={{ page: "storage", disk: fullest.mount }}
          />
        )}
        {agent.hello?.requests && (
          <Tile
            label="Requests, 24 h"
            value={tot ? fmtN(tot.n) : "…"}
            note={avg != null ? `average ${fmtMs(avg)}` : undefined}
            to={{ page: "requests" }}
          />
        )}
        {agent.hello?.requests && (
          <Tile
            label="Server errors, 24 h"
            value={tot ? fmtN(tot.s5) : "…"}
            note={tot ? `${pct(tot.s5, tot.n)} of requests` : undefined}
            color={tot?.s5 ? "red" : undefined}
            to={{ page: "requests", rview: "domains" }}
          />
        )}
        {agent.hello?.nginx && (
          <Tile
            label="nginx sites"
            value={rows ? rows.length : "…"}
            note={down ? `${down} nothing listening` : "all reach something"}
            color={down ? "orange" : undefined}
            to={{ page: "nginx", nshow: down ? "down" : null }}
          />
        )}
        {agent.hello?.nginx && (
          <Tile
            label="Domain not here"
            value={away ?? "…"}
            note="DNS points elsewhere"
            color={away ? "orange" : undefined}
            to={{ page: "nginx", nshow: "dns" }}
          />
        )}
      </div>

      {/* without request counts: no chart or domains card, the service lists get the room */}
      <div className={`dash-grid${reqs ? "" : " no-req"}`}>
        {reqs && (
          <Card
            area="chart"
            title="Requests, last 24 h"
            to={
              agent.hello?.requests
                ? { page: "requests", rview: "chart" }
                : undefined
            }
            extra={
              worst.length > 0 ? (
                <Text size="xs" c="dimmed" truncate>
                  most 5xx:{" "}
                  {worst.map((w, i) => (
                    <span key={w.host}>
                      {i > 0 && ", "}
                      <Anchor
                        size="xs"
                        onClick={() =>
                          go({ page: "requests", rhost: w.host || "-" })
                        }
                      >
                        {hostLabel(w.host)}
                      </Anchor>{" "}
                      {fmtN(w.s5)}
                    </span>
                  ))}
                </Text>
              ) : undefined
            }
          >
            {!agent.hello?.requests ? (
              <Text size="sm" c="dimmed">
                Not counted on this server (no nginx, or requests = off).
              </Text>
            ) : r24 ? (
              <Fill>
                {(hh) => (
                  <TimeChart
                    ariaLabel="Requests in the last 24 hours"
                    points={r24.series.map((p) => ({ t: p[0], v: p[1] }))}
                    from={now - 86_400_000}
                    to={now}
                    format={fmtN}
                    gapMs={r24.bucket * 1.5}
                    height={hh}
                    valueLabel="requests"
                  />
                )}
              </Fill>
            ) : (
              <Text size="sm" c="dimmed">
                Loading…
              </Text>
            )}
          </Card>
        )}

        <Card
          area="alerts"
          title="Needs a look"
          extra={
            alerts.length ? (
              <Badge
                color={
                  alerts.some((a) => a.level === "critical")
                    ? "red"
                    : loud
                      ? "orange"
                      : "blue"
                }
                variant="light"
              >
                {alerts.length}
              </Badge>
            ) : null
          }
        >
          <Stack gap={0} style={{ overflow: "auto", minHeight: 0 }}>
            {alerts.map((a) => (
              <AlertRow
                key={a.id}
                a={a}
                compact
                onDismiss={() => ins.dismiss(a.id)}
                onClick={() => openAlert(a, onServer)}
              />
            ))}
            {!alerts.length && (
              <Group gap="xs" p="sm" c="teal">
                <IconCircleCheck size={18} />
                <Text size="sm">Nothing needs a look right now.</Text>
              </Group>
            )}
          </Stack>
        </Card>

        <Card
          area="ram"
          title="Most RAM"
          to={{ page: "services", sort: "-ramKb" }}
        >
          <Ranked
            rows={[...svcs].sort((a, b) => b.ramKb - a.ramKb).slice(0, top)}
            value={(s) => s.ramKb}
            fmt={fmtMem}
            color={(s) => (s.growKbH ? "orange" : "blue")}
          />
        </Card>

        <Card
          area="cpu"
          title="Most CPU"
          to={{ page: "services", sort: "-cpu" }}
        >
          <Ranked
            rows={[...svcs].sort((a, b) => b.cpu - a.cpu).slice(0, top)}
            value={(s) => s.cpu}
            fmt={fmtCpu}
            color={(s) => (s.cpu >= 80 ? "orange" : "teal")}
          />
        </Card>

        {reqs && (
          <Card
            area="domains"
            title="Busiest domains, 24 h"
            to={
              agent.hello?.requests
                ? { page: "requests", rview: "domains" }
                : undefined
            }
          >
            {r24 ? (
              <Stack gap={5} style={{ overflow: "hidden" }}>
                {[...r24.hosts]
                  .sort((a, b) => b.n - a.n)
                  .slice(0, 8)
                  .map((d) => (
                    <UnstyledButton
                      key={d.host}
                      onClick={() =>
                        go({ page: "requests", rhost: d.host || "-" })
                      }
                      className="dash-rank"
                    >
                      <Group gap="xs" wrap="nowrap">
                        <Text
                          size="xs"
                          truncate
                          style={{ flex: 1 }}
                          title={hostLabel(d.host)}
                        >
                          {hostLabel(d.host)}
                        </Text>
                        <Text size="xs" fw={600} w={52} ta="right">
                          {fmtN(d.n)}
                        </Text>
                        <Text
                          size="xs"
                          w={52}
                          ta="right"
                          c={d.s5 ? "red" : "dimmed"}
                          title="server errors (5xx)"
                        >
                          {d.s5 ? pct(d.s5, d.n) : "—"}
                        </Text>
                        <Text
                          size="xs"
                          c="dimmed"
                          w={56}
                          ta="right"
                          title="average time"
                        >
                          {fmtMs(d.avgMs)}
                        </Text>
                      </Group>
                    </UnstyledButton>
                  ))}
              </Stack>
            ) : (
              <Text size="sm" c="dimmed">
                {agent.hello?.requests
                  ? "Loading…"
                  : "Not counted on this server."}
              </Text>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}
