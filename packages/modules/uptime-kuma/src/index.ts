import { z } from "zod";
import { basicAuth, defineModule, httpText, type AlertCondition } from "@lumina/sdk";

const ConfigSchema = z.object({
  url: z.string().url(),
  apiKey: z.string().min(1),
  verifyTls: z.boolean().default(false),
  /** Slug of a status page that lists your push monitors; lets Lumina see when each of them last reported. */
  statusPage: z.string().trim().max(120).optional(),
  fingerprint: z.string().optional(),
});
type Config = z.infer<typeof ConfigSchema>;

export type KumaState = "up" | "down" | "pending" | "maintenance" | "unknown";

interface Monitor {
  name: string;
  type: string;
  target: string;
  status: KumaState;
  responseMs: number | null;
  certDays: number | null;
  /** Latest message sent with a push, e.g. "38C". Uptime Kuma (up to 2.0 at least) keeps it to itself, also on a status page. */
  message: string | null;
  /** First number found in that message, so it can be charted. */
  value: number | null;
  /** When the latest report arrived (ms, needs a status page). For a push monitor: from its script, not an entry of Kuma's own. */
  lastBeat: number | null;
  /** Push monitors that are down: what the script itself said when it reported the problem. */
  sent?: Sent | null;
  /** Push monitors that are down: true when it is known that the reports stopped. */
  silent?: boolean;
}
interface Sent { number: number | null; message: string | null }

const STATES: Record<string, KumaState> = { "0": "down", "1": "up", "2": "pending", "3": "maintenance" };
const LINE = /^([a-zA-Z_:][a-zA-Z0-9_:]*)\{(.*)\}\s+(\S+)\s*$/;
const LABEL = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g;

// Uptime Kuma exposes monitors as Prometheus metrics at /metrics (auth: empty user + API key).
export function parseKumaMetrics(text: string): Monitor[] {
  const byKey = new Map<string, Monitor>();
  for (const line of text.split("\n")) {
    const m = LINE.exec(line);
    if (!m || !m[1].startsWith("monitor_")) continue;
    const labels: Record<string, string> = {};
    for (const l of m[2].matchAll(LABEL)) labels[l[1]] = l[2].replace(/\\(.)/g, "$1");
    const name = labels.monitor_name;
    if (!name) continue;
    const key = `${name}|${labels.monitor_type}|${labels.monitor_url}|${labels.monitor_hostname}|${labels.monitor_port}`;
    let mon = byKey.get(key);
    if (!mon) {
      const hasUrl = labels.monitor_url && labels.monitor_url !== "https://" && labels.monitor_url !== "null";
      const host = labels.monitor_hostname && labels.monitor_hostname !== "null" ? labels.monitor_hostname : "";
      const port = labels.monitor_port && labels.monitor_port !== "null" ? `:${labels.monitor_port}` : "";
      mon = {
        name,
        type: labels.monitor_type ?? "",
        target: hasUrl ? labels.monitor_url : `${host}${port}`,
        status: "unknown",
        responseMs: null,
        certDays: null,
        message: null,
        value: null,
        lastBeat: null,
      };
      byKey.set(key, mon);
    }
    const value = Number(m[3]);
    if (m[1] === "monitor_status") mon.status = STATES[m[3]] ?? "unknown";
    else if (m[1] === "monitor_response_time") mon.responseMs = value >= 0 ? value : null;
    else if (m[1] === "monitor_cert_days_remaining") mon.certDays = Number.isFinite(value) ? value : null;
  }
  return [...byKey.values()];
}

/** "https://kuma/status/home", "/status/home" or "home" all mean the status page "home". */
export function statusPageSlug(input: string | undefined): string | null {
  const t = (input ?? "").trim();
  if (!t) return null;
  const m = /\/status\/([^/?#]+)/.exec(t);
  const slug = (m ? m[1] : t).replace(/^\/+|\/+$/g, "");
  return /^[A-Za-z0-9_-]+$/.test(slug) ? slug : null;
}

const firstNumber = (text: string | null): number | null => {
  const m = text === null ? null : /-?\d+(?:[.,]\d+)?/.exec(text);
  return m ? Number(m[0].replace(",", ".")) : null;
};

/** Uptime Kuma's own words for a push that did not come. */
const NO_PUSH = /^no heartbeat in the time window/i;
const words = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Adds the latest heartbeat of each monitor on a status page (public JSON, no key needed). */
export function applyHeartbeats(monitors: Monitor[], page: any, beats: any): void {
  const idByName = new Map<string, string>();
  for (const g of page?.publicGroupList ?? []) for (const m of g.monitorList ?? []) if (m?.name) idByName.set(String(m.name), String(m.id));
  for (const mon of monitors) {
    const id = idByName.get(mon.name);
    const list = id ? beats?.heartbeatList?.[id] : null;
    let last = Array.isArray(list) && list.length ? list[list.length - 1] : null;
    if (!last) continue;
    if (mon.type === "push") {
      // Kuma writes entries of its own while nothing comes in; only a report of the script says when it was last heard
      const own = (b: any) => b?.status === 1 || typeof b?.ping === "number" || (words(b?.msg) !== null && !NO_PUSH.test(words(b?.msg)!));
      const heard = [...list].reverse().find(own) ?? null;
      if (mon.status === "down" || mon.status === "pending") {
        if (heard && heard.status !== 1) mon.sent = { number: typeof heard.ping === "number" ? heard.ping : null, message: words(heard.msg) };
        else if (heard || NO_PUSH.test(words(last.msg) ?? "")) mon.silent = true;
      }
      if (!heard) continue;
      last = heard;
    }
    const msg = words(last.msg);
    mon.message = msg;
    mon.value = firstNumber(msg);
    const t = typeof last.time === "string" ? Date.parse(last.time.replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(last.time) ? "" : "Z")) : NaN;
    mon.lastBeat = Number.isFinite(t) ? t : null;
  }
}

/**
 * What the scripts behind push monitors said when they reported a problem, kept for as long as the monitor is down. Between two
 * such reports Uptime Kuma puts entries of its own ("No heartbeat") that carry no number, so from one look alone a script that says
 * "there is a problem" cannot be told from one that went silent. True when there is something new to keep.
 */
export function keepReports(monitors: Monitor[], kept: Map<string, Sent>): boolean {
  let changed = false;
  for (const m of monitors) {
    if (m.type !== "push") continue;
    if (m.status !== "down" && m.status !== "pending") { if (m.status !== "unknown" && kept.delete(m.name)) changed = true; continue; }
    const now: Sent | null = m.sent ?? (m.responseMs !== null ? { number: m.responseMs, message: null } : null);
    const was = kept.get(m.name);
    // a status page shows the last reports themselves: when it says that they stopped, an older note is not needed any more
    if (m.silent) { if (kept.delete(m.name)) changed = true; continue; }
    if (now && (was?.number !== now.number || was?.message !== now.message)) { kept.set(m.name, now); changed = true; }
    m.sent = kept.get(m.name) ?? null;
  }
  if (monitors.length) for (const name of [...kept.keys()]) if (!monitors.some((m) => m.name === name)) { kept.delete(name); changed = true; }
  return changed;
}

/** In plain words: a push monitor is down because its script said so, or because nothing came. */
function pushProblem(m: Monitor): { title: string; detail: string } {
  if (m.sent) {
    const said = m.sent.message ? `Its script says: ${m.sent.message}` : m.sent.number !== null ? `Its script reported this itself and sent the number ${m.sent.number}` : "Its script reported this itself";
    return { title: `${m.name} reports a problem`, detail: said };
  }
  return { title: `${m.name} is down`, detail: m.silent ? "Its script has stopped reporting" : "Nothing came from its script in time, or it reported a problem without a number" };
}

export default defineModule<Config>({
  id: "uptime-kuma",
  name: "Uptime Kuma",
  description: "Monitor up/down status and response time via Uptime Kuma's /metrics endpoint. Read-only.",
  fields: [
    { key: "url", label: "Uptime Kuma URL", type: "text", required: true, placeholder: "http://192.168.1.x:3001" },
    {
      key: "apiKey",
      label: "API key",
      type: "password",
      required: true,
      help: "Uptime Kuma → Settings → API Keys",
    },
    {
      key: "statusPage",
      label: "Status page name (optional, for push monitors)",
      type: "text",
      placeholder: "homelab",
      help: "Shows when each Push monitor last reported: create a Status Page in Uptime Kuma, add the push monitors to it, and enter its name (the last part of /status/<name>). The number a push sends (&ping=38 in its address) is shown without it. Uptime Kuma does not pass on the message of a push.",
    },
    { key: "verifyTls", label: "Verify TLS certificate", type: "boolean", default: false },
    { key: "fingerprint", label: "Certificate fingerprint (optional)", type: "text", help: "SHA-256 fingerprint. When set, Lumina only talks to a device presenting exactly this certificate, even if it is self-signed. Use Detect to read it from the device." },
  ],
  configSchema: ConfigSchema,
  pollIntervalMs: 15_000,
  multiInstance: true,

  async create(config, ctx) {
    let healthy = false;
    const reports = new Map<string, Sent>(ctx.memory?.get<[string, Sent][]>("push-reports") ?? []);
    const base = config.url.replace(/\/+$/, "");
    const endpoint = `${base}/metrics`;
    const slug = statusPageSlug(config.statusPage);
    const tls = { verifyTls: config.verifyTls, fingerprint: config.fingerprint };
    return {
      async poll() {
        try {
          const text = await httpText(endpoint, {
            headers: { authorization: basicAuth("", config.apiKey), accept: "text/plain" },
            verifyTls: config.verifyTls,
            fingerprint: config.fingerprint,
          });
          const monitors = parseKumaMetrics(text);
          healthy = true;
          let statusPage: { ok: boolean; error: string | null } | null = null;
          if (slug) {
            try {
              const [page, beats] = await Promise.all([
                httpText(`${base}/api/status-page/${slug}`, { headers: { accept: "application/json" }, ...tls }).then(JSON.parse),
                httpText(`${base}/api/status-page/heartbeat/${slug}`, { headers: { accept: "application/json" }, ...tls }).then(JSON.parse),
              ]);
              applyHeartbeats(monitors, page, beats);
              statusPage = { ok: true, error: null };
            } catch (e) {
              statusPage = { ok: false, error: `Status page "${slug}" could not be read: ${e instanceof Error ? e.message : String(e)}` };
            }
          }
          if (keepReports(monitors, reports)) ctx.memory?.set("push-reports", [...reports]);
          return {
            statusPage,
            monitors,
            summary: {
              up: monitors.filter((x) => x.status === "up").length,
              down: monitors.filter((x) => x.status === "down").length,
              pending: monitors.filter((x) => x.status === "pending").length,
              maintenance: monitors.filter((x) => x.status === "maintenance").length,
            },
          };
        } catch (err) {
          healthy = false;
          throw err;
        }
      },
      async status() {
        return healthy ? "connected" : "disconnected";
      },
      alerts(d: { monitors: Monitor[] }) {
        const out: AlertCondition[] = [];
        for (const m of d.monitors) {
          if (m.status === "down" && m.type === "push") out.push({ key: `monitor-down:${m.name}`, severity: "critical", ...pushProblem(m) });
          else if (m.status === "down") {
            const web = /^https?:\/\//i.test(m.target ?? "") ? (() => { try { return new URL(m.target).hostname.toLowerCase(); } catch { return null; } })() : null;
            out.push({ key: `monitor-down:${m.name}`, severity: "critical", title: `${m.name} is down`, detail: m.target || m.type, ...(web ? { same: { ids: [`web:${web}`], weight: 2 } } : {}) });
          }
          if (m.certDays !== null && m.certDays < 14) {
            const days = Math.floor(m.certDays);
            out.push(
              days < 0
                ? { key: `cert-expiring:${m.name}`, severity: "critical", title: `Certificate for ${m.name} has expired`, detail: `expired ${-days} day(s) ago` }
                : { key: `cert-expiring:${m.name}`, severity: days < 3 ? "critical" : "warning", title: `Certificate for ${m.name} expires soon`, detail: `${days} day(s) left` },
            );
          }
        }
        return out;
      },
      metrics(d: { monitors: Monitor[]; summary: Record<string, number> }) {
        const m: Record<string, number> = { "monitors:up": d.summary.up, "monitors:down": d.summary.down };
        // a push monitor sends whatever number it likes in that field (a temperature, a percentage): that is not a response time
        const timed = d.monitors.filter((x) => x.type !== "push");
        const times = timed.filter((x) => x.responseMs !== null && x.status === "up").map((x) => x.responseMs as number);
        if (times.length) m["response:avg"] = times.reduce((a, b) => a + b, 0) / times.length;
        for (const x of timed.slice(0, 40)) if (x.responseMs !== null) m[`resp:${x.name}`] = x.responseMs;
        // (only what was really sent just now: the kept report of a script that died would draw a line that means nothing)
        for (const x of d.monitors.filter((y) => y.type === "push" && (y.value ?? y.responseMs) !== null).slice(0, 20)) m[`push:${x.name}`] = (x.value ?? x.responseMs) as number;
        return m;
      },
      actions: [],
    };
  },
});
