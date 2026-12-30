import { HttpError } from "@lumina/sdk";
import type { ActiveAlert } from "./alerts.js";
import { needsSomeone } from "./alerts.js";
import type { ChannelRow, PushDeviceRow, Store } from "./db.js";
import { wallClock } from "./email.js";
import { combine, deliver, digestOf, worstOf, type Notification, type Severity } from "./notify.js";
import { PushGone, ackCode, pushMessages, sendPush } from "./push.js";

const RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };

// ---- which failures are worth another try --------------------------------------------------------------------------

/** No network, no answer, or "not now": it can work later. A refusal (wrong address, wrong password) cannot, so it is shown and not repeated. */
export function worthRetrying(err: unknown): boolean {
  const e = err as { status?: number; responseCode?: number; code?: string; message?: string };
  if (err instanceof HttpError) return err.status === 408 || err.status === 425 || err.status === 429 || err.status >= 500;
  if (typeof e?.responseCode === "number") return e.responseCode >= 400 && e.responseCode < 500; // mail servers: 4xx is "try again", 5xx is "no"
  if (e?.code && /^(ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOST|ENET|EPIPE|ESOCKET|EDNS)/.test(e.code)) return true;
  return /timed out|socket hang up/i.test(e?.message ?? "");
}

/** The message itself is not accepted (too long, malformed): repeating it cannot help, and it must not hold up the ones after it. */
const badMessage = (err: unknown) => err instanceof HttpError && [400, 413, 422].includes(err.status);
/** A place that refuses everything (a deleted webhook, a changed password) is asked again now and then, in case it was mended on the other side. */
const REFUSED_WAIT_S = 6 * 3600;

/** seconds between tries: soon at first, then every ten minutes. LUMINA_RETRY_SECONDS is the first wait. */
const FIRST_WAIT_S = Math.max(1, Number(process.env.LUMINA_RETRY_SECONDS) || 30);
const WAITS = [1, 2, 4, 10, 20];
/** after three days a message is of no use to anyone */
const KEEP_S = 3 * 86_400;

/** One place messages go to: a channel, or somebody's phone or browser. */
interface Target {
  id: string;
  name: string;
  minSeverity: Severity;
  send(n: Notification): Promise<void>;
  result(error: string | null): void;
  /** it has signed off for good */
  forget?(): void;
}

export interface NotifierDeps {
  active(): ActiveAlert[];
  /** quiet hours hold this back right now */
  blocks(severity: Severity): boolean;
  timezone(): string | null;
  /** the people this channel writes to have had a mail of their own about it */
  told?(ch: ChannelRow, n: Notification): boolean;
}

/**
 * Hands messages to the channels, and to the phones and browsers that signed up. What cannot be delivered because the connection is
 * down waits in the outbox (in the database, so a restart loses nothing) and goes out when it works again: one message as it was, more
 * of them as one summary of how things stand by then.
 */
export function createNotifier(store: Store, log: { warn: (o: object, m: string) => void }, deps: NotifierDeps) {
  const tries = new Map<string, { n: number; next: number }>();
  const busy = new Set<string>();
  /** messages in a row that a place did not accept */
  const bad = new Map<string, number>();

  const channelTarget = (ch: ChannelRow): Target => ({ id: `channel:${ch.id}`, name: ch.name, minSeverity: ch.minSeverity, send: (n) => deliver(ch, n), result: (e) => { store.channels.recordResult(ch.id, e); } });
  const deviceTarget = (d: PushDeviceRow): Target => ({
    id: `push:${d.id}`, name: d.name, minSeverity: d.minSeverity,
    send: async (n) => {
      const open = deps.active().filter(needsSomeone).length;
      for (const m of pushMessages(n)) await sendPush(store, d.keys, { ...m, open, ...(m.key && m.instanceId ? { ack: { device: d.id, code: ackCode(store, d.id, m.instanceId, m.key) } } : {}) });
    },
    result: (e) => { store.push.result(d.id, e); }, forget: () => { store.push.delete(d.id); },
  });
  const channels = (wanted: (ch: ChannelRow) => boolean) => store.channels.list().filter((ch) => ch.enabled && wanted(ch)).map(channelTarget);
  const devices = () => store.push.list().map(deviceTarget);

  /** the message as this place wants it, or null when it asked not to get this kind */
  function meantFor(t: Target, n: Notification): Notification | null {
    if (n.kind === "report") return n; // whoever gets it was chosen by hand
    if (n.kind !== "digest" || !n.items) return RANK[n.severity] >= RANK[t.minSeverity] ? n : null;
    const items = n.items.filter((i) => RANK[i.severity] >= RANK[t.minSeverity]);
    return items.length ? { ...n, ...digestOf(items, n.late !== undefined), items } : null;
  }

  /** since when a place has not taken a message, and why; kept in storage, because a restart does not mend it */
  const trouble = () => store.settings.get<Record<string, { since: number; error: string; refused: boolean; name: string }>>("undelivered", {});
  function setTrouble(t: Target, now: { error: string; refused: boolean } | null) {
    const all = trouble(), was = all[t.id];
    if (!now) { if (was) { delete all[t.id]; store.settings.set("undelivered", all); } return; }
    if (was && was.error === now.error && was.refused === now.refused) return;
    store.settings.set("undelivered", { ...all, [t.id]: { since: was?.since ?? Math.floor(Date.now() / 1000), name: t.name, ...now } });
  }
  const arrived = (t: Target) => { t.result(null); tries.delete(t.id); bad.delete(t.id); setTrouble(t, null); };

  function failed(t: Target, err: unknown): "gone" | "later" | "never" {
    const message = err instanceof Error ? err.message : String(err);
    log.warn({ to: t.name, err: message }, "notification failed");
    if (err instanceof PushGone) { t.forget?.(); store.outbox.clear(t.id); setTrouble(t, null); return "gone"; }
    t.result(message);
    if (badMessage(err)) {
      // one message can be at fault; two in a row, and it is the place (Telegram says 400 for a chat that does not exist)
      bad.set(t.id, (bad.get(t.id) ?? 0) + 1);
      if (bad.get(t.id)! >= 2) setTrouble(t, { error: message, refused: true });
      return "never";
    }
    const refused = !worthRetrying(err);
    setTrouble(t, { error: message, refused });
    // refused: the message is kept too, and goes out once the channel is mended (which retryNow says) or takes messages again
    if (refused) { tries.set(t.id, { n: (tries.get(t.id)?.n ?? 0) + 1, next: Date.now() + REFUSED_WAIT_S * 1000 }); return "later"; }
    const n = (tries.get(t.id)?.n ?? 0) + 1;
    tries.set(t.id, { n, next: Date.now() + FIRST_WAIT_S * 1000 * WAITS[Math.min(n, WAITS.length) - 1] });
    return "later";
  }

  async function hand(t: Target, n: Notification) {
    const m = meantFor(t, n);
    if (!m) return;
    // something is waiting already: this goes with it, right now, because the connection may just be back
    if (store.outbox.waiting(t.id)) { store.outbox.add(t.id, m); return drain(t); }
    try { await t.send(m); arrived(t); }
    catch (err) { if (failed(t, err) === "later") store.outbox.add(t.id, m); }
  }

  const clock = (at: number) => {
    const w = wallClock(new Date(at * 1000), deps.timezone()), today = wallClock(new Date(), deps.timezone()).day;
    const time = `${String(Math.floor(w.minutes / 60)).padStart(2, "0")}:${String(w.minutes % 60).padStart(2, "0")}`;
    return w.day === today ? time : `${time} on ${w.day}`;
  };

  /** What is waiting for one place, as few messages as possible. */
  function letters(t: Target): { ids: number[]; n: Notification | null }[] {
    const rows = store.outbox.list(t.id);
    const open = new Set(deps.active().map((a) => `${a.instanceId}\u0000${a.key}`));
    const isOpen = (n: Notification) => n.items?.some((i) => i.key && open.has(`${i.instanceId ?? n.instanceId}\u0000${i.key}`)) ?? false;
    const note = (at: number) => (Date.now() / 1000 - at < 120 ? undefined : `Sent late: this could not be delivered at ${clock(at)}.`);
    const about = rows.filter((r) => combine([r.n], open).items.length > 0);
    const out: { ids: number[]; n: Notification | null }[] = [];
    if (about.length === 1) out.push({ ids: [about[0].id], n: { ...about[0].n, late: note(about[0].at) } });
    else if (about.length) {
      const { items } = combine(about.map((r) => r.n), open);
      const still = items.filter((i) => !i.fixed);
      out.push({ ids: about.map((r) => r.id), n: { kind: "digest", resolved: false, instanceId: "lumina", items, late: `Messages could not be sent from ${clock(about[0].at)} on.`, ...digestOf(items, true), severity: worstOf(still.length ? still : items) } });
    }
    for (const r of rows) {
      if (about.includes(r)) continue;
      // "nobody acknowledged this" is no news once it is fixed
      const stale = (r.n.kind === "escalation" || r.n.kind === "reminder") && !isOpen(r.n);
      out.push({ ids: [r.id], n: stale ? null : { ...r.n, late: note(r.at) } });
    }
    return out;
  }

  async function drain(t: Target) {
    if (busy.has(t.id)) return;
    busy.add(t.id);
    try {
      for (const l of letters(t)) {
        if (!l.n) { store.outbox.remove(l.ids); continue; }
        if (deps.blocks(l.n.severity)) continue; // back in the middle of the night: it waits for the end of the quiet hours
        try { await t.send(l.n); store.outbox.remove(l.ids); arrived(t); }
        catch (err) {
          const what = failed(t, err);
          if (what === "never") store.outbox.remove(l.ids); else return;
        }
      }
    } finally { busy.delete(t.id); }
  }

  return {
    /** ordinary alerts: every channel except the ones kept for escalations only, and the phones and browsers that signed up */
    send: async (n: Notification) => { await Promise.all([...channels((ch) => ch.route !== "escalation" && !deps.told?.(ch, n)), ...devices()].map((t) => hand(t, n))); },
    /** nobody acknowledged a problem in time: the channels chosen for escalations */
    escalate: async (n: Notification) => { await Promise.all(channels((ch) => ch.route !== "normal").map((t) => hand(t, n))); },
    /** one message for one channel only (the daily reminder) */
    sendTo: (ch: ChannelRow, n: Notification) => hand(channelTarget(ch), n),
    /** The report: only the channels that were ticked for it, and the phones when that was ticked. */
    report: async (n: Notification, ids: number[], toDevices: boolean) => { await Promise.all([...channels((ch) => ids.includes(ch.id)), ...(toDevices ? devices() : [])].map((t) => hand(t, n))); },
    /** Runs every few seconds: tries again what is due. */
    async flush() {
      const waiting = store.outbox.targets();
      if (!waiting.length) return;
      store.outbox.prune(KEEP_S);
      const known = new Map([...channels(() => true), ...devices()].map((t) => [t.id, t]));
      await Promise.all(waiting.map(async (id) => {
        const t = known.get(id);
        if (!t) { store.outbox.clear(id); return; } // removed or switched off meanwhile
        if ((tries.get(id)?.next ?? 0) <= Date.now()) await drain(t);
      }));
    },
    /** its settings were changed, or a test message got through: do not wait for the next try */
    retryNow(id: string) { tries.delete(id); },
    /** a test message got through */
    works(id: string) { const all = trouble(); if (all[id]) { delete all[id]; store.settings.set("undelivered", all); } tries.delete(id); },
    /** Places that take no messages: at once when they refuse, after an hour when they cannot be reached. */
    broken(): { name: string; error: string; since: number; refused: boolean }[] {
      const known = new Set([...channels(() => true), ...devices()].map((t) => t.id)), nowS = Date.now() / 1000;
      return Object.entries(trouble()).filter(([id, x]) => known.has(id) && (x.refused || nowS - x.since > 3600)).map(([, x]) => x);
    },
  };
}
