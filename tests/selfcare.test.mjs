// Lumina looking after itself: nightly copies and the way back, room on its disk, a sign of life, a newer version, and Prometheus.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakePve } from "./helpers/pve-fake.mjs";
const D = createRequire(ROOT + "/packages/core/package.json")("better-sqlite3");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(200); } return false; };

const dir = mkdtempSync(join(tmpdir(), "lumina-care-"));
process.env.LUMINA_DATA = dir;
const C = await import(ROOT + "/packages/core/dist/selfcare.js");

// ---- when a copy is due --------------------------------------------------------------------------------------------
{
  const at = (h, m = 0, d = 10) => new Date(Date.UTC(2026, 11, d, h - 7, m)); // Jakarta
  const up = 3600_000, tz = "Asia/Jakarta";
  check("the night's copy is made from three o'clock on, at the place", !C.copyDue(at(3, 5, 9).getTime(), at(2, 50), tz, up) && C.copyDue(at(3, 5, 9).getTime(), at(3, 1), tz, up));
  check("once a day", !C.copyDue(at(3, 1).getTime(), at(23, 0), tz, up));
  check("after a night that Lumina was off it is made later, once it has been up for a while", C.copyDue(at(3, 0, 8).getTime(), at(1, 0), tz, up) && !C.copyDue(at(3, 0, 8).getTime(), at(1, 0), tz, 60_000));
  check("a new installation gets its first one soon", C.copyDue(null, at(15), tz, up));
}
// ---- what is wrong with Lumina itself ------------------------------------------------------------------------------
{
  const base = { disk: { free: 50e9, total: 100e9 }, copies: { settings: { enabled: true, keep: 14 }, last: Date.now(), error: null }, certificate: null };
  const keys = (o) => C.selfConditions({ ...base, ...o }).map((c) => `${c.key}:${c.severity}`).join();
  check("nothing to say while all is well", keys({}) === "");
  check("a disk that fills up: first a warning, then critical", keys({ disk: { free: 0.7e9, total: 8e9 } }) === "self-disk:warning" && keys({ disk: { free: 0.2e9, total: 8e9 } }) === "self-disk:critical");
  check("a large disk with plenty left is fine, whatever the percentage", keys({ disk: { free: 90e9, total: 2000e9 } }) === "", keys({ disk: { free: 90e9, total: 2000e9 } }));
  check("one failed night is not a problem, two are", keys({ copies: { ...base.copies, error: "no space", last: Date.now() - 20 * 3600_000 } }) === "" && keys({ copies: { ...base.copies, error: "no space", last: Date.now() - 50 * 3600_000 } }) === "self-copy:warning");
  check("its own certificate", keys({ certificate: { validTo: Date.now() + 10 * 86400_000 } }) === "self-certificate:warning" && keys({ certificate: { validTo: Date.now() - 1000 } }) === "self-certificate:critical" && keys({ certificate: { validTo: Date.now() + 60 * 86400_000 } }) === "");
}
// ---- versions ------------------------------------------------------------------------------------------------------
{
  check("versions are compared as numbers", C.newer("1.34.0", "1.9.9") && C.newer("2.0.0", "1.99.99") && !C.newer("1.34.0", "1.34.0") && !C.newer("1.33.9", "1.34.0"));
  const news = C.newsSince("# Changelog\n\n## 1.36.0 — 2026-12-30\n**A**\n- one\n\n## 1.35.0 — 2026-12-28\n- two\n\n## 1.34.0 — 2026-12-23\n- three\n", "1.34.0");
  check("and only what is newer is shown from the changelog", news.length === 2 && news[0].version === "1.36.0" && news[0].date === "2026-12-30" && news[0].lines.join("|") === "**A**|- one" && news[1].lines.join() === "- two", JSON.stringify(news));
}

// ---- through the server --------------------------------------------------------------------------------------------
const asked = [];
let beats = 200, latest = "99.1.0";
const web = http.createServer((q, s) => {
  asked.push({ url: q.url, headers: q.headers });
  if (q.url === "/u/package.json") return s.end(JSON.stringify({ version: latest }));
  if (q.url === "/u/CHANGELOG.md") return s.end("# Changelog\n\n## 99.1.0 — 2027-01-01\n- **new** things\n\n## 0.0.1 — 2020-01-01\n- old\n");
  s.statusCode = beats; s.end("ok");
});
await new Promise((r) => web.listen(0, "127.0.0.1", r));
const web0 = `http://127.0.0.1:${web.address().port}`;
const pve = await fakePve({ guests: [{ vmid: 101, name: "web", status: "running" }] });
const PORT = 3994, PW = "correct horse battery", base = `http://127.0.0.1:${PORT}`;
const start = async () => {
  const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: dir, LUMINA_TLS: "off", LOG_LEVEL: "error", LUMINA_STARTUP_GRACE_SECONDS: "0", LUMINA_RESTART: "1", LUMINA_UPDATE_URL: `${web0}/u` }, stdio: ["ignore", "ignore", "inherit"] });
  await until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } });
  return child;
};
const stop = async (c) => { c.kill("SIGTERM"); await new Promise((r) => c.on("exit", r)); };
const jar = () => ({ cookie: "" });
const api = async (j, method, path, body) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(j.cookie ? { cookie: j.cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get("set-cookie"); if (sc && !sc.startsWith("lumina_session=;")) j.cookie = sc.split(";")[0];
  const text = await res.text(); let d = text; try { d = JSON.parse(text); } catch { /* text */ } return { status: res.status, data: d };
};
let child = await start();
try {
  const boss = jar(), op = jar();
  await api(boss, "POST", "/api/auth/setup", { username: "boss", password: PW, setupCode: readFileSync(join(dir, "setup-code"), "utf8").trim() });
  await api(boss, "POST", "/api/users", { username: "helper", password: PW, role: "operator" });
  await api(op, "POST", "/api/auth/login", { username: "helper", password: PW });
  await api(boss, "POST", "/api/instances", { moduleId: "proxmox", instanceId: "Rack", config: pve.config(), pollIntervalSec: 5 });
  await until(async () => (await api(boss, "GET", "/api/server/care")).data.devices[0]?.tookMs !== null);
  let c = (await api(boss, "GET", "/api/server/care")).data;
  const version = JSON.parse(readFileSync(ROOT + "/package.json", "utf8")).version;
  check("it says which version runs, also without npm", c.version === version && (await api(boss, "GET", "/api/server")).data.version === version, c.version);
  check("and how it is doing", c.memoryBytes > 20e6 && c.dbBytes > 10_000 && c.disk.total > c.disk.free && c.devices[0].instanceId === "Rack" && c.devices[0].tookMs < 5000 && c.devices[0].readings > 3, JSON.stringify({ ...c, copies: undefined, update: undefined }));
  check("only admins see or change this", (await api(op, "GET", "/api/server/care")).status === 403 && (await api(jar(), "GET", "/api/server/care")).status === 401 && (await api(op, "POST", "/api/server/copies")).status === 403 && (await api(op, "PUT", "/api/server/care", { updateCheck: true })).status === 403);

  // copies
  const db = new D(join(dir, "lumina.db"));
  db.prepare("INSERT OR IGNORE INTO series (instance_id, key) VALUES ('Rack', 'cpu:pve')").run();
  const id = db.prepare("SELECT id FROM series WHERE instance_id = 'Rack' AND key = 'cpu:pve'").get().id;
  const t0 = Math.floor(Date.now() / 60000) * 60 - 3600;
  for (let i = 0; i < 50; i++) db.prepare("INSERT OR REPLACE INTO samples VALUES (?, ?, ?)").run(id, t0 + i * 60, i);
  db.close();
  let r = await api(boss, "POST", "/api/server/copies");
  c = (await api(boss, "GET", "/api/server/care")).data;
  check("a copy can be made at once", r.status === 200 && c.copies.list.length === 1 && c.copies.list[0].name === r.data.name && c.copies.list[0].bytes > 1000, JSON.stringify(c.copies));
  const file = join(dir, "backups", "nightly", r.data.name);
  check("readable by Lumina only, and nothing half-made is left behind", (statSync(file).mode & 0o777) === 0o600 && readdirSync(join(dir, "backups", "nightly")).length === 1);
  check("names from outside the folder are refused", (await api(boss, "POST", `/api/server/copies/${encodeURIComponent("../../lumina.db")}/restore`)).status === 404 && (await api(boss, "POST", "/api/server/copies/lumina-2020-01-01T000000Z.db.gz/restore")).status === 404);
  for (let i = 1; i <= 16; i++) writeFileSync(join(dir, "backups", "nightly", `lumina-2026-01-${String(i).padStart(2, "0")}T030000Z.db.gz`), "x");
  await api(boss, "PUT", "/api/server/care", { copies: { enabled: true, keep: 5 } });
  await sleep(1100); r = await api(boss, "POST", "/api/server/copies");
  c = (await api(boss, "GET", "/api/server/care")).data;
  check("only the newest ones are kept", c.copies.list.length === 5 && c.copies.list[0].name === r.data.name && c.copies.list[4].name.startsWith("lumina-2026-01-14"), c.copies.list.map((x) => x.name.slice(7, 24)).join());

  // something goes wrong, and back
  await api(boss, "DELETE", "/api/instances/Rack");
  await api(boss, "PUT", "/api/settings", { sessionIdleMinutes: 480, alertConfirmPolls: 2, metricsRetentionDays: 31, publicView: false, siteName: "Oops" });
  check("(the device is gone, and its history with it)", (await api(boss, "GET", "/api/instances")).data.length === 0);
  // its history is in the database of now only when the device is; so the way back is tried with one that is still there
  r = await api(boss, "POST", `/api/server/copies/${c.copies.list[0].name}/restore`);
  check("going back to a copy is prepared", r.data?.restartRequired === true, JSON.stringify(r.data));
  await stop(child); child = await start();
  const back = jar();
  check("after the restart the accounts are there as they were", (await api(back, "POST", "/api/auth/login", { username: "boss", password: PW })).status === 200);
  const inst = (await api(back, "GET", "/api/instances")).data;
  check("and so are the device and the settings", inst.length === 1 && inst[0].instanceId === "Rack" && (await api(back, "GET", "/api/settings")).data.siteName === "", JSON.stringify(inst.map((i) => i.instanceId)));
  check("its password still works, because the key is the same", await until(async () => (await api(back, "GET", "/api/instances")).data[0]?.data?.guests?.length === 1));
  check("the database that was in use is kept", readdirSync(join(dir, "backups")).some((f) => f.startsWith("before-restore-")));

  // the same with a device that stayed: its charts go on
  const live = new D(join(dir, "lumina.db"));
  live.prepare("INSERT OR IGNORE INTO series (instance_id, key) VALUES ('Rack', 'cpu:pve')").run();
  const id2 = live.prepare("SELECT id FROM series WHERE instance_id = 'Rack' AND key = 'cpu:pve'").get().id;
  for (let i = 0; i < 50; i++) live.prepare("INSERT OR REPLACE INTO samples VALUES (?, ?, ?)").run(id2, t0 + i * 60, i);
  // and a reading from ten days ago without a row per day, as after the move from an older version
  live.prepare("INSERT OR REPLACE INTO samples VALUES (?, ?, ?)").run(id2, t0 - 10 * 86400, 42);
  live.prepare("DELETE FROM settings WHERE key = 'daysComplete'").run();
  live.close();
  await sleep(1100); r = await api(back, "POST", "/api/server/copies");
  await api(back, "POST", `/api/server/copies/${r.data.name}/restore`);
  await stop(child); child = await start();
  await api(back, "POST", "/api/auth/login", { username: "boss", password: PW });
  const pts = (await api(back, "GET", "/api/instances/Rack/metrics?keys=cpu:pve&range=6h")).data.series["cpu:pve"];
  check("the charts keep their history when a copy is put back", pts.length >= 9 && pts[0][2] === 0, JSON.stringify(pts.slice(0, 2)));

  const year = (await api(back, "GET", "/api/instances/Rack/metrics?keys=cpu:pve&range=90d")).data.series["cpu:pve"];
  check("days that were never summed up are in the year view after the next start", year.some((p) => p[1] === 42), JSON.stringify(year));

  // sign of life
  r = await api(back, "PUT", "/api/server/care", { heartbeat: `${web0}/api/push/secret-key?status=up` });
  c = (await api(back, "GET", "/api/server/care")).data;
  check("the sign of life is tried when it is saved", r.data.heartbeat.at > 0 && r.data.heartbeat.error === null && asked.some((a) => a.url === "/api/push/secret-key?status=up"));
  check("its key is not shown again, nor written to the audit log", c.heartbeat.host === new URL(web0).host && !JSON.stringify(c).includes("secret-key") && !JSON.stringify((await api(back, "GET", "/api/audit")).data).includes("secret-key"));
  beats = 404;
  r = await api(back, "PUT", "/api/server/care", { heartbeat: `${web0}/api/push/wrong` });
  check("an address that refuses it is told apart", /HTTP 404/.test(r.data.heartbeat.error));
  await api(back, "PUT", "/api/server/care", { heartbeat: null });
  check("and it can be switched off", (await api(back, "GET", "/api/server/care")).data.heartbeat.host === null);
  check("only web addresses are taken", (await api(back, "PUT", "/api/server/care", { heartbeat: "file:///etc/passwd" })).status === 400);

  // a newer version
  check("nobody is asked about new versions unless it was switched on", !asked.some((a) => a.url.startsWith("/u/")) && (await api(back, "GET", "/api/server/update")).data.latest === null);
  r = await api(back, "PUT", "/api/server/care", { updateCheck: true });
  check("switched on, it finds the newer version and what is new in it", r.data.update.latest === "99.1.0" && r.data.update.news.length === 1 && r.data.update.news[0].lines[0] === "- **new** things", JSON.stringify(r.data.update));
  const sent = asked.filter((a) => a.url.startsWith("/u/")).map((a) => JSON.stringify(a.headers)).join();
  check("the question says nothing about this installation", !/boss|Rack|cookie|1\.\d+\.\d+/.test(sent), sent.slice(0, 200));
  latest = "0.0.2"; await api(back, "PUT", "/api/server/care", { updateCheck: true });
  check("an older version there is no news", (await api(back, "GET", "/api/server/update")).data.latest === null);

  // Prometheus
  await until(async () => /lumina_device_up\{device="Rack",module="proxmox"\} 1/.test((await api(back, "GET", "/api/metrics")).data));
  const text = (await api(back, "GET", "/api/metrics")).data;
  check("Prometheus gets every reading by device and name", /lumina_device_up\{device="Rack",module="proxmox"\} 1/.test(text) && /lumina_reading\{device="Rack",module="proxmox",reading="cpu:pve"\} [\d.]+/.test(text) && /lumina_poll_seconds\{/.test(text) && /lumina_alerts\{severity="critical"\} \d/.test(text), text.split("\n").slice(0, 6).join(" | "));
  check("every line is well formed", text.trim().split("\n").every((l) => l.startsWith("# ") || /^[a-z_]+(\{([a-z]+="([^"\\]|\\.)*",?)+\})? -?[\d.e+-]+$/.test(l)), text.split("\n").find((l) => l && !l.startsWith("# ") && !/^[a-z_]+(\{([a-z]+="([^"\\]|\\.)*",?)+\})? -?[\d.e+-]+$/.test(l)) ?? "");
  const token = (await api(back, "POST", "/api/tokens", { name: "grafana" })).data.token;
  await api(back, "PUT", "/api/settings", { sessionIdleMinutes: 480, alertConfirmPolls: 2, metricsRetentionDays: 31, publicView: false });
  check("with public viewing off it needs an access token", (await api(jar(), "GET", "/api/metrics")).status === 401 && (await fetch(`${base}/api/metrics`, { headers: { authorization: `Bearer ${token}` } })).status === 200);

  // the long ranges
  r = await api(back, "GET", "/api/instances/Rack/metrics?keys=cpu:pve&range=1y");
  check("a year is one point per day, today included", r.status === 200 && r.data.series["cpu:pve"].length >= 1, JSON.stringify(r.data).slice(0, 160));
} finally {
  await stop(child).catch(() => undefined);
  pve.close(); web.close(); web.closeAllConnections?.();
}
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
