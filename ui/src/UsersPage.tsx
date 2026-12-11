// The hub's users (its Users tab): list, add, rename, new password, role, remove. The same as `hostlens-hub user ...` on the hub.
import { GuideLink } from "./GuidePage";
import { useCallback, useEffect, useState } from "react";
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  Paper,
  PasswordInput,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip,
} from "@mantine/core";
import { IconKey, IconPencil, IconPlus, IconTrash } from "@tabler/icons-react";
import { can, type Agent, type Role, type UserRow } from "./agent";
import { useAgent } from "./ServerView";
import { fmtTime } from "./format";
import { TableFooter, Total, usePaged } from "./TableFooter";

const NAME_RE = /^[A-Za-z0-9._-]{1,32}$/;
const MIN = 8;
const ROLE_OPTIONS = [
  { value: "admin", label: "Admin: everything, users too" },
  { value: "operator", label: "Operator: restart, stop, start, files" },
  { value: "viewer", label: "Viewer: look only" },
];
const ROLE_SHORT: Record<Role, string> = {
  admin: "Admin",
  operator: "Operator",
  viewer: "Viewer",
};

export function UsersPage({ agent }: { agent: Agent }) {
  useAgent(agent);
  const [data, setData] = useState<{
    users: UserRow[];
    me: string | null;
  } | null>(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState<{
    mode: "add" | "passwd";
    user: string;
    password: string;
    again: string;
    role?: Role;
  } | null>(null);
  const admin = can(agent, "admin");
  const [rename, setRename] = useState<{ user: string; to: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    agent
      .users()
      .then((d) => {
        setData(d);
        setError("");
      })
      .catch((e: Error) => setError(e.message));
  }, [agent]);
  useEffect(() => {
    if (agent.state === "open") load();
  }, [agent.state, load]);

  const save = async () => {
    if (!form) return;
    setBusy(true);
    try {
      await agent.userChange(
        form.mode === "add" ? "user-add" : "user-passwd",
        form.user.trim(),
        form.password,
        form.mode === "add" ? form.role : undefined,
      );
      setForm(null);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveRename = async () => {
    if (!rename) return;
    setBusy(true);
    try {
      await agent.renameUser(rename.user, rename.to.trim());
      setRename(null);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const changeRole = async (name: string, role: Role) => {
    try {
      await agent.setRole(name, role);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const remove = async (name: string) => {
    if (!confirm(`Remove ${name}? Their browsers are signed out.`)) return;
    try {
      await agent.userChange("user-remove", name);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const nameErr =
    form?.mode === "add" && form.user && !NAME_RE.test(form.user.trim())
      ? "Letters, digits, dots, dashes or underscores, up to 32"
      : undefined;
  const pwErr =
    form?.password && form.password.length < MIN
      ? `At least ${MIN} characters`
      : undefined;
  const againErr =
    form?.again && form.again !== form.password
      ? "Not the same password"
      : undefined;
  const renameTo = rename?.to.trim() ?? "";
  const renameErr =
    !rename || !renameTo
      ? undefined
      : !NAME_RE.test(renameTo)
        ? "Letters, digits, dots, dashes or underscores, up to 32"
        : renameTo !== rename.user &&
            data?.users.some((u) => u.name === renameTo)
          ? `${renameTo} exists already`
          : undefined;
  const renameOk =
    !!rename && !!renameTo && renameTo !== rename.user && !renameErr;
  const ok =
    !!form &&
    !!form.user.trim() &&
    !nameErr &&
    form.password.length >= MIN &&
    form.again === form.password;

  const paged = usePaged(data?.users ?? []);
  const roleCount = (r: Role) =>
    (data?.users ?? []).filter((u) => (u.role ?? "admin") === r).length;

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <div>
          <Group gap={4}>
            <Title order={4}>Users</Title>
            <GuideLink sec="roles" />
          </Group>
          <Text size="sm" c="dimmed">
            People who sign in to this hub. It keeps only password hashes.
          </Text>
        </div>
        {admin && (
          <Button
            size="xs"
            leftSection={<IconPlus size={14} />}
            onClick={() =>
              setForm({
                mode: "add",
                user: "",
                password: "",
                again: "",
                role: "viewer",
              })
            }
            disabled={agent.state !== "open"}
          >
            Add user
          </Button>
        )}
      </Group>
      {error && (
        <Alert color="red" withCloseButton onClose={() => setError("")}>
          {error}
        </Alert>
      )}
      <Paper withBorder>
        <Table verticalSpacing={8}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>User</Table.Th>
              <Table.Th w={150}>Role</Table.Th>
              <Table.Th>Added</Table.Th>
              <Table.Th w={120} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {data &&
              paged.rows.map((u) => (
                <Table.Tr key={u.name}>
                  <Table.Td>
                    <Group gap="xs">
                      <Text fw={600} size="sm">
                        {u.name}
                      </Text>
                      {u.name === data.me && (
                        <Badge size="xs" variant="light">
                          you
                        </Badge>
                      )}
                    </Group>
                  </Table.Td>
                  <Table.Td>
                    {admin ? (
                      <Select
                        size="xs"
                        w={130}
                        allowDeselect={false}
                        data={ROLE_OPTIONS.map((o) => ({
                          value: o.value,
                          label: ROLE_SHORT[o.value as Role],
                        }))}
                        value={u.role ?? "admin"}
                        onChange={(v) =>
                          v && v !== u.role && changeRole(u.name, v as Role)
                        }
                        aria-label={`Role of ${u.name}`}
                      />
                    ) : (
                      <Text size="sm">{ROLE_SHORT[u.role ?? "admin"]}</Text>
                    )}
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm" c="dimmed">
                      {fmtTime(u.created, true)}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Group gap={4} justify="flex-end" wrap="nowrap">
                      {admin && (
                        <Tooltip label="Rename">
                          <ActionIcon
                            variant="subtle"
                            color="gray"
                            onClick={() =>
                              setRename({ user: u.name, to: u.name })
                            }
                            aria-label={`Rename ${u.name}`}
                          >
                            <IconPencil size={16} />
                          </ActionIcon>
                        </Tooltip>
                      )}
                      {(admin || u.name === data.me) && (
                        <Tooltip label="New password">
                          <ActionIcon
                            variant="subtle"
                            color="gray"
                            onClick={() =>
                              setForm({
                                mode: "passwd",
                                user: u.name,
                                password: "",
                                again: "",
                              })
                            }
                            aria-label={`New password for ${u.name}`}
                          >
                            <IconKey size={16} />
                          </ActionIcon>
                        </Tooltip>
                      )}
                      {admin && (
                        <Tooltip
                          label={
                            u.name === data.me
                              ? "You cannot remove yourself"
                              : "Remove"
                          }
                        >
                          <ActionIcon
                            variant="subtle"
                            color="red"
                            disabled={u.name === data.me}
                            onClick={() => remove(u.name)}
                            aria-label={`Remove ${u.name}`}
                          >
                            <IconTrash size={16} />
                          </ActionIcon>
                        </Tooltip>
                      )}
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            {data && !data.users.length && (
              <Table.Tr>
                <Table.Td colSpan={4}>
                  <Text size="sm" c="dimmed" ta="center" py="md">
                    No users.
                  </Text>
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
        <TableFooter paged={paged} noun="users">
          {(["admin", "operator", "viewer"] as Role[]).map((r) => (
            <Total key={r} label={ROLE_SHORT[r]} value={roleCount(r)} />
          ))}
        </TableFooter>
      </Paper>

      <Modal
        opened={!!form}
        onClose={() => setForm(null)}
        title={
          form?.mode === "add" ? "Add user" : `New password for ${form?.user}`
        }
      >
        {form && (
          <Stack>
            {form.mode === "add" && (
              <TextInput
                label="User name"
                autoComplete="off"
                value={form.user}
                error={nameErr}
                onChange={(e) =>
                  setForm({ ...form, user: e.currentTarget.value })
                }
                data-autofocus
              />
            )}
            {form.mode === "add" && (
              <Select
                label="Role"
                allowDeselect={false}
                data={ROLE_OPTIONS}
                value={form.role ?? "viewer"}
                onChange={(v) => v && setForm({ ...form, role: v as Role })}
              />
            )}
            <PasswordInput
              label="Password"
              autoComplete="new-password"
              value={form.password}
              error={pwErr}
              onChange={(e) =>
                setForm({ ...form, password: e.currentTarget.value })
              }
            />
            <PasswordInput
              label="Password again"
              autoComplete="new-password"
              value={form.again}
              error={againErr}
              onChange={(e) =>
                setForm({ ...form, again: e.currentTarget.value })
              }
              onKeyDown={(e) => e.key === "Enter" && ok && save()}
            />
            {form.mode === "passwd" && (
              <Text size="xs" c="dimmed">
                {form.user === data?.me
                  ? "Your other browsers are signed out; this one stays signed in."
                  : `${form.user}'s browsers are signed out.`}
              </Text>
            )}
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setForm(null)}>
                Cancel
              </Button>
              <Button onClick={save} disabled={!ok} loading={busy}>
                {form.mode === "add" ? "Add" : "Set password"}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>

      <Modal
        opened={!!rename}
        onClose={() => setRename(null)}
        title={`Rename ${rename?.user}`}
      >
        {rename && (
          <Stack>
            <TextInput
              label="New user name"
              autoComplete="off"
              value={rename.to}
              error={renameErr}
              onChange={(e) =>
                setRename({ ...rename, to: e.currentTarget.value })
              }
              onKeyDown={(e) => e.key === "Enter" && renameOk && saveRename()}
              data-autofocus
            />
            <Text size="xs" c="dimmed">
              Same password.{" "}
              {rename.user === data?.me
                ? "You stay"
                : `${rename.user}'s browsers stay`}{" "}
              signed in; sign in with the new name from now on.
            </Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setRename(null)}>
                Cancel
              </Button>
              <Button onClick={saveRename} disabled={!renameOk} loading={busy}>
                Rename
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
