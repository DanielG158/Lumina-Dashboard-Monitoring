import { z } from "zod";
import { defineModule, httpJson, type AlertCondition, type DeviceHistory } from "@lumina/sdk";

const ConfigSchema = z.object({
  url: z.string().url(),
  token: z.string().trim().max(200).optional(),
  label: z.string().trim().max(40).optional(),
  /** visitors of this Lumina may see the other one's devices too (without what a visitor there would not see) */
  visitors: z.boolean().default(false),
  verifyTls: z.boolean().default(false),
  fingerprint: z.string().optional(),
});
type Config = z.infer<typeof ConfigSchema>;
type Obj = Record<string, any>;

export interface RemoteDevice { name: string; moduleId: string; status: string; line: string; level: "ok" | "warn" | "bad" | "unknown" }
/** A device of the other Lumina with everything its own card needs; only present when the token allows full detail. */
export interface RemoteInstance { instanceId: string; moduleId: string; status: string; enabled: boolean; error: string | null; at: number | null; intervalMs: number; data: unknown }

export interface RemoteAlert { instanceId: string; key: string; severity: "critical" | "warning" | "info"; title: string; detail: string | null; since: number; rev?: string; acknowledged?: boolean; goneAt?: number; tell?: "warning" | "critical" }

/** One line about a device on the other Lumina, in the same words that Lumina's own cards use. */
export function describe(i: Obj): string {
  if (i.enabled === false) return "Paused";
  const d = i.data && typeof i.data === "object" ? (i.data as Obj) : null;
  if (!d) return i.error ? `Unreachable (${i.error})` : "Waiting for data";
  switch (i.moduleId) {
    case "proxmox": {
      const g = ((d.guests ?? []) as Obj[]).filter((x) => !x.template);
      const n = (d.nodes ?? []) as Obj[];
      const cpu = n.length ? Math.round((n.reduce((a, x) => a + (x.cpu ?? 0), 0) / n.length) * 100) : null;
      const maxmem = n.reduce((a, x) => a + (x.maxmem ?? 0), 0);
      const mem = maxmem ? Math.round((n.reduce((a, x) => a + (x.mem ?? 0), 0) / maxmem) * 100) : null;
      return `${g.filter((x) => x.status === "running").length}/${g.length} guests running${cpu !== null ? ` · CPU ${cpu}%` : ""}${mem !== null ? ` · RAM ${mem}%` : ""}`;
    }
    case "apcupsd":
      return `${d.onBattery ? "ON BATTERY" : d.status === "ONLINE" ? "Online" : d.status}${d.batteryPct != null ? ` · ${Math.round(d.batteryPct)}%` : ""}${d.runtimeMin != null ? ` · ${Math.round(d.runtimeMin)} min` : ""}${d.loadPct != null ? ` · load ${Math.round(d.loadPct)}%` : ""}`;
    case "ilo4": {
      const inlet = ((d.temperatures ?? []) as Obj[]).find((t) => /inlet/i.test(String(t.name)));
      return `${d.powerState ?? "?"}${d.power?.nowW != null ? ` · ${d.power.nowW} W` : ""} · health ${d.health ?? "?"}${inlet ? ` · inlet ${inlet.celsius}°C` : ""}`;
    }
    case "uptime-kuma":
      return `${d.summary?.up ?? 0} up · ${d.summary?.down ?? 0} down${d.summary?.pending ? ` · ${d.summary.pending} pending` : ""}`;
    case "cloudflare": {
      const t = (d.tunnels ?? []) as Obj[];
      return `${t.filter((x) => x.status === "healthy").length}/${t.length} tunnels healthy`;
    }
    default:
      return String(i.status ?? "");
  }
}

const levelOf = (i: Obj): RemoteDevice["level"] => {
  if (i.enabled === false) return "unknown";
  if (i.status === "disconnected") return "bad";
  if (i.status === "degraded") return "warn";
  return i.status === "connected" ? "ok" : "unknown";
};

/** Turns the other Lumina's answers into what this card shows. Devices that are themselves remote Luminas are left out so two servers watching each other cannot echo alerts back and forth. */
export function digest(instances: Obj[], alerts: Obj): { devices: RemoteDevice[]; alerts: RemoteAlert[]; covered: { instanceId: string; key: string }[] } {
  const own = instances.filter((i) => i.moduleId !== "lumina");
  const skip = new Set(instances.filter((i) => i.moduleId === "lumina").map((i) => String(i.instanceId)));
  const devices = own.map((i) => ({ name: String(i.instanceId), moduleId: String(i.moduleId), status: String(i.status), line: describe(i), level: levelOf(i) }));
  const list = ((alerts?.active ?? []) as Obj[])
    .filter((a) => !a.suppressed && !skip.has(String(a.instanceId)))
    .map((a) => ({ instanceId: String(a.instanceId), key: String(a.key), severity: (a.severity === "critical" ? "critical" : a.severity === "info" ? "info" : "warning") as RemoteAlert["severity"], title: String(a.title ?? ""), detail: a.detail ? String(a.detail) : null, since: Number(a.since) || 0, ...(typeof a.rev === "string" ? { rev: a.rev } : {}), ...(a.acknowledged ? { acknowledged: true } : {}), ...(typeof a.goneAt === "number" ? { goneAt: a.goneAt } : {}), ...(a.tell === "warning" || a.tell === "critical" ? { tell: a.tell } : {}) }));
  // Not listed here, but not fixed either: told by another alert there, held back by maintenance there, or muted there.
  const quiet = [...((alerts?.covered ?? []) as Obj[]), ...((alerts?.active ?? []) as Obj[]).filter((a) => a.suppressed)];
  const covered = quiet.filter((c) => !skip.has(String(c.instanceId))).map((c) => ({ instanceId: String(c.instanceId), key: String(c.key) }));
  return { devices, alerts: list, covered };
}

/** The other Lumina's devices as they are, so this Lumina can draw their cards. Remote Luminas are left out for the same reason as in digest(). */
export function detail(instances: Obj[]): RemoteInstance[] {
  return instances
    .filter((i) => i.moduleId !== "lumina")
    .map((i) => ({ instanceId: String(i.instanceId), moduleId: String(i.moduleId), status: String(i.status), enabled: i.enabled !== false, error: i.error ?? null, at: typeof i.at === "number" ? i.at : null, intervalMs: Number(i.intervalMs) || 20_000, data: i.data ?? null }));
}

type Series = Awaited<ReturnType<DeviceHistory["series"]>>["series"];
/** Only rows of four numbers get through: what the other side answers is drawn on a page of this one. */
export function cleanSeries(v: unknown, keys: string[]): Series {
  const all = v && typeof v === "object" ? (v as Obj) : {};
  return Object.fromEntries(keys.map((k) => [k, (Array.isArray(all[k]) ? (all[k] as unknown[]) : []).filter((r): r is [number, number, number, number] => Array.isArray(r) && r.length >= 4 && r.slice(0, 4).every((n) => typeof n === "number" && Number.isFinite(n))).map((r) => r.slice(0, 4) as [number, number, number, number])]));
}

/** Several open pages asking for the same chart are one question to the other Lumina. */
export function sharedAnswers<T>(ask: (path: string) => Promise<T>, keepMs = 30_000, most = 200) {
  const got = new Map<string, { at: number; answer: Promise<T> }>();
  return (path: string): Promise<T> => {
    const now = Date.now(), had = got.get(path);
    if (had && now - had.at < keepMs) return had.answer;
    for (const [p, x] of got) if (now - x.at >= keepMs || got.size >= most) got.delete(p);
    const answer = ask(path);
    got.set(path, { at: now, answer });
    // a question that failed is asked again the next time
    answer.catch(() => { if (got.get(path)?.answer === answer) got.delete(path); });
    return answer;
  };
}

export default defineModule<Config>({
  id: "lumina",
  name: "Another Lumina",
  description: "Shows the devices and alerts of a Lumina running somewhere else (an office, a second site), read-only.",
  fields: [
    { key: "url", label: "Address of the other Lumina", type: "text", required: true, placeholder: "https://192.168.2.20" },
    { key: "label", label: "Name for its alerts", type: "text", placeholder: "Office", help: "Shown in front of its alerts here, for example \"Office · Server 2: Power supply Bay 1 has a problem\"." },
    {
      key: "token",
      label: "Access token",
      type: "password",
      help: "Created on the other Lumina under Settings → Access tokens. Needed when it does not allow public viewing. Normally it lets this Lumina read what an anonymous visitor could see; make the token with \"Full detail\" to see each device here like on the other Lumina.",
    },
    {
      key: "visitors", label: "Show its devices to visitors too", type: "boolean", default: false,
      help: "Needs a Full detail token. Without this, only people who are signed in here see each device; visitors get a summary. With it, visitors see the devices as well, without serial numbers, addresses and logs. Think of who can open this Lumina: names of servers and guests are part of what they see.",
    },
    { key: "verifyTls", label: "Verify TLS certificate", type: "boolean", default: false },
    { key: "fingerprint", label: "Certificate fingerprint (optional)", type: "text", help: "SHA-256 fingerprint. When set, Lumina only talks to a server presenting exactly this certificate, even if it is self-signed. Use Detect to read it." },
  ],
  configSchema: ConfigSchema,
  pollIntervalMs: 20_000,
  minPollIntervalMs: 10_000,
  multiInstance: true,

  async create(config) {
    let healthy = false;
    const base = config.url.replace(/\/+$/, "");
    const headers: Record<string, string> = config.token ? { authorization: `Bearer ${config.token}` } : {};
    const opts = { headers, verifyTls: config.verifyTls, fingerprint: config.fingerprint, timeoutMs: 15_000 };
    const ask = sharedAnswers((path) => httpJson<unknown>(`${base}${path}`, opts));
    const enc = encodeURIComponent;
    return {
      history: {
        async keys(device) {
          const r = await ask(`/api/instances/${enc(device)}/metric-keys`);
          return Array.isArray(r) ? r.filter((k): k is string => typeof k === "string").slice(0, 500) : [];
        },
        async series(device, keys, range) {
          const r = (await ask(`/api/instances/${enc(device)}/metrics?range=${enc(range)}&keys=${keys.map(enc).join(",")}`)) as Obj | null;
          return { range, since: Number(r?.since) || 0, series: cleanSeries(r?.series, keys) };
        },
      },
      async poll() {
        try {
          const [instances, alerts, health, info] = await Promise.all([
            httpJson<Obj[]>(`${base}/api/instances`, opts),
            httpJson<Obj>(`${base}/api/alerts`, opts),
            httpJson<Obj>(`${base}/health`, opts).catch(() => ({} as Obj)),
            httpJson<Obj>(`${base}/api/token-info`, opts).catch(() => ({} as Obj)),
          ]);
          if (!Array.isArray(instances)) throw new Error("That address did not answer like a Lumina server");
          healthy = true;
          const d = digest(instances, alerts);
          const detailed = info.detail === true;
          return { label: config.label || "Remote", ...d, remoteUptime: typeof health.uptime === "number" ? health.uptime : null, detailed, visitors: detailed && config.visitors, remote: detailed ? detail(instances) : undefined };
        } catch (err) {
          healthy = false;
          const m = err instanceof Error ? err.message : String(err);
          throw new Error(/401|403/.test(m) ? `The other Lumina refused access (${m}). Check the access token.` : m);
        }
      },
      async status() {
        return healthy ? "connected" : "disconnected";
      },
      alerts(d: { label: string; devices: RemoteDevice[]; alerts: RemoteAlert[]; covered?: { instanceId: string; key: string }[] }) {
        const out: AlertCondition[] = [];
        for (const a of d.alerts) {
          // "Office · Prox-4: Drive in bay 3 is wearing out": two servers there can have a bay 3
          const place = a.title.includes(a.instanceId) ? d.label : `${d.label} · ${a.instanceId}`;
          out.push({
            key: `remote:${a.instanceId}:${a.key}`, severity: a.severity, title: `${place}: ${a.title}`, detail: a.detail ?? undefined, rev: a.rev, ...(a.tell ? { tell: a.tell } : {}),
            origin: { site: d.label, device: a.instanceId, title: a.title, ...(a.acknowledged ? { acknowledged: true } : {}), ...(a.goneAt ? { goneAt: a.goneAt } : {}) },
          });
        }
        // what the other one no longer lists because another alert there says the same is not fixed, so it is not called that here
        return { conditions: out, unknown: [], covered: (d.covered ?? []).map((c) => `remote:${c.instanceId}:${c.key}`) };
      },
      metrics(d: { devices: RemoteDevice[]; alerts: RemoteAlert[] }) {
        return {
          "devices:online": d.devices.filter((x) => x.level === "ok").length,
          "devices:total": d.devices.length,
          "alerts:critical": d.alerts.filter((a) => a.severity === "critical").length,
          "alerts:total": d.alerts.length,
        };
      },
      actions: [],
    };
  },
});
