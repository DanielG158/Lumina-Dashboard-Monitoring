import type { InstanceUpdate } from "./api";
import { bitrate, mbps } from "./format";
import { isDown, isRetrying, isStale, plainError } from "./status";
import { twinVolumes } from "../../sdk/src/volumes";

/** A Proxmox node's used memory without its ZFS cache (ARC), which Linux counts as used but gives back on demand. */
const realMem = (n: Obj) => Math.max(0, (n.mem ?? 0) - Math.min(n.details?.arc ?? 0, n.mem ?? 0));

type Obj = Record<string, any>;
const data = (i: InstanceUpdate): Obj | null => (i.data && typeof i.data === "object" ? (i.data as Obj) : null);

export function ago(ts: number | null, now = Date.now()): string {
  if (!ts) return "never";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function every(ms: number) {
  return ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 1000)} s`;
}

/** One line describing an instance, shown on collapsed cards and device lists. */
export function summarize(i: InstanceUpdate): string {
  if (!i.enabled) return "Paused";
  const d = data(i);
  if (!d) return i.error ? `${isRetrying(i) ? "Not answering, retrying" : "Unreachable"} — ${plainError(i.error).cause}` : "Waiting for first data…";
  if (isStale(i)) return `${isDown(i) && i.error ? "Unreachable" : "No fresh data"} · last seen ${ago(i.okAt ?? i.at)}`;
  return `${isRetrying(i) ? "Retrying · " : ""}${describe(i, d)}`;
}

function describe(i: InstanceUpdate, d: Obj): string {
  switch (i.moduleId) {
    case "proxmox": {
      const g = ((d.guests ?? []) as Obj[]).filter((x) => !x.template);
      const n = (d.nodes ?? []) as Obj[];
      const cpu = n.length ? Math.round((n.reduce((a, x) => a + (x.cpu ?? 0), 0) / n.length) * 100) : null;
      // memory programs use: the ZFS cache is counted as used by Proxmox but is handed back when needed
      const mem = n.length && n[0].maxmem ? Math.round((n.reduce((a, x) => a + realMem(x), 0) / n.reduce((a, x) => a + x.maxmem, 0)) * 100) : null;
      return `${g.filter((x) => x.status === "running").length}/${g.length} guests running${cpu !== null ? ` · CPU ${cpu}%` : ""}${mem !== null ? ` · RAM ${mem}%` : ""}`;
    }
    case "apcupsd":
      return `${d.onBattery ? "ON BATTERY" : d.status === "ONLINE" ? "Online" : d.status}${d.batteryPct != null ? ` · ${Math.round(d.batteryPct)}%` : ""}${d.runtimeMin != null ? ` · ${Math.round(d.runtimeMin)} min` : ""}${d.loadPct != null ? ` · load ${Math.round(d.loadPct)}%` : ""}`;
    case "ilo4":
      return `${d.powerState ?? "?"}${d.power?.nowW != null ? ` · ${d.power.nowW} W` : ""} · health ${d.health ?? "?"}${(d.temperatures ?? []).find((t: Obj) => /inlet/i.test(t.name)) ? ` · inlet ${(d.temperatures as Obj[]).find((t) => /inlet/i.test(t.name))!.celsius}°C` : ""}`;
    case "uptime-kuma":
      return `${d.summary?.up ?? 0} up · ${d.summary?.down ?? 0} down${d.summary?.pending ? ` · ${d.summary.pending} pending` : ""}`;
    case "cloudflare": {
      const t = (d.tunnels ?? []) as Obj[];
      const hs = ((d.hostnames ?? []) as Obj[]).filter((h) => !h.pending);
      const up = hs.filter((h) => h.dns?.ok && h.https?.ok && (h.https.status ?? 0) < 500).length;
      return `${t.filter((x) => x.status === "healthy").length}/${t.length} tunnels healthy${hs.length ? ` · ${up}/${hs.length} hostnames up` : ""}`;
    }
    case "lumina": {
      const dev = (d.devices ?? []) as Obj[];
      // notes are not counted as alerts, and neither is what someone there already knows about
      const a = ((d.alerts ?? []) as Obj[]).filter((x) => x.severity !== "info" && !x.acknowledged);
      return `${dev.filter((x) => x.level === "ok").length}/${dev.length} devices online · ${a.length ? `${a.length} problem${a.length === 1 ? "" : "s"}` : "no problems"}`;
    }
    case "netcheck": {
      const sm = d.summary as Obj | undefined;
      return `${sm?.up ?? 0}/${(d.targets ?? []).length} checks up${sm?.avgMs != null ? ` · ${sm.avgMs} ms` : ""}${sm?.avgLossPct ? ` · ${sm.avgLossPct}% loss` : ""}${d.speed?.downMbps != null ? ` · ↓ ${mbps(d.speed.downMbps)}` : ""}`;
    }
    case "ilo-snmp": {
      const hot = ((d.temps ?? []) as Obj[]).reduce((m: number, t: Obj) => Math.max(m, t.celsius), 0);
      return `health ${d.overall ?? "?"}${d.powerW != null ? ` · ${d.powerW} W` : ""}${hot ? ` · hottest ${hot}°C` : ""}${(d.warnings ?? []).length ? ` · ${(d.warnings as unknown[]).length} unread` : ""}`;
    }
    case "tplink-router": {
      const c = d.clients as Obj | undefined;
      return `${d.wan?.up ? "Internet up" : "NO INTERNET"}${c ? ` · ${c.total} clients` : ""}${d.cpu != null ? ` · CPU ${Math.round(d.cpu)}%` : ""}${d.busy ? " · admin page busy" : ""}`;
    }
    case "omada": {
      const sm = d.summary as Obj | undefined;
      return `${sm?.online ?? 0}/${sm?.total ?? 0} devices online${sm?.clients ? ` · ${sm.clients} Wi-Fi clients` : ""}${sm?.upgrades ? ` · ${sm.upgrades} update${sm.upgrades === 1 ? "" : "s"}` : ""}`;
    }
    case "snmp": {
      const ifs = ((d.interfaces ?? []) as Obj[]).filter((x) => x.up);
      const inn = ifs.reduce((a, x) => a + (x.inBps ?? 0), 0), out = ifs.reduce((a, x) => a + (x.outBps ?? 0), 0);
      const mb = (b: number) => bitrate(b);
      return `${d.sysName ?? "device"} · ${ifs.length} links up · ↓ ${mb(inn)} ↑ ${mb(out)}`;
    }
    default:
      return i.status;
  }
}

export interface FleetGuest {
  instanceId: string;
  vmid: number;
  name: string;
  type: "qemu" | "lxc";
  status: string;
  node: string;
  cpu: number;
  maxcpu: number;
  mem: number;
  maxmem: number;
  uptime: number;
  /** seconds: since when it is off (0: since before Lumina first looked); null while it runs, undefined from an older Lumina */
  offSince?: number | null;
  /** from a device that cannot be reached: this is how it looked last time */
  stale: boolean;
}
export interface FleetMonitor { instanceId: string; name: string; type: string; target: string; status: string; responseMs: number | null; stale: boolean }

export interface ServerRow {
  instanceId: string;
  model: string | null;
  powerState: string | null;
  powerW: number | null;
  health: string | null;
  inletC: number | null;
  hottestC: number | null;
  critical: number | null;
  stale: boolean;
}

export interface Fleet {
  guests: FleetGuest[];
  monitors: FleetMonitor[];
  proxmox: { instanceId: string; node: string; cpu: number; mem: number }[];
  worstStorage: { name: string; node: string; pct: number } | null;
  /** Backup freshness across Proxmox guests that are in a backup job or have backups. */
  backups: { tracked: number; fresh: number; stale: number; /** of the stale ones: off, so nothing on them changes */ staleOff: number; uncovered: number; maxAgeDays: number; oldestDays: number | null } | null;
  /** `also`: other names of the same disk, such as a folder on a pool */
  storages: { name: string; node: string; pct: number; used: number; total: number; also: string[] }[];
  /** every iLO, whichever module reads it, so two servers are two rows and not one */
  servers: ServerRow[];
  ups: { instanceId: string; status: string; onBattery: boolean; batteryPct: number | null; runtimeMin: number | null; loadPct: number | null; watts: number | null } | null;
  tunnels: { healthy: number; total: number; instanceId: string } | null;
  online: number;
  total: number;
  /** devices left out of the live totals because their numbers are old */
  stale: InstanceUpdate[];
  paused: InstanceUpdate[];
}

export function gather(instances: InstanceUpdate[], now = Date.now()): Fleet {
  const f: Fleet = { guests: [], monitors: [], proxmox: [], worstStorage: null, backups: null, storages: [], servers: [], ups: null, tunnels: null, online: 0, total: instances.filter((i) => i.enabled).length, stale: [], paused: instances.filter((i) => !i.enabled) };
  for (const i of instances) {
    const old = isStale(i, now);
    if (i.enabled && !isDown(i, now) && i.status !== "disconnected") f.online += 1;
    const d = data(i);
    if (!d || !i.enabled) continue;
    if (old) f.stale.push(i);
    if (i.moduleId === "proxmox") {
      for (const g of (d.guests ?? []) as Obj[]) if (!g.template) f.guests.push({ instanceId: i.instanceId, vmid: g.vmid, name: g.name, type: g.type, status: g.status, node: g.node, cpu: g.cpu ?? 0, maxcpu: g.maxcpu ?? 1, mem: g.mem ?? 0, maxmem: g.maxmem ?? 0, uptime: g.uptime, offSince: g.offSince, stale: old });
      const pol = d.backupPolicy as { maxAgeDays: number; listOk: boolean } | undefined;
      if (!old && pol?.listOk && pol.maxAgeDays > 0) {
        const b = f.backups ?? { tracked: 0, fresh: 0, stale: 0, staleOff: 0, uncovered: 0, maxAgeDays: pol.maxAgeDays, oldestDays: null as number | null };
        const nowS = Date.now() / 1000;
        for (const g of (d.guests ?? []) as Obj[]) {
          if (g.template || g.backupExcluded || (g.backupKnown === null && !g.lastBackup)) continue;
          if (g.lastBackup) {
            const days = (nowS - g.lastBackup) / 86400;
            b.tracked += 1;
            if (days <= pol.maxAgeDays) b.fresh += 1; else { b.stale += 1; if (g.status !== "running") b.staleOff += 1; }
            b.oldestDays = Math.max(b.oldestDays ?? 0, days);
          } else if (g.backupCovered) { b.tracked += 1; b.stale += 1; }
          else b.uncovered += 1;
        }
        f.backups = b;
      }
      // the rest are live readings: old ones are left out rather than shown as the present
      if (old) continue;
      for (const n of (d.nodes ?? []) as Obj[]) if (typeof n.maxmem === "number") f.proxmox.push({ instanceId: i.instanceId, node: n.node, cpu: n.cpu * 100, mem: (realMem(n) / n.maxmem) * 100 });
      // a folder on a pool is listed next to the pool itself: one disk, one line
      const all = (d.storage ?? []) as { name: string; node: string; kind?: string; used: number; total: number; shared?: boolean }[], twins = twinVolumes(all);
      for (const s of all) {
        if (!s.total) continue;
        const pct = (s.used / s.total) * 100;
        if (!twins.has(`${s.name}@${s.node}`)) f.storages.push({ name: s.name, node: s.node, pct, used: s.used, total: s.total, also: all.filter((x) => twins.get(`${x.name}@${x.node}`) === `${s.name}@${s.node}`).map((x) => x.name) });
        if (!f.worstStorage || pct > f.worstStorage.pct) f.worstStorage = { name: s.name, node: s.node, pct };
      }
    } else if (i.moduleId === "uptime-kuma") {
      for (const m of (d.monitors ?? []) as Obj[]) f.monitors.push({ instanceId: i.instanceId, name: m.name, type: m.type, target: m.target, status: m.status, responseMs: m.responseMs, stale: old });
    } else if (i.moduleId === "ilo4") {
      const temps = (d.temperatures ?? []) as Obj[];
      const hottest = temps.length ? temps.reduce((a, t) => (t.celsius > a.celsius ? t : a)) : null;
      f.servers.push({
        instanceId: i.instanceId, model: d.model ?? null, powerState: d.powerState ?? null, powerW: d.power?.nowW ?? null, health: d.health ?? null,
        inletC: temps.find((t) => /inlet/i.test(t.name))?.celsius ?? null, hottestC: hottest?.celsius ?? null, critical: hottest?.criticalC ?? null, stale: old,
      });
    } else if (i.moduleId === "ilo-snmp") {
      const temps = (d.temps ?? []) as Obj[];
      const hottest = temps.length ? temps.reduce((a, t) => (t.celsius > a.celsius ? t : a)) : null;
      f.servers.push({
        instanceId: i.instanceId, model: d.ilo?.model ?? null, powerState: "On", powerW: d.powerW ?? null, health: d.overall === "ok" ? "OK" : d.overall === "unknown" ? null : d.overall === "degraded" ? "Warning" : "Critical",
        inletC: temps.find((t) => /^Ambient/.test(t.name))?.celsius ?? null, hottestC: hottest?.celsius ?? null, critical: hottest?.limitC ?? null, stale: old,
      });
    } else if (i.moduleId === "apcupsd" && !f.ups && !old) {
      f.ups = {
        instanceId: i.instanceId, status: d.status, onBattery: !!d.onBattery, batteryPct: d.batteryPct ?? null, runtimeMin: d.runtimeMin ?? null,
        loadPct: d.loadPct ?? null, watts: d.loadPct != null && d.nominalW != null ? Math.round((d.loadPct / 100) * d.nominalW) : null,
      };
    } else if (i.moduleId === "cloudflare" && !f.tunnels && !old) {
      const t = (d.tunnels ?? []) as Obj[];
      f.tunnels = { instanceId: i.instanceId, healthy: t.filter((x) => x.status === "healthy").length, total: t.length };
    }
  }
  return f;
}
