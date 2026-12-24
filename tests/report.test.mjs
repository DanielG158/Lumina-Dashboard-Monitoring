// "Worth doing" and the report of a week or month: what is suggested and why, what can be hidden, when it is sent, and who sees what.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakePve } from "./helpers/pve-fake.mjs";
const C = await import(ROOT + "/packages/core/dist/checkup.js"), R = await import(ROOT + "/packages/core/dist/report.js"), { openDb } = await import(ROOT + "/packages/core/dist/db.js");
const { guestSetup } = await import(ROOT + "/packages/modules/proxmox/dist/guests.js");
const { renderEmail } = await import(ROOT + "/packages/core/dist/email.js");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(200); } return false; };
const dir = mkdtempSync(join(tmpdir(), "lumina-report-"));
const now = Math.floor(Date.now() / 1000), DAY = 86400, GB = 1024 ** 3;

// ---- a guest's own settings ------------------------------------------------------------------------------------------
{
  const vm = guestSetup("qemu", { onboot: 1, agent: "enabled=1,fstrim_cloned_disks=1", unused0: "local-lvm:vm-1-disk-3", ide2: "local:iso/debian.iso,media=cdrom,size=600M", cipassword: "**********" });
  check("start at boot, agent, leftover disks and a CD in the drive are read", vm.onboot && vm.agent && vm.leftover.join() === "local-lvm:vm-1-disk-3" && vm.cdrom === "local:iso/debian.iso", JSON.stringify(vm));
  const bare = guestSetup("qemu", { ide2: "none,media=cdrom", ide0: "local-lvm:vm-1-cloudinit,media=cdrom", agent: "0" });
  check("nothing set means off; an empty drive and cloud-init are no CD", !bare.onboot && bare.agent === false && !bare.leftover.length && bare.cdrom === null, JSON.stringify(bare));
  check("agent written the other ways", guestSetup("qemu", { agent: "1" }).agent && guestSetup("qemu", { agent: 1 }).agent && guestSetup("qemu", { agent: "type=virtio,enabled=1" }).agent && !guestSetup("qemu", { agent: "enabled=0" }).agent);
  check("a container needs no agent", guestSetup("lxc", {}).agent === null);
}

// ---- what is suggested -----------------------------------------------------------------------------------------------
const store = openDb(join(dir, "unit.db"));
const G = (vmid, o = {}) => ({ vmid, name: `g${vmid}`, type: "qemu", node: "pve", status: "running", uptime: 40 * DAY, maxcpu: 2, mem: GB, maxmem: 4 * GB, maxdisk: 100 * GB, template: false, ha: null, setup: { onboot: true, agent: true, leftover: [], cdrom: null }, snapshots: [], offSince: null, lastBackup: now - DAY, backupCovered: true, ...o });
const P = (o = {}) => ({ nodes: [{ node: "pve", maxmem: 64 * GB, details: { cpus: 16, updates: { count: 3 }, kernelState: { rebootNeeded: false }, version: "9.0.1" } }], guests: [G(1)], storage: [{ name: "pbs", node: "pve", kind: "pbs", content: ["backup"], shared: true, status: "available", used: 1, total: 100 }], tokenIsAdmin: false, backupPolicy: { maxAgeDays: 8 }, ...o });
const I = (moduleId, instanceId, data) => ({ moduleId, instanceId, enabled: true, data, at: Date.now() });
const run = (instances, o = {}) => C.checkup({ instances, store, unverified: [], told: true, signOfLife: true, lastDownload: Date.now(), ...o });
const ids = (l) => l.map((a) => a.id).join();
check("a well-kept Proxmox gets no suggestions", ids(run([I("proxmox", "Rack", P())])) === "", ids(run([I("proxmox", "Rack", P())])));
{
  const [a] = run([I("proxmox", "Rack", P({ guests: [G(1), G(2, { name: "dns", setup: { onboot: false, agent: true, leftover: [] } }), G(3, { setup: { onboot: false }, status: "stopped", uptime: 0 }), G(4, { setup: { onboot: false }, uptime: 3600 }), G(5, { setup: { onboot: false }, ha: "started" }), G(6, { setup: null })] }))]);
  check("a guest that runs all the time but does not start with the host comes first", a?.id === "onboot:Rack" && a.weight === 3 && a.title === "dns would stay off after a power cut" && a.items.map((x) => x.id).join() === "2", JSON.stringify(a));
}
{
  const local = P({ storage: [{ name: "dump", node: "pve", kind: "dir", content: ["backup"], shared: false, status: "available", used: 5e11, total: 9e11 }] });
  check("backups that are only on the server itself", ids(run([I("proxmox", "Rack", local)])) === "backup-place:Rack");
  local.storage.push({ name: "nas", node: "pve", kind: "nfs", content: ["backup"], shared: true, status: "available", used: 1, total: 2 });
  check("...unless some go to another machine", ids(run([I("proxmox", "Rack", local)])) === "");
}
{
  const full = P({ guests: [G(1, { maxmem: 48 * GB }), G(2, { maxmem: 32 * GB }), G(3, { maxmem: 32 * GB, status: "stopped" })] });
  const a = run([I("proxmox", "Rack", full)])[0];
  check("more memory promised than there is, counting only what runs", a?.id === "memory/pve:Rack" && /allowed 80 GB; the server has 64 GB/.test(a.why), a?.why);
}
{
  const busy = P({ guests: [G(1, { maxcpu: 12 }), G(2, { maxcpu: 8 })] });
  const put = (vmid, v, days = 20) => store.metrics.insertMany(Array.from({ length: days }, (_, i) => ({ instanceId: "Rack", key: `gcpu:${vmid}`, ts: now - i * DAY, value: v })));
  put(1, 6); put(2, 0.6); store.metrics.rollDays(0, 0);
  const a = run([I("proxmox", "Rack", busy)])[0];
  check("a guest with far more cores than it ever used, on a host that has too few for all", a?.id === "cores/pve:Rack" && a.items.map((x) => x.id).join() === "2" && /8 cores, never more than 0.6 in use in 20 days/.test(a.items[0].detail), JSON.stringify(a));
  busy.nodes[0].details.cpus = 64;
  check("...which does not matter on a host with room", ids(run([I("proxmox", "Rack", busy)])) === "");
}
{
  const l = run([I("proxmox", "Rack", P({ guests: [G(1, { snapshots: [{ name: "before", time: now - 200 * DAY }, { name: "new", time: now - DAY }], setup: { onboot: true, agent: false, leftover: ["ssd:vm-1-disk-2"] } }), G(2, { status: "stopped", offSince: now - 120 * DAY }), G(3, { status: "stopped", offSince: 0 })], tokenIsAdmin: true, nodes: [{ node: "pve", maxmem: 64 * GB, details: { cpus: 16, updates: { count: 87 }, kernelState: { rebootNeeded: true } } }] }))]);
  const by = Object.fromEntries(l.map((a) => [a.id.split(":")[0], a]));
  check("old snapshots, missing agents, leftover disks, guests that are off for months, updates, a token that may do too much", ["snapshots", "agent", "leftover", "unused", "updates/pve", "token"].every((k) => by[k]), ids(l));
  check("the old snapshot is named, the new one is not", by.snapshots.items.length === 1 && /before, 200 days old/.test(by.snapshots.items[0].detail) && by.snapshots.weight === 2);
  check("a guest that was off before Lumina first looked is not guessed at", by.unused.items.map((x) => x.id).join() === "2");
  check("the most important come first", l.every((a, i) => !i || l[i - 1].weight >= a.weight));
  const h = C.withoutHidden(l, new Set(["token:Rack", "unused:Rack/2"]));
  check("one can be hidden whole, or by its last line", h.hidden === 2 && !h.list.some((a) => /token|unused/.test(a.id)), ids(h.list));
}
{
  const old = new Date(Date.now() - 5 * 366 * DAY * 1000).toISOString().slice(0, 10);
  const l = run([I("apcupsd", "UPS", { battDate: old, runtimeMin: 4, onBattery: false, loadPct: 60 }), I("ilo4", "iLO", { ilo: { settings: { ipmi: true, snmpPublic: false, ntp: [] } } })]);
  check("an old UPS battery, a short runtime and iLO settings", l.map((a) => a.id).sort().join() === "ilo:iLO,ups-battery:UPS,ups-runtime:UPS" && /5 years old/.test(l.find((a) => a.id === "ups-battery:UPS").title) && l.find((a) => a.id === "ilo:iLO").items.length === 2, ids(l));
  check("battery dates as UPSes write them", C.batteryDate("03/12/21")?.toISOString().slice(0, 10) === "2021-03-12" && C.batteryDate("2021-03-12")?.getUTCFullYear() === 2021 && C.batteryDate("none") === null);
}
check("Lumina itself: nobody is told, no sign of life, no backup file, unchecked certificates", ids(run([I("netcheck", "Net", {})], { told: false, signOfLife: false, lastDownload: null, unverified: ["iLO"] })) === "told,sign-of-life,own-backup,certificates", ids(run([I("netcheck", "Net", {})], { told: false, signOfLife: false, lastDownload: null, unverified: ["iLO"] })));
{
  const rack = I("proxmox", "Rack", { nodes: [{ node: "atlas" }], guests: [{ vmid: 105, type: "lxc", name: "lumina", status: "running", ips: ["10.0.0.15/24"], onboot: true }] });
  const at = (o) => run([rack], { told: true, signOfLife: false, lastDownload: Date.now(), ...o }).find((x) => x.id === "sign-of-life");
  const mine = at({ self: { name: "box", ips: ["10.0.0.15"] } });
  check("Lumina on the server it watches: nobody would hear of a power cut, and that matters most", mine?.weight === 3 && /Rack is off/.test(mine.title) && /CT 105/.test(mine.why), JSON.stringify(mine));
  check("on another machine it is a small thing, and nothing at all when another Lumina looks in", at({ self: { name: "box", ips: ["10.0.0.9"] } })?.weight === 1 && at({ self: { name: "box", ips: ["10.0.0.15"] }, watched: true }) === undefined);
}
check("an empty Lumina is left alone", ids(run([], { told: false, signOfLife: false, lastDownload: null })) === "");

// ---- when ----------------------------------------------------------------------------------------------------------
{
  const at = (d, h, m = 0) => new Date(Date.UTC(2026, 11, d, h - 7, m)), tz = "Asia/Jakarta", week = { every: "week", day: 1, time: "08:00", channels: [], devices: false };
  check("every Monday at eight, by the clock of the place", R.reportDue(week, at(21, 8, 1), tz, null) && !R.reportDue(week, at(21, 7, 59), tz, null) && !R.reportDue(week, at(22, 9), tz, null));
  check("only once that day", !R.reportDue(week, at(21, 20), tz, "2026-12-21"));
  check("every month on the first", R.reportDue({ ...week, every: "month" }, at(1, 8, 5), tz, null) && !R.reportDue({ ...week, every: "month" }, at(2, 8, 5), tz, null) && !R.reportDue({ ...week, every: "never" }, at(1, 9), tz, null));
  check("a week is the seven days before, a month the calendar month before", JSON.stringify(R.reportPeriod("week", "2026-12-21")) === '{"from":"2026-12-14","to":"2026-12-20"}' && JSON.stringify(R.reportPeriod("month", "2027-01-01")) === '{"from":"2026-12-01","to":"2026-12-31"}');
}
// ---- what it says --------------------------------------------------------------------------------------------------
{
  const s = openDb(join(dir, "text.db")), D = (await import("node:module")).createRequire(ROOT + "/packages/core/package.json")("better-sqlite3"), raw = new D(join(dir, "text.db"));
  const from = "2026-12-14", to = "2026-12-20", a = Date.UTC(2026, 11, 14) / 1000, ev = (inst, key, sev, t, dur, title = key) => raw.prepare("INSERT INTO events (instance_id, key, severity, title, detail, state, ts, resolved_ts) VALUES (?,?,?,?,NULL,?,?,?)").run(inst, key, sev, title, dur === null ? "firing" : "resolved", a + t, dur === null ? null : a + t + dur);
  ev("Rack", "full", "warning", -DAY, 2 * DAY, "Disk is nearly full"); // half of it before the week
  ev("Rack", "hot", "warning", 1000, 600, "Too warm"); ev("Rack", "hot", "critical", 1600, 1200, "Too warm"); // one that got worse
  ev("Rack", "hot", "warning", 90000, 60, "Too warm");
  ev("NAS", "unreachable", "critical", 5000, 3 * 3600); ev("Rack", "note", "info", 100, 50, "A note"); ev("Rack", "later", "warning", 8 * DAY, 60, "After the week");
  ev("Rack", "bad", "critical", 3 * DAY, null, "A disk has failed");
  const inst = [I("proxmox", "Rack", { nodes: [{ node: "pve" }], guests: [{ vmid: 1, name: "a", lastBackup: a, backupCovered: true }, { vmid: 2, name: "b", lastBackup: a + 9.5 * DAY, backupCovered: true }, { vmid: 3, name: "c", template: true }], storage: [{ name: "tank", node: "pve", status: "available", used: 92, total: 100 }, { name: "tank-dir", node: "pve", status: "available", used: 92, total: 100 }, { name: "small", node: "pve", status: "available", used: 10, total: 100 }], backupPolicy: { maxAgeDays: 8 } }), I("apcupsd", "NAS", {})];
  const make = (o = {}) => R.buildReport({ store: s, site: "Home", from, to, startS: a, endS: a + 7 * DAY, instances: inst, withOpen: true, open: [{ instanceId: "Rack", key: "bad", severity: "critical", title: "A disk has failed", since: a + 3 * DAY }], energy: { kwh: 23.6, cost: { total: 38000 }, previous: { kwh: 20 } }, money: (n) => `Rp ${n}`, forecasts: [], offsetSec: 0, advice: null, now: (a + 10 * DAY) * 1000, ...o });
  const r = make(), sec = (id) => r.sections.find((x) => x.id === id)?.lines ?? [];
  check("the headline is what is still open", r.headline === "1 problem is still open" && r.tone === "bad" && sec("open")[0].value === "7 days", JSON.stringify(sec("open")));
  check("what was fixed: worst first, a step up is one problem, only the part inside the period", sec("fixed").map((l) => `${l.text}|${l.value}|${l.note ?? ""}`).join(";") === "Too warm|31 min|Rack, 2 times;Disk is nearly full|1 day|Rack", JSON.stringify(sec("fixed")));
  check("what was out of reach, and for how long", sec("reach")[0]?.text === "NAS" && sec("reach")[0].value === "3 h" && /98\.2% of the time/.test(sec("reach")[0].note), JSON.stringify(sec("reach")));
  check("electricity against the time before", sec("energy")[0].value === "23.6 kWh" && /18% more/.test(sec("energy")[0].note) && sec("energy")[1].value === "Rp 38000");
  check("backups that are too old are named", sec("backups")[0].value === "1 of 2 fresh" && /^a \(10 days old\)$/.test(sec("backups")[0].note), JSON.stringify(sec("backups")));
  check("a folder on a pool and the pool are one line, and what has plenty of room is left out", sec("room").length === 1 && sec("room")[0].text === "tank, tank-dir" && sec("room")[0].tone === "warn", JSON.stringify(sec("room")));
  const past = make({ withOpen: false });
  check("a period in the past says what was not fixed by its end, and nothing about today", past.headline === "1 problem was not fixed by the end of it" && past.tone === "bad" && past.sections.find((x) => x.id === "open")?.title === "Not fixed by the end of it" && !past.sections.some((x) => x.id === "backups"), JSON.stringify([past.headline, past.sections.map((x) => x.id)]));
  const known = make({ open: [{ instanceId: "Rack", key: "bad", severity: "critical", title: "A disk has failed", since: a + 3 * DAY, known: true }] });
  check("known is not fixed: a report never says 'all fixed' over an open problem", known.headline === "Nothing new, but 1 known problem is not fixed" && known.tone === "warn" && known.sections.find((x) => x.id === "known")?.lines[0].text === "A disk has failed", known.headline);
  check("a quiet week says so", R.buildReport({ store: openDb(join(dir, "quiet.db")), site: "x", from, to, startS: a, endS: a + 7 * DAY, instances: [], withOpen: true, open: [], energy: null, money: String, forecasts: [], offsetSec: 0, advice: null }).headline === "Nothing went wrong");
  const mail = renderEmail({ kind: "report", severity: "info", resolved: false, instanceId: "x", title: "t", lines: [], report: { ...r, headline: "<b>1</b> problem", sections: [{ id: "x", title: "T", lines: [{ text: "<script>x</script>", value: "1", note: "&" }] }] } }, "https://lumina.example");
  check("the mail has its own layout, and names from devices stay text", mail.subject.startsWith("[Lumina] Home, 14 Dec to 20 Dec 2026:") && !/<script>|<b>1/.test(mail.html) && mail.html.includes("https://lumina.example"), mail.subject);
  check("a phone gets the main figures", R.reportShort(r) === "23.6 kWh, Rp 38000 · backups 1 of 2 fresh · tank, tank-dir 92% full", R.reportShort(r));
}

// ---- through the server --------------------------------------------------------------------------------------------
const got = [];
const hook = http.createServer((q, s) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { got.push({ path: q.url, body: JSON.parse(b) }); s.end("ok"); }); });
await new Promise((r) => hook.listen(0, "127.0.0.1", r));
const pve = await fakePve({ guests: [{ vmid: 101, name: "web", status: "running", uptime: 40 * DAY }, { vmid: 102, name: "dns", status: "running", uptime: 40 * DAY }], configs: { 101: { onboot: 1, agent: "1" }, 102: { agent: "1" } }, permissions: { "/": { "Permissions.Modify": 1, "VM.Audit": 1 } } });
const PORT = 3991, PW = "correct horse battery", base = `http://127.0.0.1:${PORT}`, data = join(dir, "server");
const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: data, LUMINA_TLS: "off", LOG_LEVEL: "error", LUMINA_STARTUP_GRACE_SECONDS: "0" }, stdio: ["ignore", "ignore", "inherit"] });
process.on("exit", () => child.kill());
const api = async (j, method, path, body) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(j.cookie ? { cookie: j.cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get("set-cookie"); if (sc && !sc.startsWith("lumina_session=;")) j.cookie = sc.split(";")[0];
  let d = null; try { d = await res.json(); } catch { /* empty */ } return { status: res.status, data: d };
};
try {
  await until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } });
  const boss = { cookie: "" }, anon = { cookie: "" };
  await api(boss, "POST", "/api/auth/setup", { username: "boss", password: PW, setupCode: readFileSync(join(data, "setup-code"), "utf8").trim() });
  await api(boss, "POST", "/api/instances", { moduleId: "proxmox", instanceId: "Rack", config: pve.config(), pollIntervalSec: 5 });
  await until(async () => (await api(boss, "GET", "/api/instances")).data[0]?.data?.guests?.every((g) => g.setup));
  const seen = (await api(anon, "GET", "/api/instances")).data[0].data;
  check("how a guest is set up, and what the token may do, is not for visitors", seen.guests.every((g) => g.setup === null) && seen.tokenIsAdmin === null, JSON.stringify(seen.guests[0].setup));
  let r = await api(boss, "GET", "/api/checkup");
  check("the live list has the guest that does not start by itself, and the token", ["onboot:Rack", "token:Rack", "told"].every((id) => r.data.list.some((a) => a.id === id)), r.data.list.map((a) => a.id).join());
  await api(boss, "POST", "/api/checkup/hide", { id: "onboot:Rack" });
  r = await api(boss, "GET", "/api/checkup");
  check("hidden stays hidden", !r.data.list.some((a) => a.id === "onboot:Rack") && r.data.hidden === 1);
  await api(boss, "DELETE", "/api/checkup/hide");
  check("and can be shown again", (await api(boss, "GET", "/api/checkup")).data.hidden === 0);

  const today = new Date().toISOString().slice(0, 10);
  const mine = (await api(boss, "GET", `/api/report?from=${today}&to=${today}`)).data, theirs = (await api(anon, "GET", `/api/report?from=${today}&to=${today}`)).data;
  check("a visitor may read the report, without the suggestions", theirs.headline && mine.sections.some((s) => s.id === "advice") && !theirs.sections.some((s) => s.id === "advice"), JSON.stringify(theirs).slice(0, 200));
  check("dates that make no sense are refused", (await api(boss, "GET", "/api/report?from=2026-02-02&to=2026-01-01")).status === 400 && (await api(boss, "GET", "/api/report?from=x&to=y")).status === 400);

  await api(boss, "POST", "/api/channels", { name: "All", type: "webhook", minSeverity: "critical", enabled: true, config: { url: `http://127.0.0.1:${hook.address().port}/all` } });
  await api(boss, "POST", "/api/channels", { name: "Other", type: "webhook", minSeverity: "info", enabled: true, config: { url: `http://127.0.0.1:${hook.address().port}/other` } });
  const ch = (await api(boss, "GET", "/api/channels")).data;
  const s = { every: "week", day: 1, time: "08:00", channels: [ch[0].id], devices: false };
  check("a report that goes nowhere is refused", (await api(boss, "POST", "/api/report/send", { ...s, channels: [] })).status === 400);
  got.length = 0;
  check("one can be sent at once", (await api(boss, "POST", "/api/report/send", s)).status === 200 && got.length === 1 && got[0].path === "/all" && got[0].body.kind === "report" && got[0].body.report.sections.length > 0, JSON.stringify(got.map((g) => [g.path, g.body.title])));
  await api(boss, "PUT", "/api/report/settings", s);
  check("the settings are kept", (await api(boss, "GET", "/api/report/settings")).data.channels.join() === String(ch[0].id));
} finally { child.kill("SIGTERM"); await new Promise((x) => child.on("exit", x)); pve.close(); hook.close(); hook.closeAllConnections?.(); }
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
