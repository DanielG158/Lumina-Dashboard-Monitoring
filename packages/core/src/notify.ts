import { HttpError, httpRequestRaw } from "@lumina/sdk";
import type { ChannelRow } from "./db.js";
import { sendEmail } from "./email.js";
import type { Report } from "./report.js";

export type Severity = "info" | "warning" | "critical";
const RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };

export interface Notification {
  severity: Severity;
  resolved: boolean;
  title: string;
  lines: string[];
  instanceId: string;
  /**
   * "reminder" is the daily mail about problems that are still there; "escalation" goes to the escalation channels when nobody
   * acknowledged a problem in time; "digest" is the summary sent when quiet hours end
   */
  kind?: "new" | "resolved" | "reminder" | "escalation" | "digest" | "report";
  /** the individual problems behind this message, for channels that can show them properly (email) */
  items?: NotificationItem[];
  /** the weekly or monthly report, for channels that can lay it out (email) or pass it on as data (webhook) */
  report?: Report;
  /** it waited in the outbox: a sentence that says so. On a digest it means "written because messages could not be sent", not because of quiet hours */
  late?: string;
}

export interface NotificationItem {
  severity: Severity;
  title: string;
  detail: string | null;
  since?: number;
  instanceId?: string;
  /** the alert's key on its device */
  key?: string;
  /** how often it comes up, in words */
  note?: string;
  /** in a digest: the problem has been fixed since */
  fixed?: boolean;
}

export const worstOf = (items: { severity: Severity }[]): Severity => items.reduce<Severity>((w, i) => (RANK[i.severity] > RANK[w] ? i.severity : w), "info");
const where = (i: NotificationItem) => (i.instanceId && i.instanceId !== "lumina" && !i.title.includes(i.instanceId) ? ` (${i.instanceId})` : "");

/** One summary for one channel, after quiet hours or after an outage: what is still broken, then what came and went. */
export function digestOf(items: NotificationItem[], late = false): Pick<Notification, "title" | "lines" | "severity"> {
  const still = items.filter((i) => !i.fixed);
  const fixed = items.filter((i) => i.fixed);
  return {
    severity: worstOf(still.length ? still : items),
    title: `${late ? "While messages could not be sent" : "Quiet hours summary"}: ${still.length} still not fixed, ${fixed.length} fixed`,
    lines: [
      ...(still.length ? ["Still not fixed:", ...still.slice(0, 15).map((i) => `- [${i.severity.toUpperCase()}] ${i.title}${where(i)}`), ...(still.length > 15 ? [`...and ${still.length - 15} more`] : [])] : []),
      ...(fixed.length ? [late ? "Came up and fixed in the meantime:" : "Fixed while quiet hours were on:", ...fixed.slice(0, 15).map((i) => `- ${i.title}${where(i)}`), ...(fixed.length > 15 ? [`...and ${fixed.length - 15} more`] : [])] : []),
    ],
  };
}

/**
 * Many messages as one: every problem once, with how it stands now. `open` holds "device\0key" of what is still going on. Messages that
 * are not about alerts (scheduled actions and the like) come back untouched.
 */
export function combine(list: Notification[], open: Set<string>): { items: NotificationItem[]; others: Notification[] } {
  const seen = new Map<string, NotificationItem>();
  const others: Notification[] = [];
  for (const n of list) {
    if ((n.kind !== "new" && n.kind !== "resolved" && n.kind !== "digest") || !n.items?.length) { others.push(n); continue; }
    for (const i of n.items) {
      const instanceId = i.instanceId ?? n.instanceId;
      const k = `${instanceId}\u0000${i.key ?? i.title}`;
      seen.set(k, { ...i, instanceId, fixed: !(i.key && open.has(k)) });
    }
  }
  return { items: [...seen.values()].sort((a, b) => Number(a.fixed) - Number(b.fixed) || RANK[b.severity] - RANK[a.severity] || (a.since ?? 0) - (b.since ?? 0)), others };
}

export interface ChannelType {
  id: string;
  name: string;
  fields: { key: string; label: string; type: "text" | "password"; required?: boolean; placeholder?: string; help?: string }[];
}

export const CHANNEL_TYPES: ChannelType[] = [
  {
    id: "discord", name: "Discord",
    fields: [{ key: "url", label: "Webhook URL", type: "password", required: true, placeholder: "https://discord.com/api/webhooks/..." }],
  },
  {
    id: "slack", name: "Slack",
    fields: [{ key: "url", label: "Incoming webhook URL", type: "password", required: true, placeholder: "https://hooks.slack.com/services/..." }],
  },
  {
    id: "telegram", name: "Telegram",
    fields: [
      { key: "botToken", label: "Bot token", type: "password", required: true, help: "From @BotFather" },
      { key: "chatId", label: "Chat ID", type: "text", required: true, help: "Your user or group chat ID" },
    ],
  },
  {
    id: "ntfy", name: "ntfy (phone push)",
    fields: [
      { key: "server", label: "Server", type: "text", placeholder: "https://ntfy.sh", help: "Leave empty for ntfy.sh. Install the ntfy app on iOS/Android and subscribe to the topic." },
      { key: "topic", label: "Topic", type: "text", required: true, help: "Pick something hard to guess" },
      { key: "token", label: "Access token (optional)", type: "password" },
    ],
  },
  {
    id: "email", name: "Email (SMTP)",
    fields: [
      { key: "host", label: "SMTP server", type: "text", required: true, placeholder: "smtp.example.com" },
      { key: "port", label: "Port", type: "text", placeholder: "587", help: "Leave empty for the usual port: 587 (starttls), 465 (tls) or 25 (none)." },
      { key: "security", label: "Security", type: "text", placeholder: "starttls", help: "starttls, tls or none. Leave empty for starttls." },
      { key: "username", label: "Username (optional)", type: "text" },
      { key: "password", label: "Password (optional)", type: "password" },
      { key: "from", label: "From address", type: "text", required: true, placeholder: "lumina@example.com" },
      { key: "to", label: "Send to", type: "text", required: true, placeholder: "you@example.com, team@example.com", help: "One or more addresses, separated by commas. Mails about time limits for VMs go through this channel too, with a copy to these addresses, whatever the lowest severity is (see Maintenance)." },
      { key: "remindAt", label: "Daily reminder at", type: "text", placeholder: "08:00", help: "While a problem is still not fixed a day later, it is mailed again every day at this time (24-hour clock). Type off for no reminders." },
      { key: "timezone", label: "Time zone for the reminder (optional)", type: "text", placeholder: "Asia/Jakarta", help: "Leave empty to use the time zone chosen on the Energy page, or the server's clock if none was chosen there." },
      { key: "url", label: "Link to Lumina (optional)", type: "text", placeholder: "https://192.168.1.15", help: "Adds an Open Lumina link to every email." },
      { key: "verifyTls", label: "Check the server certificate", type: "text", placeholder: "yes", help: "Type no only for a mail server with a self-signed certificate." },
    ],
  },
  {
    id: "webhook", name: "Generic webhook (JSON)",
    fields: [
      { key: "url", label: "URL", type: "password", required: true },
      { key: "secret", label: "Authorization header (optional)", type: "password", help: "Sent as-is, e.g. Bearer abc123" },
    ],
  },
];

const COLORS: Record<Severity, number> = { info: 0x3b82f6, warning: 0xf5b740, critical: 0xf2555a };

function headline(n: Notification) {
  if (n.kind === "digest" || n.kind === "report") return n.title;
  return n.resolved ? `RESOLVED: ${n.title}` : `${n.severity.toUpperCase()}: ${n.title}`;
}

async function post(url: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await httpRequestRaw(url, { method: "POST", body, headers, timeoutMs: 10_000, repeatable: true });
  refused(res);
}

/** A refusal keeps its status, so the outbox can tell "try again later" from "this will never work". */
function refused(res: { status: number; statusText: string; body: string }) {
  if (res.status >= 300) throw new HttpError(res.status, res.body, `HTTP ${res.status} ${res.statusText} ${res.body.slice(0, 160)}`.trim());
}

export async function deliver(ch: Pick<ChannelRow, "type" | "config">, message: Notification): Promise<void> {
  const c = ch.config;
  // a mail has its own place for the sentence about being late
  const n = message.late && ch.type !== "email" ? { ...message, lines: [...message.lines, message.late] } : message;
  const text = [headline(n), ...n.lines].join("\n");
  switch (ch.type) {
    case "discord":
      return post(c.url, {
        username: "Lumina",
        embeds: [{ title: headline(n).slice(0, 250), description: n.lines.join("\n").slice(0, 3800) || undefined, color: n.resolved || n.report?.tone === "good" ? 0x3ecf8e : COLORS[n.severity], footer: { text: n.instanceId } }],
      });
    case "slack":
      return post(c.url, { text: `*${headline(n)}*\n${n.lines.join("\n")}`.slice(0, 3500) });
    case "telegram":
      return post(`https://api.telegram.org/bot${c.botToken}/sendMessage`, { chat_id: c.chatId, text: text.slice(0, 4000) });
    case "ntfy": {
      const base = (c.server || "https://ntfy.sh").replace(/\/+$/, "");
      const res = await httpRequestRaw(`${base}/${encodeURIComponent(c.topic)}`, {
        method: "POST",
        body: n.lines.join("\n") || headline(n),
        headers: {
          Title: headline(n).replace(/[^\x20-\x7e]/g, ""),
          Priority: n.resolved || n.report ? "default" : n.severity === "critical" ? "urgent" : n.severity === "warning" ? "high" : "default",
          Tags: n.report ? "bar_chart" : n.resolved ? "white_check_mark" : n.severity === "critical" ? "rotating_light" : "warning",
          "content-type": "text/plain",
          ...(c.token ? { Authorization: `Bearer ${c.token}` } : {}),
        },
        timeoutMs: 10_000,
      });
      return refused(res);
    }
    case "email":
      return sendEmail(c, n);
    case "webhook":
      return post(c.url, { source: "lumina", state: n.resolved ? "resolved" : "firing", kind: n.kind ?? (n.resolved ? "resolved" : "new"), severity: n.severity, title: n.title, instance: n.instanceId, lines: n.lines, ...(n.report ? { report: n.report } : {}), time: new Date().toISOString() }, c.secret ? { Authorization: c.secret } : {});
    default:
      throw new Error(`unknown channel type: ${ch.type}`);
  }
}
