import { useContext, useEffect, useState } from "react";
import { api } from "../api";
import { RemoteView, useLumina } from "../context";
import { bitrate, mbps } from "../format";
import { TimePlot, type Line, type Point } from "./plot";
import { Section } from "./Section";
import { UnitToggle, useSpeedUnit } from "./UnitToggle";

export const RANGES = ["1h", "6h", "24h", "7d", "30d", "90d", "1y"] as const;
export type Range = (typeof RANGES)[number];
/** how long each range is, and how much time one point of it covers (the server's own steps) */
export const RANGE_S: Record<Range, { seconds: number; step: number }> = {
  "1h": { seconds: 3600, step: 60 }, "6h": { seconds: 6 * 3600, step: 300 }, "24h": { seconds: 86400, step: 600 }, "7d": { seconds: 7 * 86400, step: 3600 }, "30d": { seconds: 30 * 86400, step: 14_400 },
  "90d": { seconds: 90 * 86400, step: 86_400 }, "1y": { seconds: 365 * 86400, step: 86_400 },
};
export const RANGE_NAME: Record<Range, string> = { "1h": "1 hour", "6h": "6 hours", "24h": "24 hours", "7d": "7 days", "30d": "30 days", "90d": "90 days", "1y": "year" };

/** `ready` is false while what is shown still belongs to the previous choice: charts keep their frame and fade instead of jumping. */
export function useMetrics(instanceId: string, keys: string[], range: Range, refreshMs = 60_000) {
  const [series, setSeries] = useState<Record<string, Point[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [got, setGot] = useState("");
  const k = keys.join(",");
  const want = `${instanceId}|${k}|${range}`;
  const far = useContext(RemoteView), via = far?.via, device = far?.device;
  useEffect(() => {
    if (!k) return;
    let alive = true;
    const load = () =>
      api.metrics(instanceId, k.split(","), range, via !== undefined && device !== undefined ? { via, device } : null)
        .then((r) => alive && (setSeries(r.series), setGot(want), setError(null)))
        .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    void load();
    const t = setInterval(load, refreshMs);
    return () => { alive = false; clearInterval(t); };
  }, [instanceId, k, range, refreshMs, via, device]);
  return { series, error, ready: got === want };
}

/** "@bps" values are bits per second and "@mbps" megabits per second; both follow the Mbit/s | MB/s switch. */
export const SPEED_UNITS = new Set(["@bps", "@mbps"]);
interface Described { label: string; unit: string }
const FIXED: Record<string, Described> = {
  load: { label: "Load", unit: "%" }, battery: { label: "Battery charge", unit: "%" }, runtime: { label: "Runtime remaining", unit: " min" },
  inputV: { label: "Input voltage", unit: " V" }, watts: { label: "Estimated draw", unit: " W" },
  power: { label: "Power draw", unit: " W" }, "temp:max": { label: "Hottest sensor", unit: "°C" }, "temp:inlet": { label: "Inlet temperature", unit: "°C" },
  "fan:avg": { label: "Average fan speed", unit: "%" }, "fan:max": { label: "Fastest fan", unit: "%" }, "fan:rpm": { label: "Average fan speed", unit: " rpm" }, "drive-temp:max": { label: "Hottest drive", unit: "°C" },
  "guests:running": { label: "Running guests", unit: "" }, "guests:total": { label: "Total guests", unit: "" },
  "monitors:up": { label: "Monitors up", unit: "" }, "monitors:down": { label: "Monitors down", unit: "" }, "response:avg": { label: "Average response", unit: " ms" },
  "tunnels:healthy": { label: "Healthy tunnels", unit: "" }, "tunnels:total": { label: "Total tunnels", unit: "" },
  "traffic:in": { label: "Traffic in (all links)", unit: "@bps" }, "traffic:out": { label: "Traffic out (all links)", unit: "@bps" },
  "speed:down": { label: "Internet download", unit: "@mbps" }, "speed:up": { label: "Internet upload", unit: "@mbps" }, "speed:latency": { label: "Speed test response", unit: " ms" },
  "rtt:avg": { label: "Average latency", unit: " ms" }, "net:up": { label: "Checks up", unit: "" }, "net:down": { label: "Checks down", unit: "" },
  mem: { label: "Memory used", unit: "%" }, cpu: { label: "CPU", unit: "%" },
  "hostnames:up": { label: "Hostnames up", unit: "" }, "hostnames:total": { label: "Hostnames", unit: "" }, "cert:min-days": { label: "First certificate runs out in", unit: " days" }, "access:denied1h": { label: "Refused logins in an hour", unit: "" }, "devices:online": { label: "Devices online", unit: "" }, "devices:total": { label: "Devices", unit: "" }, "alerts:critical": { label: "Critical alerts", unit: "" }, "alerts:total": { label: "All alerts", unit: "" },
  "clients:wifi": { label: "Wi-Fi clients", unit: "" }, "clients:wired": { label: "Wired clients", unit: "" }, "clients:guest": { label: "Guest clients", unit: "" }, "clients:total": { label: "Clients", unit: "" }, "wan:up": { label: "Internet up (1 = yes)", unit: "" },
};
const PREFIXED: [string, string, string][] = [
  ["gcpu:", "Processor use", " cores"],
  ["cpu:", "CPU", "%"], ["mem:", "Memory", "%"], ["rootfs:", "Root disk", "%"], ["storage:", "Storage", "%"],
  ["resp:", "Response", " ms"], ["connections:", "Connections", ""], ["clients:", "Wi-Fi clients", ""],
];

export function describeMetric(key: string): Described {
  if (FIXED[key]) return FIXED[key];
  const link = /^if:(.+):(in|out)$/.exec(key);
  if (link) return { label: `${link[1]} · ${link[2] === "in" ? "download (in)" : "upload (out)"}`, unit: "@bps" };
  const loss = /^loss:(.+)$/.exec(key);
  if (loss) return { label: `Packet loss · ${loss[1]}`, unit: "%" };
  const rtt = /^rtt:(.+)$/.exec(key);
  if (rtt) return { label: `Latency · ${rtt[1]}`, unit: " ms" };
  const pushed = /^push:(.+)$/.exec(key);
  if (pushed) return { label: `Pushed value · ${pushed[1]}`, unit: "" };
  for (const [p, label, unit] of PREFIXED) if (key.startsWith(p)) return { label: `${label} · ${key.slice(p.length)}`, unit };
  return { label: key, unit: "" };
}

export function fmt(v: number, unit: string) {
  if (unit === "@bps") return bitrate(v);
  if (unit === "@mbps") return mbps(v);
  const a = Math.abs(v), whole = Math.abs(v - Math.round(v)) < 1e-6;
  // enough digits to tell neighbouring axis values apart (0.25, 1.25), no more
  const digits = whole || a >= 100 ? 0 : a >= 10 || Math.abs(v * 10 - Math.round(v * 10)) < 1e-6 ? 1 : 2;
  return `${v.toFixed(digits)}${unit}`;
}

/** Tiny trend line for a tile. */
export function Spark({ instanceId, metric, range = "1h", unit = "" }: { instanceId: string; metric: string; range?: Range; unit?: string }) {
  const { series } = useMetrics(instanceId, [metric], range, 60_000);
  const pts = series[metric] ?? [];
  if (pts.length < 2) return <div className="spark empty" aria-hidden />;
  const vals = pts.map((p) => p[1]);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  // A room that goes from 24 to 25 °C is steady, and has to look steady: small movements are not blown up to the full height.
  const calm = { "°C": 6, "%": 10 }[unit] ?? Math.max(Math.abs(hi) * 0.12, 1e-9);
  const span = Math.max(hi - lo, calm);
  const t0 = pts[0][0], t1 = pts[pts.length - 1][0] || t0 + 1;
  const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * 100;
  const y = (v: number) => 28 - ((v - lo + (span - (hi - lo)) / 2) / span) * 24;
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ");
  return (
    <svg className="spark" viewBox="0 0 100 30" preserveAspectRatio="none" role="img" aria-label={`${describeMetric(metric).label} over the last ${range}`}>
      <title>{`${describeMetric(metric).label}: now ${fmt(vals[vals.length - 1], unit)}, min ${fmt(lo, unit)}, max ${fmt(hi, unit)} (last ${range})`}</title>
      <path d={`${line} L100,30 L0,30 Z`} className="spark-area" />
      <path d={line} className="spark-line" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** One reading over time, with its lowest and highest as a band. */
export function MetricChart({ points, unit, range, name = "History", dim }: { points: Point[]; unit: string; range: Range; name?: string; dim?: boolean }) {
  useSpeedUnit();
  const now = Math.floor(Date.now() / 1000);
  const { seconds, step } = RANGE_S[range];
  // what there is decides the width when it is much younger than the period asked for
  const first = points[0]?.[0] ?? now;
  return <TimePlot lines={[{ id: "v", label: name, points }]} format={(v) => fmt(v, unit)} step={step} from={first - (now - seconds) > seconds * 0.5 ? undefined : now - seconds} to={now} dim={dim} label={`${name}, last ${RANGE_NAME[range]}`} />;
}

function PairChart({ lines, unit, range, dim, name }: { lines: Line[]; unit: string; range: Range; dim: boolean; name: string }) {
  useSpeedUnit();
  const now = Math.floor(Date.now() / 1000), { seconds, step } = RANGE_S[range], first = lines[0].points[0]?.[0] ?? now;
  return <TimePlot lines={lines} format={(v) => fmt(v, unit)} step={step} from={first - (now - seconds) > seconds * 0.5 ? undefined : now - seconds} to={now} dim={dim} label={`${name}, last ${RANGE_NAME[range]}`} />;
}

/** Collapsible per-instance history: pick a metric and a time range. */
export function HistorySection({ instanceId, prefer }: { instanceId: string; prefer?: string[] }) {
  const [keys, setKeys] = useState<string[] | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [range, setRange] = useState<Range>("1h");

  return (
    <Section id={`history:${instanceId}`} title="History" defaultCollapsed>
      <HistoryBody instanceId={instanceId} prefer={prefer} keys={keys} setKeys={setKeys} keyName={key} setKey={setKey} range={range} setRange={setRange} />
    </Section>
  );
}

/** The names of a Proxmox's guests: their readings are kept by number. */
function useGuestNames(instanceId: string): Map<number, string> {
  const far = useContext(RemoteView), inst = useLumina().instances.find((i) => i.instanceId === instanceId);
  return new Map(((((far ? far.data : inst?.data) as { guests?: { vmid: number; name: string }[] } | null)?.guests) ?? []).map((g) => [g.vmid, g.name]));
}

interface BodyProps {
  instanceId: string;
  prefer?: string[];
  keys: string[] | null;
  setKeys: (k: string[]) => void;
  keyName: string | null;
  setKey: (k: string) => void;
  range: Range;
  setRange: (r: Range) => void;
}

/** One thing to look at over time. Two readings that belong together (in and out, down and up) are one choice with two lines. */
interface Choice { id: string; label: string; group: string; keys: string[]; names?: [string, string] }
const PAIRS: [RegExp, (m: RegExpExecArray) => Omit<Choice, "keys"> & { names: [string, string] }][] = [
  [/^if:(.+):(in|out)$/, (m) => ({ id: `if:${m[1]}`, label: m[1], group: "Links", names: ["In", "Out"] })],
  [/^traffic:(in|out)$/, () => ({ id: "traffic", label: "All links together", group: "Links", names: ["In", "Out"] })],
  [/^speed:(down|up)$/, () => ({ id: "speed", label: "Internet speed", group: "Overall", names: ["Download", "Upload"] })],
];
const GROUPS: [RegExp, string][] = [[/^gcpu:/, "Processor use of guests"], [/^storage:/, "Storage"], [/^(cpu|mem|rootfs):/, "Hosts"], [/^resp:/, "Response time"], [/^rtt:(?!avg)/, "Latency"], [/^loss:/, "Packet loss"], [/^push:/, "Pushed values"], [/^clients:/, "Clients"], [/^connections:/, "Connections"]];
function choicesOf(keys: string[], nameOf: (k: string) => string): Choice[] {
  const out = new Map<string, Choice>();
  for (const k of keys) {
    const pair = PAIRS.map(([re, make]) => { const m = re.exec(k); return m && make(m); }).find(Boolean);
    if (pair) { const c = out.get(pair.id) ?? { ...pair, keys: [] }; c.keys = [...c.keys, k].sort((a, b) => Number(/:(out|up)$/.test(a)) - Number(/:(out|up)$/.test(b))); out.set(pair.id, c); continue; }
    const group = GROUPS.find(([re]) => re.test(k))?.[1] ?? "Overall";
    out.set(k, { id: k, label: group === "Overall" || group === "Hosts" ? nameOf(k) : nameOf(k).replace(/^[^·]*· /, ""), group, keys: [k] });
  }
  return [...out.values()].sort((a, b) => Number(b.group === "Overall") - Number(a.group === "Overall") || a.group.localeCompare(b.group) || a.label.localeCompare(b.label, undefined, { numeric: true }));
}

function HistoryBody({ instanceId, prefer, keys, setKeys, keyName, setKey, range, setRange }: BodyProps) {
  useSpeedUnit();
  const far = useContext(RemoteView), via = far?.via, device = far?.device;
  useEffect(() => {
    let alive = true;
    api.metricKeys(instanceId, via !== undefined && device !== undefined ? { via, device } : null).then((k) => {
      if (!alive) return;
      setKeys(k);
      if (!keyName) setKey(prefer?.find((p) => k.includes(p)) ?? k[0] ?? "");
    }).catch(() => alive && setKeys([]));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instanceId, via, device]);

  const guests = useGuestNames(instanceId);
  const nameOf = (k: string) => { const g = /^gcpu:(\d+)$/.exec(k); return g ? `Processor use · ${guests.get(Number(g[1])) ?? `guest ${g[1]}`}` : describeMetric(k).label; };
  const choices = choicesOf(keys ?? [], nameOf);
  const chosen = choices.find((c) => c.id === keyName || c.keys.includes(keyName ?? "")) ?? null;
  const { series, ready } = useMetrics(instanceId, chosen?.keys ?? [], range);
  // until the new choice has arrived, the chart that is there stays and fades a little
  const shown = chosen && chosen.keys.every((k) => series[k]) ? chosen.keys : Object.keys(series);
  const pts = shown.length ? series[shown[0]] ?? [] : [];
  const unit = shown.length ? describeMetric(shown[0]).unit : "";
  const vals = pts.map((p) => p[1]);

  if (keys === null) return <div className="empty">Loading…</div>;
  if (keys.length === 0) return <div className="empty">No history recorded yet — it starts after the first minute.</div>;

  return (
    <div style={{ padding: "8px 2px" }}>
      <div className="row" style={{ marginBottom: 10 }}>
        {choices.length > 8 ? (
          <select className="field" aria-label="What to show" value={chosen?.id ?? ""} onChange={(e) => setKey(e.target.value)}>
            {[...new Set(choices.map((c) => c.group))].map((g) => <optgroup key={g} label={g}>{choices.filter((c) => c.group === g).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</optgroup>)}
          </select>
        ) : (
          <div className="chips" style={{ margin: 0 }}>{choices.map((c) => <button key={c.id} className={`chip ${c === chosen ? "on" : ""}`} onClick={() => setKey(c.id)}>{c.label}</button>)}</div>
        )}
      <div className="seg" role="group" aria-label="Time range">
        {RANGES.map((r) => <button key={r} className={r === range ? "on" : ""} title={`Last ${RANGE_NAME[r]}`} onClick={() => setRange(r)}>{r}</button>)}
      </div>
        {SPEED_UNITS.has(unit) && <><span style={{ flex: 1 }} /><UnitToggle /></>}
      </div>
      {shown.length === 2 && chosen?.names
        ? <PairChart lines={shown.map((k, i) => ({ id: k, label: chosen.names![i], points: series[k] ?? [], ...(i ? { tone: "second" as const } : {}) }))} unit={unit} range={range} dim={!ready} name={chosen.label} />
        : <MetricChart points={pts} unit={unit} range={range} name={shown[0] ? nameOf(shown[0]) : undefined} dim={!ready} />}
      {vals.length > 0 && shown.length === 1 && (
        <div className="sub" style={{ display: "flex", gap: 16, flexWrap: "wrap", marginTop: 4 }}>
          <span>Now <b>{fmt(vals[vals.length - 1], unit)}</b></span>
          <span>Min <b>{fmt(Math.min(...pts.map((p) => p[2])), unit)}</b></span>
          <span>Avg <b>{fmt(vals.reduce((a, b) => a + b, 0) / vals.length, unit)}</b></span>
          <span>Max <b>{fmt(Math.max(...pts.map((p) => p[3])), unit)}</b></span>
        </div>
      )}
    </div>
  );
}
