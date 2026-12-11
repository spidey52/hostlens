// RAM growth warning: does a service's RAM keep climbing since it started? A leak shows as a steady climb, not as
// spikes, so: a straight line through its 10-minute averages, and "growing" only when the line is steep enough,
// the points follow it, and it still climbs in the later half (a warm-up that levels off is not a leak).

export const GROW_WINDOW_MS = 6 * 3_600_000; // look back this far ...
export const GROW_WARMUP_MS = 10 * 60_000; // ... but not at the first minutes after a start
export const GROW_BUCKET_MS = 10 * 60_000;
const MIN_SPAN_MS = 3_600_000; // at least an hour of points
const MIN_KB_PER_H = 5 * 1024; // at least 5 MB an hour
const MIN_R2 = 0.6; // the points follow the line
const LATE_SHARE = 0.5; // the later half climbs at least half as fast as the whole

export interface Growth {
  kbPerH: number; // KB per hour, from the line
  hours: number; // how long it was looked at
}

export function fit(pts: [number, number][]) {
  const n = pts.length;
  const mx = pts.reduce((s, p) => s + p[0], 0) / n;
  const my = pts.reduce((s, p) => s + p[1], 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const [x, y] of pts) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
    syy += (y - my) ** 2;
  }
  const slope = sxx ? sxy / sxx : 0;
  const r2 = sxx && syy ? (sxy * sxy) / (sxx * syy) : 0;
  return { slope, r2 };
}

/** pts: [ms, average RAM KB] per bucket, oldest first, already cut to the service's own run. */
export function growth(pts: [number, number][]): Growth | null {
  if (pts.length < 6) return null;
  const span = pts[pts.length - 1][0] - pts[0][0];
  if (span < MIN_SPAN_MS) return null;
  const all = fit(pts);
  const kbPerH = all.slope * 3_600_000;
  if (kbPerH < MIN_KB_PER_H || all.r2 < MIN_R2) return null;
  const late = fit(pts.slice(Math.floor(pts.length / 2)));
  if (late.slope < all.slope * LATE_SHARE) return null;
  return { kbPerH: Math.round(kbPerH), hours: Math.round((span / 3_600_000) * 10) / 10 };
}
