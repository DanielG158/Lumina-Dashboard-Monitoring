import type { Letter } from "./email.js";

/**
 * The mails about a VM's time limit, for the person who works on it: often somebody who has never seen Lumina or Proxmox. So they say
 * "server", what happens and when, that nothing is lost yet, and that answering the mail is enough to get more time.
 */
export type LetterKind = "given" | "changed" | "permanent" | "soon" | "suspended" | "woke" | "grace" | "ask" | "kept" | "deleted" | "failed";

export interface About {
  name: string;
  vmid: number;
  device: string;
  project: string | null;
  endsAt: number;
  sleptAt: number | null;
  askAt: number;
  /** whole days until it is suspended, or until it may be deleted */
  days: number;
  /** the reminders that are still to come */
  warned: number[];
  /** it was switched off by somebody before its time was over */
  off: boolean;
  /** it was woken up by what is told here */
  woken?: boolean;
  /** its clock goes on from the time it was suspended, and nobody sets it */
  stale?: boolean;
  /** an earlier sentence that belongs in front, or why it did not work */
  reason?: string | null;
  /** seconds; null: none was found; undefined: nobody knows */
  lastBackup?: number | null;
  /** there are admins with an address, so answering helps */
  answer: boolean;
  /** who gets it, for the line at the bottom */
  owner: boolean;
  admins: boolean;
}

const nice = (l: number[]) => (l.length > 1 ? `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]} days` : l[0] === 1 ? "1 day" : `${l[0]} days`);
const sentence = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

/** `day`: "30 June 2027"; `long`: "Wednesday 30 June 2027". */
export function limitLetter(kind: LetterKind, a: About, day: (s: number) => string, long: (s: number) => string, hour: string): Letter {
  const n = a.name, when = `${long(a.endsAt)} at ${hour}`, ins = a.days <= 0 ? "today" : a.days === 1 ? "tomorrow" : `in ${a.days} days`;
  const ask = (what: string) => (a.answer ? `${what} Answer this mail` : `${what} Tell an admin`);
  const kept = "Everything in it is kept the way it was.";
  const later = `If nobody asks for it, it may be deleted after ${day(a.askAt)}.`;
  const clock = "Check its clock: it goes on from the time it was suspended.", up = a.woken ? [`It was woken up and carries on where it was.${a.stale ? ` ${clock}` : ""}`] : [];
  const backup = a.lastBackup === undefined ? [] : a.lastBackup ? [`Its last backup is from ${day(a.lastBackup)}.`] : ["No backup of it was found, so nothing would be left of it."];
  const l: Record<LetterKind, () => Pick<Letter, "subject" | "heading" | "body" | "tone"> & { link?: boolean }> = {
    given: () => ({ subject: `${n} runs until ${day(a.endsAt)}`, heading: `${n} runs until ${day(a.endsAt)}`, tone: "info", body: [
      `This server was given a time limit. Its time is over on ${when}. Then it is suspended: it is switched off. ${kept}`,
      ...(a.warned.length ? [`You are reminded ${nice(a.warned)} before.`] : []), `${ask("Do you need it longer?")}, and an admin can give it more time. That is also possible after it was suspended.`, later] }),
    changed: () => ({ subject: `${n} now runs until ${day(a.endsAt)}`, heading: `${n} now runs until ${day(a.endsAt)}`, tone: "info", body: [
      ...up, `An admin changed the time limit of this server. Its time is over on ${when}. Then it is suspended: it is switched off. ${kept}`,
      ...(a.warned.length ? [`You are reminded ${nice(a.warned)} before.`] : [])] }),
    permanent: () => ({ subject: `${n} has no time limit any more`, heading: `${n} has no time limit any more`, tone: "info", body: [
      ...up, "An admin took the time limit off this server. It is not suspended any more."] }),
    soon: () => ({ subject: `Reminder: ${n} will be suspended ${ins}, on ${day(a.endsAt)}`, heading: `${n} will be suspended ${ins}`, tone: "warning", body: [
      ...(a.reason ? [sentence(a.reason)] : []), `Its time is over on ${when}. Then it is switched off, and what runs on it can no longer be reached. ${kept}`,
      `${ask("Do you still need it?")} before then, and an admin can give it more time.`, later] }),
    suspended: () => ({ subject: `${n} was suspended`, heading: `${n} was suspended`, tone: "warning", body: [
      a.off ? "Its time is over. It was switched off already, and it stays that way." : `Its time is over, so it was switched off on ${long(a.sleptAt ?? a.endsAt)}. ${kept}`,
      `${ask("Do you need it again?")}: an admin can wake it up${a.off ? "" : ", and it carries on where it was"}.`, `If nobody asks for it, it may be deleted after ${long(a.askAt)}.`] }),
    woke: () => ({ subject: `${n} was started again and runs until ${day(a.endsAt)}`, heading: `${n} was started again`, tone: "warning", body: [
      `Its time was over, but somebody started it without giving it more time. It is suspended again on ${when}.`, ...(a.stale ? [clock] : []), `${ask("Do you need it longer?")}, and an admin can give it more time.`] }),
    grace: () => ({ subject: `Reminder: ${n} may be deleted ${ins}`, heading: `${n} may be deleted ${ins}`, tone: "warning", body: [
      `It has been ${a.off ? "off" : "suspended"} since ${day(a.sleptAt ?? a.endsAt)}. Its grace period ends on ${long(a.askAt)}. After that an admin decides whether it is deleted.`, ...backup,
      `${ask("Do you need it, or anything on it?")} before then.`] }),
    ask: () => ({ subject: `${n} may be deleted now`, heading: `${n} may be deleted now`, tone: "critical", link: true, body: [
      `Its grace period is over. An admin now decides whether it is deleted or kept; until then nothing happens to it.`, ...backup, `${ask("Do you need it, or anything on it?")} now.`,
      ...(a.admins ? ["For the admins: choose Keep or Delete in Lumina, on the Maintenance page."] : [])] }),
    kept: () => ({ subject: `${n} is kept`, heading: `${n} is kept`, tone: "info", body: [`An admin decided to keep it. It stays ${a.off ? "off" : "suspended"}. ${kept}`, `${ask("Do you want to use it again?")}.`] }),
    deleted: () => ({ subject: `${n} was deleted`, heading: `${n} was deleted`, tone: "info", body: ["An admin deleted this server after its time and its grace period were over.", ...(a.lastBackup ? [`There is a backup of it from ${day(a.lastBackup)}.`] : [])] }),
    failed: () => ({ subject: `${n} could not be suspended`, heading: `${n} could not be suspended`, tone: "warning", link: true, body: [`Its time was over on ${long(a.endsAt)}.`, sentence(a.reason ?? "Proxmox gave no reason"), "It keeps running, and Lumina tries again every evening."] }),
  };
  const x = l[kind](), gone = kind === "deleted" || kind === "permanent";
  return {
    ...x, reminder: ["soon", "grace", "ask"].includes(kind), toOwner: a.owner,
    facts: [["Server", `${n} (VM ${a.vmid})`], ["On", a.device], ["Project", a.project ?? ""], [a.sleptAt === null && kind !== "failed" ? "Runs until" : "Its time was over on", gone ? "" : `${day(a.endsAt)}, ${hour}`], ["May be deleted after", gone || kind === "kept" || kind === "failed" ? "" : day(a.askAt)]],
    why: !a.owner ? "Sent by Lumina to its admins." : `Sent by Lumina to the owner of this server${a.admins ? ", with a copy to the admins" : ""}. An admin entered the owner's address.`,
  };
}
