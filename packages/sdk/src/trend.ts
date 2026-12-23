import type { ModuleMemory } from "./index.js";

/**
 * Remembers error counters that only matter when they grow (a drive's bad sectors, reads it could not recover), so a module can
 * say "this went up" even across restarts. A value is only written down when it is higher than ever before: these counters do
 * not go down in real life, and a drive that answers 0 once and 36 the next time has not suddenly gained 36 bad sectors.
 */
export type Counts = Record<string, number | null | undefined>;
export interface CountPoint { t: number; c: Record<string, number> }
export interface CountTrend {
  /** first reading (ms) */
  since: number;
  /** what went up in the last seven days: from the value it had before to the value now */
  rise: Record<string, { from: number; to: number }> | null;
  /** when it last went up (ms), while `rise` is set */
  riseAt: number | null;
  /** every change, oldest first; the first one is the first reading */
  points: CountPoint[];
}
interface Entry { seen: number; points: CountPoint[] }

export const RISE_WINDOW_MS = 7 * 86400_000;
const DAY = 86400_000;
const MAX_POINTS = 60;

export function countHistory(memory: ModuleMemory | undefined, name = "drive-counts") {
  const all: Record<string, Entry> = memory?.get<Record<string, Entry>>(name) ?? {};
  return {
    record(id: string, counts: Counts, now = Date.now()) {
      const known = Object.entries(counts).filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]));
      if (!id || !known.length) return;
      const e = (all[id] ??= { seen: 0, points: [] });
      const last = e.points[e.points.length - 1]?.c ?? {};
      const next = { ...last };
      for (const [k, v] of known) next[k] = Math.max(v, last[k] ?? v);
      const changed = !e.points.length || Object.keys(next).some((k) => next[k] !== last[k]);
      if (changed) {
        e.points.push({ t: now, c: next });
        // the first reading stays: it is what everything later is compared with
        if (e.points.length > MAX_POINTS) e.points.splice(1, e.points.length - MAX_POINTS);
      }
      if (!changed && now - e.seen < DAY) return;
      e.seen = now;
      for (const [k, x] of Object.entries(all)) if (now - x.seen > 400 * DAY) delete all[k];
      memory?.set(name, all);
    },
    trend(id: string, now = Date.now()): CountTrend | null {
      const pts = all[id]?.points;
      if (!pts?.length) return null;
      const start = now - RISE_WINDOW_MS;
      const base = [...pts].reverse().find((p) => p.t <= start) ?? pts[0];
      const cur = pts[pts.length - 1];
      const rise: Record<string, { from: number; to: number }> = {};
      // a counter that was not reported before has no earlier value to compare with
      for (const [k, to] of Object.entries(cur.c)) {
        const from = base.c[k] ?? pts.find((p) => p.c[k] !== undefined)!.c[k];
        if (to > from) rise[k] = { from, to };
      }
      const risen = Object.keys(rise);
      let riseAt: number | null = null;
      for (let i = pts.length - 1; i > 0 && risen.length && riseAt === null; i--) if (risen.some((k) => pts[i].c[k] > (pts[i - 1].c[k] ?? pts[i].c[k]))) riseAt = pts[i].t;
      return { since: pts[0].t, rise: riseAt === null ? null : rise, riseAt, points: pts.slice(-12) };
    },
  };
}

const NAMES: Record<string, [string, string]> = {
  defects: ["bad sector", "bad sectors"],
  uncorrected: ["read or write it could not recover", "reads or writes it could not recover"],
  iloUncorrected: ["read or write it could not recover", "reads or writes it could not recover"],
  pending: ["sector waiting to be replaced", "sectors waiting to be replaced"],
};
/** "19 → 24 reads or writes it could not recover, 0 → 2 bad sectors" */
export const describeRise = (rise: NonNullable<CountTrend["rise"]>) =>
  Object.entries(rise).map(([k, r]) => `${r.from} → ${r.to} ${NAMES[k]?.[r.to === 1 ? 0 : 1] ?? k}`).join(", ");
/** One announcement a day per drive, however often its counters move on that day. */
export const riseRev = (t: CountTrend) => new Date(t.riseAt ?? 0).toISOString().slice(0, 10);

/** From this many, a drive's errors are no longer "a few, normal for its age" but a sign that it is wearing out. */
export const MANY_ERRORS = 10;
export interface DriveErrors { defects?: number | null; pending?: number | null; uncorrected?: number | null }
/**
 * A drive's error counts in words, and what they say about it. Each count is judged by itself: the same sector can turn up in more
 * than one of them, so adding them would make a drive look worse than it is.
 */
export function driveWear(c: DriveErrors): { level: "none" | "few" | "many"; facts: string } {
  const { defects, pending, uncorrected } = { defects: c.defects ?? 0, pending: c.pending ?? 0, uncorrected: c.uncorrected ?? 0 };
  const facts = [
    defects ? `${defects} bad sector${defects === 1 ? "" : "s"} replaced with spares` : null,
    pending ? `${pending} sector${pending === 1 ? "" : "s"} waiting to be replaced` : null,
    uncorrected ? `${uncorrected} read${uncorrected === 1 ? "" : "s"} or write${uncorrected === 1 ? "" : "s"} it could not recover` : null,
  ].filter(Boolean).join(", ");
  const worst = Math.max(defects, pending, uncorrected);
  return { level: worst >= MANY_ERRORS ? "many" : worst > 0 ? "few" : "none", facts };
}
/** "Powered on 7.3 years", or null when the drive does not say */
export const driveAge = (hours: number | null | undefined) => (typeof hours === "number" ? `Powered on ${hours < 8766 ? `${Math.max(1, Math.round(hours / 730.5))} month${Math.round(hours / 730.5) > 1 ? "s" : ""}` : `${(hours / 8766).toFixed(1)} years`}` : null);
