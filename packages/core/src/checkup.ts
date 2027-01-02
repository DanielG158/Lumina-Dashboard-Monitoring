import type { Store } from "./db.js";
import type { InstanceState } from "./registry.js";
import { duration } from "./email.js";

// "Worth doing": things that are not wrong now but will cost something one day. A power cut after which half the guests stay off, backups
// that burn together with the server, snapshots that were forgotten. Each says what, why and how, and can be hidden.

export interface AdviceItem { id: string; label: string; detail?: string; /** the guest's row on its card */ row?: string }
export interface Advice {
  id: string;
  /** 3: could cost you data or a day; 2: worth an hour; 1: tidying up */
  weight: 1 | 2 | 3;
  title: string;
  why: string;
  how: string;
  /** the device it is about, or null for Lumina itself */
  instanceId: string | null;
  items: AdviceItem[];
  /** a page of Lumina where it can be done */
  page?: string;
}

type Obj = Record<string, any>;
const DAY = 86_400;
const gb = (n: number) => (n >= 10e9 ? `${Math.round(n / 1e9)} GB` : `${(n / 1e9).toFixed(1)} GB`);
const gib = (n: number) => { const g = n / 1024 ** 3; return `${g >= 10 || Number.isInteger(g) ? Math.round(g) : g.toFixed(1)} GB`; };
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const kind = (g: Obj) => `${g.type === "qemu" ? "VM" : "CT"} ${g.vmid}`;
const guest = (g: Obj, detail?: string): AdviceItem => ({ id: String(g.vmid), label: `${g.name ?? kind(g)}`, detail: [kind(g), detail].filter(Boolean).join(" · "), row: String(g.vmid) });

function proxmox(i: InstanceState, d: Obj, store: Store, nowS: number): Advice[] {
  const out: Advice[] = [], id = i.instanceId;
  const add = (key: string, a: Omit<Advice, "id" | "instanceId">) => { if (a.items.length) out.push({ id: `${key}:${id}`, instanceId: id, ...a }); };
  const guests = ((d.guests ?? []) as Obj[]).filter((g) => !g.template);
  const running = guests.filter((g) => g.status === "running");

  const off = running.filter((g) => g.setup && !g.setup.onboot && !g.ha && g.uptime > 3 * DAY);
  add("onboot", {
    weight: 3, title: off.length === 1 ? `${off[0].name} would stay off after a power cut` : `${off.length} guests would stay off after a power cut`,
    why: off.length === 1 ? "It runs all the time, but it does not start by itself with the server." : "They run all the time, but they do not start by themselves with the server.", how: "In Proxmox, open the guest, then Options, and set Start at boot to Yes.",
    items: off.map((g) => guest(g, `running for ${duration(g.uptime)}`)),
  });

  const stores = ((d.storage ?? []) as Obj[]).filter((s) => s.content?.includes("backup") && s.status === "available");
  const elsewhere = stores.some((s) => s.shared || ["pbs", "nfs", "cifs", "cephfs", "glusterfs", "esxi"].includes(s.kind));
  if (stores.length && !elsewhere && guests.some((g) => g.lastBackup)) {
    add("backup-place", {
      weight: 3, title: "All backups are on the server they are made for", why: "If that server or its disks are lost, the backups go with it.",
      how: "Add a storage on another machine in Proxmox (a NAS over NFS or SMB, or a Proxmox Backup Server) and a second backup job. If the folder is already copied elsewhere every night, hide this.",
      items: stores.map((s) => ({ id: `${s.node}/${s.name}`, label: String(s.name), detail: `${s.kind} on ${s.node}, ${gb(s.used)} used` })),
    });
  }

  for (const n of (d.nodes ?? []) as Obj[]) {
    const here = running.filter((g) => g.node === n.node), allowed = here.reduce((a, g) => a + (g.maxmem ?? 0), 0), has = Number(n.maxmem ?? 0);
    if (has && allowed > has * 1.1) {
      add(`memory/${n.node}`, {
        weight: 2, title: `The running guests may use more memory than ${n.node} has`,
        why: `Together they are allowed ${gib(allowed)}; the server has ${gib(has)}. That works until they all need theirs, and then Proxmox has to stop one.`,
        how: "Lower the memory of guests that never use theirs (in Proxmox: Hardware or Resources, Memory).",
        items: [...here].sort((a, b) => (b.maxmem ?? 0) - (a.maxmem ?? 0)).slice(0, 6).map((g) => guest(g, `${gib(g.maxmem ?? 0)} allowed, ${gib(g.memhost ?? g.mem ?? 0)} in use now`)),
      });
    }
    const cores = here.reduce((a, g) => a + (g.maxcpu ?? 0), 0), threads = Number(n.details?.cpus ?? n.maxcpu ?? 0);
    if (threads && cores > threads) {
      const spare: AdviceItem[] = [];
      for (const g of here) {
        if ((g.maxcpu ?? 0) < 4) continue;
        const days = store.metrics.days(id, `gcpu:${g.vmid}`, nowS - 30 * DAY, 0);
        if (days.length < 14) continue;
        const peak = Math.max(...days.map((x) => x.hi));
        if (peak < g.maxcpu * 0.3) spare.push(guest(g, `${g.maxcpu} cores, never more than ${peak < 0.1 ? "0.1" : peak.toFixed(1)} in use in ${days.length} days`));
      }
      add(`cores/${n.node}`, {
        weight: 1, title: `${count(spare.length, "guest has", "guests have")} many more processor cores than ${spare.length === 1 ? "it uses" : "they use"}`,
        why: `The running guests on ${n.node} have ${cores} cores together and the server has ${threads}. The more of them wait for each other, the slower they all get.`,
        how: "Halve the number of cores at the next restart of the guest (in Proxmox: Hardware, Processors).", items: spare,
      });
    }
    const upd = n.details?.updates?.count ?? 0, reboot = n.details?.kernelState?.rebootNeeded === true;
    if (upd >= 30 || reboot) {
      add(`updates/${n.node}`, {
        weight: 2, title: upd >= 30 ? `${n.node} has ${upd} updates waiting${reboot ? " and needs a restart" : ""}` : `${n.node} needs a restart to use its new kernel`,
        why: reboot ? "Fixes for the kernel only work after a restart." : "Among them are usually security fixes.",
        how: upd >= 30 ? "Take a backup first, then update under the node's Updates in Proxmox. Plan a maintenance window here, so nobody is alarmed." : "Plan it with a maintenance window here, so nobody is alarmed.",
        items: [{ id: "node", label: String(n.node), detail: n.details?.version ? `Proxmox VE ${n.details.version}` : undefined }],
      });
    }
  }

  const old: AdviceItem[] = [];
  let oldest = 0;
  for (const g of guests) for (const s of (g.snapshots ?? []) as Obj[]) {
    const age = s.time ? nowS - s.time : 0;
    if (age > 30 * DAY) { oldest = Math.max(oldest, age); old.push({ ...guest(g, `${s.name}, ${duration(age)} old`), id: `${g.vmid}/${s.name}` }); }
  }
  add("snapshots", {
    weight: oldest > 180 * DAY || old.length > 5 ? 2 : 1, title: `${count(old.length, "old snapshot")}`,
    why: "A snapshot keeps every block that has changed since. It grows, slows the disk down, and is not a backup: it is on the same disk.",
    how: "In Proxmox, open the guest, then Snapshots, and remove those that are no longer needed.", items: old,
  });

  const blind = running.filter((g) => g.setup?.agent === false);
  add("agent", {
    weight: 1, title: `${count(blind.length, "VM runs", "VMs run")} without the guest agent`,
    why: "Without it, Proxmox and Lumina cannot see addresses and disk use, a shutdown may not be clean, a backup can catch a file half written, and its clock cannot be set right after it was suspended.",
    how: "Install qemu-guest-agent in the VM (on Windows: the virtio-win guest tools), then switch on QEMU Guest Agent under Options, shut the VM down and start it once.", items: blind.map((g) => guest(g)),
  });

  const leftover = guests.filter((g) => g.setup?.leftover?.length);
  add("leftover", {
    weight: 1, title: `${count(leftover.reduce((a, g) => a + g.setup.leftover.length, 0), "disk is", "disks are")} not attached to anything any more`,
    why: "What belongs to a guest but is not in use still takes space.", how: "In Proxmox, open the guest's Hardware (or Resources), look at the unused disk, and remove it when nothing on it is needed.",
    items: leftover.flatMap((g) => (g.setup.leftover as string[]).map((v) => ({ ...guest(g, v), id: `${g.vmid}/${v}` }))),
  });

  const long = guests.filter((g) => g.status !== "running" && g.offSince && nowS - g.offSince > 90 * DAY && !g.limit); // one with a time limit is asked about anyway
  add("unused", {
    weight: 1, title: `${count(long.length, "guest has", "guests have")} been off for more than three months`,
    why: `${long.length === 1 ? "It still takes" : "They still take"} disk space, and ${long.length === 1 ? "misses" : "miss"} every update in the meantime.`, how: "Keep a last backup and remove what is no longer needed.",
    items: long.map((g) => guest(g, `off for ${duration(nowS - g.offSince)}${g.maxdisk ? `, ${gib(g.maxdisk)} disk` : ""}`)),
  });

  if (d.tokenIsAdmin === true) {
    add("token", {
      weight: 2, title: "Lumina's token may change everything on this Proxmox", why: "Lumina only needs to read, and to start, stop, snapshot and back up guests. Whoever gets hold of this token could do anything there.",
      how: "Give its user or the token the roles PVEAuditor and PVEVMAdmin on / instead of Administrator (the README says how). Lumina goes on with the same token.", items: [{ id: "token", label: id }],
    });
  }
  return out;
}

/** "2021-03-12" or "03/12/21", the ways a UPS writes the date of its battery */
export function batteryDate(s: unknown): Date | null {
  const t = String(s ?? "").trim(), iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t), us = /^(\d{2})\/(\d{2})\/(\d{2,4})$/.exec(t);
  const d = iso ? new Date(Date.UTC(+iso[1], +iso[2] - 1, +iso[3])) : us ? new Date(Date.UTC(us[3].length === 2 ? 2000 + +us[3] : +us[3], +us[1] - 1, +us[2])) : null;
  return d && Number.isFinite(d.getTime()) && d.getUTCFullYear() >= 2000 ? d : null;
}

function ups(i: InstanceState, d: Obj, nowS: number): Advice[] {
  const out: Advice[] = [], id = i.instanceId;
  const made = batteryDate(d.battDate), years = made ? (nowS - made.getTime() / 1000) / (365.25 * DAY) : 0;
  if (made && years >= 4) {
    out.push({
      id: `ups-battery:${id}`, instanceId: id, weight: 2, title: `The battery of ${id} is ${Math.floor(years)} years old`, why: "UPS batteries last three to five years. An old one can give out at the very first power cut, whatever the display says.",
      how: "Order a replacement, and set the battery date in the UPS after changing it. If it was changed already and only the date is old, set the date.", items: [{ id: "date", label: `Battery date ${made.toISOString().slice(0, 10)}` }],
    });
  }
  if (typeof d.runtimeMin === "number" && d.runtimeMin > 0 && d.runtimeMin < 6 && !d.onBattery) {
    out.push({
      id: `ups-runtime:${id}`, instanceId: id, weight: 2, title: `${id} lasts only ${Math.round(d.runtimeMin)} minutes`, why: "That is hardly enough to shut a server with guests down properly.",
      how: "Take equipment off it that may simply go off, replace a weak battery, or let the server start its shutdown earlier.", items: [{ id: "load", label: `Load ${Math.round(d.loadPct ?? 0)}%` }],
    });
  }
  return out;
}

function ilo(i: InstanceState, d: Obj): Advice[] {
  const s = d.ilo?.settings as Obj | null | undefined, id = i.instanceId;
  if (!s) return [];
  const items: AdviceItem[] = [];
  if (s.ipmi) items.push({ id: "ipmi", label: "IPMI over LAN is on", detail: "an old protocol that gives away password hashes to anyone on the network" });
  if (s.snmpPublic) items.push({ id: "snmp", label: "SNMP answers to the name \"public\"", detail: "everybody knows it" });
  if (Array.isArray(s.ntp) && !s.ntp.length) items.push({ id: "ntp", label: "No time server is set", detail: "the times in its log drift" });
  return items.length ? [{ id: `ilo:${id}`, instanceId: id, weight: 1, title: `Settings of ${id} worth changing`, why: "Whoever is on the same network can use them against you, or they make its log harder to read.", how: "In the iLO's own page: Administration, Access Settings (iLO 5: Security) and Network.", items }] : [];
}

export interface CheckupInput {
  instances: InstanceState[];
  store: Store;
  /** devices whose certificate is neither verified nor pinned */
  unverified: string[];
  /** somebody is told when something breaks: a channel, or a phone */
  told: boolean;
  signOfLife: boolean;
  /** the addresses and the name of the machine Lumina runs on, to find out whether it is a guest of a server it watches */
  self?: { ips: string[]; name: string };
  /** another Lumina has read this one within the last day, and notices when it is off */
  watched?: boolean;
  /** ms: when a backup file was last downloaded */
  lastDownload: number | null;
  now?: number;
}

/** The server Lumina itself is a guest of, when that server is among the devices. */
function livesOn(instances: InstanceState[], self: { ips: string[]; name: string }): { server: string; guest: string } | null {
  for (const i of instances) {
    if (i.moduleId !== "proxmox" || !i.enabled || !i.data) continue;
    const guests = (((i.data as Obj).guests ?? []) as Obj[]).filter((g) => g.status === "running");
    const me = guests.find((g) => ((g.ips ?? []) as string[]).some((ip) => self.ips.includes(ip.split("/")[0]))) ?? guests.find((g) => !g.ips?.length && String(g.name).toLowerCase() === self.name.toLowerCase());
    if (me) return { server: ((i.data as Obj).nodes ?? []).length > 1 ? String(me.node) : i.instanceId, guest: `${me.type === "qemu" ? "VM" : "CT"} ${me.vmid}` };
  }
  return null;
}

export function checkup(o: CheckupInput): Advice[] {
  const nowS = Math.floor((o.now ?? Date.now()) / 1000);
  const out: Advice[] = [];
  for (const i of o.instances) {
    if (!i.enabled || !i.data || typeof i.data !== "object") continue;
    const d = i.data as Obj;
    if (i.moduleId === "proxmox") out.push(...proxmox(i, d, o.store, nowS));
    else if (i.moduleId === "apcupsd") out.push(...ups(i, d, nowS));
    else if (i.moduleId === "ilo4") out.push(...ilo(i, d));
  }
  const lumina = (id: string, a: Omit<Advice, "id" | "instanceId">) => out.push({ id, instanceId: null, ...a });
  if (o.instances.length && !o.told) lumina("told", { weight: 3, title: "Nobody is told when something breaks", why: "Alerts are only on this page.", how: "Turn on notifications on your phone, or add a channel such as email or Telegram.", items: [], page: "settings/notifications" });
  const home = o.self && livesOn(o.instances, o.self);
  if (home && !o.signOfLife && !o.watched) {
    lumina("sign-of-life", {
      weight: 3, title: `Nobody is told when ${home.server} is off`, why: `Lumina runs on ${home.server} itself (${home.guest}). When that server or its power is gone, Lumina is gone too, and so is everything else on it that could send a message.`,
      how: "Let something outside this server watch for it: enter an address of a service such as healthchecks.io that Lumina calls every minute, or let a Lumina at another place watch this one.", items: [], page: "settings/care",
    });
  } else if (o.instances.length && !o.signOfLife && !o.watched) lumina("sign-of-life", { weight: 1, title: "Nothing notices when Lumina itself is off", why: "When its machine is down, Lumina cannot send a message.", how: "Give it an address to call every minute, such as a push monitor in Uptime Kuma on another machine. If another Lumina watches this one, hide this.", items: [], page: "settings/care" });
  if (o.instances.length && (o.lastDownload === null || nowS - o.lastDownload / 1000 > 180 * DAY)) {
    lumina("own-backup", { weight: 1, title: o.lastDownload === null ? "Lumina's settings are only on this machine" : "The last backup of Lumina's settings is half a year old", why: "The nightly copies are on the same disk. Without a backup file elsewhere, everything has to be entered again after a loss.", how: "Download a backup and keep it on another machine. If the whole machine Lumina runs on is backed up elsewhere, hide this.", items: [], page: "settings/backup" });
  }
  if (o.unverified.length) lumina("certificates", { weight: 1, title: `The certificate of ${count(o.unverified.length, "device")} is not checked`, why: "Somebody on the network could pretend to be the device and read the password Lumina sends to it.", how: "Edit the device and press Detect next to Certificate fingerprint. Lumina then only talks to the device that has exactly this certificate.", items: o.unverified.map((x) => ({ id: x, label: x })), page: "instances" });
  const noisy = o.store.events.noisiest(nowS - 30 * DAY, 5).filter((n) => n.times >= 20);
  if (noisy.length) lumina("noisy", { weight: 1, title: `${count(noisy.length, "alert")} came up more than twenty times this month`, why: "Alerts that come all the time are no longer read, and neither are the ones between them.", how: "Fix the cause, loosen the limit, or mute it on the Alerts page.", items: noisy.map((n) => ({ id: `${n.instanceId}/${n.key}`, label: n.title, detail: `${n.instanceId}, ${n.times} times` })), page: "alerts" });
  return out.sort((a, b) => b.weight - a.weight);
}

/** Leaves out what somebody hid: a whole suggestion ("id") or one line of it ("id/item"). */
export function withoutHidden(list: Advice[], hidden: Set<string>): { list: Advice[]; hidden: number } {
  let n = 0;
  const out: Advice[] = [];
  for (const a of list) {
    if (hidden.has(a.id)) { n++; continue; }
    const items = a.items.filter((x) => !hidden.has(`${a.id}/${x.id}`));
    if (a.items.length && !items.length) { n++; continue; }
    out.push(items.length === a.items.length ? a : { ...a, items });
  }
  return { list: out, hidden: n };
}
