import type { Reading } from "@lumina/sdk";
import type { DailyRow, Store } from "./db.js";

// The Summary page: for every reading of every device, the lowest (and when), the average and the highest (and when) of each
// day. Polls are folded into one row per reading and day in memory and merged into the database every minute, so this costs a
// few hundred rows a day instead of a sample per poll. Readings that were already kept as minute history (power, inlet
// temperature, UPS voltage…) get their earlier days filled in from that history the first time they are seen.

type Meta = Pick<Reading, "label" | "kind" | "unit">;


/** Describes a metric key that a module reports through metrics() but not readings(); null means it is not summarised. */
export function describeMetric(moduleId: string, key: string): Meta | null {
  const [head, ...restParts] = key.split(":");
  const rest = restParts.join(":");
  switch (head) {
    case "power": return { label: "Power draw", kind: "power", unit: "W" };
    case "watts": return { label: "Load (estimated)", kind: "power", unit: "W" };
    case "temp":
      if (rest === "inlet") return { label: "Air intake", kind: "temperature", unit: "°C" };
      if (rest === "max") return { label: "Hottest sensor", kind: "temperature", unit: "°C" };
      return null;
    case "drive-temp": return rest === "max" ? { label: "Hottest drive", kind: "temperature", unit: "°C" } : null;
    case "fan":
      if (rest === "avg") return { label: "Fans, average", kind: "fan", unit: "%" };
      if (rest === "max") return { label: "Fastest fan", kind: "fan", unit: "%" };
      if (rest === "rpm") return { label: "Fans, average", kind: "fan", unit: "rpm" };
      return null;
    case "inputV": return { label: "Mains input voltage", kind: "voltage", unit: "V" };
    case "battery": return { label: "Battery charge", kind: "battery", unit: "%" };
    case "runtime": return { label: "Runtime on battery", kind: "runtime", unit: "min" };
    case "load":
      if (moduleId === "apcupsd" || moduleId === "nut") return { label: "Load", kind: "power", unit: "%" };
      return { label: "Load average", kind: "cpu", unit: "" };
    case "cpu": return { label: rest ? `CPU, ${rest}` : "CPU", kind: "cpu", unit: "%" };
    case "mem": return { label: rest ? `RAM, ${rest}` : "Memory used", kind: "memory", unit: "%" };
    case "rootfs": return { label: `Root disk, ${rest}`, kind: "storage", unit: "%" };
    case "storage": {
      const [name, node] = rest.split("@");
      return { label: node ? `${name} (${node})` : name, kind: "storage", unit: "%" };
    }
    case "traffic": return { label: rest === "in" ? "Traffic in" : "Traffic out", kind: "traffic", unit: "bit/s" };
    case "if": {
      const dir = rest.endsWith(":in") ? "in" : rest.endsWith(":out") ? "out" : null;
      return dir ? { label: `${rest.slice(0, rest.lastIndexOf(":"))} ${dir}`, kind: "traffic", unit: "bit/s" } : null;
    }
    case "rtt": return { label: rest === "avg" ? "Round trip, average" : `Round trip, ${rest}`, kind: "latency", unit: "ms" };
    case "loss": return { label: `Packet loss, ${rest}`, kind: "loss", unit: "%" };
    case "speed":
      if (rest === "down") return { label: "Download speed", kind: "speed", unit: "Mbit/s" };
      if (rest === "up") return { label: "Upload speed", kind: "speed", unit: "Mbit/s" };
      if (rest === "latency") return { label: "Speed test latency", kind: "latency", unit: "ms" };
      return null;
    case "resp": return { label: rest, kind: "response", unit: "ms" };
    case "response": return rest === "avg" ? { label: "All monitors, average", kind: "response", unit: "ms" } : null;
    case "clients": return rest === "total" ? { label: "Clients", kind: "clients", unit: "" } : null;
    case "connections": return { label: `Tunnel ${rest}, connections`, kind: "other", unit: "" };
    default: return null;
  }
}

// ---- days in the site's time zone ---------------------------------------------------------------------------------------

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function parts(tsMs: number, tz: string | null) {
  const id = tz ?? "";
  let f = fmtCache.get(id);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz ?? undefined, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    fmtCache.set(id, f);
  }
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(tsMs)) if (p.type !== "literal") o[p.type] = Number(p.value);
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** "2026-12-10" for a moment, in the given time zone (the server's own when null). */
export function dayOf(tsMs: number, tz: string | null): string {
  const p = parts(tsMs, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** The moment (ms) a day starts in the given time zone. */
export function dayStart(day: string, tz: string | null): number {
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d);
  const offset = (t: number) => { const p = parts(t, tz); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000; };
  let t = guess - offset(guess);
  t = guess - offset(t);
  return t;
}

/** What the hour hand shows at a moment, in the given time zone. */
export const hourOf = (tsMs: number, tz: string | null): number => parts(tsMs, tz).hour;

/** The moment (seconds) at which a clock there shows this hour on that day. */
export function atHour(day: string, hour: number, tz: string | null): number {
  const t = dayStart(day, tz) + hour * 3_600_000;
  // a day on which the clocks are changed has 23 or 25 hours
  return Math.floor((t - (hourOf(t, tz) - hour) * 3_600_000) / 1000);
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// ---- recording ----------------------------------------------------------------------------------------------------------

export const POLLS_KEY = "_polls";

export class DailyStats {
  private pending = new Map<string, DailyRow>();
  private known: Set<string>;

  constructor(private store: Store, private tz: () => string | null) {
    this.known = this.loadKnown();
  }

  private loadKnown() {
    return new Set(this.store.daily.pairs().map((p) => `${p.i}\u0000${p.k}`));
  }

  private add(instanceId: string, key: string, meta: Meta, value: number, tsMs: number) {
    const day = dayOf(tsMs, this.tz());
    const ts = Math.floor(tsMs / 1000);
    const id = `${instanceId}\u0000${key}\u0000${day}`;
    const r = this.pending.get(id);
    if (!r) {
      this.pending.set(id, { instanceId, key, day, label: meta.label, kind: meta.kind, unit: meta.unit, min: value, minAt: ts, max: value, maxAt: ts, sum: value, count: 1, firstAt: ts, lastAt: ts });
      return;
    }
    r.label = meta.label; r.kind = meta.kind; r.unit = meta.unit;
    if (value < r.min) { r.min = value; r.minAt = ts; }
    if (value > r.max) { r.max = value; r.maxAt = ts; }
    r.sum += value; r.count += 1; r.lastAt = ts;
  }

  /** One successful poll: its readings, plus the metrics the core can describe that the module did not list as readings. */
  record(instanceId: string, moduleId: string, readings: Reading[], metrics: Record<string, number>, nowMs = Date.now()) {
    const all: Reading[] = readings.filter((r) => typeof r.value === "number" && Number.isFinite(r.value) && r.key && !r.key.startsWith("_"));
    const listed = new Set(all.map((r) => r.key));
    for (const [key, value] of Object.entries(metrics)) {
      if (listed.has(key) || typeof value !== "number" || !Number.isFinite(value)) continue;
      const meta = describeMetric(moduleId, key);
      if (meta) all.push({ key, ...meta, value });
    }
    for (const r of all) {
      const pair = `${instanceId}\u0000${r.key}`;
      if (!this.known.has(pair)) {
        this.known.add(pair);
        this.backfill(instanceId, r.key, r, nowMs);
      }
      this.add(instanceId, r.key, r, r.value, nowMs);
    }
  }

  /** Whether a poll worked (0) or failed (1): its daily average is the share of failed polls. */
  recordPoll(instanceId: string, ok: boolean, nowMs = Date.now()) {
    this.known.add(`${instanceId}\u0000${POLLS_KEY}`);
    this.add(instanceId, POLLS_KEY, { label: "Failed checks", kind: "other", unit: "" }, ok ? 0 : 1, nowMs);
  }

  /** Earlier days of a reading, from the minute history kept for sparklines (so the lows and highs are of minute averages). */
  private backfill(instanceId: string, key: string, meta: Meta, nowMs: number) {
    const rows = this.store.metrics.since(instanceId, key, 0);
    if (!rows.length) return;
    const nowS = Math.floor(nowMs / 1000);
    const byDay = new Map<string, DailyRow>();
    for (const { ts, value } of rows) {
      if (ts >= nowS - 60) continue; // the current minute is still counted live
      const day = dayOf(ts * 1000, this.tz());
      const r = byDay.get(day);
      if (!r) { byDay.set(day, { instanceId, key, day, label: meta.label, kind: meta.kind, unit: meta.unit, min: value, minAt: ts, max: value, maxAt: ts, sum: value, count: 1, firstAt: ts, lastAt: ts }); continue; }
      if (value < r.min) { r.min = value; r.minAt = ts; }
      if (value > r.max) { r.max = value; r.maxAt = ts; }
      r.sum += value; r.count += 1; r.lastAt = Math.max(r.lastAt, ts); r.firstAt = Math.min(r.firstAt, ts);
    }
    this.store.daily.merge([...byDay.values()]);
  }

  flush() {
    if (!this.pending.size) return;
    const rows = [...this.pending.values()];
    this.pending.clear();
    this.store.daily.merge(rows);
  }

  /** After a rename or delete the stored pairs changed under us. */
  reload() {
    this.flush();
    this.known = this.loadKnown();
  }

  forget(instanceId: string) {
    for (const id of [...this.pending.keys()]) if (id.startsWith(`${instanceId}\u0000`)) this.pending.delete(id);
    for (const p of [...this.known]) if (p.startsWith(`${instanceId}\u0000`)) this.known.delete(p);
  }
}

// ---- the summary ---------------------------------------------------------------------------------------------------------

export interface SummaryReading {
  key: string; label: string; kind: string; unit: string;
  min: number; minAt: number; max: number; maxAt: number; mean: number;
  firstAt: number; lastAt: number;
  /** Energy used over the period, for power readings in watts (average × time covered, per day). */
  kwh?: number;
  days: { day: string; min: number; mean: number; max: number }[];
}

export interface SummaryDevice {
  instanceId: string;
  moduleId: string | null;
  readings: SummaryReading[];
  checks: { total: number; failed: number };
  problems: { critical: number; warning: number; info: number };
  activeNow: { critical: number; warning: number; info: number };
}

export function buildSummary(opts: {
  store: Store; from: string; to: string; tz: string | null;
  instances: { instanceId: string; moduleId: string }[];
  active: { instanceId: string; severity: string }[];
}) {
  const { store, from, to, tz } = opts;
  const rows = store.daily.range(from, to);
  const devices = new Map<string, SummaryDevice>();
  const order = new Map(opts.instances.map((i, n) => [i.instanceId, n]));
  const device = (id: string) => {
    let d = devices.get(id);
    if (!d) {
      d = { instanceId: id, moduleId: opts.instances.find((i) => i.instanceId === id)?.moduleId ?? null, readings: [], checks: { total: 0, failed: 0 }, problems: { critical: 0, warning: 0, info: 0 }, activeNow: { critical: 0, warning: 0, info: 0 } };
      devices.set(id, d);
    }
    return d;
  };
  for (const i of opts.instances) device(i.instanceId);

  const grouped = new Map<string, DailyRow[]>();
  for (const r of rows) {
    const id = `${r.instanceId}\u0000${r.key}`;
    const g = grouped.get(id);
    if (g) g.push(r); else grouped.set(id, [r]);
  }
  for (const list of grouped.values()) {
    const first = list[0];
    if (!order.has(first.instanceId)) continue; // a device that has been removed
    const d = device(first.instanceId);
    if (first.key === POLLS_KEY) {
      for (const r of list) { d.checks.total += r.count; d.checks.failed += Math.round(r.sum); }
      continue;
    }
    const last = list[list.length - 1];
    let min = first, max = first, sum = 0, count = 0, kwh = 0;
    for (const r of list) {
      if (r.min < min.min) min = r;
      if (r.max > max.max) max = r;
      sum += r.sum; count += r.count;
      if (last.unit === "W") kwh += (r.sum / r.count) * Math.max(0, r.lastAt - r.firstAt) / 3600 / 1000;
    }
    d.readings.push({
      key: first.key, label: last.label, kind: last.kind, unit: last.unit,
      min: min.min, minAt: min.minAt, max: max.max, maxAt: max.maxAt, mean: sum / count,
      firstAt: Math.min(...list.map((r) => r.firstAt)), lastAt: Math.max(...list.map((r) => r.lastAt)),
      ...(last.unit === "W" ? { kwh } : {}),
      days: list.map((r) => ({ day: r.day, min: r.min, mean: r.sum / r.count, max: r.max })),
    });
  }

  const startS = Math.floor(dayStart(from, tz) / 1000);
  const endS = Math.floor(dayStart(addDays(to, 1), tz) / 1000);
  for (const e of store.daily.eventCounts(startS, endS)) {
    if (!order.has(e.i)) continue;
    const p = device(e.i).problems;
    if (e.s === "critical" || e.s === "warning" || e.s === "info") p[e.s] += e.n;
  }
  for (const a of opts.active) {
    if (!order.has(a.instanceId)) continue;
    const p = device(a.instanceId).activeNow;
    if (a.severity === "critical" || a.severity === "warning" || a.severity === "info") p[a.severity] += 1;
  }

  const list = [...devices.values()].filter((d) => order.has(d.instanceId)).sort((a, b) => (order.get(a.instanceId) ?? 0) - (order.get(b.instanceId) ?? 0));
  for (const d of list) d.readings.sort((a, b) => a.kind.localeCompare(b.kind) || a.label.localeCompare(b.label, undefined, { numeric: true }));
  return { from, to, tz, firstDay: store.daily.firstDay(), devices: list };
}

export interface UptimeRow { instanceId: string; name: string; /** share of checks that were answered, 0 to 100 */ pct: number; days: { day: string; pct: number }[] }
/** How often each network check was answered, per day and over the whole stretch (from the daily averages, which outlive the minute history). */
export function buildUptime(store: Store, from: string, to: string, instances: Set<string>): UptimeRow[] {
  const acc = new Map<string, UptimeRow & { sum: number; count: number }>();
  for (const r of store.daily.range(from, to)) {
    if (!r.key.startsWith("loss:") || !instances.has(r.instanceId)) continue;
    const id = `${r.instanceId}\u0000${r.key}`;
    const a = acc.get(id) ?? { instanceId: r.instanceId, name: r.key.slice(5), pct: 100, days: [], sum: 0, count: 0 };
    a.sum += r.sum; a.count += r.count;
    a.days.push({ day: r.day, pct: 100 - r.sum / Math.max(1, r.count) });
    acc.set(id, a);
  }
  return [...acc.values()].map(({ sum, count, ...a }) => ({ ...a, pct: 100 - sum / Math.max(1, count) }));
}
