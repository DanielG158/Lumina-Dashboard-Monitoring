import { z } from "zod";
import { Agent, request } from "node:https";
import { countHistory, defineModule, describeRise, diskIds, driveAge, driveWear, pinnedAgent, riseRev, twinVolumes, type AlertCondition, type CountTrend } from "@lumina/sdk";
import { backupHistory, has, seesBackupFiles, seesJobHistory, updateNoJob, type NoJob, type NoJobMemory } from "./backups.js";
import { guestSetup, type GuestSetup, CRASH_NEWS_S, STOP_NEWS_S, trackGuests, type GuestBook } from "./guests.js";
import { clockWay, howLong, type GuestClock } from "./clock.js";
import { NEED, failedGuests, guestControl, onlyAsleep } from "./limits.js";

const ConfigSchema = z.object({
  host: z.string().url(),
  tokenId: z.string(),
  tokenSecret: z.string(),
  verifyTls: z.boolean().default(false),
  fingerprint: z.string().optional(),
  backupMaxAgeDays: z.number().min(0).max(3650).default(8),
  backupExclude: z.string().optional(),
});
type Config = z.infer<typeof ConfigSchema>;

interface PveNode {
  node: string;
  status: string;
  cpu: number;
  mem: number;
  maxmem: number;
  disk: number;
  maxdisk: number;
  uptime: number;
}

// One entry of /cluster/resources; the `type` field says whether it is a guest, storage, pool, ...
interface PveResource {
  type: string;
  id: string;
  node?: string;
  status?: string;
  vmid?: number;
  name?: string;
  cpu?: number;
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  disk?: number;
  maxdisk?: number;
  uptime?: number;
  netin?: number;
  netout?: number;
  template?: number;
  tags?: string;
  pool?: string;
  /** host memory a VM really takes (Proxmox 9); 0 for containers */
  memhost?: number;
  diskread?: number;
  diskwrite?: number;
  hastate?: string;
  /** what the guest is locked for right now, such as "backup" */
  lock?: string;
  storage?: string;
  plugintype?: string;
  content?: string;
  shared?: number;
  poolid?: string;
  comment?: string;
}

interface PveNodeStatus {
  pveversion?: string;
  kversion?: string;
  cpuinfo?: { model?: string; cpus?: number; cores?: number; sockets?: number; mhz?: string };
  loadavg?: string[];
  swap?: { used: number; total: number };
  rootfs?: { used: number; total: number };
  "boot-info"?: { mode?: string };
  memory?: { total: number; used: number; free: number; available?: number };
  "current-kernel"?: { release?: string };
  ksm?: { shared?: number };
  /** share of CPU time spent waiting for disks ("IO delay" in Proxmox) */
  wait?: number;
}

interface PveDisk {
  devpath: string;
  model?: string;
  /** the serial number; for a SAS disk Proxmox gives its world-wide name here */
  serial?: string;
  wwn?: string;
  size: number;
  type?: string;
  health?: string;
  wearout?: number | string;
  used?: string;
  rpm?: number;
}

interface PveIface {
  iface: string;
  type: string;
  active?: number;
  address?: string;
  cidr?: string;
  gateway?: string;
  bridge_ports?: string;
  slaves?: string;
  comments?: string;
}

interface PveTask {
  upid: string;
  node: string;
  user: string;
  type: string;
  id?: string;
  status?: string;
  starttime: number;
  endtime?: number;
}

interface PveLogEntry {
  time: number;
  node: string;
  user: string;
  tag: string;
  msg: string;
}

function client(cfg: Config) {
  const agent = cfg.fingerprint?.trim() ? pinnedAgent(cfg.fingerprint, { keepAlive: false }) : new Agent({ rejectUnauthorized: cfg.verifyTls ?? true });
  const headers = { Authorization: `PVEAPIToken=${cfg.tokenId}=${cfg.tokenSecret}` };

  function call<T>(method: string, path: string, body?: Record<string, unknown>): Promise<T> {
    const payload = body ? JSON.stringify(body) : undefined;
    return new Promise((resolve, reject) => {
      const req = request(
        `${cfg.host}/api2/json${path}`,
        {
          method,
          agent,
          timeout: payload ? 20_000 : 15_000,
          headers: payload ? { ...headers, "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : headers,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const body = Buffer.concat(chunks).toString("utf8");
            if (!res.statusCode || res.statusCode >= 400) {
              // Proxmox explains problems in the status line or body ("snapshot name already exists", "no such storage", ...).
              let why = res.statusMessage ?? "";
              try {
                const j = JSON.parse(body) as { message?: string; errors?: Record<string, string> };
                const detail = j.errors ? Object.entries(j.errors).map(([k, v]) => `${k}: ${v}`).join("; ") : j.message;
                if (detail) why = why && !detail.includes(why) ? `${why} — ${detail}` : detail;
              } catch { /* body was not JSON */ }
              return reject(new Error(`proxmox ${method} ${path} -> ${res.statusCode} ${why}`.trim()));
            }
            try {
              resolve((JSON.parse(body) as { data: T }).data);
            } catch (err) {
              reject(err);
            }
          });
        },
      );
      req.on("timeout", () => req.destroy(new Error(`proxmox ${method} ${path} timed out`)));
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  return {
    post: <T>(path: string, body: Record<string, unknown>) => call<T>("POST", path, body),
    get: <T>(path: string) => call<T>("GET", path),
    del: <T>(path: string) => call<T>("DELETE", path),
    nodes: () => call<PveNode[]>("GET", "/nodes"),
    power: (node: string, type: "qemu" | "lxc", vmid: number, op: "start" | "stop" | "reboot") =>
      call<string>("POST", `/nodes/${node}/${type}/${vmid}/status/${op}`),
  };
}

// ---- ZFS ---------------------------------------------------------------------------------------------------------

export interface ZfsDevice { name: string; kind: "pool" | "group" | "disk"; depth: number; state: string | null; read: number; write: number; cksum: number; note: string | null }
export interface ZfsPool {
  node: string; name: string; health: string; size: number; alloc: number; free: number; frag: number | null;
  /** the "scan:" line of zpool status, as ZFS wrote it */
  scan: string | null;
  /** what ZFS says is wrong and what to do about it, when it says anything */
  status: string | null; action: string | null;
  errors: string | null;
  /** a scrub or resilver that is running now */
  activity: { kind: "resilver" | "scrub"; percent: number | null; eta: string | null } | null;
  devices: ZfsDevice[];
  /** devices that are not ONLINE or have counted errors */
  problems: string[];
}

/** "/dev/disk/by-id/ata-WDC_WDS120G2G0A-00JH30_193032801857-part1" -> "ata-WDC_WDS120G2G0A-00JH30_193032801857" */
export const zfsDeviceName = (n: string) => n.replace(/^\/dev\/(disk\/by-[a-z]+\/)?/, "").replace(/-part\d+$/, "");

/** What the "scan:" line says is going on right now, if anything. */
export function zfsActivity(scan: string | null | undefined): ZfsPool["activity"] {
  const m = /\b(resilver|scrub) in progress/i.exec(scan ?? "");
  if (!m) return null;
  const pct = /([\d.]+)%\s+done/i.exec(scan!);
  const eta = /,\s*([^,\n]*?)\s+to go/i.exec(scan!);
  return { kind: m[1].toLowerCase() as "resilver" | "scrub", percent: pct ? Number(pct[1]) : null, eta: eta && !/no estimated/i.test(eta[1]) ? eta[1].trim() : null };
}

/** One pool from Proxmox's list entry and (when it could be read) its detail, the same information as `zpool status`. */
export function parseZfsPool(node: string, entry: Record<string, any>, detail: Record<string, any> | null): ZfsPool {
  const devices: ZfsDevice[] = [];
  const problems: string[] = [];
  const GROUPS = /^(mirror|raidz\d?|draid\d?|spare|replacing|cache|logs?|special|dedup|spares)(-|:|$)/i;
  const walk = (list: Record<string, any>[] | undefined, depth: number) => {
    for (const c of list ?? []) {
      const raw = String(c.name ?? "");
      const leaf = c.leaf === 1 || (!c.children?.length && depth > 0);
      const kind: ZfsDevice["kind"] = depth === 0 && raw === entry.name ? "pool" : leaf && !GROUPS.test(raw) ? "disk" : "group";
      const dev: ZfsDevice = { name: kind === "disk" ? zfsDeviceName(raw) : raw, kind, depth, state: c.state ?? null, read: Number(c.read) || 0, write: Number(c.write) || 0, cksum: Number(c.cksum) || 0, note: c.msg ? String(c.msg) : null };
      devices.push(dev);
      if (kind !== "pool") {
        const errs = [dev.read ? `${dev.read} read` : "", dev.write ? `${dev.write} write` : "", dev.cksum ? `${dev.cksum} checksum` : ""].filter(Boolean).join(", ");
        // a hot spare that is waiting is AVAIL, a cache device has no state at all: neither is a problem
        if (dev.state && !/^(ONLINE|AVAIL)$/.test(dev.state)) problems.push(`${dev.name} is ${dev.state}${dev.note ? ` (${dev.note})` : ""}${errs ? `, ${errs} errors` : ""}`);
        else if (errs) problems.push(`${dev.name} has ${errs} errors`);
      }
      walk(c.children, depth + 1);
    }
  };
  walk(detail?.children, 0);
  const scan = detail?.scan ? String(detail.scan) : null;
  return {
    node, name: String(entry.name), health: String(detail?.state ?? entry.health ?? "UNKNOWN"),
    size: Number(entry.size) || 0, alloc: Number(entry.alloc) || 0, free: Number(entry.free) || 0, frag: typeof entry.frag === "number" ? entry.frag : null,
    scan, status: detail?.status ? String(detail.status) : null, action: detail?.action ? String(detail.action) : null,
    errors: detail?.errors ? String(detail.errors) : null,
    activity: zfsActivity(scan), devices, problems,
  };
}

/** Alerts for the ZFS pools of one Proxmox. Percentages go in the title (anonymous viewers see titles), device names in the detail. */
export function zfsAlerts(pools: ZfsPool[]): AlertCondition[] {
  const out: AlertCondition[] = [];
  for (const p of pools) {
    const id = `${p.node}:${p.name}`;
    const where = `ZFS pool ${p.name} on ${p.node}`;
    const detail = [...p.problems, p.status, p.action ? `What to do: ${p.action}` : null].filter(Boolean).join(". ") || undefined;
    const resilver = p.activity?.kind === "resilver";
    const progress = p.activity ? `${p.activity.percent !== null ? `, ${p.activity.percent}% done` : ""}${p.activity.eta ? `, ${p.activity.eta} to go` : ""}` : "";
    if (/^(FAULTED|UNAVAIL|SUSPENDED|REMOVED)$/.test(p.health)) out.push({ key: `zfs:${id}`, severity: "critical", title: `${where} is ${p.health}`, detail });
    else if (p.health === "DEGRADED") out.push({ key: `zfs:${id}`, severity: resilver ? "warning" : "critical", title: resilver ? `${where} is degraded and resilvering${progress}` : `${where} is DEGRADED`, detail: [resilver ? "It has less redundancy until the resilver finishes" : "It is running without full redundancy: replace the failed disk", detail].filter(Boolean).join(". ") });
    else if (resilver) out.push({ key: `zfs:${id}`, severity: "warning", title: `${where} is resilvering${progress}`, detail });
    else if (p.health !== "ONLINE" && p.health !== "UNKNOWN") out.push({ key: `zfs:${id}`, severity: "warning", title: `${where} is ${p.health}`, detail });
    else if (p.problems.length) out.push({ key: `zfs:${id}`, severity: "warning", title: `${where} has disks with errors`, detail });
    if (p.errors && !/no known data errors/i.test(p.errors)) out.push({ key: `zfs-data:${id}`, severity: "critical", title: `${where} has data errors`, detail: `${p.errors}. Run "zpool status -v ${p.name}" on the host to see which files are affected` });
  }
  return out;
}

/** The few numbers worth showing from a disk's SMART report, for SAS (plain text) and SATA (attribute table) disks alike. */
export interface SmartSummary {
  powerOnHours: number | null; tempC: number | null;
  /** sectors replaced with spares */
  defects: number | null;
  /** sectors waiting to be replaced, and reads it could not recover (SATA disks only: Proxmox's report on a SAS disk has neither) */
  pending: number | null; uncorrected: number | null;
  writtenTB: number | null;
}
export function parseSmart(r: Record<string, any> | null | undefined): SmartSummary | null {
  if (!r) return null;
  const out: SmartSummary = { powerOnHours: null, tempC: null, defects: null, pending: null, uncorrected: null, writtenTB: null };
  if (typeof r.text === "string" && r.text) {
    const t = r.text as string;
    const m = (re: RegExp) => { const x = re.exec(t); return x ? Number(x[1]) : null; };
    out.powerOnHours = m(/power on time,\s*hours:minutes\s+(\d+):/i) ?? m(/Power_On_Hours\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(\d+)/);
    out.tempC = m(/Current Drive Temperature:\s+(\d+)/i) ?? m(/Temperature:\s+(\d+) Celsius/i);
    out.defects = m(/grown defect list:\s+(\d+)/i);
    return out;
  }
  const attrs = (Array.isArray(r.attributes) ? r.attributes : []) as { id?: number | string; name?: string; raw?: string | number }[];
  if (!attrs.length) return null;
  const raw = (id: number) => { const a = attrs.find((x) => Number(x.id) === id); if (!a) return null; const v = parseInt(String(a.raw ?? "").trim(), 10); return Number.isFinite(v) ? v : null; };
  out.powerOnHours = raw(9);
  out.tempC = raw(194) ?? raw(190);
  // kept apart: a sector that is waiting to be replaced (197) usually shows up as unreadable (198) as well
  out.defects = raw(5);
  out.pending = raw(197);
  out.uncorrected = raw(187) ?? raw(198);
  // Total_LBAs_Written counts 512-byte sectors on most drives; some count gigabytes, which would come out far too small to be real
  const lba = attrs.find((x) => Number(x.id) === 241 && /LBAs_Written/i.test(String(x.name ?? "")));
  const sectors = lba ? parseInt(String(lba.raw ?? ""), 10) : NaN;
  out.writtenTB = Number.isFinite(sectors) && sectors > 1e7 ? Math.round((sectors * 512) / 1e12 * 10) / 10 : null;
  return out;
}

/** The addresses a guest reports, without loopback and link-local ones. Works for the QEMU agent's and for a container's list. */
export function guestAddresses(list: unknown): string[] {
  const out: string[] = [];
  for (const i of (Array.isArray(list) ? list : []) as Record<string, any>[]) {
    if (/^(lo|Loopback)/i.test(String(i.name ?? ""))) continue;
    for (const a of (Array.isArray(i["ip-addresses"]) ? i["ip-addresses"] : []) as Record<string, any>[]) {
      const ip = String(a["ip-address"] ?? "");
      if (!ip || /^(127\.|169\.254\.|::1$|fe80:)/i.test(ip)) continue;
      const v6 = /ipv6|inet6/.test(String(a["ip-address-type"] ?? "")) || ip.includes(":");
      if (!out.includes(ip)) out[v6 ? "push" : "unshift"](ip);
    }
  }
  // IPv4 first; at most a handful
  return [...out.filter((x) => !x.includes(":")), ...out.filter((x) => x.includes(":"))].slice(0, 6);
}

/** How full each filesystem inside a VM is, from the QEMU agent (only the ones that report a size). */
export function guestFilesystems(list: unknown): { mount: string; type: string | null; used: number; total: number }[] {
  const seenNames = new Set<string>();
  const out: { mount: string; type: string | null; used: number; total: number }[] = [];
  for (const f of (Array.isArray(list) ? list : []) as Record<string, any>[]) {
    const total = Number(f["total-bytes"]), used = Number(f["used-bytes"]);
    if (!(total > 0) || !Number.isFinite(used)) continue;
    const mount = String(f.mountpoint ?? f.name ?? "");
    // snap images, the EFI partition and a mounted CD or ISO are always "full"
    if (/^\/(snap|boot\/efi)|^System Reserved$/i.test(mount) || /^(CDFS|UDF|iso9660|squashfs)$/i.test(String(f.type ?? ""))) continue;
    const key = `${f.name ?? mount}`;
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    out.push({ mount, type: f.type ? String(f.type) : null, used, total });
  }
  return out.sort((a, b) => b.total - a.total).slice(0, 8);
}

const kernelParts = (v: string) => v.replace(/-pve$/, "").split(/[.-]/).map((x) => parseInt(x, 10) || 0);
export function newerKernel(a: string, b: string): boolean {
  const x = kernelParts(a), y = kernelParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
/** The kernel running now against the newest one installed: when they differ, the node needs a restart to use it. */
export function kernelState(running: string | null, versions: Record<string, any>[] | null): { running: string; installed: string; rebootNeeded: boolean } | null {
  if (!running || !versions) return null;
  const cur = running.replace(/-pve$/, "");
  let newest = cur;
  for (const p of versions) {
    const m = /^(?:proxmox|pve)-kernel-(\d+\.\d+\.\d+-\d+)-pve(?:-signed)?$/.exec(String(p.Package ?? ""));
    if (m && /installed/i.test(String(p.CurrentState ?? "Installed")) && newerKernel(m[1], newest)) newest = m[1];
  }
  return { running: cur, installed: newest, rebootNeeded: newest !== cur };
}

const GuestTarget = z.object({
  node: z.string(),
  type: z.enum(["qemu", "lxc"]),
  vmid: z.number().int(),
});

/** `clock`: one that slept gets its clock set right as well */
const StartInput = GuestTarget.extend({ clock: z.boolean().optional() });
const SnapshotInput = GuestTarget.extend({
  name: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/, "Use letters, digits, - and _, starting with a letter (max 40)").optional(),
  description: z.string().max(200).optional(),
});

const BackupInput = GuestTarget.extend({
  storage: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  mode: z.enum(["snapshot", "suspend", "stop"]).default("snapshot"),
  note: z.string().max(200).optional(),
});

const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");

export default defineModule<Config>({
  id: "proxmox",
  name: "Proxmox VE",
  description: "Nodes, VMs and containers via the Proxmox REST API",
  fields: [
    { key: "host", label: "Host URL", type: "text", required: true, placeholder: "https://pve.local:8006" },
    { key: "tokenId", label: "API token ID", type: "text", required: true, placeholder: "user@pam!tokenname", help: "The role PVEAuditor is enough to look. The buttons and the time limits for VMs need a higher role; when you set a time limit, Lumina shows what is missing and the commands that add it." },
    { key: "tokenSecret", label: "API token secret", type: "password", required: true },
    { key: "verifyTls", label: "Verify TLS certificate", type: "boolean", default: false, help: "Leave off for self-signed certificates — and pin the certificate below instead" },
    { key: "backupMaxAgeDays", label: "Warn when a guest's last backup is older than (days)", type: "number", default: 8, help: "0 turns the backup-age warning off. A weekly job needs at least 8." },
    { key: "backupExclude", label: "Guests that don't need backups (IDs)", type: "text", placeholder: "109, 111", help: "Comma-separated VM/CT IDs to leave out of the backup warnings (too old, none found, in no job)" },
    { key: "fingerprint", label: "Certificate fingerprint (optional)", type: "text", help: "SHA-256 fingerprint. When set, Lumina only talks to a device presenting exactly this certificate, even if it is self-signed. Use Detect to read it from the device." },
  ],
  configSchema: ConfigSchema,
  pollIntervalMs: 10_000,
  minPollIntervalMs: 5_000,
  multiInstance: true,

  async create(config: Config, ctx) {
    const pve = client(config);
    let healthy = false;

    // Slow-changing data (disks, network config) is cached so the 10s poll stays light.
    const cache = new Map<string, { at: number; value: unknown }>();
    async function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
      const hit = cache.get(key);
      if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
      const value = await load();
      cache.set(key, { at: Date.now(), value });
      return value;
    }

    const lastZfs = new Map<string, ZfsPool[]>();

    /** each disk's bad sectors over time, by serial number: a count that grows is the real warning sign */
    const diskHistory = countHistory(ctx.memory);
    const history = backupHistory(pve.get);
    const noJobMem: NoJobMemory = ctx.memory?.get<NoJobMemory>("no-backup-job") ?? { n: 0, seen: {} };

    // Details that need one request per guest (addresses, filesystems, snapshots) are fetched in the background, a few at a
    // time, so the regular poll stays quick; each poll shows what is known so far.
    interface GuestDetail { ips: string[] | null; fs: ReturnType<typeof guestFilesystems> | null; snaps: { name: string; time: number | null; description: string | null }[] | null; ipsAt: number; fsAt: number; snapsAt: number; cfg: GuestSetup | null; cfgAt: number }
    const details = new Map<string, GuestDetail>();
    let detailRun: Promise<void> | null = null;
    function refreshDetails(list: PveResource[]) {
      if (detailRun) return;
      const now = Date.now();
      const jobs: (() => Promise<void>)[] = [];
      const alive = new Set<string>();
      for (const g of list) {
        if (g.template === 1 || !g.node || typeof g.vmid !== "number") continue;
        const k = `${g.node}/${g.vmid}`;
        alive.add(k);
        let e = details.get(k);
        if (!e) { e = { ips: null, fs: null, snaps: null, ipsAt: 0, fsAt: 0, snapsAt: 0, cfg: null, cfgAt: 0 }; details.set(k, e); }
        const d = e;
        const base = `/nodes/${g.node}/${g.type}/${g.vmid}`;
        if (now - d.snapsAt > 600_000) jobs.push(async () => {
          d.snapsAt = Date.now();
          try {
            const list = await pve.get<Record<string, unknown>[]>(`${base}/snapshot`);
            d.snaps = list.filter((x) => x.name !== "current").map((x) => ({ name: String(x.name), time: typeof x.snaptime === "number" ? x.snaptime : null, description: x.description ? String(x.description).trim().slice(0, 200) || null : null }));
          } catch { d.snapsAt = Date.now() + 1_200_000; }
        });
        // how it is set up hardly ever changes
        if (now - d.cfgAt > 3_600_000) jobs.push(async () => {
          d.cfgAt = Date.now();
          try { d.cfg = guestSetup(g.type, await pve.get<Record<string, unknown>>(`${base}/config`)); } catch { d.cfg = null; d.cfgAt = Date.now() + 18_000_000; /* not allowed to see it: ask again in six hours */ }
        });
        if (g.status !== "running") { d.ips = null; d.fs = null; continue; }
        if (now - d.ipsAt > 300_000) jobs.push(async () => {
          d.ipsAt = Date.now();
          try {
            d.ips = g.type === "qemu"
              ? guestAddresses((await pve.get<{ result?: unknown }>(`${base}/agent/network-get-interfaces`)).result)
              : guestAddresses(await pve.get<unknown>(`${base}/interfaces`));
          } catch { d.ips = null; d.ipsAt = Date.now() + 1_500_000; /* no guest agent: ask again in half an hour */ }
        });
        if (g.type === "qemu" && now - d.fsAt > 600_000) jobs.push(async () => {
          d.fsAt = Date.now();
          try { d.fs = guestFilesystems((await pve.get<{ result?: unknown }>(`${base}/agent/get-fsinfo`)).result); } catch { d.fs = null; d.fsAt = Date.now() + 1_200_000; }
        });
      }
      for (const k of details.keys()) if (!alive.has(k)) details.delete(k);
      if (!jobs.length) return;
      let next = 0;
      detailRun = Promise.all([0, 1, 2].map(async () => { while (next < jobs.length) await jobs[next++]().catch(() => undefined); }))
        .then(() => undefined)
        .finally(() => { detailRun = null; });
    }

    // SMART details, read in the background one disk at a time and only every half hour: they change slowly, and on SAS disks
    // each read takes a second or two
    const smartSeen = new Map<string, { at: number; value: SmartSummary | null }>();
    let smartRun: Promise<void> | null = null;
    const diskId = (node: string, d: PveDisk) => (d.serial && d.serial !== "unknown" ? d.serial : `${node}:${d.devpath}`);
    function refreshSmart(node: string, disks: PveDisk[]) {
      if (smartRun) return;
      const due = disks.slice(0, 32).filter((d) => Date.now() - (smartSeen.get(`${node}:${d.devpath}`)?.at ?? 0) > 1_800_000);
      if (!due.length) return;
      smartRun = (async () => {
        for (const d of due) {
          const k = `${node}:${d.devpath}`;
          try {
            const value = parseSmart(await pve.get<Record<string, unknown>>(`/nodes/${node}/disks/smart?disk=${encodeURIComponent(d.devpath)}`));
            smartSeen.set(k, { at: Date.now(), value });
            if (value) diskHistory.record(diskId(node, d), { defects: value.defects, pending: value.pending, uncorrected: value.uncorrected });
          }
          catch { smartSeen.set(k, { at: Date.now(), value: smartSeen.get(k)?.value ?? null }); }
        }
      })().finally(() => { smartRun = null; });
    }

    // Disk and network rates per guest, from the counters Proxmox keeps, measured over at least a minute
    const ioPrev = new Map<string, { t: number; r: number; w: number; i: number; o: number }>();
    const ioRate = new Map<string, { diskRead: number; diskWrite: number; netIn: number; netOut: number }>();

    // Which guests are off, since when, and whether anybody meant it (see guests.ts). Kept across restarts.
    let guestBook = ctx.memory?.get<GuestBook>("guests") ?? null;
    /** guests Lumina itself was asked to stop or reboot just now: that is not "it stopped by itself" */
    const meant = new Map<number, number>();
    // writing a lot of memory to a slow storage can take an hour or more
    const { control, clocks } = guestControl(pve, config.tokenId, {
      news: { expect: (vmid) => { meant.set(vmid, Date.now() + 2 * 3600_000); }, forget: (vmid) => { meant.delete(vmid); } },
      fresh: () => { cache.delete("perms"); },
      slept: (vmid) => guestBook?.[vmid]?.asleep ?? guestBook?.[vmid]?.woke?.[0] ?? null,
      memory: ctx.memory,
      note: (vmid, what) => { ctx.log.info(what); ctx.note?.("guest-clock", String(vmid), what); },
      warn: (what) => ctx.log.warn(what),
    });
    /** backup jobs that failed only because some of their guests are suspended, by task: a finished job never changes */
    const asleepJobs = new Map<string, boolean>();

    return {
      guests: control,
      async poll() {
        const warnings: string[] = [];
        // A missing permission on one endpoint must not blank the whole card.
        const safe = async <T>(label: string, p: Promise<T>, fallback: T): Promise<T> => {
          try {
            return await p;
          } catch (err) {
            warnings.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
            return fallback;
          }
        };

        // A host that is busy stopping or starting a guest can answer slowly for a moment. One slow answer must not make the
        // whole Proxmox look offline, so the first request is tried twice.
        const nodes = await pve.nodes().catch(async (err) => {
          if (!/timed out|ECONNRESET|socket hang up|EPIPE/i.test(err instanceof Error ? err.message : String(err))) throw err;
          await new Promise((r) => setTimeout(r, 1500));
          return pve.nodes();
        });
        healthy = true;

        const [listed, tasks, clusterStatus, clusterLog, backupJobs, ha] = await Promise.all([
          safe<PveResource[] | null>("resources", pve.get<PveResource[]>("/cluster/resources"), null),
          safe("tasks", pve.get<PveTask[]>("/cluster/tasks"), []),
          safe("cluster status", pve.get<Record<string, unknown>[]>("/cluster/status"), []),
          safe("cluster log", pve.get<PveLogEntry[]>("/cluster/log?max=40"), []),
          safe<Record<string, unknown>[] | null>("backup jobs", pve.get<Record<string, unknown>[]>("/cluster/backup"), null),
          safe("HA", pve.get<Record<string, unknown>[]>("/cluster/ha/status/current"), []),
        ]);

        // Without the list nothing is known about guests and storage this time; that is not the same as "there are none".
        const resources = listed ?? [];

        const perNode = await Promise.all(
          nodes
            .filter((n) => n.status === "online")
            .map(async (n) => {
              const quiet = <T,>(p: Promise<T>) => p.catch(() => null);
              const [rrd, updates, versions, certs, subscription] = await Promise.all([
                quiet(cached(`rrd:${n.node}`, 60_000, () => pve.get<Record<string, number | null>[]>(`/nodes/${n.node}/rrddata?timeframe=hour`))),
                // these need the token to see the node's packages; without that permission they are simply not shown
                quiet(cached(`apt:${n.node}`, 3_600_000, () => pve.get<Record<string, unknown>[]>(`/nodes/${n.node}/apt/update`))),
                quiet(cached(`aptv:${n.node}`, 3_600_000, () => pve.get<Record<string, unknown>[]>(`/nodes/${n.node}/apt/versions`))),
                quiet(cached(`cert:${n.node}`, 21_600_000, () => pve.get<Record<string, unknown>[]>(`/nodes/${n.node}/certificates/info`))),
                quiet(cached(`sub:${n.node}`, 21_600_000, () => pve.get<Record<string, unknown>>(`/nodes/${n.node}/subscription`))),
              ]);
              const [status, network, disks, zfs] = await Promise.all([
                safe(`${n.node} status`, pve.get<PveNodeStatus>(`/nodes/${n.node}/status`), {} as PveNodeStatus),
                safe(`${n.node} network`, cached(`net:${n.node}`, 60_000, () => pve.get<PveIface[]>(`/nodes/${n.node}/network`)), []),
                safe<PveDisk[] | null>(`${n.node} disks`, cached(`disks:${n.node}`, 300_000, () => pve.get<PveDisk[]>(`/nodes/${n.node}/disks/list`)), null),
                // A host without ZFS, or a token that may not read it, simply has no pools to show; the last good answer is kept
                // when one request fails, so a busy host does not make the pools flicker away.
                cached(`zfs:${n.node}`, 60_000, async () => {
                  const list = await pve.get<Record<string, unknown>[]>(`/nodes/${n.node}/disks/zfs`);
                  const pools: ZfsPool[] = [];
                  for (const e of (list ?? []).slice(0, 24)) {
                    const detail = await pve.get<Record<string, unknown>>(`/nodes/${n.node}/disks/zfs/${encodeURIComponent(String(e.name))}`).catch(() => null);
                    // A pool whose detail could not be read keeps its last known detail; without one, this node is "not known" this time
                    // (an error here sends it to the last good answer below), so no resilver or data-error alert is closed by mistake.
                    const before = lastZfs.get(n.node)?.find((x) => x.name === String(e.name));
                    if (!detail && !before) throw new Error(`pool ${String(e.name)}: no detail`);
                    pools.push(detail ? parseZfsPool(n.node, e, detail) : { ...before!, health: String(e.health ?? before!.health), size: Number(e.size) || before!.size, alloc: Number(e.alloc) || before!.alloc, free: Number(e.free) || before!.free });
                  }
                  lastZfs.set(n.node, pools);
                  return pools;
                }).catch(() => lastZfs.get(n.node) ?? null),
              ]);
              refreshSmart(n.node, disks ?? []);
              return { node: n.node, status, network, disks: disks ?? [], disksOk: disks !== null, zfs, rrd, updates, versions, certs, subscription };
            }),
        );

        const guests = resources.filter((r) => r.type === "qemu" || r.type === "lxc");
        // Proxmox renews who is running only every ten seconds or so, but knows at once that a VM was suspended: that one is off.
        for (const g of guests) if (g.lock === "suspended" && g.status === "running") Object.assign(g, { status: "stopped", uptime: 0, cpu: 0, mem: 0 });
        // it may also still say "paused" of one that Lumina paused for an instant, to set its clock
        for (const g of guests) if (g.status === "paused" && clocks.justPaused(g.vmid as number)) g.status = "running";
        refreshDetails(guests);
        // Proxmox does not back up a suspended VM, and calls the whole job failed for it. The log says whether that was all.
        const lately = tasks.filter((t) => t.type === "vzdump" && t.endtime && t.endtime > Date.now() / 1000 - 86400 && t.status !== "OK" && !t.status?.startsWith("WARNINGS"));
        for (const t of lately.filter((x) => !asleepJobs.has(x.upid)).slice(0, 5)) {
          const log = await pve.get<{ t?: string }[]>(`/nodes/${encodeURIComponent(t.node)}/tasks/${encodeURIComponent(t.upid)}/log?limit=50000`).catch(() => null);
          asleepJobs.set(t.upid, log ? onlyAsleep(failedGuests(log.map((l) => String(l.t ?? "")))) : false);
        }
        for (const u of asleepJobs.keys()) if (!lately.some((t) => t.upid === u)) asleepJobs.delete(u);
        const nowMs = Date.now();
        if (listed) {
          for (const [vmid, at] of meant) if (nowMs - at > 15 * 60_000) meant.delete(vmid);
          const t = trackGuests(guestBook, guests, tasks, new Set(meant.keys()), Math.floor(nowMs / 1000), Object.fromEntries(nodes.filter((n) => typeof n.uptime === "number" && n.uptime > 0).map((n) => [n.node, n.uptime as number])));
          guestBook = t.book;
          if (t.changed) ctx.memory?.set("guests", guestBook);
          // it sleeps, as it was meant to: from now on a stop is news again
          for (const g of guests) if (g.lock === "suspended") meant.delete(g.vmid as number);
          clocks.work();
        }
        // who could set the clock of a VM that slept: Proxmox itself, or Lumina where its account may
        const ways = new Map(perNode.map((n) => [n.node, clockWay(n.status.pveversion?.split("/")[1], n.versions)]));
        const mayClock = (all: Record<string, Record<string, number>>, g: PveResource) => { const w = ways.get(String(g.node)); return w ? w.sets || has(all, `/vms/${g.vmid}`, w.right) : null; };
        for (const g of guests) {
          const k = `${g.node}/${g.vmid}`;
          if (g.status !== "running" || typeof g.diskread !== "number") { ioPrev.delete(k); ioRate.delete(k); continue; }
          const cur = { t: nowMs, r: g.diskread ?? 0, w: g.diskwrite ?? 0, i: g.netin ?? 0, o: g.netout ?? 0 };
          const p = ioPrev.get(k);
          if (!p) { ioPrev.set(k, cur); continue; }
          const dt = (nowMs - p.t) / 1000;
          if (dt < 60) continue;
          const rate = (a: number, b: number) => (a >= b ? (a - b) / dt : null);
          const r = rate(cur.r, p.r), w = rate(cur.w, p.w), i = rate(cur.i, p.i), o = rate(cur.o, p.o);
          if (r === null || w === null || i === null || o === null) ioRate.delete(k); // counters restarted with the guest
          else ioRate.set(k, { diskRead: r, diskWrite: w, netIn: i, netOut: o });
          ioPrev.set(k, cur);
        }

        // How old is each guest's newest backup? Read from the backup-capable storages, cached because backups change slowly.
        const excluded = new Set((config.backupExclude ?? "").split(/[,\s]+/).filter(Boolean).map(Number));
        const backupStores: { node: string; storage: string }[] = [];
        for (const r of resources) {
          if (r.type !== "storage" || r.status !== "available" || !r.storage || !r.node || !r.content?.split(",").includes("backup")) continue;
          // A shared storage shows up once per node but holds the same backups, so read it only once.
          if (r.shared === 1 && backupStores.some((x) => x.storage === r.storage)) continue;
          backupStores.push({ node: r.node, storage: r.storage });
        }
        const byVmid = new Map<number, { last: number; count: number; size: number }>();
        let backupListOk = backupStores.length > 0;
        for (const { node, storage } of backupStores) {
          try {
            const items = await cached(`bk:${node}/${storage}`, 600_000, () => pve.get<{ vmid?: number; ctime?: number; size?: number }[]>(`/nodes/${node}/storage/${storage}/content?content=backup`));
            for (const it of items) {
              if (typeof it.vmid !== "number" || typeof it.ctime !== "number") continue;
              const cur = byVmid.get(it.vmid) ?? { last: 0, count: 0, size: 0 };
              cur.last = Math.max(cur.last, it.ctime);
              cur.count += 1;
              cur.size += it.size ?? 0;
              byVmid.set(it.vmid, cur);
            }
          } catch (err) {
            backupListOk = false;
            warnings.push(`backups on ${storage}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        // The list above silently leaves out files this token may not read. Where that is the case, the job history answers instead.
        const perms = await cached("perms", 600_000, () => pve.get<Record<string, Record<string, number>>>("/access/permissions").then((p) => (p && Object.keys(p).length ? p : null)).catch(() => null));
        const seesFiles = (vmid: number) => (perms ? backupStores.every((b) => seesBackupFiles(perms, b.storage, vmid)) : byVmid.size > 0);
        const historyDays = Math.max(60, Math.ceil(config.backupMaxAgeDays) + 1);
        const ran = new Map<number, number>();
        let historyOk = false;
        if (guests.some((g) => !g.template && !seesFiles(g.vmid as number))) {
          historyOk = nodes.length > 0;
          for (const n of nodes) {
            // a node that is offline, or whose history is not readable, may hold the newest backup of any guest
            if (n.status !== "online" || (perms && !seesJobHistory(perms, n.node))) { historyOk = false; continue; }
            const seen = await cached(`bkh:${n.node}`, 600_000, () => history.read(n.node, Date.now() / 1000 - historyDays * 86400)).catch(() => null);
            if (!seen) { historyOk = false; continue; }
            for (const [vmid, t] of seen) ran.set(vmid, Math.max(t, ran.get(vmid) ?? 0));
          }
          // without knowing the permissions, an empty history may only mean "you may not see it"
          if (!perms && !ran.size) historyOk = false;
        }
        const newest = (vmid: number) => {
          const file = byVmid.get(vmid)?.last ?? 0, run = seesFiles(vmid) ? 0 : (ran.get(vmid) ?? 0);
          const sure = seesFiles(vmid) || historyOk;
          return { at: Math.max(file, run) || null, from: !sure ? null : seesFiles(vmid) || file > run ? ("files" as const) : ("history" as const) };
        };
        const jobs = (backupJobs ?? []).filter((j) => j.enabled === undefined || Boolean(j.enabled));
        const covered = (g: PveResource) =>
          jobs.some((j) => {
            if (j.node && j.node !== g.node) return false;
            const ids = String(j.vmid ?? "").split(",").map((x) => x.trim());
            const skip = String(j.exclude ?? "").split(",").map((x) => x.trim());
            if (j.all) return !skip.includes(String(g.vmid));
            return ids.includes(String(g.vmid)) || (!!j.pool && j.pool === g.pool);
          });

        // guests in use that no job includes and that have no backup from elsewhere either
        let noJob: NoJob | null = null;
        const left = !backupJobs ? [] : guests.filter((g) => g.template !== 1 && typeof g.vmid === "number" && !excluded.has(g.vmid) && !covered(g) && !newest(g.vmid).at);
        if (backupJobs && guests.length && left.every((g) => newest(g.vmid as number).from)) {
          const { inUse, changed } = updateNoJob(noJobMem, left.map((g) => ({ vmid: g.vmid as number, running: g.status === "running" })), Date.now());
          if (changed) ctx.memory?.set("no-backup-job", noJobMem);
          noJob = { guests: left.filter((g) => inUse.has(g.vmid as number)).sort((a, b) => (a.vmid as number) - (b.vmid as number)).map((g) => ({ vmid: g.vmid as number, name: String(g.name ?? g.vmid), type: g.type })), anyJob: jobs.length > 0, rev: String(noJobMem.n) };
        }

        return {
          /** the token may even change permissions: far more than Lumina needs (null: not known) */
          tokenIsAdmin: perms ? perms["/"]?.["Permissions.Modify"] !== undefined : null,
          backupPolicy: { maxAgeDays: config.backupMaxAgeDays, listOk: backupListOk, historyDays },
          noBackupJob: noJob,
          nodes: nodes.map((n) => {
            const pn = perNode.find((p) => p.node === n.node);
            const s = pn?.status;
            const last = (pn?.rrd ?? []).filter((r) => typeof r?.arcsize === "number").pop() ?? null;
            const certList = (pn?.certs ?? []) as Record<string, unknown>[];
            const cert = certList.find((c) => c.filename === "pveproxy-ssl.pem") ?? certList.find((c) => c.filename === "pve-ssl.pem") ?? null;
            const upd = pn?.updates ?? null;
            return {
              ...n,
              details: s && {
                /** ZFS's read cache: counted as used memory, but handed back when programs need it */
                arc: typeof last?.arcsize === "number" ? Math.round(last.arcsize) : null,
                memAvailable: s.memory?.available ?? null,
                ioWait: typeof s.wait === "number" ? s.wait : null,
                ksmShared: s.ksm?.shared ?? null,
                /** share of time something had to wait for CPU, disks or memory (Linux pressure stall), last minute or so */
                pressure: last && typeof last.pressurecpusome === "number" ? { cpu: last.pressurecpusome, io: Number(last.pressureiosome ?? 0), mem: Number(last.pressurememorysome ?? 0) } : null,
                updates: upd ? { count: upd.length, list: upd.slice(0, 80).map((u) => ({ pkg: String(u.Package ?? ""), from: u.OldVersion ? String(u.OldVersion) : null, to: String(u.Version ?? ""), origin: u.Origin ? String(u.Origin) : null })) } : null,
                kernelState: kernelState(s["current-kernel"]?.release ?? null, (pn?.versions ?? null) as Record<string, any>[] | null),
                certExpires: typeof cert?.notafter === "number" ? cert.notafter : null,
                certName: cert ? String(cert.filename) : null,
                subscription: pn?.subscription ? String(pn.subscription.status ?? "") || null : null,
                version: s.pveversion?.replace(/^pve-manager\//, "").split("/")[0] ?? null,
                kernel: s.kversion ?? null,
                cpuModel: s.cpuinfo?.model ?? null,
                cpus: s.cpuinfo?.cpus ?? null,
                sockets: s.cpuinfo?.sockets ?? null,
                loadavg: s.loadavg?.map(Number) ?? null,
                swap: s.swap ?? null,
                rootfs: s.rootfs ?? null,
                bootMode: s["boot-info"]?.mode ?? null,
              },
            };
          }),
          guests: guests.map((g) => ({
            vmid: g.vmid,
            name: g.name,
            type: g.type,
            status: g.status,
            node: g.node,
            cpu: g.cpu,
            maxcpu: g.maxcpu ?? null,
            consoleUrl: g.template === 1 ? null : `${config.host.replace(/\/+$/, "")}/?${new URLSearchParams({ console: g.type === "qemu" ? "kvm" : "lxc", novnc: "1", vmid: String(g.vmid), vmname: String(g.name ?? ""), node: String(g.node) })}`,
            mem: g.mem,
            maxmem: g.maxmem,
            maxdisk: g.maxdisk ?? 0,
            /** bytes used on the guest's disks: containers report it; for a VM it comes from its guest agent, when it has one */
            disk: g.type === "lxc" ? (g.status === "running" ? (g.disk ?? null) : null) : (() => { const f = details.get(`${g.node}/${g.vmid}`)?.fs; return f && f.length ? f.reduce((a, x) => a + x.used, 0) : null; })(),
            /** the size of the disks the guest agent reports on (a VM can have more than its boot disk) */
            diskTotal: g.type === "lxc" ? null : (() => { const f = details.get(`${g.node}/${g.vmid}`)?.fs; return f && f.length ? f.reduce((a, x) => a + x.total, 0) : null; })(),
            memhost: g.type === "qemu" && g.memhost ? g.memhost : null,
            rates: ioRate.get(`${g.node}/${g.vmid}`) ?? null,
            ips: details.get(`${g.node}/${g.vmid}`)?.ips ?? null,
            fs: details.get(`${g.node}/${g.vmid}`)?.fs ?? null,
            snapshots: details.get(`${g.node}/${g.vmid}`)?.snaps ?? null,
            setup: details.get(`${g.node}/${g.vmid}`)?.cfg ?? null,
            /** its memory is on disk: it is off, and carries on where it was when it is started */
            suspended: g.lock === "suspended",
            /** what the token may do with this VM, for its time limit (null: not known) */
            may: g.type === "qemu" && perms ? { suspend: NEED.suspend.every((p) => has(perms, `/vms/${g.vmid}`, p)), remove: NEED.remove.every((p) => has(perms, `/vms/${g.vmid}`, p)), clock: mayClock(perms, g) } : null,
            /** (a VM) seconds: when it was first seen to carry on from its saved memory; null: it was started afresh */
            woke: g.type === "qemu" && g.status === "running" ? (guestBook?.[g.vmid as number]?.woke?.[1] ?? null) : undefined,
            /** what came of its clock after that */
            clock: g.type === "qemu" && (g.status === "running" || g.status === "paused") ? clocks.of(g.vmid as number) : undefined,
            uptime: g.uptime ?? 0,
            /** seconds: since when it is off (0: since before Lumina first looked); null while it runs */
            offSince: guestBook?.[g.vmid as number]?.off ?? null,
            /** it was running and went off without Lumina having been asked for it; `offBy`: who did it, when Proxmox knows */
            offSeen: guestBook?.[g.vmid as number]?.seen === 1,
            offBy: guestBook?.[g.vmid as number]?.by ?? null,
            /** it did not come back after its host was restarted */
            offBoot: guestBook?.[g.vmid as number]?.boot === 1 && guestBook?.[g.vmid as number]?.off !== null,
            netin: g.netin ?? 0,
            netout: g.netout ?? 0,
            template: g.template === 1,
            tags: g.tags ? g.tags.split(/[;,]/).filter(Boolean) : [],
            pool: g.pool ?? null,
            ha: g.hastate ?? null,
            lastBackup: newest(g.vmid as number).at,
            /** how it is known: from the backup files, from Proxmox's job history, or (null) not at all */
            backupKnown: newest(g.vmid as number).from,
            backupCount: byVmid.get(g.vmid as number)?.count ?? 0,
            backupBytes: byVmid.get(g.vmid as number)?.size ?? 0,
            backupCovered: covered(g),
            backupExcluded: excluded.has(g.vmid as number),
          })),
          storage: resources
            .filter((r) => r.type === "storage")
            .map((s) => ({
              id: s.id,
              name: s.storage,
              node: s.node,
              kind: s.plugintype,
              content: s.content ? s.content.split(",") : [],
              shared: s.shared === 1,
              status: s.status,
              used: s.disk ?? 0,
              total: s.maxdisk ?? 0,
            }))
            // Proxmox lists them in a different order every time; the rows must not trade places while someone reads them
            .sort((a, b) => String(a.node).localeCompare(String(b.node)) || String(a.name).localeCompare(String(b.name))),
          pools: resources.filter((r) => r.type === "pool").map((p) => ({ id: p.poolid ?? p.id, comment: p.comment ?? "" })),
          disks: perNode.flatMap((p) =>
            p.disks.map((d) => ({
              node: p.node,
              dev: d.devpath,
              model: d.model ?? null,
              serial: d.serial ?? null,
              wwn: d.wwn ?? null,
              sizeBytes: d.size,
              kind: d.type ?? null,
              health: d.health ?? null,
              wearout: d.wearout === undefined || d.wearout === "N/A" ? null : Number(d.wearout),
              usedBy: d.used ?? null,
              rpm: d.rpm ?? null,
              smart: smartSeen.get(`${p.node}:${d.devpath}`)?.value ?? null,
              smartTrend: diskHistory.trend(diskId(p.node, d)),
            })),
          ),
          network: perNode.flatMap((p) =>
            p.network
              .filter((i) => i.type !== "unknown")
              .map((i) => ({
                node: p.node,
                iface: i.iface,
                kind: i.type,
                active: i.active === 1,
                address: i.cidr ?? i.address ?? null,
                gateway: i.gateway ?? null,
                ports: i.bridge_ports ?? i.slaves ?? null,
                comment: i.comments?.trim() || null,
              })),
          ),
          tasks: tasks
            .sort((a, b) => b.starttime - a.starttime)
            .slice(0, 30)
            .map((t) => ({
              node: t.node,
              user: t.user,
              type: t.type,
              id: t.id ?? null,
              status: t.endtime ? (t.status ?? "") : "running",
              start: t.starttime,
              end: t.endtime ?? null,
              /** (a failed backup job) the only guests it could not back up are suspended */
              ...(asleepJobs.get(t.upid) ? { asleep: true } : {}),
            })),
          log: clusterLog
            .sort((a, b) => b.time - a.time)
            .slice(0, 40)
            .map((l) => ({ time: l.time, node: l.node, user: l.user, tag: l.tag, msg: l.msg })),
          backups: (backupJobs ?? []).map((j) => ({
            id: String(j.id ?? ""),
            enabled: j.enabled === undefined ? true : Boolean(j.enabled),
            schedule: String(j.schedule ?? j["repeat-missed"] ?? ""),
            storage: j.storage ? String(j.storage) : null,
            mode: j.mode ? String(j.mode) : null,
            target: j.all ? "all guests" : j.pool ? `pool ${j.pool}` : j.vmid ? `guests ${j.vmid}` : "",
            comment: j.comment ? String(j.comment) : null,
          })),
          // null when no node could be asked (then nothing is known, and nothing is resolved by mistake)
          zfs: perNode.some((p) => p.zfs !== null) ? perNode.flatMap((p) => p.zfs ?? []) : null,
          /** true when some node could not be asked about its pools just now (it failed to answer, or is offline): their alerts are then left as they are */
          zfsPartial: perNode.some((p) => p.zfs === null) || nodes.some((n) => n.status !== "online"),
          ha: ha.map((h) => ({
            id: String(h.id ?? ""),
            type: String(h.type ?? ""),
            status: String(h.status ?? ""),
            node: h.node ? String(h.node) : null,
          })),
          cluster: (() => {
            const c = clusterStatus.find((x) => x.type === "cluster");
            return c
              ? { name: String(c.name), quorate: Boolean(c.quorate), nodes: Number(c.nodes ?? 0), version: Number(c.version ?? 0) }
              : null;
          })(),
          warnings,
          /** false when Proxmox did not give its list of guests and storage this time */
          listed: listed !== null,
          /** nodes whose disks could not be read this time (offline, or no answer) */
          disksUnknown: nodes.filter((n) => !perNode.some((p) => p.node === n.node && p.disksOk)).map((n) => n.node),
        };
      },
      async status() {
        return healthy ? "connected" : "disconnected";
      },
      alerts(d: any) {
        const out: AlertCondition[] = [];
        for (const n of d.nodes ?? []) {
          if (n.status !== "online") out.push({ key: `node-offline:${n.node}`, severity: "critical", title: `Node ${n.node} is ${n.status}` });
          else if (n.maxmem && (n.mem - (n.details?.arc ?? 0)) / n.maxmem >= 0.95) out.push({ key: `node-mem:${n.node}`, severity: "warning", title: `Node ${n.node} is almost out of memory`, detail: `${Math.round(((n.mem - (n.details?.arc ?? 0)) / n.maxmem) * 100)}% used, not counting the ZFS cache` });
          const ks = n.details?.kernelState;
          if (n.status === "online" && ks?.rebootNeeded) out.push({ key: `kernel-reboot:${n.node}`, severity: "info", title: `Node ${n.node} needs a restart to use its new kernel`, detail: "A newer kernel is installed and is used after the next restart (the versions are on the Proxmox card)" });
          const exp = n.details?.certExpires;
          if (typeof exp === "number") {
            const days = (exp * 1000 - Date.now()) / 86400_000;
            if (days < 14) out.push({ key: `cert:${n.node}`, severity: days < 3 ? "critical" : "warning", title: days < 0 ? `The web certificate of ${n.node} has expired` : `The web certificate of ${n.node} expires in ${Math.max(0, Math.floor(days))} days`, detail: `${n.details.certName ?? "certificate"}; renew it under the node's System, Certificates` });
          }
        }
        /** true, but told by another alert: closed without anybody hearing it was fixed */
        const covered: string[] = [];
        const twins = twinVolumes((d.storage ?? []) as { name: string; node: string; kind: string; used: number; total: number; shared: boolean }[]);
        const idOf = new Map<string, string>(((d.storage ?? []) as { id: string; name: string; node: string }[]).map((s) => [`${s.name}@${s.node}`, s.id]));
        const fill = (key: string, share: number, full: string, nearly: string, detail: string) => {
          if (share >= 0.97) out.push({ key, severity: "critical", title: full, detail });
          else if (share >= 0.9) out.push({ key, severity: "warning", title: nearly, detail });
        };
        for (const n of d.nodes ?? []) {
          const root = n.details?.rootfs;
          if (!root?.total) continue;
          // the storage "local" is usually a folder on this same disk: then that one tells it
          const told = ((d.storage ?? []) as { node: string; total: number }[]).some((s) => s.node === n.node && Math.abs(s.total - root.total) <= root.total * 0.005);
          if (told) covered.push(`root-full:${n.node}`);
          else fill(`root-full:${n.node}`, root.used / root.total, `The system disk of ${n.node} is full`, `The system disk of ${n.node} is nearly full`, `${Math.round((root.used / root.total) * 100)}% used`);
        }
        for (const g of d.guests ?? []) {
          if (g.template || g.status !== "running") continue;
          // a VM's disks are known only when its guest agent answers; a container's always are
          const list: { mount: string; used: number; total: number }[] = g.type === "lxc" ? (g.disk && g.maxdisk ? [{ mount: "/", used: g.disk, total: g.maxdisk }] : []) : ((g.fs ?? []) as { mount: string; used: number; total: number }[]).filter((f) => f.total >= 1e9);
          const worst = [...list].sort((a, b) => b.used / b.total - a.used / a.total)[0];
          if (!worst) continue;
          const also = list.filter((f) => f !== worst && f.used / f.total >= 0.9).length;
          fill(`guest-disk:${g.vmid}`, worst.used / worst.total, `${g.name}: disk ${worst.mount} is full`, `${g.name}: disk ${worst.mount} is nearly full`, `${Math.round((worst.used / worst.total) * 100)}% of ${(worst.total / 1e9).toFixed(0)} GB used, inside ${g.type === "qemu" ? "VM" : "CT"} ${g.vmid}${also ? `. ${also} more of its disks ${also === 1 ? "is" : "are"} nearly full too` : ""}`);
        }
        if (d.cluster && !d.cluster.quorate) out.push({ key: "no-quorum", severity: "critical", title: `Cluster ${d.cluster.name} has lost quorum` });
        for (const s of d.storage ?? []) {
          if (s.status && s.status !== "available") out.push({ key: `storage-unavailable:${s.id}`, severity: "critical", title: `Storage ${s.name} on ${s.node} is ${s.status}` });
          else if (twins.has(`${s.name}@${s.node}`)) covered.push(`storage-full:${s.id}`);
          else if (s.total > 0) {
            const used = s.used / s.total;
            if (used >= 0.97) out.push({ key: `storage-full:${s.id}`, severity: "critical", title: `Storage ${s.name} on ${s.node} is full`, detail: `${Math.round(used * 100)}% used` });
            else if (used >= 0.9) out.push({ key: `storage-full:${s.id}`, severity: "warning", title: `Storage ${s.name} on ${s.node} is nearly full`, detail: `${Math.round(used * 100)}% used` });
          }
        }
        for (const k of d.disks ?? []) {
          // the server's iLO may see the same disk, and knows its bay: then it does the telling (see AlertCondition.same)
          const same = (kind: string) => ({ ids: diskIds(kind, k), weight: 1 });
          if (k.health && !/^(OK|PASSED|UNKNOWN)$/i.test(k.health)) out.push({ key: `disk-health:${k.node}:${k.dev}`, severity: "critical", same: same("disk"), title: `Disk ${k.dev} on ${k.node} SMART status: ${k.health}`, detail: k.model ?? undefined });
          const wear = k.smart ? driveWear(k.smart) : null;
          if (wear && wear.level !== "none") {
            const many = wear.level === "many";
            out.push({
              key: `disk-defects:${k.node}:${k.dev}`, severity: many ? "warning" : "info", same: same("disk"),
              title: many ? `Disk ${k.dev} on ${k.node} is wearing out` : `Disk ${k.dev} on ${k.node}: ${wear.facts}`,
              detail: [k.model, many ? wear.facts : null, driveAge(k.smart.powerOnHours), many ? "Plan a replacement" : "A few are normal for an old disk; a growing count is the warning sign"].filter(Boolean).join(". "),
            });
          }
          const trend = k.smartTrend as CountTrend | null | undefined;
          if (trend?.rise) out.push({ key: `disk-growth:${k.node}:${k.dev}`, severity: "warning", rev: riseRev(trend), same: same("growth"), title: `Disk ${k.dev} on ${k.node} is getting worse`, detail: `In the last 7 days: ${describeRise(trend.rise)}. ${k.model ?? "The disk"}: a disk whose errors keep growing usually fails, so plan its replacement` });
          if (typeof k.wearout === "number" && k.wearout <= 10) out.push({ key: `disk-wear:${k.node}:${k.dev}`, severity: "warning", title: `SSD ${k.dev} on ${k.node} is nearly worn out`, detail: `${k.wearout}% life left` });
        }
        for (const g of d.guests ?? []) {
          if (g.template || g.status === "running" || !g.offSeen || typeof g.offSince !== "number") continue;
          const key = `guest-stopped:${g.vmid}`, offFor = Date.now() / 1000 - g.offSince, who = `${g.name} (${g.type === "qemu" ? "VM" : "CT"} ${g.vmid})`;
          // after a while it is no longer news, only a guest that is off: the alert ends, without anyone being told it was fixed
          if (offFor > (g.offBy || g.suspended ? STOP_NEWS_S : CRASH_NEWS_S)) covered.push(key);
          else if (g.suspended) out.push({ key, severity: "info", title: `${who} was suspended`, detail: `${g.offBy ? `Suspended on purpose by ${g.offBy}` : "Suspended on purpose"}, on ${g.node}. Its memory is on disk, and it carries on where it was when it is started` });
          else if (g.offBy) out.push({ key, severity: "info", title: `${who} was stopped`, detail: `Stopped on purpose by ${g.offBy}, on ${g.node}` });
          else if (g.offBoot) out.push({ key, severity: "warning", title: `${who} did not start again`, detail: `It ran before ${g.node} was restarted and has not come back.${g.setup && !g.setup.onboot ? " It is not set to start with the server." : ""}` });
          else out.push({ key, severity: "warning", title: `${who} stopped`, detail: `On ${g.node}. It was running, and Proxmox has no record of anyone stopping it: it shut down from inside, or crashed` });
        }
        for (const g of d.guests ?? []) {
          if (g.type !== "qemu" || g.template) continue;
          const c = g.clock as GuestClock | null | undefined, key = `guest-clock:${g.vmid}`, who = `${g.name} (VM ${g.vmid})`;
          if (c?.state === "held") out.push({ key: `guest-held:${g.vmid}`, severity: "critical", title: `${who} is paused`, detail: `Lumina paused it for a moment to set its clock, and Proxmox does not let it go on. Lumina keeps asking; "Resume" in Proxmox does the same` });
          if (c?.state === "wrong") out.push({ key, severity: "warning", title: `The clock of ${who} is ${howLong(c.behind ?? 0)} behind`, detail: `It went on from the time it was suspended, and Lumina could not set it: ${c.why}. Set it in the VM. Lumina looks again every ten minutes` });
          else if (c?.state === "unseen") out.push({ key, severity: "info", tell: "warning", title: `Check the clock of ${who}`, detail: `It was woken up${c.slept ? ` after ${howLong(c.slept)}` : ""}, and its clock goes on from the time it was suspended until something sets it. Lumina can neither see nor set it: ${c.why}` });
          // off again, or nobody knows any more: no reason to say that it was fixed
          else if (c?.state !== "right") covered.push(key);
        }
        const maxAge = d.backupPolicy?.maxAgeDays ?? 0;
        const notKnown: string[] = [];
        // its host has just been started: neither lost nor back
        for (const g of d.guests ?? []) if (!g.template && g.status !== "running" && g.offSince === null) notKnown.push(`guest-stopped:${g.vmid}`);
        if (maxAge > 0 && d.backupPolicy?.listOk) {
          const nowSec = Date.now() / 1000;
          for (const g of d.guests ?? []) {
            if (g.template || g.backupExcluded) continue;
            // neither the files nor the job history could be read for this one: say nothing rather than guess
            if (!g.backupKnown) { notKnown.push(`backup-stale:${g.vmid}`, `backup-missing:${g.vmid}`); continue; }
            if (g.lastBackup) {
              const days = (nowSec - g.lastBackup) / 86400;
              if (days <= maxAge) continue;
              // A guest that has been off for days does not change: its old backup still holds nearly everything, so this can wait.
              const resting = g.status !== "running" && typeof g.offSince === "number" && nowSec - g.offSince > 2 * 86400;
              const complete = resting && g.offSince > 0 && g.lastBackup > g.offSince;
              if (complete) continue;
              out.push({
                key: `backup-stale:${g.vmid}`, severity: resting ? "info" : "warning", title: `${g.name} has no recent backup`,
                detail: `Last backup ${Math.floor(days)} days ago (limit ${maxAge})${resting ? ". It is off, so nothing on it changes now; what it did after that backup is not in it" : ""}`,
              });
            } else if (g.backupCovered) {
              out.push({ key: `backup-missing:${g.vmid}`, severity: "warning", title: `${g.name} is in a backup job but has no backup`, detail: g.backupKnown === "files" ? "No backup file was found on any backup storage" : `Proxmox's job history has no successful backup of it in the last ${d.backupPolicy.historyDays} days` });
            }
          }
        }
        const nj = d.noBackupJob as NoJob | null | undefined;
        if (maxAge > 0 && d.backupPolicy?.listOk && nj?.guests.length) {
          const kind = (g: NoJob["guests"][number]) => (g.type === "qemu" ? "VM" : "CT");
          const one = nj.guests.length === 1 ? nj.guests[0] : null;
          out.push({
            key: "backup-nojob", severity: "warning", rev: nj.rev,
            title: one ? `${one.name} (${kind(one)} ${one.vmid}) is in no backup job` : `${nj.guests.length} guests are in no backup job`,
            detail: `${one ? "" : `${nj.guests.slice(0, 12).map((g) => `${g.name} (${g.vmid})`).join(", ")}${nj.guests.length > 12 ? ` and ${nj.guests.length - 12} more` : ""}. `}${nj.anyJob ? "No scheduled job includes" : "This Proxmox has no backup job that includes"} ${one ? "it" : "them"}, and no backup was found. Add ${one ? "it" : "them"} to a job in Proxmox, or list the ${one ? "ID" : "IDs"} under "Guests that don't need backups" in this device's settings`,
          });
        }
        out.push(...zfsAlerts((d.zfs ?? []) as ZfsPool[]));
        const dayAgo = Date.now() / 1000 - 86400;
        for (const t of d.tasks ?? []) {
          if (t.type !== "vzdump" || !t.end || t.end < dayAgo || t.status === "OK" || t.status === "running") continue;
          if (t.asleep) { covered.push(`backup:${t.node}:${t.start}`); continue; }
          out.push({ key: `backup:${t.node}:${t.start}`, severity: t.status.startsWith("WARNINGS") ? "warning" : "critical", title: "Backup did not finish cleanly", detail: `${t.id ?? "job"} on ${t.node}: ${t.status}` });
        }
        const unknown: string[] = [...notKnown];
        for (const g of d.guests ?? []) if (g.type === "qemu" && g.status === "running" && !g.fs) unknown.push(`guest-disk:${g.vmid}`);
        if (d.backupPolicy?.listOk === false && (d.backupPolicy?.maxAgeDays ?? 0) > 0) unknown.push("backup-stale:", "backup-missing:", "backup-nojob");
        if (!nj && maxAge > 0) unknown.push("backup-nojob");
        if (d.zfsPartial) unknown.push("zfs:", "zfs-data:");
        if (d.listed === false) unknown.push("guest-stopped:", "guest-clock:", "guest-held:", "backup-stale:", "backup-missing:", "backup-nojob", "storage-full:", "storage-unavailable:", "guest-disk:");
        for (const node of (d.disksUnknown ?? []) as string[]) unknown.push(`disk-health:${node}:`, `disk-defects:${node}:`, `disk-growth:${node}:`, `disk-wear:${node}:`);
        return { conditions: out, unknown, covered };
      },
      metrics(d: any) {
        const m: Record<string, number> = {};
        for (const n of d.nodes ?? []) {
          if (typeof n.cpu !== "number") continue;
          m[`cpu:${n.node}`] = n.cpu * 100;
          if (n.maxmem) m[`mem:${n.node}`] = ((n.mem - (n.details?.arc ?? 0)) / n.maxmem) * 100;
          if (n.maxdisk) m[`rootfs:${n.node}`] = (n.disk / n.maxdisk) * 100;
        }
        const guests = (d.guests ?? []).filter((g: any) => !g.template);
        m["guests:running"] = guests.filter((g: any) => g.status === "running").length;
        m["guests:total"] = guests.length;
        // Cores in use by each running guest, for splitting the server's electricity between them.
        for (const g of guests) if (g.status === "running" && typeof g.cpu === "number" && g.maxcpu) m[`gcpu:${g.vmid}`] = g.cpu * g.maxcpu;
        for (const s of d.storage ?? []) if (s.total > 0) m[`storage:${s.name}@${s.node}`] = (s.used / s.total) * 100;
        return m;
      },
      actions: [
        {
          id: "snapshot",
          label: "Take snapshot",
          schedulable: true,
          input: SnapshotInput,
          async run(t: z.infer<typeof SnapshotInput>) {
            const snapname = t.name ?? `lumina-${stamp()}`;
            ctx.log.info(`snapshot ${snapname} of ${t.type}/${t.vmid} on ${t.node}`);
            const task = await pve.post<string>(`/nodes/${t.node}/${t.type}/${t.vmid}/snapshot`, { snapname, ...(t.description ? { description: t.description } : {}) });
            return { snapshot: snapname, task };
          },
        },
        {
          id: "backup",
          label: "Back up now",
          schedulable: true,
          input: BackupInput,
          async run(t: z.infer<typeof BackupInput>) {
            ctx.log.info(`backup of ${t.type}/${t.vmid} on ${t.node} to ${t.storage} (${t.mode})`);
            const task = await pve.post<string>(`/nodes/${t.node}/vzdump`, {
              vmid: String(t.vmid), storage: t.storage, mode: t.mode, compress: "zstd",
              ...(t.note ? { notes: t.note } : {}),
            });
            return { task };
          },
        },
        ...(["start", "stop", "reboot"] as const).map((op) => ({
        id: op,
        schedulable: true,
        label: `${op[0].toUpperCase()}${op.slice(1)} guest`,
        dangerous: op !== "start",
        input: op === "start" ? StartInput : GuestTarget,
        async run(t: z.infer<typeof StartInput>) {
          ctx.log.info(`${op} ${t.type}/${t.vmid} on ${t.node}`);
          if (op === "start" && t.clock && t.type === "qemu") return control.wake(t.vmid, null, true);
          if (op !== "start") meant.set(t.vmid, Date.now());
          return pve.power(t.node, t.type, t.vmid, op);
        },
      })),
      ],
    };
  },
});
