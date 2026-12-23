// Backup warnings that can be trusted: a token that may not list backup files (Proxmox then answers "none", without an error)
// gets its answer from the job history; guests in use that no job includes are reported; nothing but reading is ever asked of
// Proxmox. Also: error counts that grow are noticed across restarts, and an alert that gets worse is announced again.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import https from "node:https";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "lumina-bk-"));
process.env.LUMINA_DATA = join(dir, "data");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const mod = (await import(ROOT + "/packages/modules/proxmox/dist/index.js")).default;
const b = await import(ROOT + "/packages/modules/proxmox/dist/backups.js");
const sdk = await import(ROOT + "/packages/sdk/dist/index.js");
const { AlertEngine } = await import(ROOT + "/packages/core/dist/alerts.js");
const remote = await import(ROOT + "/packages/modules/lumina-remote/dist/index.js");
const quiet = { info() {}, warn() {}, error() {} };
const memory = () => { const m = new Map(); return { raw: m, get: (k) => (m.has(k) ? JSON.parse(m.get(k)) : null), set: (k, v) => { m.set(k, JSON.stringify(v)); } }; };

// ===== a fake Proxmox =====
const now = Math.floor(Date.now() / 1000), day = 86400;
const vm = (vmid, name, status = "running", more = {}) => ({ type: "qemu", id: `qemu/${vmid}`, vmid, name, node: "pve", status, cpu: 0, mem: 1e8, maxmem: 1e9, maxdisk: 8e9, uptime: 100, template: 0, ...more });
const auditor = { "Sys.Audit": 1, "Datastore.Audit": 1, "VM.Audit": 1 };
const base = () => ({
  guests: [vm(101, "daily"), vm(102, "in-group"), vm(103, "never"), vm(104, "old"), vm(105, "intranet"), vm(106, "leftover", "stopped"), vm(107, "scratch"), vm(108, "elsewhere"), vm(109, "tmpl", "stopped", { template: 1 })],
  perms: { "/": auditor, "/vms": auditor, "/storage": auditor, "/nodes": auditor },
  files: [],
  jobs: [{ id: "a", enabled: 1, vmid: "101", schedule: "sun 01:00", storage: "nas" }, { id: "b", enabled: 1, vmid: "102,103", schedule: "sun 02:00", storage: "nas" }, { id: "c", enabled: 1, vmid: "104", schedule: "sun 03:00", storage: "nas" }, { id: "d", enabled: 1, vmid: "108", node: "other", schedule: "sun 03:00", storage: "nas" }],
  tasks: [
    { upid: "UPID:pve:1", type: "vzdump", id: "101", starttime: now - 2 * day, endtime: now - 2 * day + 60, status: "OK" },
    { upid: "UPID:pve:2", type: "vzdump", id: "", starttime: now - 3 * day, endtime: now - 3 * day + 600, status: "job errors" },
    { upid: "UPID:pve:3", type: "vzdump", id: "104", starttime: now - day, endtime: now - day + 60, status: "command 'vzdump' failed" },
    { upid: "UPID:pve:4", type: "vzdump", id: "104", starttime: now - 20 * day, endtime: now - 20 * day + 60, status: "OK" },
    { upid: "UPID:pve:5", type: "vzdump", id: "108", starttime: now - 4 * day, endtime: now - 4 * day + 60, status: "OK" },
  ],
  log: ["INFO: starting new backup job: vzdump 102 103 --storage nas", "INFO: Starting Backup of VM 102 (qemu)", "INFO: Finished Backup of VM 102 (00:01:00)", "INFO: Starting Backup of VM 103 (qemu)", "ERROR: Backup of VM 103 failed - no space left"],
});
let S = base();
const asked = [];
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "2", "-subj", "/CN=fake"], { stdio: "ignore" });
const srv = https.createServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (q, s) => {
  q.resume();
  q.on("end", () => {
    const p = q.url.replace("/api2/json", "");
    asked.push(`${q.method} ${p}`);
    const send = (d) => { s.statusCode = d === null || d === undefined ? 403 : 200; s.setHeader("content-type", "application/json"); s.end(JSON.stringify({ data: d })); };
    if (p === "/nodes") return send([{ node: "pve", status: "online", cpu: 0, mem: 1, maxmem: 2, disk: 1, maxdisk: 2, uptime: 9 }]);
    if (p === "/cluster/resources") return send([...S.guests, { type: "storage", id: "storage/pve/nas", storage: "nas", node: "pve", plugintype: "cifs", content: "backup", status: "available", disk: 1, maxdisk: 10, shared: 1 }]);
    if (p === "/access/permissions") return send(S.perms);
    if (p === "/cluster/backup") return send(S.jobs);
    if (p.startsWith("/nodes/pve/storage/nas/content")) return send(S.files);
    if (p.startsWith("/nodes/pve/tasks?")) return send(S.tasks);
    if (p.startsWith("/nodes/pve/tasks/")) return send(S.log?.map((t, n) => ({ n: n + 1, t })));
    if (p === "/nodes/pve/disks/list") return send(S.disks);
    if (p.startsWith("/nodes/pve/disks/smart")) return send(S.smart);
    return send(null);
  });
}).listen(0, "127.0.0.1");
await new Promise((r) => srv.once("listening", r));
const make = (mem, more = {}) => mod.create(mod.configSchema.parse({ host: `https://127.0.0.1:${srv.address().port}`, tokenId: "u@pve!t", tokenSecret: "s", backupMaxAgeDays: 8, backupExclude: "107", ...more }), { instanceId: "P", log: quiet, emit() {}, memory: mem });
const judge = (i, d) => { const r = i.alerts(d); const l = Array.isArray(r) ? { conditions: r, unknown: [] } : r; return { ...l, by: Object.fromEntries(l.conditions.map((c) => [c.key, c])) }; };

// ===== a view-only token =====
const mem = memory();
{
  const i = await make(mem);
  const d = await i.poll();
  const g = (id) => d.guests.find((x) => x.vmid === id);
  const a = judge(i, d);
  check("a token that cannot list backup files takes the newest backup from the job history", g(101).backupKnown === "history" && g(101).lastBackup === now - 2 * day, JSON.stringify([g(101).lastBackup, g(101).backupKnown]));
  check("...so a guest that was backed up raises nothing", !a.by["backup-missing:101"] && !a.by["backup-stale:101"], Object.keys(a.by).join(","));
  check("a job for several guests counts for the ones its log says finished, even when another failed", g(102).lastBackup === now - 3 * day && !a.by["backup-missing:102"]);
  check("a guest whose backup never worked is still reported, saying where that was looked up", /job history has no successful backup of it in the last 60 days/.test(a.by["backup-missing:103"]?.detail ?? ""), JSON.stringify(a.by["backup-missing:103"]));
  check("a failed run is not a backup: the last good one counts (20 days)", /20 day/.test(a.by["backup-stale:104"]?.detail ?? ""), JSON.stringify(a.by["backup-stale:104"]));
  check("a guest in use that no job includes is reported once, by name", a.by["backup-nojob"]?.severity === "warning" && a.by["backup-nojob"].title === "intranet (VM 105) is in no backup job", JSON.stringify(a.by["backup-nojob"]));
  check("stopped, excluded and template guests, and one backed up some other way, are not in it", d.noBackupJob.guests.map((x) => x.vmid).join() === "105", JSON.stringify(d.noBackupJob));
  check("a job limited to another node does not cover a guest here", g(108).backupCovered === false && g(108).lastBackup === now - 4 * day);
  const logs = asked.filter((x) => /\/tasks\/.*\/log\?/.test(x)).length;
  await i.poll();
  check("a finished job's log is read only once", logs === 1 && asked.filter((x) => /\/tasks\/.*\/log\?/.test(x)).length === 1, String(logs));
  const rev = a.by["backup-nojob"].rev;

  // the guest stops for a moment, then a new one appears
  S.guests = S.guests.map((x) => (x.vmid === 105 ? { ...x, status: "stopped" } : x));
  let e = judge(i, await i.poll());
  check("stopping the guest for a moment neither closes nor repeats the alert", e.by["backup-nojob"]?.rev === rev, JSON.stringify(e.by["backup-nojob"]));
  S.guests = [...S.guests.map((x) => (x.vmid === 105 ? { ...x, status: "running" } : x)), vm(110, "shopfloor")];
  e = judge(i, await i.poll());
  check("a new guest without a job is news", e.by["backup-nojob"].rev !== rev && e.by["backup-nojob"].title === "2 guests are in no backup job" && /intranet \(105\), shopfloor \(110\)/.test(e.by["backup-nojob"].detail), JSON.stringify(e.by["backup-nojob"]));
  const rev2 = e.by["backup-nojob"].rev;
  const again = await make(mem);
  e = judge(again, await again.poll());
  check("after a restart it is not news again", e.by["backup-nojob"].rev === rev2, e.by["backup-nojob"].rev);
  S.jobs = null;
  e = judge(i, await i.poll());
  check("when the job list cannot be read, open alerts are left alone and none is made up", !e.by["backup-nojob"] && e.unknown.includes("backup-nojob"), e.unknown.join(","));
  await i.dispose?.(); await again.dispose?.();
}
// ===== nothing readable: neither files nor history =====
{
  S = base(); S.perms = { "/": { "VM.Audit": 1 } };
  const i = await make(memory());
  const d = await i.poll(); const a = judge(i, d);
  check("when neither the files nor the history may be read, Lumina says 'not known' instead of 'no backup'", d.guests.find((x) => x.vmid === 101).backupKnown === null && !a.conditions.some((c) => /^backup-(missing|stale)/.test(c.key)) && a.unknown.includes("backup-missing:101"), Object.keys(a.by).join(","));
}
// ===== a token that may list the files =====
{
  S = base(); const full = { ...auditor, "Datastore.Allocate": 1 }; S.perms = { "/": full, "/storage": full, "/vms": auditor, "/nodes": auditor };
  S.files = [{ vmid: 102, ctime: now - day, size: 5 }];
  asked.length = 0;
  const i = await make(memory());
  const d = await i.poll(); const a = judge(i, d);
  check("with the files readable they are the truth: a run that says OK but left no file is reported", d.guests.find((x) => x.vmid === 102).backupKnown === "files" && /No backup file was found/.test(a.by["backup-missing:101"]?.detail ?? ""), JSON.stringify(a.by["backup-missing:101"]));
  check("...and the job history is not even asked for", !asked.some((x) => /typefilter=vzdump/.test(x)));
  S.jobs = [];
  const none = judge(i, await i.poll());
  check("a Proxmox without any job says so", /This Proxmox has no backup job that includes/.test(none.by["backup-nojob"]?.detail ?? ""), JSON.stringify(none.by["backup-nojob"]));
  const off = await make(memory(), { backupMaxAgeDays: 0 });
  check("with the backup warnings off, none of them are raised", !judge(off, await off.poll()).conditions.some((c) => c.key.startsWith("backup-")));
}
check("Lumina only ever read from Proxmox: not one request could start a backup or a restore", asked.length > 20 && asked.every((x) => x.startsWith("GET ")), [...new Set(asked.map((x) => x.split(" ")[0]))].join(","));

check("permissions: a storage's own entry wins, and a parent only counts when it is passed down",
  b.seesBackupFiles({ "/": { "Datastore.Allocate": 1 } }, "nas", 1) && !b.seesBackupFiles({ "/": { "Datastore.Allocate": 0 } }, "nas", 1) && !b.seesBackupFiles({ "/": { "Datastore.Allocate": 1 }, "/storage/nas": { "Datastore.Audit": 1 } }, "nas", 1)
  && b.seesBackupFiles({ "/storage": { "Datastore.AllocateSpace": 1 }, "/vms/7": { "VM.Backup": 0 } }, "nas", 7) && !b.seesBackupFiles({ "/storage": { "Datastore.AllocateSpace": 1 }, "/vms/7": { "VM.Backup": 0 } }, "nas", 8));

// ===== counts that grow =====
{
  const D = 86400_000, t0 = Date.parse("2026-12-01T10:00:00Z");
  const m = memory();
  let h = sdk.countHistory(m);
  h.record("X", { defects: 0, uncorrected: 19, pending: null }, t0);
  check("the first reading is only the starting point", h.trend("X", t0).rise === null && h.trend("X", t0).since === t0);
  h.record("X", { defects: 0, uncorrected: 19 }, t0 + D);
  check("the same counts again are not written down again", h.trend("X", t0 + D).points.length === 1);
  h = sdk.countHistory(m); // a restart
  h.record("X", { defects: 2, uncorrected: 24 }, t0 + 3 * D);
  const t = h.trend("X", t0 + 3 * D);
  check("a rise is noticed across a restart, from what to what", t.rise?.uncorrected.from === 19 && t.rise.uncorrected.to === 24 && t.rise.defects.to === 2 && t.riseAt === t0 + 3 * D, JSON.stringify(t));
  check("...and put into words", sdk.describeRise(t.rise) === "0 → 2 bad sectors, 19 → 24 reads or writes it could not recover", sdk.describeRise(t.rise));
  check("a week without another rise and it is over", h.trend("X", t0 + 10 * D + 1000).rise === null && h.trend("X", t0 + 10 * D + 1000).points.length === 2);
  h.record("X", { defects: 0, uncorrected: 0 }, t0 + 11 * D); h.record("X", { defects: 2, uncorrected: 24 }, t0 + 12 * D);
  check("a drive that answers 0 once and its old count again has not got worse", h.trend("X", t0 + 12 * D).rise === null);
  h.record("X", { uncorrected: 25 }, t0 + 12 * D); const r1 = sdk.riseRev(h.trend("X", t0 + 12 * D));
  h.record("X", { uncorrected: 26 }, t0 + 12 * D + 3600_000); const r2 = sdk.riseRev(h.trend("X", t0 + 12 * D + 3600_000));
  h.record("X", { uncorrected: 27 }, t0 + 13 * D); const r3 = sdk.riseRev(h.trend("X", t0 + 13 * D));
  check("it is announced at most once a day per drive", r1 === r2 && r2 !== r3, [r1, r2, r3].join(" "));
  h.record("NEW", { defects: 5 }, t0 + 13 * D);
  check("a replaced drive (another serial number) starts afresh", h.trend("NEW", t0 + 13 * D).rise === null);
  { const g = sdk.countHistory(memory()); g.record("Z", { defects: 0, uncorrected: 19 }, t0); g.record("Z", { iloUncorrected: 19 }, t0 + D);
    check("a second place that starts reporting the same count is not growth", g.trend("Z", t0 + D).rise === null, JSON.stringify(g.trend("Z", t0 + D).rise)); }
  check("counters the drive does not report are left out", sdk.countHistory(memory()).trend("nobody") === null);
}
// the same for a disk Proxmox reads itself
{
  S = base(); S.disks = [{ devpath: "/dev/sdb", model: "ST4000", serial: "Z1", size: 4e12, type: "hdd", health: "PASSED" }];
  S.smart = { attributes: [{ id: 5, name: "Reallocated_Sector_Ct", raw: "2" }] };
  const m = memory();
  const poll = async () => { const i = await make(m); await i.poll(); for (let n = 0; n < 40; n++) { const d = await i.poll(); if (d.disks[0].smart) return { d, a: judge(i, d) }; await new Promise((r) => setTimeout(r, 50)); } throw new Error("no SMART"); };
  const one = await poll();
  S.smart = { attributes: [{ id: 5, name: "Reallocated_Sector_Ct", raw: "9" }] };
  const two = await poll();
  check("a disk Proxmox reads directly is watched the same way", !one.a.by["disk-growth:pve:/dev/sdb"] && /2 → 9 bad sectors/.test(two.a.by["disk-growth:pve:/dev/sdb"]?.detail ?? "") && two.a.by["disk-growth:pve:/dev/sdb"].severity === "warning", JSON.stringify(two.a.by["disk-growth:pve:/dev/sdb"]));
}

// ===== worse means: announced again =====
{
  let id = 0; const resolved = [], sent = [], kept = {}, rows = [];
  const store = { events: { firing: () => rows, insert: () => ++id, resolve: (i) => resolved.push(i), setNotified() {}, raisedSince: () => [], habit: () => ({ times: 1, typicalSec: null }) }, settings: { get: (k, d) => kept[k] ?? d, set: (k, v) => { kept[k] = v; } } };
  const engine = () => new AlertEngine(store, { emit() {} }, async (n) => { sent.push(n); }, () => ({ confirmPolls: 2, muted: [] }));
  let e = engine();
  const see = (rev, title = "Drive is getting worse") => e.evaluate("Prox", { conditions: [{ key: "drive-growth:X", severity: "warning", title, rev }], down: false, error: null });
  await see("1"); await see("1"); await see("1");
  check("an alert is announced once while nothing changes", sent.length === 1 && e.active().length === 1);
  e.acknowledge("Prox", "drive-growth:X", "daniel", null);
  await see("2", "Drive is getting worse: more");
  const a = e.active();
  check("when it gets worse it is announced again at once, without a 'fixed' message", sent.length === 2 && sent.every((n) => n.kind === "new") && a.length === 1 && a[0].title.endsWith("more"), JSON.stringify(sent.map((n) => [n.kind, n.title])));
  check("the earlier acknowledgement does not cover it, and the history has both steps", a[0].acknowledged === null && a[0].id === 2 && resolved.join() === "1");
  rows.push({ id: 2, instanceId: "Prox", key: "drive-growth:X", severity: "warning", title: "t", detail: null, ts: 1, notified: true });
  e = engine(); await see("2");
  check("a restart of Lumina does not announce it again", sent.length === 2);
  await see("3");
  check("...but the next change does", sent.length === 3);
  await e.evaluate("Prox", { conditions: [], down: false, error: null }); await e.evaluate("Prox", { conditions: [], down: false, error: null });
  check("and when it is over that is said once", sent.length === 4 && sent[3].kind === "resolved" && e.active().length === 0);
}

// ===== what another Lumina reports keeps its weight =====
{
  const active = ["info", "warning", "critical"].map((severity, n) => ({ instanceId: "Prox-1", key: `k${n}`, severity, title: `t${n}`, detail: null, since: 1, ...(n ? {} : { rev: "7" }) }));
  const dg = remote.digest([{ instanceId: "Prox-1", moduleId: "ilo4", status: "connected", enabled: true, data: {} }], { active });
  const def = remote.default;
  const i = await def.create(def.configSchema.parse({ url: "http://127.0.0.1:1", label: "Office" }), { instanceId: "O", log: quiet, emit() {} });
  const c = i.alerts({ label: "Office", ...dg });
  const list = Array.isArray(c) ? c : c.conditions;
  check("a note, a warning and a critical alert from another Lumina stay what they are", list.map((x) => x.severity).join() === "info,warning,critical", list.map((x) => x.severity).join());
  check("and 'it got worse' is passed on", list[0].rev === "7" && list[1].rev === undefined);
}

// ===== where it is kept =====
{
  const { openDb } = await import(ROOT + "/packages/core/dist/db.js");
  const { mkdirSync } = await import("node:fs"); mkdirSync(join(dir, "data"), { recursive: true });
  const s = openDb(join(dir, "data", "lumina.db"));
  s.instances.save("A", "ilo4", {}); s.memory.set("A", "drive-counts", { X: 1 }); s.memory.set("A", "drive-counts", { X: 2 });
  check("what a module remembers is stored, and the latest counts", s.memory.get("A", "drive-counts")?.X === 2 && s.memory.get("B", "drive-counts") === null);
  s.instances.rename("A", "B");
  check("it follows a rename", s.memory.get("B", "drive-counts")?.X === 2 && s.memory.get("A", "drive-counts") === null);
  s.instances.delete("B");
  check("and goes with the device", s.memory.get("B", "drive-counts") === null);
}
srv.close();
console.log(ok ? "\nall backup-truth checks passed" : "\nSOME backup-truth CHECKS FAILED");
process.exit(ok ? 0 : 1);
