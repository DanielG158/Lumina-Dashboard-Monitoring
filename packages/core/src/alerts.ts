import type { Server } from "socket.io";
import type { AlertCondition, AlertOrigin } from "@lumina/sdk";
import type { Store } from "./db.js";
import { duration } from "./email.js";
import type { Notification, Severity } from "./notify.js";

export interface ActiveAlert {
  id: number;
  instanceId: string;
  key: string;
  severity: Severity;
  title: string;
  detail: string | null;
  since: number;
  /** true while a maintenance window is muting this alert's instance */
  suppressed: boolean;
  maintenance: string | null;
  /** "I know, I'm on it": set by a person; daily reminder emails skip the alert until `until` (null: until it is fixed) */
  acknowledged: Ack | null;
  /** when people were told about it (seconds); null while it is held back (maintenance, or a device it depends on is down) */
  notifiedAt: number | null;
  /** the module's own mark of how bad it is (see AlertCondition.rev); a change announces the alert again */
  rev?: string;
  /** held back because this device depends on another one that is down: the name of that one */
  heldBy: string | null;
  /** the device it depends on is checked first before anyone is told (a short wait): the name of that one */
  waitingFor: string | null;
  /** it keeps coming and going: how often it came up within the last hour. Such an alert stays open until it has been quiet for a while (0: it does not) */
  flaps: number;
  /** `flaps` counts a whole day instead of an hour: it is slow, but it never stops */
  flapDay?: boolean;
  /** (one that keeps coming and going) not there right now, since this time in seconds; null while it is there */
  goneAt: number | null;
  /** passed on by another Lumina: the device there, and the problem in its own words */
  origin?: AlertOrigin;
  /** a planned step: sent to whoever gets messages of this severity, however mild it is shown (see AlertCondition.tell) */
  tell?: Severity;
}

/** A problem nobody has said anything about yet: not held back, not acknowledged (here or where it comes from), and there right now. */
export const needsSomeone = (a: ActiveAlert) => a.severity !== "info" && !a.suppressed && !a.heldBy && !a.acknowledged && !a.goneAt && !a.origin?.acknowledged && !a.origin?.goneAt;

export interface Ack {
  by: string;
  at: number;
  until: number | null;
}

interface Tracked extends Omit<ActiveAlert, "suppressed" | "maintenance" | "acknowledged" | "heldBy" | "waitingFor"> {
  absent: number;
  /** when it was first missing (seconds); null while it is there */
  absentSince: number | null;
  /** how often it was raised within the last day */
  dayCount: number;
  /** the worst people ever heard about it: whoever was told about a critical problem is also told that it is over */
  peak: Severity;
  /** false while nobody has been told yet (raised during maintenance, or held back by a dependency) */
  notified: boolean;
  /** the failing device this one depends on, while its alerts are held back */
  heldBy: string | null;
  /** seconds: not announced before this (waiting to see whether the device it depends on is down, or for this one to recover) */
  holdUntil: number | null;
  /** raised while its device was in maintenance */
  inMaint: boolean;
  /** the worst people were told about: a warning that turns critical is news, one that goes up and down around the line is not */
  told: Severity;
  /** in how many polls in a row it was worse than that */
  rising: number;
  /** since when it has been less bad than that (seconds) */
  milderSince: number | null;
  /** it was raised again because it got worse: what it was before */
  was?: Severity;
  /** the message it was told in, when that message was about several */
  group?: number;
}

/**
 * "This device sits behind that one": when the one it depends on (a router, a switch, a VPN) stops answering, the alerts
 * of everything behind it are recorded but not sent, so one problem makes one message instead of one per device.
 */
export interface Dependencies {
  parentOf(instanceId: string): string | null;
  childrenOf(instanceId: string): string[];
  /** the device is running and its latest poll failed */
  failing(instanceId: string): boolean;
  /** seconds to wait for the device it depends on to show up as failing, and for this one to recover after that one is back */
  graceSec(instanceId: string): number;
}

const NO_DEPENDENCIES: Dependencies = { parentOf: () => null, childrenOf: () => [], failing: () => false, graceSec: () => 0 };

interface Pending {
  seen: number;
  /** when it was first seen (seconds) */
  since: number;
  condition: AlertCondition;
}

export interface EngineSettings {
  confirmPolls: number;
  /** however often a device is asked: a problem has to be there this long before anyone is told, and gone this long before it is over (seconds) */
  confirmSeconds?: number;
  clearSeconds?: number;
  muted: string[];
}

const UNREACHABLE = "unreachable";

/** Raised this often within the window, an alert counts as one that keeps coming and going, instead of a new problem each time. */
export const FLAP_AT = 4;
export const FLAP_WINDOW_S = 3600;
/** ...and is only called over once it has stayed away this long. */
export const FLAP_QUIET_S = 15 * 60;
/** The slow kind: two minutes of trouble every twenty minutes is never four times an hour, but it is all day long. */
export const FLAP_DAY_AT = 6;
const DAY_S = 86_400;
/** The more often it came, the longer it has to stay away before that is news. */
const quietNeeded = (dayCount: number) => (dayCount >= 2 * FLAP_DAY_AT ? 3 * 3600 : dayCount >= FLAP_DAY_AT ? 90 * 60 : FLAP_QUIET_S);
/** After it is over, a finding still speaks for the same one seen by another device for this long: that one may be asked less often. */
const LINGER_S = 10 * 60;
/** Problems that were told in one message are over in one message too: the first of them waits this long for the others. */
const TOGETHER_S = 120;
/** How far back "the 5th time in 30 days" looks. */
export const HABIT_DAYS = 30;

const RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };
/** 1st, 2nd, 3rd, 4th, 11th, 21st */
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
const quietText = (dayCount: number) => { const m = quietNeeded(dayCount) / 60; return m < 120 ? `${m} minutes` : `${m / 60} hours`; };
const idOf = (instanceId: string, key: string) => `${instanceId}\u0000${key}`;

/** What a device says it sees right now that another device may be seeing too (see AlertCondition.same). */
interface Claim { key: string; ids: string[]; weight: number; severity: Severity; /** over since (seconds); it counts a little longer */ goneAt?: number }

/** A mute is stored as "key" (older ones: that alert on every device) or "instance<TAB>key" (that alert on one device). */
export const muteEntry = (instanceId: string, key: string) => `${instanceId}\t${key}`;
const isMuted = (set: Set<string>, instanceId: string, key: string) => set.has(key) || set.has(muteEntry(instanceId, key));

export class AlertEngine {
  private firing = new Map<string, Tracked>();
  private pending = new Map<string, Pending>();
  /** when each alert was raised within the last day (seconds) */
  private raises = new Map<string, number[]>();
  /** when open pages were last told that only an alert's detail changed (seconds) */
  private detailSentAt = 0;
  /** per device, the alerts that are true but told by another one already */
  private covered = new Map<string, Set<string>>();
  /** what each device said last that another one may see too; kept in storage, so a restart does not raise the same thing twice */
  private claims: Record<string, Claim[]>;
  private groups = 0;
  /** "fixed" for a part of the problems that were told together, by the number of that message */
  private over = new Map<number, { list: Tracked[]; since: number }>();

  constructor(
    private store: Store,
    private io: Server,
    private notify: (n: Notification) => Promise<void>,
    private settings: () => EngineSettings,
    private maintenance: (instanceId: string) => { name: string } | null = () => null,
    private deps: Dependencies = NO_DEPENDENCIES,
  ) {
    for (const e of store.events.raisedSince(Math.floor(Date.now() / 1000) - DAY_S)) {
      const id = idOf(e.instanceId, e.key);
      this.raises.set(id, [...(this.raises.get(id) ?? []), e.ts]);
    }
    this.claims = store.settings.get<Record<string, Claim[]>>("alertClaims", {});
    // Alerts that were firing before a restart keep firing, so a restart never re-sends notifications.
    for (const e of store.events.firing()) {
      const id = idOf(e.instanceId, e.key);
      const f = this.flapping(id, Math.floor(Date.now() / 1000));
      this.firing.set(id, {
        id: e.id, instanceId: e.instanceId, key: e.key, severity: e.severity, title: e.title, detail: e.detail, since: e.ts, absent: 0, notified: e.notified,
        notifiedAt: e.notified ? e.ts : null, heldBy: null, holdUntil: null, inMaint: !e.notified && maintenance(e.instanceId) !== null,
        ...f, goneAt: null, told: e.severity, peak: e.severity, rising: 0, milderSince: null, absentSince: null,
      });
    }
  }

  /** Does it keep coming and going: four times in an hour, or six in a day? */
  private flapping(id: string, nowS: number): { flaps: number; flapDay: boolean; dayCount: number } {
    const day = (this.raises.get(id) ?? []).filter((t) => nowS - t < DAY_S), hour = day.filter((t) => nowS - t < FLAP_WINDOW_S).length;
    const byHour = hour >= FLAP_AT, byDay = day.length >= FLAP_DAY_AT;
    return { flaps: byHour ? hour : byDay ? day.length : 0, flapDay: !byHour && byDay, dayCount: day.length };
  }

  /** Notes that an alert was raised, and says whether it now counts as one that keeps coming and going. */
  private noteRaise(id: string, nowS: number) {
    this.raises.set(id, [...(this.raises.get(id) ?? []).filter((t) => nowS - t < DAY_S), nowS].slice(-200));
    if (this.raises.size > 500) for (const [k, l] of this.raises) if (nowS - l[l.length - 1] >= DAY_S) this.raises.delete(k);
    return this.flapping(id, nowS);
  }

  private stillOpen(group: number) { for (const a of this.firing.values()) if (a.group === group && a.goneAt === null) return true; return false; }

  /** What can be called fixed now. One of several that were told together waits for the rest (tick() ends the wait). */
  private together(resolved: Tracked[], nowS: number): Tracked[] {
    const out = resolved.filter((a) => a.group === undefined);
    for (const g of new Set(resolved.map((a) => a.group))) {
      if (g === undefined) continue;
      const w = this.over.get(g) ?? { list: [], since: nowS };
      w.list.push(...resolved.filter((a) => a.group === g));
      if (this.stillOpen(g)) this.over.set(g, w); else { this.over.delete(g); out.push(...w.list); }
    }
    return out;
  }

  /** Lumina stops: what was waiting for company is told now. */
  async letGo() {
    const waiting = [...this.over.values()];
    this.over.clear();
    for (const w of waiting) await this.dispatch(w.list[0].instanceId, [], w.list);
  }

  /** Remembers what this device sees that others may see too. */
  private claim(instanceId: string, list: AlertCondition[], isUnknown: (key: string) => boolean, nowS: number) {
    const mine: Claim[] = list.filter((c) => c.same?.ids.length).map((c) => ({ key: c.key, ids: c.same!.ids, weight: c.same!.weight, severity: c.severity }));
    for (const old of this.claims[instanceId] ?? []) {
      if (mine.some((x) => x.key === old.key)) continue;
      // not known this time (right after a start its drives are not read yet) is not the same as gone
      if (isUnknown(old.key)) mine.push({ key: old.key, ids: old.ids, weight: old.weight, severity: old.severity });
      else if (nowS - (old.goneAt ?? nowS) < LINGER_S) mine.push({ ...old, goneAt: old.goneAt ?? nowS });
    }
    if (JSON.stringify(this.claims[instanceId] ?? []) === JSON.stringify(mine)) return;
    const { [instanceId]: _old, ...rest } = this.claims;
    this.claims = mine.length ? { ...rest, [instanceId]: mine } : rest;
    this.store.settings.set("alertClaims", this.claims);
  }

  /** A device that was removed or switched off says nothing any more, not even for a while. */
  private dropClaims(instanceId: string) {
    if (!this.claims[instanceId]) return;
    const { [instanceId]: _old, ...rest } = this.claims;
    this.claims = rest;
    this.store.settings.set("alertClaims", rest);
  }

  /** Another device reports the same finding, at least as seriously, and is the better source for it: its name. */
  private coveredBy(instanceId: string, c: AlertCondition): string | null {
    if (!c.same?.ids.length) return null;
    for (const [other, list] of Object.entries(this.claims)) {
      if (other === instanceId) continue;
      for (const x of list) {
        if (RANK[x.severity] < RANK[c.severity] || !x.ids.some((i) => c.same!.ids.includes(i))) continue;
        if (x.weight > c.same.weight || (x.weight === c.same.weight && other < instanceId)) return other;
      }
    }
    return null;
  }

  /** The same finding was told already by another device, and this one takes over: nobody needs to hear it twice. */
  private toldElsewhere(instanceId: string, c: AlertCondition): Tracked | null {
    if (!c.same?.ids.length) return null;
    for (const [other, list] of Object.entries(this.claims)) {
      if (other === instanceId) continue;
      for (const x of list) {
        const a = x.ids.some((i) => c.same!.ids.includes(i)) ? this.firing.get(idOf(other, x.key)) : undefined;
        if (a?.notified && RANK[a.told] >= RANK[c.severity]) return a;
      }
    }
    return null;
  }

  active(): ActiveAlert[] {
    const muted = new Set(this.settings().muted);
    const acks = this.liveAcks();
    return [...this.firing.values()]
      .filter((a) => !isMuted(muted, a.instanceId, a.key))
      .map(({ absent: _a, absentSince: _as, dayCount: _dc, peak: _p, told: _t, group: _g, rising: _r, milderSince: _ms, was: _w, notified, heldBy, holdUntil, inMaint: _m, ...a }) => {
        const m = this.maintenance(a.instanceId);
        const held = notified ? null : heldBy;
        const waiting = !notified && !held && holdUntil !== null ? this.deps.parentOf(a.instanceId) : null;
        return { ...a, suppressed: m !== null, maintenance: m?.name ?? null, acknowledged: acks[a.id] ?? null, heldBy: held, waitingFor: waiting };
      })
      .sort((a, b) => b.since - a.since);
  }

  private acks: Record<string, Ack> | null = null;

  /** Acknowledgements that still count: not expired, and the alert is still there. Kept in memory; storage changes only when they do. */
  private liveAcks(): Record<string, Ack> {
    const all = (this.acks ??= this.store.settings.get<Record<string, Ack>>("acks", {}));
    const nowS = Math.floor(Date.now() / 1000);
    const ids = Object.keys(all);
    if (!ids.length) return all;
    const open = new Set([...this.firing.values()].map((a) => String(a.id)));
    const keep = Object.fromEntries(Object.entries(all).filter(([id, a]) => open.has(id) && (a.until === null || a.until > nowS)));
    if (Object.keys(keep).length !== ids.length) this.saveAcks(keep);
    return this.acks!;
  }

  private saveAcks(acks: Record<string, Ack>) {
    this.acks = acks;
    this.store.settings.set("acks", acks);
  }

  /** Acknowledge one firing alert. `seconds` null means until it is fixed. Returns false when there is no such alert. */
  acknowledge(instanceId: string, key: string, by: string, seconds: number | null): boolean {
    const a = this.firing.get(`${instanceId}\u0000${key}`);
    if (!a) return false;
    const now = Math.floor(Date.now() / 1000);
    this.saveAcks({ ...this.liveAcks(), [String(a.id)]: { by, at: now, until: seconds === null ? null : now + seconds } });
    this.io.emit("alerts:changed");
    return true;
  }

  unacknowledge(instanceId: string, key: string): boolean {
    const a = this.firing.get(`${instanceId}\u0000${key}`);
    if (!a) return false;
    const { [String(a.id)]: _gone, ...rest } = this.liveAcks();
    this.saveAcks(rest);
    this.io.emit("alerts:changed");
    return true;
  }

  /** Alerts that are true but told by another one: for a Lumina that watches this one, so it does not call them fixed. */
  coveredNow(): { instanceId: string; key: string }[] {
    return [...this.covered].flatMap(([instanceId, keys]) => [...keys].map((key) => ({ instanceId, key })));
  }

  forInstance(instanceId: string): ActiveAlert[] {
    return this.active().filter((a) => a.instanceId === instanceId);
  }

  /** The highest device up the chain this one depends on that is failing now (null: none is). */
  failingAncestor(instanceId: string): string | null {
    let found: string | null = null;
    const seen = new Set([instanceId]);
    for (let cur = this.deps.parentOf(instanceId); cur && !seen.has(cur) && seen.size < 32; cur = this.deps.parentOf(cur)) {
      seen.add(cur);
      const open = this.firing.get(idOf(cur, UNREACHABLE));
      if (this.deps.failing(cur) || (open && open.goneAt === null)) found = cur;
    }
    return found;
  }

  /** Every device that depends on this one, directly or further down the chain. */
  private dependents(instanceId: string): string[] {
    const out: string[] = [];
    const seen = new Set([instanceId]);
    const walk = (id: string) => {
      for (const c of this.deps.childrenOf(id)) if (!seen.has(c) && seen.size < 256) { seen.add(c); out.push(c); walk(c); }
    };
    walk(instanceId);
    return out;
  }

  /**
   * Runs every few seconds. Alerts held back because of a dependency are sent once they turn out to be real: the device
   * they depend on never went down, or it came back and this one is still broken a little later. Ones that recover
   * meanwhile are closed without a word.
   */
  async tick(now = Date.now() / 1000) {
    const muted = new Set(this.settings().muted);
    const due = new Map<string, { list: Tracked[]; suffix?: string }>();
    let changed = false;
    for (const a of this.firing.values()) {
      if (a.notified || a.goneAt !== null || isMuted(muted, a.instanceId, a.key) || this.maintenance(a.instanceId)) continue;
      // Raised while the device was in maintenance, and the window is over: a moment for the device to be asked again (when it answers,
      // evaluate() tells what is still wrong), and then it is told from here. A device that stays off never answers, and that is
      // exactly what somebody has to hear.
      if (!a.heldBy && a.holdUntil === null && !this.deps.parentOf(a.instanceId)) { a.holdUntil = now + this.deps.graceSec(a.instanceId); a.inMaint = true; continue; }
      const anc = this.failingAncestor(a.instanceId);
      if (anc) {
        if (a.heldBy !== anc || a.holdUntil !== null) { a.heldBy = anc; a.holdUntil = null; changed = true; }
        continue;
      }
      // the device it depends on is back: give this one the same moment to recover before anyone is told
      if (a.heldBy && a.holdUntil === null) { a.holdUntil = now + this.deps.graceSec(a.instanceId); changed = true; continue; }
      if (a.holdUntil !== null && now < a.holdUntil) continue;
      const suffix = a.heldBy ? `still active after ${a.heldBy} came back` : a.inMaint ? "still active after maintenance" : undefined;
      a.notified = true;
      a.notifiedAt = Math.floor(now);
      a.heldBy = null;
      a.holdUntil = null;
      this.store.events.setNotified(a.id);
      const key = `${a.instanceId}\u0000${suffix ?? ""}`;
      const g = due.get(key) ?? { list: [], suffix };
      g.list.push(a);
      due.set(key, g);
      changed = true;
    }
    if (changed) this.io.emit("alerts:changed");
    for (const g of due.values()) await this.dispatch(g.list[0].instanceId, g.list, [], g.suffix);
    for (const [g, w] of [...this.over]) {
      if (this.stillOpen(g) && now - w.since < TOGETHER_S) continue;
      this.over.delete(g);
      await this.dispatch(w.list[0].instanceId, [], w.list);
    }
  }

  /**
   * Called after every poll. `conditions` is null when the poll failed: then only reachability is known, so module
   * conditions are left untouched and only the "unreachable" alert is raised once the instance counts as down.
   */
  async evaluate(instanceId: string, r: { conditions: AlertCondition[] | null; down: boolean; error: string | null; unknown?: string[]; covered?: string[] }, now = Date.now() / 1000) {
    const nowS = Math.floor(now);
    const isUnknown = (key: string) => (r.unknown ?? []).some((p) => key.startsWith(p));
    const { confirmPolls, muted, confirmSeconds = 0, clearSeconds = 0 } = this.settings();
    const mutedSet = new Set(muted);
    const scopeAll = r.conditions !== null;
    if (!scopeAll && !r.down) return;

    if (r.conditions) this.claim(instanceId, r.conditions, isUnknown, nowS);
    /** true, but told by another alert already: another part of the same device, or a device that knows more about it */
    const covered = new Set<string>();
    const list = (r.conditions ?? []).filter((c) => {
      if (this.coveredBy(instanceId, c) === null) return true;
      covered.add(c.key);
      return false;
    });
    for (const key of r.covered ?? []) covered.add(key);
    // muted here: nobody wants to hear it, but it is not fixed either, and a Lumina that watches this one must not say so
    for (const c of list) if (isMuted(mutedSet, instanceId, c.key)) covered.add(c.key);
    if (r.conditions) this.covered.set(instanceId, covered);
    if (r.down) list.push({ key: UNREACHABLE, severity: "critical", title: `${instanceId} is unreachable`, detail: r.error ?? undefined });
    // "unreachable" has a rule of its own (three failed checks that span a minute), so it counts at once
    const threshold = (key: string) => (key === UNREACHABLE ? 1 : confirmPolls);
    const lasting = (key: string) => (key === UNREACHABLE ? 0 : confirmSeconds);
    const clearing = (key: string) => (key === UNREACHABLE ? 0 : clearSeconds);

    const fired: Tracked[] = [];
    const resolved: Tracked[] = [];
    const present = new Set<string>();
    const maint = this.maintenance(instanceId);

    // Anything raised during maintenance that is still broken once the window is over is reported now.
    if (!maint && scopeAll) {
      // (a device that depends on another is handled by tick(), which first checks that one)
      const here = new Set(list.map((c) => c.key));
      // only what is still there: "unreachable" is over, now that the device answers
      const catchUp = this.deps.parentOf(instanceId) ? [] : [...this.firing.values()].filter((a) => a.instanceId === instanceId && !a.notified && a.goneAt === null && here.has(a.key) && !isMuted(mutedSet, instanceId, a.key));
      if (catchUp.length) {
        for (const a of catchUp) { a.notified = true; a.notifiedAt = nowS; a.inMaint = false; a.holdUntil = null; this.store.events.setNotified(a.id); }
        await this.dispatch(instanceId, catchUp, [], "still active after maintenance");
      }
    }

    let changed = false;
    for (const c of list) {
      if (isMuted(mutedSet, instanceId, c.key)) continue;
      const id = idOf(instanceId, c.key);
      present.add(id);
      const existing = this.firing.get(id);
      // It got worse: the open entry is closed without a "fixed" message and raised again, so people hear about it once more, the
      // history shows each step, and an earlier "I know" does not cover it. (After a restart the first mark seen is only noted.)
      if (existing) {
        existing.rising = RANK[c.severity] > RANK[existing.told] ? existing.rising + 1 : 0;
        if (RANK[c.severity] >= RANK[existing.told]) existing.milderSince = null;
        else if (nowS - (existing.milderSince ??= nowS) >= FLAP_WINDOW_S) { existing.told = c.severity; existing.milderSince = null; }
      }
      const worse = existing?.notified === true && ((existing.rev !== undefined && c.rev !== undefined && c.rev !== existing.rev) || existing.rising >= threshold(c.key));
      if (existing && worse) {
        this.store.events.resolve(existing.id);
        this.firing.delete(id);
        this.pending.set(id, { seen: threshold(c.key), since: 0, condition: c });
      } else if (existing) {
        if (c.rev !== undefined) existing.rev = c.rev;
        existing.absent = 0;
        existing.absentSince = null;
        // one that keeps coming and going is back: the same open alert goes on, and nobody is told again
        if (existing.goneAt !== null) {
          const f = this.noteRaise(id, nowS);
          existing.goneAt = null; existing.dayCount = f.dayCount;
          if (f.flaps > existing.flaps) { existing.flaps = f.flaps; existing.flapDay = f.flapDay; }
          changed = true;
        }
        if (existing.title !== c.title || existing.severity !== c.severity || JSON.stringify(existing.origin) !== JSON.stringify(c.origin)) changed = true;
        // a detail can move with every poll ("37% done"): open pages hear about that now and then, not each time
        else if (existing.detail !== (c.detail ?? null) && nowS - this.detailSentAt >= 30) { this.detailSentAt = nowS; changed = true; }
        existing.origin = c.origin;
        existing.tell = c.tell;
        existing.severity = c.severity;
        existing.title = c.title;
        existing.detail = c.detail ?? null;
        continue;
      }
      const p = this.pending.get(id) ?? { seen: 0, since: nowS, condition: c };
      p.seen += 1;
      p.condition = c;
      this.pending.set(id, p);
      if (c.urgent || (p.seen >= threshold(c.key) && nowS - p.since >= lasting(c.key))) {
        this.pending.delete(id);
        // raised again because it got worse is a step in one problem, not a return
        const f = worse ? { flaps: existing!.flaps, flapDay: existing!.flapDay ?? false, dayCount: existing!.dayCount } : this.noteRaise(id, nowS);
        const before = worse ? null : this.toldElsewhere(instanceId, c);
        // Behind a device that is failing: recorded, not sent. Unreachable with a device it depends on that still looks
        // fine: wait a moment, since that one is often found down a poll later.
        const anc = this.failingAncestor(instanceId);
        const checkFirst = !anc && c.key === UNREACHABLE && this.deps.parentOf(instanceId) !== null;
        const quiet = maint !== null || anc !== null || checkFirst;
        const eventId = this.store.events.insert({ instanceId, key: c.key, severity: c.severity, title: c.title, detail: c.detail ?? null, notified: !quiet });
        const a: Tracked = {
          id: eventId, instanceId, key: c.key, severity: c.severity, title: c.title, detail: c.detail ?? null, since: nowS, absent: 0, notified: !quiet, rev: c.rev,
          notifiedAt: quiet ? null : (before?.notifiedAt ?? nowS), heldBy: maint ? null : anc, holdUntil: !maint && checkFirst ? nowS + this.deps.graceSec(instanceId) : null, inMaint: maint !== null,
          ...f, goneAt: null, absentSince: null, peak: existing && RANK[existing.peak] > RANK[c.severity] ? existing.peak : c.severity, ...(c.origin ? { origin: c.origin } : {}), ...(c.tell ? { tell: c.tell } : {}),
          told: c.severity, rising: 0, milderSince: null, ...(worse && RANK[existing!.told] < RANK[c.severity] ? { was: existing!.told } : {}),
        };
        this.firing.set(id, a);
        if (!quiet && !before) fired.push(a);
        else this.io.emit("alerts:changed");
      }
    }

    if (scopeAll) {
      for (const id of [...this.pending.keys()]) if (id.startsWith(`${instanceId}\u0000`) && !present.has(id)) this.pending.delete(id);
    }

    for (const [id, a] of [...this.firing]) {
      if (a.instanceId !== instanceId || present.has(id) || isUnknown(a.key)) continue;
      if (!scopeAll && a.key !== UNREACHABLE) continue;
      // Now reported by another device that knows more about it: closed without a "fixed" message, because it is not fixed.
      if (covered.has(a.key)) {
        this.store.events.resolve(a.id);
        this.firing.delete(id);
        changed = true;
        continue;
      }
      a.absent += 1;
      a.absentSince ??= nowS;
      const silenced = isMuted(mutedSet, instanceId, a.key);
      if ((a.absent < threshold(a.key) || nowS - a.absentSince < clearing(a.key)) && !silenced) continue;
      // One that keeps coming and going stays open until it has been quiet for a while, so it is one message instead of dozens.
      if (a.flaps && !silenced) {
        if (a.goneAt === null) { a.goneAt = nowS; changed = true; }
        if (nowS - a.goneAt < quietNeeded(a.dayCount)) continue;
      }
      this.store.events.resolve(a.id, a.goneAt ?? undefined);
      this.firing.delete(id);
      if (!silenced && a.notified) resolved.push(a);
    }

    if (fired.length || resolved.length || changed) this.io.emit("alerts:changed");
    const over = this.together(resolved, nowS);
    if (fired.length || over.length) await this.dispatch(instanceId, fired, over);
  }

  /** An instance was renamed: its alerts carry on under the new name without being resolved or announced again. */
  rename(from: string, to: string) {
    const f = [...this.firing.entries()].filter(([, a]) => a.instanceId === from);
    for (const [k, a] of f) { this.firing.delete(k); a.instanceId = to; this.firing.set(`${to}\u0000${a.key}`, a); }
    for (const k of [...this.pending.keys()]) {
      if (!k.startsWith(`${from}\u0000`)) continue;
      const v = this.pending.get(k)!;
      this.pending.delete(k);
      this.pending.set(`${to}\u0000${k.slice(from.length + 1)}`, v);
    }
    for (const k of [...this.raises.keys()]) {
      if (!k.startsWith(`${from}\u0000`)) continue;
      this.raises.set(`${to}\u0000${k.slice(from.length + 1)}`, this.raises.get(k)!);
      this.raises.delete(k);
    }
    for (const w of this.over.values()) for (const a of w.list) if (a.instanceId === from) a.instanceId = to;
    const told = this.covered.get(from);
    if (told) { this.covered.delete(from); this.covered.set(to, told); }
    const { [from]: said, ...others } = this.claims;
    if (said) { this.claims = { ...others, [to]: said }; this.store.settings.set("alertClaims", this.claims); }
    if (f.length) this.io.emit("alerts:changed");
  }

  /** Alerts of one kind are no longer wanted (a check was switched off): close them without announcing a "fixed" for each. */
  closeQuietly(instanceId: string, keyPrefixes: string[]) {
    const mine = (key: string) => keyPrefixes.some((p) => key.startsWith(p));
    let changed = false;
    for (const [id, a] of this.firing) {
      if (a.instanceId !== instanceId || !mine(a.key)) continue;
      this.store.events.resolve(a.id);
      this.firing.delete(id);
      changed = true;
    }
    for (const id of [...this.pending.keys()]) if (id.startsWith(`${instanceId}\u0000`) && mine(id.slice(instanceId.length + 1))) this.pending.delete(id);
    if (changed) this.io.emit("alerts:changed");
  }

  /** Instance removed or disabled: close its alerts quietly. */
  clearInstance(instanceId: string) {
    for (const [g, w] of [...this.over]) if (w.list[0].instanceId === instanceId) this.over.delete(g);
    this.dropClaims(instanceId);
    this.covered.delete(instanceId);
    let changed = false;
    for (const [id, a] of this.firing) {
      if (a.instanceId !== instanceId) continue;
      this.store.events.resolve(a.id);
      this.firing.delete(id);
      changed = true;
    }
    for (const id of [...this.pending.keys()]) if (id.startsWith(`${instanceId}\u0000`)) this.pending.delete(id);
    if (changed) this.io.emit("alerts:changed");
  }

  /** How often this one comes up, in words: it helps to decide whether to get up for it. */
  private habitNote(a: Tracked): string | undefined {
    if (a.tell) return undefined; // it was planned
    if (a.flaps) return `It keeps coming and going: ${a.flaps} times in the last ${a.flapDay ? "day" : "hour"}. The next message comes when it has been quiet for ${quietText(a.dayCount)}.`;
    const h = this.store.events.habit(a.instanceId, a.key, Math.floor(Date.now() / 1000) - HABIT_DAYS * 86400);
    if (h.times < 3) return undefined;
    return `${ordinal(h.times)} time in ${HABIT_DAYS} days${h.typicalSec !== null ? `, usually over after ${duration(h.typicalSec)}` : ""}.`;
  }

  private async dispatch(instanceId: string, fired: Tracked[], resolved: Tracked[], suffix?: string) {
    if (fired.length > 1) { this.groups++; for (const a of fired) a.group = this.groups; }
    for (const a of fired) { a.told = a.severity; if (RANK[a.severity] > RANK[a.peak]) a.peak = a.severity; } // it may have got worse during maintenance
    const notes = new Map(fired.map((a) => [a, a.was === "warning" ? "It was a warning before." : this.habitNote(a)]));
    for (const a of resolved) notes.set(a, a.flaps ? `It came and went; it has now been quiet for ${quietText(a.dayCount)}.` : undefined);
    const line = (a: Tracked) => `- ${a.title}${a.detail ? ` (${a.detail})` : ""}`;
    const many = (list: Tracked[]) => [...list.slice(0, 10).map(line), ...(list.length > 10 ? [`...and ${list.length - 10} more`] : [])];
    const sent = (a: Tracked): Severity => (a.tell && RANK[a.tell] > RANK[a.severity] ? a.tell : a.severity);
    const worst = (list: Tracked[]): Severity => list.reduce<Severity>((w, a) => (RANK[sent(a)] > RANK[w] ? sent(a) : w), "info");
    const item = (a: Tracked) => ({ key: a.key, severity: sent(a), title: a.title, detail: a.detail, since: a.since, instanceId: a.instanceId, ...(notes.get(a) ? { note: notes.get(a) } : {}) });
    const behind = fired.some((a) => a.key === UNREACHABLE) ? this.dependents(instanceId) : [];
    const behindLine = behind.length
      ? [`Also behind it: ${behind.slice(0, 8).join(", ")}${behind.length > 8 ? ` and ${behind.length - 8} more` : ""}. Their alerts are held back while ${instanceId} is down.`]
      : [];
    if (fired.length) {
      const one = fired.length === 1 ? fired[0] : null;
      await this.notify({
        severity: worst(fired), resolved: false, instanceId, kind: "new", items: fired.map(item),
        title: one ? one.title : `${fired.length} ${suffix ? "alerts" : "new alerts"} on ${instanceId}`,
        lines: [...(one ? [one.detail, notes.get(one)].filter((x): x is string => !!x) : many(fired)), ...behindLine, ...(suffix ? [`(${suffix})`] : [])],
      });
    }
    if (resolved.length) {
      // whoever heard the worst of it also hears that it is over, however mild it was in the end
      for (const a of resolved) a.severity = a.peak;
      const one = resolved.length === 1 ? resolved[0] : null;
      await this.notify({
        severity: worst(resolved), resolved: true, instanceId, kind: "resolved", items: resolved.map(item),
        title: one ? one.title : `${resolved.length} alerts resolved on ${instanceId}`,
        lines: one ? [notes.get(one)].filter((x): x is string => !!x) : many(resolved),
      });
    }
  }
}
