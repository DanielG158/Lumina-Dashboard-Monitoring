import { z } from "zod";
import type { ActiveAlert } from "./alerts.js";
import type { Store } from "./db.js";
import { parseRemindAt, wallClock } from "./email.js";
import { worstOf, type Notification, type NotificationItem, type Severity } from "./notify.js";

const RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };
const HHMM = z.string().trim().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, "Use a 24-hour time like 22:00");

// ---- settings ------------------------------------------------------------------------------------------------------

export const QuietHoursBody = z.object({
  enabled: z.boolean(),
  from: HHMM,
  to: HHMM,
  /** empty: the time zone chosen on the Energy page, or the server's */
  timezone: z.string().trim().max(60).nullable().default(null),
  /** "critical": critical alerts are still sent at once; "none": everything waits for the summary */
  letThrough: z.enum(["critical", "none"]).default("critical"),
}).refine((q) => q.from !== q.to, { message: "Quiet hours need different start and end times", path: ["to"] });
export type QuietHours = z.infer<typeof QuietHoursBody>;
export const DEFAULT_QUIET: QuietHours = { enabled: false, from: "22:00", to: "07:00", timezone: null, letThrough: "critical" };

export const EscalationBody = z.object({
  enabled: z.boolean(),
  afterMinutes: z.number().int().min(1).max(24 * 60),
  minSeverity: z.enum(["warning", "critical"]).default("critical"),
});
export type Escalation = z.infer<typeof EscalationBody>;
export const DEFAULT_ESCALATION: Escalation = { enabled: false, afterMinutes: 15, minSeverity: "critical" };

export const quietHours = (store: Store): QuietHours => ({ ...DEFAULT_QUIET, ...store.settings.get<Partial<QuietHours>>("quietHours", {}) });
export const escalation = (store: Store): Escalation => ({ ...DEFAULT_ESCALATION, ...store.settings.get<Partial<Escalation>>("escalation", {}) });

/** Whether `now` falls in the quiet window (which may run past midnight), in the window's own time zone. */
export function inQuietHours(q: QuietHours, now: Date, fallbackTz: string | null): boolean {
  if (!q.enabled) return false;
  const from = parseRemindAt(q.from), to = parseRemindAt(q.to);
  if (from === null || to === null || from === to) return false;
  const m = wallClock(now, q.timezone || fallbackTz).minutes;
  return from < to ? m >= from && m < to : m >= from || m < to;
}

/** During quiet hours, does a message of this severity still go out at once? */
export const passesQuiet = (q: QuietHours, severity: Severity) => q.letThrough === "critical" && severity === "critical";

// ---- quiet hours ---------------------------------------------------------------------------------------------------

interface Queued { at: number; n: Notification }
const QUEUE = "quietQueue";
const ENDED = "quietEndedAt";
const MAX_QUEUED = 500;

/**
 * Sits in front of the notifier. During quiet hours, messages below the let-through level are kept (in the database, so a
 * restart loses nothing) and sent as one summary when the quiet hours end: what is still broken, and what came and went.
 */
export function createQuietGate(store: Store, send: (n: Notification) => Promise<void>, active: () => ActiveAlert[], fallbackTz: () => string | null) {
  const queue = () => store.settings.get<Queued[]>(QUEUE, []);
  const quietNow = (now = new Date()) => inQuietHours(quietHours(store), now, fallbackTz());
  return {
    quietNow,
    /** would a message of this severity be held back right now */
    blocks: (severity: Severity, now = new Date()) => quietNow(now) && !passesQuiet(quietHours(store), severity),
    /** seconds: when the last quiet hours ended (0: never) */
    endedAt: () => store.settings.get<number>(ENDED, 0),
    async send(n: Notification) {
      const q = quietHours(store);
      if (inQuietHours(q, new Date(), fallbackTz()) && !passesQuiet(q, n.severity)) {
        store.settings.set(QUEUE, [...queue(), { at: Math.floor(Date.now() / 1000), n }].slice(-MAX_QUEUED));
        return;
      }
      await send(n);
    },
    /** Runs every few seconds: once the quiet hours are over (or switched off), sends the summary of what was kept. */
    async flush(now = new Date()) {
      const quiet = quietNow(now);
      const was = store.settings.get<boolean>("quietActive", false);
      if (quiet !== was) store.settings.set("quietActive", quiet);
      if (quiet) return;
      if (was) store.settings.set(ENDED, Math.floor(now.getTime() / 1000));
      const list = queue();
      if (!list.length) return;
      store.settings.set(QUEUE, []);
      const open = new Set(active().map((a) => `${a.instanceId}\u0000${a.key}`));
      const seen = new Map<string, NotificationItem>();
      const others: Notification[] = [];
      for (const { n } of list) {
        if ((n.kind !== "new" && n.kind !== "resolved") || !n.items?.length) { others.push(n); continue; }
        for (const i of n.items) {
          const instanceId = i.instanceId ?? n.instanceId;
          const k = `${instanceId}\u0000${i.key ?? i.title}`;
          seen.set(k, { ...i, instanceId, fixed: !(i.key && open.has(k)) });
        }
      }
      const items = [...seen.values()].sort((a, b) => Number(a.fixed) - Number(b.fixed) || RANK[b.severity] - RANK[a.severity] || (a.since ?? 0) - (b.since ?? 0));
      if (items.length) {
        const still = items.filter((i) => !i.fixed);
        await send({
          kind: "digest", resolved: false, instanceId: "lumina", items,
          severity: worstOf(still.length ? still : items),
          title: `Quiet hours summary: ${still.length} still not fixed, ${items.length - still.length} fixed`,
          lines: [],
        });
      }
      // anything else (scheduled actions and the like) goes out as it was
      for (const n of others) await send(n);
    },
  };
}

// ---- escalation ----------------------------------------------------------------------------------------------------

const ESCALATED = "escalated";
const minutes = (m: number) => (m % 60 === 0 ? `${m / 60} h` : m > 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);

/**
 * Runs every few seconds: a problem that people were told about, and that nobody acknowledged within the set time, is
 * sent once to the escalation channels. Problems that are held back, in maintenance or muted are left alone; during quiet
 * hours only what quiet hours let through is escalated, and the clock for the rest starts again when they end.
 */
export function createEscalation(store: Store, active: () => ActiveAlert[], escalate: (n: Notification) => Promise<void>, quiet: { blocks: (s: Severity) => boolean; endedAt: () => number }) {
  // A problem that quiet hours held back starts its escalation clock again when they ended.
  const clockStart = (notifiedAt: number, severity: Severity) => (passesQuiet(quietHours(store), severity) ? notifiedAt : Math.max(notifiedAt, quiet.endedAt()));
  return async function run(nowS = Date.now() / 1000) {
    const e = escalation(store);
    const list = active();
    const done = store.settings.get<number[]>(ESCALATED, []);
    const open = new Set(list.map((a) => a.id));
    const kept = done.filter((id) => open.has(id));
    const due = !e.enabled ? [] : list.filter((a) =>
      a.notifiedAt !== null && !a.suppressed && !a.heldBy && !a.acknowledged && !a.goneAt && !a.origin?.acknowledged && !a.origin?.goneAt && RANK[a.severity] >= RANK[e.minSeverity] && !kept.includes(a.id)
      && !quiet.blocks(a.severity) && nowS - clockStart(a.notifiedAt, a.severity) >= e.afterMinutes * 60);
    if (kept.length !== done.length || due.length) store.settings.set(ESCALATED, [...kept, ...due.map((a) => a.id)]);
    if (!due.length) return;
    const items: NotificationItem[] = due.map((a) => ({ key: a.key, severity: a.severity, title: a.title, detail: a.detail, since: a.since, instanceId: a.instanceId }));
    const after = minutes(e.afterMinutes);
    await escalate({
      kind: "escalation", resolved: false, severity: worstOf(items), items,
      instanceId: due.length === 1 ? due[0].instanceId : "lumina",
      title: due.length === 1 ? `Not acknowledged after ${after}: ${due[0].title}` : `${due.length} problems not acknowledged after ${after}`,
      lines: [
        ...(due.length === 1 ? (due[0].detail ? [due[0].detail] : []) : due.slice(0, 10).map((a) => `- ${a.title}${a.title.includes(a.instanceId) ? "" : ` (${a.instanceId})`}`)),
        ...(due.length > 10 ? [`...and ${due.length - 10} more`] : []),
        "Nobody has acknowledged this in Lumina yet.",
      ],
    });
  };
}
