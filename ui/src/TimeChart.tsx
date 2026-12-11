// A single-series time chart in SVG: average line, optional peak band, restart/crash markers, crosshair + tooltip.
import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtTime } from './format';

export interface Pt {
  t: number;
  v: number;
  peak?: number;
}

export interface Marker {
  t: number;
  label: string;
}

interface Props {
  points: Pt[];
  from: number;
  to: number;
  format: (v: number) => string;
  gapMs: number;
  height?: number;
  markers?: Marker[];
  minMax?: number; // lowest top of the y axis (e.g. 100 for CPU %)
  peakLabel?: string;
  valueLabel?: string;
  ariaLabel: string;
}

const PAD = { l: 64, r: 12, t: 10, b: 24 };

const niceStep = (range: number, count: number) => {
  const raw = range / count;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
};

export function TimeChart({ points, from, to, format, gapMs, height = 180, markers = [], minMax = 0, peakLabel = 'peak', valueLabel = 'avg', ariaLabel }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(240, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const g = useMemo(() => {
    const w = width - PAD.l - PAD.r;
    const h = height - PAD.t - PAD.b;
    const top = Math.max(minMax, ...points.map((p) => p.peak ?? p.v), 1);
    const step = niceStep(top, 4);
    const yMax = Math.ceil((top * 1.05) / step) * step;
    const x = (t: number) => PAD.l + ((t - from) / Math.max(to - from, 1)) * w;
    const y = (v: number) => PAD.t + h - (v / yMax) * h;
    const segs: Pt[][] = [];
    for (const p of points) {
      const last = segs[segs.length - 1];
      if (!last || p.t - last[last.length - 1].t > gapMs) segs.push([p]);
      else last.push(p);
    }
    const line = segs.map((s) => s.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('')).join('');
    const band = points.some((p) => p.peak !== undefined)
      ? segs
          .map((s) => {
            const upper = s.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.peak ?? p.v).toFixed(1)}`).join('');
            const lower = [...s].reverse().map((p) => `L${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
            return `${upper}${lower}Z`;
          })
          .join('')
      : '';
    const yTicks: number[] = [];
    for (let v = 0; v <= yMax + 1e-9; v += step) yTicks.push(v);
    const span = to - from;
    const xStep = [60e3, 300e3, 900e3, 3600e3, 3 * 3600e3, 6 * 3600e3, 86400e3, 2 * 86400e3, 7 * 86400e3, 14 * 86400e3, 30 * 86400e3, 61 * 86400e3, 91 * 86400e3, 182 * 86400e3].find((s) => span / s <= Math.max(2, w / 110)) ?? 365 * 86400e3;
    const xTicks: number[] = [];
    const tz = new Date().getTimezoneOffset() * 60e3;
    for (let t = Math.ceil((from - tz) / xStep) * xStep + tz; t <= to; t += xStep) xTicks.push(t);
    // a point with no neighbour (one day of history in a year's view, or between gaps) is drawn as a dot
    const dots = segs.filter((s) => s.length === 1).map((s) => ({ cx: x(s[0].t), cy: y(s[0].v) }));
    return { w, h, x, y, line, band, dots, yTicks, xTicks, withDate: span > 36 * 3600e3, daysOnly: xStep >= 86400e3 };
  }, [points, from, to, width, height, gapMs, minMax]);

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!points.length) return;
    const r = e.currentTarget.getBoundingClientRect();
    const t = from + ((e.clientX - r.left - PAD.l) / g.w) * (to - from);
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(points[i].t - t) < Math.abs(points[best].t - t)) best = i;
    setHover(best);
  };

  const hp = hover !== null ? points[hover] : null;
  const hx = hp ? g.x(hp.t) : 0;

  return (
    <div ref={box} className="chart" style={{ height }}>
      <svg width={width} height={height} role="img" aria-label={ariaLabel} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        {g.yTicks.map((v) => (
          <g key={v}>
            <line x1={PAD.l} x2={width - PAD.r} y1={g.y(v)} y2={g.y(v)} className="grid" />
            <text x={PAD.l - 8} y={g.y(v)} className="tick" textAnchor="end" dominantBaseline="middle">
              {format(v)}
            </text>
          </g>
        ))}
        {g.xTicks.map((t) => (
          <text key={t} x={g.x(t)} y={height - 6} className="tick" textAnchor="middle">
            {g.daysOnly ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : fmtTime(t, g.withDate).replace(/:00$/, '')}
          </text>
        ))}
        {markers
          .filter((m) => m.t >= from && m.t <= to)
          .map((m, i) => (
            <line key={i} x1={g.x(m.t)} x2={g.x(m.t)} y1={PAD.t} y2={PAD.t + g.h} className="marker">
              <title>{`${m.label} at ${fmtTime(m.t, true)}`}</title>
            </line>
          ))}
        {g.band && <path d={g.band} className="band" />}
        <path d={g.line} className="line" />
        {g.dots.map((d, i) => (
          <circle key={i} cx={d.cx} cy={d.cy} r={3} className="dot" />
        ))}
        {!points.length && (
          <text x={PAD.l + g.w / 2} y={PAD.t + g.h / 2} className="tick" textAnchor="middle">
            No data for this range yet
          </text>
        )}
        {hp && (
          <g>
            <line x1={hx} x2={hx} y1={PAD.t} y2={PAD.t + g.h} className="crosshair" />
            <circle cx={hx} cy={g.y(hp.v)} r={4} className="dot" />
          </g>
        )}
      </svg>
      {hp && (
        <div className="tooltip" style={{ left: Math.min(hx + 12, width - 170), top: 8 }}>
          <div className="tt-time">{fmtTime(hp.t, true)}</div>
          <div>
            <span className="tt-key" />
            <strong>{format(hp.v)}</strong> {valueLabel}
          </div>
          {hp.peak !== undefined && (
            <div>
              <span className="tt-key band-key" />
              <strong>{format(hp.peak)}</strong> {peakLabel}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function Sparkline({ values, width = 120, height = 28 }: { values: number[]; width?: number; height?: number }) {
  if (values.length < 2) return <svg width={width} height={height} aria-hidden />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${((i / (values.length - 1)) * (width - 2) + 1).toFixed(1)},${(height - 3 - ((v - min) / span) * (height - 6)).toFixed(1)}`).join('');
  return (
    <svg width={width} height={height} aria-hidden className="spark">
      <path d={d} className="line" />
    </svg>
  );
}
