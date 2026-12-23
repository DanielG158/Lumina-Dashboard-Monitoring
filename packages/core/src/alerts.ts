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
  /** (one that keeps coming and going) not there right now, since this time in seconds; null while it is there */
  goneAt: number | null;
  /** passed on by another Lumina: the device there, and the problem in its own words */
  origin?: AlertOrigin;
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
  condition: AlertCondition;
}

export interface EngineSettings {
  confirmPolls: number;
  muted: string[];
}

const UNREACHABLE = "unreachable";

/** Raised this often within the window, an alert counts as one that keeps coming and going, instead of a new problem each time. */
export const FLAP_AT = 4;
export const FLAP_WINDOW_S = 3600;
/** ...and is only called over once it has stayed away this long. */
export const FLAP_QUIET_S = 15 * 60;
/** How far back "the 5th time in 30 days" looks. */
export const HABIT_DAYS = 30;

const RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };
/** 1st, 2nd, 3rd, 4th, 11th, 21st */
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
const idOf = (instanceId: string, key: string) => `${instanceId}\u0000${key}`;

/** What a device says it sees right now that another device may be seeing too (see AlertCondition.same). */
interface Claim { key: string; ids: string[]; weight: number; severity: Severity }

/** A mute is stored as "key" (older ones: that alert on every device) or "instance<TAB>key" (that alert on one device). */
export const muteEntry = (instanceId: string, key: string) => `${instanceId}\t${key}`;
const isMuted = (set: Set<string>, instanceId: string, key: string) => set.has(key) || set.has(muteEntry(instanceId, key));

export class AlertEngine {
  private firing = new Map<string, Tracked>();
  private pending = new Map<string, Pending>();
  /** when each alert was raised within the last hour (seconds) */
  private raises = new Map<string, number[]>();
  /** when open pages were last told that only an alert's detail changed (seconds) */
  private detailSentAt = 0;
  /** per device, the alerts that are true but told by another one already */
  private covered = new Map<string, Set<string>>();
  /** what each device said last that another one may see too; kept in storage, so a restart does not raise the same thing twice */
  private claims: Record<string, Claim[]>;

  constructor(
    private store: Store,
    private io: Server,
    private notify: (n: Notification) => Promise<void>,
    private settings: () => EngineSettings,
    private maintenance: (instanceId: string) => { name: string } | null = () => null,
    private deps: Dependencies = NO_DEPENDENCIES,
  ) {
    for (const e of store.events.raisedSince(Math.floor(Date.now() / 1000) - FLAP_WINDOW_S)) {
      const id = idOf(e.instanceId, e.key);
      this.raises.set(id, [...(this.raises.get(id) ?? []), e.ts]);
    }
    this.claims = store.settings.get<Record<string, Claim[]>>("alertClaims", {});
    // Alerts that were firing before a restart keep firing, so a restart never re-sends notifications.
    for (const e of store.events.firing()) {
      const id = idOf(e.instanceId, e.key);
      const times = this.raises.get(id)?.length ?? 0;
      this.firing.set(id, {
        id: e.id, instanceId: e.instanceId, key: e.key, severity: e.severity, title: e.title, detail: e.detail, since: e.ts, absent: 0, notified: e.notified,
        notifiedAt: e.notified ? e.ts : null, heldBy: null, holdUntil: null, inMaint: !e.notified && maintenance(e.instanceId) !== null,
        flaps: times >= FLAP_AT ? times : 0, goneAt: null, told: e.severity, rising: 0, milderSince: null,
      });
    }
  }

  /** Notes when an alert was raised, and returns how often that was within the last hour. */
  private noteRaise(id: string, nowS: number): number {
    const recent = (this.raises.get(id) ?? []).filter((t) => nowS - t < FLAP_WINDOW_S);
    recent.push(nowS);
    this.raises.set(id, recent);
    if (this.raises.size > 500) for (const [k, l] of this.raises) if (nowS - l[l.length - 1] >= FLAP_WINDOW_S) this.raises.delete(k);
    return recent.length;
  }

  /** Remembers what this device sees that others may see too. */
  private claim(instanceId: string, list: AlertCondition[]) {
    const mine: Claim[] = list.filter((c) => c.same?.ids.length).map((c) => ({ key: c.key, ids: c.same!.ids, weight: c.same!.weight, severity: c.severity }));
    if (JSON.stringify(this.claims[instanceId] ?? []) === JSON.stringify(mine)) return;
    const { [instanceId]: _old, ...rest } = this.claims;
    this.claims = mine.length ? { ...rest, [instanceId]: mine } : rest;
    this.store.settings.set("alertClaims", this.claims);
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

  active(): ActiveAlert[] {
    const muted = new Set(this.settings().muted);
    const acks = this.liveAcks();
    return [...this.firing.values()]
      .filter((a) => !isMuted(muted, a.instanceId, a.key))
      .map(({ absent: _a, notified, heldBy, holdUntil, inMaint: _m, ...a }) => {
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
      // Without a dependency, alerts raised during maintenance are reported on the device's next poll (see evaluate).
      if (!a.heldBy && a.holdUntil === null && !this.deps.parentOf(a.instanceId)) continue;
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
  }

  /**
   * Called after every poll. `conditions` is null when the poll failed: then only reachability is known, so module
   * conditions are left untouched and only the "unreachable" alert is raised once the instance counts as down.
   */
  async evaluate(instanceId: string, r: { conditions: AlertCondition[] | null; down: boolean; error: string | null; unknown?: string[]; covered?: string[] }, now = Date.now() / 1000) {
    const nowS = Math.floor(now);
    const isUnknown = (key: string) => (r.unknown ?? []).some((p) => key.startsWith(p));
    const { confirmPolls, muted } = this.settings();
    const mutedSet = new Set(muted);
    const scopeAll = r.conditions !== null;
    if (!scopeAll && !r.down) return;

    if (r.conditions) this.claim(instanceId, r.conditions);
    /** true, but told by another alert already: another part of the same device, or a device that knows more about it */
    const covered = new Set<string>();
    const list = (r.conditions ?? []).filter((c) => {
      if (this.coveredBy(instanceId, c) === null) return true;
      covered.add(c.key);
      return false;
    });
    for (const key of r.covered ?? []) covered.add(key);
    if (r.conditions) this.covered.set(instanceId, covered);
    if (r.down) list.push({ key: UNREACHABLE, severity: "critical", title: `${instanceId} is unreachable`, detail: r.error ?? undefined });
    const threshold = (key: string) => (key === UNREACHABLE ? 1 : confirmPolls);

    const fired: Tracked[] = [];
    const resolved: Tracked[] = [];
    const present = new Set<string>();
    const maint = this.maintenance(instanceId);

    // Anything raised during maintenance that is still broken once the window is over is reported now.
    if (!maint && scopeAll) {
      // (a device that depends on another is handled by tick(), which first checks that one)
      const catchUp = this.deps.parentOf(instanceId) ? [] : [...this.firing.values()].filter((a) => a.instanceId === instanceId && !a.notified && a.goneAt === null && !isMuted(mutedSet, instanceId, a.key));
      if (catchUp.length) {
        for (const a of catchUp) { a.notified = true; a.notifiedAt = nowS; a.inMaint = false; this.store.events.setNotified(a.id); }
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
        this.pending.set(id, { seen: threshold(c.key), condition: c });
      } else if (existing) {
        if (c.rev !== undefined) existing.rev = c.rev;
        existing.absent = 0;
        // one that keeps coming and going is back: the same open alert goes on, and nobody is told again
        if (existing.goneAt !== null) { existing.goneAt = null; existing.flaps = Math.max(existing.flaps, this.noteRaise(id, nowS)); changed = true; }
        if (existing.title !== c.title || existing.severity !== c.severity || JSON.stringify(existing.origin) !== JSON.stringify(c.origin)) changed = true;
        // a detail can move with every poll ("37% done"): open pages hear about that now and then, not each time
        else if (existing.detail !== (c.detail ?? null) && nowS - this.detailSentAt >= 30) { this.detailSentAt = nowS; changed = true; }
        existing.origin = c.origin;
        existing.severity = c.severity;
        existing.title = c.title;
        existing.detail = c.detail ?? null;
        continue;
      }
      const p = this.pending.get(id) ?? { seen: 0, condition: c };
      p.seen += 1;
      p.condition = c;
      this.pending.set(id, p);
      if (p.seen >= threshold(c.key)) {
        this.pending.delete(id);
        // raised again because it got worse is a step in one problem, not a return
        const times = worse ? 1 : this.noteRaise(id, nowS);
        // Behind a device that is failing: recorded, not sent. Unreachable with a device it depends on that still looks
        // fine: wait a moment, since that one is often found down a poll later.
        const anc = this.failingAncestor(instanceId);
        const checkFirst = !anc && c.key === UNREACHABLE && this.deps.parentOf(instanceId) !== null;
        const quiet = maint !== null || anc !== null || checkFirst;
        const eventId = this.store.events.insert({ instanceId, key: c.key, severity: c.severity, title: c.title, detail: c.detail ?? null, notified: !quiet });
        const a: Tracked = {
          id: eventId, instanceId, key: c.key, severity: c.severity, title: c.title, detail: c.detail ?? null, since: nowS, absent: 0, notified: !quiet, rev: c.rev,
          notifiedAt: quiet ? null : nowS, heldBy: maint ? null : anc, holdUntil: !maint && checkFirst ? nowS + this.deps.graceSec(instanceId) : null, inMaint: maint !== null,
          flaps: worse ? existing!.flaps : times >= FLAP_AT ? times : 0, goneAt: null, ...(c.origin ? { origin: c.origin } : {}),
          told: c.severity, rising: 0, milderSince: null, ...(worse && RANK[existing!.told] < RANK[c.severity] ? { was: existing!.told } : {}),
        };
        this.firing.set(id, a);
        if (!quiet) fired.push(a);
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
      const silenced = isMuted(mutedSet, instanceId, a.key);
      if (a.absent < threshold(a.key) && !silenced) continue;
      // One that keeps coming and going stays open until it has been quiet for a while, so it is one message instead of dozens.
      if (a.flaps && !silenced) {
        if (a.goneAt === null) { a.goneAt = nowS; changed = true; }
        if (nowS - a.goneAt < FLAP_QUIET_S) continue;
      }
      this.store.events.resolve(a.id, a.goneAt ?? undefined);
      this.firing.delete(id);
      if (!silenced && a.notified) resolved.push(a);
    }

    if (fired.length || resolved.length || changed) this.io.emit("alerts:changed");
    if (fired.length || resolved.length) await this.dispatch(instanceId, fired, resolved);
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
    this.claim(instanceId, []);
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
    if (a.flaps) return `It keeps coming and going: ${a.flaps} times in the last hour. The next message comes when it has been quiet for ${FLAP_QUIET_S / 60} minutes.`;
    const h = this.store.events.habit(a.instanceId, a.key, Math.floor(Date.now() / 1000) - HABIT_DAYS * 86400);
    if (h.times < 3) return undefined;
    return `${ordinal(h.times)} time in ${HABIT_DAYS} days${h.typicalSec !== null ? `, usually over after ${duration(h.typicalSec)}` : ""}.`;
  }

  private async dispatch(instanceId: string, fired: Tracked[], resolved: Tracked[], suffix?: string) {
    for (const a of fired) a.told = a.severity;
    const notes = new Map(fired.map((a) => [a, a.was ? `It was ${a.was === "info" ? "only a note" : "a warning"} before.` : this.habitNote(a)]));
    for (const a of resolved) notes.set(a, a.flaps ? `It came and went; it has now been quiet for ${FLAP_QUIET_S / 60} minutes.` : undefined);
    const line = (a: Tracked) => `- ${a.title}${a.detail ? ` (${a.detail})` : ""}`;
    const many = (list: Tracked[]) => [...list.slice(0, 10).map(line), ...(list.length > 10 ? [`...and ${list.length - 10} more`] : [])];
    const worst = (list: Tracked[]): Severity => (list.some((a) => a.severity === "critical") ? "critical" : list.some((a) => a.severity === "warning") ? "warning" : "info");
    const item = (a: Tracked) => ({ key: a.key, severity: a.severity, title: a.title, detail: a.detail, since: a.since, instanceId: a.instanceId, ...(notes.get(a) ? { note: notes.get(a) } : {}) });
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
      const one = resolved.length === 1 ? resolved[0] : null;
      await this.notify({
        severity: worst(resolved), resolved: true, instanceId, kind: "resolved", items: resolved.map(item),
        title: one ? one.title : `${resolved.length} alerts resolved on ${instanceId}`,
        lines: one ? [notes.get(one)].filter((x): x is string => !!x) : many(resolved),
      });
    }
  }
}
