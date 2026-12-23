import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

/** [time in seconds, average, lowest, highest] of one stretch of time */
export type Point = [number, number, number, number];
export interface Line {
  id: string;
  label: string;
  points: Point[];
  /** "ink" is the first or only line, "second" the other one of a pair (in and out, down and up) */
  tone?: "ink" | "second";
  /** show the lowest and highest of each stretch as a band behind the line */
  band?: boolean;
}

/** The width an element really has, so a chart is drawn in real pixels: text and lines keep their size on any screen. */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setW(Math.floor(el.clientWidth));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Round axis values (0, 50, 100) that cover the range, about `count` of them. */
export function niceTicks(lo: number, hi: number, count = 4): number[] {
  if (!(hi > lo)) hi = lo + (Math.abs(lo) * 0.2 || 1);
  const raw = (hi - lo) / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw * 0.999) ?? raw;
  const out: number[] = [];
  for (let v = Math.floor(lo / step + 1e-9) * step; v <= hi + step * 0.999; v += step) out.push(Math.round(v / step) * step);
  return out;
}

/** "50.0 Mbit/s" and "4.00 kWh" are right for a reading; under an axis they are "50 Mbit/s" and "4 kWh", and zero needs no unit. */
const tickText = (format: (v: number) => string) => (v: number) => (v === 0 ? "0" : format(v).replace(/(\.\d*?)0+(?=\D|$)/, "$1").replace(/\.(?=\D|$)/, ""));

const STEPS = [60, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 2 * 86400, 7 * 86400, 14 * 86400, 30 * 86400];
/** Times worth printing under the axis: whole hours or days in local time, or the start of months, as many as fit. */
export function timeTicks(t0: number, t1: number, width: number): { t: number; label: string }[] {
  const span = Math.max(1, t1 - t0);
  if (span > 100 * 86400) {
    const every = [1, 2, 3, 6].find((m) => (width / span) * m * 30 * 86400 >= 62) ?? 6;
    const d = new Date(t0 * 1000), months: { t: number; label: string }[] = [];
    for (let m = new Date(d.getFullYear(), d.getMonth() + 1, 1); m.getTime() / 1000 <= t1; m = new Date(m.getFullYear(), m.getMonth() + every, 1)) {
      months.push({ t: m.getTime() / 1000, label: m.toLocaleDateString([], m.getMonth() === 0 || !months.length ? { month: "short", year: "numeric" } : { month: "short" }) });
    }
    return months;
  }
  const step = STEPS.find((s) => (width / span) * s >= 78) ?? STEPS[STEPS.length - 1];
  const zone = (t: number) => -new Date(t * 1000).getTimezoneOffset() * 60;
  const out: { t: number; label: string }[] = [];
  for (let t = Math.ceil((t0 + zone(t0)) / step) * step - zone(t0); t <= t1; t += step) {
    const d = new Date(t * 1000);
    const midnight = d.getHours() === 0 && d.getMinutes() === 0;
    out.push({ t, label: step >= 86400 || (midnight && span > 86400 * 0.9) ? d.toLocaleDateString([], { day: "numeric", month: "short" }) : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) });
  }
  return out;
}

/** A line stops where readings are missing instead of pretending to know what happened in between. */
function segments(points: Point[], gap: number): Point[][] {
  const out: Point[][] = [];
  for (const p of points) {
    const cur = out[out.length - 1];
    if (cur && p[0] - cur[cur.length - 1][0] <= gap) cur.push(p); else out.push([p]);
  }
  return out;
}

/** a point that stands for a whole day is named by its day, not by a time in the middle of it */
const when = (t: number, long: boolean, step: number) => step >= 86_400 ? new Date(t * 1000).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : new Date(t * 1000).toLocaleString([], { ...(long ? { weekday: "short", day: "numeric", month: "short" } : {}), hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

interface TimePlotProps {
  lines: Line[];
  /** writes a value with its unit */
  format: (v: number) => string;
  /** seconds between two points; three times that without a reading is a gap */
  step: number;
  height?: number;
  /** a line that matters, such as a limit you set: drawn dashed, with its name */
  limit?: { value: number; label: string } | null;
  label: string;
  /** seconds: the period asked for, so a chart of a day is a day wide even when readings start later */
  from?: number;
  to?: number;
  dim?: boolean;
  /** percentages: an axis from 0 to at most 100 */
  max?: number;
}

/** Lines over time in real pixels, with a read-out that follows the pointer or the arrow keys. */
export function TimePlot({ lines, format, step, height = 210, limit, label, from, to, dim, max }: TimePlotProps) {
  const [box, W] = useWidth<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);
  const hint = useId();
  const H = height, T = 10, B = 24, R = 10;
  const all = lines.flatMap((l) => l.points);
  const times = useMemo(() => [...new Set(lines.flatMap((l) => l.points.map((p) => p[0])))].sort((a, b) => a - b), [lines]);

  const tick = useMemo(() => tickText(format), [format]);
  const m = useMemo(() => {
    if (all.length < 2 || W < 80) return null;
    // the band of lowest and highest is only drawn for a single line, so only then the axis has to make room for it
    const one = lines.length === 1 && lines[0].band !== false;
    let lo = Math.min(...all.map((p) => p[one ? 2 : 1])), hi = Math.max(...all.map((p) => p[one ? 3 : 1]));
    if (limit) { lo = Math.min(lo, limit.value); hi = Math.max(hi, limit.value); }
    // Something that can never be negative gets an axis from zero, unless it hardly moves far away from it (a voltage, a temperature).
    if (lo >= 0 && (lo < hi * 0.5 || max !== undefined)) lo = 0;
    if (hi === lo) hi = lo + (Math.abs(lo) * 0.2 || 1); // a flat line still needs an axis, and one that is all zero runs from 0 to 1
    const pad = (hi - lo) * 0.06;
    let ticks = niceTicks(lo === 0 ? 0 : lo - pad, hi + pad, H < 150 ? 2 : 4);
    if (max !== undefined) ticks = ticks.filter((v) => v <= max);
    if (max !== undefined && hi > ticks[ticks.length - 1]) ticks.push(max);
    if (lo >= 0) ticks = ticks.filter((v) => v >= 0);
    const y0 = ticks[0], y1 = Math.max(ticks[ticks.length - 1], ticks[0] + 1e-9);
    // the left margin is as wide as the longest number needs (the caption face is monospaced)
    const L = Math.ceil(Math.max(...ticks.map((v) => tick(v).length)) * 6.7) + 10;
    const t0 = from ?? times[0], t1 = Math.max(to ?? times[times.length - 1], t0 + 1);
    const x = (t: number) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
    const y = (v: number) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
    return { ticks, L, t0, t1, x, y, xt: timeTicks(t0, t1, W - L - R) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, W, H, limit?.value, from, to, max, format]);

  if (all.length < 2) return <div ref={box} className="empty" style={{ padding: "28px 0" }}>{step >= 86_400 ? "Not enough history yet. This view gets one point a day." : "Not enough history yet. A point is recorded every minute."}</div>;

  const pick = (e: PointerEvent<SVGSVGElement>) => {
    if (!m) return;
    const t = m.t0 + ((e.clientX - e.currentTarget.getBoundingClientRect().left - m.L) / (W - m.L - R)) * (m.t1 - m.t0);
    let best = 0;
    for (let i = 1; i < times.length; i++) if (Math.abs(times[i] - t) < Math.abs(times[best] - t)) best = i;
    setAt(best);
  };
  const keys = (e: KeyboardEvent) => {
    const move = { ArrowLeft: -1, ArrowRight: 1, PageUp: -10, PageDown: 10 }[e.key];
    if (move) { e.preventDefault(); setAt((i) => Math.min(times.length - 1, Math.max(0, (i ?? times.length) + move))); }
    else if (e.key === "Home") { e.preventDefault(); setAt(0); } else if (e.key === "End") { e.preventDefault(); setAt(times.length - 1); }
    else if (e.key === "Escape") setAt(null);
  };
  const t = at !== null ? times[Math.min(at, times.length - 1)] : null;
  const rows = t === null ? [] : lines.map((l) => ({ l, p: l.points.find((p) => p[0] === t) ?? null }));
  const long = !!m && m.t1 - m.t0 > 86400 * 0.9;
  const tone = (l: Line) => (l.tone === "second" ? "second" : "ink");
  const tx = m && t !== null ? m.x(t) : 0;

  return (
    <div ref={box} className={dim ? "plot dim" : "plot"} style={{ minHeight: H }}>
      {lines.length > 1 && (
        <div className="plot-legend">{lines.map((l) => { const last = l.points[l.points.length - 1]; return <span key={l.id}><i className={`key ${tone(l)}`} />{l.label}{last && <b>{format(last[1])}</b>}</span>; })}</div>
      )}
      {m && (
        <svg width={W} height={H} role="img" tabIndex={0} aria-label={label} aria-describedby={hint} onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setAt(null)} onKeyDown={keys} onBlur={() => setAt(null)}>
          {m.ticks.map((v) => <g key={v}><line x1={m.L} x2={W - R} y1={Math.round(m.y(v)) + 0.5} y2={Math.round(m.y(v)) + 0.5} className={v === m.ticks[0] ? "base-line" : "grid-line"} /><text x={m.L - 8} y={m.y(v) + 3.5} textAnchor="end" className="axis">{tick(v)}</text></g>)}
          {m.xt.map((k) => { const x = m.x(k.t); return <text key={k.t} x={x} y={H - 7} textAnchor={x < m.L + 16 ? "start" : x > W - R - 20 ? "end" : "middle"} className="axis">{k.label}</text>; })}
          {lines.map((l) => segments(l.points, step * 3).map((seg, i) => (
            <g key={`${l.id}-${i}`}>
              {l.band !== false && lines.length === 1 && seg.length > 1 && <polygon className="chart-band" points={[...seg.map((p) => `${m.x(p[0]).toFixed(1)},${m.y(p[3]).toFixed(1)}`), ...[...seg].reverse().map((p) => `${m.x(p[0]).toFixed(1)},${m.y(p[2]).toFixed(1)}`)].join(" ")} />}
              {seg.length > 1 ? <path className={`plot-line ${tone(l)}`} d={seg.map((p, k) => `${k ? "L" : "M"}${m.x(p[0]).toFixed(1)},${m.y(p[1]).toFixed(1)}`).join("")} /> : <circle className={`plot-dot ${tone(l)}`} cx={m.x(seg[0][0])} cy={m.y(seg[0][1])} r={2} />}
            </g>
          )))}
          {limit && <g><line className="limit-line" x1={m.L} x2={W - R} y1={m.y(limit.value)} y2={m.y(limit.value)} /><text className="axis" x={W - R} y={m.y(limit.value) - 5} textAnchor="end">{limit.label}</text></g>}
          {t !== null && <line x1={tx} x2={tx} y1={T} y2={H - B} className="chart-cursor" />}
          {rows.map(({ l, p }) => p && <circle key={l.id} className={`plot-dot ring ${tone(l)}`} cx={tx} cy={m.y(p[1])} r={4.5} />)}
        </svg>
      )}
      <span id={hint} className="sr-only">Use the left and right arrow keys to read single values.</span>
      {m && t !== null && (
        <Tip x={tx} width={W} top={lines.length > 1 ? 26 : 0}>
          <div className="sub">{when(t, long, step)}</div>
          {rows.map(({ l, p }) => <div key={l.id} className="tip-row">{lines.length > 1 && <i className={`key ${tone(l)}`} />}<b>{p ? format(p[1]) : "no reading"}</b>{lines.length > 1 && <span className="sub">{l.label}</span>}</div>)}
          {lines.length === 1 && rows[0]?.p && rows[0].p[3] > rows[0].p[2] && <div className="sub">{format(rows[0].p[2])} to {format(rows[0].p[3])}</div>}
        </Tip>
      )}
    </div>
  );
}

/** The read-out next to the pointer; it changes sides before it would run off the chart. */
function Tip({ x, width, top, children }: { x: number; width: number; top: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(120);
  useLayoutEffect(() => { if (ref.current) setW(ref.current.offsetWidth); });
  const left = x + 14 + w > width ? Math.max(0, x - 14 - w) : x + 14;
  return <div ref={ref} className="tip" role="status" style={{ left, top: top + 6 }}>{children}</div>;
}

export interface Bar {
  id: string | number;
  /** written under the bar */
  label: string;
  value: number | null;
  /** still to come: drawn as an outline */
  expected?: boolean;
  tip: ReactNode;
}

/** Amounts per stretch of time. A bar never fills its slot, however few there are. */
export function BarPlot({ bars, format, height = 220, label, tickEvery }: { bars: Bar[]; format: (v: number) => string; height?: number; label: string; tickEvery?: number }) {
  const [box, W] = useWidth<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);
  const hint = useId();
  const H = height, T = 10, B = 24, R = 6;
  const hi = Math.max(...bars.map((b) => b.value ?? 0), 0);
  useEffect(() => { setAt(null); }, [bars.length]);
  if (!bars.length || hi <= 0) return <div ref={box} className="empty" style={{ padding: "28px 0" }}>No readings in this period.</div>;
  const ticks = niceTicks(0, hi, 3);
  const top = ticks[ticks.length - 1];
  const tick = tickText(format);
  const L = Math.ceil(Math.max(...ticks.map((v) => tick(v).length)) * 6.7) + 10;
  const slot = (W - L - R) / bars.length;
  const bw = Math.max(2, Math.min(24, slot - 2, slot * 0.72));
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  // as many labels as fit without touching
  const every = tickEvery ?? Math.max(1, Math.ceil((Math.max(...bars.map((b) => b.label.length)) * 6.7 + 14) / Math.max(1, slot)));
  const b = at !== null ? bars[at] : null;
  const keys = (e: KeyboardEvent) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (move) { e.preventDefault(); setAt((i) => Math.min(bars.length - 1, Math.max(0, (i ?? (move > 0 ? -1 : bars.length)) + move))); } else if (e.key === "Escape") setAt(null);
  };
  return (
    <div ref={box} className="plot" style={{ minHeight: H }}>
      {W > 80 && (
        <svg width={W} height={H} role="img" tabIndex={0} aria-label={label} aria-describedby={hint} onPointerLeave={() => setAt(null)} onKeyDown={keys} onBlur={() => setAt(null)}>
          {ticks.map((v) => <g key={v}><line x1={L} x2={W - R} y1={Math.round(y(v)) + 0.5} y2={Math.round(y(v)) + 0.5} className={v === 0 ? "base-line" : "grid-line"} /><text x={L - 8} y={y(v) + 3.5} textAnchor="end" className="axis">{tick(v)}</text></g>)}
          {bars.map((x, i) => {
            const cx = L + slot * i + slot / 2, v = x.value ?? 0;
            return (
              <g key={x.id} onPointerMove={() => setAt(i)} onPointerDown={() => setAt(i)}>
                <rect x={L + slot * i} y={T} width={slot} height={H - T} fill="transparent" />
                {v > 0 && <rect x={cx - bw / 2 + (x.expected ? 0.5 : 0)} y={y(v)} width={Math.max(1, bw - (x.expected ? 1 : 0))} height={Math.max(1, y(0) - y(v))} className={`ebar ${x.expected ? "expected" : ""} ${at === i ? "on" : ""}`} />}
                {i % every === 0 && <text x={cx} y={H - 7} textAnchor="middle" className="axis">{x.label}</text>}
              </g>
            );
          })}
        </svg>
      )}
      <span id={hint} className="sr-only">Use the left and right arrow keys to read single values.</span>
      {b && <Tip x={L + slot * (at as number) + slot / 2} width={W} top={0}>{b.tip}</Tip>}
    </div>
  );
}
