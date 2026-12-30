import { deviceMark, deviceOf, placeOf, titleOf, sortOut } from "./attention";
import type { Lumina } from "./context";
import { within } from "./jump";
import { summarize } from "./summaries";

/** One thing the search box can take you to, or do. */
export interface Found {
  id: string;
  label: string;
  sub?: string;
  /** what sort of thing it is, printed at the right */
  kind: string;
  icon?: string;
  dot?: string;
  /** more words it can be found by: numbers, addresses, serial numbers */
  words?: string;
  /** an action: only offered once this word (or the start of it) is typed, so looking for a machine never lists ways to stop it */
  verb?: string;
  weight?: number;
  run: () => void;
}

type Obj = Record<string, any>;
const split = (s: string) => s.toLowerCase().split(/[\s\-_./:()@,·]+/).filter(Boolean);

/** How well an item answers what was typed; 0 when it does not. Every word typed has to be found somewhere. */
export function score(query: string, f: Pick<Found, "label" | "sub" | "words" | "kind" | "verb" | "weight">): number {
  const typed = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!typed.length) return 0;
  if (f.verb && !typed.some((t) => t.length >= 2 && f.verb!.startsWith(t))) return 0;
  const label = f.label.toLowerCase(), parts = split(f.label), rest = `${f.sub ?? ""} ${f.words ?? ""} ${f.kind}`.toLowerCase(), restParts = split(rest);
  let sum = 0;
  for (const t of typed) {
    let s = 0;
    if (label === t) s = 100;
    else if (label.startsWith(t)) s = 60;
    else if (parts.some((w) => w.startsWith(t))) s = 45;
    else if (label.includes(t)) s = 30;
    else if (restParts.some((w) => w === t)) s = 28;
    else if (restParts.some((w) => w.startsWith(t))) s = 18;
    else if (rest.includes(t)) s = 9;
    else if (t.length >= 3 && inOrder(t, label)) s = 4;
    if (!s) return 0;
    sum += s;
  }
  // the whole of it typed, in order, beats the same words scattered
  if (typed.length > 1 && label.includes(typed.join(" "))) sum += 40;
  return sum + (f.weight ?? 0) - Math.min(8, f.label.length * 0.08);
}
function inOrder(t: string, s: string) { let i = 0; for (const c of s) if (c === t[i]) i++; return i === t.length; }

export function find(query: string, items: Found[], limit = 40): Found[] {
  return items.map((f) => ({ f, s: score(query, f) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.f.label.localeCompare(b.f.label, undefined, { numeric: true })).slice(0, limit).map((x) => x.f);
}

const gb = (n: number) => `${(n / 1e9).toFixed(n >= 1e11 ? 0 : 1)} GB`;

/** Everything on this Lumina that has a name. */
export function buildIndex(L: Lumina, act: { start: (instanceId: string, g: { node: string; type: string; vmid: number; name: string }) => void }): Found[] {
  const out: Found[] = [];
  const pages: [string, string, string][] = [
    ["overview", "Overview", "home wall"], ["instances", "Devices", "instances cards add"], ["alerts", "Alerts", "problems warnings history mute acknowledge"], ["summary", "Summary", "lowest highest average day readings"],
    ["energy", "Energy", "electricity cost kwh bill budget"], ["network", "Network", "internet traffic latency ping speed test links"], ["maintenance", "Maintenance", "downtime schedule planned actions"],
  ];
  const signedIn = !!L.auth?.user || !!L.auth?.openAccess;
  for (const [id, label, words] of pages) out.push({ id: `page:${id}`, label, words, kind: "Page", icon: "list", weight: 6, run: () => L.go(id) });
  if (signedIn) {
    const parts: [string, string, string][] = L.can.admin
      ? [["general", "General settings", "public view session site name history"], ["server", "Server and HTTPS", "port certificate tls restart version update"], ["care", "Lumina itself", "health memory disk database version update heartbeat sign of life checks slow"], ["notifications", "Notifications", "phone browser app email telegram discord ntfy push quiet hours escalation report weekly monthly"], ["users", "Users", "accounts password operator admin"], ["tokens", "Access tokens", "api other lumina"], ["backup", "Backup and restore", "export import nightly copies go back"], ["account", "My account", "password two-factor 2fa"]]
      : [["notifications", "Notifications", "phone browser push alerts app"], ["account", "My account", "password two-factor 2fa"]];
    for (const [id, label, words] of parts) out.push({ id: `settings:${id}`, label, words: `settings ${words}`, kind: "Settings", icon: "gear", weight: 4, run: () => L.go(`settings/${id}`) });
  }
  if (L.can.admin) {
    out.push({ id: "page:audit", label: "Audit log", words: "who did what", kind: "Page", icon: "list", weight: 4, run: () => L.go("audit") });
    out.push({ id: "do:add", label: "Add a device", words: "new connect", kind: "Action", icon: "cube", weight: 4, run: () => L.startAdding() });
  }

  const open = sortOut(L.alerts.active);
  for (const [list, kind] of [[open.problem, "Problem"], [open.known, "Known problem"], [open.away, "Comes and goes"], [open.held, "Held back"], [open.note, "Note"]] as const)
    for (const a of list) out.push({ id: `alert:${a.id}`, label: titleOf(a), sub: placeOf(a), words: `${deviceOf(a)} ${a.detail ?? ""}`, kind, dot: a.severity, weight: kind === "Problem" ? 8 : 2, run: () => L.go(`alerts/${a.id}`) });

  for (const i of L.instances) {
    out.push({ id: `dev:${i.instanceId}`, label: i.instanceId, sub: summarize(i), kind: L.modules.find((m) => m.id === i.moduleId)?.name ?? "Device", icon: i.moduleId, dot: deviceMark(i, L.alerts.active), weight: 10, run: () => L.show(i.instanceId) });
    const d = (i.data && typeof i.data === "object" ? i.data : null) as Obj | null;
    if (d) inside(L, i, d, out, act);
  }
  return out;
}

/** What one device has inside that people look for by name. `far`: it is behind another Lumina, so it can be looked at and nothing more. */
function inside(L: Lumina, i: { instanceId: string; moduleId: string }, d: Obj, out: Found[], act: { start: (id: string, g: { node: string; type: string; vmid: number; name: string }) => void }, far?: { via: string; site: string }) {
  const id = i.instanceId, operate = L.can.operate && !far;
  const add = (key: string, f: Omit<Found, "id" | "run"> & { row?: string; run?: () => void }) => {
    const { row, run, ...rest } = f, sub = far ? [rest.sub, far.site].filter(Boolean).join(" · ") : rest.sub;
    out.push({ ...rest, sub, id: `${id}:${key}`, run: (far ? undefined : run) ?? (() => L.show(far?.via ?? id, far ? within(id, row) : row)) });
  };
  switch (i.moduleId) {
    case "proxmox":
      for (const g of (d.guests ?? []) as Obj[]) {
        const vm = g.type === "qemu" ? "VM" : "CT", up = g.status === "running", row = String(g.vmid);
        add(`g${g.vmid}`, { label: g.name, sub: [`${vm} ${g.vmid}`, g.node, g.template ? "template" : up ? "running" : g.suspended ? "suspended" : "off", (g.ips ?? [])[0]].filter(Boolean).join(" · "), words: `${g.vmid} ${(g.ips ?? []).join(" ")} ${(g.tags ?? []).join(" ")} ${g.pool ?? ""}`, kind: g.type === "qemu" ? "Virtual machine" : "Container", dot: up ? "up" : "unknown", weight: up ? 6 : 2, row });
        if (g.template) continue;
        if (!up && operate) add(`start${g.vmid}`, { label: `${g.suspended ? "Wake up" : "Start"} ${g.name}`, sub: `${vm} ${g.vmid} on ${g.node}`, verb: "start", kind: "Action", icon: "bolt", weight: 5, run: () => act.start(id, { node: g.node, type: g.type, vmid: g.vmid, name: g.name }) });
        if (up && !far && typeof g.consoleUrl === "string" && /^https?:\/\//i.test(g.consoleUrl)) add(`con${g.vmid}`, { label: `Console of ${g.name}`, sub: "opens in Proxmox", verb: "console", kind: "Action", icon: "screen", weight: 5, run: () => { window.open(g.consoleUrl, "_blank", "noopener,noreferrer"); } });
      }
      for (const s of (d.storage ?? []) as Obj[]) if (s.total) add(`s${s.node}${s.name}`, { label: s.name, sub: `${Math.round((s.used / s.total) * 100)}% of ${gb(s.total)} used · ${s.node}`, kind: "Storage", icon: "disk", row: `storage:${s.name}@${s.node}` });
      for (const k of (d.disks ?? []) as Obj[]) add(`k${k.node}${k.dev}`, { label: k.dev, sub: [k.model, k.node, k.usedBy].filter(Boolean).join(" · "), words: k.serial ?? "", kind: "Disk", icon: "disk", row: `disk:${k.dev}@${k.node}` });
      break;
    case "ilo4":
      for (const x of (d.storage?.drives ?? []) as Obj[]) add(`b${x.location}`, { label: `Bay ${x.location}`, sub: [x.model, x.capacityGB ? `${x.capacityGB} GB` : null, x.state ?? x.health, id].filter(Boolean).join(" · "), words: `drive ${x.serial ?? ""}`, kind: "Drive", icon: "disk", row: `bay:${x.location}` });
      for (const m of (d.memory?.dimms ?? []) as Obj[]) add(`m${m.slot}`, { label: m.slot, sub: [m.sizeGB ? `${m.sizeGB} GB` : null, m.type, id].filter(Boolean).join(" · "), words: `memory dimm ${m.part ?? ""}`, kind: "Memory module", icon: "cpu", row: `dimm:${m.slot}` });
      break;
    case "uptime-kuma":
      for (const m of (d.monitors ?? []) as Obj[]) add(`m${m.name}`, { label: m.name, sub: m.status, words: m.target ?? "", kind: "Monitor", dot: m.status, row: m.name });
      break;
    case "netcheck":
      for (const t of (d.targets ?? []) as Obj[]) add(`t${t.name}`, { label: t.name, sub: t.ok ? `${t.ms ?? "—"} ms` : t.error ?? "no answer", words: t.target ?? "", kind: "Network check", dot: t.ok ? "up" : "down", run: () => L.go("network") });
      break;
    case "snmp":
      for (const l of (d.interfaces ?? []) as Obj[]) add(`l${l.index}`, { label: l.name, sub: [l.alias, d.sysName ?? id, l.up ? "up" : "down"].filter(Boolean).join(" · "), kind: "Link", dot: l.up ? "up" : "unknown", row: `link:${l.index}` });
      break;
    case "cloudflare":
      for (const h of (d.hostnames ?? []) as Obj[]) add(`h${h.name}`, { label: h.name, sub: h.https?.ok ? `HTTP ${h.https.status}` : "not answering", kind: "Hostname", icon: "cloudflare", row: `host:${h.name}` });
      break;
    case "omada":
      for (const s of (d.sites ?? []) as Obj[]) for (const x of (s.devices ?? []) as Obj[]) add(`o${s.name}${x.name}`, { label: x.name, sub: [x.model, s.name].filter(Boolean).join(" · "), words: `${x.ip ?? ""} ${x.mac ?? ""}`, kind: "Network device", icon: "omada", row: `net:${s.name}/${x.name}` });
      break;
    case "tplink-router":
      for (const c of (d.list ?? []) as Obj[]) add(`c${c.mac ?? c.name}`, { label: c.name || c.ip || c.mac, sub: c.ip ?? "", words: c.mac ?? "", kind: "Client", icon: "tplink-router", row: `client:${c.mac}` });
      break;
    case "lumina":
      for (const x of (d.devices ?? []) as Obj[]) add(`r${x.name}`, { label: x.name, sub: `${x.line} · ${d.label ?? id}`, kind: `Device at ${d.label ?? id}`, icon: x.moduleId, dot: x.level === "ok" ? "up" : x.level === "warn" ? "warning" : x.level === "bad" ? "down" : "unknown", row: d.remote?.length ? within(`${d.label}: ${x.name}`) : `device:${x.name}` });
      // with full detail the other Lumina's guests, disks and monitors are here as well
      if (!far) for (const x of (d.remote ?? []) as Obj[]) if (x.data && typeof x.data === "object") inside(L, { instanceId: `${d.label}: ${x.instanceId}`, moduleId: x.moduleId }, x.data as Obj, out, act, { via: id, site: d.label ?? id });
      break;
  }
}
