import type { ActiveAlert, InstanceUpdate } from "./api";
import { instanceDot } from "./status";

/**
 * What an open alert asks of whoever looks at it. Only a problem nobody has said anything about yet sets the headline, the badge and
 * the browser tab: a wall that stays red for weeks over something everybody knows no longer says anything.
 */
export type Standing = "problem" | "known" | "away" | "note" | "held";

const WEIGHT: Record<ActiveAlert["severity"], number> = { critical: 0, warning: 1, info: 2 };

/** someone, here or on the other Lumina it comes from, has said "I know, I'm on it" */
export const isKnown = (a: ActiveAlert) => a.acknowledged !== null || a.origin?.acknowledged === true;
/** it keeps coming and going, and is not there right now: when it was last seen (seconds) */
export const quietSince = (a: ActiveAlert): number | null => a.goneAt ?? a.origin?.goneAt ?? null;

export function standingOf(a: ActiveAlert): Standing {
  if (a.suppressed || a.heldBy) return "held";
  if (a.severity === "info") return "note";
  if (isKnown(a)) return "known";
  return quietSince(a) ? "away" : "problem";
}

/** Worst first, then newest first. */
export const byWeight = (a: ActiveAlert, b: ActiveAlert) => WEIGHT[a.severity] - WEIGHT[b.severity] || b.since - a.since;

export function sortOut(active: ActiveAlert[]): Record<Standing, ActiveAlert[]> {
  const out: Record<Standing, ActiveAlert[]> = { problem: [], known: [], away: [], note: [], held: [] };
  for (const a of active) out[standingOf(a)].push(a);
  for (const l of Object.values(out)) l.sort(byWeight);
  return out;
}

/**
 * After three days a problem is no news any more. It stays listed, in one line, but it no longer sets the headline: a wall that has been
 * red for weeks shows nothing when the next thing breaks.
 */
export const OLD_S = 3 * 86_400;
export const isOld = (a: ActiveAlert, nowS = Date.now() / 1000) => nowS - a.since > OLD_S;
/** No mains power, here or at another site. It goes before everything else: it is over, or everything is off, within the hour. */
export const isPowerCut = (a: ActiveAlert) => a.severity === "critical" && /(^|:)(on-battery|low-battery)$/.test(a.key);

/** One mark for a device, the same on every page: what Lumina can reach, and the worst problem open on it. */
export function markOf(i: InstanceUpdate, open: { severity: string; known: boolean }[]): string {
  const base = instanceDot(i);
  if (base !== "connected") return base;
  const worst = (l: { severity: string }[]) => (l.some((x) => x.severity === "critical") ? "critical" : l.some((x) => x.severity === "warning") ? "warning" : null);
  const fresh = worst(open.filter((x) => !x.known)), known = worst(open.filter((x) => x.known));
  return fresh ?? (known ? `${known} known` : base);
}
export const deviceMark = (i: InstanceUpdate, alerts: ActiveAlert[]) =>
  markOf(i, alerts.filter((a) => a.instanceId === i.instanceId && ["problem", "known"].includes(standingOf(a))).map((a) => ({ severity: a.severity, known: isKnown(a) })));
/** The mark in words, for whoever cannot see it or points at it. */
export function markWords(mark: string): string {
  const [what, known] = mark.split(" ");
  if (known) return `Connected, with a known ${what === "critical" ? "critical problem" : "problem"}`;
  return ({ connected: "Connected, no problems", critical: "Connected, with a critical problem", warning: "Connected, with a problem", degraded: "Not answering, trying again", disconnected: "Cannot be reached", disabled: "Paused", unknown: "Waiting for first data" } as Record<string, string>)[what] ?? what;
}

/** The guest an alert is about, so that a click on the alert leads to it. */
export const guestOf = (a: ActiveAlert): string | undefined => /^(?:guest-stopped|guest-disk|guest-clock|guest-held|backup-stale|backup-missing|limit):(\d+)(?::|$)/.exec(a.key)?.[1];

/** The device it is about, which can be one behind another Lumina. */
export const deviceOf = (a: ActiveAlert) => a.origin?.device ?? a.instanceId;
export const placeOf = (a: ActiveAlert) => (a.origin ? `${a.origin.device}, ${a.origin.site}` : a.instanceId);
/** The problem in its own words, without the place in front (that is shown next to it). */
export const titleOf = (a: ActiveAlert) => a.origin?.title ?? a.title;
/** The problem and where, as one line: for a headline. One that names a place already ("Storage backup on atlas…") needs no second. */
export const headlineOf = (a: ActiveAlert) => (titleOf(a).endsWith("?") || titleOf(a).toLowerCase().includes(deviceOf(a).toLowerCase()) || / on [\w.-]+/.test(titleOf(a)) ? titleOf(a) : `${titleOf(a)} on ${deviceOf(a)}`);

/** "4 min", "3 h", "2 days": how long something usually takes */
export const span = (s: number) => (s < 90 ? `${Math.max(1, Math.round(s))} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172_800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86_400)} days`);
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

/** "7th time in 30 days, usually 4 min", or null for something that rarely happens */
export function habitOf(a: ActiveAlert): string | null {
  const h = a.habit;
  if (!h || h.times < 2) return null;
  return `${ordinal(h.times)} time in ${h.days} days${h.typicalSec !== null ? `, usually ${span(h.typicalSec)}` : ""}`;
}
