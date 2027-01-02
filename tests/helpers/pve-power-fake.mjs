// A Proxmox VE whose VMs can be suspended to disk, woken and deleted, with the rules of the real one: roles on paths (a role on a deeper
// path takes the place of what comes from above, a token never has more than its user, pools add), locks, tasks that take a moment, and
// what it refuses. The commands Lumina shows for the server can be run on it (pveum). Its VMs have a clock that stands still while they
// sleep, and a guest agent, if they are given one; what may be asked of it, and how, depends on the version, as in the real one.
import https from "node:https";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const AUDIT = ["VM.Audit", "Datastore.Audit", "Sys.Audit", "SDN.Audit", "Pool.Audit"];
export const ROLES = {
  PVEAuditor: AUDIT,
  PVEVMUser: ["VM.Audit", "VM.PowerMgmt", "VM.Console", "VM.Backup", "VM.Config.CDROM"],
  PVEVMAdmin: ["VM.Audit", "VM.PowerMgmt", "VM.Console", "VM.Backup", "VM.Config.CDROM", "VM.Config.Disk", "VM.Config.Options", "VM.Allocate", "VM.Snapshot", "VM.Monitor"],
  PVEDatastoreUser: ["Datastore.Audit", "Datastore.AllocateSpace"],
};
/** Version 9 has no VM.Monitor any more: the guest agent has rights of its own there. */
const ROLES9 = { ...ROLES, PVEAuditor: [...AUDIT, "VM.GuestAgent.Audit"], PVEVMAdmin: [...ROLES.PVEVMAdmin.filter((p) => p !== "VM.Monitor"), "VM.GuestAgent.Audit", "VM.GuestAgent.Unrestricted"] };

/** Who may do what: `acl` is { path: { "lumina@pam!t": ["PVEAuditor"], "lumina@pam": [...] } }. */
export class Access {
  constructor({ acl, privsep = true, pools = {}, nine = false }) { this.acl = structuredClone(acl); this.privsep = privsep; this.pools = pools; this.roles = structuredClone(nine ? ROLES9 : ROLES); }
  /** PVE::AccessControl::roles: the deepest path that names the account wins */
  rolesOn(id, path) {
    let found = [];
    const parts = path === "/" ? [""] : path.split("/");
    let cur = "";
    for (const p of parts) {
      cur = p === "" ? "/" : cur === "/" ? `/${p}` : `${cur}/${p}`;
      const here = this.acl[cur]?.[id];
      if (here?.length) found = here;
    }
    return found;
  }
  raw(id, path) {
    if (id === "root@pam") return new Set([...Object.values(this.roles).flat(), "Permissions.Modify"]);
    const roles = [...this.rolesOn(id, path)];
    for (const [pool, m] of Object.entries(this.pools)) if ((m.vms ?? []).some((v) => path === `/vms/${v}`) || (m.stores ?? []).some((s) => path === `/storage/${s}`)) roles.push(...this.rolesOn(id, `/pool/${pool}`));
    return new Set(roles.flatMap((r) => this.roles[r] ?? []));
  }
  of(id, path) {
    if (!id.includes("!")) return this.raw(id, path);
    const user = this.raw(id.split("!")[0], path);
    return this.privsep ? new Set([...this.raw(id, path)].filter((p) => user.has(p))) : user;
  }
  tree(id) {
    const paths = new Set(["/", "/nodes", "/vms", "/storage", "/access", ...Object.keys(this.acl), ...Object.values(this.pools).flatMap((m) => [...(m.vms ?? []).map((v) => `/vms/${v}`), ...(m.stores ?? []).map((s) => `/storage/${s}`)])]);
    return Object.fromEntries([...paths].map((p) => [p, Object.fromEntries([...this.of(id, p)].map((x) => [x, 1]))]));
  }
  /** Runs what Lumina shows, the way a shell and pveum would. */
  pveum(text) {
    for (const line of text.split("\n").filter(Boolean)) {
      const add = /^pveum role add ([\w.-]+) --privs "([\w. ]+)" 2>\/dev\/null \|\| pveum role modify \1 --append 1 --privs "\2"$/.exec(line);
      if (add) { this.roles[add[1]] = [...new Set([...(this.roles[add[1]] ?? []), ...add[2].split(" ")])]; continue; }
      const acl = /^pveum acl modify (\/[\w./-]+) --roles ([\w.-]+)((?: --(?:tokens|users) '[^']+')+)$/.exec(line);
      if (!acl) throw new Error(`pveum does not know this: ${line}`);
      for (const [, , id] of acl[3].matchAll(/--(tokens|users) '([^']+)'/g)) { const at = (this.acl[acl[1]] ??= {}); at[id] = [...new Set([...(at[id] ?? []), acl[2]])]; }
    }
  }
}

const VMDISK = "local-lvm:vm-ID-disk-0,size=32G";
export const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const newer = (v, min) => { const n = v.match(/\d+/g).map(Number); for (let i = 0; i < min.length; i++) if ((n[i] ?? 0) !== min[i]) return (n[i] ?? 0) > min[i]; return true; };

/**
 * `slowMs`: for so long the list goes on saying what a VM was doing before (the real one renews it every ten seconds or so). `version` and
 * `server`: of Proxmox, and of its package qemu-server. A VM's `agent`: { up, exec, set, os, hwclock }, with conf.agent switched on.
 */
export async function powerPve({ vms, access, stores, node = "pve", taskMs = 0, slowMs = 0, token = "lumina@pam!lumina", jobs = [], tasks = [], logs = {}, version = "8.4.1", server = version }) {
  const dir = mkdtempSync(join(tmpdir(), "lumina-pvp-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "2", "-subj", "/CN=fake"], { stdio: "ignore" });
  const st = {
    access, down: false, hostUp: 500_000, taskMs, failNext: null, calls: [], writes: [], tasks: [...tasks], logs: { ...logs }, running: new Map(),
    stores: stores ?? [{ storage: "local-lvm", plugintype: "lvmthin", content: "images,rootdir", shared: 0, disk: 100e9, maxdisk: 1000e9 }, { storage: "local", plugintype: "dir", content: "iso,backup", shared: 0, disk: 10e9, maxdisk: 100e9 }],
    /** how far the server's own clock is off (ms); how many times letting a VM go on fails; what was run in VMs */
    hostOff: 0, stuck: 0, ran: [], jobs: new Map(),
    vms: new Map(vms.map((v) => [v.vmid, { status: "running", maxmem: 4 * 1024 ** 3, uptime: 90_000, type: "qemu", /** its clock, compared with the real time (ms) */ off: 0, ...v, agent: v.agent && { up: true, exec: true, set: true, os: "ubuntu", hwclock: true, ...v.agent }, conf: { smbios1: `uuid=${uuid(v.vmid)}`, scsi0: VMDISK.replace("ID", v.vmid), onboot: 0, ...(v.agent ? { agent: "1" } : {}), ...(v.conf ?? {}) } }])),
  };
  const nine = newer(version, [9]), syncs = newer(server, [9, 2, 19]), host = () => Date.now() + st.hostOff;
  let n = 0, current = "";
  /** the task that ends right now, for what Proxmox writes into it */
  const upid0 = () => current;
  const may = (path, ...privs) => { const has = st.access.of(token, path); const no = privs.find((p) => !has.has(p)); return no ? `Permission check failed (${path}, ${no})` : null; };
  /** starts a task; `done` runs when it is over, unless it was told to fail */
  const task = (type, vmid, done) => {
    const upid = `UPID:${node}:0000${(++n).toString(16)}:00:00:${type}:${vmid}:${token}:`, t = { upid, node, type, id: String(vmid), user: token, starttime: Math.floor(Date.now() / 1000), status: undefined, endtime: undefined };
    const fail = st.failNext; st.failNext = null;
    st.tasks.unshift(t);
    const end = () => { t.endtime = Math.floor(Date.now() / 1000); t.status = fail ?? "OK"; current = upid; done(!fail); };
    if (st.taskMs) setTimeout(end, st.taskMs); else end();
    return upid;
  };
  const was = (v) => { v.before = { status: v.status, until: Date.now() + slowMs }; };
  /** Starts it. With its memory on disk it carries on, with the clock it had; without, it reads the time from the server. */
  const wake = (v) => { was(v); v.status = "running"; delete v.lock; v.uptime = 1; v.off = v.froze === undefined ? 0 : v.froze - Date.now(); delete v.froze; };
  const freeze = (v) => { v.froze = Date.now() + v.off; };
  const agentOn = (v) => /^1|enabled=1/.test(String(v.conf.agent ?? ""));
  /** what Proxmox writes into the task when it was asked to set the clock */
  const sync = (v) => {
    if (!agentOn(v)) return [];
    if (!v.agent?.up) return ["skipping guest time sync - agent configured but not running?"];
    if (!v.agent.set) return ["could not sync guest time after resume - Agent error: Command guest-set-time has been disabled: the command is not allowed"];
    v.off = host() - Date.now();
    return [v.agent.hwclock ? "synced guest clock via guest agent to 2027-01-02 12:19:29" : "could not sync guest time after resume - Agent error: child process has failed to set hardware clock to system time: failed to exec '/sbin/hwclock': No such file or directory"];
  };
  /** why a request to the guest agent is refused; `run`: for a command in the VM */
  const agentNo = (v, run) => {
    const path = `/vms/${v.vmid}`, has = st.access.of(token, path), need = !nine ? ["VM.Monitor"] : run ? ["VM.GuestAgent.Unrestricted"] : ["VM.GuestAgent.Audit", "VM.GuestAgent.Unrestricted"];
    if (!need.some((p) => has.has(p))) return [403, null, `Permission check failed (${path}, ${need.join("|")})`];
    if (!agentOn(v)) return [500, null, "No QEMU guest agent configured"];
    if (v.status !== "running") return [500, null, `VM ${v.vmid} is not running`];
    return v.agent?.up ? null : [500, null, "QEMU guest agent is not running"];
  };
  const listed = (v) => (v.before && Date.now() < v.before.until ? v.before.status : v.paused ? "paused" : v.status);
  const srv = https.createServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (q, s) => {
    let body = ""; q.on("data", (c) => (body += c));
    q.on("end", () => {
      const send = (code, data, msg, errors) => { s.statusCode = code; if (msg) s.statusMessage = msg; s.setHeader("content-type", "application/json"); s.end(JSON.stringify({ data, ...(errors ? { errors } : {}) })); };
      if (st.down) return q.socket.destroy();
      if (!String(q.headers.authorization ?? "").startsWith(`PVEAPIToken=${token}=`)) return send(401, null, "no ticket");
      const url = new URL(q.url, "https://x"), p = url.pathname.replace("/api2/json", ""), j = body ? JSON.parse(body) : {};
      st.calls.push(`${q.method} ${p}`);
      if (q.method !== "GET") st.writes.push({ method: q.method, path: p, query: url.search, body: j });
      const m = new RegExp(`^/nodes/${node}/(qemu|lxc)/(\\d+)(?:/(.*))?$`).exec(p), v = m && st.vms.get(Number(m[2]));
      if (q.method === "GET") {
        if (p === "/nodes") return send(200, [{ node, status: "online", cpu: 0.1, mem: 16e9, maxmem: 64e9, disk: 1e9, maxdisk: 1e10, uptime: st.hostUp }]);
        if (p === "/version") return send(200, { version, release: version.split(".").slice(0, 2).join("."), repoid: "fake" });
        if (p === `/nodes/${node}/time` || p === `/nodes/${node}/apt/versions`) {
          const no = may(`/nodes/${node}`, "Sys.Audit");
          if (no) return send(403, null, no);
          return send(200, p.endsWith("/time") ? { time: Math.floor(host() / 1000), localtime: Math.floor(host() / 1000), timezone: "Asia/Jakarta" } : [{ Package: "pve-manager", Version: version, OldVersion: version, CurrentState: "Installed" }, { Package: "qemu-server", Version: server, OldVersion: server, CurrentState: "Installed" }]);
        }
        if (p === "/cluster/resources") return send(200, [
          ...[...st.vms.values()].filter((x) => st.access.of(token, `/vms/${x.vmid}`).has("VM.Audit")).map((x) => ({ type: x.type, id: `${x.type}/${x.vmid}`, vmid: x.vmid, name: x.name, node, status: listed(x), ...(x.lock ? { lock: x.lock } : {}), template: x.template ? 1 : 0, maxcpu: 2, cpu: 0, maxmem: x.maxmem, mem: x.status === "running" ? x.maxmem / 2 : 0, maxdisk: 32e9, uptime: x.status === "running" ? x.uptime : 0, ...(x.hastate ? { hastate: x.hastate } : {}) })),
          ...st.stores.map((x) => ({ type: "storage", id: `storage/${node}/${x.storage}`, node, status: "available", ...x })),
        ]);
        if (p === "/cluster/tasks") return send(200, st.tasks.map(({ upid, ...t }) => ({ upid, ...t })));
        if (p === "/cluster/backup") return send(200, jobs);
        if (p === "/access/permissions") {
          const path = url.searchParams.get("path"), who = url.searchParams.get("userid") ?? token;
          if (who !== token && !st.access.of(token, "/access").has("Sys.Audit")) return send(403, null, "Permission check failed (/access, Sys.Audit)");
          return send(200, path ? { [path]: Object.fromEntries([...st.access.of(who, path)].map((x) => [x, 1])) } : st.access.tree(who));
        }
        const t = /^\/nodes\/[^/]+\/tasks\/([^/]+)\/(status|log)$/.exec(p);
        if (t) {
          const upid = decodeURIComponent(t[1]), x = st.tasks.find((y) => y.upid === upid);
          if (!x) return send(500, null, "no such task");
          return t[2] === "log" ? send(200, (st.logs[upid] ?? []).map((l, i) => ({ n: i + 1, t: l }))) : send(200, { upid, status: x.endtime ? "stopped" : "running", exitstatus: x.endtime ? x.status : undefined });
        }
        if (p === `/nodes/${node}/status`) return send(200, { pveversion: `pve-manager/${version}/fake`, cpuinfo: { cpus: 16, sockets: 1, model: "Fake" }, loadavg: ["0.1", "0.1", "0.1"], memory: { used: 16e9, total: 64e9 } });
        if (p === `/nodes/${node}/tasks`) return send(200, []);
        if (v && m[3] === "config") return send(200, { name: v.name, ...v.conf, ...(v.lock ? { lock: v.lock } : {}) });
        if (v && m[3] === "status/current") return send(200, { vmid: v.vmid, name: v.name, status: v.status, qmpstatus: v.paused ? "paused" : v.status, ...(v.lock ? { lock: v.lock } : {}) });
        if (v && m[3] === "snapshot") return send(200, [{ name: "current" }]);
        if (v && m[3]?.startsWith("agent/")) {
          const what = m[3].slice(6), no = agentNo(v, what === "exec-status");
          if (no) return send(...no);
          if (what === "get-time") return send(200, { result: Math.round(Date.now() + v.off) * 1e6 });
          if (what === "info") return send(200, { result: { version: "9.2.0", supported_commands: [["guest-get-time", true], ["guest-set-time", v.agent.set], ["guest-exec", v.agent.exec], ["guest-exec-status", v.agent.exec]].map(([name, enabled]) => ({ name, enabled, "success-response": true })) } });
          if (what === "get-osinfo") return v.agent.os ? send(200, { result: { id: v.agent.os } }) : send(500, null, "Agent error: The command guest-get-osinfo has not been found");
          if (what === "exec-status") { const j2 = st.jobs.get(Number(url.searchParams.get("pid"))); return j2 ? send(200, j2) : send(500, null, "Agent error: PID does not exist"); }
          return send(500, null, "Agent error: nothing there");
        }
        return m ? send(500, null, `Configuration file 'nodes/${node}/qemu-server/${m[2]}.conf' does not exist`) : send(403, null, "Forbidden");
      }
      if (!v) return send(500, null, "does not exist");
      // a parameter this version does not know: the whole request is refused
      if (["status/start", "status/resume"].includes(m[3]) && "sync-time-on-resume" in j && !syncs) return send(400, null, "Parameter verification failed.", { "sync-time-on-resume": "property is not defined in schema and the schema does not allow additional properties" });
      if (q.method === "POST" && m[3] === "agent/exec") {
        const no = agentNo(v, true);
        if (no) return send(...no);
        if (Array.isArray(j.command) !== newer(version, [8])) return send(400, null, "Parameter verification failed.", { command: newer(version, [8]) ? "type check ('array') failed" : "type check ('string') failed - got ARRAY" });
        if (!v.agent.exec) return send(500, null, "Agent error: Command guest-exec has been disabled: the command is not allowed");
        const line = Array.isArray(j.command) ? j.command : j.command.replace(/[,;]/g, " ").split(/\s+/), pid = 4000 + st.jobs.size;
        st.ran.push({ vmid: v.vmid, line });
        const unix = /^@(\d+)$/.exec(line[2] ?? "")?.[1], win = /FromFileTime\((\d+)\)/.exec(line.join(" "))?.[1];
        const to = v.agent.deny ? null : v.agent.os === "mswindows" ? win && /^powershell/.test(line[0]) && Number(BigInt(win) / 10_000n - 11_644_473_600_000n) : v.agent.os === "freebsd" ? line.slice(0, 3).join(" ") === "date -f %s" && Number(line[3]) * 1000 : line.slice(0, 2).join(" ") === "date -s" && unix && Number(unix) * 1000;
        if (to && !v.agent.stubborn) v.off = to - Date.now();
        st.jobs.set(pid, to ? { exited: 1, exitcode: 0 } : { exited: 1, exitcode: 1, "err-data": `${typeof v.agent.deny === "string" ? v.agent.deny : "date: invalid date"}\n` });
        return send(200, { pid });
      }
      if (q.method === "POST" && m[3] === "status/resume") {
        const no = may(`/vms/${v.vmid}`, "VM.PowerMgmt");
        if (no) return send(403, null, no);
        if (v.status !== "running") return send(500, null, `VM ${v.vmid} not running`);
        if (v.paused && st.stuck > 0) { st.stuck--; st.failNext = `can't lock file '/var/lock/qemu-server/lock-${v.vmid}.conf' - got timeout`; }
        const upid = task("qmresume", v.vmid, (ok) => { if (ok && v.paused) { v.before = { status: "paused", until: Date.now() + slowMs }; v.paused = false; v.off = v.froze - Date.now(); delete v.froze; st.logs[upid0()] = j["sync-time-on-resume"] ? sync(v) : []; } });
        return send(200, upid);
      }
      if (q.method === "POST" && m[3] === "status/suspend") {
        const no = may(`/vms/${v.vmid}`, "VM.PowerMgmt", ...(j.todisk ? ["VM.Config.Disk"] : []));
        if (no) return send(403, null, no);
        if (v.status !== "running") return send(500, null, `VM ${v.vmid} not running`);
        if (Object.keys(v.conf).some((k) => /^hostpci/.test(k))) return send(500, null, "cannot suspend VM to disk due to passed-through PCI device(s)");
        const store = may("/storage/local-lvm", "Datastore.AllocateSpace");
        if (j.todisk && store) return send(403, null, store);
        if (v.lock) return send(500, null, `VM is locked (${v.lock})`);
        if (!j.todisk) return send(200, task("qmpause", v.vmid, (ok) => { if (ok && !v.paused) { freeze(v); v.paused = true; } }));
        v.lock = "suspending";
        return send(200, task("qmsuspend", v.vmid, (ok) => { if (ok) { was(v); freeze(v); v.lock = "suspended"; v.status = "stopped"; } /* a failure leaves the lock, as the real one does */ }));
      }
      if (q.method === "POST" && m[3] === "status/start") {
        const no = may(`/vms/${v.vmid}`, "VM.PowerMgmt");
        if (no) return send(403, null, no);
        if (v.lock && v.lock !== "suspended") return send(500, null, `VM is locked (${v.lock})`);
        return send(200, task("qmstart", v.vmid, (ok) => { if (!ok) return; const slept = v.froze !== undefined; wake(v); if (slept && j["sync-time-on-resume"]) st.logs[upid0()] = sync(v); }));
      }
      if (q.method === "POST" && m[3] === "status/stop") return send(200, task("qmstop", v.vmid, () => { v.status = "stopped"; delete v.froze; v.paused = false; }));
      if (q.method === "DELETE" && !m[3]) {
        const no = may(`/vms/${v.vmid}`, "VM.Allocate");
        if (no) return send(403, null, no);
        if (Number(v.conf.protection) === 1) return send(500, null, `can't remove VM ${v.vmid} - protection mode enabled`);
        if (v.status === "running") return send(500, null, `VM ${v.vmid} is running - destroy failed`);
        return send(200, task("qmdestroy", v.vmid, (ok) => { if (ok) st.vms.delete(v.vmid); }));
      }
      return send(403, null, "Forbidden");
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `https://127.0.0.1:${srv.address().port}`;
  return {
    /** how far the clock of a VM is behind the real time (seconds) */
    behind: (id) => -st.vms.get(id).off / 1000,
    /** it has slept for so much longer already (seconds) */
    sleptLonger: (id, s) => { st.vms.get(id).froze -= s * 1000; },
    url, state: st, vm: (id) => st.vms.get(id), close: () => srv.close(),
    /** somebody starts it in Proxmox itself */
    start: (id) => wake(st.vms.get(id)),
    /** the server restarts: what is set to start with it comes up, suspended or not */
    restartHost() { st.hostUp = 300; for (const v of st.vms.values()) if (Number(v.conf.onboot) === 1) { wake(v); v.uptime = 120; } else if (v.status === "running") { v.status = "stopped"; delete v.froze; } },
    config: (o = {}) => ({ host: url, tokenId: token, tokenSecret: "secret-secret", verifyTls: false, backupMaxAgeDays: 0, ...o }),
  };
}
/** View-only at the top for the token and its user: how the README tells people to begin. `nine`: on Proxmox 9 */
export const viewOnly = (token = "lumina@pam!lumina", nine = false) => new Access({ nine, acl: { "/": { [token]: ["PVEAuditor"], [token.split("!")[0]]: ["PVEAuditor"] } } });
/** Everything the time limits need. */
export const fullRights = (token = "lumina@pam!lumina", nine = false) => new Access({ nine, acl: { "/": { [token]: ["PVEAuditor", "PVEVMAdmin", "PVEDatastoreUser"], [token.split("!")[0]]: ["PVEAuditor", "PVEVMAdmin", "PVEDatastoreUser"] } } });
