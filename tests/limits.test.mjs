// Time limits of VMs: suspended when their time is over, asked about after the grace period, never deleted without an admin's answer.
// First the rules and the commands for the server, then the whole life of a VM against a simulated Proxmox, with a clock that is turned.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { Access, fullRights, powerPve, uuid, viewOnly } from "./helpers/pve-power-fake.mjs";
const { Limits, LimitBody, SpanQuery, addSpan, limitDates, EVENING, MORNING } = await import(ROOT + "/packages/core/dist/limits.js");
const { atHour, dayOf, addDays, hourOf } = await import(ROOT + "/packages/core/dist/daily.js");
const { openDb } = await import(ROOT + "/packages/core/dist/db.js");
const P = await import(ROOT + "/packages/modules/proxmox/dist/limits.js");
const pve = (await import(ROOT + "/packages/modules/proxmox/dist/index.js")).default;
const { redactState, forViewer } = await import(ROOT + "/packages/core/dist/redact.js");

let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const quiet = { info() {}, warn() {}, error() {} };
const TZ = "Asia/Jakarta", iso = (s, tz = TZ) => new Intl.DateTimeFormat("sv-SE", { timeZone: tz, dateStyle: "short", timeStyle: "short" }).format(s * 1000);

// ---- dates ---------------------------------------------------------------------------------------------------------------
check("six months later is the same day of the month", addSpan("2026-12-30", 6, "months") === "2027-06-30");
check("a day the shorter month does not have becomes its last one", addSpan("2026-08-31", 6, "months") === "2027-02-28" && addSpan("2027-08-31", 6, "months") === "2028-02-29" && addSpan("2028-02-29", 1, "years") === "2029-02-28");
check("days run on over the end of a year", addSpan("2026-12-30", 3, "days") === "2027-01-02" && addSpan("2026-12-15", 12, "months") === "2027-12-15");
{
  const now = Date.parse("2026-12-30T04:00:00Z"); // 11:00 in Jakarta
  const d = limitDates(now, { amount: 6, unit: "months", graceAmount: 30, graceUnit: "days" }, TZ);
  check("it is suspended in the evening of that day, and the question comes in a morning, in the site's time zone", iso(d.endsAt) === "2027-06-30 20:00" && iso(d.askAt) === "2027-07-30 09:00", `${iso(d.endsAt)}, ${iso(d.askAt)}`);
  const late = limitDates(Date.parse("2026-12-30T18:30:00Z"), { amount: 1, unit: "days", graceAmount: 1, graceUnit: "days" }, TZ); // 01:30 on the 31st there
  check("the day is the one it is there, not the server's", iso(late.endsAt) === "2027-01-01 20:00", iso(late.endsAt));
  check("on the days the clocks change it is still 20:00 and 09:00", ["2027-03-28", "2027-10-31"].every((x) => iso(atHour(x, 20, "Europe/Amsterdam"), "Europe/Amsterdam") === `${x} 20:00` && iso(atHour(x, 9, "Europe/Amsterdam"), "Europe/Amsterdam") === `${x} 09:00`));
}
const good = { amount: 6, unit: "months", graceAmount: 30, graceUnit: "days" };
const bad = [{ ...good, amount: 0 }, { ...good, amount: -1 }, { ...good, amount: 1.5 }, { ...good, amount: "6" }, { ...good, unit: "weeks" }, { ...good, amount: 11, unit: "years" }, { ...good, graceAmount: 0 }, { ...good, extra: 1 }, { ...good, note: "x".repeat(201) }, { permanent: false }, {}, { permanent: true, amount: 1 }, { keep: true }, { keep: true, amount: 1, unit: "days", graceAmount: 1, graceUnit: "days" }];
check("only sensible times are taken", LimitBody.safeParse(good).success && LimitBody.safeParse({ permanent: true }).success && bad.every((b) => !LimitBody.safeParse(b).success), bad.filter((b) => LimitBody.safeParse(b).success).map((b) => JSON.stringify(b)).join(" "));
check("the same for the dates the page asks for", SpanQuery.safeParse({ amount: "6", unit: "months", graceAmount: "30", graceUnit: "days" }).success && !SpanQuery.safeParse({ amount: "x", unit: "months", graceAmount: "30", graceUnit: "days" }).success && !SpanQuery.safeParse({ amount: "121", unit: "months", graceAmount: "30", graceUnit: "days" }).success);

// ---- what Proxmox can suspend, and where it writes the memory ----------------------------------------------------------------
check("a VM is known by its hardware ID", P.guestUid({ smbios1: "base64=1,uuid=ABCDEF01-0000-4000-8000-000000000001,manufacturer=eA==" }) === "abcdef01-0000-4000-8000-000000000001" && P.guestUid({ vmgenid: uuid(7) }) === uuid(7) && P.guestUid({ vmgenid: "1" }) === null && P.guestUid({}) === null);
check("what cannot be suspended is said in words", P.suspendBlockers({ hostpci0: "0000:01:00.0" }, false).length === 1 && P.suspendBlockers({ virtiofs0: "x" }, false).length === 1 && P.suspendBlockers({ "amd-sev": "std" }, false).length === 1 && P.suspendBlockers({}, true).length === 1 && P.suspendBlockers({ scsi0: "a:b", net0: "x" }, false).length === 0);
{
  const S = [{ storage: "a-lvm", plugintype: "lvmthin", content: "images" }, { storage: "b-zfs", plugintype: "zfspool", content: "images,rootdir" }, { storage: "c-dir", plugintype: "dir", content: "images,iso" }, { storage: "nas", plugintype: "cifs", content: "images,backup", shared: 1 }, { storage: "san", plugintype: "lvm", content: "images", shared: 1 }, { storage: "only-disks", plugintype: "zfspool", content: "vm-vol" }];
  const on = (c) => P.stateStorage(c, S);
  check("the storage named in the VM's settings is used first", on({ vmstatestorage: "b-zfs", scsi0: "a-lvm:vm-1-disk-0" }) === "b-zfs");
  check("then a shared one that holds a disk of it, a file storage before a volume", on({ scsi0: "a-lvm:vm-1-disk-0", scsi1: "san:vm-1-disk-0", scsi2: "nas:1/vm-1-disk-1.qcow2" }) === "nas" && on({ scsi0: "a-lvm:x", virtio1: "san:x" }) === "san");
  check("then a local one, a folder before a volume", on({ scsi0: "a-lvm:x", scsi1: "b-zfs:x" }) === "a-lvm" && on({ scsi0: "a-lvm:x", sata1: "c-dir:1/x.raw" }) === "c-dir");
  check("a CD in the drive does not count, and without any disk it is \"local\"", on({ ide2: "nas:iso/debian.iso,media=cdrom", scsi0: "b-zfs:x" }) === "b-zfs" && on({ ide2: "none,media=cdrom" }) === "local");
  check("a storage that only takes disks is passed over", on({ scsi0: "only-disks:x", scsi1: "b-zfs:x" }) === "b-zfs");
  check("Proxmox sets aside twice the memory and 500 MB", P.stateRoom(4 * 1024 ** 3) === 8 * 1024 ** 3 + 500 * 1024 ** 2);
}
check("a backup job that failed only over suspended VMs is told from a real failure", P.onlyAsleep(P.failedGuests(["INFO: Starting Backup of VM 104 (qemu)", "ERROR: Backup of VM 104 failed - VM is locked (suspended)", "INFO: Finished Backup of VM 150 (00:18:01)"])) && !P.onlyAsleep(P.failedGuests(["ERROR: Backup of VM 104 failed - VM is locked (suspended)", "ERROR: Backup of VM 105 failed - no space left"])) && !P.onlyAsleep([]));

// ---- the commands that give Lumina the missing rights -------------------------------------------------------------------------
{
  const T = "lumina@pam!lumina", U = "lumina@pam", VMS = [101, 104, 105], ALL = ["VM.PowerMgmt", "VM.Config.Disk"];
  const list = (s) => [...s].sort().join(",");
  /** runs the commands and says what came of it */
  const run = async (access, which, remove, token = T) => {
    const fake = await powerPve({ vms: VMS.map((vmid) => ({ vmid, name: `vm${vmid}` })), access, token });
    const inst = await pve.create(pve.configSchema.parse(fake.config()), { instanceId: "P", log: quiet, emit() {} });
    const before = Object.fromEntries([token, token.split("!")[0]].flatMap((id) => [...VMS.map((v) => `/vms/${v}`), "/storage/local-lvm", "/storage/local", "/nodes", "/"].map((p) => [`${id} ${p}`, access.of(id, p)])));
    const c = await inst.guests.check(104), text = c.setup?.[which][remove ? "remove" : "plain"] ?? "";
    if (text) access.pveum(text);
    const after = await inst.guests.check(104), lost = Object.entries(before).flatMap(([k, had]) => { const [id, p] = k.split(" "); const now = access.of(id, p); return [...had].filter((x) => !now.has(x) && (p.startsWith("/vms") ? /^VM\./ : p.startsWith("/storage") ? /^Datastore\./ : /./).test(x)).map((x) => `${k}: ${x}`); });
    const others = VMS.filter((v) => v !== 104 && ALL.every((x) => access.of(token, `/vms/${v}`).has(x)));
    await inst.dispose?.(); fake.close();
    return { c, text, after, lost, others, access };
  };
  let r = await run(viewOnly(), "one", false);
  check("a view-only token is told apart, with what is missing", !r.c.rights.suspend && !r.c.rights.store && !r.c.rights.remove && r.c.account === T && r.c.room.storage === "local-lvm", JSON.stringify(r.c.rights));
  check("the commands for one VM do exactly that: this one can be suspended, the others not, nothing can be deleted", r.after.rights.suspend && r.after.rights.store && !r.after.rights.remove && r.others.length === 0, r.text.replace(/\n/g, " ; "));
  check("and what the token could read before it still can", r.lost.length === 0, r.lost.join(" | "));
  r = await run(viewOnly(), "one", true);
  check("with deleting: this VM only", r.after.rights.remove && r.after.setup.one.remove === "" && !r.access.of(T, "/vms/105").has("VM.Allocate") && r.lost.length === 0, list(r.access.of(T, "/vms/105")));
  r = await run(viewOnly(), "all", false);
  check("for every VM", r.after.rights.suspend && r.after.rights.store && !r.after.rights.remove && r.others.length === 2 && r.lost.length === 0, r.text.replace(/\n/g, " ; "));
  r = await run(viewOnly(), "all", true);
  check("for every VM, with deleting", r.after.rights.remove && r.access.of(T, "/vms/101").has("VM.Allocate") && r.lost.length === 0);
  r = await run(new Access({ acl: { "/": { "root@pam!lumina": ["PVEAuditor"] } } }), "one", false, "root@pam!lumina");
  check("a token of root: root itself is left out of it", r.after.rights.suspend && r.after.rights.store && !/--users/.test(r.text) && r.lost.length === 0, r.text.replace(/\n/g, " ; "));
  r = await run(new Access({ acl: { "/": { [T]: ["PVEAuditor"], [U]: ["PVEAuditor", "PVEVMAdmin", "PVEDatastoreUser"] } } }), "one", true);
  check("a user who may do it already is not touched, only the token", r.after.rights.remove && !/--users/.test(r.text) && r.lost.length === 0, r.text.replace(/\n/g, " ; "));
  r = await run(new Access({ acl: { "/": { [T]: ["PVEAuditor"], [U]: ["PVEAuditor", "PVEVMUser"] } } }), "one", false);
  check("a user who may do other things there keeps all of them, and the token gets none of them", r.after.rights.suspend && r.after.rights.store && r.lost.length === 0 && r.access.of(U, "/vms/104").has("VM.Console") && !r.access.of(T, "/vms/104").has("VM.Console") && (r.text.match(/role add/g) ?? []).length === 2, r.text.replace(/\n/g, " ; "));
  r = await run(new Access({ acl: { "/": { [U]: ["PVEAuditor"] } }, privsep: false }), "one", false);
  check("a token without rights of its own (no privilege separation) works too", r.after.rights.suspend && r.after.rights.store && r.lost.length === 0);
  r = await run(new Access({ acl: { "/": { [T]: ["PVEAuditor"], [U]: ["PVEAuditor"] }, "/vms": { [T]: ["PVEVMUser"], [U]: ["PVEVMUser"] } } }), "all", false);
  check("rights that sit deeper than / are kept as well", r.after.rights.suspend && r.lost.length === 0, r.lost.join(" | "));
  r = await run(new Access({ acl: { "/": { [T]: ["PVEAuditor"], [U]: ["PVEAuditor"] }, "/pool/dev": { [T]: ["PVEVMAdmin"], [U]: ["PVEVMAdmin"] } }, pools: { dev: { vms: [104] } } }), "one", false);
  check("rights that come from a pool count, and only the storage is missing then", r.c.rights.suspend && r.c.rights.remove && !r.c.rights.store && !/\/vms\/|VM\./.test(r.text) && r.after.rights.store && r.lost.length === 0, r.text.replace(/\n/g, " ; "));
  r = await run(fullRights(), "one", false);
  check("with every right there is nothing to run", r.c.setup === null && r.text === "");
  // no right to look at /access: nobody can say what the user may do
  const blind = new Access({ acl: { "/vms": { [T]: ["PVEAuditor"], [U]: ["PVEAuditor"] }, "/storage": { [T]: ["PVEAuditor"], [U]: ["PVEAuditor"] }, "/nodes": { [T]: ["PVEAuditor"], [U]: ["PVEAuditor"] } } });
  r = await run(blind, "one", false);
  check("when its user's rights cannot be read, the user is named and not changed blindly", r.c.setup.owner === U && !/--users/.test(r.text) && r.lost.length === 0);
  {
    // a second VM, where the token may do more already, must not widen what it may do with the first
    const access = new Access({ acl: { "/": { [T]: ["PVEAuditor"], [U]: ["PVEAuditor"] }, "/pool/dev": { [T]: ["PVEVMUser"], [U]: ["PVEVMUser"] } }, pools: { dev: { vms: [105] } } });
    const fake = await powerPve({ vms: VMS.map((vmid) => ({ vmid, name: `vm${vmid}` })), access }), inst = await pve.create(pve.configSchema.parse(fake.config()), { instanceId: "P", log: quiet, emit() {} });
    access.pveum((await inst.guests.check(104)).setup.one.plain);
    const first = list(access.of(T, "/vms/104"));
    access.pveum((await inst.guests.check(105)).setup.one.remove);
    const c105 = await inst.guests.check(105);
    check("commands for a second VM do not change what may be done with the first", list(access.of(T, "/vms/104")) === first && c105.rights.remove && c105.rights.suspend && access.of(T, "/vms/105").has("VM.Console") && !access.of(T, "/vms/104").has("VM.Allocate"), `${first} | ${Object.keys(access.roles).filter((r) => /^Lumina/.test(r)).join(", ")}`);
    await inst.dispose?.(); fake.close();
  }
  const evil = { id: "x@pam!a'; rm -rf / #", vm: ["VM.Audit"], store: [] };
  check("a name that is no name never gets into a command", P.setupCommands(evil, null, { vm: "/vms/1", store: "/storage/a" }, false) === null && P.setupCommands({ ...evil, id: "a@pam!b" }, null, { vm: "/vms/1", store: "/storage/a b" }, false) === null);
}

// ---- the life of a VM -----------------------------------------------------------------------------------------------------------
/** Lumina around one simulated Proxmox; `at` is the clock, and it is turned by hand. */
async function rig(vms, { access = fullRights(), startAt = "2026-12-30T04:00:00Z", ...o } = {}) {
  const fake = await powerPve({ vms, access, ...o });
  const store = openDb(join(mkdtempSync(join(tmpdir(), "lumina-lim-")), "l.db"));
  const mem = new Map(), inst = await pve.create(pve.configSchema.parse(fake.config()), { instanceId: "P", log: quiet, emit() {}, memory: { get: (k) => (mem.has(k) ? JSON.parse(mem.get(k)) : null), set: (k, v) => { mem.set(k, JSON.stringify(v)); } } });
  const w = { fake, store, at: Date.parse(startAt), data: null, told: [], closed: [], mails: [], admins: null, locked: false, maint: false, paused: false, tz: TZ };
  const poll = async () => { try { w.data = await inst.poll(); } catch { w.data = null; } await new Promise((r) => setTimeout(r, 30)); };
  const L = new Limits({
    store, guests: () => (w.paused || !w.data?.listed ? null : { at: w.readAt ?? Math.floor(w.at / 1000), list: w.data.guests.filter((g) => g.type === "qemu" && !g.template).map((g) => ({ ...g, offSince: typeof g.offSince === "number" && g.offSince > 0 ? Math.floor(w.at / 1000) - 3600 : g.offSince, hostUp: w.data.nodes[0].uptime })) }),
    control: () => (w.paused ? null : inst.guests), locked: () => w.locked, inMaintenance: () => w.maint, tz: () => w.tz, ownMacs: () => w.macs ?? [], mail: { admins: () => w.admins, queue: (m) => { w.mails.push(m); }, drop: (_i, v) => { w.dropped = v; } }, tell: async (n) => { w.told.push(n); }, refresh: poll, changed: () => { L.enrich("P", w.data); }, close: (_i, p) => { w.closed.push(p); }, log: quiet,
  });
  Object.assign(w, {
    L, inst,
    /** the clock goes on to this moment there, and Lumina looks */
    async go(when) { if (when) w.at = typeof when === "number" ? when * 1000 : Date.parse(`${when}+07:00`); await poll(); await L.tick(w.at); await poll(); return w; },
    row: (id) => store.limits.get("P", id), view: (id) => { const r = store.limits.get("P", id); return r && L.view(r, Math.floor(w.at / 1000)); },
    alerts: () => Object.fromEntries(L.conditions("P", w.data?.guests ?? [], w.at).conditions.map((c) => [c.key, c])), covered: () => L.conditions("P", w.data?.guests ?? [], w.at).covered,
    set: (id, b, user = "boss") => L.set("P", id, LimitBody.parse(b), { user, ip: null }, w.at), audit: () => store.audit.list(200).map((a) => a.action),
    async end() { await inst.dispose?.(); fake.close(); },
  });
  await poll(); await poll();
  return w;
}
const refused = async (p) => { try { await p; return null; } catch (e) { return { code: e.statusCode, message: e.message }; } };
const by = { user: "boss", ip: null };
{
  const w = await rig([{ vmid: 104, name: "web-dev" }, { vmid: 105, name: "db-prod" }]);
  let r = await w.set(104, { amount: 6, unit: "months", graceAmount: 30, graceUnit: "days", note: "Timesheet", owner: "ann@example.org" });
  check("an admin gives a VM six months", r.limit.state === "running" && iso(r.limit.endsAt) === "2027-06-30 20:00" && !r.woken && w.row(104).uid === uuid(104) && w.audit().includes("limit-set"));
  await w.go("2027-01-05T12:00");
  check("the limit is next to the VM in the device's data, and the other VM has none", w.data && w.L.enrich("P", w.data).guests.find((g) => g.vmid === 104).limit.state === "running" && !w.data.guests.find((g) => g.vmid === 105).limit);
  check("months before the end nobody is bothered", Object.keys(w.alerts()).length === 0);
  await w.go("2027-06-16T08:00"); check("not before nine in the morning", Object.keys(w.alerts()).length === 0);
  await w.go("2027-06-16T09:00");
  let a = w.alerts()["limit:104:soon14"];
  check("14 days before: a note that is sent like a warning, with the date, the project and what to do", a?.severity === "info" && a.tell === "warning" && a.title === "web-dev (VM 104) will be suspended on 30 June 2027" && /in 14 days at 20:00/.test(a.detail) && /Project: Timesheet\./.test(a.detail) && !/@/.test(a.detail), JSON.stringify(a));
  await w.go("2027-06-27T09:01");
  check("3 days before: a new one, and the first is closed without calling it fixed", w.alerts()["limit:104:soon3"] && !w.alerts()["limit:104:soon14"] && w.covered().includes("limit:104:soon14") && /in 3 days/.test(w.alerts()["limit:104:soon3"].detail));
  await w.go("2027-06-29T09:01"); check("1 day before", /tomorrow at 20:00/.test(w.alerts()["limit:104:soon1"]?.detail ?? ""));
  await w.go("2027-06-30T19:59");
  check("a minute before the end it still runs", w.fake.vm(104).status === "running" && w.fake.state.writes.length === 0 && /today at 20:00/.test(w.alerts()["limit:104:soon1"].detail));
  await w.go("2027-06-30T20:00"); await w.go("2027-06-30T20:01");
  const sus = w.fake.state.writes;
  check("at 20:00 it is suspended to disk, once, and nothing else is done", sus.length === 1 && sus[0].path === "/nodes/pve/qemu/104/status/suspend" && sus[0].body.todisk === 1 && w.fake.vm(104).lock === "suspended" && w.fake.vm(105).status === "running", JSON.stringify(sus));
  check("it is shown as suspended, and the question is set for 30 days later", w.view(104).state === "suspended" && iso(w.view(104).askAt) === "2027-07-30 09:00" && w.data.guests.find((g) => g.vmid === 104).suspended === true);
  a = w.alerts()["limit:104:suspended"];
  check("people are told that it was suspended, for a day", a?.tell === "warning" && /was suspended$/.test(a.title) && /On 30 July 2027 Lumina asks/.test(a.detail) && Object.keys(w.alerts()).length === 1, JSON.stringify(a));
  check("Proxmox's own \"was stopped\" does not come on top of it", !w.inst.alerts(w.data).conditions.some((c) => c.key.startsWith("guest-stopped:")));
  await w.go("2027-07-02T12:00"); check("a day later that is no news any more, and closed quietly", Object.keys(w.alerts()).length === 0 && w.covered().includes("limit:104:suspended"));
  check("during the grace period it cannot be deleted", (await refused(w.L.remove("P", 104, "web-dev", by, w.at)))?.code === 409 && w.fake.vm(104));
  await w.go("2027-07-30T09:00");
  a = w.alerts()["limit:104:ask"];
  check("when the grace period is over it asks, as a warning, and does nothing", w.view(104).state === "ask" && a?.severity === "warning" && a.title === "Delete web-dev (VM 104) or keep it?" && /Nothing is deleted until an admin decides/.test(a.detail) && w.fake.state.writes.length === 1, a?.detail);
  await w.go("2028-07-30T09:00"); check("also a year later nothing was deleted by itself", w.fake.vm(104) && w.view(104).state === "ask" && w.fake.state.writes.length === 1);
  check("a wrong name deletes nothing", (await refused(w.L.remove("P", 104, "db-prod", by, w.at)))?.code === 400 && (await refused(w.L.remove("P", 104, "", by, w.at)))?.code === 400 && w.fake.vm(104));
  w.locked = true; check("a protected device: nothing is deleted", (await refused(w.L.remove("P", 104, "web-dev", by, w.at)))?.code === 403 && w.fake.vm(104)); w.locked = false;
  await w.L.keep("P", 104, by);
  check("\"Keep\": it stays suspended, and nobody is asked again", w.view(104).state === "kept" && Object.keys(w.alerts()).length === 0 && w.closed.includes("limit:104:") && w.audit().includes("limit-kept"));
  const gone = await w.L.remove("P", 104, " Web-Dev ", by, w.at);
  const del = w.fake.state.writes.at(-1);
  check("with its name typed, an admin deletes it", gone.done && !w.fake.vm(104) && del.method === "DELETE" && del.path === "/nodes/pve/qemu/104" && del.query === "?purge=1" && w.fake.vm(105), JSON.stringify(del));
  check("its limit is gone too, and the log says who did it", !w.row(104) && w.audit().includes("guest-delete") && w.audit().includes("guest-deleted") && w.store.audit.list(50).find((x) => x.action === "guest-delete").user === "boss");
  await w.end();
}
{
  const w = await rig([{ vmid: 104, name: "web-dev" }]);
  await w.set(104, good); await w.go("2027-06-30T20:00"); await w.go("2027-06-30T20:01");
  // somebody starts it in Proxmox
  w.fake.start(104); await w.go("2027-06-30T20:01:10");
  check("for the half minute until that counts, it is not called off", w.view(104).state === "suspended" && /^web-dev \(VM 104\) was suspended$/.test(w.alerts()["limit:104:suspended"]?.title ?? ""), w.alerts()["limit:104:suspended"]?.title);
  await w.go("2027-07-10T14:00");
  check("nobody is written to while Lumina cannot send mail", w.mails.length === 0);
  let a = w.alerts()["limit:104:woke"];
  check("started again without more time: it gets seven days, and people hear of it", w.view(104).state === "running" && w.view(104).woke && iso(w.view(104).endsAt) === "2027-07-17 20:00" && a?.tell === "warning" && /was started again$/.test(a.title) && /on 17 July 2027 at 20:00/.test(a.detail), JSON.stringify(a));
  await w.go("2027-07-14T09:01"); check("with the usual warnings before", !!w.alerts()["limit:104:soon3"]);
  await w.go("2027-07-17T20:00"); await w.go("2027-07-17T20:01");
  check("then it is suspended again, and its grace period begins anew", w.view(104).state === "suspended" && iso(w.view(104).askAt) === "2027-08-16 09:00" && w.fake.vm(104).lock === "suspended");
  // the list is older than the suspending: Proxmox is asked only now and then
  w.readAt = Math.floor(w.at / 1000) - 40; const had = w.data.guests[0].status; w.data.guests[0].status = "running"; await w.L.tick(w.at + 30_000); w.data.guests[0].status = had; w.readAt = null;
  check("a list from before it was suspended does not count as \"started again\"", w.view(104).state === "suspended");
  // more time for a sleeping one
  let r = await w.set(104, { amount: 2, unit: "months", graceAmount: 1, graceUnit: "months" });
  check("more time for one that sleeps wakes it up", r.woken && r.limit.state === "running" && !r.limit.woke && w.fake.vm(104).status === "running" && w.audit().includes("limit-changed"));
  await w.go("2027-07-20T10:00"); check("and that counts as more time, not as \"started again\"", !w.alerts()["limit:104:woke"] && iso(w.view(104).endsAt) === "2027-09-17 20:00", iso(w.view(104).endsAt));
  r = await w.set(104, { permanent: true });
  check("permanent: the limit is gone, and its alerts are closed quietly", r.limit === null && !w.row(104) && w.covered().includes("limit:104:soon3") && w.audit().includes("limit-removed"));
  await w.go("2030-01-01T20:30"); check("it is never suspended after that", w.fake.vm(104).status === "running");
  // waking can fail
  await w.set(104, { amount: 1, unit: "days", graceAmount: 1, graceUnit: "days" }); await w.go("2030-01-02T20:00"); await w.go("2030-01-02T20:01"); w.fake.state.failNext = "start failed: Cannot allocate memory";
  const f = await refused(w.set(104, good)); check("waking that fails is said at once, and its limit stays as it was", f?.code === 502 && /could not be woken up: Start failed: Cannot allocate memory/.test(f.message) && w.view(104).state === "suspended", f?.message);
  w.at = Date.parse("2030-01-01T20:30+07:00"); await w.set(104, { permanent: true });
  // permanent for a sleeping one wakes it
  await w.set(104, { amount: 1, unit: "days", graceAmount: 1, graceUnit: "days" }); await w.go("2030-01-02T20:00"); await w.go("2030-01-02T20:01");
  r = await w.set(104, { permanent: true }); check("permanent for one that sleeps wakes it up too", r.woken && w.fake.vm(104).status === "running");
  await w.end();
}
{
  // its server restarts, and it is set to start with it
  const w = await rig([{ vmid: 104, name: "web-dev", conf: { onboot: 1 } }]);
  await w.set(104, good); await w.go("2027-06-30T20:00"); await w.go("2027-06-30T20:01");
  const asks = w.view(104).askAt;
  w.fake.restartHost(); await w.go("2027-07-05T10:00");
  check("it came up with its server, which nobody asked for: back to sleep the same evening", iso(w.view(104).endsAt) === "2027-07-05 20:00" && /came up with its server/.test(w.alerts()["limit:104:back"]?.title ?? ""), JSON.stringify(w.alerts()));
  w.fake.state.hostUp = 40_000; await w.go("2027-07-05T20:00"); await w.go("2027-07-05T20:01");
  check("and its grace period goes on as it was", w.view(104).state === "suspended" && w.view(104).askAt === asks);
  await w.go(asks); await w.L.keep("P", 104, by);
  w.fake.restartHost(); await w.go("2027-09-01T10:00"); w.fake.state.hostUp = 40_000; await w.go("2027-09-01T20:00"); await w.go("2027-09-01T20:01");
  check("one that was kept stays kept", w.view(104).state === "kept" && w.fake.vm(104).lock === "suspended");
  await w.end();
}
{
  // what gets in the way
  const w = await rig([{ vmid: 104, name: "web-dev" }, { vmid: 106, name: "batch" }]);
  await w.set(104, { ...good, amount: 1, unit: "days" });
  w.fake.vm(104).lock = "backup"; await w.go("2026-12-31T20:00");
  check("the note about it keeps its own words meanwhile", /^Its time limit is over today at 20:00/.test(w.alerts()["limit:104:soon1"]?.detail ?? "Its time limit is over today at 20:00"));
  check("while a backup of it runs it waits", w.fake.state.writes.length === 0 && /a backup of it is running/i.test(w.view(104).problem) && !w.alerts()["limit:104:failed"], w.view(104).problem);
  await w.go("2026-12-31T20:05"); const asked = w.row(104).triedAt;
  await w.go("2026-12-31T20:11"); check("and tries again every ten minutes", w.row(104).triedAt > asked);
  await w.go("2026-12-31T21:12"); check("after an hour of waiting people are told", /could not be suspended yet/.test(w.alerts()["limit:104:failed"]?.title ?? ""), JSON.stringify(w.alerts()));
  delete w.fake.vm(104).lock; await w.go("2026-12-31T21:23"); await w.go("2026-12-31T21:24");
  check("once the backup is done it is suspended", w.view(104).state === "suspended" && w.view(104).problem === null);

  await w.set(106, { ...good, amount: 1, unit: "days" }); w.fake.state.failNext = "query-savevm failed with error 'No space left on device'";
  await w.go("2027-01-01T20:00"); await w.go("2027-01-01T20:01");
  let a = w.alerts()["limit:106:failed"];
  check("Proxmox could not do it: it keeps running, and people hear why", w.fake.vm(106).status === "running" && a?.severity === "warning" && /No space left on device/.test(a.detail) && /keeps running/.test(a.detail) && w.audit().includes("guest-suspend-failed"), a?.detail);
  const n = w.fake.state.writes.length;
  await w.go("2027-01-01T20:30"); await w.go("2027-01-01T23:50"); check("what was refused is not tried again and again the same evening", w.fake.state.writes.length === n);
  await w.go("2027-01-02T12:00"); check("and not during the day", w.fake.state.writes.length === n);
  await w.go("2027-01-02T20:00"); check("the next evening it says what to do about the lock that was left", /qm unlock 106/.test(w.view(106).problem) && w.fake.state.writes.length === n, w.view(106).problem);
  delete w.fake.vm(106).lock; await w.go("2027-01-03T20:00"); await w.go("2027-01-03T20:01");
  check("mended, it works the evening after", w.view(106).state === "suspended" && !w.alerts()["limit:106:failed"]);
  await w.end();
}
{
  const w = await rig([{ vmid: 104, name: "web-dev" }, { vmid: 105, name: "two" }, { vmid: 106, name: "three" }], { taskMs: 400 });
  for (const v of [104, 105, 106]) await w.set(v, { ...good, amount: 1, unit: "days" });
  await w.go("2026-12-31T20:00");
  check("several on one evening: one after the other", w.fake.state.writes.length === 1 && [104, 105, 106].filter((v) => w.view(v).state === "suspending").length === 1);
  await w.go("2026-12-31T20:00:20"); check("the next one waits until the first is done", w.fake.state.writes.length === 1);
  check("one that is being suspended cannot be changed meanwhile", (await refused(w.set(104, good)))?.code === 409);
  for (let i = 1; i <= 8; i++) { await new Promise((r) => setTimeout(r, 450)); await w.go(Math.floor(Date.parse("2026-12-31T20:01:00+07:00") / 1000) + i * 20); }
  check("in the end all three sleep", [104, 105, 106].every((v) => w.view(v).state === "suspended"), [104, 105, 106].map((v) => w.view(v).state).join());
  await w.end();
}
{
  const w = await rig([{ vmid: 104, name: "web-dev" }]);
  await w.set(104, { ...good, amount: 1, unit: "days" });
  w.locked = true; await w.go("2026-12-31T20:00");
  check("a protected device: nothing on it is suspended, and that is said", w.fake.state.writes.length === 0 && /protected in Lumina/.test(w.alerts()["limit:104:failed"]?.detail ?? ""));
  check("nor by hand", (await refused(w.L.suspendNow("P", 104, by, w.at)))?.code === 403);
  w.locked = false; w.maint = true; await w.go("2027-01-01T20:00"); check("not while somebody is working on it", w.fake.state.writes.length === 0 && /maintenance/.test(w.view(104).problem));
  w.maint = false; await w.go("2027-01-01T20:11"); await w.go("2027-01-01T20:12"); check("afterwards it is", w.view(104).state === "suspended");
  await w.end();
}
{
  // Lumina was off when its time ended
  const w = await rig([{ vmid: 104, name: "web-dev" }]);
  await w.set(104, { ...good, amount: 1, unit: "days" });
  await w.go("2027-01-04T10:00");
  const a = Object.values(w.alerts())[0];
  check("Lumina was off when its time ended: it gets one more day, with a warning", w.fake.state.writes.length === 0 && iso(w.view(104).endsAt) === "2027-01-05 20:00" && /will be suspended on 5 January 2027/.test(a?.title ?? "") && /Its time was over on 31 December 2026/.test(a.detail), JSON.stringify(a));
  await w.go("2027-01-05T20:00"); await w.go("2027-01-05T20:01"); check("then it is suspended", w.view(104).state === "suspended");
  await w.end();
}
{
  // a short restart of Lumina in the evening is nothing special, and Proxmox that does not answer changes nothing
  const w = await rig([{ vmid: 104, name: "web-dev" }]);
  await w.set(104, { ...good, amount: 1, unit: "days" });
  w.fake.state.down = true; await w.go("2026-12-31T20:00"); check("Proxmox does not answer: nothing is assumed", w.row(104).sleptAt === null && w.row(104).triedAt === null);
  w.fake.state.down = false; await w.go("2026-12-31T20:20"); await w.go("2026-12-31T20:21"); check("it answers again the same evening: suspended then", w.view(104).state === "suspended");
  w.paused = true; await w.go("2027-03-01T10:00"); check("a paused device is left alone", w.view(104).state === "ask" || w.view(104).state === "suspended");
  await w.end();
}
{
  // off, gone, and another VM with its number
  const w = await rig([{ vmid: 104, name: "web-dev" }, { vmid: 105, name: "old", status: "stopped" }, { vmid: 107, name: "seven" }]);
  await w.set(105, { ...good, amount: 1, unit: "days" }); await w.go("2026-12-31T20:00");
  check("one that is off already is not started or suspended: its grace period begins", w.view(105).state === "suspended" && w.fake.state.writes.length === 0 && w.audit().includes("limit-ended"));
  check("and it is not called suspended", /^old \(VM 105\) is off, and its time is over$/.test(w.alerts()["limit:105:suspended"]?.title ?? "") && !/carries on where it was/.test(w.alerts()["limit:105:suspended"].detail), w.alerts()["limit:105:suspended"]?.detail);
  let r = await w.set(105, good); check("more time for one that was only off does not start it", !r.woken && w.fake.vm(105).status === "stopped");
  await w.set(104, { ...good, amount: 3, unit: "days" });
  w.fake.vm(104).conf.smbios1 = `uuid=${uuid(999)}`; w.fake.vm(104).name = "somebody-elses";
  await w.go("2027-01-03T20:30");
  check("the number belongs to another VM now: that one is not touched", w.fake.vm(104).status === "running" && w.fake.state.writes.length === 0 && !w.row(104) && w.told.some((n) => /time limit of .*VM 104.* was dropped/.test(n.title)), JSON.stringify(w.told.map((n) => n.title)));
  await w.set(107, { ...good, amount: 1, unit: "days", graceAmount: 1 }); await w.go("2027-01-04T20:00"); await w.go("2027-01-04T20:01"); await w.go("2027-01-06T09:00");
  w.fake.vm(107).conf.smbios1 = `uuid=${uuid(1000)}`;
  check("also not when an admin says delete", (await refused(w.L.remove("P", 107, "seven", by, w.at)))?.code === 409 && w.fake.vm(107) && !w.fake.state.writes.some((x) => x.method === "DELETE"));
  await w.set(105, good); w.fake.state.vms.delete(105);
  await w.go("2027-01-07T10:00"); check("a VM that is missing for a moment keeps its limit", !!w.row(105));
  await w.go("2027-01-07T11:01"); check("one that is gone for an hour loses it, and people are told", !w.row(105) && w.told.some((n) => /old \(VM 105\) is gone/.test(n.title)));
  await w.end();
}
{
  // suspended by hand, before its time
  const w = await rig([{ vmid: 104, name: "web-dev" }]);
  check("no limit, nothing to suspend early", (await refused(w.L.suspendNow("P", 104, by, w.at)))?.code === 404 && (await refused(w.L.keep("P", 104, by)))?.code === 404 && (await refused(w.L.remove("P", 104, "web-dev", by, w.at)))?.code === 404);
  await w.set(104, good);
  check("a running VM cannot be kept or deleted", (await refused(w.L.keep("P", 104, by)))?.code === 409 && (await refused(w.L.remove("P", 104, "web-dev", by, w.at)))?.code === 409);
  w.fake.vm(104).lock = "backup";
  const no = await refused(w.L.suspendNow("P", 104, by, w.at)); check("suspend now while a backup runs is refused, with the reason, and its time goes on as before", no?.code === 409 && /backup/.test(no.message) && w.view(104).problem === null && iso(w.view(104).endsAt) === "2027-06-30 20:00", JSON.stringify(no));
  delete w.fake.vm(104).lock;
  w.fake.state.failNext = "timeout: no zvol device link"; await w.L.suspendNow("P", 104, by, w.at); await w.go("2026-12-30T11:00:20");
  check("one that fails in the morning is told, and tried again the same evening", /no zvol device link/.test(w.alerts()["limit:104:failed"]?.detail ?? "")); delete w.fake.vm(104).lock;
  const before = w.fake.state.writes.length; await w.go("2026-12-30T20:00"); await w.go("2026-12-30T20:01"); check("(tried again)", w.fake.state.writes.length === before + 1 && w.view(104).state === "suspended");
  await w.set(104, good); w.at = Date.parse("2026-12-30T11:00+07:00");
  await w.L.suspendNow("P", 104, by, w.at); await w.go("2026-12-30T11:01");
  check("suspend now works at any hour, and the grace period begins", w.view(104).state === "suspended" && iso(w.view(104).askAt) === "2027-01-29 09:00" && w.audit().includes("guest-suspend-now"));
  await w.go("2027-01-29T09:00"); w.fake.vm(104).conf.protection = 1;
  const p = await refused(w.L.remove("P", 104, "web-dev", by, w.at)); check("protected in Proxmox: it says where to switch that off", p?.code === 409 && /Options, Protection/.test(p.message) && w.fake.vm(104), p?.message);
  w.fake.vm(104).conf.protection = 0; w.fake.state.failNext = "lvremove failed";
  const f = await refused(w.L.remove("P", 104, "web-dev", by, w.at)); check("a delete that fails says so, and it can be tried again", f?.code === 502 && /lvremove failed/.test(f.message) && w.view(104).state === "ask" && /lvremove failed/.test(w.alerts()["limit:104:ask"].detail), f?.message);
  check("then it goes", (await w.L.remove("P", 104, "web-dev", by, w.at)).done && !w.fake.vm(104));
  await w.end();
}
{
  // what cannot have a limit
  const w = await rig([{ vmid: 104, name: "gpu", conf: { hostpci0: "0000:01:00.0" } }, { vmid: 105, name: "ha", hastate: "started" }, { vmid: 106, name: "big", maxmem: 600 * 1024 ** 3 }, { vmid: 200, name: "ct", type: "lxc" }]);
  const a = await refused(w.set(104, good)), b = await refused(w.set(105, good));
  check("a VM that Proxmox cannot suspend gets no limit, with the reason", a?.code === 409 && /passed through/.test(a.message) && b?.code === 409 && /high availability/.test(b.message));
  w.fake.vm(106).conf.net0 = "virtio=BC:24:11:0A:0B:0C,bridge=vmbr0,firewall=1"; w.macs = ["00:00:00:00:00:01", "bc:24:11:0a:0b:0c"];
  const self = await refused(w.set(106, good)); check("the VM that Lumina itself runs in gets none", self?.code === 409 && /Lumina itself runs in this VM/.test(self.message) && !w.row(106), self?.message);
  w.macs = ["00:00:00:00:00:01"];
  check("a container gets none", (await refused(w.set(200, good)))?.code === 404 && (await refused(w.set(999, good)))?.code === 404);
  await w.set(106, { ...good, amount: 1, unit: "days" }); await w.go("2026-12-31T20:00");
  check("too little room for its memory: not even tried, a full storage takes the other VMs down", w.fake.state.writes.length === 0 && /not enough room .* on storage local-lvm/.test(w.view(106).problem), w.view(106).problem);
  await w.end();
  const v = await rig([{ vmid: 104, name: "web-dev" }], { access: viewOnly() });
  const c = await refused(v.set(104, good)); check("a view-only token: refused, and a higher role is asked for", c?.code === 409 && /higher role/.test(c.message) && !v.row(104), c?.message);
  check("the VM list says so too, for the reminder", v.data.guests[0].may?.suspend === false && v.data.guests[0].may?.remove === false);
  v.fake.state.access.pveum((await v.inst.guests.check(104)).setup.one.plain);
  await v.set(104, { ...good, amount: 1, unit: "days", graceAmount: 1 }); await v.go("2026-12-31T20:00"); await v.go("2026-12-31T20:01");
  check("with the commands run on the server it works", v.view(104).state === "suspended" && v.data.guests[0].may.suspend === true && v.data.guests[0].may.remove === false);
  await v.go("2027-01-02T09:00"); const d = await refused(v.L.remove("P", 104, "web-dev", by, v.at)); check("but not deleting, which was not asked for", d?.code === 409 && /may not delete/.test(d.message) && v.fake.vm(104));
  // the role is taken away again
  v.fake.start(104); await v.set(104, { ...good, amount: 1, unit: "days" }); v.fake.state.access = viewOnly(); await v.go("2027-01-03T20:00");
  check("rights that were taken away: people are told what is missing", /Proxmox refused it: Permission check failed .*higher role/.test(v.view(104).problem ?? "") && !!v.alerts()["limit:104:failed"], v.view(104).problem);
  await v.end();
}
{
  // what visitors see, and what a backup job says about sleeping VMs
  const now = Math.floor(Date.now() / 1000), up = (n) => `UPID:pve:${n}:0:0:vzdump::root@pam:`;
  const w = await rig([{ vmid: 104, name: "web-dev" }], {
    tasks: [{ upid: up(1), node: "pve", type: "vzdump", id: "", user: "root@pam", starttime: now - 3000, endtime: now - 2000, status: "job errors" }, { upid: up(2), node: "pve", type: "vzdump", id: "", user: "root@pam", starttime: now - 1500, endtime: now - 1000, status: "job errors" }],
    logs: { [up(1)]: ["INFO: Finished Backup of VM 150 (00:18:01)", "ERROR: Backup of VM 104 failed - VM is locked (suspended)", "INFO: Backup job finished with errors", "TASK ERROR: job errors"], [up(2)]: ["ERROR: Backup of VM 105 failed - storage 'nas' is not online"] },
  });
  const al = w.inst.alerts(w.data);
  check("a backup job that failed only over a suspended VM raises nothing; a real failure does", !al.conditions.some((c) => c.key === `backup:pve:${now - 3000}`) && al.covered.includes(`backup:pve:${now - 3000}`) && al.conditions.some((c) => c.key === `backup:pve:${now - 1500}`));
  await w.set(104, { ...good, note: "Secret client", owner: "ann@example.org" });
  const seen = redactState({ instanceId: "P", moduleId: "proxmox", status: "connected", enabled: true, data: w.L.enrich("P", w.data), error: null }).data.guests[0];
  check("visitors see until when it runs, but not for whom, by whom or what went wrong", seen.limit.state === "running" && seen.limit.endsAt > 0 && !/Secret|boss|ann@/.test(JSON.stringify(seen)) && seen.may === undefined, JSON.stringify(seen.limit));
  const ticking = redactState({ instanceId: "P", moduleId: "proxmox", status: "connected", enabled: true, data: { guests: [{ vmid: 104, name: "web-dev", clock: { state: "unseen", behind: null, slept: 9, why: "Lumina's token may not use its guest agent" } }] }, error: null }).data.guests[0];
  check("nor anything about its clock", ticking.clock === undefined && !/token/.test(JSON.stringify(ticking)));
  await w.go("2027-06-29T10:00"); const a = w.alerts()["limit:104:soon1"];
  check("nor in the alerts", /Secret client/.test(a.detail) && forViewer({ key: a.key, detail: a.detail }).detail === null);
  // somebody suspends a VM in Proxmox itself
  w.fake.vm(104).lock = "suspended"; w.fake.vm(104).status = "stopped"; w.fake.state.tasks.unshift({ upid: "UPID:pve:9:0:0:qmsuspend:104:ann@pam:", node: "pve", type: "qmsuspend", id: "104", user: "ann@pam", starttime: now, endtime: now, status: "OK" });
  await w.go(); const s = w.inst.alerts(w.data).conditions.find((c) => c.key === "guest-stopped:104");
  check("suspended by somebody in Proxmox is called that", s?.severity === "info" && /was suspended$/.test(s.title) && /by ann@pam/.test(s.detail) && !/ann@pam/.test(forViewer({ key: s.key, detail: s.detail }).detail), JSON.stringify(s));
  await w.end();
}
{
  // the real Proxmox goes on listing a VM as running for some seconds after it was suspended
  const w = await rig([{ vmid: 104, name: "web-dev" }], { slowMs: 60_000 });
  await w.set(104, { ...good, amount: 1, unit: "days" }); await w.go("2026-12-31T20:00"); await w.go("2026-12-31T20:01");
  check("suspended counts as off at once, whatever the list still says about it", w.fake.vm(104).lock === "suspended" && w.data.guests[0].status === "stopped" && w.data.guests[0].suspended && w.view(104).state === "suspended");
  await w.go("2026-12-31T20:02"); check("and it is not taken for started again", w.view(104).state === "suspended" && !w.view(104).woke);
  await w.end();
}
{
  // the device is removed while Proxmox is working
  const w = await rig([{ vmid: 104, name: "web-dev" }], { taskMs: 500 });
  await w.set(104, { ...good, amount: 1, unit: "days" }); w.at = Date.parse("2026-12-31T20:00+07:00"); const t = w.L.tick(w.at);
  w.store.limits.delete("P", 104); await t; await w.go("2026-12-31T20:01");
  check("a limit that was removed meanwhile does not come back", w.store.limits.list().length === 0);
  await w.end();
}
{
  // two things at once
  const w = await rig([{ vmid: 104, name: "web-dev" }], { taskMs: 300 });
  await w.set(104, { ...good, amount: 1, unit: "days" }); w.at = Date.parse("2026-12-31T20:00+07:00");
  const [, more] = await Promise.all([w.L.tick(w.at), refused(w.set(104, good))]);
  check("an admin's answer and the clock do not get in each other's way", (more?.code === 409 && w.row(104).task !== null) || (more === null && w.row(104).task === null && w.fake.state.writes.length === 0), JSON.stringify(more));
  await Promise.all([w.L.tick(w.at), w.L.tick(w.at), w.L.tick(w.at)]); check("it is suspended only once", w.fake.state.writes.filter((x) => /suspend$/.test(x.path)).length <= 1);
  await w.end();
}

// ---- its clock, when it wakes up (how it is set is in clock.test.mjs) -------------------------------------------------------------------
{
  const P93 = { version: "9.3.1", access: fullRights(undefined, true) }, until = async (fn) => { for (let i = 0; i < 200; i++) { if (fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };
  const did = (w) => w.fake.state.writes.map((x) => `${x.path.split("/").pop()}${"sync-time-on-resume" in x.body ? "+clock" : ""}`).join(" "), DAYS = 86400;
  const w = await rig([{ vmid: 104, name: "web-dev", agent: {} }], P93); w.admins = ["it@example.org"];
  await w.set(104, { ...good, amount: 1, unit: "days", owner: "ann@example.org" });
  check("its clock is set when it wakes up, unless an admin does not want it", w.view(104).clock === true && LimitBody.parse(good).clock === true && LimitBody.parse({ ...good, clock: false }).clock === false && !LimitBody.safeParse({ ...good, clock: "no" }).success);
  const night = async (day) => { await w.go(`${day}T20:00`); await w.go(`${day}T20:01`); w.fake.sleptLonger(104, 45 * DAYS); w.fake.state.writes.length = 0; w.mails.length = 0; };
  await night("2026-12-31"); await w.set(104, { ...good, owner: "ann@example.org" });
  check("more time wakes it with the right time, and its owner need not look after that", did(w) === "start+clock" && w.fake.behind(104) < 1 && /woken up/.test(w.mails[0]?.letter.body.join(" ")) && !/clock/.test(w.mails[0].letter.body.join(" ")), `${did(w)} ${w.mails[0]?.letter.body.join(" ")}`);

  await w.set(104, { ...good, amount: 1, unit: "days", owner: "ann@example.org" }); const t1 = dayOf(w.at, TZ); w.at = Date.parse(`${t1}T12:00+07:00`); await night(addDays(t1, 1));
  w.fake.start(104); await w.go(`${addDays(t1, 2)}T10:00`);
  check("somebody starts it in Proxmox: Lumina sets its clock all the same", await until(() => Math.abs(w.fake.behind(104)) < 2) && !w.fake.vm(104).paused && did(w) === "resume+clock suspend resume+clock", `${w.fake.behind(104)} s, ${did(w)}`);
  check("the mail about that says nothing of a clock", w.mails.some((m) => /was started again/.test(m.letter.subject) && !/clock/.test(m.letter.body.join(" "))));

  // not wanted
  await w.set(104, { ...good, amount: 1, unit: "days", owner: "ann@example.org", clock: false }); const t2 = dayOf(w.at, TZ); await night(addDays(t2, 1));
  check("the choice is kept", w.view(104).clock === false && w.row(104).clock === false);
  w.fake.start(104); await w.go(`${addDays(t2, 2)}T10:00`); await new Promise((r) => setTimeout(r, 300));
  check("not wanted: it goes on with the clock it had, and its owner is told", w.fake.behind(104) > 44 * DAYS && did(w) === "" && /Check its clock/.test(w.mails.find((m) => /was started again/.test(m.letter.subject))?.letter.body.join(" ") ?? ""), `${w.fake.behind(104)} s, ${did(w)}`);
  await w.set(104, { keep: true, graceAmount: 30, graceUnit: "days", owner: "ann@example.org", clock: true });
  check("wanted after all: it is set at once", await until(() => Math.abs(w.fake.behind(104)) < 2) && w.view(104).clock === true && /its clock is set when it wakes up/.test(w.store.audit.list(5).map((a) => a.detail).join("|")), `${w.fake.behind(104)} s`);

  await w.set(104, { ...good, amount: 1, unit: "days", clock: false }); const t3 = dayOf(w.at, TZ); await night(addDays(t3, 1));
  await w.set(104, { permanent: true }); check("permanent, and not wanted: woken without it", did(w) === "start" && w.fake.behind(104) > 44 * DAYS, did(w));
  await w.end();

  // it could not be set, and then it is not wanted any more: no reason to go on about it
  const v = await rig([{ vmid: 104, name: "web-dev", agent: { set: false, exec: false } }], P93);
  await v.set(104, { ...good, amount: 1, unit: "days" }); await v.go("2026-12-31T20:00"); await v.go("2026-12-31T20:01"); v.fake.sleptLonger(104, 45 * DAYS); v.fake.start(104); await v.go("2027-01-02T10:00");
  const alert = () => v.inst.alerts(v.data).conditions.find((c) => c.key === "guest-clock:104"); for (let i = 0; i < 80 && !alert(); i++) { await new Promise((r) => setTimeout(r, 100)); await v.go(); }
  check("it could not be set: an alert", /45 days behind/.test(alert()?.title ?? ""), alert()?.title);
  await v.set(104, { keep: true, graceAmount: 30, graceUnit: "days", clock: false }); await v.go(); check("not wanted any more: no alert", !alert() && v.data.guests[0].clock === null);
  await v.end();
}
{
  // a database from before this
  const file = join(mkdtempSync(join(tmpdir(), "lumina-old-")), "l.db"), a = openDb(file);
  a.limits.add({ instanceId: "P", vmid: 104, uid: null, name: "web-dev", amount: 1, unit: "days", graceAmount: 1, graceUnit: "days", note: null, owner: null, createdBy: null, setAt: 1, endsAt: 2, sleptAt: 3, askAt: 4, kept: false, wokeAt: null, wokeWithHost: false, task: null, triedAt: null, error: null, waiting: null, mailed: [], mailError: null, clock: false });
  const Sqlite = createRequire(ROOT + "/packages/core/package.json")("better-sqlite3"), raw = new Sqlite(file); raw.exec("ALTER TABLE guest_limits DROP COLUMN clock"); raw.close();
  const b = openDb(file); check("a time limit that was set before 1.40 has its clock set as well", b.limits.get("P", 104)?.clock === true && b.limits.get("P", 104).sleptAt === 3);
}

// ---- the mails to its owner and the admins -----------------------------------------------------------------------------------------
{
  const w = await rig([{ vmid: 104, name: "web-dev" }]); w.admins = ["it@example.org", "boss@example.org"];
  const news = () => w.mails.splice(0).map((m) => ({ s: m.letter.subject, to: m.to.join(","), cc: m.cc.join(","), text: m.letter.body.join(" ") }));
  let r = await refused(w.set(104, { ...good, owner: "ann@example.org, bob@" })); check("a slip in an address is refused before anything is done", r?.code === 400 && /"bob@" is not an e-mail address/.test(r.message) && !w.row(104), r?.message);
  r = await refused(w.set(104, { ...good, owner: "a@b.cc b@b.cc c@b.cc d@b.cc e@b.cc f@b.cc" })); check("and more than five owners", r?.code === 400 && /more than 5 addresses/.test(r.message));
  await w.set(104, { ...good, note: "Timesheet", owner: "ann@example.org; Ann@Example.org" });
  let m = news(); check("its owner hears of it at once, once, without a copy to the admins", m.length === 1 && m[0].s === "web-dev runs until 30 June 2027" && m[0].to === "ann@example.org" && m[0].cc === "" && /Wednesday 30 June 2027 at 20:00/.test(m[0].text) && /reminded 14, 3 and 1 days before/.test(m[0].text) && /Answer this mail/.test(m[0].text) && w.view(104).owner === "ann@example.org", JSON.stringify(m));
  await w.go("2027-06-16T08:59"); check("nothing before it is time", news().length === 0);
  await w.go("2027-06-16T09:00"); await w.go("2027-06-16T09:01"); await w.go("2027-06-18T12:00");
  m = news(); check("14 days before: one mail to the owner, with a copy to the admins", m.length === 1 && m[0].s === "Reminder: web-dev will be suspended in 14 days, on 30 June 2027" && m[0].to === "ann@example.org" && m[0].cc === "it@example.org,boss@example.org", JSON.stringify(m));
  await w.go("2027-06-27T09:00"); await w.go("2027-06-29T09:00"); await w.go("2027-06-29T18:00");
  m = news(); check("3 days and 1 day before", m.map((x) => x.s).join(" | ") === "Reminder: web-dev will be suspended in 3 days, on 30 June 2027 | Reminder: web-dev will be suspended tomorrow, on 30 June 2027", m.map((x) => x.s).join(" | "));
  await w.go("2027-06-30T20:00"); await w.go("2027-06-30T20:01"); await w.go("2027-06-30T20:02");
  m = news(); check("when it is suspended: that nothing is lost, and how to get it back", m.length === 1 && m[0].s === "web-dev was suspended" && /Everything in it is kept/.test(m[0].text) && /may be deleted after Friday 30 July 2027/.test(m[0].text), JSON.stringify(m));
  await w.go("2027-07-20T09:00"); check("not in the middle of the grace period", news().length === 0);
  await w.go("2027-07-27T09:00"); await w.go("2027-07-28T09:00");
  m = news(); check("three days before it may be deleted, and that there is no backup", m.length === 1 && m[0].s === "Reminder: web-dev may be deleted in 3 days" && /No backup of it was found/.test(m[0].text) && m[0].cc !== "", JSON.stringify(m));
  await w.go("2027-07-30T09:00"); await w.go("2027-07-31T09:00"); await w.go("2027-08-15T09:00");
  m = news(); check("and when it may be: once, with what the admins can do", m.length === 1 && m[0].s === "web-dev may be deleted now" && /choose Keep or Delete/.test(m[0].text), JSON.stringify(m));
  // a new address on a sleeping one, without waking it
  let v = await w.set(104, { keep: true, graceAmount: 30, graceUnit: "days", note: "Timesheet", owner: "ann@example.org, carl@example.org" });
  m = news(); check("another owner is added while it sleeps: it is not woken, and only the new one is told", !v.woken && w.fake.vm(104).lock === "suspended" && v.limit.state === "ask" && m.length === 1 && m[0].to === "carl@example.org" && m[0].s === "web-dev may be deleted now", JSON.stringify(m));
  v = await w.set(104, { keep: true, graceAmount: 3, graceUnit: "months", note: "Timesheet", owner: "ann@example.org" });
  check("a longer grace period moves the question", v.limit.state === "suspended" && iso(v.limit.askAt) === "2027-09-30 09:00" && news().length === 0, iso(v.limit.askAt));
  await w.go("2027-09-30T09:00"); m = news(); check("which is then asked again", m.length === 1 && m[0].s === "web-dev may be deleted now");
  await w.L.keep("P", 104, by); m = news(); check("kept: its owner is told, the admins know", m.length === 1 && m[0].s === "web-dev is kept" && m[0].cc === "");
  await w.set(104, { ...good, amount: 1, unit: "months", owner: "ann@example.org" }); m = news(); check("more time: that it was woken up, and until when", m.length === 1 && m[0].s === "web-dev now runs until 30 October 2027" && /woken up/.test(m[0].text), JSON.stringify(m));
  check("and, without a guest agent in it, to check its clock", /Check its clock: it goes on from the time it was suspended\./.test(m[0].text));
  check("and what was still waiting about it is thrown away", w.dropped === 104);
  const until = w.row(104).endsAt; await w.go("2027-10-10T10:00");
  v = await w.set(104, { keep: true, graceAmount: 30, graceUnit: "days", note: "Another name", owner: "ann@example.org" });
  check("changing only the project leaves its time alone, and writes to nobody", v.limit.endsAt === until && w.row(104).setAt < until - 20 * 86400 && w.view(104).note === "Another name" && news().length === 0);
  await w.set(104, { permanent: true }); m = news(); check("permanent: its owner is told", m.length === 1 && m[0].s === "web-dev has no time limit any more");
  // an owner who is an admin as well, and a VM without an owner
  await w.set(104, { ...good, amount: 2, unit: "days", owner: "Boss@example.org" }); news(); await w.go("2027-10-11T09:00"); m = news();
  check("an owner who is an admin too gets it once", m.length === 1 && m[0].to === "Boss@example.org" && m[0].cc === "it@example.org", JSON.stringify(m));
  await w.set(104, { ...good, amount: 1, unit: "days", owner: null }); check("without an owner nobody is told about the change", news().length === 0);
  w.fake.state.failNext = "no space left"; await w.go("2027-10-12T20:00"); await w.go("2027-10-12T20:01"); m = news();
  check("could not be suspended: only the admins, with the reason", m.length === 1 && m[0].to === "it@example.org,boss@example.org" && /could not be suspended/.test(m[0].s) && /no space left/.test(m[0].text) && /tries again every evening/.test(m[0].text), JSON.stringify(m));
  delete w.fake.vm(104).lock; await w.go("2027-10-13T20:00"); await w.go("2027-10-13T20:01"); m = news(); check("without an owner the admins get the reminders themselves", m.length === 1 && m[0].to === "it@example.org,boss@example.org" && m[0].cc === "" && m[0].s === "web-dev was suspended");
  await w.set(104, { keep: true, graceAmount: 1, graceUnit: "days", note: null, owner: "ann@example.org" }); news(); await w.go("2027-10-14T09:00"); news();
  w.fake.start(104); await w.go("2027-10-14T15:00"); m = news(); check("started again: until when it runs now", m.length === 1 && m[0].s === "web-dev was started again and runs until 21 October 2027" && /Check its clock/.test(m[0].text), JSON.stringify(m));
  await w.go("2027-10-20T09:00"); check("with its reminders", news().map((x) => x.s).join(" | ") === "Reminder: web-dev will be suspended tomorrow, on 21 October 2027");
  await w.go("2027-10-21T20:00"); await w.go("2027-10-21T20:01"); news(); await w.go("2027-10-22T09:00"); news();
  await w.L.remove("P", 104, "web-dev", by, w.at); m = news(); check("deleted: the last mail, to both", m.length === 1 && m[0].s === "web-dev was deleted" && m[0].cc !== "", JSON.stringify(m));
  await w.end();
}
{
  // its server restarts: nobody is written to again for the same suspending
  const w = await rig([{ vmid: 104, name: "web-dev", conf: { onboot: 1 } }]); w.admins = ["it@example.org"];
  await w.set(104, { ...good, owner: "ann@example.org" }); await w.go("2027-06-30T20:00"); await w.go("2027-06-30T20:01"); w.mails.length = 0;
  w.fake.restartHost(); await w.go("2027-07-05T10:00"); w.fake.state.hostUp = 40_000; await w.go("2027-07-05T20:00"); await w.go("2027-07-05T20:01");
  check("a restart of its server makes no mails", w.mails.length === 0 && w.view(104).state === "suspended", w.mails.map((m) => m.letter.subject).join(" | "));
  await w.end();
  // a paused device, and one that does not answer
  const p = await rig([{ vmid: 104, name: "web-dev" }]); p.admins = ["it@example.org"]; await p.set(104, { ...good, owner: "ann@example.org" }); p.mails.length = 0;
  p.paused = true; await p.go("2027-06-27T09:00"); check("a paused device writes to nobody", p.mails.length === 0); p.paused = false;
  p.fake.state.down = true; await p.go("2027-06-29T09:00"); check("a Proxmox that does not answer does not stop the reminders", p.mails.length === 1 && /tomorrow/.test(p.mails[0].letter.subject)); await p.end();
  // the e-mail channel comes later
  const l = await rig([{ vmid: 104, name: "web-dev" }]); await l.set(104, { ...good, owner: "ann@example.org" }); await l.go("2027-06-16T09:00"); l.admins = ["it@example.org"]; await l.go("2027-06-21T10:00");
  check("an e-mail channel that is added later: the reminder that counts now is still written, with the days that are left", l.mails.length === 1 && l.mails[0].letter.subject === "Reminder: web-dev will be suspended in 9 days, on 30 June 2027", l.mails.map((m) => m.letter.subject).join(" | "));
  await l.end();
}
{
  // delivery: what the mail server says, and what becomes of it
  const { createLetters } = await import(ROOT + "/packages/core/dist/letters.js"), store = openDb(join(mkdtempSync(join(tmpdir(), "lumina-let-")), "l.db"));
  const sent = [], T = Math.floor(Date.now() / 1000); let act = async () => [];
  const L = createLetters(store, quiet, () => {}, () => "1 June 2027", async (c, l, who, late) => { sent.push({ host: c.host, s: l.subject, ...who, late }); return act(who); });
  const letter = (s, o) => ({ subject: s, heading: s, body: [], facts: [], tone: "info", why: "x", toOwner: true, ...o }), put = (s, to = ["ann@example.org"], cc = ["it@example.org"], o = {}) => L.queue({ instanceId: "P", vmid: 104, to, cc, letter: letter(s, o) });
  store.limits.add({ instanceId: "P", vmid: 104, uid: null, name: "web-dev", amount: 1, unit: "days", graceAmount: 1, graceUnit: "days", note: null, owner: "ann@example.org", createdBy: null, setAt: 1, endsAt: 2, sleptAt: null, askAt: null, kept: false, wokeAt: null, wokeWithHost: false, task: null, triedAt: null, error: null, waiting: null, mailed: [], mailError: null, clock: true });
  check("without an e-mail channel Lumina cannot send mail", L.admins() === null && L.setup().channel === null);
  const a = store.channels.create({ name: "Mail", type: "email", config: { host: "one", from: "l@example.org", to: "it@example.org, boss@example.org" }, enabled: true, minSeverity: "critical" }), b = store.channels.create({ name: "Other", type: "email", config: { host: "two", from: "l@example.org", to: "x@example.org" }, enabled: true, minSeverity: "warning" });
  check("the first one is used, and the admins are the people it writes to, whatever severity it wants", L.setup().channel.id === a && L.admins().join() === "it@example.org,boss@example.org");
  L.save({ channel: b, admins: ["it@example.org"] }); check("unless others are chosen", L.setup().channel.id === b && L.admins().join() === "it@example.org");
  store.channels.delete(b); check("a channel that was removed is replaced by one that is there", L.setup().channel.id === a); L.save({ channel: null, admins: null });
  put("first"); await L.flush(T); check("a mail goes out, and answers go to the admins", sent.length === 1 && sent[0].replyTo.join() === "it@example.org,boss@example.org" && store.limitMails.list().length === 0 && store.audit.list(5)[0].action === "limit-mail-sent");
  act = async () => [{ address: "ann@example.org", why: "550 5.1.1 User unknown" }]; put("second"); await L.flush(T);
  check("the owner's address is refused while the admins got it: that is noted at the VM", /ann@example\.org: 550/.test(store.limits.get("P", 104).mailError) && store.limitMails.list().length === 0, store.limits.get("P", 104).mailError);
  act = async () => []; put("third"); await L.flush(T); check("and forgotten when a mail arrives again", store.limits.get("P", 104).mailError === null);
  act = async (who) => (who.cc.length ? [{ address: "ann@example.org", why: "451 4.7.1 Greylisted" }] : []); put("fourth"); await L.flush(T); const n = sent.length;
  check("\"not now\" for the owner only: it gets a mail of its own a little later", store.limitMails.list().length === 1 && store.limitMails.list()[0].to.join() === "ann@example.org" && store.limitMails.list()[0].cc.length === 0 && store.limits.get("P", 104).mailError === null);
  await L.flush(T + 60); check("(not at once)", sent.length === n); await L.flush(T + 301); check("(five minutes later)", sent.length === n + 1 && store.limitMails.list().length === 0);
  act = async () => { throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNECTION" }); }; put("fifth"); put("sixth"); await L.flush(T + 400); const d = sent.length;
  check("the mail server is down: both wait, and it is not asked for each", d === n + 2 && store.limitMails.list().length === 2 && L.status().waiting === 2 && /ECONNREFUSED/.test(L.status().error));
  await L.flush(T + 420); check("nor every few seconds", sent.length === d); await L.flush(T + 400 + 61); check("but again after a minute, then less often", sent.length === d + 1); await L.flush(T + 400 + 61 + 100); check("(not yet)", sent.length === d + 1);
  L.retryNow(); act = async () => []; await L.flush(T + 7200 + 400); check("it is back: both go out, in order, and say that they are late", store.limitMails.list().length === 0 && sent.slice(-2).map((x) => x.s).join() === "fifth,sixth" && sent.at(-1).late && L.status().error === null, JSON.stringify(sent.slice(-2)));
  act = async () => { throw Object.assign(new Error("all recipients were rejected"), { code: "EENVELOPE", rejected: ["ann@example.org"], responseCode: 550, response: "550 no such user" }); }; put("seventh"); put("eighth", ["it@example.org"], []); await L.flush(T);
  check("an address nobody takes does not hold up the others", store.limitMails.list().length === 0 && /550 no such user/.test(store.limits.get("P", 104).mailError));
  act = async () => { throw Object.assign(new Error("Invalid login: 535"), { code: "EAUTH", responseCode: 535 }); }; L.retryNow(); put("ninth"); await L.flush(T); L.retryNow(); await L.flush(T + 2 * 86400); check("a wrong password at the mail server: it waits for somebody to mend it", store.limitMails.list().length === 1);
  L.retryNow(); await L.flush(T + 4 * 86400); check("but not longer than three days, and that is noted", store.limitMails.list().length === 0 && /for three days/.test(store.limits.get("P", 104).mailError), store.limits.get("P", 104).mailError);
  store.limits.mailResult("P", 104, null); act = async () => [{ address: "it@example.org", why: "550 no such admin" }]; put("tenth"); await L.flush(T);
  check("an admin's address that is refused is not called the owner's", store.limits.get("P", 104).mailError === null && /it@example\.org: 550/.test(L.status().refused), JSON.stringify(L.status()));
  act = async () => { throw Object.assign(new Error("rejected"), { code: "EENVELOPE", rejected: ["it@example.org"], responseCode: 550, response: "550 no such admin" }); }; put("to the admins", ["it@example.org"], [], { toOwner: false }); await L.flush(T); check("nor in a mail to the admins alone", store.limits.get("P", 104).mailError === null && !!L.status().refused);
  act = async () => { throw new Error("down"); }; put("in 3 days", undefined, undefined, { reminder: true }); put("was changed"); await L.flush(T); L.retryNow(); put("tomorrow", undefined, undefined, { reminder: true });
  check("while the mail server is down, a newer reminder takes the place of the older one", store.limitMails.list().map((m) => m.letter.subject).join() === "was changed,tomorrow"); L.drop("P", 104); check("and more time makes them all worthless", store.limitMails.list().length === 0);
  act = async () => []; await L.flush(T); check("with nothing waiting there is no trouble to report", L.status().error === null && L.broken().length === 0);
  const ch = store.channels.get(a), n2 = (...keys) => ({ severity: "warning", resolved: false, title: "x", lines: [], instanceId: "P", items: keys.map((key) => ({ key, severity: "warning", title: "x", detail: null })) });
  check("the same people do not get the alert as well", L.told(ch, n2("limit:104:soon3")) && L.told(ch, n2("limit:104:ask", "limit:105:suspended")));
  check("but everything that no mail told", !L.told(ch, n2("limit:104:mail")) && !L.told(ch, n2("limit:104:back")) && !L.told(ch, n2("limit:104:ask", "cert:pve")) && !L.told(ch, n2("remote:P:limit:104:ask")) && !L.told({ ...ch, type: "webhook" }, n2("limit:104:ask")) && !L.told({ ...ch, config: { ...ch.config, to: "it@example.org, somebody.else@example.org" } }, n2("limit:104:ask")));
  // a copy that is put back must not send old mails
  act = async () => { throw new Error("down"); }; put("eleventh"); const copy = join(mkdtempSync(join(tmpdir(), "lumina-let-")), "c.db"); store.smallCopy(copy); const back = openDb(copy); check("the nightly copy leaves waiting mails out, and keeps the limits", back.limitMails.list().length === 0 && back.limits.list().length === 1);
}
console.log(ok ? "\nall time limit checks passed" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
