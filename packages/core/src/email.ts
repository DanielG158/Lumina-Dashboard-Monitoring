import nodemailer from "nodemailer";
import type { ActiveAlert } from "./alerts.js";
import type { ChannelRow, Store } from "./db.js";
import type { Notification, NotificationItem, Severity } from "./notify.js";
import { reportMail } from "./report.js";

const RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };
const COLOR: Record<Severity, string> = { info: "#3b82f6", warning: "#d99a1c", critical: "#d6393f" };
const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ESC[c]);

/** "12 min", "3 h 5 min", "2 days" */
export function duration(seconds: number): string {
  const m = Math.max(1, Math.round(seconds / 60));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  return `${Math.floor(h / 24)} days`;
}

/** " (Prox-1)" unless the title already says it or the message is about Lumina itself */
const at = (inst: string | undefined, title: string) => (!inst || inst === "lumina" || title.includes(inst) ? "" : ` (${inst})`);
const worst = (items: { severity: Severity }[]): Severity => items.reduce<Severity>((w, i) => (RANK[i.severity] > RANK[w] ? i.severity : w), "info");
const count = (items: { severity: Severity }[]) => {
  const c = items.filter((i) => i.severity === "critical").length;
  const w = items.filter((i) => i.severity === "warning").length;
  return [c ? `${c} critical` : "", w ? `${w} warning${w === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");
};

export interface Mail { subject: string; text: string; html: string }

/** The subject and body of an email for one notification: a new alert, a daily reminder, or a resolved one. */
export function renderEmail(n: Notification, link?: string): Mail {
  if (n.report) return reportMail(n.report, link);
  const nowS = Date.now() / 1000;
  const items: NotificationItem[] = n.items?.length ? n.items : [{ severity: n.severity, title: n.title, detail: n.lines.join(" ") || null, instanceId: n.instanceId }];
  let subject: string;
  let heading: string;
  const open = items.filter((i) => !i.fixed);
  if (n.kind === "digest") {
    const fixedN = items.length - open.length;
    const when = n.late ? "While mail could not be sent" : "While quiet hours were on";
    subject = `[Lumina] ${n.late ? when : "Quiet hours summary"}: ${open.length} still not fixed, ${fixedN} fixed`;
    heading = open.length ? `${when}: ${open.length} still not fixed` : `${when}: everything was fixed`;
  } else if (n.kind === "escalation") {
    subject = items.length === 1 ? `[Lumina] Not acknowledged: ${items[0].title}${at(items[0].instanceId ?? n.instanceId, items[0].title)}` : `[Lumina] Not acknowledged: ${items.length} problems (${count(items)})`;
    heading = items.length === 1 ? "Nobody has acknowledged this problem yet" : "Nobody has acknowledged these problems yet";
  } else if (n.kind === "reminder") {
    subject = `[Lumina] Still not fixed: ${items.length} problem${items.length === 1 ? "" : "s"} (${count(items)})`;
    heading = `${items.length} problem${items.length === 1 ? " is" : "s are"} still not fixed`;
  } else if (n.resolved) {
    const first = items[0];
    const took = first?.since ? ` after ${duration(nowS - first.since)}` : "";
    subject = items.length === 1 ? `[Lumina] Fixed: ${first.title}${at(first.instanceId ?? n.instanceId, first.title)}` : `[Lumina] Fixed: ${items.length} problems on ${n.instanceId}`;
    heading = items.length === 1 ? `Fixed${took}` : `${items.length} problems are fixed`;
  } else if (items.length === 1) {
    subject = `[Lumina] ${n.severity.toUpperCase()}: ${n.title}${at(n.instanceId, n.title)}`;
    heading = n.severity === "critical" ? "Needs attention now" : n.severity === "warning" ? "Needs attention" : "For your information";
  } else {
    subject = `[Lumina] ${items.length} new problems on ${n.instanceId} (${count(items)})`;
    heading = `${items.length} new problems`;
  }

  const aged = n.kind === "reminder" || n.kind === "escalation";
  const done = (i: { fixed?: boolean }) => n.resolved || i.fixed === true;
  const age = (since?: number) => (since && aged ? `, since ${duration(nowS - since)} ago` : "");
  const where = (i: { instanceId?: string }) => (i.instanceId && i.instanceId !== "lumina" ? i.instanceId : "");
  const text = [
    heading,
    "",
    ...items.map((i) => `${done(i) ? "[fixed]" : `[${i.severity.toUpperCase()}]`} ${i.title}${where(i) ? ` - ${where(i)}` : ""}${i.detail ? ` (${i.detail})` : ""}${age(i.since)}${i.note ? `\n  ${i.note}` : ""}`),
    ...(n.kind === "escalation" ? ["", "Acknowledge it in Lumina to show someone is on it."] : []),
    ...(n.late ? ["", n.late] : []),
    ...(link ? ["", `Open Lumina: ${link}`] : []),
  ].join("\n");

  const accent = n.resolved || (n.kind === "digest" && !open.length) ? "#2f9e6b" : COLOR[worst(open.length ? open : items)];
  const rows = items
    .map((i) => {
      const c = done(i) ? "#2f9e6b" : COLOR[i.severity];
      return `<tr><td style="padding:8px 12px;border-top:1px solid #e5e7eb;vertical-align:top"><span style="display:inline-block;min-width:62px;padding:2px 8px;border-radius:10px;background:${c};color:#fff;font-size:11px;text-align:center">${done(i) ? "FIXED" : i.severity.toUpperCase()}</span></td>`
        + `<td style="padding:8px 12px;border-top:1px solid #e5e7eb"><div style="font-size:14px;color:#111827">${esc(i.title)}</div>`
        + `<div style="font-size:12px;color:#6b7280">${[where(i), i.detail ?? "", i.since && aged && !done(i) ? `active for ${duration(nowS - i.since)}` : ""].filter(Boolean).map(esc).join(" &middot; ")}</div>${i.note ? `<div style="font-size:12px;color:#6b7280;font-style:italic">${esc(i.note)}</div>` : ""}</td></tr>`;
    })
    .join("");
  const html = `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">`
    + `<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb">`
    + `<tr><td style="background:${accent};padding:14px 16px;color:#fff;font-size:16px;font-weight:600">${esc(heading)}</td></tr>`
    + `<tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table></td></tr>`
    + (n.kind === "escalation" ? `<tr><td style="padding:12px 16px;border-top:1px solid #e5e7eb;font-size:13px;color:#111827">Acknowledge it in Lumina to show someone is on it.</td></tr>` : "")
    + (n.late ? `<tr><td style="padding:12px 16px;border-top:1px solid #e5e7eb;font-size:13px;color:#111827">${esc(n.late)}</td></tr>` : "")
    + `<tr><td style="padding:12px 16px;border-top:1px solid #e5e7eb;font-size:12px;color:#6b7280">${link ? `<a href="${esc(link)}" style="color:#2563eb">Open Lumina</a> &middot; ` : ""}Sent by Lumina</td></tr>`
    + `</table></td></tr></table></body></html>`;
  return { subject, text, html };
}

const list = (s: string | undefined) => (s ?? "").split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);

/**
 * The addresses in what somebody typed, separated by commas, semicolons or spaces: each once, in the order they were typed. Throws when
 * one of them cannot be an address, so that a slip is seen by whoever makes it and not weeks later.
 */
export function parseAddresses(s: string | null | undefined, most = 10): string[] {
  const out: string[] = [];
  for (const a of list(s ?? undefined)) {
    if (a.length > 254 || !/^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:".]+$/.test(a)) throw Object.assign(new Error(`"${a.slice(0, 60)}" is not an e-mail address`), { statusCode: 400 });
    if (!out.some((x) => x.toLowerCase() === a.toLowerCase())) out.push(a);
  }
  if (out.length > most) throw Object.assign(new Error(`That is more than ${most} addresses. Use the address of a group instead`), { statusCode: 400 });
  return out;
}

/** A mail to people instead of a list of problems: what happens to a server, when, and what they can do. */
export interface Letter {
  subject: string;
  heading: string;
  /** one paragraph each */
  body: string[];
  /** what it is about, as a small table */
  facts: [string, string][];
  tone: Severity;
  /** for people who can do something about it in Lumina */
  link?: boolean;
  /** why somebody gets it, at the bottom */
  why: string;
  /** it says what will happen: a later mail about the same server makes it worthless */
  reminder?: boolean;
  /** it is written to the owner of the server (not only to the admins) */
  toOwner?: boolean;
}

export function renderLetter(l: Letter, o: { link?: string; late?: string } = {}): Mail {
  const url = l.link ? o.link : undefined, facts = l.facts.filter(([, v]) => v);
  const text = [l.heading, "", ...l.body.flatMap((p) => [p, ""]), ...(o.late ? [o.late, ""] : []), ...facts.map(([k, v]) => `${k}: ${v}`), ...(url ? ["", `Open Lumina: ${url}`] : []), "", "-- ", l.why].join("\n");
  const html = `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border:1px solid #d1d5db;text-align:left">`
    + `<tr><td style="border-top:4px solid ${COLOR[l.tone]};padding:20px 20px 4px;color:#111827;font-size:20px;line-height:1.3">${esc(l.heading)}</td></tr>`
    + `<tr><td style="padding:4px 20px 12px">${[...l.body, ...(o.late ? [o.late] : [])].map((p) => `<p style="margin:12px 0;font-size:15px;line-height:1.5;color:#111827">${esc(p)}</p>`).join("")}</td></tr>`
    + (facts.length ? `<tr><td style="padding:0 20px 16px"><table role="presentation" cellpadding="0" cellspacing="0" style="border-top:1px solid #e5e7eb;width:100%">${facts.map(([k, v]) => `<tr><td style="padding:7px 16px 0 0;font-size:13px;color:#6b7280;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:7px 0 0;font-size:13px;color:#111827;width:100%">${esc(v)}</td></tr>`).join("")}</table></td></tr>` : "")
    + `<tr><td style="padding:12px 20px;border-top:1px solid #e5e7eb;font-size:12px;line-height:1.5;color:#6b7280">${url ? `<a href="${esc(url)}" style="color:#2563eb">Open Lumina</a> &middot; ` : ""}${esc(l.why)}</td></tr>`
    + `</table></td></tr></table></body></html>`;
  return { subject: `[Lumina] ${l.subject}`.replace(/[\r\n]+/g, " "), text, html };
}

/** The connection to the mail server of an e-mail channel. */
function connect(c: Record<string, string>) {
  const security = (c.security || "starttls").toLowerCase();
  if (!["starttls", "tls", "none"].includes(security)) throw new Error(`Security must be starttls, tls or none (not "${c.security}")`);
  return nodemailer.createTransport({
    host: c.host,
    port: Number(c.port) || (security === "tls" ? 465 : security === "none" ? 25 : 587),
    secure: security === "tls",
    requireTLS: security === "starttls",
    ignoreTLS: security === "none",
    auth: c.username ? { user: c.username, pass: c.password ?? "" } : undefined,
    tls: { rejectUnauthorized: (c.verifyTls || "yes").toLowerCase() !== "no" },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
}

/** Sends one letter. Answers with the addresses the mail server did not take; throws when it took none of them. */
export async function sendLetter(c: Record<string, string>, l: Letter, who: { to: string[]; cc: string[]; replyTo: string[] }, late?: string): Promise<{ address: string; why: string }[]> {
  const transport = connect(c);
  try {
    const m = renderLetter(l, { link: c.url || undefined, late });
    const r = await transport.sendMail({ from: c.from, to: who.to, ...(who.cc.length ? { cc: who.cc } : {}), ...(who.replyTo.length ? { replyTo: who.replyTo } : {}), subject: m.subject, text: m.text, html: m.html,
      headers: { "Auto-Submitted": "auto-generated" } /* no answer from somebody's "I am on holiday" */ });
    const errors = (r as { rejectedErrors?: { recipient?: string; response?: string; message?: string }[] }).rejectedErrors ?? [];
    return ((r.rejected ?? []) as string[]).map((address) => { const e = errors.find((x) => x.recipient === address); return { address, why: e?.response ?? e?.message ?? "refused" }; });
  } finally { transport.close(); }
}

export async function sendEmail(c: Record<string, string>, n: Notification): Promise<void> {
  const to = list(c.to);
  if (!to.length) throw new Error("No recipient address");
  const transport = connect(c);
  try {
    const m = renderEmail(n, c.url || undefined);
    await transport.sendMail({ from: c.from, to, subject: m.subject, text: m.text, html: m.html });
  } finally {
    transport.close();
  }
}

// ---- daily reminders ----------------------------------------------------------------------------------------------

const REMIND_AFTER_MS = 20 * 3600_000;

export const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** "08:00" -> minutes after midnight; null when reminders are switched off or the value makes no sense. */
export function parseRemindAt(v: string | undefined): number | null {
  const s = (v ?? "08:00").trim();
  if (/^(off|no|none|never|0)$/i.test(s)) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** The calendar day and minutes after midnight in a time zone (or the server's own when none is given or it is not a real zone). */
export function wallClock(now: Date, tz?: string | null): { day: string; minutes: number } {
  if (tz) {
    try {
      const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
      return { day: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
    } catch { /* not a time zone this system knows: fall back to the server's clock */ }
  }
  return { day: localDay(now), minutes: now.getHours() * 60 + now.getMinutes() };
}

/** True once per day, from the chosen time on (in the given time zone). */
export function reminderDue(now: Date, at: number, lastDay: string | null, tz?: string | null): boolean {
  const w = wallClock(now, tz);
  return w.minutes >= at && lastDay !== w.day;
}

/** Problems that have already been announced and are still there a day later (not ones someone has acknowledged). */
export function persisting(active: ActiveAlert[], minSeverity: Severity, nowMs: number): ActiveAlert[] {
  return active.filter((a) => !a.suppressed && !a.heldBy && !a.goneAt && !a.origin?.acknowledged && !a.origin?.goneAt && a.notifiedAt !== null && !a.acknowledged && RANK[a.severity] >= RANK[minSeverity] && a.since * 1000 <= nowMs - REMIND_AFTER_MS);
}

/** Once a day (at the time set on each email channel) mails whatever is still not fixed. */
export function createReminders(store: Store, active: () => ActiveAlert[], send: (ch: ChannelRow, n: Notification) => Promise<void>) {
  return async function run(now = new Date()) {
    for (const ch of store.channels.list() as ChannelRow[]) {
      if (ch.type !== "email" || !ch.enabled) continue;
      const at = parseRemindAt(ch.config.remindAt);
      if (at === null) continue;
      const key = `reminder:${ch.id}`;
      // The time is meant in the channel's own time zone; without one, the zone chosen on the Energy page; without that, the server's.
      const tz = ch.config.timezone?.trim() || store.settings.get<{ timezone?: string | null } | null>("energy", null)?.timezone || null;
      if (!reminderDue(now, at, store.settings.get<string | null>(key, null), tz)) continue;
      // Mark the day first: a send that fails is not retried every minute, and a restart never repeats the mail.
      store.settings.set(key, wallClock(now, tz).day);
      const items = persisting(active(), ch.minSeverity, now.getTime());
      if (!items.length) continue;
      const critical = worst(items);
      // a mail server that does not answer gets it later, from the outbox
      await send(ch, {
        severity: critical, resolved: false, kind: "reminder", instanceId: "lumina", title: `${items.length} problems still not fixed`, lines: [],
        items: items.sort((a, b) => RANK[b.severity] - RANK[a.severity] || a.since - b.since).map((a) => ({ key: a.key, severity: a.severity, title: a.title, detail: a.detail, since: a.since, instanceId: a.instanceId })),
      });
    }
  };
}
