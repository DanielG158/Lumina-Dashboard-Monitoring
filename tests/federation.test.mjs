// Two real Lumina servers: "office" (has a fake UPS on battery, public viewing off) and "home" (watches the office through an access token).
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import net from "node:net";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const until = async (fn, ms = 40000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(400); } return false; };

const nis = net.createServer((s) => s.on("data", () => {
  for (const l of ["MODEL    : Fake UPS\n", "UPSNAME  : office-ups\n", "STATUS   : ONLINE ONBATT\n", "TONBATT  : 120 Seconds\n", "LOADPCT  : 020.0 Percent\n", "BCHARGE  : 71.0 Percent\n", "TIMELEFT : 30.0 Minutes\n", "NOMPOWER : 700 Watts\n"]) {
    const b = Buffer.from(l); const h = Buffer.alloc(2); h.writeUInt16BE(b.length); s.write(Buffer.concat([h, b]));
  }
  s.end(Buffer.alloc(2));
}));
await new Promise((r) => nis.listen(0, "127.0.0.1", r));

function start(port) {
  const dir = mkdtempSync(join(tmpdir(), "lumina-fed-"));
  const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(port), LUMINA_DB: join(dir, "t.db"), LUMINA_UI_DIR: join(dir, "none"), LOG_LEVEL: "error" }, stdio: ["ignore", "ignore", "inherit"] });
  const base = `http://127.0.0.1:${port}`;
  const jar = { cookie: "" };
  const api = async (method, path, { body, headers = {}, j = jar } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(j.cookie ? { cookie: j.cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.get("set-cookie");
    if (sc && j) j.cookie = sc.split(";")[0].endsWith("=") ? "" : sc.split(";")[0];
    let data = null; try { data = await res.json(); } catch { /* empty */ }
    return { status: res.status, data };
  };
  return { child, dir, base, api };
}
const office = start(3991), home = start(3992);
for (const s of [office, home]) {
  await until(async () => { try { return (await fetch(`${s.base}/health`)).ok; } catch { return false; } }, 15000);
  const code = readFileSync(join(s.dir, "setup-code"), "utf8").trim();
  await s.api("POST", "/api/auth/setup", { body: { username: "boss", password: "correct horse battery", setupCode: code } });
}
check("both servers are up with an admin", (await office.api("GET", "/api/users")).status === 200 && (await home.api("GET", "/api/users")).status === 200);

await office.api("POST", "/api/instances", { body: { moduleId: "apcupsd", instanceId: "Office-UPS", config: { host: "127.0.0.1", port: nis.address().port }, pollIntervalSec: 2 } });
await office.api("PUT", "/api/settings", { body: { sessionIdleMinutes: 480, alertConfirmPolls: 1, metricsRetentionDays: 14, publicView: false } });
check("the office has public viewing off", (await office.api("GET", "/api/instances", { j: { cookie: "" } })).status === 401);
await until(async () => (await office.api("GET", "/api/alerts")).data.active.some((a) => a.key === "on-battery"));

// home -> office without a token
let r = await home.api("POST", "/api/instances", { body: { moduleId: "lumina", instanceId: "Office", config: { url: office.base, label: "Office" }, pollIntervalSec: 10 } });
check("home adds the office as 'Another Lumina'", r.status === 201, JSON.stringify(r.data));
const homeInst = async () => (await home.api("GET", "/api/instances")).data.find((i) => i.instanceId === "Office");
check("without a token the office refuses and home says so", await until(async () => { const i = await homeInst(); return i.status === "disconnected" && /refused access|token/i.test(i.error ?? ""); }), (await homeInst()).error);

// token handling on the office
r = await office.api("POST", "/api/tokens", { body: { name: "Home Lumina" } });
const token = r.data?.token;
check("admin creates a token that is shown once", r.status === 200 && /^lum_[A-Za-z0-9_-]{30,}$/.test(token ?? ""));
check("the list never contains the token itself", JSON.stringify((await office.api("GET", "/api/tokens")).data).includes(token) === false);
const bearer = { Authorization: `Bearer ${token}` };
const none = { cookie: "" };
check("a token can read instances and alerts", (await office.api("GET", "/api/instances", { headers: bearer, j: none })).status === 200 && (await office.api("GET", "/api/alerts", { headers: bearer, j: none })).status === 200);
check("a token cannot read users, the audit log or tokens", (await Promise.all(["/api/users", "/api/audit", "/api/tokens", "/api/settings"].map((p) => office.api("GET", p, { headers: bearer, j: none })))).every((x) => x.status === 401));
check("a token cannot change anything", (await office.api("POST", "/api/instances", { headers: bearer, j: none, body: { moduleId: "apcupsd", instanceId: "x", config: {} } })).status === 401 && (await office.api("POST", "/api/instances/Office-UPS/refresh", { headers: bearer, j: none })).status === 401);
check("a made-up token is refused", (await office.api("GET", "/api/instances", { headers: { Authorization: "Bearer lum_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }, j: none })).status === 401);
check("anonymous visitors still cannot read it", (await office.api("GET", "/api/instances", { j: none })).status === 401);

// home uses the token
await home.api("PUT", "/api/instances/Office", { body: { config: { url: office.base, label: "Office", token } } });
check("with the token home connects and lists the office's devices", await until(async () => { const i = await homeInst(); return i.status === "connected" && i.data?.devices?.some((d) => d.name === "Office-UPS" && /ON BATTERY/.test(d.line)); }), JSON.stringify((await homeInst()).data?.devices));
check("the office's alert appears on home with the office's name", await until(async () => (await home.api("GET", "/api/alerts")).data.active.some((a) => a.instanceId === "Office" && /^Office · Office-UPS: Power cut: the UPS is running on battery/.test(a.title) && a.severity === "critical")), JSON.stringify((await home.api("GET", "/api/alerts")).data.active.map((a) => a.title)));
check("the token's last use is recorded", (await office.api("GET", "/api/tokens")).data[0].lastUsed !== null);

// a token with full detail: the other Lumina can show each device like its own
await office.api("POST", "/api/instances", { body: { moduleId: "netcheck", instanceId: "Checks", config: { targets: "Local | tcp | 127.0.0.1:1" }, pollIntervalSec: 10 } });
r = await office.api("POST", "/api/tokens", { body: { name: "Home detail", detail: true } });
const detailToken = r.data?.token;
check("a token can be made with full detail, and the list says so", r.status === 200 && r.data.detail === true && (await office.api("GET", "/api/tokens")).data.some((t) => t.name === "Home detail" && t.detail === true) && (await office.api("GET", "/api/tokens")).data.find((t) => t.name === "Home Lumina").detail === false);
const bearer2 = { Authorization: `Bearer ${detailToken}` };
check("token-info tells which kind of token it is, and needs a token", (await office.api("GET", "/api/token-info", { headers: bearer2, j: none })).data?.detail === true && (await office.api("GET", "/api/token-info", { headers: bearer, j: none })).data?.detail === false && (await office.api("GET", "/api/token-info", { j: none })).status === 401);
await until(async () => (await office.api("GET", "/api/instances", { headers: bearer2, j: none })).data.find((i) => i.instanceId === "Checks")?.data);
const targetOf = async (h) => (await office.api("GET", "/api/instances", { headers: h, j: none })).data.find((i) => i.instanceId === "Checks")?.data?.targets?.[0]?.target;
check("the full-detail token sees addresses; the normal token still does not", (await targetOf(bearer2)) === "127.0.0.1:1" && (await targetOf(bearer)) === "", `${await targetOf(bearer2)} | ${await targetOf(bearer)}`);
check("a full-detail token is still read-only and cannot read users or settings", (await Promise.all(["/api/users", "/api/audit", "/api/tokens", "/api/settings"].map((p) => office.api("GET", p, { headers: bearer2, j: none })))).every((x) => x.status === 401) && (await office.api("POST", "/api/instances/Checks/refresh", { headers: bearer2, j: none })).status === 401);

r = await home.api("POST", "/api/instances", { body: { moduleId: "lumina", instanceId: "Office detail", config: { url: office.base, label: "Office", token: detailToken }, pollIntervalSec: 10 } });
const detailInst = async () => (await home.api("GET", "/api/instances")).data.find((i) => i.instanceId === "Office detail");
check("home, with that token, receives every device of the office as it is", await until(async () => { const i = await detailInst(); const ck = i.data?.remote?.find((x) => x.instanceId === "Checks"); return i.data?.detailed === true && ck?.data?.targets?.[0]?.target === "127.0.0.1:1" && i.data.remote.some((x) => x.instanceId === "Office-UPS" && x.moduleId === "apcupsd" && x.data); }), JSON.stringify((await detailInst()).data?.remote?.map((x) => x.instanceId)));
const light = (await home.api("GET", "/api/instances")).data.find((i) => i.instanceId === "Office");
check("with the normal token home gets only the summary", light.data?.detailed === false && light.data?.remote === undefined);
await home.api("PUT", "/api/settings", { body: { sessionIdleMinutes: 480, alertConfirmPolls: 1, metricsRetentionDays: 14, publicView: true } });
const seen = (await home.api("GET", "/api/instances", { j: none })).data?.find((i) => i.instanceId === "Office detail");
check("home's own anonymous viewers do not get the office's detail", seen && seen.data?.remote === undefined && seen.data?.detailed === false, JSON.stringify(Object.keys(seen?.data ?? {})));
check("but they are told that there is more to see after signing in, and why a device is silent stays inside", seen?.data?.more === true && !seen.data.devices.some((x) => /Unreachable \(/.test(x.line)));

// ===== history: kept on the office, drawn at home =====
{
  const { createRequire } = await import("node:module");
  const db = new (createRequire(ROOT + "/packages/core/package.json")("better-sqlite3"))(join(office.dir, "t.db"));
  db.prepare("INSERT OR IGNORE INTO series (instance_id, key) VALUES ('Office-UPS', 'load')").run();
  const sid = db.prepare("SELECT id FROM series WHERE instance_id = 'Office-UPS' AND key = 'load'").get().id, t = Math.floor(Date.now() / 60_000) * 60;
  for (let i = 3; i <= 20; i++) db.prepare("INSERT OR REPLACE INTO samples VALUES (?, ?, ?)").run(sid, t - i * 60, 20 + i);
  db.close();
  const at = (device, rest, who = {}) => home.api("GET", `/api/instances/${encodeURIComponent("Office detail")}/devices/${encodeURIComponent(device)}/${rest}`, who);
  const keys = await at("Office-UPS", "metric-keys"), there = (await office.api("GET", "/api/instances/Office-UPS/metrics?range=1h&keys=load")).data.series.load;
  check("home lists what the office keeps of a device", keys.status === 200 && keys.data.includes("load"), JSON.stringify(keys.data));
  const h = await at("Office-UPS", "metrics?range=1h&keys=load");
  check("and gets the same figures the office has", h.status === 200 && h.data.series.load.length >= 18 && JSON.stringify(h.data.series.load.slice(0, 15)) === JSON.stringify(there.slice(0, 15)), JSON.stringify(h.data).slice(0, 200));
  check("only devices that are shown there can be asked for", (await at("Office", "metric-keys")).status === 404 && (await at("Checks/../../users", "metric-keys")).status === 404 && (await at("nothing", "metrics?range=1h&keys=load")).status === 404);
  check("a wrong range or no keys is an error here, not over there", (await at("Office-UPS", "metrics?range=5y&keys=load")).status === 400 && (await at("Office-UPS", "metrics?range=toString&keys=load")).status === 400 && (await at("Office-UPS", "metrics?range=1h")).status === 400);
  check("visitors get no history of devices they are not shown", (await at("Office-UPS", "metric-keys", { j: none })).status === 404);
  check("a device of this Lumina has no devices behind it", (await home.api("GET", "/api/instances/Office/devices/Office-UPS/metric-keys")).status === 404);

  // an admin of this Lumina may show the devices to visitors as well: cleaned like the devices of this one
  await home.api("PUT", "/api/instances/Office%20detail", { body: { config: { url: office.base, label: "Office", token: detailToken, visitors: true } } });
  const open = async () => (await home.api("GET", "/api/instances", { j: none })).data?.find((i) => i.instanceId === "Office detail");
  check("switched on, visitors see each device", await until(async () => (await open())?.data?.remote?.some((x) => x.instanceId === "Checks" && x.data)), JSON.stringify((await open())?.data).slice(0, 300));
  const o = await open(), all = JSON.stringify(o);
  check("without addresses", o.data.detailed === true && o.data.more === false && o.data.remote.find((x) => x.instanceId === "Checks").data.targets[0].target === "" && !all.includes("127.0.0.1"), all.slice(0, 300));
  check("with the history", (await at("Office-UPS", "metrics?range=1h&keys=load", { j: none })).data?.series?.load?.length >= 18);
  check("signed-in people still see everything", (await detailInst()).data.remote.find((x) => x.instanceId === "Checks").data.targets[0].target === "127.0.0.1:1");
}
{
  const { redactState, FOR_VISITORS } = await import(ROOT + "/packages/core/dist/redact.js"), { readdirSync, readFileSync: read } = await import("node:fs");
  const known = readdirSync(ROOT + "/packages/modules").filter((m) => { try { return read(`${ROOT}/packages/modules/${m}/src/index.ts`).length > 0; } catch { return false; } }).map((m) => /defineModule[^]*?\n {2}id: "([a-z0-9-]+)"/.exec(read(`${ROOT}/packages/modules/${m}/src/index.ts`, "utf8"))?.[1]).filter((x) => x && x !== "lumina").sort();
  check("every kind of device has been looked at for visitors", JSON.stringify(known) === JSON.stringify([...FOR_VISITORS].sort()), JSON.stringify([known, [...FOR_VISITORS]]));
  const far = (visitors) => redactState({ instanceId: "O", moduleId: "lumina", error: null, data: { visitors, detailed: true, alerts: [], devices: [{ name: "A", line: "Unreachable (connect ECONNREFUSED 10.9.8.7:443)" }], remote: [{ instanceId: "A", moduleId: "ilo4", error: "connect ECONNREFUSED 10.9.8.7:443", data: { serial: "SECRET1", logs: { iml: ["SECRET2"] }, storage: null } }, { instanceId: "B", moduleId: "from-the-future", error: null, data: { password: "SECRET3" } }] } }).data;
  check("a kind of device this version does not know shows visitors nothing", far(true).remote[1].data === null && !/SECRET|10\.9\.8\.7/.test(JSON.stringify(far(true))) && far(true).remote[0].error === "unreachable", JSON.stringify(far(true)));
  check("and nothing at all is shown without the choice", far(false).remote === undefined && far(false).detailed === false && !/SECRET|10\.9\.8\.7/.test(JSON.stringify(far(false))));
  const { cleanSeries, sharedAnswers } = await import(ROOT + "/packages/modules/lumina-remote/dist/index.js");
  check("only rows of figures come through", JSON.stringify(cleanSeries({ a: [[1, 2, 3, 4], ["x", 1, 1, 1], null, [1, 2]], b: "<b>", c: [[5, 6, 7, 8, 9]] }, ["a", "b", "d"])) === '{"a":[[1,2,3,4]],"b":[],"d":[]}');
  let asked = 0; const share = sharedAnswers(async (p) => { asked++; if (p === "/bad") throw new Error("no"); return p; }, 60_000, 3);
  await Promise.all([share("/a"), share("/a"), share("/a")]); await share("/a"); const once = asked;
  await share("/bad").catch(() => {}); await share("/bad").catch(() => {}); const twice = asked - once;
  for (const p of ["/b", "/c", "/d", "/e"]) await share(p); await share("/a");
  check("several pages asking the same are one question; a failed one is asked again; the store stays small", once === 1 && twice === 2 && asked === once + twice + 5, `${once} ${twice} ${asked}`);
}

const { detail } = await import(ROOT + "/packages/modules/lumina-remote/dist/index.js");
check("detail() leaves out other Luminas (no echo loops)", detail([{ instanceId: "A", moduleId: "apcupsd", status: "connected", data: {} }, { instanceId: "B", moduleId: "lumina", status: "connected", data: {} }]).map((x) => x.instanceId).join() === "A");

// revoke
const id = (await office.api("GET", "/api/tokens")).data[0].id;
check("revoking works", (await office.api("DELETE", `/api/tokens/${id}`)).status === 200);
check("home notices the revoked token (the card goes red)", await until(async () => (await homeInst()).status === "disconnected"));
check("the audit log records token creation and revocation", (await office.api("GET", "/api/audit")).data.some((e) => e.action === "token-created") && (await office.api("GET", "/api/audit")).data.some((e) => e.action === "token-revoked"));

// two servers watching each other must not echo
const { digest } = await import(ROOT + "/packages/modules/lumina-remote/dist/index.js");
const dg = digest([{ instanceId: "A", moduleId: "apcupsd", status: "connected", enabled: true, data: { status: "ONLINE" } }, { instanceId: "Other-Lumina", moduleId: "lumina", status: "connected", enabled: true, data: {} }], { active: [{ instanceId: "Other-Lumina", key: "x", severity: "critical", title: "echo" }, { instanceId: "A", key: "y", severity: "warning", title: "real", suppressed: false }, { instanceId: "A", key: "z", severity: "warning", title: "muted by maintenance", suppressed: true }] });
check("remote Luminas and alerts about them are left out (no echo loops)", dg.devices.length === 1 && dg.alerts.length === 1 && dg.alerts[0].title === "real");

office.child.kill(); home.child.kill(); nis.close();
process.exit(ok ? 0 : 1);
