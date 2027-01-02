/**
 * Suspending a VM to disk, waking it and deleting it, with everything that has to be true first: it is still the VM that was meant,
 * Lumina's token may do it, and there is room for its memory. The rules follow Proxmox's own source (qemu-server, pve-access-control).
 */
import { createHash } from "node:crypto";
import { GuestBusy, OtherGuest, type GuestCheck, type GuestControl, type GuestSetupText, type ModuleMemory } from "@lumina/sdk";
import { SYNC, agentOn, atLeast, clockKeeper, clockWay, unknownSync, type ClockWay } from "./clock.js";

type Conf = Record<string, unknown>;
const text = (v: unknown) => (v === undefined || v === null ? "" : String(v));

/** What tells this VM from another one that is given its number later: the hardware ID it was born with. */
export function guestUid(c: Conf): string | null {
  const uuid = /(?:^|,)uuid=([0-9a-f]{8}-[0-9a-f-]{27})(?:,|$)/i.exec(text(c.smbios1))?.[1] ?? /^([0-9a-f]{8}-[0-9a-f-]{27})$/i.exec(text(c.vmgenid))?.[1];
  return uuid ? uuid.toLowerCase() : null;
}

/** "virtio=BC:24:11:0A:0B:0C,bridge=vmbr0" -> "bc:24:11:0a:0b:0c" */
export const guestMacs = (c: Conf): string[] => Object.keys(c).filter((k) => /^net\d+$/.test(k)).flatMap((k) => /=((?:[0-9a-f]{2}:){5}[0-9a-f]{2})(?:,|$)/i.exec(text(c[k]))?.[1].toLowerCase() ?? []);

/** Why Proxmox would refuse to suspend it to disk, however often it is asked. */
export function suspendBlockers(c: Conf, ha: boolean): string[] {
  const has = (re: RegExp) => Object.keys(c).some((k) => re.test(k));
  const out: string[] = [];
  if (has(/^hostpci\d+$/)) out.push("A card of the server is passed through to it, and Proxmox cannot save the state of such a card.");
  if (has(/^virtiofs\d+$/)) out.push("It uses a folder of the server directly (virtiofs), which Proxmox cannot suspend.");
  if (c["amd-sev"] || c["intel-tdx"]) out.push("Its memory is encrypted (AMD SEV or Intel TDX), so it cannot be written to disk.");
  if (ha) out.push("It is managed by Proxmox's high availability, which does not allow suspending.");
  return out;
}

export interface StoreInfo { storage?: string; node?: string; shared?: number; plugintype?: string; content?: string; disk?: number; maxdisk?: number; status?: string }
const ON_FILES = new Set(["dir", "nfs", "cifs", "glusterfs", "cephfs", "btrfs"]);

/** Where Proxmox writes the memory of a VM: the storage named in its settings, else a shared one that holds a disk of it, else a local one. */
export function stateStorage(c: Conf, stores: StoreInfo[]): string {
  if (text(c.vmstatestorage)) return text(c.vmstatestorage);
  const drives = Object.keys(c).filter((k) => /^(ide|sata|scsi|virtio|efidisk|tpmstate)\d+$/.test(k)).map((k) => text(c[k])).filter((v) => !/(^|,)media=cdrom(,|$)/.test(v));
  const ids = [...new Set(drives.map((v) => /^([A-Za-z][\w.-]*):/.exec(v)?.[1]).filter((x): x is string => !!x))].sort();
  let shared: string | null = null, local: string | null = null;
  for (const id of ids) {
    const s = stores.find((x) => x.storage === id);
    if (!s) continue;
    // a storage can be limited to the disks of VMs; one that simply says "images" takes their memory too
    const holds = (s.content ?? "images").split(",").map((x) => x.trim());
    if (holds.includes("vm-vol") && !holds.includes("images") && !holds.includes("vm-state")) continue;
    const files = ON_FILES.has(s.plugintype ?? "");
    if (s.shared === 1) { if (!shared || files) shared = id; } else if (!local || files) local = id;
  }
  return shared ?? local ?? "local";
}

/** Proxmox sets aside twice the memory and 500 MB for the devices. On a thin storage less is used, but it could be needed. */
export const stateRoom = (maxmem: number) => 2 * maxmem + 500 * 1024 ** 2;

// ---- rights ----------------------------------------------------------------------------------------------------------

export const NEED = { suspend: ["VM.PowerMgmt", "VM.Config.Disk"], store: ["Datastore.AllocateSpace"], remove: ["VM.Allocate"] } as const;

/**
 * The name of the role says what is in it: the usual one has a plain name, any other a mark made from its rights. One role would be used
 * for several VMs, and adding to it for the next one would also change what may be done with the first.
 */
function roleName(privs: string[], remove: boolean, clock: string | null) {
  const usual = [...NEED.suspend, ...NEED.store, ...(remove ? NEED.remove : []), ...(clock ? [clock] : []), "VM.Audit", "Datastore.Audit"].sort();
  return `LuminaTimeLimit${remove ? "Delete" : ""}${clock ? "Clock" : ""}${privs.join() === usual.join() ? "" : `-${createHash("sha256").update(privs.join()).digest("hex").slice(0, 6)}`}`;
}

/** One account and what it may do now on the path of the VM and on the path of the storage. */
export interface Holder { id: string; vm: string[]; store: string[] }

/**
 * What to run on the server so that Lumina may do it. A role on a path takes the place of what comes from further up, so the new role
 * also holds what the account may do there now: nothing is lost, and nothing is given that was not asked for. An access token can never
 * do more than the user it belongs to, so that one is looked at too. `clock`: the right to set a VM's clock with a command in it, when
 * that is wanted too.
 */
export function setupCommands(token: Holder, user: Holder | null, path: { vm: string; store: string }, remove: boolean, clock: string | null = null): string | null {
  const needVm = [...NEED.suspend, ...(remove ? NEED.remove : []), ...(clock ? [clock] : [])];
  const lacks = (h: Holder) => ({ vm: needVm.some((p) => !h.vm.includes(p)), store: NEED.store.some((p) => !h.store.includes(p)) });
  const roles = new Map<string, { privs: string[]; vm: string[]; store: string[] }>();
  for (const [kind, h] of [["tokens", token], ["users", user]] as const) {
    if (!h || h.id === "root@pam") continue;
    const l = lacks(h);
    if (!l.vm && !l.store) continue;
    const privs = [...new Set([...(l.vm ? [...h.vm.filter((p) => p.startsWith("VM.")), ...needVm] : []), ...(l.store ? [...h.store.filter((p) => p.startsWith("Datastore.")), ...NEED.store] : [])])].sort();
    const r = roles.get(privs.join(" ")) ?? { privs, vm: [], store: [] };
    if (l.vm) r.vm.push(`--${kind} '${h.id}'`);
    if (l.store) r.store.push(`--${kind} '${h.id}'`);
    roles.set(privs.join(" "), r);
  }
  if (!roles.size) return null;
  // it is pasted into a root shell: a name that could be anything else than a name is not put into it
  if (![token.id, user?.id ?? "x", path.vm, path.store].every((x) => /^[\w./@!+-]+$/.test(x))) return null;
  return [...roles.values()].map((r) => {
    const role = roleName(r.privs, remove, clock), privs = r.privs.join(" ");
    return [
      `pveum role add ${role} --privs "${privs}" 2>/dev/null || pveum role modify ${role} --append 1 --privs "${privs}"`,
      ...(r.vm.length ? [`pveum acl modify ${path.vm} --roles ${role} ${r.vm.join(" ")}`] : []),
      ...(r.store.length ? [`pveum acl modify ${path.store} --roles ${role} ${r.store.join(" ")}`] : []),
    ].join("\n");
  }).join("\n");
}

// ---- the VMs ---------------------------------------------------------------------------------------------------------

interface Client {
  get: <T>(path: string) => Promise<T>;
  post: <T>(path: string, body: Record<string, unknown>) => Promise<T>;
  del: <T>(path: string) => Promise<T>;
}
interface Listed extends StoreInfo { type: string; vmid?: number; name?: string; maxmem?: number; hastate?: string; template?: number; lock?: string }

const enc = encodeURIComponent;
const gb = (b: number) => `${(b / 1024 ** 3).toFixed(b < 10 * 1024 ** 3 ? 1 : 0)} GB`;

export interface ControlDeps {
  /** Lumina itself switches this one off, so that is no news; `forget`: that came to nothing */
  news: { expect: (vmid: number) => void; forget: (vmid: number) => void };
  /** the rights were just asked for */
  fresh: () => void;
  /** seconds: since when this VM sleeps, or had slept when it was woken; null: not known, or it was never asleep */
  slept: (vmid: number) => number | null;
  memory?: ModuleMemory;
  note: (vmid: number, what: string) => void;
  warn: (what: string) => void;
}

/** What Lumina does with VMs, and the keeper of their clocks. */
export function guestControl(pve: Client, tokenId: string, { news, fresh, slept, memory, note, warn }: ControlDeps) {
  const user = tokenId.split("!")[0];

  async function find(vmid: number) {
    const all = await pve.get<Listed[]>("/cluster/resources");
    const g = all.find((x) => x.type === "qemu" && x.vmid === vmid);
    if (!g?.node) throw new OtherGuest(`There is no VM ${vmid} any more`);
    return { g, node: g.node, name: g.name ?? String(vmid), stores: all.filter((x) => x.type === "storage" && (x.node === g.node || x.shared === 1)) };
  }

  /** The VM, asked for right now, and only when it is still the one that was meant. */
  async function same(vmid: number, uid: string | null) {
    const f = await find(vmid);
    const base = `/nodes/${enc(f.node)}/qemu/${vmid}`;
    const conf = await pve.get<Conf>(`${base}/config`);
    if (uid && guestUid(conf) !== uid) throw new OtherGuest(`VM ${vmid} is another VM now (${f.name})`);
    const now = await pve.get<{ status?: string; qmpstatus?: string; lock?: string }>(`${base}/status/current`);
    return { ...f, base, conf, now };
  }

  async function outcome(task: string): Promise<{ ok: boolean; said: string } | null> {
    const node = task.split(":")[1];
    if (!node) return { ok: true, said: "" };
    const t = await pve.get<{ status?: string; exitstatus?: string }>(`/nodes/${enc(node)}/tasks/${enc(task)}/status`);
    if (t.status !== "stopped") return null;
    const said = t.exitstatus ?? "", ok = said === "OK" || said.startsWith("WARNINGS");
    const sent = /:qmsuspend:(\d+):/.exec(task);
    if (!ok && sent) news.forget(Number(sent[1]));
    return { ok, said };
  }

  const clocks = clockKeeper({ pve, same, outcome, memory, note, warn });

  async function versions(node: string): Promise<{ version: string | undefined; way: ClockWay }> {
    const [version, packages] = await Promise.all([
      pve.get<{ version?: string }>("/version").then((v) => v?.version, () => undefined),
      pve.get<Record<string, unknown>[]>(`/nodes/${enc(node)}/apt/versions`).catch(() => null), // not everybody may see them
    ]);
    return { version, way: clockWay(version, packages) };
  }

  /** Who could set the clock of this VM after it slept, and what is in the way. */
  async function clockOf(f: { base: string; conf: Conf; now: { status?: string; lock?: string } }, { version, way }: { version: string | undefined; way: ClockWay }, may: string[]): Promise<GuestCheck["clock"]> {
    const by = way.sets ? ("server" as const) : ("lumina" as const), right = way.sets || may.includes(way.right) ? null : way.right;
    let agent: GuestCheck["clock"]["agent"] = agentOn(f.conf.agent) ? "unknown" : "off";
    if (agent === "unknown" && f.now.status === "running" && !f.now.lock && (may.includes(way.right) || (atLeast(version, [9]) && may.includes("VM.GuestAgent.Audit")))) {
      agent = await pve.get<{ result?: { supported_commands?: { name?: string; enabled?: unknown }[] } }>(`${f.base}/agent/info`).then(
        (i) => (i?.result?.supported_commands?.some((c) => c.name === (way.sets ? "guest-set-time" : "guest-exec") && c.enabled) ? "ready" : "refuses"),
        (err) => (/agent is not running/i.test(err instanceof Error ? err.message : String(err)) ? "silent" : "unknown"));
    }
    return { by, agent, right };
  }

  const rights = async (id: string, path: string): Promise<string[] | null> => {
    try {
      const r = await pve.get<Record<string, Record<string, number>>>(`/access/permissions?path=${enc(path)}${id === tokenId ? "" : `&userid=${enc(id)}`}`);
      return Object.keys(r?.[path] ?? {});
    } catch { return null; }
  };
  /** what one account may do on two paths; null when that cannot be read */
  const holder = async (id: string, path: { vm: string; store: string }): Promise<Holder | null> => {
    const [vm, store] = await Promise.all([rights(id, path.vm), rights(id, path.store)]);
    return vm && store ? { id, vm, store } : null;
  };

  function roomFor(f: { g: Listed; stores: Listed[] }, conf: Conf) {
    const storage = stateStorage(conf, f.stores), s = f.stores.find((x) => x.storage === storage);
    return { storage, need: stateRoom(f.g.maxmem ?? 0), free: s && typeof s.maxdisk === "number" && s.maxdisk > 0 ? Math.max(0, s.maxdisk - (s.disk ?? 0)) : null };
  }

  const control: GuestControl = {
    async check(vmid): Promise<GuestCheck> {
      const { g, node, name, stores, base, conf, now } = await same(vmid, null);
      const room = roomFor({ g, stores }, conf);
      const one = { vm: `/vms/${vmid}`, store: `/storage/${room.storage}` }, all = { vm: "/vms", store: "/storage" };
      const [mine, server] = await Promise.all([holder(tokenId, one), versions(node)]);
      if (!mine) throw new Error("Proxmox did not say what Lumina's token may do");
      const may = { suspend: NEED.suspend.every((p) => mine.vm.includes(p)), store: NEED.store.every((p) => mine.store.includes(p)), remove: NEED.remove.every((p) => mine.vm.includes(p)) };
      const clock = await clockOf({ base, conf, now }, server, mine.vm), way = server.way;
      let setup: GuestCheck["setup"] = null;
      if (!may.suspend || !may.store || !may.remove || clock.right) {
        const [owner, mineAll, ownerAll] = await Promise.all([holder(user, one), holder(tokenId, all), holder(user, all)]);
        const put = (t: Holder | null, u: Holder | null, path: typeof one): GuestSetupText => {
          // where Proxmox sets the clock itself there is no right to ask for
          const lines = (remove: boolean, time: boolean) => (t ? setupCommands(t, u, path, remove, time && !way.sets ? way.right : null) : null) ?? "";
          return { plain: lines(false, false), remove: lines(true, false), clock: lines(false, true), both: lines(true, true) };
        };
        setup = { owner: owner || user === "root@pam" ? null : user, one: put(mine, owner, one), all: put(mineAll, ownerAll, all) };
      }
      fresh();
      return {
        vmid, name, node, uid: guestUid(conf), running: now.status === "running", suspended: now.lock === "suspended", blockers: suspendBlockers(conf, !!g.hastate), rights: may, room,
        startsWithHost: text(conf.onboot) === "1", macs: guestMacs(conf), account: tokenId, clock, setup,
      };
    },

    async suspend(vmid, uid) {
      const { g, stores, base, conf, now } = await same(vmid, uid);
      if (now.status !== "running") throw new GuestBusy("it is not running");
      if (clocks.busy(vmid)) throw new GuestBusy("its clock is being set");
      if (now.lock === "suspending") throw new Error(`An earlier attempt to suspend it failed and left it locked. On its server, run: qm unlock ${vmid}`);
      if (now.lock) throw new GuestBusy(now.lock === "backup" ? "a backup of it is running" : `Proxmox is busy with it (${now.lock})`);
      const stop = suspendBlockers(conf, !!g.hastate)[0];
      if (stop) throw new Error(stop);
      const room = roomFor({ g, stores }, conf);
      // a storage that runs full takes every other VM on it down
      if (room.free !== null && room.free < room.need) throw new Error(`There is not enough room for its memory on storage ${room.storage}: Proxmox sets aside ${gb(room.need)}, and ${gb(room.free)} is free`);
      news.expect(vmid);
      clocks.forget(vmid);
      return pve.post<string>(`${base}/status/suspend`, { todisk: 1 }).catch((err) => { news.forget(vmid); throw err; });
    },

    async wake(vmid, uid, clock) {
      const { base, conf, now } = await same(vmid, uid), start = `${base}/status/start`;
      if (now.status === "running") throw new GuestBusy("it is running already");
      if (!clock) { clocks.forget(vmid); return pve.post<string>(start, {}); }
      const since = slept(vmid);
      const task = await pve.post<string>(start, SYNC).catch((err) => { if (unknownSync(err)) return pve.post<string>(start, {}); throw err; });
      // one that was only off starts with the right time by itself
      if (now.lock === "suspended") clocks.watch(vmid, guestUid(conf), since);
      return task;
    },

    clock(vmid, uid, want) { if (want) clocks.watch(vmid, uid, slept(vmid)); else clocks.forget(vmid); },

    async remove(vmid, uid) {
      const { base, conf, now } = await same(vmid, uid);
      if (now.status !== "stopped") throw new Error("It is running, so it is not deleted");
      if (text(conf.protection) === "1") throw new Error("It is protected against deleting in Proxmox (the VM's Options, Protection). Switch that off there first");
      // purge: it is also taken out of backup jobs and the like. Its backup files stay, and so do disks it no longer lists.
      return pve.del<string>(`${base}?purge=1`);
    },

    outcome,
  };
  return { control, clocks };
}

// ---- backup jobs and sleeping VMs --------------------------------------------------------------------------------------

/** From the log of a backup job: which guests it could not back up, and why ("ERROR: Backup of VM 104 failed - VM is locked (suspended)"). */
export const failedGuests = (lines: string[]): { vmid: number; why: string }[] => lines.flatMap((l) => { const m = /Backup of (?:VM|CT) (\d+) failed - (.*)/.exec(l); return m ? [{ vmid: Number(m[1]), why: m[2].trim() }] : []; });
/** Proxmox does not back up a suspended VM and calls the whole job failed. When that is all there was, nothing is wrong. */
export const onlyAsleep = (failed: { why: string }[]) => failed.length > 0 && failed.every((f) => /is locked \(suspended\)/.test(f.why));
