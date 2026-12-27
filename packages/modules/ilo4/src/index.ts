import { z } from "zod";
import { basicAuth, countHistory, defineModule, describeRise, diskIds, driveAge, driveWear, riseRev, type CountTrend, forgetSshHost, httpJson, httpRequestRaw, parseSshTarget, readSmartOverSsh, serialMatcher, type AlertCondition, type Reading, type SmartDrive } from "@lumina/sdk";

const ConfigSchema = z.object({
  host: z.string().url(),
  username: z.string().min(1),
  password: z.string().min(1),
  verifyTls: z.boolean().default(false),
  fingerprint: z.string().optional(),
  /** the server's own operating system, for drive health over SSH (see smartHostOf) */
  smartHost: z.string().trim().max(270).optional().refine((v) => !v || ((): boolean => { try { parseSshTarget(v); return true; } catch { return false; } })(), "Server address: a host name or IP address, optionally with :port"),
});
type Config = z.infer<typeof ConfigSchema>;

// iLO 4 speaks an early Redfish dialect (HP "Oem.Hp" extensions, `links` instead of `Links`); iLO 5 uses "Oem.Hpe", `Links`
// and standard @odata.id references. Both are read here, so responses are loosely typed.
type Obj = Record<string, any>;
const hp = (o: Obj | undefined): Obj => o?.Oem?.Hpe ?? o?.Oem?.Hp ?? {};
const rollup = (st: Obj | undefined): string | null => st?.HealthRollup ?? st?.HealthRollUp ?? st?.Health ?? null;
const link = (o: Obj | undefined, name: string): string | null => o?.Links?.[name]?.["@odata.id"] ?? o?.links?.[name]?.href ?? null;
export interface LogicalDrive { name: string; raid: string | null; type: string | null; capacityGiB: number | null; health: string | null; state: string; rebuilding: boolean; percent: number | null; reasons: string[] }

/**
 * A RAID volume. iLO says "Degraded (Rebuilding)" in its web page; in the API the word can sit in different places depending on
 * model and firmware, so every text value of the volume is searched for it, and a bare "Warning" is shown as degraded.
 */
export function parseLogicalDrive(l: Obj, fallbackName: string): LogicalDrive {
  const texts: string[] = [];
  const numbers: [string, number][] = [];
  const walk = (v: unknown, key: string, depth: number) => {
    if (depth > 5 || v === null || v === undefined) return;
    if (typeof v === "string") texts.push(v);
    else if (typeof v === "number") numbers.push([key, v]);
    else if (Array.isArray(v)) for (const x of v) walk(x, key, depth + 1);
    else if (typeof v === "object") for (const [k, x] of Object.entries(v as Obj)) if (!k.startsWith("@") && k !== "links" && k !== "Links") walk(x, k, depth + 1);
  };
  walk(l, "", 0);
  const o = hp(l);
  const health: string | null = l.Status?.Health ?? o.Status?.Health ?? null;
  const reasons = [...new Set([...(o.LogicalDriveStatusReasons ?? []), ...(o.StatusReasons ?? []), ...(l.Status?.Reasons ?? [])].map(String))].filter((r) => r && !/^(none|ok)$/i.test(r));
  const rebuilding = texts.some((t) => /rebuild|recover/i.test(t));
  const pct = numbers.find(([k, n]) => /(rebuild|recover|progress)/i.test(k) && n >= 0 && n <= 100);
  const mib = typeof l.CapacityMiB === "number" ? l.CapacityMiB : typeof o.CapacityMiB === "number" ? o.CapacityMiB : null;
  const raid = l.Raid ?? o.Raid ?? l.LogicalDriveType ?? null;
  const given = String(l.LogicalDriveName || o.LogicalDriveName || l.Name || "");
  const num = l.LogicalDriveNumber ?? o.LogicalDriveNumber;
  // A volume nobody named is labelled with its serial-like id; the iLO's own pages call it "Logical Drive 01".
  const name = given && !/^(?=.*\d)[0-9A-Z ]{16,}$/.test(given) ? given : typeof num === "number" ? `Logical Drive ${String(num).padStart(2, "0")}` : given || fallbackName;
  return {
    name,
    raid: raid === null ? null : /^\d+$/.test(String(raid)) ? `RAID ${raid}` : String(raid),
    type: o.LogicalDriveType ?? l.LogicalDriveType ?? null,
    capacityGiB: mib === null ? null : Math.round((mib / 1024) * 10) / 10,
    health,
    state: rebuilding ? "Degraded (rebuilding)" : health === "OK" || health === "Ok" ? "OK" : health === "Warning" ? "Degraded" : health === "Critical" ? "Failed" : health ?? "Unknown",
    rebuilding,
    percent: pct ? pct[1] : null,
    reasons,
  };
}

/**
 * Redfish says only "Warning" for a volume that is rebuilding; the iLO's own web page (/json/health_drives) says LOG_REBUILDING.
 * Volumes are matched by name, then by position, and only volumes that Redfish already calls unhealthy are touched.
 */
export function applyWebStatus(logical: LogicalDrive[], web: Obj | null | undefined): LogicalDrive[] {
  const theirs: Obj[] = ((web?.log_drive_arrays ?? []) as Obj[]).flatMap((a) => (a.logical_drives ?? []) as Obj[]);
  if (!theirs.length) return logical;
  return logical.map((l, i) => {
    if (l.health === "OK" || l.health === "Ok") return l;
    const w = theirs.find((x) => String(x.name) === l.name) ?? (theirs.length === logical.length ? theirs[i] : undefined);
    const st = String(w?.log_status ?? "");
    if (!st) return l;
    if (/READY_FOR_REBUILD/i.test(st)) return { ...l, state: "Degraded (ready to rebuild)" };
    if (/REBUILD|RECOVER/i.test(st)) return { ...l, rebuilding: true, state: "Degraded (rebuilding)" };
    return l;
  });
}

/** "Port 1I Box 3 Bay 4" (web page) and "1I:3:4" (Redfish) are the same place. */
export const bay = (s: string | null | undefined): string => {
  const m = /Port\s+(\S+)\s+Box\s+(\S+)\s+Bay\s+(\S+)/i.exec(String(s ?? ""));
  return m ? `${m[1]}:${m[2]}:${m[3]}` : String(s ?? "").trim();
};
const DRIVE_STATE: Record<string, string> = { PHYS_OK: "OK", PHYS_REBUILDING: "Rebuilding", PHYS_FAILED: "Failed", PHYS_PREDICTIVE_FAILURE: "Predicted to fail", PHYS_ERASING: "Erasing", PHYS_ERASE_DONE: "Erased", PHYS_ERASE_QUEUED: "Waiting to erase", PHYS_SSD_WEAROUT: "Worn out", PHYS_NOT_AUTHENTICATED: "Not a supported drive" };

/** Why the controller is not happy with a drive (iLO Redfish "DiskDriveStatusReasons"), in the words of DRIVE_STATE; the worst comes first. */
const REASON_STATE: [RegExp, string][] = [
  [/^(Failed|Unrecoverable|FailedDueToPredictiveSpareActivation)$/i, "Failed"],
  [/^PredictiveFail(ure)?$/i, "Predicted to fail"],
  [/^Rebuilding$/i, "Rebuilding"],
  [/^CommunicationFailure$/i, "Not responding"],
  [/^NotSupported$/i, "Not supported by the controller"],
  [/^NonAuthenticDrive$/i, "Not a supported drive"],
  [/^SizeNotValid$/i, "Too small for its volume"],
  [/^CarrierCommunicationFailure$/i, "Drive carrier not responding"],
  [/^EraseFailed$/i, "Erase failed"], [/^EraseAborted$/i, "Erase stopped"], [/^EraseInProgress$/i, "Erasing"], [/^QueuedForErase$/i, "Waiting to erase"], [/^EraseCompleted$/i, "Erased"],
];
export const stateFromReasons = (reasons: string[]): string | null => REASON_STATE.find(([re]) => reasons.some((r) => re.test(r)))?.[1] ?? null;
const USE_ROLE: Record<string, string> = { Data: "Array", Spare: "Spare", Unconfigured: "Unassigned", Raw: "Given to the OS" };

/**
 * What is wrong with a drive. "Failed" is only said when the iLO says so: a drive that is expected to fail, or that the iLO marks
 * "Warning" without a reason, still works.
 */
export function driveVerdict(x: Obj): "failed" | "predicted" | "problem" | "other" | null {
  const calm = !x.health || /^ok$/i.test(x.health);
  const state = (x.state ?? null) as string | null;
  if (state === "Failed") return "failed";
  if (state === "Predicted to fail" || stateFromReasons(x.reasons ?? []) === "Predicted to fail") return "predicted";
  if (state === "Rebuilding") return null;
  if (/^critical$/i.test(x.health ?? "")) return "failed";
  if (state && state !== "OK") return "other";
  return calm ? null : "problem";
}

/** Reads and writes the drive could not recover, as the iLO counts them itself (iLO 5; an iLO 4 does not say). */
const iloErrorsOf = (d: Obj): { read: number; write: number } | null =>
  num(d.UncorrectedReadErrors) === null && num(d.UncorrectedWriteErrors) === null ? null : { read: num(d.UncorrectedReadErrors) ?? 0, write: num(d.UncorrectedWriteErrors) ?? 0 };
/** A drive's error counts from wherever they are known: the server (over SSH), the iLO, or both. */
export function driveCounts(x: Obj): { defects: number; pending: number; uncorrected: number } | null {
  const sm = x.smart as SmartDrive | null | undefined, own = x.iloErrors as { read: number; write: number } | null | undefined;
  if (!sm && !own) return null;
  return { defects: sm?.defects ?? 0, pending: sm?.pending ?? 0, uncorrected: Math.max(sm?.uncorrected ?? 0, own ? own.read + own.write : 0) };
}
const pretty = (code: string, prefix: RegExp) => { const t = code.replace(prefix, "").toLowerCase().replace(/_/g, " "); return t ? t[0].toUpperCase() + t.slice(1) : "Unknown"; };
const driveState = (code: string) => DRIVE_STATE[code] ?? pretty(code, /^PHYS_/);
const driveRole = (code: string): string => (/UNCONFIG/i.test(code) ? "Unassigned" : /SPARE/i.test(code) ? "Spare" : /CONFIG/i.test(code) ? "In an array" : pretty(code, /^PHY_/));

/**
 * Adds what only the iLO's own web pages know: each drive's state (rebuilding, failed, predicted to fail), whether it belongs to
 * an array, is a spare or is unassigned, which RAID volume it is in, and drives Redfish did not list at all.
 */
export function mergeWebDrives(st: { logical: LogicalDrive[]; drives: Obj[] }, logPage: Obj | null | undefined, phyPage: Obj | null | undefined): { logical: (LogicalDrive & { members?: string[]; rebuildingOn?: string[] })[]; drives: Obj[] } {
  const logical: (LogicalDrive & { members?: string[]; rebuildingOn?: string[] })[] = applyWebStatus(st.logical, logPage);
  const phys: Obj[] = ((phyPage?.phy_drive_arrays ?? []) as Obj[]).flatMap((a) => (a.physical_drives ?? []) as Obj[]);
  if (!phys.length) return { logical, drives: st.drives };
  const theirs: Obj[] = ((logPage?.log_drive_arrays ?? []) as Obj[]).flatMap((a) => (a.logical_drives ?? []) as Obj[]);
  // which volume each drive index belongs to; a drive listed inside a volume is described there too
  const volumeOf = new Map<number, string>();
  theirs.forEach((w, i) => {
    const name = logical.find((l) => l.name === String(w.name))?.name ?? (theirs.length === logical.length ? logical[i]?.name : undefined) ?? String(w.name ?? "");
    for (const m of (w.physical_drives ?? []) as unknown[]) {
      const idx = typeof m === "number" ? m : typeof (m as Obj)?.phys_idx === "number" ? (m as Obj).phys_idx : null;
      if (idx !== null) volumeOf.set(idx, name);
    }
  });
  const drives = st.drives.map((d) => ({ ...d }));
  for (const w of phys) {
    const where = bay(w.location ?? w.name);
    let d = drives.find((x) => bay(x.location) === where) ?? (w.serial_no ? drives.find((x) => x.serial && x.serial === w.serial_no) : undefined);
    if (!d) {
      const gb = Number(/([\d.]+)\s*GB/i.exec(String(w.capacity ?? ""))?.[1]);
      d = { location: where, model: w.model ?? null, serial: w.serial_no ?? null, media: w.drive_mediatype ?? null, protocol: null, capacityGB: Number.isFinite(gb) ? gb : null, health: /OK/.test(String(w.status ?? "")) ? "OK" : "Warning", tempC: null, rpm: null, firmware: w.fw_version ?? null, powerOnHours: null, ssdWearPct: null, reasons: [] };
      drives.push(d);
    }
    const shown = driveState(String(w.phys_status ?? ""));
    // the two views are read a moment apart: when the web page still says OK, a reason given by Redfish is the newer news
    d.state = shown === "OK" ? stateFromReasons(d.reasons ?? []) ?? shown : shown;
    d.role = driveRole(String(w.drive_type ?? ""));
    d.volume = typeof w.phys_idx === "number" ? volumeOf.get(w.phys_idx) ?? null : null;
  }
  for (const l of logical) {
    const mine = drives.filter((d) => d.volume === l.name);
    if (mine.length) l.members = mine.map((d) => String(d.location));
    const re = mine.filter((d) => d.state === "Rebuilding").map((d) => String(d.location));
    if (re.length) { l.rebuildingOn = re; if (!l.rebuilding) { l.rebuilding = true; l.state = "Degraded (rebuilding)"; } }
  }
  return { logical, drives };
}

export interface DriveMemory { known: Set<string> | null; insertedAt: Map<string, number> }
/** Remembers which drives are there. One that shows up later is new for a day; the first look never calls anything new. */
export function noteNewDrives(mem: DriveMemory, ids: string[], now: number): void {
  if (mem.known) for (const id of ids) if (!mem.known.has(id)) mem.insertedAt.set(id, now);
  mem.known = new Set(ids);
  for (const [id, at] of mem.insertedAt) if (now - at > 86_400_000 || !mem.known.has(id)) mem.insertedAt.delete(id);
}

/** The iLO's own breakdown of what makes the server "Warning" or "Critical" (Oem AggregateHealthStatus). */
export function healthComponents(system: Obj): { name: string; health: string }[] {
  const agg = hp(system).AggregateHealthStatus as Obj | undefined;
  if (!agg || typeof agg !== "object") return [];
  const out: { name: string; health: string }[] = [];
  for (const [k, v] of Object.entries(agg)) {
    const name = k.replace(/([a-z])([A-Z])/g, "$1 $2");
    if (v && typeof v === "object" && typeof (v as Obj).Status?.Health === "string") out.push({ name, health: (v as Obj).Status.Health });
    else if (typeof v === "string" && /Redundancy$/.test(k) && !/^(Redundant|NotApplicable|Unknown)$/i.test(v)) out.push({ name, health: `${v}` });
  }
  return out;
}
const href = (m: Obj): string => m?.links?.self?.href ?? m?.["@odata.id"] ?? "";

export interface LogEntry { id: string; time: string | null; iloTime: string | null; severity: string; message: string; number: number | null }
/**
 * The newest entries of an iLO log. iLO 4 lists them oldest first and 30 to a page, so the newest are on the last page;
 * the times are moved by the iLO's clock error (offsetMs = iLO clock minus real time) so they show when things really happened.
 */
export function newestEntries(items: Obj[], n: number, offsetMs: number): LogEntry[] {
  const fix = Math.abs(offsetMs) > 120_000;
  return items
    .map((e) => {
      const raw = (e.Created ?? null) as string | null;
      const t = raw ? Date.parse(raw) : NaN;
      return {
        id: String(e.Id ?? e.RecordId ?? ""),
        time: raw && Number.isFinite(t) ? new Date(fix ? t - offsetMs : t).toISOString() : raw,
        iloTime: raw,
        severity: String(e.Severity ?? "OK"),
        message: String(e.Message ?? ""),
        number: num(e.RecordId) ?? num(hp(e).EventNumber) ?? num(Number(e.Id)),
      };
    })
    .sort((a, b) => (b.time ?? "").localeCompare(a.time ?? "") || (b.number ?? 0) - (a.number ?? 0))
    .slice(0, n);
}

/** What the iLO's own settings say that is worth a look: no time server, the factory certificate, IPMI, SNMP "public", a mounted image. */
const allFine = (list: Obj[] | null | undefined, health: (x: Obj) => unknown = (x) => x.health) => !!list?.length && list.every((x) => /^(OK|null|undefined)$/i.test(String(health(x) ?? "OK")));
/** which part a log entry is about, whether that part is fine now, and under which name missing ones are kept (see missingParts) */
const PARTS_IN_LOG: [RegExp, (d: Obj) => boolean, string][] = [
  [/power suppl/i, (d) => allFine(d.supplies), "supplies"],
  [/\bfans?\b/i, (d) => allFine(d.fans), "fans"],
  [/\bmemory\b|\bdimm\b/i, (d) => allFine(d.memory?.dimms) && /^OK$/i.test(String(d.memory?.health ?? "OK")), "dimms"],
];

/** how long a warning in the server's log is news, and how long a part that is gone is remembered */
const NEWS_MS = 3 * 86400_000;
/**
 * The iLO only lists the parts that are there: take three of seven fans out, and what is left is "all OK". So Lumina remembers which
 * parts there were. `seen` (name: last time seen, ms) is brought up to date; `changed` is true when it is worth writing down.
 */
export function missingParts(seen: Record<string, number>, here: string[], now = Date.now()): { gone: string[]; changed: boolean } {
  let changed = false;
  for (const n of new Set(here)) if (!(now - seen[n] < 3600_000)) { seen[n] = now; changed = true; }
  for (const [n, t] of Object.entries(seen)) if (now - t > NEWS_MS) { delete seen[n]; changed = true; }
  return { gone: Object.keys(seen).filter((n) => !here.includes(n)), changed };
}

/** what the parts are called on the page */
const SECTION_NAME: Record<string, string> = { manager: "its own settings", storage: "the storage", network: "the network cards", processors: "the processors", dimms: "the memory modules", iml: "the server's log", iel: "its own log", firmware: "the firmware list" };

export interface IloSettings { ntp: string[] | null; timeZone: string | null; certExpires: string | null; defaultCert: boolean | null; ipmi: boolean | null; snmpPublic: boolean | null; virtualMedia: string[] }
export function iloSettings(parts: { dateTime?: Obj | null; cert?: Obj | null; network?: Obj | null; snmp?: Obj | null; media?: Obj[] | null }): IloSettings {
  const x509 = parts.cert?.X509CertificateInformation ?? parts.cert ?? null;
  const ntp = parts.dateTime ? ((parts.dateTime.NTPServers ?? parts.dateTime.StaticNTPServers ?? []) as unknown[]).map(String).filter((v) => v.trim()) : null;
  const ipmi = parts.network ? (parts.network.IPMI?.ProtocolEnabled ?? parts.network.IPMI?.Enabled ?? null) : null;
  const communities = parts.snmp ? ((parts.snmp.ReadCommunities ?? []) as unknown[]).map(String) : null;
  return {
    ntp,
    timeZone: parts.dateTime?.TimeZone?.Name ?? null,
    certExpires: x509?.ValidNotAfter ?? null,
    defaultCert: x509?.Issuer ? /Default Issuer|Do not trust/i.test(String(x509.Issuer)) : null,
    ipmi: typeof ipmi === "boolean" ? ipmi : null,
    snmpPublic: communities ? communities.some((c) => c.trim().toLowerCase() === "public") : null,
    virtualMedia: (parts.media ?? []).filter((m) => m?.Inserted === true).map((m) => String(m.Image || m.Name || "an image")),
  };
}

/** iLO 4's complete firmware list (Systems/1/FirmwareInventory: { Current: { key: [{ Name, VersionString, Location }] } }). */
export function firmwareList(inv: Obj | null | undefined): { name: string; version: string; location: string | null }[] {
  const cur = (inv?.Current ?? {}) as Obj;
  const out: { name: string; version: string; location: string | null }[] = [];
  for (const list of Object.values(cur)) for (const f of (Array.isArray(list) ? list : []) as Obj[]) {
    const version = String(f.VersionString ?? "").trim();
    if (version) out.push({ name: String(f.Name ?? "firmware"), version, location: f.Location ? String(f.Location) : null });
  }
  return out;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

// Uses the iLO Redfish API (iLO 4 firmware 2.30+). Read-only: iLO 4 has no supported fan-control API.
export default defineModule<Config>({
  id: "ilo4",
  name: "HPE iLO (4 and 5)",
  description: "Power, thermals, storage, memory, network, firmware and logs via the iLO Redfish API (iLO 4 firmware 2.30+, iLO 5).",
  fields: [
    { key: "host", label: "iLO URL", type: "text", required: true, placeholder: "https://192.168.1.x" },
    { key: "username", label: "Username", type: "text", required: true },
    { key: "password", label: "Password", type: "password", required: true },
    { key: "verifyTls", label: "Verify TLS certificate", type: "boolean", default: false },
    { key: "fingerprint", label: "Certificate fingerprint (optional)", type: "text", help: "SHA-256 fingerprint. When set, Lumina only talks to a device presenting exactly this certificate, even if it is self-signed. Use Detect to read it from the device." },
    { key: "smartHost", label: "Server address, for drive health (optional)", type: "text", placeholder: "for example 192.168.1.10", help: "The address of the server itself (its operating system, not the iLO). With it, Lumina reads every drive's health over SSH, including drives behind the RAID controller: hours powered on, bad sectors and read errors that the iLO does not show. Needs a one-time setup on the server: use \"Show the server setup\" below." },
  ],
  configSchema: ConfigSchema,
  pollIntervalMs: 15_000,
  minPollIntervalMs: 10_000,
  multiInstance: true,

  async create(config, ctx) {
    let healthy = false;
    let disposed = false;
    const base = config.host.replace(/\/+$/, "");
    const partsSeen: Record<string, Record<string, number>> = ctx.memory?.get<Record<string, Record<string, number>>>("parts-seen") ?? {};
    /** the fans, power supplies and memory modules that were there in the last days and are not any more */
    const partsGone = (lists: Record<string, string[] | null>): Record<string, string[]> => {
      const out: Record<string, string[]> = {};
      let changed = false;
      for (const [kind, names] of Object.entries(lists)) {
        if (!names?.length) continue; // not read yet, or the server is off: that says nothing about the parts
        const r = missingParts((partsSeen[kind] ??= {}), names);
        changed ||= r.changed;
        if (r.gone.length) out[kind] = r.gone;
      }
      if (changed) ctx.memory?.set("parts-seen", partsSeen);
      return out;
    };

    // Drive health (SMART) from the server's own operating system, over SSH with a key that can only run lumina-smart.
    // Read every 30 minutes in the background (every 5 while it fails), and attached to the iLO's drives by serial number.
    const smartTarget = config.smartHost ? parseSshTarget(config.smartHost) : null;
    const smart = { at: 0, tried: 0, error: null as string | null, bySerial: new Map<string, SmartDrive>(), running: null as Promise<void> | null };
    /** one key per drive, the same for the server's serial number and the iLO's */
    let keyOf = serialMatcher([]);
    let smartTimer: ReturnType<typeof setTimeout> | null = null;
    /** each drive's error counts over time, by serial number: a count that grows is the real warning sign */
    const history = countHistory(ctx.memory);
    function readSmart(): Promise<void> {
      if (!smartTarget || disposed) return Promise.resolve();
      smart.running ??= (async () => {
        try {
          const r = await readSmartOverSsh(smartTarget);
          keyOf = serialMatcher(r.drives.map((d) => d.serial));
          smart.bySerial = new Map(r.drives.filter((d) => d.serial).map((d) => [keyOf(d.serial), d]));
          smart.at = Date.now();
          for (const [serial, x] of smart.bySerial) history.record(serial, { defects: x.defects, uncorrected: x.uncorrected, pending: x.pending });
          smart.error = r.drives.length ? null : "The server reported no drives";
        } catch (e) {
          smart.error = msg(e);
          ctx.log.warn("drive health over SSH failed", { error: smart.error });
        } finally {
          smart.tried = Date.now();
          smart.running = null;
          if (!disposed) {
            if (smartTimer) clearTimeout(smartTimer);
            smartTimer = setTimeout(() => void readSmart(), smart.error ? 5 * 60_000 : 30 * 60_000);
            smartTimer.unref?.();
          }
        }
      })();
      return smart.running;
    }
    if (smartTarget) { smartTimer = setTimeout(() => void readSmart(), 5_000); smartTimer.unref?.(); }
    // The storage readout is cached for minutes; drive health is put on it each poll, so a fresh reading shows at once.
    const withSmart = (st: Obj | undefined): Obj | null => {
      if (!st) return null;
      const own = ((st.drives ?? []) as Obj[]).some((d) => d.iloErrors);
      if (!smartTarget) return own ? { ...st, drives: (st.drives as Obj[]).map((d) => ({ ...d, smartTrend: trendFor(d.serial) })) } : st;
      const drives = ((st.drives ?? []) as Obj[]).map((d) => ({ ...d, smart: smartFor(d.serial), smartTrend: trendFor(d.serial) }));
      return { ...st, drives, smartRead: { at: smart.at || null, tried: smart.tried || null, error: smart.error, matched: drives.filter((d) => d.smart).length } };
    };
    // The iLO's own count is kept apart from the server's (a SATA drive may count differently), and shown as one.
    const trendFor = (serial: unknown): CountTrend | null => {
      const t = serial ? history.trend(keyOf(String(serial))) : null;
      if (!t) return null;
      const both = t.points.some((p) => p.c.uncorrected !== undefined);
      const points = t.points.map((p) => { const { iloUncorrected, ...c } = p.c; return { t: p.t, c: both || iloUncorrected === undefined ? c : { ...c, uncorrected: iloUncorrected } }; });
      if (!t.rise?.iloUncorrected) return { ...t, points };
      const { iloUncorrected, ...rise } = t.rise;
      return { ...t, points, rise: { ...rise, uncorrected: rise.uncorrected ?? iloUncorrected } };
    };
    const smartFor = (serial: unknown): SmartDrive | null => {
      // a reading older than a day is not shown as if it were current
      if (!serial || !smart.at || Date.now() - smart.at > 24 * 3600_000) return null;
      return smart.bySerial.get(keyOf(String(serial))) ?? null;
    };

    // iLO 4's web server drops connections when requests overlap, so every request goes through one queue.
    let chain: Promise<unknown> = Promise.resolve();

    // One Redfish session for everything. With a user name and password on every request the iLO writes a login and a logout
    // to its event log every minute, which pushes real events out of it within hours. An iLO that does not hand out a session
    // is asked with the password on each request, and asked about a session again an hour later.
    let token: string | null = null;
    let tokenPath: string | null = null;
    let sessionOffUntil = 0;
    async function openSession(): Promise<void> {
      if (token || Date.now() < sessionOffUntil) return;
      try {
        const res = await httpRequestRaw(`${base}/redfish/v1/Sessions/`, { method: "POST", body: { UserName: config.username, Password: config.password }, verifyTls: config.verifyTls, fingerprint: config.fingerprint, timeoutMs: 15_000 });
        const t = first(res.headers["x-auth-token"]);
        if (res.status < 300 && t) {
          token = t;
          const loc = first(res.headers.location);
          try { tokenPath = loc ? new URL(loc, base).pathname : null; } catch { tokenPath = null; }
          return;
        }
      } catch { /* the password is used below */ }
      sessionOffUntil = Date.now() + 3600_000;
    }
    const auth = (): Record<string, string> => (token ? { "x-auth-token": token } : { authorization: basicAuth(config.username, config.password) });
    async function closeSession(): Promise<void> {
      const t = token, path = tokenPath;
      token = null;
      tokenPath = null;
      if (!t || !path) return;
      try { await httpRequestRaw(`${base}${path}`, { method: "DELETE", headers: { "x-auth-token": t }, verifyTls: config.verifyTls, fingerprint: config.fingerprint, timeoutMs: 10_000 }); } catch { /* it expires by itself */ }
    }

    function get<T = Obj>(path: string): Promise<T> {
      const run = chain.then(async () => {
        await openSession();
        for (let attempt = 0; ; attempt++) {
          try {
            return await httpJson<T>(`${base}${path}`, {
              headers: auth(),
              verifyTls: config.verifyTls,
              fingerprint: config.fingerprint,
              timeoutMs: 15_000,
            });
          } catch (err) {
            // the session ran out (an iLO restart, a reset): open a new one and ask again
            if (token && (err as { status?: number }).status === 401 && attempt === 0) { token = null; tokenPath = null; await openSession(); continue; }
            if (attempt >= 2 || !/hang up|ECONNRESET/i.test(msg(err))) throw err;
            await sleep(700);
          }
        }
      });
      chain = run.catch(() => undefined);
      return run;
    }

    // Commands are never retried: a dropped connection must not turn one restart into two.
    function send(method: string, path: string, body: unknown): Promise<void> {
      const run = chain.then(async () => {
        await openSession();
        const sendOnce = () => httpRequestRaw(`${base}${path}`, {
          method,
          body,
          headers: auth(),
          verifyTls: config.verifyTls,
          fingerprint: config.fingerprint,
          timeoutMs: 20_000,
        });
        let res = await sendOnce();
        // an expired session is refused before anything runs, so signing in again and sending it once more is safe
        if (res.status === 401 && token) { token = null; tokenPath = null; await openSession(); res = await sendOnce(); }
        if (res.status >= 400) {
          let reason = `${res.status} ${res.statusText}`.trim();
          try {
            const info = JSON.parse(res.body)?.error?.["@Message.ExtendedInfo"]?.[0];
            if (info?.MessageID) reason = String(info.MessageID).split(".").pop() ?? reason;
          } catch { /* keep the HTTP status */ }
          throw new Error(`iLO refused the command: ${reason}`);
        }
      });
      chain = run.catch(() => undefined);
      return run;
    }

    // The web page's JSON needs a login session. One is opened only when a volume is not healthy, kept for the next checks,
    // and closed when the instance stops. Any failure just leaves the status as Redfish reported it.
    let webKey: string | null = null;
    let webSession: string | null = null;
    let webKind: "json" | "redfish" | "shared" | null = null;
    const trace: string[] = [];
    const note = (line: string) => { trace.push(line); if (trace.length > 12) trace.shift(); };
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
    const rawCall = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
      httpRequestRaw(`${base}${path}`, { method, body, headers, verifyTls: config.verifyTls, fingerprint: config.fingerprint, timeoutMs: 15_000 });
    async function webLogin(): Promise<boolean> {
      webKey = null;
      webSession = null;
      webKind = null;
      // 1. the web interface's own login
      try {
        const res = await rawCall("POST", "/json/login_session", { method: "login", user_login: config.username, password: config.password });
        let key: unknown;
        try { key = JSON.parse(res.body)?.session_key; } catch { /* not JSON */ }
        note(`web login: HTTP ${res.status}${typeof key === "string" && key ? ", key received" : ", no key"}`);
        if (res.status < 300 && typeof key === "string" && key) { webKey = key; webKind = "json"; return true; }
      } catch (err) { note(`web login: ${msg(err)}`); }
      // 2. a Redfish session, whose token the web interface also accepts on many firmware versions: the one Lumina already has,
      // when it has one, so the iLO does not get a second login
      if (token) {
        webKey = token;
        webKind = "shared";
        webSession = null;
        note("redfish login: using the open session");
        return true;
      }
      try {
        const res = await rawCall("POST", "/redfish/v1/Sessions/", { UserName: config.username, Password: config.password });
        const token = first(res.headers["x-auth-token"]);
        note(`redfish login: HTTP ${res.status}${token ? ", token received" : ", no token"}`);
        if (res.status < 300 && token) {
          webKey = token;
          webKind = "redfish";
          const loc = first(res.headers.location);
          try { webSession = loc ? new URL(loc, base).pathname : null; } catch { webSession = null; }
          return true;
        }
      } catch (err) { note(`redfish login: ${msg(err)}`); }
      return false;
    }
    // A login the iLO refuses, or an iLO without these pages (iLO 5 answers 404), is not asked again for an hour.
    // A timeout or a server error is only a hiccup: the next try is two minutes away, and meanwhile the last good answer is used.
    let webOffUntil = 0;
    async function webJson(path: string, has: string): Promise<Obj | null> {
      if (Date.now() < webOffUntil) return null;
      let lasting = false;
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          if (!webKey && !(await webLogin())) { lasting = true; break; }
          const res = await rawCall("GET", path, undefined, { cookie: `sessionKey=${webKey}` });
          let parsed: Obj | null = null;
          try { parsed = JSON.parse(res.body) as Obj; } catch { /* not JSON */ }
          note(`${path}: HTTP ${res.status}${parsed ? "" : ", not JSON"}${parsed && !parsed[has] ? ", nothing useful in it" : ""}`);
          if (res.status === 200 && parsed?.[has]) return parsed;
          if (res.status === 404) lasting = true;
          await endWebSession(); // never leave a session behind on the iLO
        }
      } catch (err) { note(`${path}: ${msg(err)}`); }
      webOffUntil = Date.now() + (lasting ? 3600_000 : 120_000);
      return null;
    }
    function web(path: string, has = "log_drive_arrays"): Promise<Obj | null> {
      const run = chain.then(() => webJson(path, has));
      chain = run.catch(() => undefined);
      return run;
    }
    /** Closes the web session; called from inside the request queue. */
    async function endWebSession() {
      const key = webKey;
      const kind = webKind;
      const path = webSession;
      webKey = null;
      webSession = null;
      webKind = null;
      if (!key || kind === "shared") return; // the shared session stays open for the regular checks
      try {
        await (kind === "redfish" && path ? rawCall("DELETE", path, undefined, { "x-auth-token": key }) : rawCall("POST", "/json/login_session", { method: "logout", session_key: key }, { cookie: `sessionKey=${key}` }));
      } catch { /* it expires by itself */ }
    }
    async function webLogout() {
      const run = chain.then(() => endWebSession());
      chain = run.catch(() => undefined);
      await run;
    }

    const seen: DriveMemory = { known: null, insertedAt: new Map() };
    let lastWeb: { logPage: Obj; phyPage: Obj; at: number } | null = null;

    let lastPowerState: string | null = null;
    const RESET = "/redfish/v1/Systems/1/Actions/ComputerSystem.Reset/";
    const powerAction = (id: string, label: string, resetType: string, needs: "On" | "Off", dangerous: boolean, opts: { schedulable?: boolean; downtimeMinutes?: number } = {}) => ({
      id,
      label,
      dangerous,
      schedulable: opts.schedulable ?? false,
      plannedDowntimeMinutes: opts.downtimeMinutes,
      async run() {
        if (lastPowerState && lastPowerState !== needs) {
          throw new Error(`Server is ${lastPowerState.toLowerCase()}, so "${label}" does not apply`);
        }
        ctx.log.warn(`iLO power command: ${resetType}`);
        await send("POST", RESET, { ResetType: resetType });
        return { sent: resetType };
      },
    });

    const members = async (path: string): Promise<Obj[]> => ((await get(path)).Members ?? []) as Obj[];
    const each = async (path: string, limit = 50): Promise<Obj[]> => {
      const out: Obj[] = [];
      for (const m of (await members(path)).slice(0, limit)) out.push(await get(href(m)));
      return out;
    };
    /** The newest n entries and how many the log holds. iLO 4 pages its logs (30 at a time, oldest first); iLO 5 takes $skip. */
    const lastEntries = async (path: string, n = 12) => {
      const page1 = await get(path);
      const listed = (page1.Members ?? []) as Obj[];
      const total = num(page1.Total) ?? num(page1["Members@odata.count"]) ?? listed.length;
      const pages: Obj[] = [page1];
      if (total > listed.length && listed.length > 0) {
        const last = Math.ceil(total / listed.length);
        const firstHref = href(listed[0]);
        const differs = (p: Obj) => ((p.Members ?? []) as Obj[]).length > 0 && href((p.Members as Obj[])[0]) !== firstHref;
        let got: Obj | null = await get(`${path}?page=${last}`).catch(() => null);
        if (got && differs(got)) {
          pages.push(got);
          // a last page with only a few entries: the one before it holds the rest of the newest
          if (((got.Members ?? []) as Obj[]).length < n && last > 2) { const prev = await get(`${path}?page=${last - 1}`).catch(() => null); if (prev && differs(prev)) pages.push(prev); }
        } else {
          got = await get(`${path}?$skip=${Math.max(0, total - n)}`).catch(() => null);
          if (got && differs(got)) pages.push(got);
        }
      }
      const items: Obj[] = [];
      for (const p of pages) {
        if (Array.isArray(p.Items) && p.Items.length) items.push(...(p.Items as Obj[]));
        else for (const m of ((p.Members ?? []) as Obj[]).slice(-n)) items.push(await get(href(m)));
      }
      const seenIds = new Set<string>();
      const unique = items.filter((e) => { const k = String(e.Id ?? e["@odata.id"] ?? Math.random()); if (seenIds.has(k)) return false; seenIds.add(k); return true; });
      const offset = ((store.manager as Obj | undefined)?.clock?.offsetMs ?? 0) as number;
      return { total, entries: newestEntries(unique, n, offset) };
    };

    // Slow-changing data is loaded in the background (one section at a time) and cached, so the 15s poll stays quick.
    const store: Record<string, unknown> = {};
    const loadedAt: Record<string, number> = {};
    /** parts the iLO would not give, since when, and why */
    const problems: Record<string, { since: number; why: string }> = {};
    const sections: { key: string; ttl: number; load: () => Promise<unknown> }[] = [
      {
        key: "manager",
        ttl: 600_000,
        load: async () => {
          const m = await get("/redfish/v1/Managers/1/");
          const nic = (await each("/redfish/v1/Managers/1/EthernetInterfaces/", 1))[0] ?? {};
          // each of these is optional: an older or newer iLO without it simply leaves that line out
          const opt = (path: string) => get(path).catch(() => null);
          const asked = Date.now();
          const dateTime = (await opt("/redfish/v1/Managers/1/DateTime/")) ?? (m.DateTime ? m : null);
          const answered = Date.now();
          const iloNow = Date.parse(String(dateTime?.DateTime ?? ""));
          const network = (await opt("/redfish/v1/Managers/1/NetworkService/")) ?? (await opt("/redfish/v1/Managers/1/NetworkProtocol/"));
          const snmp = await opt("/redfish/v1/Managers/1/SnmpService/");
          const cert = await opt("/redfish/v1/Managers/1/SecurityService/HttpsCert/");
          const media = await each("/redfish/v1/Managers/1/VirtualMedia/", 4).catch(() => null);
          return {
            firmware: m.FirmwareVersion ?? null,
            license: hp(m).License?.LicenseString ?? null,
            licenseType: hp(m).License?.LicenseType ?? null,
            health: m.Status?.Health ?? m.Status?.State ?? null,
            selfTests: ((hp(m).iLOSelfTestResults ?? []) as Obj[]).map((t) => ({
              name: String(t.SelfTestName ?? ""),
              status: String(t.Status ?? ""),
              notes: t.Notes ? String(t.Notes) : null,
            })),
            hostName: nic.HostName ?? null,
            ip: nic.IPv4Addresses?.[0]?.Address ?? null,
            ipOrigin: nic.IPv4Addresses?.[0]?.AddressOrigin ?? null,
            mac: nic.MacAddress ?? null,
            speedMbps: num(nic.SpeedMbps),
            // how far the iLO's clock is from the real time (the iLO stamps its logs with it)
            clock: Number.isFinite(iloNow) ? { offsetMs: Math.round(iloNow - (asked + answered) / 2), ntp: dateTime?.NTPServers ? ((dateTime.NTPServers as unknown[]).map(String).filter((v) => v.trim())) : null, timeZone: dateTime?.TimeZone?.Name ?? null } : null,
            settings: iloSettings({ dateTime, cert, network, snmp, media }),
          };
        },
      },
      {
        key: "storage",
        ttl: 120_000,
        load: async () => {
          const root = await get("/redfish/v1/Systems/1/SmartStorage/");
          const controllers: Obj[] = [];
          const drives: Obj[] = [];
          const logical: LogicalDrive[] = [];
          for (const c of await each("/redfish/v1/Systems/1/SmartStorage/ArrayControllers/", 4)) {
            controllers.push({
              model: c.Model ?? null,
              location: c.Location ?? null,
              firmware: c.FirmwareVersion?.Current?.VersionString ?? null,
              health: c.Status?.Health ?? null,
              serial: c.SerialNumber ?? null,
              cacheMiB: num(c.CacheMemorySizeMiB),
              /** "HBA": the drives go straight to the operating system, there are no RAID volumes */
              mode: c.CurrentOperatingMode ?? hp(c).CurrentOperatingMode ?? null,
            });
            const logicalLink = link(c, "LogicalDrives");
            if (logicalLink) {
              try {
                for (const l of await each(logicalLink, 16)) logical.push(parseLogicalDrive(l, `Logical drive ${logical.length + 1}`));
              } catch { /* older firmware has no volume list; the physical drives are still shown */ }
            }
            const drivesLink = link(c, "PhysicalDrives");
            if (!drivesLink) continue;
            for (const d of await each(drivesLink, 32)) {
              drives.push({
                location: d.Location ?? null,
                model: d.Model ?? null,
                serial: d.SerialNumber ?? null,
                media: d.MediaType ?? null,
                protocol: d.InterfaceType ?? null,
                capacityGB: num(d.CapacityGB) ?? (num(d.CapacityMiB) !== null ? Math.round(((d.CapacityMiB as number) * 1048576) / 1e9) : null),
                health: d.Status?.Health ?? null,
                tempC: ((t) => (t !== null && t > 0 && t < 120 ? t : null))(num(d.CurrentTemperatureCelsius)),
                rpm: num(d.RotationalSpeedRpm),
                linkMbps: num(d.InterfaceSpeedMbps),
                firmware: d.FirmwareVersion?.Current?.VersionString ?? null,
                powerOnHours: num(d.PowerOnHours),
                ssdWearPct: num(d.SSDEnduranceUtilizationPercentage),
                reasons: ((d.DiskDriveStatusReasons ?? []) as string[]).filter((r) => !/^(none|ok)$/i.test(r)),
                iloErrors: iloErrorsOf(d),
                role: USE_ROLE[String(d.DiskDriveUse)] ?? undefined,
              });
              const x = drives[drives.length - 1];
              x.state = stateFromReasons(x.reasons) ?? undefined;
              if (x.serial && x.iloErrors) history.record(keyOf(String(x.serial)), { iloUncorrected: x.iloErrors.read + x.iloErrors.write });
            }
          }
          // The web pages add the state and role of each drive and what is rebuilding; without them the Redfish view is shown as it is.
          let logPage = await web("/json/health_drives");
          let phyPage = logPage ? await web("/json/health_phy_drives", "phy_drive_arrays") : null;
          const now = Date.now();
          if (logPage && phyPage) lastWeb = { logPage, phyPage, at: now };
          else if (lastWeb && now - lastWeb.at < 15 * 60_000) ({ logPage, phyPage } = lastWeb); // a short hiccup does not hide a rebuild or a failed drive
          const merged = mergeWebDrives({ logical, drives }, logPage, phyPage);
          // A drive that appears while Lumina is watching is new: it is pointed out for a day. While the web pages are missing, the
          // drives only they list are kept as known, so they do not come back as "new" when the pages return.
          const ids = merged.drives.map((d) => String(d.serial ?? d.location));
          noteNewDrives(seen, phyPage || !seen.known ? ids : [...new Set([...seen.known, ...ids])], now);
          for (const d of merged.drives) d.insertedAt = seen.insertedAt.get(String(d.serial ?? d.location)) ?? null;
          return { health: root.Status?.Health ?? null, controllers, logical: merged.logical, drives: merged.drives, webDetail: Boolean(phyPage) };
        },
      },
      {
        key: "network",
        ttl: 60_000,
        load: async () => {
          // iLO 4 keeps them under NetworkAdapters; iLO 5 under BaseNetworkAdapters.
          let list: Obj[] = [];
          for (const path of ["/redfish/v1/Systems/1/NetworkAdapters/", "/redfish/v1/Systems/1/BaseNetworkAdapters/"]) {
            try { list = await each(path, 8); } catch { list = []; }
            if (list.length) break;
          }
          return list.map((a) => ({
            name: a.Name ?? "Network adapter",
            firmware: a.Firmware?.Current?.VersionString ?? null,
            ports: ((a.PhysicalPorts ?? []) as Obj[]).map((p) => ({
              name: hp(p).StructuredName ?? p.Name ?? "port",
              mac: p.MacAddress ?? null,
              speedMbps: num(p.SpeedMbps),
              fullDuplex: p.FullDuplex ?? null,
              health: p.Status?.Health ?? null,
              state: p.Status?.State ?? null,
              ips: ((p.IPv4Addresses ?? []) as Obj[]).map((x) => x.Address).filter((x) => x && x !== "0.0.0.0"),
              team: hp(p).Team || null,
              goodRx: num(hp(p).GoodReceives),
              badRx: num(hp(p).BadReceives),
              goodTx: num(hp(p).GoodTransmits),
              badTx: num(hp(p).BadTransmits),
            })),
          }));
        },
      },
      {
        key: "processors",
        ttl: 1_800_000,
        load: async () =>
          (await each("/redfish/v1/Systems/1/Processors/", 8)).map((p) => ({
            socket: p.Socket ?? p.Id ?? null,
            model: p.Model ?? null,
            cores: num(p.TotalCores),
            threads: num(p.TotalThreads),
            maxMHz: num(p.MaxSpeedMHz),
            // MaxSpeedMHz is what the socket allows (4000 on a 2.0 GHz Xeon); the chip's own speed is RatedSpeedMHz
            ratedMHz: num(hp(p).RatedSpeedMHz) ?? num(p.OperatingSpeedMHz) ?? null,
            l3KB: num(((hp(p).Cache ?? []) as Obj[]).find((c) => /L3/i.test(String(c.Name ?? "")))?.InstalledSizeKB),
            health: p.Status?.Health ?? null,
          })),
      },
      {
        key: "dimms",
        ttl: 1_800_000,
        load: async () => {
          const coll = await get("/redfish/v1/Systems/1/Memory/");
          const list: Obj[] = [];
          for (const m of ((coll.Members ?? []) as Obj[]).slice(0, 48)) list.push(await get(href(m)));
          const dimms = list
            .filter((d) => d.Status?.State !== "Absent" && hp(d).DIMMStatus !== "NotPresent" && d.DIMMStatus !== "NotPresent")
            .map((d) => ({
              slot: d.SocketLocator ?? d.DeviceLocator ?? d.Name ?? d.Id,
              sizeGB: d.SizeMB ? d.SizeMB / 1024 : d.CapacityMiB ? d.CapacityMiB / 1024 : null,
              type: d.DIMMType ?? d.MemoryDeviceType ?? null,
              technology: d.DIMMTechnology ?? hp(d).DIMMTechnology ?? d.BaseModuleType ?? null,
              mhz: num(d.MaximumFrequencyMHz) ?? num(d.OperatingSpeedMhz) ?? num(d.AllowedSpeedsMHz?.[0]),
              rank: num(d.Rank) ?? num(d.RankCount),
              ecc: d.ErrorCorrection ?? null,
              status: d.DIMMStatus ?? hp(d).DIMMStatus ?? null,
              /** what to order when it has to be replaced */
              part: String(d.PartNumber ?? hp(d).PartNumber ?? "").trim() || null,
            }));
          return { dimms, mode: hp(coll).AmpModeActive ?? null };
        },
      },
      { key: "iml", ttl: 120_000, load: () => lastEntries("/redfish/v1/Systems/1/LogServices/IML/Entries/", 20) },
      { key: "iel", ttl: 120_000, load: () => lastEntries("/redfish/v1/Managers/1/LogServices/IEL/Entries/", 40) },
      {
        key: "firmware",
        ttl: 1_800_000,
        load: async () => {
          // iLO 4 lists every part (system ROM, the backup ROM, iLO, NIC, Smart Array, power supplies) here
          const full = firmwareList(await get("/redfish/v1/Systems/1/FirmwareInventory/").catch(() => null));
          if (full.length) return full;
          const fw = (hp(await get("/redfish/v1/Chassis/1/")).Firmware ?? {}) as Obj;
          const fromChassis = Object.entries(fw)
            .map(([k, v]) => ({
              name: k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2"),
              version: String((v as Obj)?.Current?.VersionString ?? ""),
            }))
            .filter((f) => f.version);
          if (fromChassis.length > 0) return fromChassis;
          // iLO 5 lists firmware in the standard update service instead.
          return (await each("/redfish/v1/UpdateService/FirmwareInventory/", 60))
            .map((f) => ({ name: String(f.Name ?? f.Id ?? "firmware"), version: String(f.Version ?? "") }))
            .filter((f) => f.version);
        },
      },
    ];

    let refreshing = false;
    async function refreshSlow() {
      if (refreshing) return;
      refreshing = true;
      try {
        for (const s of sections) {
          if (disposed) return;
          if (Date.now() - (loadedAt[s.key] ?? 0) < s.ttl) continue;
          try {
            store[s.key] = await s.load();
            loadedAt[s.key] = Date.now();
            delete problems[s.key];
          } catch (err) {
            problems[s.key] = { since: problems[s.key]?.since ?? Date.now(), why: msg(err) };
            loadedAt[s.key] = Date.now() - s.ttl + 30_000;
            ctx.log.warn(`iLO section "${s.key}" failed`, err);
          }
        }
      } finally {
        refreshing = false;
      }
    }

    return {
      async poll() {
        try {
          const power = await get("/redfish/v1/Chassis/1/Power/");
          const thermal = await get("/redfish/v1/Chassis/1/Thermal/");
          const system = await get("/redfish/v1/Systems/1/");
          healthy = true;
          lastPowerState = system.PowerState ?? null;
          void refreshSlow();

          const pc = (power.PowerControl ?? [])[0] ?? {};
          const sys = hp(system);
          const processors = (store.processors ?? null) as Obj[] | null;
          const mem = (store.dimms ?? null) as { dimms: Obj[]; mode: string | null } | null;
          const dimms = mem?.dimms ?? null;
          const supplies = ((power.PowerSupplies ?? []) as Obj[]).map((s) => ({
            name: hp(s).BayNumber ? `Bay ${hp(s).BayNumber}` : (s.Name ?? "PSU"),
            model: s.Model ?? null,
            serial: s.SerialNumber ?? null,
            firmware: s.FirmwareVersion ?? null,
            inputV: num(s.LineInputVoltage),
            outputW: num(s.LastPowerOutputWatts),
            avgW: num(hp(s).AveragePowerOutputWatts),
            mismatched: hp(s).Mismatched === true,
            maxW: num(hp(s).MaxPowerOutputWatts),
            capacityW: num(s.PowerCapacityWatts),
            health: s.Status?.Health ?? null,
            state: s.Status?.State ?? null,
          }));
          const fans = ((thermal.Fans ?? []) as Obj[])
            .filter((f) => f.Status?.State !== "Absent")
            .map((f) => ({
              name: f.FanName ?? f.Name ?? "fan",
              reading: f.CurrentReading ?? f.Reading ?? null,
              units: f.Units ?? f.ReadingUnits ?? "Percent",
              health: f.Status?.Health ?? null,
            }));
          const on = system.PowerState === "On";
          return {
            model: system.Model ?? null,
            serial: system.SerialNumber ?? null,
            sku: system.SKU ?? null,
            hostName: system.HostName ?? null,
            powerState: system.PowerState ?? null,
            health: rollup(system.Status),
            healthParts: healthComponents(system),
            indicatorLed: system.IndicatorLED ?? null,
            postState: sys.PostState ?? null,
            bios: system.BiosVersion ?? null,
            provisioning: sys.IntelligentProvisioningVersion ?? null,
            powerRegulator: sys.PowerRegulatorMode ?? null,
            hostOs: sys.HostOS?.OsName ? { name: sys.HostOS.OsName as string, description: (sys.HostOS.OsSysDescription as string) ?? null } : null,
            tpm: sys.TrustedModules?.[0]?.Status ?? null,
            smartBattery: ((sys.Battery ?? []) as Obj[]).map((b) => ({
              model: b.ProductName?.trim() ?? b.Model ?? "Battery",
              health: b.Condition ?? null,
              maxCapW: num(b.MaxCapWatts),
              firmware: b.FirmwareVersion ?? null,
            })),
            cpu: {
              count: num(system.ProcessorSummary?.Count),
              model: system.ProcessorSummary?.Model ?? null,
              health: rollup(system.ProcessorSummary?.Status),
              processors,
            },
            memory: {
              totalGiB: num(system.MemorySummary?.TotalSystemMemoryGiB),
              health: rollup(system.MemorySummary?.Status),
              dimms,
              mode: mem?.mode ?? null,
            },
            power: {
              nowW: pc.PowerConsumedWatts ?? null,
              avgW: pc.PowerMetrics?.AverageConsumedWatts ?? null,
              minW: pc.PowerMetrics?.MinConsumedWatts ?? null,
              maxW: pc.PowerMetrics?.MaxConsumedWatts ?? null,
              capacityW: pc.PowerCapacityWatts ?? null,
              intervalMin: num(pc.PowerMetrics?.IntervalInMin),
              /** what the server does when mains power comes back after a cut: PowerOn, RestoreLastState or Off */
              autoOn: sys.PowerAutoOn ?? null,
              redundancy: ((power.Redundancy ?? []) as Obj[])[0]?.Mode ?? null,
            },
            supplies,
            temperatures: ((thermal.Temperatures ?? []) as Obj[])
              .filter((t) => typeof t.ReadingCelsius === "number")
              .map((t) => ({
                name: t.Name ?? "sensor",
                celsius: t.ReadingCelsius as number,
                criticalC: t.UpperThresholdCritical || null,
                context: t.PhysicalContext ?? null,
                health: t.Status?.Health ?? null,
              })),
            fans,
            /** parts that were there in the last three days and are not listed now, by kind */
            gone: partsGone(on ? { fans: fans.map((f) => String(f.name)), supplies: supplies.map((x) => String(x.name)), dimms: dimms?.map((m) => String(m.slot ?? m.name)) ?? null } : {}),
            ilo: store.manager ?? null,
            storage: withSmart(store.storage as Obj | undefined),
            network: store.network ?? null,
            firmware: store.firmware ?? null,
            logs: {
              iml: ((store.iml as { entries: LogEntry[] } | undefined)?.entries) ?? null,
              iel: ((store.iel as { entries: LogEntry[] } | undefined)?.entries) ?? null,
              imlTotal: (store.iml as { total: number } | undefined)?.total ?? null,
              ielTotal: (store.iel as { total: number } | undefined)?.total ?? null,
            },
            // One slow answer is nothing to tell: the last good reading is still shown, and the part is asked again half a minute later.
            warnings: Object.entries(problems).filter(([k, v]) => Date.now() - v.since >= (store[k] === undefined ? 90_000 : 900_000)).map(([k, v]) => `${SECTION_NAME[k] ?? k}: ${v.why}`),
          };
        } catch (err) {
          healthy = false;
          throw err;
        }
      },
      async status() {
        return healthy ? "connected" : "disconnected";
      },
      alerts(d: Obj) {
        const out: AlertCondition[] = [];
        const bad = (h: string | null | undefined) => !!h && h !== "OK" && h !== "Ok";
        // the iLO grades its parts itself: "Warning" means still working but needing a look, anything else is worse
        const grade = (h: string | null | undefined): AlertCondition["severity"] => (/^(warning|degraded)$/i.test(h ?? "") ? "warning" : "critical");
        if (d.powerState && d.powerState !== "On") out.push({ key: "power-off", severity: "warning", title: "Server is powered off", detail: `Power state: ${d.powerState}` });
        if (bad(d.cpu?.health)) out.push({ key: "cpu-health", severity: grade(d.cpu.health), title: "Processor health problem", detail: d.cpu.health });
        for (const b of d.smartBattery ?? []) if (bad(b.health)) out.push({ key: "smart-battery", severity: "warning", title: "Smart Storage battery problem", detail: b.health });
        for (const t of d.temperatures ?? []) {
          if (!t.criticalC) continue;
          if (t.celsius >= t.criticalC) out.push({ key: `temp:${t.name}`, severity: "critical", title: `${t.name} is at critical temperature`, detail: `${t.celsius}°C (limit ${t.criticalC}°C)` });
          else if (t.celsius >= t.criticalC * 0.9) out.push({ key: `temp:${t.name}`, severity: "warning", title: `${t.name} is running hot`, detail: `${t.celsius}°C (limit ${t.criticalC}°C)` });
        }
        const pctFans = ((d.fans ?? []) as { reading: number | null; units: string }[]).filter((f) => f.units === "Percent" && typeof f.reading === "number");
        if (pctFans.length && pctFans.reduce((a, f) => a + (f.reading as number), 0) / pctFans.length >= 80) {
          out.push({ key: "fans-high", severity: "warning", title: "Fans are running hard", detail: "Average fan speed is 80% or more: check airflow, dust and room temperature" });
        }
        for (const f of d.fans ?? []) if (bad(f.health)) out.push({ key: `fan:${f.name}`, severity: grade(f.health), title: `${f.name} has a problem`, detail: f.health });
        for (const p of d.supplies ?? []) if (bad(p.health)) out.push({ key: `psu:${p.name}`, severity: grade(p.health), title: `Power supply ${p.name} has a problem`, detail: p.health });
        for (const c of d.storage?.controllers ?? []) if (bad(c.health)) out.push({ key: `controller:${c.location}`, severity: grade(c.health), title: `Storage controller ${c.model ?? ""} has a problem`, detail: c.health });
        const volumes = (d.storage?.logical ?? []) as (LogicalDrive & { members?: string[]; rebuildingOn?: string[] })[];
        const allDrives = (d.storage?.drives ?? []) as Obj[];
        // in HBA mode the controller builds no arrays: "not part of any array" would sound as if something were wrong
        const passThrough = !volumes.length && ((d.storage?.controllers ?? []) as Obj[]).some((c) => /hba/i.test(c.mode ?? ""));
        const describe = (x: Obj) => [x.model, x.capacityGB !== null && x.capacityGB !== undefined ? `${x.capacityGB} GB` : null, x.serial ? `serial ${x.serial}` : null].filter(Boolean).join(", ");
        for (const [n, l] of volumes.entries()) {
          const failedIn = allDrives.filter((x) => x.volume === l.name && driveVerdict(x) === "failed").map((x) => `bay ${x.location}`);
          if (l.rebuilding) {
            out.push({
              key: `logical:${n}`, severity: "warning", title: `RAID volume "${l.name}" (${l.raid ?? "RAID"}) is rebuilding`,
              detail: [l.rebuildingOn?.length ? `Rebuilding onto the drive in bay ${l.rebuildingOn.join(", ")}` : null, l.percent !== null ? `${l.percent}% done` : null, "It has no full redundancy until it finishes; do not pull another drive"].filter(Boolean).join(". "),
            });
          } else if (bad(l.health)) {
            out.push({
              key: `logical:${n}`, severity: l.health === "Warning" ? "warning" : "critical", title: `RAID volume "${l.name}" (${l.raid ?? "RAID"}) is ${l.state.toLowerCase()}`,
              detail: [failedIn.length ? `Failed drive in ${failedIn.join(", ")}` : null, l.capacityGiB !== null ? `${l.capacityGiB} GiB` : null, ...l.reasons].filter(Boolean).join(". ") || undefined,
            });
          }
        }
        for (const x of allDrives) {
          const id = x.serial ?? x.location;
          const vol = x.volume ? volumes.find((l) => l.name === x.volume) : undefined;
          const inVolume = vol ? `Part of "${vol.name}" (${vol.raid ?? "RAID"})` : x.role === "Spare" ? "A spare drive" : x.role === "Unassigned" && !passThrough ? "Not part of any array" : null;
          const verdict = driveVerdict(x);
          if (verdict === "failed") {
            out.push({ key: `drive:${id}`, severity: "critical", title: `Drive in bay ${x.location ?? "?"} has failed`, detail: [describe(x), inVolume, vol ? "that volume has lost redundancy: replace this drive" : "replace this drive", ...(x.reasons ?? [])].filter(Boolean).join(". ") });
          } else if (verdict === "predicted") {
            out.push({ key: `drive:${id}`, severity: "warning", title: `Drive in bay ${x.location ?? "?"} is predicted to fail`, detail: [describe(x), inVolume, "It still works, but the drive itself reports it is wearing out: plan a replacement"].filter(Boolean).join(". ") });
          } else if (verdict === "problem") {
            out.push({ key: `drive:${id}`, severity: "warning", title: `Drive in bay ${x.location ?? "?"} needs a look`, detail: [describe(x), inVolume, `The iLO marks it "${x.health}" without saying why: see its Storage page`].filter(Boolean).join(". ") });
          } else if (verdict === "other") {
            out.push({ key: `drive:${id}`, severity: "warning", title: `Drive in bay ${x.location ?? "?"}: ${String(x.state).toLowerCase()}`, detail: [describe(x), inVolume].filter(Boolean).join(". ") });
          } else if (x.tempC !== null && x.tempC !== undefined && x.tempC >= 55) out.push({ key: `drive-temp:${id}`, severity: "warning", title: `Drive ${x.location ?? ""} is hot`, detail: `${x.tempC}°C` });
          if (x.insertedAt) out.push({ key: `drive-new:${id}`, severity: "info", title: `New drive in bay ${x.location ?? "?"}`, detail: [describe(x), x.state === "Rebuilding" ? "The array is rebuilding onto it" : inVolume].filter(Boolean).join(". ") });
          // A drive's own error counters show wear long before the controller calls it anything but OK. Bad sectors and age come from
          // the server over SSH; an iLO 5 counts the reads and writes that could not be recovered itself.
          const sm = x.smart as SmartDrive | null | undefined;
          const counts = driveCounts(x);
          if (counts) {
            const { level, facts } = driveWear(counts);
            const age = driveAge(sm?.powerOnHours);
            const controllerSays = x.health === "OK" || x.health === "Ok" ? "The RAID controller still reports it OK" : null;
            // Proxmox reads the same counters of a disk it sees directly. This one also knows the bay, so it does the telling.
            const same = sm ? { ids: diskIds("disk", { serial: x.serial, wwn: sm.wwn }), weight: 2 } : undefined;
            const osName = sm?.via === "direct" && sm.device ? `The server calls it ${sm.device}` : null;
            if (sm?.passed === false) {
              out.push({ key: `drive-smart:${id}`, severity: "critical", same, title: `Drive in bay ${x.location ?? "?"} reports that it is failing`, detail: [describe(x), "Its own health check (SMART) failed", facts || null, osName, inVolume, "Replace this drive"].filter(Boolean).join(". ") });
            } else if (level === "many") {
              out.push({ key: `drive-smart:${id}`, severity: "warning", same, title: `Drive in bay ${x.location ?? "?"} is wearing out`, detail: [describe(x), facts, age, osName, passThrough ? null : controllerSays, inVolume, vol ? "Plan a replacement before another drive in this volume fails" : "Plan a replacement"].filter(Boolean).join(". ") });
            } else if (level === "few") {
              out.push({ key: `drive-smart:${id}`, severity: "info", same, title: `Drive in bay ${x.location ?? "?"}: ${facts}`, detail: [describe(x), age, osName, inVolume, "A few are normal for an old drive; a growing count is the warning sign"].filter(Boolean).join(". ") });
            }
          }
          const trend = x.smartTrend as CountTrend | null | undefined;
          if (trend?.rise) {
            out.push({
              key: `drive-growth:${id}`, severity: "warning", rev: riseRev(trend), same: sm ? { ids: diskIds("growth", { serial: x.serial, wwn: sm.wwn }), weight: 2 } : undefined, title: `Drive in bay ${x.location ?? "?"} is getting worse`,
              detail: [`In the last 7 days: ${describeRise(trend.rise)}`, describe(x), inVolume, "A drive whose errors keep growing usually fails: plan its replacement"].filter(Boolean).join(". "),
            });
          }
        }
        for (const m of d.memory?.dimms ?? []) {
          if (!m.status || /^(GoodInUse|GoodPartiallyInUse|Absent|NotPresent|PresentSpare)$/.test(m.status)) continue;
          const what = [m.sizeGB ? `${m.sizeGB} GB` : null, m.type, m.part ? `part ${m.part}` : null].filter(Boolean).join(" ");
          const degraded = /^degraded$/i.test(m.status);
          out.push({
            key: `dimm:${m.slot}`, severity: grade(d.memory?.health === "Critical" ? "Critical" : "Warning"),
            title: degraded ? `Memory module ${m.slot} is degraded` : `Memory module ${m.slot} has a problem`,
            detail: [what || null, degraded ? "The server still uses it, but it had to correct more memory errors than HPE allows, which is an early sign of failure. Plan to replace it" : `The iLO says: ${String(m.status).replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()}`].filter(Boolean).join(". "),
          });
        }
        for (const t of d.ilo?.selfTests ?? []) {
          if (t.status !== "OK" && t.status !== "Informational") out.push({ key: `ilo-selftest:${t.name}`, severity: "warning", title: `iLO self-test failed: ${t.name}`, detail: t.notes ?? t.status });
        }
        const off = d.ilo?.clock?.offsetMs;
        if (typeof off === "number" && Math.abs(off) > 5 * 60_000) {
          const h = Math.abs(off) / 3600_000;
          const amount = h >= 1 ? `${Math.round(h * 10) / 10} h` : `${Math.round(Math.abs(off) / 60_000)} min`;
          const whole = Math.round(off / 3600_000);
          const zoneSlip = whole !== 0 && Math.abs(off - whole * 3600_000) < 180_000;
          out.push({ key: "ilo-clock", severity: "info", title: `iLO clock is ${amount} ${off > 0 ? "ahead" : "behind"}`, detail: `${zoneSlip ? `It looks set to local time while its time zone is ${d.ilo.clock.timeZone ?? "UTC"}. ` : ""}${d.ilo.clock.ntp && d.ilo.clock.ntp.length ? "Its time servers do not keep it right" : "No time server is set on the iLO"}. Lumina corrects the times of the iLO's logs it shows; on the iLO, set a time server and your time zone under Network, SNTP` });
        }
        const recent = Date.now() - NEWS_MS, settled: string[] = [];
        for (const e of d.logs?.iml ?? []) {
          if ((e.severity === "Critical" || e.severity === "Warning") && e.time) {
            // after three days it is not news any more; nobody said that it was fixed, so it is closed without a word
            if (!(Date.parse(e.time) > recent)) { settled.push(`iml:${e.id}`); continue; }
            // the log remembers a fault for good; when the part it names is fine by now, the entry is history and not a problem.
            // (Unless parts are missing: what is left of the fans may well be fine.)
            const part = PARTS_IN_LOG.find(([re]) => re.test(String(e.message)));
            const gone = part ? ((d.gone?.[part[2]] ?? []) as string[]) : [];
            if (part && !gone.length && part[1](d)) { settled.push(`iml:${e.id}`); continue; }
            out.push({ key: `iml:${e.id}`, severity: e.severity === "Critical" ? "critical" : "warning", title: "Hardware log entry", detail: `${e.message.slice(0, 200)}${gone.length ? `. No longer there: ${gone.join(", ")}` : ""}` });
          }
        }
        // Parts the iLO would not give (an older or newer iLO, a missing licence, a timeout) are listed instead of silently left blank.
        const missing = ((d.warnings ?? []) as string[]).map((w) => { const i = w.indexOf(": "); return i > 0 ? { part: w.slice(0, i), why: w.slice(i + 2) } : { part: w, why: "" }; });
        if (missing.length) {
          const parts = missing.map((m) => m.part);
          out.push({
            key: "read-failed:parts", severity: "info", title: missing.length === 1 ? `The iLO does not give ${parts[0]}` : `The iLO does not give ${missing.length} parts of its data`,
            detail: [missing.length > 1 ? `${parts.join(", ")}.` : "", [...new Set(missing.map((m) => m.why))].join("; ")].filter(Boolean).join(" ").slice(0, 300),
          });
        }
        // "Memory: Warning" and "Server health: Warning" are how the iLO sums up a problem. When the part itself is already reported,
        // the sum is the same problem again: it is left out, and closed without a "fixed" message when the cause turns up later.
        const covered: string[] = [...settled];
        const has = (...prefixes: string[]) => out.some((c) => c.severity !== "info" && prefixes.some((x) => c.key.startsWith(x)));
        if (bad(d.memory?.health)) {
          if (has("dimm:")) covered.push("memory-health");
          else if (d.memory.dimms) out.push({ key: "memory-health", severity: grade(d.memory.health), title: "Memory health problem", detail: `${d.memory.health}. The iLO does not say which module` });
        }
        if (bad(d.health)) {
          const CAUSES: [RegExp, string[]][] = [
            [/^memory/i, ["dimm:", "memory-health"]], [/battery/i, ["smart-battery"]], [/storage/i, ["drive:", "logical:", "controller:", "smart-battery"]], [/^fan/i, ["fan:"]],
            [/^power suppl/i, ["psu:"]], [/^temperature/i, ["temp:"]], [/^processor/i, ["cpu-health"]],
          ];
          const parts = ((d.healthParts ?? []) as { name: string; health: string }[]).filter((x) => bad(x.health));
          const HARDWARE = ["dimm:", "memory-health", "drive:", "logical:", "controller:", "smart-battery", "fan:", "psu:", "temp:", "cpu-health"];
          // "Bios Or Hardware Health" and an iLO that names no part at all only say that something is wrong somewhere
          const explained = (name: string) => has(...(CAUSES.find(([re]) => re.test(name))?.[1] ?? (/bios|hardware/i.test(name) ? HARDWARE : ["-"])));
          if (parts.length ? parts.every((x) => explained(x.name)) : has(...HARDWARE)) covered.push("server-health");
          else {
            const left = parts.filter((x) => !explained(x.name)).map((x) => `${x.name}: ${x.health}`);
            out.unshift({ key: "server-health", severity: grade(d.health), title: `Server health is ${d.health}`, detail: left.length ? `Reported by iLO: ${left.join(", ")}` : (d.model ?? undefined) });
          }
        }
        const unknown: string[] = [];
        // the summary comes at once, the modules it is about a moment later: until then "memory" is not a finding of its own
        if (!d.memory?.dimms) unknown.push("memory-health");
        if (!d.storage) unknown.push("drive:", "drive-smart:", "drive-growth:", "drive-temp:", "drive-new:", "controller:", "logical:");
        // set up for drive health, but nothing read yet (just after a start) or not for a day: that is not "the errors are gone"
        if (d.storage?.smartRead && !(d.storage.drives as Obj[]).some((x) => x.smart)) unknown.push("drive-smart:");
        if (!d.memory?.dimms) unknown.push("dimm:");
        if (!d.logs?.iml) unknown.push("iml:");
        if (!d.ilo) unknown.push("ilo-selftest:");
        return { conditions: out, unknown, covered };
      },
      readings(d: Obj) {
        const out: Reading[] = [];
        if (typeof d.power?.nowW === "number") out.push({ key: "power", label: "Power draw", kind: "power", unit: "W", value: d.power.nowW });
        const temps = (d.temperatures ?? []) as { name: string; celsius: number | null; health: string | null }[];
        // the same sensor metrics() keeps as "temp:inlet", so its earlier history counts (other sensors, like a power supply's inlet, keep their own name)
        const inlet = temps.find((t) => /inlet/i.test(t.name));
        for (const t of temps) {
          // sensors of parts that are not fitted report 0 °C and no health
          if (typeof t.celsius === "number" && (t.health !== null || t.celsius > 0)) out.push({ key: t === inlet ? "temp:inlet" : `sensor:${t.name}`, label: t.name, kind: "temperature", unit: "°C", value: t.celsius });
        }
        for (const f of (d.fans ?? []) as { name: string; reading: number | null; units: string }[]) {
          if (typeof f.reading === "number") out.push({ key: `fan:${f.name}`, label: f.name, kind: "fan", unit: f.units === "Percent" ? "%" : "rpm", value: f.reading });
        }
        for (const p of (d.supplies ?? []) as { name: string; inputV: number | null; outputW: number | null }[]) {
          if (typeof p.inputV === "number" && p.inputV > 0) out.push({ key: `psu:${p.name}:in`, label: `Power supply ${p.name}, input`, kind: "voltage", unit: "V", value: p.inputV });
          if (typeof p.outputW === "number") out.push({ key: `psu:${p.name}:out`, label: `Power supply ${p.name}, output`, kind: "power", unit: "W", value: p.outputW });
        }
        for (const x of (d.storage?.drives ?? []) as { location: string; model: string | null; tempC: number | null }[]) {
          if (typeof x.tempC === "number") out.push({ key: `drive:${x.location}`, label: `Drive ${x.location}${x.model ? ` (${x.model})` : ""}`, kind: "temperature", unit: "°C", value: x.tempC });
        }
        return out;
      },
      metrics(d: Obj) {
        const m: Record<string, number> = {};
        if (typeof d.power?.nowW === "number") m["power"] = d.power.nowW;
        const temps = (d.temperatures ?? []) as { name: string; celsius: number }[];
        if (temps.length) m["temp:max"] = Math.max(...temps.map((t) => t.celsius));
        const inlet = temps.find((t) => /inlet/i.test(t.name));
        if (inlet) m["temp:inlet"] = inlet.celsius;
        const fans = ((d.fans ?? []) as { reading: number | null; units: string }[]).filter((f) => f.units === "Percent" && typeof f.reading === "number");
        if (fans.length) {
          m["fan:avg"] = fans.reduce((a, f) => a + (f.reading as number), 0) / fans.length;
          m["fan:max"] = Math.max(...fans.map((f) => f.reading as number));
        }
        const dt = ((d.storage?.drives ?? []) as { tempC: number | null }[]).map((x) => x.tempC).filter((x): x is number => typeof x === "number");
        if (dt.length) m["drive-temp:max"] = Math.max(...dt);
        return m;
      },
      actions: [
        powerAction("power-on", "Power on", "On", "Off", false, { schedulable: true }),
        powerAction("shutdown", "Shut down (graceful)", "PushPowerButton", "On", true, { schedulable: true, downtimeMinutes: 30 }),
        powerAction("restart", "Restart (hard reset)", "ForceRestart", "On", true, { downtimeMinutes: 30 }),
        powerAction("force-off", "Force off", "ForceOff", "On", true, { downtimeMinutes: 30 }),
        {
          id: "web-status-test",
          label: "Test reading the RAID rebuild status (for troubleshooting)",
          minRole: "admin" as const,
          dangerous: false,
          async run() {
            await webLogout();
            webOffUntil = 0;
            trace.length = 0;
            const page = await web("/json/health_drives");
            const volumes = ((page?.log_drive_arrays ?? []) as Obj[]).flatMap((a) => (a.logical_drives ?? []) as Obj[]).map((v) => ({ name: v.name, status: v.status, logStatus: v.log_status }));
            return { worked: volumes.length > 0, volumes, steps: [...trace] };
          },
        },
        {
          id: "read-smart",
          label: "Read drive health now",
          dangerous: false,
          async run() {
            if (!smartTarget) throw new Error("Set the server address in this device's settings first");
            await readSmart();
            if (smart.error) throw new Error(smart.error);
            return { drives: smart.bySerial.size, at: smart.at };
          },
        },
        {
          id: "forget-ssh-host",
          label: "Forget the server's SSH identity (after reinstalling the server)",
          minRole: "admin" as const,
          dangerous: true,
          async run() {
            if (!smartTarget) throw new Error("No server address is set for this device");
            const removed = await forgetSshHost(smartTarget);
            void readSmart();
            return { removed };
          },
        },
        {
          id: "storage-raw",
          label: "Show the raw RAID data (for troubleshooting)",
          minRole: "admin" as const,
          dangerous: false,
          async run() {
            const out: Obj[] = [];
            for (const c of await each("/redfish/v1/Systems/1/SmartStorage/ArrayControllers/", 4)) {
              const lv = link(c, "LogicalDrives");
              const pd = link(c, "PhysicalDrives");
              out.push({ controller: c.Model ?? null, status: c.Status ?? null, logical: lv ? await each(lv, 16) : null, physical: pd ? await each(pd, 32) : null });
            }
            return out;
          },
        },
      ],
      async dispose() {
        disposed = true;
        if (smartTimer) clearTimeout(smartTimer);
        await webLogout();
        const run = chain.then(() => closeSession());
        chain = run.catch(() => undefined);
        await run;
      },
    };
  },
});
