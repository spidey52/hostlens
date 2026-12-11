export const fmtMem = (kb: number) => {
  if (!kb) return '0 MB';
  const mb = kb / 1024;
  if (mb >= 1024) return `${(mb / 1024).toFixed(mb >= 10240 ? 0 : 1)} GB`;
  return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
};

/** "+52 MB/h" for a RAM growth rate in KB per hour. */
export const fmtRate = (kbPerH: number) => `+${fmtMem(kbPerH)}/h`;

/** Disk sizes in KB: "512 KB", "3.4 GB", "1.2 TB". */
export const fmtKb = (kb: number) => {
  const a = Math.abs(kb);
  if (a < 1024) return `${Math.round(kb)} KB`;
  const u = ['MB', 'GB', 'TB', 'PB'];
  let v = kb / 1024;
  let i = 0;
  while (Math.abs(v) >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${Math.abs(v) >= 100 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
};

/** File sizes in bytes. */
export const fmtBytes = (b: number) => (b < 1024 ? `${b} B` : fmtKb(b / 1024));

export const fmtDur = (ms: number) => {
  if (!ms || ms < 0) return '-';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
};

export const fmtTime = (ts: number, withDate = false) =>
  new Date(ts).toLocaleString(undefined, {
    ...(withDate ? { day: 'numeric', month: 'short' } : {}),
    hour: '2-digit',
    minute: '2-digit',
    second: withDate ? undefined : '2-digit',
    hour12: false,
  });

export const fmtCpu = (v: number) => `${v >= 10 ? Math.round(v) : v.toFixed(1)}%`;
