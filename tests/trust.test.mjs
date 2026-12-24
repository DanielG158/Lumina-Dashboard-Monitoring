// Can the messages be trusted? What must arrive arrives, what is said is true, and one event is not twenty messages. Written after a
// critical review of 1.36.0; each part is something that went wrong before.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import { execFileSync, spawn } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakePve } from "./helpers/pve-fake.mjs";
const C = (f) => import(`${ROOT}/packages/core/dist/${f}.js`), Mod = async (m) => (await import(`${ROOT}/packages/modules/${m}/dist/index.js`));
const { AlertEngine } = await C("alerts"), { openDb } = await C("db"), { pushMessages, ackCode } = await C("push"), { forecastStorage, forecastConditions } = await C("forecast"), { forViewer } = await C("redact"), { computeEnergy, listSources, EnergySettingsSchema } = await C("energy");
const sdk = await import(ROOT + "/packages/sdk/dist/index.js"), { trackGuests } = await import(ROOT + "/packages/modules/proxmox/dist/guests.js");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(200); } return false; };
const dir = mkdtempSync(join(tmpdir(), "lumina-trust-")), DAY = 86400;
let n = 0;
const make = (o = {}) => {
  const store = o.store ?? openDb(join(dir, `t${++n}.db`)), sent = [], st = { maint: false };
  const engine = new AlertEngine(store, { emit() {} }, async (m) => { sent.push(m); }, () => ({ confirmPolls: o.confirm ?? 1, muted: st.muted ?? [], confirmSeconds: o.lasts ?? 0, clearSeconds: o.clears ?? 0 }), () => (st.maint ? { name: "work" } : null));
  return { engine, store, sent, st };
};
const cond = (key, o = {}) => ({ key, severity: "warning", title: `Problem ${key}`, ...o });
const poll = (e, id, conditions, at, o = {}) => e.evaluate(id, { conditions, down: false, error: null, ...o }, at);
const down = (e, id, at) => e.evaluate(id, { conditions: null, down: true, error: "timed out" }, at);
const T = Math.floor(Date.now() / 1000) - 50_000;

// ---- after maintenance ---------------------------------------------------------------------------------------------
{
  const { engine, sent, st } = make();
  st.maint = true; await down(engine, "NAS", T);
  await engine.tick(T + 100);
  check("(during maintenance nobody is told)", sent.length === 0);
  st.maint = false;
  for (let s = 110; s <= 400; s += 10) { await engine.tick(T + s); if (s % 60 === 0) await down(engine, "NAS", T + s); }
  check("a device that stays off when maintenance ends is announced, once", sent.length === 1 && !sent[0].resolved && sent[0].severity === "critical" && sent[0].lines.some((l) => /still active after maintenance/.test(l)), JSON.stringify(sent.map((m) => [m.title, m.resolved])));
  const b = make(); b.st.maint = true; await down(b.engine, "NAS", T); await poll(b.engine, "NAS", null === 1 ? [] : [], T + 5); b.st.maint = false;
  const c = make(); c.st.maint = true; await down(c.engine, "NAS", T); c.st.maint = false; await c.engine.tick(T + 10); await poll(c.engine, "NAS", [], T + 20); await c.engine.tick(T + 200);
  check("one that comes back in time is not announced and called fixed in the same breath", c.sent.length === 0 && c.engine.active().length === 0, JSON.stringify(c.sent.map((m) => m.title)));
}
// ---- seconds, not polls ----------------------------------------------------------------------------------------------
{
  const { engine, sent } = make({ confirm: 2, lasts: 20, clears: 30 });
  let t = T;
  for (let i = 0; i < 3; i++) { await poll(engine, "UPS", [cond("on-battery")], (t += 2)); }
  for (let i = 0; i < 30; i++) await poll(engine, "UPS", [], (t += 2));
  check("a flicker of a few seconds is no message, however often the device is asked", sent.length === 0);
  for (let i = 0; i < 12; i++) await poll(engine, "UPS", [cond("on-battery")], (t += 2));
  check("something that lasts is", sent.length === 1);
  await poll(engine, "UPS", [], (t += 2)); await poll(engine, "UPS", [cond("on-battery")], (t += 2));
  check("and it is not over because of one good answer", sent.length === 1 && engine.active().length === 1);
  await poll(engine, "UPS", [cond("on-battery"), cond("low-battery", { severity: "critical", urgent: true })], (t += 2));
  check("a battery that is nearly empty is told at the first sight of it", sent.length === 2 && sent[1].severity === "critical");
}
{
  const { engine, sent } = make({ lasts: 20, clears: 30 });
  // two minutes of trouble every twenty minutes, all day
  for (let t = 0; t < DAY; t += 30) await poll(engine, "Net", t % 1200 < 120 ? [cond("loss")] : [], T - DAY + t);
  check("trouble that comes back all day is a dozen messages at most, not 144", sent.length <= 12 && sent.some((m) => m.lines.some((l) => /times in the last day/.test(l))), String(sent.length));
}
// ---- over is over, for everybody who heard the worst -------------------------------------------------------------------
{
  const { engine, sent } = make();
  await poll(engine, "PVE", [cond("full", { severity: "critical" })], T); await poll(engine, "PVE", [cond("full")], T + 7000); await poll(engine, "PVE", [cond("full")], T + 11000); await poll(engine, "PVE", [], T + 12000);
  check("whoever only hears critical ones also hears that it is fixed", sent.at(-1).resolved && sent.at(-1).severity === "critical", JSON.stringify(sent.map((m) => [m.severity, m.resolved])));
}
{
  const { engine, sent, st } = make();
  await poll(engine, "NAS", [cond("full")], T); st.muted = ["NAS\tfull"]; await poll(engine, "NAS", [cond("full")], T + 60);
  check("muting something is not the end of it, also not for a Lumina that watches this one", sent.length === 1 && engine.active().length === 0 && engine.coveredNow().some((c) => c.instanceId === "NAS" && c.key === "full"), JSON.stringify([sent.map((m) => m.kind), engine.coveredNow()]));
  const m = make(); m.st.maint = true; await poll(m.engine, "NAS", [cond("full")], T); await poll(m.engine, "NAS", [cond("full", { severity: "critical" })], T + 60); m.st.maint = false;
  await poll(m.engine, "NAS", [cond("full", { severity: "critical" })], T + 120); await poll(m.engine, "NAS", [cond("full")], T + 7000); await poll(m.engine, "NAS", [], T + 7100);
  check("one that got worse during maintenance is over for whoever heard 'critical'", m.sent.length === 2 && m.sent[0].severity === "critical" && m.sent[1].resolved && m.sent[1].severity === "critical", JSON.stringify(m.sent.map((x) => [x.severity, x.resolved])));
}
{
  // a switch comes back, and the ten devices behind it one after the other
  const { engine, sent } = make(), ten = Array.from({ length: 10 }, (_, i) => cond(`m${i}`));
  const now = Math.floor(Date.now() / 1000);
  await poll(engine, "Kuma", ten, now); for (let i = 1; i <= 10; i++) { await poll(engine, "Kuma", ten.slice(i), now + 60 + i * 5); await engine.tick(now + 60 + i * 5 + 1); }
  check("ten problems told in one message are over in one message", sent.length === 2 && sent[1].resolved && sent[1].items.length === 10, JSON.stringify(sent.map((m) => [m.title, m.items.length])));
  const b = make(); await poll(b.engine, "Kuma", ten, now); await poll(b.engine, "Kuma", ten.slice(3), now + 60); await b.engine.tick(now + 100);
  const early = b.sent.length; await b.engine.tick(now + 200); await poll(b.engine, "Kuma", [], now + 900);
  check("when some of them stay broken, the others are told after two minutes", early === 1 && b.sent.length === 3 && b.sent[1].items.length === 3 && b.sent[2].items.length === 7, JSON.stringify(b.sent.map((m) => [m.title, m.items.length])));
}
// ---- one finding, two devices ------------------------------------------------------------------------------------------
{
  const drive = (w, o = {}) => cond(w === 2 ? "drive:1" : "disk:sda", { same: { ids: ["disk:SER"], weight: w }, ...o });
  const a = make(); await poll(a.engine, "iLO", [drive(2)], T); await poll(a.engine, "PVE", [drive(1)], T);
  check("(the disk is told by the iLO only)", a.sent.length === 1);
  const b = make({ store: a.store }); // Lumina restarts; the iLO's drives are not read yet
  await poll(b.engine, "iLO", [], T + 60, { unknown: ["drive:"] }); await poll(b.engine, "PVE", [drive(1)], T + 60); await poll(b.engine, "iLO", [drive(2)], T + 90);
  check("after a restart the same disk is not announced again under its other name", b.sent.length === 0, JSON.stringify(b.sent.map((m) => m.title)));
  const web = (w) => cond(w === 2 ? "monitor-down:Shop" : "host-down:shop.example", { severity: "critical", same: { ids: ["web:shop.example"], weight: w } });
  const c = make(); await poll(c.engine, "Cloudflare", [web(1)], T); await poll(c.engine, "Kuma", [web(2)], T + 60); await poll(c.engine, "Cloudflare", [web(1)], T + 61);
  check("one website, two watchers: one message, and one entry", c.sent.length === 1 && c.engine.active().length === 1 && c.engine.active()[0].instanceId === "Kuma", JSON.stringify([c.sent.map((m) => m.title), c.engine.active().map((x) => x.key)]));
  await poll(c.engine, "Kuma", [], T + 120); await poll(c.engine, "Cloudflare", [web(1)], T + 150);
  check("the slower watcher does not raise it again right after it is fixed", c.sent.length === 2 && c.sent[1].resolved && c.engine.active().length === 0, JSON.stringify(c.sent.map((m) => [m.title, m.resolved])));
}

// ---- Proxmox ---------------------------------------------------------------------------------------------------------
const inst = async (m, config) => (await Mod(m)).default.create(config, { log: { warn() {}, info() {}, error() {} }, memory: { get: () => null, set() {} } });
{
  const G = (s) => [1, 2, 3].map((vmid) => ({ vmid, node: "atlas", status: typeof s === "string" ? s : s[vmid] ? "running" : "stopped" }));
  let b = trackGuests(null, G("running"), [], new Set(), T, { atlas: 9e6 }).book;
  b = trackGuests(b, G("stopped"), [], new Set(), T + 200, { atlas: 60 }).book;
  check("right after its host has started, a guest is starting, not lost", Object.values(b).every((x) => x.off === null));
  b = trackGuests(b, G({ 1: 1, 2: 1 }), [], new Set(), T + 400, { atlas: 260 }).book;
  b = trackGuests(b, G({ 1: 1, 2: 1 }), [], new Set(), T + 900, { atlas: 760 }).book;
  check("ten minutes later only the one that did not come back is missed", b[1].off === null && b[2].off === null && b[3].off === T + 900 && b[3].boot === 1, JSON.stringify(b));
  // seen up after the start, then gone: that is a crash like any other
  let c = trackGuests(trackGuests(null, G("running"), [], new Set(), T, { atlas: 9e6 }).book, G("running"), [], new Set(), T + 300, { atlas: 100 }).book;
  c = trackGuests(c, G({ 1: 1, 2: 1 }), [], new Set(), T + 360, { atlas: 160 }).book;
  check("one that came up and then goes off is told at once", c[3].off === T + 360 && c[3].seen === 1 && !c[3].boot, JSON.stringify(c));
  // an orderly shutdown stops the guests first: that is not somebody who wanted them off
  const byHost = [1, 2, 3].map((vmid) => ({ type: "qmshutdown", id: String(vmid), user: "root@pam", starttime: T + 5 }));
  let s = trackGuests(trackGuests(null, G("running"), [], new Set(), T, { atlas: 9e6 }).book, G("stopped"), byHost, new Set(), T + 20, { atlas: 9e6 }).book;
  s = trackGuests(s, G({ 1: 1, 2: 1 }), byHost, new Set(), T + 200, { atlas: 60 }).book;
  s = trackGuests(s, G({ 1: 1, 2: 1 }), byHost, new Set(), T + 900, { atlas: 760 }).book;
  check("and one that was shut down along with its host, but did not come back, is missed too", s[3].off === T + 900 && s[3].boot === 1 && !s[3].by && s[1].off === null, JSON.stringify(s));
  const pve = await inst("proxmox", { host: "https://127.0.0.1:1", tokenId: "a@b!c", tokenSecret: "x", verifyTls: false, backupMaxAgeDays: 0, backupExclude: "" });
  const A = (d) => pve.alerts({ nodes: [], guests: [], storage: [], disks: [], tasks: [], zfs: [], backupPolicy: { maxAgeDays: 0 }, ...d });
  const g = (o) => ({ vmid: 7, name: "cloud", node: "atlas", status: "running", type: "qemu", ...o });
  let r = A({ guests: [g({ fs: [{ mount: "/", used: 98e9, total: 100e9 }, { mount: "/boot", used: 0.5e9, total: 0.6e9 }] }), g({ vmid: 8, name: "dns", type: "lxc", disk: 9.2e9, maxdisk: 10e9 }), g({ vmid: 9, name: "blind", fs: null })], nodes: [{ node: "atlas", status: "online", details: { rootfs: { used: 95e9, total: 100e9 } } }] });
  const by = Object.fromEntries(r.conditions.map((c) => [c.key, c]));
  check("a full disk inside a VM or a container, and of the host itself, is told", by["guest-disk:7"]?.severity === "critical" && /cloud: disk \/ is full/.test(by["guest-disk:7"].title) && by["guest-disk:8"]?.severity === "warning" && by["root-full:atlas"]?.severity === "warning", r.conditions.map((c) => `${c.key}:${c.severity}`).join());
  check("a VM nobody can look into is not called fixed", r.unknown.includes("guest-disk:9"));
  r = A({ storage: [{ id: "a", name: "backup-dir", node: "atlas", kind: "dir", status: "available", used: 91.0e10, total: 100e10 }, { id: "b", name: "backup", node: "atlas", kind: "zfspool", status: "available", used: 91.01e10, total: 100.01e10 }] });
  check("a pool and the folder on it are one disk, and one alert", r.conditions.map((c) => c.key).join() === "storage-full:b" && r.covered.includes("storage-full:a"), JSON.stringify([r.conditions.map((c) => c.key), r.covered]));
  r = A({ guests: [g({ status: "stopped", offSeen: true, offSince: Date.now() / 1000 - 60, offBoot: true, setup: { onboot: false } })] });
  check("one that did not come back says so, and why", r.conditions[0]?.title === "cloud (VM 7) did not start again" && /not set to start with the server/.test(r.conditions[0].detail), JSON.stringify(r.conditions[0]));
}
// ---- power, website, other Lumina, iLO, forecast ------------------------------------------------------------------------
{
  const ups = await inst("apcupsd", { host: "127.0.0.1", port: 1 }), A = (o) => ups.alerts({ status: "ONBATT", onBattery: true, runtimeMin: 30, batteryPct: 98, loadPct: 20, ...o });
  check("a flicker is a note, a minute without mains is critical", A({ timeOnBattery: "4 Seconds" })[0].severity === "info" && A({ timeOnBattery: "65 Seconds" })[0].severity === "critical" && /^Power cut/.test(A({ timeOnBattery: "65 Seconds" })[0].title));
  check("a battery that runs low does not end the power cut", A({ timeOnBattery: "900 Seconds", lowBattery: true }).map((c) => `${c.key}${c.urgent ? "!" : ""}`).sort().join() === "low-battery!,on-battery");
}
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "90", "-subj", "/CN=localhost"], { stdio: "ignore" });
{
  const asked = [], web = https.createServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (q, s) => { asked.push(q.method); s.statusCode = q.url === "/" && q.method === "HEAD" ? 501 : web.code ?? 200; s.end("x"); });
  await new Promise((r) => web.listen(0, "127.0.0.1", r));
  const { checkHostname } = await Mod("cloudflare"); let h = await checkHostname("localhost", { port: web.address().port });
  check("a page that does not know HEAD (Proxmox says 501) is not broken", h.https.status === 200 && h.cert?.daysLeft > 80 && asked.join() === "HEAD,GET", JSON.stringify([h.https, asked]));
  web.code = 502; h = await checkHostname("localhost", { port: web.address().port }); check("one that really is broken still is", h.https.status === 502);
  web.close(); web.closeAllConnections();
  const { digest } = await Mod("lumina-remote"), d = digest([{ instanceId: "NAS", moduleId: "x", status: "connected" }], { active: [{ instanceId: "NAS", key: "full", severity: "warning", title: "Full", suppressed: true }], covered: [] });
  check("in maintenance at the other site is not fixed", d.alerts.length === 0 && d.covered.some((c) => c.key === "full"));
  const store = openDb(join(dir, "fc.db")), put = (name, f) => store.metrics.insertMany(Array.from({ length: 14 * 24 }, (_, i) => ({ instanceId: "P", key: `storage:${name}@a`, ts: T - 14 * DAY + i * 3600, value: f(i / 24) })));
  store.metrics.insertMany([{ instanceId: "P", key: "guests:running", ts: T, value: 1 }]); put("step", (day) => (day < 5 ? 60 : 80)); put("grows", (day) => 60 + day * 2.2); for (const d of [1, 2, 3, 6, 9]) put(`copied${d}`, (day) => (day < 14 - d ? 50 : 88)); put("both", (day) => 40 + day + (day < 11 ? 0 : 25));
  const fc = forecastStorage(store, T);
  check("a copy one to nine days ago neither", fc.filter((x) => x.name.startsWith("copied")).every((x) => x.status === "stable"), JSON.stringify(fc.filter((x) => x.name.startsWith("copied")).map((x) => [x.name, x.status, x.daysToFull])));
  check("growing a point a day, and a large copy on top: the point a day counts", fc.find((x) => x.name === "both").status === "growing" && Math.abs(fc.find((x) => x.name === "both").slopePerDay - 1) < 0.25, JSON.stringify(fc.find((x) => x.name === "both")));
  check("one large copy last week is not growth, growth is", fc.find((x) => x.name === "step").status !== "growing" && fc.find((x) => x.name === "grows").status === "growing" && forecastConditions(fc, "P", 14).length === 1, JSON.stringify(fc.map((x) => [x.name, x.status, x.daysToFull])));
}
// ---- the pinned certificate -------------------------------------------------------------------------------------------------
{
  const cert = (name) => { execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, `${name}.key`), "-out", join(dir, `${name}.crt`), "-days", "9", "-subj", `/CN=${name}`], { stdio: "ignore" }); return { key: readFileSync(join(dir, `${name}.key`)), cert: readFileSync(join(dir, `${name}.crt`)) }; };
  const { X509Certificate } = await import("node:crypto"), mine = cert("mine"), other = cert("other"), pin = new X509Certificate(mine.cert).fingerprint256;
  let passwords = 0;
  const serve = (c, port = 0) => new Promise((r) => { const s = https.createServer(c, (q, a) => { if (q.headers.authorization) passwords++; q.resume(); a.end(JSON.stringify({ data: [] })); }); s.listen(port, "127.0.0.1", () => r(s)); });
  const stop = (s) => new Promise((r) => { s.close(r); s.closeAllConnections(); });
  let srv = await serve(mine); const port = srv.address().port, url = `https://127.0.0.1:${port}/`;
  const ask = (fingerprint) => sdk.httpText(url, { fingerprint, verifyTls: true, headers: { authorization: "Basic secret" }, timeoutMs: 4000 }).then(() => "answered", (e) => e.message);
  check("the pinned certificate is accepted, also when it is self-signed, and written in another way", (await ask(pin)) === "answered" && (await ask(pin.toLowerCase().replaceAll(":", " "))) === "answered" && passwords === 2);
  await stop(srv); srv = await serve(other, port); passwords = 0;
  const said = await ask(pin);
  check("another certificate at the same address is refused before the password is sent", /certificate/i.test(said) && passwords === 0, said);
  const P = await inst("proxmox", { host: url, tokenId: "a@b!c", tokenSecret: "x", verifyTls: false, fingerprint: pin, backupMaxAgeDays: 0, backupExclude: "" });
  const pveSaid = await P.poll().then(() => "answered", (e) => e.message);
  check("so is a Proxmox server: it gets no token", /certificate/i.test(pveSaid) && passwords === 0, pveSaid);
  const half = await ask("AB:CD");
  check("half a fingerprint does not count as one", half !== "answered" && passwords === 0, half);
  await P.dispose?.(); await stop(srv);
}
// ---- the phone -----------------------------------------------------------------------------------------------------------
{
  const it = (key, severity = "critical") => ({ key, severity, title: `T ${key}`, detail: null, instanceId: "PVE" }), msg = (items, o = {}) => ({ kind: "new", severity: "critical", resolved: false, instanceId: "PVE", title: `${items.length} new alerts on PVE`, lines: [], items, ...o });
  const first = pushMessages(msg([it("disk"), it("pool")])), later = pushMessages(msg([it("vm1", "warning"), it("vm2", "warning")])), many = (p) => pushMessages(msg(Array.from({ length: 9 }, (_, i) => it(`${p}${i}`))));
  const tags = [...first, ...later, ...many("a"), ...many("b")].map((m) => m.tag);
  check("a later message never takes the place of one that is still open", new Set(tags).size === tags.length && first.length === 2 && many("a").length === 1, tags.join());
  check("ten problems that are over together clear the message about the ten", many("a")[0].tag === pushMessages(msg(Array.from({ length: 9 }, (_, i) => it(`a${i}`)).reverse(), { kind: "resolved", resolved: true }))[0].tag);
  check("each of a few problems has its own 'I know', and is cleared by its own 'fixed'", first.every((m) => m.key) && pushMessages(msg([it("disk"), it("pool")], { kind: "resolved", resolved: true })).map((m) => m.tag).join() === first.map((m) => m.tag).join());
}
// ---- visitors --------------------------------------------------------------------------------------------------------------
{
  const v = (key, detail) => forViewer({ key, detail }).detail;
  check("visitors get no error texts or addresses, also not from a kind of alert nobody thought of", ["monitor-down:Shop", "check-down:DNS", "check-loss:X", "check-slow:X", "unreachable", "self-undelivered", "something-new:1"].every((k) => v(k, "connect ECONNREFUSED 10.0.0.5:443") === null));
  check("they do get the plain figures", v("storage-full:x", "91% used") === "91% used" && v("on-battery", "98% charge, 30 min remaining") !== null);
}
// ---- one server, read twice --------------------------------------------------------------------------------------------------
{
  const store = openDb(join(dir, "en.db")), at = Math.floor(Date.now() / 1000 / 1800) * 1800, D = (await import("node:module")).createRequire(ROOT + "/packages/core/package.json")("better-sqlite3"), raw = new D(join(dir, "en.db"));
  for (const k of ["power:iLO", "power:iLO SNMP"]) for (let i = 1; i < 96; i++) raw.prepare("INSERT INTO energy_buckets (source_key, ts, avg_w, peak_w, min_w, samples) VALUES (?,?,120,130,110,30)").run(k, at - i * 1800);
  raw.close(); store.settings.set("sameServer", { "power:iLO SNMP": "power:iLO" });
  const e = computeEnergy(store, EnergySettingsSchema.parse({ source: "auto", timezone: "UTC" }), "yesterday", null);
  check("a server whose iLO is read in two ways is counted once", Math.abs(e.kwh - 2.88) < 0.01 && !listSources(store).some((s) => s.key === "servers:all"), `${e.kwh.toFixed(2)} kWh from ${e.source?.key}`);
}

{
  const E = await C("energy"), D2 = (l, before = {}) => JSON.stringify(E.findDoubles(l, before));
  check("two views of one server are found by serial number, or by name when one has none", D2([{ instanceId: "A", serial: "CZ1", hostName: "pve" }, { instanceId: "B", serial: "cz1 " }, { instanceId: "C", hostName: "PVE" }]) === '{"power:B":"power:A","power:C":"power:A"}', D2([{ instanceId: "A", serial: "CZ1", hostName: "pve" }, { instanceId: "B", serial: "cz1 " }, { instanceId: "C", hostName: "PVE" }]));
  check("two servers with the same name, or no name at all, stay two", D2([{ instanceId: "A", serial: "1", hostName: "pve" }, { instanceId: "B", serial: "2", hostName: "pve" }]) === "{}" && D2([{ instanceId: "A", hostName: "localhost.localdomain" }, { instanceId: "B", hostName: "localhost.localdomain" }]) === "{}" && D2([{ instanceId: "A" }, { instanceId: "B" }]) === "{}");
  check("one that does not answer now is not forgotten", D2([{ instanceId: "A", serial: "1" }], { "power:B": "power:A" }) === '{"power:B":"power:A"}');
}
// ---- through the server --------------------------------------------------------------------------------------------------------
let code = 200; const got = [];
const hook = http.createServer((q, s) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { got.push(JSON.parse(b)); s.statusCode = code; s.end("x"); }); }), service = http.createServer((q, s) => { q.resume(); q.on("end", () => { s.statusCode = 201; s.end(); }); });
await new Promise((r) => hook.listen(0, "127.0.0.1", r)); await new Promise((r) => service.listen(0, "127.0.0.1", r));
const svc = `127.0.0.1:${service.address().port}`, pve = await fakePve({ guests: [{ vmid: 101, name: "web", status: "running" }], storages: [{ type: "storage", id: "storage/pve/vault", storage: "vault", node: "pve", plugintype: "dir", content: "images", status: "available", disk: 93e9, maxdisk: 100e9, shared: 0 }] });
const PORT = 3969, base = `http://127.0.0.1:${PORT}`, data = join(dir, "server"), PW = "correct horse battery";
const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: data, LUMINA_TLS: "off", LOG_LEVEL: "silent", LUMINA_STARTUP_GRACE_SECONDS: "0", LUMINA_CONFIRM_SECONDS: "0", LUMINA_CLEAR_SECONDS: "0", LUMINA_PUSH_HOSTS: svc }, stdio: ["ignore", "ignore", "inherit"] });
process.on("exit", () => child.kill());
const api = async (j, method, path, body, headers = {}) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(j.cookie ? { cookie: j.cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get("set-cookie"); if (sc && !sc.startsWith("lumina_session=;")) j.cookie = sc.split(";")[0];
  let d = null; try { d = await res.json(); } catch { /* empty */ } return { status: res.status, data: d, cookie: sc };
};
try {
  await until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } });
  const boss = { cookie: "" }, anon = { cookie: "" };
  await api(boss, "POST", "/api/auth/setup", { username: "boss", password: PW, setupCode: readFileSync(join(data, "setup-code"), "utf8").trim() });
  await api(boss, "PUT", "/api/settings", { sessionIdleMinutes: 480, alertConfirmPolls: 1, metricsRetentionDays: 14, publicView: true });
  await api(boss, "POST", "/api/instances", { moduleId: "proxmox", instanceId: "Rack", config: pve.config(), pollIntervalSec: 5 });
  const find = async (key, who = boss) => (await api(who, "GET", "/api/alerts")).data.active.find((a) => a.key === key);
  await until(async () => !!(await find("storage-full:storage/pve/vault")));

  // "I know" from a phone nobody is signed in on
  const k = createECDH("prime256v1"); k.generateKeys();
  const dev = (await api(boss, "POST", "/api/push", { name: "Phone", subscription: { endpoint: `http://${svc}/p`, keys: { p256dh: k.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") } } })).data.id;
  const key = "storage-full:storage/pve/vault", good = ackCode(openDb(join(data, "lumina.db")), dev, "Rack", key);
  const ack = (device, c, other = key) => api(anon, "POST", "/api/alerts/ack-code", { key: other, instanceId: "Rack", ack: { device, code: c } });
  check("a wrong code, another alert or another phone is refused", (await ack(dev, "x".repeat(43))).status === 403 && (await ack(dev, good, "storage-full:else")).status === 403 && (await ack(dev + 1, good)).status === 403 && (await find(key)).acknowledged === null);
  check("'I know' counts without a sign-in, in the name of whoever owns the phone", (await ack(dev, good)).status === 200 && (await find(key)).acknowledged?.by === "boss", JSON.stringify((await find(key)).acknowledged));
  await api(boss, "DELETE", `/api/push/${dev}`);
  check("and no longer once the phone was removed", (await ack(dev, good)).status === 403);

  // a channel that was deleted on the other side
  await api(boss, "POST", "/api/channels", { name: "Team chat", type: "webhook", minSeverity: "info", enabled: true, config: { url: `http://127.0.0.1:${hook.address().port}/` } });
  code = 404; pve.state.storages[0].disk = 98e9;
  await until(async () => (await api(boss, "GET", "/api/channels")).data[0].waiting > 0);
  check("a channel that refuses keeps its messages", (await api(boss, "GET", "/api/channels")).data[0].waiting > 0);
  check("...and Lumina itself says that messages do not arrive", await until(async () => /Messages to "Team chat" do not arrive/.test((await find("self-undelivered"))?.title ?? ""), 70_000), JSON.stringify((await find("self-undelivered"))?.detail));
  check("a visitor reads that there is a problem, not the error", (await find("self-undelivered", anon))?.detail === null);
  code = 200; got.length = 0;
  await api(boss, "POST", "/api/channels/1/test");
  check("once it works again, what waited is sent", await until(async () => got.some((g) => /vault|sent late|still not fixed/i.test(JSON.stringify(g))) && (await api(boss, "GET", "/api/channels")).data[0].waiting === 0, 25_000), JSON.stringify(got.map((g) => g.title)));

  // a stranger behind the same tunnel
  const login = (ip, pw) => api({ cookie: "" }, "POST", "/api/auth/login", { username: "boss", password: pw }, { "cf-connecting-ip": ip });
  for (let i = 0; i < 12; i++) await login("203.0.113.9", "wrong wrong wrong");
  check("a stranger who guesses through the tunnel locks out only themselves", (await login("203.0.113.9", PW)).status === 429 && (await login("198.51.100.4", PW)).status === 200);
} finally { child.kill("SIGTERM"); await new Promise((x) => child.on("exit", x)); pve.close(); hook.close(); hook.closeAllConnections?.(); service.close(); service.closeAllConnections?.(); }
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
