import { agentOn } from "./clock.js";
import { guestUid } from "./limits.js";

/**
 * Which guests are off, since when, and whether anybody meant it. Kept across restarts of Lumina: a machine that crashed while
 * Lumina was being updated must still be reported, and one that has been off for months must not look like news.
 */
export interface GuestNote {
  /** seconds: when it went off (0: it was off before Lumina first looked); null while it runs */
  off: number | null;
  /** it was running and went off without Lumina having been asked to stop it */
  seen?: 1;
  /** who stopped it, from Proxmox's task list */
  by?: string;
  /** it ran before its host was restarted, and did not come back */
  boot?: 1;
  /** it has been up since its host was started a moment ago: if it goes off now, that is news at once */
  ran?: 1;
  /** seconds: since when its memory has been on disk */
  asleep?: number;
  /** (while it runs) it carried on from that memory: since when it had slept, and when it was first seen awake */
  woke?: [number, number];
}
export type GuestBook = Record<string, GuestNote>;

interface Guest { vmid?: number; status?: string; template?: number; lock?: string; node?: string }
interface Task { type: string; id?: string; user: string; starttime: number }

/** Tasks that switch a guest off because somebody (or something they set up) asked for it. */
const STOPS = /^(qmstop|qmshutdown|qmsuspend|vzstop|vzshutdown|vzsuspend|hastop)$/;
/** A stop task and the moment the guest is seen off lie close together, also when shutting down takes its time. */
const NEAR_S = 15 * 60;

/** Who stopped this guest around that time, or null when no task says so (it shut down from inside, or crashed). */
export function stoppedBy(tasks: Task[], vmid: number, off: number): string | null {
  const t = tasks.filter((x) => x.id === String(vmid) && STOPS.test(x.type) && x.starttime <= off + 60 && x.starttime >= off - NEAR_S).sort((a, b) => b.starttime - a.starttime)[0];
  return t?.user ?? null;
}

/** After a restart the host starts its guests one after the other. For this long, one that is not up yet is starting, not lost. */
export const HOST_START_S = 10 * 60;

/**
 * Brings the book up to date with the guests as they are now. `book` null means Lumina has never looked at this Proxmox before:
 * what is off then has probably been off for long. `meant` holds the guests Lumina itself was just asked to stop. `uptime` says how
 * long each host has been up: one that was restarted a moment ago gets time to start its guests before any of them is missed.
 */
export function trackGuests(book: GuestBook | null, guests: Guest[], tasks: Task[], meant: Set<number>, nowS: number, uptime: Record<string, number> = {}): { book: GuestBook; changed: boolean } {
  const next: GuestBook = {};
  let changed = book === null;
  for (const g of guests) {
    if (g.template === 1 || typeof g.vmid !== "number") continue;
    const old = book?.[g.vmid];
    // a backup in "stop" mode switches the guest off and on again by itself; a VM that somebody paused is not off; "unknown" means its node does not answer
    const running = g.status === "running" || g.status === "paused" || g.lock === "backup";
    if (g.status === "unknown" && old) { next[g.vmid] = old; continue; }
    const up = g.node ? uptime[g.node] : undefined, starting = up !== undefined && up < HOST_START_S;
    // It ran until the host went down, or was shut down along with it: now it is starting. Not one that has been seen up since.
    const wentAlong = old && !old.ran && (old.off === null || (up !== undefined && old.off > 0 && old.off <= nowS - up + 30 && old.off >= nowS - up - NEAR_S));
    // one that slept before Lumina kept count of it: since it went off
    const asleep = g.lock === "suspended" ? { asleep: old?.asleep ?? (old?.off || nowS) } : {};
    if (!running && starting && wentAlong) { next[g.vmid] = { off: null, boot: 1, ...asleep }; if (!old.boot) changed = true; continue; }
    let note: GuestNote;
    if (running) note = { off: null, ...(starting ? { ran: 1 as const } : {}), ...(old?.asleep ? { woke: [old.asleep, nowS] as [number, number] } : old?.woke ? { woke: old.woke } : {}) };
    else if (!old) note = { off: book === null ? 0 : nowS };
    else if (old.off === null) note = meant.has(g.vmid) ? { off: nowS } : { off: nowS, seen: 1, ...(old.boot ? { boot: 1 } : {}) };
    else note = { ...old };
    if (note.seen && !note.by && !note.boot && note.off !== null && nowS - note.off < NEAR_S) {
      const who = stoppedBy(tasks, g.vmid, note.off);
      if (who) note.by = who;
    }
    if (!running) { delete note.asleep; Object.assign(note, asleep); }
    if (JSON.stringify(note) !== JSON.stringify(old)) changed = true;
    next[g.vmid] = note;
  }
  if (book && Object.keys(book).some((k) => !(k in next))) changed = true;
  return { book: next, changed };
}

/** After this long, a guest that stopped by itself (or on purpose) is simply one that is off. */
export const CRASH_NEWS_S = 7 * 86400;
export const STOP_NEWS_S = 86400;

/** The few settings of a guest that matter for keeping it running, out of everything its configuration holds. */
export interface GuestSetup {
  /** starts by itself with the host */
  onboot: boolean;
  /** a VM's guest agent is switched on in Proxmox (null for containers, which need none) */
  agent: boolean | null;
  /** disks that belong to the guest but are not attached any more */
  leftover: string[];
  /** a CD image that is still in the drive */
  cdrom: string | null;
  /** (VMs) tells it from another one that gets its number later */
  uid?: string | null;
}
export function guestSetup(type: string | undefined, c: Record<string, unknown>): GuestSetup {
  const text = (k: string) => (c[k] === undefined || c[k] === null ? "" : String(c[k]));
  const cd = Object.keys(c).filter((k) => /^(ide|sata|scsi)\d+$/.test(k)).map(text).find((v) => /media=cdrom/.test(v) && !/^none\b/.test(v) && !/cloudinit/.test(v));
  return {
    onboot: text("onboot") === "1",
    agent: type === "qemu" ? agentOn(c.agent) : null,
    leftover: Object.keys(c).filter((k) => /^unused\d+$/.test(k)).map((k) => text(k).split(",")[0]),
    cdrom: cd ? cd.split(",")[0] : null,
    ...(type === "qemu" ? { uid: guestUid(c) } : {}),
  };
}
