import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "../components/Icons";
import { InShort } from "../components/InShort";
import { Section } from "../components/Section";
import { api, type SummaryDevice, type SummaryReading, type SummaryResult } from "../api";
import { bitrate, clockTime, kwhText } from "../format";

// Everything Lumina has measured over a day or a stretch of days: for each reading of each device its lowest (and when), its
// average and its highest (and when), with the problems raised and the checks that failed per device.

type Range = "today" | "yesterday" | "7d" | "30d" | "day";
const RANGES: [Range, string][] = [["today", "Today"], ["yesterday", "Yesterday"], ["7d", "7 days"], ["30d", "30 days"], ["day", "Pick a day"]];

const KINDS: [string, string][] = [
  ["power", "Power"], ["temperature", "Temperatures"], ["voltage", "Voltages"], ["current", "Current"], ["fan", "Fans"],
  ["battery", "Battery"], ["runtime", "Runtime on battery"], ["cpu", "CPU and load"], ["memory", "Memory"], ["storage", "Storage used"],
  ["traffic", "Network traffic"], ["latency", "Round trips"], ["loss", "Packet loss"], ["speed", "Internet speed"],
  ["response", "Response times"], ["clients", "Clients"], ["other", "Other"],
];
// readings that are themselves a summary of other readings (kept for their longer history), left out of the averages
const DERIVED = new Set(["temp:max", "drive-temp:max", "fan:avg", "fan:max", "response:avg", "rtt:avg"]);

function addDays(day: string, n: number) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const dayName = (day: string, withYear = false) =>
  new Date(`${day}T12:00:00`).toLocaleDateString([], { weekday: withYear ? undefined : "short", day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}) });

function num(v: number, unit: string): string {
  if (unit === "bit/s") return bitrate(v);
  const a = Math.abs(v);
  const digits = unit === "" ? (a < 10 ? 2 : 1) : a === 0 || a >= 100 || Number.isInteger(v) ? 0 : a < 10 ? 1 : unit === "°C" || unit === "V" ? 1 : 0;
  return v.toLocaleString([], { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}
const withUnit = (v: number, unit: string) => (unit === "bit/s" ? bitrate(v) : `${num(v, unit)}${unit ? (unit === "%" || unit === "°C" ? unit : ` ${unit}`) : ""}`);

export function SummaryPage() {
  const [range, setRange] = useState<Range>("today");
  const [pick, setPick] = useState<string | null>(null);
  const [data, setData] = useState<SummaryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [device, setDevice] = useState<string>("");
  const today = data?.today ?? null;

  const period = useMemo((): [string, string] | null => {
    if (!today) return null;
    if (range === "today") return [today, today];
    if (range === "yesterday") { const y = addDays(today, -1); return [y, y]; }
    if (range === "7d") return [addDays(today, -6), today];
    if (range === "30d") return [addDays(today, -29), today];
    const d = pick ?? addDays(today, -1);
    return [d, d];
  }, [range, pick, today]);

  const load = useCallback(async () => {
    try {
      setData(await api.summary(period?.[0], period?.[1]));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [period?.[0], period?.[1]]);

  useEffect(() => { void load(); }, [load]);
  // while the period includes today the numbers keep moving; refresh them every minute
  useEffect(() => {
    if (!period || !today || period[1] < today) return;
    const t = window.setInterval(() => void load(), 60_000);
    return () => window.clearInterval(t);
  }, [load, period, today]);

  const oneDay = !!data && data.from === data.to;
  const when = (ts: number) => (oneDay ? clockTime(ts) : `${new Date(ts * 1000).toLocaleDateString([], { day: "numeric", month: "short" })} ${clockTime(ts)}`);
  const devices = (data?.devices ?? []).filter((d) => !device || d.instanceId === device);

  return (
    <div className="stack summary-page">
      <div className="page-title">
        <h1>Summary</h1><span className="grow" />
        {data?.firstDay && <span className="sub">Recording since {dayName(data.firstDay, true)}</span>}
      </div>

      <div className="row summary-controls">
        <div className="seg" role="group" aria-label="Period">
          {RANGES.map(([id, label]) => <button key={id} className={id === range ? "on" : ""} onClick={() => setRange(id)}>{label}</button>)}
        </div>
        {range === "day" && today && period && (
          <div className="row" style={{ gap: 6, marginBottom: 8 }}>
            <button className="btn" aria-label="Day before" title="Day before" onClick={() => setPick(addDays(period[0], -1))}><Icon name="chev-left" size={14} /></button>
            <input className="field" type="date" aria-label="Day" max={today} min={data?.firstDay ?? undefined} value={period[0]} onChange={(e) => e.target.value && setPick(e.target.value)} />
            <button className="btn" aria-label="Day after" title="Day after" disabled={period[0] >= today} onClick={() => setPick(addDays(period[0], 1))}><Icon name="chev-right" size={14} /></button>
          </div>
        )}
        <span className="grow" />
        {data && data.devices.length > 1 && (
          <label className="row" style={{ gap: 6, marginBottom: 8 }}>
            <span className="sub">Device</span>
            <select className="field" value={device} onChange={(e) => setDevice(e.target.value)}>
              <option value="">All devices</option>
              {data.devices.map((d) => <option key={d.instanceId} value={d.instanceId}>{d.instanceId}</option>)}
            </select>
          </label>
        )}
      </div>

      {error && <div className="error">{error}</div>}
      {!data && !error && <div className="panel empty">Loading…</div>}

      {data && (
        <>
          <div className="sub summary-period">
            {oneDay ? dayName(data.from, true) : `${dayName(data.from, true)} to ${dayName(data.to, true)}`}
            {data.to === data.today && " · so far, updated every minute"}
            {data.tz ? ` · days run midnight to midnight, ${data.tz}` : ""}
          </div>
          {!device && <InShort from={data.from} to={data.to} live={data.to === data.today} />}
          <Highlights devices={devices} when={when} />
          <ProblemsTable devices={devices} />
          {KINDS.map(([kind, title]) => {
            const rows = devices.flatMap((d) => d.readings.filter((r) => r.kind === kind).map((r) => ({ device: d.instanceId, r })));
            if (!rows.length) return null;
            return <KindSection key={kind} kind={kind} title={title} rows={rows} when={when} multiDay={!oneDay} single={devices.length === 1} />;
          })}
          {devices.every((d) => d.readings.length === 0) && <div className="panel empty">Nothing was measured in this period.</div>}
          <p className="hint summary-note">
            Lowest and highest are the single lowest and highest reading, with the time it was taken. Days before this page existed are built from the
            minute averages Lumina keeps for its charts, so a short spike on those days can look smaller than it was. Readings only this page keeps
            (each sensor, fan and power supply) start on the day Lumina was updated. A connected Lumina counts its own devices; here it shows only its problems.
          </p>
        </>
      )}
    </div>
  );
}

// ---- the numbers at the top ------------------------------------------------------------------------------------------

function Highlights({ devices, when }: { devices: SummaryDevice[]; when: (ts: number) => string }) {
  const all = devices.flatMap((d) => d.readings.map((r) => ({ device: d.instanceId, r })));
  const temps = all.filter((x) => x.r.kind === "temperature" && x.r.unit === "°C");
  const sensors = temps.filter((x) => !DERIVED.has(x.r.key));
  // a real sensor wins a tie with the "hottest sensor" history row, which only matters for days before sensors were kept
  const pickHot = (list: typeof temps) => list.reduce<(typeof temps)[number] | null>((a, x) => (!a || x.r.max > a.r.max ? x : a), null);
  const hotSensor = pickHot(sensors), hotAny = pickHot(temps);
  const hottest = hotSensor && hotAny && hotAny.r.max <= hotSensor.r.max ? hotSensor : hotAny;
  const coldest = sensors.reduce<(typeof temps)[number] | null>((a, x) => (!a || x.r.min < a.r.min ? x : a), null);
  const meanTemp = sensors.length ? sensors.reduce((a, x) => a + x.r.mean, 0) / sensors.length : null;

  // servers' own power draw where they report it; otherwise what a UPS estimates
  const draws = all.filter((x) => x.r.unit === "W" && x.r.key === "power");
  const power = draws.length ? draws : all.filter((x) => x.r.unit === "W" && x.r.key === "watts");
  const powerMean = power.reduce((a, x) => a + x.r.mean, 0);
  const peak = power.reduce<(typeof power)[number] | null>((a, x) => (!a || x.r.max > a.r.max ? x : a), null);
  const low = power.reduce<(typeof power)[number] | null>((a, x) => (!a || x.r.min < a.r.min ? x : a), null);
  const kwh = power.reduce((a, x) => a + (x.r.kwh ?? 0), 0);

  const mains = all.filter((x) => x.r.kind === "voltage" && x.r.unit === "V" && x.r.mean > 90);
  const vMin = mains.reduce<(typeof mains)[number] | null>((a, x) => (!a || x.r.min < a.r.min ? x : a), null);
  const vMax = mains.reduce<(typeof mains)[number] | null>((a, x) => (!a || x.r.max > a.r.max ? x : a), null);
  const vMean = mains.length ? mains.reduce((a, x) => a + x.r.mean, 0) / mains.length : null;

  const crit = devices.reduce((a, d) => a + d.problems.critical, 0);
  const warn = devices.reduce((a, d) => a + d.problems.warning, 0);
  const info = devices.reduce((a, d) => a + d.problems.info, 0);
  const withProblems = devices.filter((d) => d.problems.critical + d.problems.warning + d.problems.info > 0).length;
  const checks = devices.reduce((a, d) => a + d.checks.total, 0);
  const failed = devices.reduce((a, d) => a + d.checks.failed, 0);
  const where = (x: { device: string; r: SummaryReading }) => `${x.r.label} · ${x.device}`;

  return (
    <div className="kpis summary-kpis">
      <div className={`kpi ${crit ? "critical" : warn ? "warning" : "neutral"}`}>
        <div className="k-label">Alerts raised</div>
        <div className="k-value">{crit + warn + info}</div>
        <div className="k-sub">{crit + warn + info ? `${crit} critical · ${warn} warning${warn === 1 ? "" : "s"}${info ? ` · ${info} notice${info === 1 ? "" : "s"}` : ""} · on ${withProblems} device${withProblems === 1 ? "" : "s"}` : "none"}</div>
      </div>
      <div className={`kpi ${checks && failed / checks > 0.01 ? "warning" : "neutral"}`}>
        <div className="k-label">Checks answered</div>
        <div className="k-value">{checks ? num(((checks - failed) / checks) * 100, "%") : "—"}<small>%</small></div>
        <div className="k-sub">{checks ? `${failed.toLocaleString()} failed of ${checks.toLocaleString()}` : "no checks yet"}</div>
      </div>
      {power.length > 0 && (
        <div className="kpi neutral">
          <div className="k-label">{draws.length ? "Server power, average" : "UPS load, average"}</div>
          <div className="k-value">{num(powerMean, "W")}<small>W</small></div>
          <div className="k-sub">{kwh > 0 ? `≈ ${kwhText(kwh)} used` : ""}{power.length > 1 ? ` · ${power.length} devices together` : ""}</div>
        </div>
      )}
      {peak && low && (
        <div className="kpi neutral">
          <div className="k-label">Highest / lowest power</div>
          <div className="k-value">{num(peak.r.max, "W")}<small>/ {num(low.r.min, "W")} W</small></div>
          <div className="k-sub" title={`${where(peak)} · lowest ${where(low)}`}>highest {when(peak.r.maxAt)} · lowest {when(low.r.minAt)}{power.length > 1 ? ` · ${peak.device}` : ""}</div>
        </div>
      )}
      {hottest && (
        <div className={`kpi ${hottest.r.max >= 70 ? "warning" : "neutral"}`}>
          <div className="k-label">Hottest</div>
          <div className="k-value">{num(hottest.r.max, "°C")}<small>°C</small></div>
          <div className="k-sub" title={where(hottest)}>{where(hottest)} · {when(hottest.r.maxAt)}</div>
        </div>
      )}
      {coldest && (
        <div className="kpi neutral">
          <div className="k-label">Coldest</div>
          <div className="k-value">{num(coldest.r.min, "°C")}<small>°C</small></div>
          <div className="k-sub" title={where(coldest)}>{where(coldest)} · {when(coldest.r.minAt)}</div>
        </div>
      )}
      {meanTemp !== null && (
        <div className="kpi neutral">
          <div className="k-label">Average temperature</div>
          <div className="k-value">{num(meanTemp, "°C")}<small>°C</small></div>
          <div className="k-sub">across {sensors.length} sensor{sensors.length === 1 ? "" : "s"}</div>
        </div>
      )}
      {vMin && vMax && vMean !== null && (
        <div className={`kpi ${vMin.r.min < 200 || vMax.r.max > 250 ? "warning" : "neutral"}`}>
          <div className="k-label">Mains voltage</div>
          <div className="k-value">{num(vMin.r.min, "V")}–{num(vMax.r.max, "V")}<small>V</small></div>
          <div className="k-sub" title={`lowest ${where(vMin)} · highest ${where(vMax)}`}>average {num(vMean, "V")} V · lowest {when(vMin.r.minAt)} · highest {when(vMax.r.maxAt)}</div>
        </div>
      )}
    </div>
  );
}

// ---- problems and checks per device ---------------------------------------------------------------------------------

function ProblemsTable({ devices }: { devices: SummaryDevice[] }) {
  return (
    <Section id="summary-problems" title="Problems and checks per device" count={devices.length}>
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Device</th><th className="num">Critical</th><th className="num">Warnings</th><th className="num">Notices</th><th className="num">Still open</th><th className="num">Checks</th><th className="num">Failed</th><th className="num">Answered</th><th className="num">Readings</th></tr>
          </thead>
          <tbody>
            {devices.map((d) => {
              const open = d.activeNow.critical + d.activeNow.warning + d.activeNow.info;
              const pct = d.checks.total ? ((d.checks.total - d.checks.failed) / d.checks.total) * 100 : null;
              return (
                <tr key={d.instanceId}>
                  <td>{d.instanceId}</td>
                  <td className={`num${d.problems.critical ? " bad" : ""}`}>{d.problems.critical}</td>
                  <td className={`num${d.problems.warning ? " warn" : ""}`}>{d.problems.warning}</td>
                  <td className="num">{d.problems.info}</td>
                  <td className={`num${d.activeNow.critical ? " bad" : d.activeNow.warning ? " warn" : ""}`}>{open}</td>
                  <td className="num">{d.checks.total.toLocaleString()}</td>
                  <td className={`num${d.checks.failed ? " warn" : ""}`}>{d.checks.failed.toLocaleString()}</td>
                  <td className="num">{pct === null ? "—" : `${num(pct, "%")}%`}</td>
                  <td className="num">{d.readings.length}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

// ---- one table per kind of reading ----------------------------------------------------------------------------------

function KindSection({ kind, title, rows, when, multiDay, single }: {
  kind: string; title: string; rows: { device: string; r: SummaryReading }[]; when: (ts: number) => string; multiDay: boolean; single: boolean;
}) {
  // bars share one scale per unit, so readings in the same unit can be compared at a glance
  const scale = new Map<string, { lo: number; hi: number }>();
  for (const { r } of rows) {
    const s = scale.get(r.unit);
    scale.set(r.unit, { lo: Math.min(s?.lo ?? Infinity, r.unit === "%" ? 0 : r.min), hi: Math.max(s?.hi ?? -Infinity, r.unit === "%" ? 100 : r.max) });
  }
  const energy = rows.some((x) => x.r.kwh !== undefined && !DERIVED.has(x.r.key));
  const top = rows.reduce((a, x) => (x.r.max > a.r.max && x.r.unit === rows[0].r.unit ? x : a), rows[0]);
  const meta = `${rows.length} reading${rows.length === 1 ? "" : "s"}${rows.every((x) => x.r.unit === rows[0].r.unit) ? ` · highest ${withUnit(top.r.max, top.r.unit)}` : ""}`;
  let lastDevice = "";
  return (
    // a long list starts closed, with the number that matters in its title: eleven screens of tables is not a summary
    <Section id={`summary-${kind}`} title={title} meta={meta} defaultCollapsed={!single && rows.length > 8}>
      <div className="table-wrap">
        <table className="summary-table">
          <colgroup><col className="c-name" /><col className="c-num" /><col className="c-num" /><col className="c-num" /><col />{multiDay && <col className="c-days" />}{energy && <col className="c-num" />}</colgroup>
          <thead>
            <tr>
              <th>Reading</th><th className="num">Lowest</th><th className="num">Average</th><th className="num">Highest</th>
              <th className="srange-h" aria-hidden="true" />{multiDay && <th>Each day</th>}{energy && <th className="num">Energy</th>}
            </tr>
          </thead>
          <tbody>
            {rows.flatMap(({ device, r }) => {
              const out = [];
              if (!single && device !== lastDevice) {
                lastDevice = device;
                out.push(<tr key={`h-${device}`} className="summary-dev"><td colSpan={5 + (multiDay ? 1 : 0) + (energy ? 1 : 0)}>{device}</td></tr>);
              }
              const s = scale.get(r.unit)!;
              out.push(
                <tr key={`${device}-${r.key}`}>
                  <td className={DERIVED.has(r.key) ? "sub" : ""}>{r.label}</td>
                  <td className="num">{withUnit(r.min, r.unit)}<span className="sub summary-at">{when(r.minAt)}</span></td>
                  <td className="num">{withUnit(r.mean, r.unit)}</td>
                  <td className="num">{withUnit(r.max, r.unit)}<span className="sub summary-at">{when(r.maxAt)}</span></td>
                  <td className="srange-c"><RangeBar r={r} lo={s.lo} hi={s.hi} /></td>
                  {multiDay && <td><DaySpark days={r.days} unit={r.unit} /></td>}
                  {energy && <td className="num">{r.kwh !== undefined && !DERIVED.has(r.key) ? (r.kwh >= 0.005 ? kwhText(r.kwh) : "under 0.01 kWh") : ""}</td>}
                </tr>,
              );
              return out;
            })}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

/** Lowest to highest as a band on the section's shared scale, with the average as a tick. */
function RangeBar({ r, lo, hi }: { r: SummaryReading; lo: number; hi: number }) {
  const span = hi - lo || 1;
  const x = (v: number) => `${Math.max(0, Math.min(100, ((v - lo) / span) * 100))}%`;
  return (
    <span className="srange" title={`${withUnit(r.min, r.unit)} to ${withUnit(r.max, r.unit)}, average ${withUnit(r.mean, r.unit)}`}>
      <i style={{ left: x(r.min), width: `max(2px, calc(${x(r.max)} - ${x(r.min)}))` }} />
      <b style={{ left: x(r.mean) }} />
    </span>
  );
}

/** Each day's highest (line) and lowest (faint line) over the period. */
function DaySpark({ days, unit }: { days: SummaryReading["days"]; unit: string }) {
  if (days.length < 2) return <span className="sub">{days.length ? "one day" : ""}</span>;
  const W = 96, H = 22;
  const lo = Math.min(...days.map((d) => d.min)), hi = Math.max(...days.map((d) => d.max));
  const span = hi - lo || 1;
  const pts = (f: (d: SummaryReading["days"][number]) => number) => days.map((d, i) => `${(i / (days.length - 1)) * W},${H - 2 - ((f(d) - lo) / span) * (H - 4)}`).join(" ");
  return (
    <svg className="dayspark" viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`Daily highest from ${withUnit(days[0].max, unit)} to ${withUnit(days[days.length - 1].max, unit)}`}>
      <title>{days.map((d) => `${d.day}: ${withUnit(d.min, unit)} – ${withUnit(d.max, unit)}`).join("\n")}</title>
      <polyline points={pts((d) => d.min)} className="lo" />
      <polyline points={pts((d) => d.max)} className="hi" />
    </svg>
  );
}
