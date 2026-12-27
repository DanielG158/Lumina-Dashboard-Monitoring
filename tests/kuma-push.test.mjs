import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
const { parseKumaMetrics, applyHeartbeats, statusPageSlug } = await import(ROOT + "/packages/modules/uptime-kuma/dist/index.js");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };

const metrics = [
  'monitor_status{monitor_name="Disk SMART",monitor_type="push",monitor_url="null",monitor_hostname="null",monitor_port="null"} 1',
  'monitor_response_time{monitor_name="Disk SMART",monitor_type="push",monitor_url="null",monitor_hostname="null",monitor_port="null"} 38',
  'monitor_status{monitor_name="Web",monitor_type="http",monitor_url="https://x.test",monitor_hostname="null",monitor_port="null"} 1',
].join("\n");
const mons = parseKumaMetrics(metrics);
check("push monitor is listed with its type", mons.find((m) => m.name === "Disk SMART")?.type === "push");
check("pushed ping shows as the response value", mons.find((m) => m.name === "Disk SMART")?.responseMs === 38);

const page = { publicGroupList: [{ monitorList: [{ id: 7, name: "Disk SMART" }] }] };
const beats = { heartbeatList: { 7: [{ status: 1, time: "2026-10-13 03:00:00", msg: "old 30C" }, { status: 1, time: "2026-10-13 03:05:00", msg: "sda 38.5 C, sdb 41 C", ping: 38 }] } };
applyHeartbeats(mons, page, beats);
const d = mons.find((m) => m.name === "Disk SMART");
check("latest message is shown", d.message === "sda 38.5 C, sdb 41 C", d.message);
check("first number in the message becomes a chartable value", d.value === 38.5, String(d.value));
check("time of the push is read as UTC", d.lastBeat === Date.UTC(2026, 9, 13, 3, 5, 0), String(d.lastBeat));
check("monitors not on the status page are left alone", mons.find((m) => m.name === "Web").message === null);
check("decimal comma is understood", (() => { const m = parseKumaMetrics(metrics); applyHeartbeats(m, page, { heartbeatList: { 7: [{ time: "2026-10-13 03:00:00", msg: "temp 38,5" }] } }); return m[0].value === 38.5; })());
check("a push with no message gives no value", (() => { const m = parseKumaMetrics(metrics); applyHeartbeats(m, page, { heartbeatList: { 7: [{ time: "2026-10-13 03:00:00", msg: "" }] } }); return m[0].message === null && m[0].value === null; })());
check("status page name accepts a slug or a full link", statusPageSlug("home") === "home" && statusPageSlug("https://kuma.local:3001/status/home?x=1") === "home" && statusPageSlug("/status/home/") === "home");
check("odd status page names are refused", statusPageSlug("a b/../c") === null && statusPageSlug("") === null);

// End to end against a fake Uptime Kuma
const http = await import("node:http");
const srv = http.createServer((req, res) => {
  const body = req.url === "/metrics" ? metrics : req.url === "/api/status-page/home" ? JSON.stringify(page) : req.url === "/api/status-page/heartbeat/home" ? JSON.stringify(beats) : null;
  if (body === null) { res.writeHead(404); res.end("no"); return; }
  res.end(body);
}).listen(0, "127.0.0.1");
await new Promise((r) => srv.once("listening", r));
const url = `http://127.0.0.1:${srv.address().port}`;
const mod = (await import(ROOT + "/packages/modules/uptime-kuma/dist/index.js")).default;
const run = async (statusPage) => { const inst = await mod.create({ url, apiKey: "k", verifyTls: false, statusPage }, { log: console }); return inst.poll(); };
let r = await run("home");
check("poll with a status page returns the message", r.monitors.find((m) => m.name === "Disk SMART").message === "sda 38.5 C, sdb 41 C" && r.statusPage?.ok === true);
{ const inst = await mod.create({ url, apiKey: "k", verifyTls: false, statusPage: "home" }, { log: console }); const m = inst.metrics(await inst.poll());
  check("the value is recorded as a chartable metric", m["push:Disk SMART"] === 38.5, JSON.stringify(m)); }
// What Uptime Kuma really gives (1.22, 1.23 and 2.0): a status page hides the message, and while a push monitor is down, entries of its
// own ("No heartbeat", without a number) stand between the reports of the script.
const line = (status, ping) => [`monitor_status{monitor_name="Disk SMART",monitor_type="push",monitor_url="null",monitor_hostname="null",monitor_port="null"} ${status}`, `monitor_response_time{monitor_name="Disk SMART",monitor_type="push",monitor_url="null",monitor_hostname="null",monitor_port="null"} ${ping}`].join("\n");
const keep = () => { const kept = new Map(); return { get: (k) => (kept.has(k) ? JSON.parse(kept.get(k)) : null), set: (k, v) => kept.set(k, JSON.stringify(v)) }; };
let now = line(1, 45), pageBeats = null;
const live = http.createServer((req, res) => {
  const body = req.url === "/metrics" ? now : req.url === "/api/status-page/home" ? JSON.stringify(page) : req.url === "/api/status-page/heartbeat/home" ? JSON.stringify({ heartbeatList: { 7: pageBeats } }) : null;
  res.writeHead(body === null ? 404 : 200); res.end(body ?? "no");
}).listen(0, "127.0.0.1");
await new Promise((r2) => live.once("listening", r2));
const memory = keep(), open = (statusPage, m = memory) => mod.create({ url: `http://127.0.0.1:${live.address().port}`, apiKey: "k", verifyTls: false, statusPage }, { log: console, memory: m });
const look = async (i) => { const data = await i.poll(); return { data, m: data.monitors[0], a: i.alerts(data)[0], n: i.metrics(data)["push:Disk SMART"] }; };
let k = await open(), s = await look(k);
check("the number a push sends is charted without a status page", s.n === 45 && !s.a, JSON.stringify([s.n, s.a]));
now = line(0, 54); s = await look(k);
check("a script that reports a problem itself: the alert says so, with its number", s.a?.title === "Disk SMART reports a problem" && /reported this itself and sent the number 54/.test(s.a.detail) && s.n === 54, JSON.stringify(s.a));
now = line(0, -1); s = await look(k);
check("Kuma's own entry in between does not change that", s.a?.title === "Disk SMART reports a problem" && /54/.test(s.a.detail) && s.m.sent?.number === 54, JSON.stringify(s.a));
check("what was not sent just now is not drawn as if it were", s.n === undefined, String(s.n));
k = await open(); s = await look(k);
check("also after a restart of Lumina", s.a?.title === "Disk SMART reports a problem" && /54/.test(s.a.detail), JSON.stringify(s.a));
now = line(1, 49); s = await look(k); now = line(0, -1); s = await look(k);
check("fine again, and then nothing more: that is another story, and the old number is not told again", s.a?.title === "Disk SMART is down" && !/54|49/.test(s.a.detail) && /Nothing came from its script in time, or/.test(s.a.detail), JSON.stringify(s.a));
now = line(2, 51); s = await look(k); now = line(0, -1); s = await look(k);
check("a problem that Kuma first tries again (pending) counts as reported", s.a?.title === "Disk SMART reports a problem" && /51/.test(s.a.detail), JSON.stringify(s.a));
now = line(1, 49); await k.poll();
// with a status page: the times and numbers of the last entries, no messages
const beat = (status, min, ping) => ({ status, time: `2026-12-27 ${String(23 + Math.floor(min / 60) - 24 * (min >= 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}:00`, msg: "", ping });
now = line(0, -1); pageBeats = [beat(1, 5, 49), beat(1, 10, 50), beat(0, 15, null), beat(0, 20, null)];
const quiet = await open("home", keep()); s = await look(quiet);
check("a status page shows that the reports stopped, and when the last one came", s.a?.detail === "Its script has stopped reporting" && s.m.lastBeat === Date.UTC(2026, 11, 27, 23, 10, 0), JSON.stringify([s.a, s.m]));
pageBeats = [beat(1, 10, 50), beat(0, 15, 52), beat(0, 16, null), beat(0, 20, 53), beat(0, 21, null)];
s = await look(await open("home", keep()));
check("or that the script reported the problem itself, also when Lumina looks between two reports", s.a?.title === "Disk SMART reports a problem" && /53/.test(s.a.detail) && s.m.lastBeat === Date.UTC(2026, 11, 27, 23, 20, 0), JSON.stringify([s.a, s.m]));
check("other monitors keep their own words", (() => { const a = k.alerts({ monitors: [{ name: "Shop", type: "http", target: "https://shop.example", status: "down", responseMs: null, certDays: null }] })[0]; return a.title === "Shop is down" && a.detail === "https://shop.example" && a.same?.ids[0] === "web:shop.example"; })());
live.close();

r = await run("missing");
check("a wrong status page name is reported without breaking the card", r.statusPage?.ok === false && /missing/.test(r.statusPage.error) && r.monitors.length === 2, r.statusPage?.error);
r = await run(undefined);
check("without a status page everything still works", r.statusPage === null && r.monitors.length === 2);
srv.close();
process.exit(ok ? 0 : 1);
