// The footer every data table shares: how many rows are shown of how many, totals where they help, and pages.
// It sits at the bottom of the table's box (the header at the top), so both stay while the rows scroll.
import { useEffect, useState, type ReactNode } from 'react';
import { Group, Pagination, Select, Text } from '@mantine/core';

const SIZES = ['50', '100', '250', 'all'];
const SIZE_KEY = 'hostlens.pageSize';

/** Pages over a list: the rows of this page, and what the footer needs. Back to page 1 when `resetOn` changes. */
export function usePaged<T>(rows: T[], resetOn: unknown = null) {
  const [size, setSizeState] = useState(() => localStorage.getItem(SIZE_KEY) ?? '100');
  const [page, setPage] = useState(1);
  const per = size === 'all' ? Math.max(1, rows.length) : Number(size);
  const pages = Math.max(1, Math.ceil(rows.length / per));
  useEffect(() => setPage(1), [resetOn, size]);
  const cur = Math.min(page, pages);
  const from = rows.length ? (cur - 1) * per : 0;
  const setSize = (v: string) => {
    localStorage.setItem(SIZE_KEY, v); // one page size for every table, kept in this browser
    setSizeState(v);
  };
  return { rows: rows.slice(from, from + per), total: rows.length, from, to: Math.min(rows.length, from + per), page: cur, pages, setPage, size, setSize };
}

export type Paged = ReturnType<typeof usePaged>;

export function TableFooter({ paged, noun = 'rows', of, children }: { paged: Paged; noun?: string; of?: number; children?: ReactNode }) {
  const { total, from, to, page, pages, setPage, size, setSize } = paged;
  if (total === 1) noun = noun.replace(/s$/, ''); // "1 server", not "1 servers"
  return (
    <Group className="table-foot" justify="space-between" wrap="nowrap" gap="md">
      <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
        {total ? (pages > 1 ? `${from + 1}–${to} of ${total} ${noun}` : `${total} ${noun}`) : `No ${noun}`}
        {of != null && of !== total ? ` (${of} in all)` : ''}
      </Text>
      <Group gap="lg" wrap="nowrap" style={{ minWidth: 0, overflow: 'hidden' }}>
        {children}
      </Group>
      <Group gap="xs" wrap="nowrap">
        {pages > 1 && <Pagination size="xs" total={pages} value={page} onChange={setPage} siblings={1} boundaries={1} />}
        <Select
          size="xs"
          w={112}
          value={size}
          onChange={(v) => v && setSize(v)}
          allowDeselect={false}
          data={SIZES.map((s) => ({ value: s, label: s === 'all' ? 'All' : `${s} / page` }))}
          aria-label="Rows per page"
          comboboxProps={{ position: 'top' }}
        />
      </Group>
    </Group>
  );
}

/** A total in the footer: “label value”. */
export const Total = ({ label, value, color }: { label: string; value: ReactNode; color?: string }) => (
  <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
    {label}{' '}
    <Text span fw={700} size="xs" c={color ?? 'var(--mantine-color-text)'}>
      {value}
    </Text>
  </Text>
);
