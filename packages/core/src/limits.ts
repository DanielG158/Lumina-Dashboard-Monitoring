import { z } from "zod";
import { GuestBusy, OtherGuest, type AlertCondition, type GuestCheck, type GuestControl } from "@lumina/sdk";
import type { LimitRow, SpanUnit, Store } from "./db.js";
import { addDays, atHour, dayOf, hourOf } from "./daily.js";
import { parseAddresses, type Letter } from "./email.js";
import { limitLetter, type LetterKind } from "./limit-letters.js";
import type { Notification } from "./notify.js";

/**
 * Time limits for VMs. An admin gives a VM so many days, months or years. When they are over it is suspended to disk, so everything
 * in it carries on where it was if it is ever started again. After a grace period Lumina asks an admin whether to delete it or keep it.
 * Nothing is ever deleted without that answer, and a VM that cannot be suspended keeps running: it is never switched off instead.
 */

/** Suspended in the evening of its last day, and not after midnight: what did not work by then waits for the next evening. */
export const EVENING = 20;
/** Warnings and questions come in the morning, when there is somebody to read them. */
export const MORNING = 9;
/** How many days before the end people are told. */
export const WARN_DAYS = [14, 3, 1] as const;
/** What a VM gets that was started again without more time. */
export const WOKEN_DAYS = 7;
/** What is only waiting (for a backup to finish) is tried again after this long; what Proxmox refused, on the next evening. */
const RETRY_S = 10 * 60;
/** its number is no longer in the list for this long: it is gone, and not only missing for a moment */
const GONE_S = 3600;
/** off for this long means somebody switched it off; a restart or a backup takes less */
const OFF_S = 10 * 60;
/** A suspend that is still waiting after this long (for a backup to finish) is worth a word. */
const PATIENCE_S = 3600;

const MOST: Record<SpanUnit, number> = { days: 3650, months: 120, years: 10 };
const Unit = z.enum(["days", "months", "years"]);
const Amount = z.number().int().min(1, "Give it at least one day");
const TooLong = { message: "That is more than ten years. Choose \"permanent\" for a VM that is never suspended" };
export const SpanQuery = z.object({ amount: z.coerce.number().pipe(Amount), unit: Unit, graceAmount: z.coerce.number().pipe(Amount), graceUnit: Unit, /** its time stays, and is over then (seconds) */ over: z.coerce.number().int().positive().optional() })
  .refine((b) => b.amount <= MOST[b.unit] && b.graceAmount <= MOST[b.graceUnit], TooLong);
/** What goes with a limit besides its time: the project it is for, who is reminded by mail, and whether its clock is set right when it wakes up. */
const Around = { graceAmount: Amount, graceUnit: Unit, note: z.string().trim().max(200).nullable().default(null), owner: z.string().trim().max(600).nullable().default(null), clock: z.boolean().default(true) };
export const LimitBody = z.union([
  z.object({ permanent: z.literal(true) }).strict(),
  /** its time stays as it is, and only what is around it changes */
  z.object({ keep: z.literal(true), ...Around }).strict().refine((b) => b.graceAmount <= MOST[b.graceUnit], TooLong),
  z.object({ amount: Amount, unit: Unit, ...Around }).strict().refine((b) => b.amount <= MOST[b.unit] && b.graceAmount <= MOST[b.graceUnit], TooLong),
]);
export type LimitBody = z.infer<typeof LimitBody>;

/** The same day so many days, months or years later; the 31st becomes the last day of a shorter month. */
export function addSpan(day: string, amount: number, unit: SpanUnit): string {
  if (unit === "days") return addDays(day, amount);
  const [y, m, d] = day.split("-").map(Number);
  const months = y * 12 + (m - 1) + (unit === "years" ? amount * 12 : amount);
  const year = Math.floor(months / 12), month = months % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}
/** When a VM that gets this much time now is suspended, and when Lumina asks about it after that (seconds). */
export function limitDates(nowMs: number, b: { amount: number; unit: SpanUnit; graceAmount: number; graceUnit: SpanUnit; over?: number }, tz: string | null): { endsAt: number; askAt: number } {
  const end = b.over ? dayOf(b.over * 1000, tz) : addSpan(dayOf(nowMs, tz), b.amount, b.unit);
  return { endsAt: b.over ?? atHour(end, EVENING, tz), askAt: atHour(addSpan(end, b.graceAmount, b.graceUnit), MORNING, tz) };
}
export const spanText = (amount: number, unit: SpanUnit) => `${amount} ${amount === 1 ? unit.slice(0, -1) : unit}`;

/** Proxmox's own words, without the request line in front of them. */
function plain(err: unknown): string {
  const m = (err instanceof Error ? err.message : String(err)).replace(/^proxmox \w+ \S+ (-> (\d+)|timed out) ?/, (_a, what: string, code?: string) => (code === "403" ? "Proxmox refused it: " : what === "timed out" ? "Proxmox did not answer in time" : ""));
  const t = m.trim().replace(/[\s.]+$/, "");
  return `${t.slice(0, 1).toUpperCase()}${t.slice(1)}${/^Proxmox refused it/.test(t) ? ". Lumina's token there needs a higher role: \"Change\" at its time limit shows what is missing" : ""}`;
}

export interface LimitView {
  /** "ask": the grace period is over and nobody has said yet whether it is deleted or kept */
  state: "running" | "suspending" | "suspended" | "ask" | "kept" | "deleting";
  /** when it is suspended (its time was over then, for one that is) */
  endsAt: number;
  sleptAt: number | null;
  askAt: number | null;
  /** it was started again after its time was over, without more of it */
  woke: boolean;
  amount: number; unit: SpanUnit; graceAmount: number; graceUnit: SpanUnit;
  /** the project it is for */
  note: string | null;
  /** who is reminded by mail */
  owner: string | null;
  by: string | null;
  /** why the last try did not work, or what it is waiting for */
  problem: string | null;
  /** why its owner does not get the mails */
  mailProblem: string | null;
  /** its clock is set right when it is woken */
  clock: boolean;
}

export interface SeenGuest {
  vmid: number; name?: string; status?: string; suspended?: boolean; uptime?: number;
  /** seconds: since when it is off (0: for longer than Lumina knows) */
  offSince?: number | null;
  setup?: { onboot: boolean; uid?: string | null; agent?: boolean | null } | null;
  /** seconds: when it was seen to carry on from its saved memory; null: it was started afresh */
  woke?: number | null;
  /** somebody could set its clock after that: Proxmox itself, or Lumina where its account may */
  may?: { clock?: boolean | null } | null;
  lastBackup?: number | null; backupKnown?: string | null;
  /** how long its server has been up (seconds) */
  hostUp?: number | null;
}

export interface LimitDeps {
  store: Pick<Store, "limits" | "audit">;
  /** the VMs of a device as they were last read, and when that was (seconds); null when nothing is known right now (it is paused, or does not answer) */
  guests(instanceId: string): { at: number; list: SeenGuest[] } | null;
  control(instanceId: string): GuestControl | null;
  /** an admin locked it (Protect) */
  locked(instanceId: string): boolean;
  /** somebody is working on it (a maintenance window) */
  inMaintenance(instanceId: string): boolean;
  tz(): string | null;
  /** the hardware addresses of the machine Lumina runs on */
  ownMacs(): string[];
  tell(n: Notification): Promise<void>;
  mail: {
    /** the admins who get a copy of every mail; null when Lumina cannot send mail */
    admins(): string[] | null;
    queue(m: { instanceId: string; vmid: number; to: string[]; cc: string[]; letter: Letter }): void;
    /** forgets what is still waiting about a VM: it is no longer true */
    drop(instanceId: string, vmid: number): void;
  };
  /** asks the device again, so that what is shown is true */
  refresh(instanceId: string): Promise<void>;
  /** what is shown about its limits has changed */
  changed(instanceId: string): void;
  /** closes alerts without calling them fixed */
  close(instanceId: string, keyPrefix: string): void;
  log: { warn: (o: object, m: string) => void };
}

const refuse = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const KEYS = [...WARN_DAYS.map((d) => `soon${d}`), "suspended", "woke", "back", "failed", "ask", "mail"];
const DAY_S = 86_400;
const people = (owner: string | null) => { try { return parseAddresses(owner); } catch { return []; } };
const keyOf = (vmid: number, k: string) => `limit:${vmid}:${k}`;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** switched off without its memory on disk; one that runs again is neither (that is noticed half a minute later) */
const onlyOff = (g: SeenGuest | undefined) => g !== undefined && !g.suspended && g.status !== "running";

export class Limits {
  private ticking = false;
  /** what is done about one device at a time: an answer from the page and the clock must not get in each other's way */
  private turns = new Map<string, Promise<unknown>>();
  /** since when a VM has been missing from the list (seconds) */
  private missing = new Map<string, number>();
  /** limits that were taken off a moment ago: their alerts are over, but nothing was "fixed" (seconds) */
  private ended = new Map<string, number>();

  constructor(private d: LimitDeps) {}

  private turn<T>(instanceId: string, fn: () => Promise<T>): Promise<T> {
    const p = (this.turns.get(instanceId) ?? Promise.resolve()).then(fn, fn);
    this.turns.set(instanceId, p.catch(() => undefined));
    return p;
  }

  private date = (s: number) => new Intl.DateTimeFormat("en-GB", { timeZone: this.d.tz() ?? undefined, day: "numeric", month: "long", year: "numeric" }).format(s * 1000);
  private who = (r: LimitRow) => `${r.name} (VM ${r.vmid})`;
  private audit(r: LimitRow, action: string, detail: string | null, user = "time limit", ip: string | null = null) { this.d.store.audit.add(user, action, `${r.instanceId}/${r.vmid}`, `${r.name}${detail ? `: ${detail}` : ""}`.slice(0, 300), ip); }
  private nextEvening(afterS: number) {
    const tz = this.d.tz(), day = dayOf(afterS * 1000, tz), t = atHour(day, EVENING, tz);
    return t > afterS ? t : atHour(addDays(day, 1), EVENING, tz);
  }
  private asksAt(r: LimitRow, nowS: number) { return atHour(addSpan(dayOf(nowS * 1000, this.d.tz()), r.graceAmount, r.graceUnit), MORNING, this.d.tz()); }

  /** Runs every few seconds. */
  async tick(nowMs = Date.now()) {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const ids = [...new Set(this.d.store.limits.list().map((r) => r.instanceId))];
      await Promise.all(ids.map((id) => this.turn(id, () => this.device(id, Math.floor(nowMs / 1000))).catch((err) => this.d.log.warn({ err, instance: id }, "looking after the time limits failed"))));
    } finally { this.ticking = false; }
  }

  private async device(id: string, now: number) {
    let changed = false, ended = false;
    for (const r of this.d.store.limits.of(id)) if (r.task && (await this.follow(r, now))) ended = true;
    if (ended) { changed = true; await this.d.refresh(id).catch(() => undefined); }
    const seen = this.d.guests(id);
    if (seen) {
      for (const r of this.d.store.limits.of(id)) if (await this.look(r, seen.list.find((g) => g.vmid === r.vmid), now, seen.at)) changed = true;
      const rows = this.d.store.limits.of(id);
      // one after the other: each of them writes its whole memory to disk
      if (!rows.some((r) => r.task)) {
        for (const r of rows) {
          if (r.sleptAt !== null || now < r.endsAt || seen.list.find((g) => g.vmid === r.vmid)?.status !== "running") continue;
          if (await this.due(r, now)) changed = true;
          if (r.task) break;
        }
      }
    }
    for (const r of this.d.store.limits.of(id)) this.write(r, seen?.list.find((g) => g.vmid === r.vmid), now);
    if (changed) this.d.changed(id);
  }

  // ---- mails to its owner and the admins --------------------------------------------------------------------------------

  /** Which of the warnings before the end is due: 14, 3 or 1 (undefined: none, or its time was given later than that). */
  private stage(r: LimitRow, now: number): number | undefined {
    const tz = this.d.tz(), day = dayOf(r.endsAt * 1000, tz);
    return [...WARN_DAYS].reverse().find((n) => { const from = atHour(addDays(day, -n), MORNING, tz); return now >= from && r.setAt < from; });
  }

  /** Writes what is due about one VM. Each mail is written once for the time it has; `mailed` keeps count. */
  private write(r: LimitRow, g: SeenGuest | undefined, now: number) {
    // a paused device is left alone; and without a way to send mail nothing is counted, so it is written once there is one
    if (r.task || !this.d.control(r.instanceId) || this.d.mail.admins() === null) return;
    const due: [string, LetterKind, "both" | "admins"][] = [];
    if (r.sleptAt === null) {
      const n = this.stage(r, now);
      if (r.error && now >= r.endsAt) due.push(["failed", "failed", "admins"]);
      else if (r.wokeAt !== null && !r.wokeWithHost && now - r.wokeAt < DAY_S) due.push(["woke", "woke", "both"]);
      if (n && now < r.endsAt) due.push([`soon${n}`, "soon", "both"]);
    } else if (!r.kept && r.askAt !== null) {
      if (now >= r.askAt) due.push(["ask", "ask", "both"]);
      else if (now - r.sleptAt < DAY_S) due.push(["suspended", "suspended", "both"]);
      else if (r.askAt - now <= 3 * DAY_S && r.askAt - r.sleptAt > 4 * DAY_S) due.push(["grace", "grace", "both"]);
    }
    for (const [key, kind, who] of due) {
      if (r.mailed.includes(key)) continue;
      r.mailed.push(key);
      this.d.store.limits.save(r); // counted first: a mail that is lost is better than one that comes every twenty seconds
      this.post(r, kind, who, now, g);
    }
  }

  /** It goes on with the clock it had when it was suspended, and nobody sets that: whoever works on it should know. */
  private stale = (r: LimitRow, g: SeenGuest | undefined) => !!g?.woke && (!r.clock || g.may?.clock === false || g.setup?.agent === false);

  private post(r: LimitRow, kind: LetterKind, who: "owner" | "both" | "admins", now: number, g?: SeenGuest, o: { woken?: boolean; stale?: boolean; to?: string[] } = {}) {
    const admins = this.d.mail.admins();
    if (!admins) return;
    const owner = who === "admins" ? [] : o.to ?? people(r.owner), copy = who === "owner" ? [] : admins.filter((a) => !owner.some((x) => x.toLowerCase() === a.toLowerCase()));
    const to = owner.length ? owner : copy;
    if (!to.length) return;
    const tz = this.d.tz(), today = dayOf(now * 1000, tz), askAt = r.askAt ?? atHour(addSpan(dayOf(r.endsAt * 1000, tz), r.graceAmount, r.graceUnit), MORNING, tz);
    const until = dayOf((r.sleptAt === null ? r.endsAt : askAt) * 1000, tz), end = dayOf(r.endsAt * 1000, tz);
    const long = new Intl.DateTimeFormat("en-GB", { timeZone: tz ?? undefined, weekday: "long", day: "numeric", month: "long", year: "numeric" });
    this.d.mail.queue({
      instanceId: r.instanceId, vmid: r.vmid, to, cc: owner.length ? copy : [],
      letter: limitLetter(kind, {
        name: r.name, vmid: r.vmid, device: r.instanceId, project: r.note, endsAt: r.endsAt, sleptAt: r.sleptAt, askAt, days: Math.round((Date.parse(until) - Date.parse(today)) / 86_400_000),
        warned: WARN_DAYS.filter((n) => atHour(addDays(end, -n), MORNING, tz) > now), off: r.sleptAt !== null && onlyOff(g), woken: o.woken, stale: o.stale ?? this.stale(r, g),
        reason: kind === "failed" ? r.error : kind === "soon" && r.setAt === 0 ? r.waiting : null, lastBackup: !g || (!g.lastBackup && !g.backupKnown) ? undefined : g.lastBackup ?? null,
        answer: admins.length > 0, owner: owner.length > 0, admins: copy.length > 0,
      }, this.date, (s) => long.format(s * 1000).replace(",", ""), `${String(EVENING).padStart(2, "0")}:00`),
    });
  }

  /** Something was started for it: has it ended? */
  private async follow(r: LimitRow, now: number): Promise<boolean> {
    const t = r.task!, control = this.d.control(r.instanceId);
    let end: { ok: boolean; said: string } | null = null;
    try { end = control ? await control.outcome(t.id) : null; }
    catch (err) { if (now - t.at > PATIENCE_S) end = { ok: false, said: `Proxmox did not say how it ended (${plain(err)})` }; }
    if (!end) return false;
    r.task = null;
    if (t.kind === "delete") {
      if (end.ok) { this.audit(r, "guest-deleted", "deleted"); this.post(r, "deleted", "both", now, this.seen(r)); this.forget(r, now); return true; }
      r.error = `Deleting it failed: ${end.said || "no reason given"}`;
      this.audit(r, "guest-delete-failed", end.said);
    } else if (end.ok) {
      this.sleeps(r, now);
      this.audit(r, "guest-suspended", `asked about again on ${this.date(r.askAt!)}`);
    } else {
      r.error = `Proxmox could not do it: ${end.said || "no reason given"}`;
      this.audit(r, "guest-suspend-failed", end.said);
    }
    this.d.store.limits.save(r);
    return true;
  }

  private sleeps(r: LimitRow, now: number) {
    r.sleptAt = now;
    r.askAt ??= this.asksAt(r, now); // one that only came up with its server goes on with the grace period it had
    r.wokeAt = null; r.wokeWithHost = false; r.error = null; r.waiting = null;
  }

  /** What the list says about it: gone, another VM, started again, or off already when its time was over. */
  private async look(r: LimitRow, g: SeenGuest | undefined, now: number, readAt: number): Promise<boolean> {
    const at = `${r.instanceId}\u0000${r.vmid}`;
    if (!g) {
      const since = this.missing.get(at) ?? now;
      this.missing.set(at, since);
      if (now - since < GONE_S) return false;
      this.missing.delete(at);
      this.audit(r, "limit-dropped", "the VM is no longer there");
      this.forget(r, now);
      await this.d.tell({ severity: "warning", resolved: false, instanceId: r.instanceId, title: `${this.who(r)} is gone, and its time limit with it`, lines: ["Proxmox no longer lists it: it was deleted or moved there, or Lumina's token may no longer see it."] });
      return true;
    }
    this.missing.delete(at);
    if (r.uid && g.setup?.uid && g.setup.uid !== r.uid) { await this.stranger(r, g.name, now); return true; }
    let changed = false;
    if (g.name && g.name !== r.name) { r.name = g.name; changed = true; }
    const tz = this.d.tz();
    if (r.task) { /* it is being worked on */ }
    else if (r.sleptAt !== null) {
      // (a list that was asked for before it was suspended still says "running")
      if (g.status === "running" && readAt - r.sleptAt >= 30) {
        const withHost = g.setup?.onboot === true && typeof g.hostUp === "number" && g.hostUp < 3600 && (g.uptime ?? 0) <= g.hostUp;
        r.sleptAt = null; r.wokeAt = now; r.wokeWithHost = withHost; r.setAt = now; r.triedAt = null; r.error = null; r.waiting = null;
        // Nobody asked for it when its server was restarted: back to sleep in the evening, with the same grace period and answer as before.
        if (withHost) r.endsAt = this.nextEvening(now + 3600);
        else { r.endsAt = atHour(addDays(dayOf(now * 1000, tz), WOKEN_DAYS), EVENING, tz); r.askAt = null; r.kept = false; r.mailed = []; }
        this.audit(r, "guest-woken", withHost ? "its server was restarted" : `started again without more time; suspended again on ${this.date(r.endsAt)}`);
        if (r.clock && g.woke) this.d.control(r.instanceId)?.clock(r.vmid, r.uid, true);
        changed = true;
      }
    } else if (now >= r.endsAt && g.status === "stopped" && typeof g.offSince === "number" && now - g.offSince >= OFF_S) {
      this.sleeps(r, now);
      this.audit(r, "limit-ended", g.suspended ? "it was suspended already" : "it was switched off already");
      changed = true;
    } else if (now - r.endsAt > (24 - EVENING) * 3600 && r.triedAt === null && g.status === "running") {
      // Lumina was off at the time, Proxmox did not answer all evening, or an old copy of Lumina was put back: nobody was warned lately.
      r.waiting = `Its time was over on ${this.date(r.endsAt)}, but Lumina could not suspend it then. It gets one more day, so that nobody is surprised`;
      r.endsAt = atHour(addDays(dayOf(now * 1000, tz), 1), EVENING, tz);
      r.setAt = 0; r.mailed = r.mailed.filter((k) => !k.startsWith("soon"));
      this.audit(r, "limit-late", `suspended on ${this.date(r.endsAt)} instead`);
      changed = true;
    }
    if (changed) this.d.store.limits.save(r);
    return changed;
  }

  /** Its time is over and it runs. */
  private async due(r: LimitRow, now: number): Promise<boolean> {
    const tz = this.d.tz();
    if (hourOf(now * 1000, tz) < EVENING) return false;
    if (r.triedAt !== null && (now - r.triedAt < RETRY_S || (r.error && r.triedAt >= atHour(dayOf(now * 1000, tz), EVENING, tz)))) return false;
    const before = `${r.error}|${r.waiting}`;
    if (this.d.inMaintenance(r.instanceId)) { r.triedAt = now; r.error = null; r.waiting = "Somebody is working on its server (maintenance)"; }
    else await this.start(r, now);
    this.d.store.limits.save(r);
    if (r.error && `${r.error}|${r.waiting}` !== before) this.audit(r, "guest-suspend-failed", r.error);
    return r.task !== null || `${r.error}|${r.waiting}` !== before;
  }

  private async start(r: LimitRow, now: number) {
    r.triedAt = now;
    if (this.d.locked(r.instanceId)) { r.waiting = null; r.error = `${r.instanceId} is protected in Lumina, so nothing on it is suspended. An admin can unlock it on its card`; return; }
    const control = this.d.control(r.instanceId);
    if (!control) { r.error = null; r.waiting = "Proxmox is not being read right now"; return; }
    try {
      r.task = { kind: "suspend", id: await control.suspend(r.vmid, r.uid), at: now };
      r.error = null; r.waiting = null;
    } catch (err) {
      if (err instanceof OtherGuest) { await this.stranger(r, undefined, now); return; }
      if (err instanceof GuestBusy) { r.waiting = plain(err); r.error = null; } else { r.error = plain(err); r.waiting = null; }
    }
  }

  /** The number belongs to another VM now: that one is left alone, and somebody should know. */
  private async stranger(r: LimitRow, name: string | undefined, now: number) {
    this.audit(r, "limit-dropped", "its number belongs to another VM now");
    this.forget(r, now);
    await this.d.tell({ severity: "warning", resolved: false, instanceId: r.instanceId, title: `The time limit of ${this.who(r)} was dropped`, lines: [`VM ${r.vmid} is another VM now${name && name !== r.name ? ` (${name})` : ""}, so Lumina leaves it alone. Give it a time limit of its own if it needs one.`] });
  }

  /** Its limit is over and done with. */
  private forget(r: LimitRow, now: number) {
    this.d.store.limits.delete(r.instanceId, r.vmid);
    this.ended.set(`${r.instanceId}\u0000${r.vmid}`, now);
    this.d.close(r.instanceId, keyOf(r.vmid, ""));
  }

  // ---- what is shown --------------------------------------------------------------------------------------------------

  view(r: LimitRow, now = Math.floor(Date.now() / 1000)): LimitView {
    const state = r.task ? (r.task.kind === "delete" ? "deleting" : "suspending") : r.sleptAt === null ? "running" : r.kept ? "kept" : now >= (r.askAt ?? Infinity) ? "ask" : "suspended";
    return {
      state, endsAt: r.endsAt, sleptAt: r.sleptAt, askAt: r.askAt, woke: r.wokeAt !== null, amount: r.amount, unit: r.unit, graceAmount: r.graceAmount, graceUnit: r.graceUnit,
      note: r.note, owner: r.owner, by: r.createdBy, problem: r.error ?? r.waiting, mailProblem: r.mailError, clock: r.clock,
    };
  }

  /** Puts each VM's limit next to it, so that it goes wherever the device's data goes (also to a Lumina that watches this one). */
  enrich<T>(instanceId: string, data: T): T {
    const guests = (data as { guests?: ({ vmid?: number; limit?: LimitView | null })[] } | null)?.guests;
    if (!guests?.length) return data;
    const rows = new Map(this.d.store.limits.of(instanceId).map((r) => [r.vmid, r]));
    for (const g of guests) { const r = rows.get(g.vmid ?? -1); if (r) g.limit = this.view(r); else delete g.limit; }
    return data;
  }

  /** The alerts about the limits of one device, and the ones that are over without anything having been fixed. */
  conditions(instanceId: string, guests: SeenGuest[] = [], nowMs = Date.now()): { conditions: AlertCondition[]; covered: string[] } {
    const now = Math.floor(nowMs / 1000), tz = this.d.tz(), today = dayOf(nowMs, tz), out: AlertCondition[] = [], covered: string[] = [];
    for (const r of this.d.store.limits.of(instanceId)) {
      const who = this.who(r), note = r.note ? ` Project: ${r.note}.` : "", state = this.view(r, now).state, raised = new Set<string>();
      const raise = (k: string, c: Omit<AlertCondition, "key">) => { raised.add(k); out.push({ key: keyOf(r.vmid, k), ...c }); };
      const day = dayOf(r.endsAt * 1000, tz), left = Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000);
      const when = left <= 0 ? "today" : left === 1 ? "tomorrow" : `in ${left} days`, at = `${String(EVENING).padStart(2, "0")}:00`;
      // somebody had switched it off before its time was over: then there is no saved memory to speak of
      const g = guests.find((x) => x.vmid === r.vmid), off = onlyOff(g);
      if (state === "running") {
        const stage = this.stage(r, now);
        if (r.error && now >= r.endsAt) raise("failed", { severity: "warning", title: `${who} could not be suspended`, detail: `${r.error}. The VM keeps running, and Lumina tries again every evening.${note}` });
        else if (r.waiting && now - r.endsAt > PATIENCE_S) raise("failed", { severity: "warning", title: `${who} could not be suspended yet`, detail: `${r.waiting}. Lumina tries again every ten minutes until midnight, and then the next evening.${note}` });
        if (r.wokeAt !== null) raise(r.wokeWithHost ? "back" : "woke", { severity: "info", tell: "warning", title: r.wokeWithHost ? `${who} came up with its server` : `${who} was started again`, detail: `Its time limit is over${r.wokeWithHost ? "" : " and nobody gave it more time"}. Lumina suspends it again on ${this.date(r.endsAt)} at ${at}.${note}` });
        if (stage && !raised.has("failed")) raise(`soon${stage}`, { severity: "info", tell: "warning", title: `${who} will be suspended on ${this.date(r.endsAt)}`, detail: `${r.setAt === 0 && r.waiting && now < r.endsAt ? `${r.waiting}. That is` : "Its time limit is over"} ${when} at ${at}. If it is still needed, an admin can give it more time.${note}` });
      } else if (state === "ask") {
        const last = g?.lastBackup;
        const backup = !g || (!last && !g.backupKnown) ? "" : last ? ` Its last backup is from ${this.date(last)}.` : " No backup of it was found.";
        raise("ask", { severity: "warning", title: `Delete ${who} or keep it?`, detail: `It has been ${off ? "off" : "suspended"} since ${this.date(r.sleptAt!)}, and its grace period of ${spanText(r.graceAmount, r.graceUnit)} is over.${backup} Nothing is deleted until an admin decides.${r.error ? ` ${r.error}.` : ""}${note}` });
      }
      if (state === "suspended" && now - r.sleptAt! < 86_400) raise("suspended", { severity: "info", tell: "warning", title: off ? `${who} is off, and its time is over` : `${who} was suspended`, detail: `${off ? "Somebody had switched it off already, so it stays that way." : "Its time limit is over. Everything in it is kept, and it carries on where it was when it is started."} On ${this.date(r.askAt!)} Lumina asks whether to delete it.${note}` });
      if (r.mailError) raise("mail", { severity: "warning", title: `The owner of ${who} does not get the mails`, detail: "The mail server did not take the address. What it said is shown at the VM's time limit." });
      covered.push(...KEYS.filter((k) => !raised.has(k)).map((k) => keyOf(r.vmid, k)));
    }
    for (const [k, since] of this.ended) {
      const [id, vmid] = k.split("\u0000");
      if (now - since > PATIENCE_S) this.ended.delete(k);
      else if (id === instanceId && !this.d.store.limits.get(id, Number(vmid))) covered.push(...KEYS.map((x) => keyOf(Number(vmid), x)));
    }
    return { conditions: out, covered };
  }

  // ---- what an admin can do ---------------------------------------------------------------------------------------------

  private controlOf(instanceId: string): GuestControl {
    const c = this.d.control(instanceId);
    if (!c) throw refuse(404, `${instanceId} has no VMs that can be suspended (or it is paused)`);
    return c;
  }
  /** What it takes, and what is in the way. */
  async check(instanceId: string, vmid: number): Promise<GuestCheck> {
    try { return await this.controlOf(instanceId).check(vmid); }
    catch (err) { throw err instanceof OtherGuest ? refuse(404, err.message) : (err as { statusCode?: number }).statusCode ? err : refuse(502, plain(err)); }
  }
  /** Why a VM cannot get a time limit, in one sentence (null: it can). */
  obstacle(c: GuestCheck): string | null {
    const mine = new Set(this.d.ownMacs().map((m) => m.toLowerCase()));
    if (c.macs.some((m) => mine.has(m))) return "Lumina itself runs in this VM: once it is suspended, nothing is left to warn you or to wake it up.";
    if (c.blockers.length) return c.blockers[0];
    if (!c.rights.suspend || !c.rights.store) return "Lumina's token on this Proxmox needs a higher role before it can suspend this VM";
    return null;
  }

  /** Gives a VM its time, or more of it, or takes the limit away ("permanent"). One that Lumina suspended is woken for it. */
  set(instanceId: string, vmid: number, b: LimitBody, by: { user: string; ip: string | null }, nowMs = Date.now()): Promise<{ limit: LimitView | null; woken: boolean }> {
    return this.turn(instanceId, async () => {
      const old = this.d.store.limits.get(instanceId, vmid), now = Math.floor(nowMs / 1000);
      if ("permanent" in b && !old) return { limit: null, woken: false };
      if ("keep" in b && !old) throw refuse(404, "This VM has no time limit");
      // read before anything is done: a slip in an address must not leave it half done
      const owner = "permanent" in b ? old!.owner : parseAddresses(b.owner, 5).join(", ") || null;
      if (old?.task) throw refuse(409, `It is being ${old.task.kind === "delete" ? "deleted" : "suspended"} right now. Try again in a moment`);
      if ("keep" in b) return { limit: this.around(old!, b, owner, by, now), woken: false };
      const c = await this.check(instanceId, vmid), stop = this.obstacle(c);
      if (old?.uid && c.uid && old.uid !== c.uid) { await this.stranger(old, c.name, now); throw refuse(409, `VM ${vmid} is another VM now, so its old time limit was dropped. Look again`); }
      if (!old && stop) throw refuse(409, stop);
      const wake = old !== undefined && old.sleptAt !== null && c.suspended, clock = "permanent" in b ? old!.clock : b.clock;
      const stale = !clock || c.clock.right !== null || c.clock.agent === "off";
      if (wake) {
        const control = this.controlOf(instanceId);
        try {
          const task = await control.wake(vmid, old.uid, clock);
          // what goes wrong (too little memory left on the server) goes wrong at once; then nothing has changed
          for (const until = Date.now() + 6000; Date.now() < until; await pause(400)) {
            const end = await control.outcome(task).catch(() => null);
            if (end && !end.ok) throw new Error(end.said || "Proxmox gave no reason");
            if (end) break;
          }
        } catch (err) { if (!(err instanceof GuestBusy)) throw refuse(502, `It could not be woken up: ${plain(err)}`); }
      } else if (old) this.clockTo(old, clock);
      let row: LimitRow | null = null;
      this.d.mail.drop(instanceId, vmid);
      if ("permanent" in b) { this.post(old!, "permanent", "owner", now, undefined, { woken: wake, stale }); this.forget(old!, now); }
      else {
        row = {
          instanceId, vmid, uid: c.uid, name: c.name, amount: b.amount, unit: b.unit, graceAmount: b.graceAmount, graceUnit: b.graceUnit, note: b.note || null, owner, clock, createdBy: by.user,
          setAt: now, endsAt: limitDates(nowMs, b, this.d.tz()).endsAt, sleptAt: null, askAt: null, kept: false, wokeAt: null, wokeWithHost: false, task: null, triedAt: null, error: null, waiting: null,
          mailed: [], mailError: owner === old?.owner ? old?.mailError ?? null : null,
        };
        this.d.store.limits.add(row);
        this.d.close(instanceId, keyOf(vmid, ""));
        const [known, fresh] = this.owners(row, old);
        if (known.length) this.post(row, "changed", "owner", now, undefined, { woken: wake, stale, to: known });
        if (fresh.length) this.post(row, "given", "owner", now, undefined, { to: fresh });
      }
      this.audit(row ?? old!, row ? (old ? "limit-changed" : "limit-set") : "limit-removed", row ? `suspended on ${this.date(row.endsAt)}${wake ? ", woken up" : ""}` : wake ? "permanent, woken up" : "permanent", by.user, by.ip);
      this.d.changed(instanceId);
      return { limit: row ? this.view(row, now) : null, woken: wake };
    });
  }

  /** What was chosen about its clock counts at once, also for one that woke up before that. */
  private clockTo(old: LimitRow, want: boolean) { if (want !== old.clock) this.d.control(old.instanceId)?.clock(old.vmid, old.uid, want && old.wokeAt !== null && !!this.seen(old)?.woke); }

  /** Its owners now: those who know about it already, and those who are new to it. */
  private owners(r: LimitRow, old: LimitRow | undefined): [string[], string[]] {
    const before = people(old?.owner ?? null).map((a) => a.toLowerCase()), all = people(r.owner);
    return [all.filter((a) => before.includes(a.toLowerCase())), all.filter((a) => !before.includes(a.toLowerCase()))];
  }

  /** Its time stays as it is: only the grace period, the project, its clock or who is reminded has changed. */
  private around(old: LimitRow, b: { graceAmount: number; graceUnit: SpanUnit; note: string | null; owner: string | null; clock: boolean }, owner: string | null, by: { user: string; ip: string | null }, now: number): LimitView {
    const r: LimitRow = { ...old, graceAmount: b.graceAmount, graceUnit: b.graceUnit, note: b.note || null, owner, clock: b.clock, mailError: owner === old.owner ? old.mailError : null };
    if (r.sleptAt !== null && (r.graceAmount !== old.graceAmount || r.graceUnit !== old.graceUnit)) {
      r.askAt = this.asksAt(r, r.sleptAt);
      r.mailed = r.mailed.filter((k) => k !== "grace" && k !== "ask");
    }
    this.d.store.limits.add(r);
    this.clockTo(old, r.clock);
    this.audit(r, "limit-changed", [r.note !== old.note ? "project" : "", r.clock !== old.clock ? (r.clock ? "its clock is set when it wakes up" : "its clock is left alone") : "", owner !== old.owner ? `owner ${owner ?? "none"}` : "", r.askAt !== old.askAt || r.graceAmount !== old.graceAmount || r.graceUnit !== old.graceUnit ? `grace period ${spanText(r.graceAmount, r.graceUnit)}` : ""].filter(Boolean).join(", ") || "nothing new", by.user, by.ip);
    const fresh = this.owners(r, old)[1], state = this.view(r, now).state;
    if (fresh.length) this.post(r, state === "running" ? "given" : state === "kept" ? "kept" : state === "ask" ? "ask" : "suspended", "owner", now, this.seen(r), { to: fresh });
    this.d.changed(r.instanceId);
    return this.view(r, now);
  }

  private seen = (r: LimitRow) => this.d.guests(r.instanceId)?.list.find((g) => g.vmid === r.vmid);

  /** What the owner of a server gets three days before its time is over, for an admin who wants to see it. */
  example(nowMs = Date.now()): Letter {
    const tz = this.d.tz(), end = addDays(dayOf(nowMs, tz), 3), endsAt = atHour(end, EVENING, tz);
    const long = new Intl.DateTimeFormat("en-GB", { timeZone: tz ?? undefined, weekday: "long", day: "numeric", month: "long", year: "numeric" });
    return limitLetter("soon", {
      name: "example-server", vmid: 100, device: "Proxmox", project: "An example", endsAt, sleptAt: null, askAt: atHour(addDays(end, 30), MORNING, tz), days: 3, warned: [1], off: false,
      reason: "This is an example. It is what the owner of a server gets three days before its time is over", answer: true, owner: true, admins: true,
    }, this.date, (s) => long.format(s * 1000).replace(",", ""), `${String(EVENING).padStart(2, "0")}:00`);
  }

  private existing(instanceId: string, vmid: number): LimitRow {
    const r = this.d.store.limits.get(instanceId, vmid);
    if (!r) throw refuse(404, "This VM has no time limit");
    if (r.task) throw refuse(409, `It is being ${r.task.kind === "delete" ? "deleted" : "suspended"} right now`);
    return r;
  }

  /** The project is done early: suspend it now, and let the grace period begin. */
  suspendNow(instanceId: string, vmid: number, by: { user: string; ip: string | null }, nowMs = Date.now()): Promise<LimitView> {
    return this.turn(instanceId, async () => {
      const r = this.existing(instanceId, vmid), now = Math.floor(nowMs / 1000);
      if (r.sleptAt !== null) throw refuse(409, "It is suspended already");
      if (this.d.locked(instanceId)) throw refuse(403, `${instanceId} is protected: nothing on it can be suspended. An admin can unlock it on its card.`);
      const was = r.endsAt;
      await this.start(r, now);
      // nothing is saved then: its time goes on as before
      if (!r.task) throw refuse(409, r.error ?? r.waiting ?? `VM ${vmid} is another VM now, so its time limit was dropped`);
      r.endsAt = Math.min(was, now);
      this.d.store.limits.save(r);
      this.audit(r, "guest-suspend-now", null, by.user, by.ip);
      this.d.changed(instanceId);
      return this.view(r, now);
    });
  }

  /** It stays suspended, and nobody is asked again. */
  keep(instanceId: string, vmid: number, by: { user: string; ip: string | null }): Promise<LimitView> {
    return this.turn(instanceId, async () => {
      const r = this.existing(instanceId, vmid);
      if (r.sleptAt === null) throw refuse(409, "It is not suspended");
      r.kept = true; r.error = null;
      this.d.store.limits.save(r);
      this.d.close(instanceId, keyOf(vmid, ""));
      this.audit(r, "limit-kept", "stays suspended", by.user, by.ip);
      this.post(r, "kept", "owner", Math.floor(Date.now() / 1000), this.seen(r));
      this.d.changed(instanceId);
      return this.view(r);
    });
  }

  /** An admin decided, and typed its name. Only for a VM whose time and grace period are both over. */
  remove(instanceId: string, vmid: number, typed: string, by: { user: string; ip: string | null }, nowMs = Date.now(), waitMs = 10_000): Promise<{ done: boolean }> {
    return this.turn(instanceId, async () => {
      const r = this.existing(instanceId, vmid), now = Math.floor(nowMs / 1000);
      if (r.sleptAt === null || r.askAt === null || now < r.askAt) throw refuse(409, "Its grace period is not over yet, so it cannot be deleted from Lumina");
      if (this.d.locked(instanceId)) throw refuse(403, `${instanceId} is protected: nothing on it can be deleted. An admin can unlock it on its card.`);
      const c = await this.check(instanceId, vmid);
      if (typed.trim().toLowerCase() !== c.name.trim().toLowerCase()) throw refuse(400, "That is not the name of this VM");
      if (!c.rights.remove) throw refuse(409, "Lumina's token on this Proxmox may not delete this VM");
      try { r.task = { kind: "delete", id: await this.controlOf(instanceId).remove(vmid, r.uid), at: now }; }
      catch (err) {
        if (err instanceof OtherGuest) { await this.stranger(r, c.name, now); throw refuse(409, `VM ${vmid} is another VM now, so nothing was deleted`); }
        throw refuse(409, plain(err));
      }
      r.error = null;
      this.d.store.limits.save(r);
      this.audit(r, "guest-delete", c.uid ? `hardware ID ${c.uid}` : null, by.user, by.ip);
      this.d.changed(instanceId);
      // most are gone within seconds, and a refusal comes at once: worth waiting for
      for (const until = Date.now() + waitMs; Date.now() < until; ) {
        await pause(500);
        if (!(await this.follow(r, now))) continue;
        await this.d.refresh(instanceId).catch(() => undefined);
        this.d.changed(instanceId);
        if (r.error) throw refuse(502, r.error);
        return { done: true };
      }
      return { done: false };
    });
  }
}
