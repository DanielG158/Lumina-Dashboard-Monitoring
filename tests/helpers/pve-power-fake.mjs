// A Proxmox VE whose VMs can be suspended to disk, woken and deleted, with the rules of the real one: roles on paths (a role on a deeper
// path takes the place of what comes from above, a token never has more than its user, pools add), locks, tasks that take a moment, and
// what it refuses. The commands Lumina shows for the server can be run on it (pveum).
import https from "node:https";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const AUDIT = ["VM.Audit", "Datastore.Audit", "Sys.Audit", "SDN.Audit", "Pool.Audit"];
export const ROLES = {
  PVEAuditor: AUDIT,
  PVEVMUser: ["VM.Audit", "VM.PowerMgmt", "VM.Console", "VM.Backup", "VM.Config.CDROM"],
  PVEVMAdmin: ["VM.Audit", "VM.PowerMgmt", "VM.Console", "VM.Backup", "VM.Config.CDROM", "VM.Config.Disk", "VM.Config.Options", "VM.Allocate", "VM.Snapshot"],
  PVEDatastoreUser: ["Datastore.Audit", "Datastore.AllocateSpace"],
};

/** Who may do what: `acl` is { path: { "lumina@pam!t": ["PVEAuditor"], "lumina@pam": [...] } }. */
export class Access {
  constructor({ acl, privsep = true, pools = {} }) { this.acl = structuredClone(acl); this.privsep = privsep; this.pools = pools; this.roles = structuredClone(ROLES); }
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

/** `slowMs`: for so long the list goes on saying what a VM was doing before (the real one renews it every ten seconds or so) */
export async function powerPve({ vms, access, stores, node = "pve", taskMs = 0, slowMs = 0, token = "lumina@pam!lumina", jobs = [], tasks = [], logs = {} }) {
  const dir = mkdtempSync(join(tmpdir(), "lumina-pvp-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "2", "-subj", "/CN=fake"], { stdio: "ignore" });
  const st = {
    access, down: false, hostUp: 500_000, taskMs, failNext: null, calls: [], writes: [], tasks: [...tasks], logs: { ...logs }, running: new Map(),
    stores: stores ?? [{ storage: "local-lvm", plugintype: "lvmthin", content: "images,rootdir", shared: 0, disk: 100e9, maxdisk: 1000e9 }, { storage: "local", plugintype: "dir", content: "iso,backup", shared: 0, disk: 10e9, maxdisk: 100e9 }],
    vms: new Map(vms.map((v) => [v.vmid, { status: "running", maxmem: 4 * 1024 ** 3, uptime: 90_000, type: "qemu", ...v, conf: { smbios1: `uuid=${uuid(v.vmid)}`, scsi0: VMDISK.replace("ID", v.vmid), onboot: 0, ...(v.conf ?? {}) } }])),
  };
  let n = 0;
  const may = (path, ...privs) => { const has = st.access.of(token, path); const no = privs.find((p) => !has.has(p)); return no ? `Permission check failed (${path}, ${no})` : null; };
  /** starts a task; `done` runs when it is over, unless it was told to fail */
  const task = (type, vmid, done) => {
    const upid = `UPID:${node}:0000${(++n).toString(16)}:00:00:${type}:${vmid}:${token}:`, t = { upid, node, type, id: String(vmid), user: token, starttime: Math.floor(Date.now() / 1000), status: undefined, endtime: undefined };
    const fail = st.failNext; st.failNext = null;
    st.tasks.unshift(t);
    const end = () => { t.endtime = Math.floor(Date.now() / 1000); t.status = fail ?? "OK"; done(!fail); };
    if (st.taskMs) setTimeout(end, st.taskMs); else end();
    return upid;
  };
  const was = (v) => { v.before = { status: v.status, until: Date.now() + slowMs }; };
  const wake = (v) => { was(v); v.status = "running"; delete v.lock; v.uptime = 1; };
  const listed = (v) => (v.before && Date.now() < v.before.until ? v.before.status : v.status);
  const srv = https.createServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (q, s) => {
    let body = ""; q.on("data", (c) => (body += c));
    q.on("end", () => {
      const send = (code, data, msg) => { s.statusCode = code; if (msg) s.statusMessage = msg; s.setHeader("content-type", "application/json"); s.end(JSON.stringify({ data })); };
      if (st.down) return q.socket.destroy();
      if (!String(q.headers.authorization ?? "").startsWith(`PVEAPIToken=${token}=`)) return send(401, null, "no ticket");
      const url = new URL(q.url, "https://x"), p = url.pathname.replace("/api2/json", ""), j = body ? JSON.parse(body) : {};
      st.calls.push(`${q.method} ${p}`);
      if (q.method !== "GET") st.writes.push({ method: q.method, path: p, query: url.search, body: j });
      const m = new RegExp(`^/nodes/${node}/(qemu|lxc)/(\\d+)(?:/(.*))?$`).exec(p), v = m && st.vms.get(Number(m[2]));
      if (q.method === "GET") {
        if (p === "/nodes") return send(200, [{ node, status: "online", cpu: 0.1, mem: 16e9, maxmem: 64e9, disk: 1e9, maxdisk: 1e10, uptime: st.hostUp }]);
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
        if (p === `/nodes/${node}/status`) return send(200, { cpuinfo: { cpus: 16, sockets: 1, model: "Fake" }, loadavg: ["0.1", "0.1", "0.1"], memory: { used: 16e9, total: 64e9 } });
        if (p === `/nodes/${node}/tasks`) return send(200, []);
        if (v && m[3] === "config") return send(200, { name: v.name, ...v.conf, ...(v.lock ? { lock: v.lock } : {}) });
        if (v && m[3] === "status/current") return send(200, { vmid: v.vmid, name: v.name, status: v.status, ...(v.lock ? { lock: v.lock } : {}) });
        if (v && m[3] === "snapshot") return send(200, [{ name: "current" }]);
        return m ? send(500, null, `Configuration file 'nodes/${node}/qemu-server/${m[2]}.conf' does not exist`) : send(403, null, "Forbidden");
      }
      if (!v) return send(500, null, "does not exist");
      if (q.method === "POST" && m[3] === "status/suspend") {
        const no = may(`/vms/${v.vmid}`, "VM.PowerMgmt", ...(j.todisk ? ["VM.Config.Disk"] : []));
        if (no) return send(403, null, no);
        if (v.status !== "running") return send(500, null, `VM ${v.vmid} not running`);
        if (Object.keys(v.conf).some((k) => /^hostpci/.test(k))) return send(500, null, "cannot suspend VM to disk due to passed-through PCI device(s)");
        const store = may("/storage/local-lvm", "Datastore.AllocateSpace");
        if (j.todisk && store) return send(403, null, store);
        if (v.lock) return send(500, null, `VM is locked (${v.lock})`);
        if (!j.todisk) return send(200, task("qmpause", v.vmid, () => {}));
        v.lock = "suspending";
        return send(200, task("qmsuspend", v.vmid, (ok) => { if (ok) { was(v); v.lock = "suspended"; v.status = "stopped"; } /* a failure leaves the lock, as the real one does */ }));
      }
      if (q.method === "POST" && m[3] === "status/start") {
        const no = may(`/vms/${v.vmid}`, "VM.PowerMgmt");
        if (no) return send(403, null, no);
        if (v.lock && v.lock !== "suspended") return send(500, null, `VM is locked (${v.lock})`);
        return send(200, task("qmstart", v.vmid, (ok) => { if (ok) wake(v); }));
      }
      if (q.method === "POST" && m[3] === "status/stop") return send(200, task("qmstop", v.vmid, () => { v.status = "stopped"; }));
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
    url, state: st, vm: (id) => st.vms.get(id), close: () => srv.close(),
    /** somebody starts it in Proxmox itself */
    start: (id) => wake(st.vms.get(id)),
    /** the server restarts: what is set to start with it comes up, suspended or not */
    restartHost() { st.hostUp = 300; for (const v of st.vms.values()) if (Number(v.conf.onboot) === 1) { wake(v); v.uptime = 120; } else if (v.status === "running") v.status = "stopped"; },
    config: (o = {}) => ({ host: url, tokenId: token, tokenSecret: "secret-secret", verifyTls: false, backupMaxAgeDays: 0, ...o }),
  };
}
/** View-only at the top for the token and its user: how the README tells people to begin. */
export const viewOnly = (token = "lumina@pam!lumina") => new Access({ acl: { "/": { [token]: ["PVEAuditor"], [token.split("!")[0]]: ["PVEAuditor"] } } });
/** Everything the time limits need. */
export const fullRights = (token = "lumina@pam!lumina") => new Access({ acl: { "/": { [token]: ["PVEAuditor", "PVEVMAdmin", "PVEDatastoreUser"], [token.split("!")[0]]: ["PVEAuditor", "PVEVMAdmin", "PVEDatastoreUser"] } } });
