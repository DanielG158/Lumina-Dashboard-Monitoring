import type { ChannelRow, MailRow, Store } from "./db.js";
import { parseAddresses, sendLetter, type Letter } from "./email.js";
import { worthRetrying } from "./notifier.js";
import type { Notification } from "./notify.js";

/**
 * Mails about time limits: to the owner of a VM, whose address an admin entered, with a copy to the admins. They go out through one of
 * the e-mail channels, whatever severity that one asks for, because they are written to these people and are not alerts. Each waits in
 * the database until the mail server has taken it, so a restart or a mail server that is down loses none.
 */
export interface MailSettings {
  /** the e-mail channel they go through; null: the first one there is */
  channel: number | null;
  /** the admins who get a copy; null: whoever that channel writes to */
  admins: string[] | null;
}
const KEY = "limitMail";
/** minutes between tries: soon at first, then every hour, for three days */
type Outcome = "sent" | "never" | /** this one, in a while */ "later" | /** none of them right now */ "down";
const WAITS = [1, 5, 15, 60];
const GIVE_UP_S = 3 * 86_400;
const nowS = () => Math.floor(Date.now() / 1000);

/** The alerts that such a mail says as well: the same people need not get both. */
const TOLD = /^limit:\d+:(soon\d+|suspended|woke|ask|failed)$/;

export function createLetters(store: Pick<Store, "channels" | "settings" | "limitMails" | "limits" | "audit">, log: { warn: (o: object, m: string) => void }, changed: (instanceId: string) => void, day: (s: number) => string, send: typeof sendLetter = sendLetter) {
  let busy = false;
  /** why the mail server does not take them right now, and since when */
  let trouble: { error: string; since: number } | null = null;
  let pause = 0, fails = 0;
  /** an admin's address that the mail server does not take */
  let adminTrouble: string | null = null;

  const settings = (): MailSettings => ({ channel: null, admins: null, ...store.settings.get<Partial<MailSettings>>(KEY, {}) });
  const channels = () => store.channels.list().filter((c) => c.type === "email" && c.enabled);
  const usable = (s: string | undefined) => { try { return parseAddresses(s, 100); } catch { return []; } };
  function setup(): { channel: ChannelRow | null; admins: string[] } {
    const s = settings(), all = channels(), channel = all.find((c) => c.id === s.channel) ?? all[0] ?? null;
    return { channel, admins: channel ? s.admins ?? usable(channel.config.to) : [] };
  }

  async function deliver(m: MailRow, channel: ChannelRow, admins: string[], now: number): Promise<Outcome> {
    const late = now - m.createdAt > 3600 ? `This mail was written on ${day(m.createdAt)} and could not be sent earlier.` : undefined;
    const about = `${m.instanceId}/${m.vmid}`, all = [...m.to, ...m.cc];
    const note = (action: string, detail: string) => store.audit.add("time limit", action, about, detail.slice(0, 300), null);
    /** what became of it for the owner is shown at the VM; for an admin, where the admins are entered */
    const owner = (error: string | null) => { if (m.letter.toOwner) { store.limits.mailResult(m.instanceId, m.vmid, error); changed(m.instanceId); } else adminTrouble = error; };
    try {
      const refused = await send(channel.config, m.letter, { to: m.to, cc: m.cc, replyTo: admins }, late);
      trouble = null;
      // "not now" for somebody (4xx) while the others got it: that one gets a mail of its own a little later
      const soon = refused.filter((r) => /^4\d\d/.test(r.why));
      if (soon.length && now - m.createdAt < GIVE_UP_S) {
        const id = Number(store.limitMails.add({ instanceId: m.instanceId, vmid: m.vmid, to: soon.map((r) => r.address), cc: [], letter: m.letter }).lastInsertRowid);
        store.limitMails.later(id, 1, now + WAITS[1] * 60);
      }
      const lost = refused.filter((r) => !soon.includes(r) && m.cc.some((t) => t.toLowerCase() === r.address.toLowerCase()));
      if (m.cc.length) adminTrouble = lost.length ? lost.map((r) => `${r.address}: ${r.why}`).join("; ") : null;
      const missed = refused.filter((r) => !soon.includes(r) && m.to.some((t) => t.toLowerCase() === r.address.toLowerCase()));
      const reached = all.filter((a) => !refused.some((r) => r.address.toLowerCase() === a.toLowerCase()));
      if (reached.length) note("limit-mail-sent", `to ${reached.join(", ")}: ${m.letter.subject}`);
      for (const r of refused) if (!soon.includes(r)) note("limit-mail-failed", `${r.address}: ${r.why}`);
      owner(missed.length ? missed.map((r) => `${r.address}: ${r.why}`).join("; ") : null);
      return "sent";
    } catch (err) {
      const e = err as { message?: string; code?: string; rejected?: string[]; response?: string }, why = e.response ?? e.message ?? String(err);
      log.warn({ err: why, to: about }, "a mail about a time limit was not sent");
      const old = now - m.createdAt >= GIVE_UP_S;
      if (e.code === "EENVELOPE" && e.rejected?.length) {
        // the mail server is fine, but it takes none of these addresses
        if (worthRetrying(err) && !old) return "later";
        note("limit-mail-failed", `${all.join(", ")}: ${why}`); owner(`${m.to.join(", ")}: ${why}`);
        return "never";
      }
      trouble = { error: why, since: trouble?.since ?? now };
      if (!old) return "down";
      note("limit-mail-failed", `given up after three days: ${why}`); owner(`The mail server did not take it for three days: ${why}`);
      return "never";
    }
  }

  return {
    settings, setup, channels,
    save(s: MailSettings) { store.settings.set(KEY, s); pause = 0; fails = 0; adminTrouble = null; },
    /** its channel was changed or tested: do not wait for the next try */
    retryNow() { pause = 0; fails = 0; },
    /** the admins' addresses; null when Lumina cannot send mail at all */
    admins: (): string[] | null => { const s = setup(); return s.channel ? s.admins : null; },
    queue(m: { instanceId: string; vmid: number; to: string[]; cc: string[]; letter: Letter }) {
      if (m.letter.reminder) store.limitMails.drop(m.instanceId, m.vmid, true); // "in 3 days" that is still waiting when "tomorrow" is written
      store.limitMails.add(m);
    },
    /** What is still waiting about this VM is no longer true: it got more time, or none. */
    drop(instanceId: string, vmid: number) { store.limitMails.drop(instanceId, vmid, false); },
    /** Runs every few seconds, and right after something was written. */
    async flush(now = nowS()) {
      if (busy || now < pause) return;
      busy = true;
      try {
        for (const m of store.limitMails.list()) {
          const { channel, admins } = setup();
          if (!channel) { if (now - m.createdAt >= GIVE_UP_S) store.limitMails.remove(m.id); continue; }
          if (m.nextTry > now) continue;
          const what = await deliver(m, channel, admins, now);
          if (what === "down") { pause = now + WAITS[Math.min(fails++, WAITS.length - 1)] * 60; break; } // the others would only meet the same
          fails = 0; pause = 0;
          if (what === "later") store.limitMails.later(m.id, m.tries + 1, now + WAITS[Math.min(m.tries + 1, WAITS.length - 1)] * 60);
          else store.limitMails.remove(m.id);
        }
        if (!store.limitMails.list().length) trouble = null; // nothing is waiting for the mail server
      } finally { busy = false; }
    },
    /** an example, right now: what is wrong is said to whoever asked for it */
    async example(letter: Letter) {
      const { channel, admins } = setup();
      if (!channel) throw Object.assign(new Error("There is no e-mail channel yet. Add one under Settings, Notifications"), { statusCode: 409 });
      if (!admins.length) throw Object.assign(new Error("There is no admin to send it to"), { statusCode: 409 });
      const refused = await send(channel.config, letter, { to: admins, cc: [], replyTo: admins });
      trouble = null; adminTrouble = null;
      if (refused.length) throw new Error(refused.map((r) => `${r.address}: ${r.why}`).join("; "));
      return admins;
    },
    status: () => ({ waiting: store.limitMails.list().length, error: trouble?.error ?? null, refused: adminTrouble }),
    /** for Lumina's own alerts: mails have been waiting for an hour */
    broken: () => (trouble && nowS() - trouble.since > 3600 ? [{ name: "Mails about time limits", error: trouble.error, since: trouble.since, refused: false }] : []),
    /** This message only says what a mail told the same people already. */
    told(ch: ChannelRow, n: Notification): boolean {
      if (ch.type !== "email" || !n.items?.length || !n.items.every((i) => TOLD.test(i.key ?? ""))) return false;
      const { channel, admins } = setup(), to = usable(ch.config.to);
      return channel !== null && to.length > 0 && to.every((a) => admins.some((x) => x.toLowerCase() === a.toLowerCase()));
    },
  };
}
export type Letters = ReturnType<typeof createLetters>;
