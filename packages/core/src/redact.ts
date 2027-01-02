import { sha256 } from "./crypto.js";
import type { InstanceState } from "./registry.js";

type Obj = Record<string, any>;

/**
 * Kinds of devices whose data redactData() knows how to clean. A device of another Lumina can be of a kind this version has never
 * heard of; what such a one holds is not shown to visitors. (A test compares this list with the modules there are.)
 */
export const FOR_VISITORS = new Set(["proxmox", "ilo4", "ilo-snmp", "apcupsd", "uptime-kuma", "cloudflare", "netcheck", "snmp", "omada", "tplink-router"]);

/**
 * What an anonymous viewer is allowed to see. Status and numbers stay; anything that identifies hardware, internal addresses
 * or who did what (logs, serials, MACs, URLs, raw error text) is removed. Shapes are kept so the UI never breaks on missing fields.
 */
function redactData(moduleId: string, d: Obj): Obj {
  switch (moduleId) {
    case "proxmox":
      return {
        ...d,
        tokenIsAdmin: null,
        // addresses and notes inside guests stay with signed-in users; so do the kernel and package versions (they say what is unpatched)
        guests: (d.guests ?? []).map((g: Obj) => ({ ...g, consoleUrl: null, ips: null, offBy: null, setup: null, may: undefined, clock: undefined, limit: g.limit ? { ...g.limit, note: null, owner: null, by: null, problem: null, mailProblem: null } : undefined, snapshots: g.snapshots ? (g.snapshots as Obj[]).map((x) => ({ ...x, name: "snapshot", description: null })) : g.snapshots })),
        nodes: (d.nodes ?? []).map((n: Obj) => ({ ...n, ssl_fingerprint: undefined, details: n.details && { ...n.details, kernel: null, kernelState: n.details.kernelState ? { running: "", installed: "", rebootNeeded: n.details.kernelState.rebootNeeded } : null, updates: n.details.updates ? { count: n.details.updates.count, list: [] } : null } })),
        disks: (d.disks ?? []).map((k: Obj) => ({ ...k, serial: null, wwn: null })),
        zfs: d.zfs ? (d.zfs as Obj[]).map((z) => ({ ...z, problems: [], devices: (z.devices ?? []).map((v: Obj) => (v.kind === "disk" ? { ...v, name: "disk" } : v)) })) : d.zfs,
        network: [],
        tasks: [],
        log: [],
        backups: (d.backups ?? []).map((b: Obj) => ({ ...b, target: "", comment: null })),
        warnings: [],
      };
    case "ilo4":
      return {
        ...d,
        serial: null,
        hostOs: null,
        supplies: (d.supplies ?? []).map((s: Obj) => ({ ...s, serial: null })),
        // the iLO's security settings (IPMI, SNMP community, certificate) say how to get into it: signed-in users only
        ilo: d.ilo && { ...d.ilo, ip: null, mac: null, hostName: null, ipOrigin: null, settings: null },
        storage: d.storage && {
          ...d.storage,
          controllers: d.storage.controllers.map((c: Obj) => ({ ...c, serial: null })),
          drives: d.storage.drives.map((x: Obj) => ({ ...x, serial: null, smart: x.smart ? { ...x.smart, serial: null, wwn: null } : x.smart })),
          // the reason a reading failed names the server's address
          smartRead: d.storage.smartRead ? { ...d.storage.smartRead, error: d.storage.smartRead.error ? publicSmartError(String(d.storage.smartRead.error)) : null } : d.storage.smartRead,
        },
        network: d.network && d.network.map((a: Obj) => ({ ...a, ports: a.ports.map((p: Obj) => ({ ...p, mac: null, ips: [], team: null })) })),
        logs: { iml: null, iel: null, imlTotal: null, ielTotal: null },
        warnings: [],
      };
    case "lumina": {
      // Its devices are for signed-in users, unless an admin chose to show them to visitors: then each one the way a device of this Lumina is shown to them.
      const open = d.visitors === true && Array.isArray(d.remote);
      return {
        ...d,
        remote: open ? (d.remote as Obj[]).map((x) => ({ ...x, error: x.error ? "unreachable" : null, data: x.data && typeof x.data === "object" && FOR_VISITORS.has(String(x.moduleId)) ? redactData(String(x.moduleId), x.data as Obj) : null })) : undefined,
        detailed: open,
        /** there is more to see for people who are signed in */
        more: d.detailed === true && !open,
        // the reason a device does not answer names its address
        devices: (d.devices ?? []).map((x: Obj) => ({ ...x, line: String(x.line ?? "").replace(/^Unreachable \(.*\)$/s, "Unreachable") })),
        alerts: (d.alerts ?? []).map((a: Obj) => forViewer(a as { key: string; detail: string | null })),
      };
    }
    case "netcheck":
      return { ...d, targets: (d.targets ?? []).map((t: Obj) => ({ ...t, target: "" })) };
    case "omada":
      return { ...d, controller: d.controller && { ...d.controller, user: null }, sites: (d.sites ?? []).map((s: Obj) => ({ ...s, devices: (s.devices ?? []).map((x: Obj) => ({ ...x, mac: "", ip: "" })) })) };
    case "tplink-router":
      return { ...d, list: [], wan: d.wan && { ...d.wan, ip: "", gateway: "" }, lan: d.lan && { ...d.lan, ip: "" } };
    case "ilo-snmp":
      return { ...d, serial: null, ilo: d.ilo && { ...d.ilo, name: null, description: null }, warnings: [] };
    case "snmp":
      return { ...d, sysDescr: null, interfaces: (d.interfaces ?? []).map((i: Obj) => ({ ...i, alias: null })) };
    case "uptime-kuma":
      return { ...d, monitors: (d.monitors ?? []).map((m: Obj) => ({ ...m, target: "" })) };
    case "cloudflare":
      return {
        ...d,
        tunnels: (d.tunnels ?? []).map((t: Obj) => ({ ...t, ingress: (t.ingress ?? []).map((r: Obj) => ({ ...r, service: "" })) })),
        records: d.records ? (d.records as Obj[]).map((r) => ({ ...r, content: "" })) : d.records,
        hostnames: (d.hostnames ?? []).map((h: Obj) => ({ ...h, dns: h.dns ? { ...h.dns, addresses: [] } : h.dns })),
        access: d.access ? { entries: [], denied1h: d.access.denied1h } : d.access,
        ddns: d.ddns ? { ip: null, hosts: (d.ddns.hosts ?? []).map((h: Obj) => ({ ...h, detail: "" })) } : d.ddns,
      };
    default:
      return d;
  }
}

export function redactState(s: InstanceState): InstanceState {
  return {
    ...s,
    data: s.data && typeof s.data === "object" ? redactData(s.moduleId, s.data as Obj) : s.data,
    error: s.error ? "unreachable" : null,
  };
}

/** The reason drive health could not be read, for visitors who are not signed in: the kind of problem, without addresses. */
export function publicSmartError(e: string): string {
  if (/does not accept Lumina's key|no SSH key/i.test(e)) return "the server does not accept Lumina's key yet, so the one-time setup still has to be done on it";
  if (/not installed/i.test(e)) return "the drive health script or smartctl is missing on the server";
  if (/different SSH identity/i.test(e)) return "the server presents a different SSH identity than before";
  if (/refused|reach|resolve|find/i.test(e)) return "the server could not be reached over SSH";
  return "the server's answer could not be read";
}

/**
 * The alerts whose detail holds only figures, dates and names a visitor sees anyway. Everything else is left out: error texts and checks
 * name internal addresses, and a new kind of alert must not have to be remembered here to be safe.
 */
const PLAIN_DETAIL = /^(node-mem:|node-offline:|no-quorum$|cert:|cert-expiring:|storage-(full|forecast|unavailable):|root-full:|guest-(disk|stopped):|backup-(stale|missing):|backup-nojob$|disk-|drive|logical:|controller:|smart-battery|fan:|psu:|temp:|dimm:|memory-health$|server-health$|cpu-health$|on-battery$|low-battery$|high-load$|self-test-failed$|comm-lost$|replace-battery$|tunnel:|flap:|host-(dns|down):|energy-budget|network-down$|self-(disk|certificate)$)/;
/** alerts about one drive carry its serial number in their key (also when another Lumina passes them on) */
const SERIAL_KEY = /^(remote:.*?:)?(drive|drive-temp|drive-new|drive-smart|drive-growth|disk-health|disk-wear|disk-growth):/;
/** An alert as anonymous visitors see it: no serial numbers, and no detail that names internal addresses. */
export function forViewer<T extends { key: string; detail: string | null }>(a: T): T {
  const m = SERIAL_KEY.exec(a.key);
  return {
    ...a,
    key: m ? `${m[0]}${sha256(a.key).slice(0, 12)}` : a.key,
    // who stopped a guest is an account name
    detail: !PLAIN_DETAIL.test(a.key) ? null : a.detail && /^(remote:.*?:)?guest-stopped:/.test(a.key) ? a.detail.replace(/ by \S+@\S+?(?=,|$)/, "") : a.detail && m ? a.detail.replace(/(, |\. )?serial [^,.]+/g, "") : a.detail,
  };
}
