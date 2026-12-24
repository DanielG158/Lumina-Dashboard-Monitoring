// Alert dependencies, escalation and quiet hours.
// Dependencies: when the device others sit behind (a router) is down, their alerts are recorded but not sent; whatever is
// still broken once it is back is reported then, and what recovered with it is never mentioned.
// Escalation: a problem nobody acknowledged in time goes once to the escalation channels.
// Quiet hours: below the let-through level, messages wait and go out as one summary when the quiet hours end.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
const { AlertEngine } = await import(ROOT + "/packages/core/dist/alerts.js");
const { createEscalation, createQuietGate, inQuietHours } = await import(ROOT + "/packages/core/dist/rules.js");
const { createNotifier } = await import(ROOT + "/packages/core/dist/notifier.js");
const { renderEmail } = await import(ROOT + "/packages/core/dist/email.js");

let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(300); } return false; };

const memStore = () => {
  const m = new Map();
  let id = 0;
  return { events: { firing: () => [], insert: () => ++id, resolve() {}, setNotified() {}, raisedSince: () => [], habit: () => ({ times: 1, typicalSec: null }) }, settings: { get: (k, d) => (m.has(k) ? structuredClone(m.get(k)) : d), set: (k, v) => m.set(k, structuredClone(v)) } };
};

// ---- dependencies ----------------------------------------------------------------------------------------------------
{
  const parent = { PVE: "Router", Kuma: "Router", VM: "PVE" };
  const failing = new Set();
  const sent = [];
  const engine = new AlertEngine(memStore(), { emit() {} }, async (n) => { sent.push(n); }, () => ({ confirmPolls: 1, muted: [] }), () => null, {
    parentOf: (id) => parent[id] ?? null,
    childrenOf: (id) => Object.keys(parent).filter((c) => parent[c] === id),
    failing: (id) => failing.has(id),
    graceSec: () => 60,
  });
  const down = (id) => engine.evaluate(id, { conditions: null, down: true, error: "timeout" });
  const up = (id, conditions = []) => engine.evaluate(id, { conditions, down: false, error: null });
  const t0 = Date.now() / 1000;

  failing.add("Router");
  await down("Router");
  check("the router going down is one message", sent.length === 1 && /Router is unreachable/.test(sent[0].title), sent.map((n) => n.title).join(" | "));
  check("which names what sits behind it, and says their alerts are held back", sent[0].lines.some((l) => /Also behind it: PVE, VM, Kuma|Also behind it: PVE, Kuma, VM/.test(l) && /held back/.test(l)), sent[0].lines.join(" / "));

  failing.add("PVE"); failing.add("Kuma"); failing.add("VM");
  await down("PVE"); await down("Kuma"); await down("VM");
  await engine.tick(t0 + 5);
  check("the devices behind it raise no message", sent.length === 1, sent.map((n) => n.title).join(" | "));
  const held = engine.active().filter((a) => a.heldBy);
  check("but their alerts are recorded, held back by the router (also two steps down the chain)", held.length === 3 && held.every((a) => a.heldBy === "Router" && a.notifiedAt === null), JSON.stringify(engine.active().map((a) => [a.instanceId, a.heldBy])));

  // the router is back; Kuma recovers with it, PVE (and so VM) stays down
  failing.delete("Router"); failing.delete("Kuma");
  await up("Router");
  check("the router's recovery is announced", sent.length === 2 && sent[1].resolved, sent.map((n) => n.title).join(" | "));
  await engine.tick(t0 + 10);
  check("right after, the ones still down get a moment before anyone is told", sent.length === 2);
  await up("Kuma");
  check("Kuma recovered meanwhile: closed without a word", sent.length === 2 && !engine.active().some((a) => a.instanceId === "Kuma"));
  await engine.tick(t0 + 10 + 61);
  const late = sent.slice(2);
  check("PVE still down after the moment is reported, saying the router came back", late.length === 1 && late[0].instanceId === "PVE" && late[0].lines.some((l) => /still active after Router came back/.test(l)), late.map((n) => `${n.title} ${n.lines.join(" ")}`).join(" | "));
  check("VM, behind PVE which is still failing, stays held back by PVE", engine.active().find((a) => a.instanceId === "VM")?.heldBy === "PVE", JSON.stringify(engine.active().map((a) => [a.instanceId, a.heldBy])));
}
{
  // a device found unreachable before the one it depends on fails: wait first
  const parent = { NAS: "Switch" };
  const failing = new Set();
  const sent = [];
  const engine = new AlertEngine(memStore(), { emit() {} }, async (n) => { sent.push(n); }, () => ({ confirmPolls: 1, muted: [] }), () => null, {
    parentOf: (id) => parent[id] ?? null, childrenOf: () => [], failing: (id) => failing.has(id), graceSec: () => 60,
  });
  const t0 = Date.now() / 1000;
  await engine.evaluate("NAS", { conditions: null, down: true, error: "timeout" });
  check("unreachable while the device it depends on still looks fine: not sent yet", sent.length === 0 && engine.active()[0]?.waitingFor === "Switch", JSON.stringify(engine.active()));
  failing.add("Switch");
  await engine.tick(t0 + 20);
  check("the switch then fails: the NAS alert stays held back", sent.length === 0 && engine.active()[0]?.heldBy === "Switch");
  failing.delete("Switch");
  await engine.tick(t0 + 30);
  await engine.evaluate("NAS", { conditions: [], down: false, error: null });
  await engine.tick(t0 + 200);
  check("both came back: nothing about the NAS was ever sent", sent.length === 0, sent.map((n) => n.title).join(" | "));

  await engine.evaluate("NAS", { conditions: null, down: true, error: "timeout" });
  const t1 = Date.now() / 1000;
  await engine.tick(t1 + 30);
  check("down again with the switch fine: still waiting within the moment", sent.length === 0);
  await engine.tick(t1 + 61);
  check("after the moment it is sent like any alert", sent.length === 1 && /NAS is unreachable/.test(sent[0].title) && !sent[0].lines.some((l) => /came back/.test(l)), sent.map((n) => n.title).join(" | "));

  await engine.evaluate("NAS", { conditions: [{ key: "disk", severity: "warning", title: "NAS disk almost full" }], down: false, error: null });
  check("an ordinary alert on a device with a dependency is not delayed", sent.some((n) => n.title === "NAS disk almost full"), sent.map((n) => n.title).join(" | "));
}

{
  // after a restart, an alert that was held back by a dependency is not described as left over from maintenance
  const store = memStore();
  store.events.firing = () => [{ id: 7, instanceId: "PVE", key: "unreachable", severity: "critical", title: "PVE is unreachable", detail: null, ts: Math.floor(Date.now() / 1000) - 300, notified: false }];
  const sent = [];
  const engine = new AlertEngine(store, { emit() {} }, async (n) => { sent.push(n); }, () => ({ confirmPolls: 1, muted: [] }), () => null, {
    parentOf: () => "Router", childrenOf: () => [], failing: () => false, graceSec: () => 60,
  });
  await engine.tick(Date.now() / 1000);
  check("after a restart, a held-back alert whose router is fine is reported without a maintenance note", sent.length === 1 && !sent[0].lines.some((l) => /maintenance/.test(l)), JSON.stringify(sent.map((n) => n.lines)));
}

// ---- escalation ----------------------------------------------------------------------------------------------------
{
  const store = memStore();
  const now = Math.floor(Date.now() / 1000);
  const alert = (id, o = {}) => ({ id, instanceId: "PVE", key: `k${id}`, severity: "critical", title: `Problem ${id}`, detail: null, since: now - 1200, suppressed: false, maintenance: null, acknowledged: null, notifiedAt: now - 1200, heldBy: null, waitingFor: null, ...o });
  let active = [alert(1), alert(2, { acknowledged: { by: "dan", at: now, until: null } }), alert(3, { severity: "warning" }), alert(4, { heldBy: "Router", notifiedAt: null }), alert(5, { notifiedAt: now - 60 })];
  const out = [];
  let blocked = false;
  const run = createEscalation(store, () => active, async (n) => { out.push(n); }, { blocks: () => blocked, endedAt: () => 0 });
  await run(now);
  check("switched off: nothing is escalated", out.length === 0);
  store.settings.set("escalation", { enabled: true, afterMinutes: 15, minSeverity: "critical" });
  blocked = true;
  await run(now);
  check("during quiet hours that hold it back, nothing is escalated", out.length === 0);
  blocked = false;
  await run(now);
  check("a critical problem nobody acknowledged for 20 min is escalated", out.length === 1 && out[0].kind === "escalation" && /Not acknowledged after 15 min: Problem 1/.test(out[0].title), out.map((n) => n.title).join(" | "));
  check("acknowledged, too mild, held back, or too recent ones are not", out[0].items.length === 1);
  await run(now + 600);
  check("each problem is escalated only once", out.length === 1);
  active = [alert(1), alert(5, { notifiedAt: now - 60 })];
  await run(now + 15 * 60);
  check("the newer one is escalated when its own time is up", out.length === 2 && out[1].items[0].title === "Problem 5", out.map((n) => n.title).join(" | "));
  const mail = renderEmail(out[0]);
  check("the escalation email says nobody acknowledged it", /Not acknowledged: Problem 1/.test(mail.subject) && /Nobody has acknowledged/.test(mail.text) && /Acknowledge it in Lumina/.test(mail.text), mail.subject);
}

// ---- quiet hours ---------------------------------------------------------------------------------------------------
{
  const at = (h, m) => new Date(Date.UTC(2026, 0, 5, h, m));
  const q = { enabled: true, from: "22:00", to: "07:00", timezone: "UTC", letThrough: "critical" };
  check("a window past midnight: 23:30 and 06:59 are quiet, 07:00 and 21:59 are not", inQuietHours(q, at(23, 30), null) && inQuietHours(q, at(6, 59), null) && !inQuietHours(q, at(7, 0), null) && !inQuietHours(q, at(21, 59), null));
  check("switched off is never quiet", !inQuietHours({ ...q, enabled: false }, at(23, 30), null));

  const store = memStore();
  const nowMin = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
  const hm = (x) => { const v = ((x % 1440) + 1440) % 1440; return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`; };
  store.settings.set("quietHours", { enabled: true, from: hm(nowMin - 60), to: hm(nowMin + 60), timezone: "UTC", letThrough: "critical" });
  const out = [];
  let open = [];
  const gate = createQuietGate(store, async (n) => { out.push(n); }, () => open, () => null);
  const item = (instanceId, key, severity, title) => ({ instanceId, key, severity, title, detail: null });
  await gate.send({ kind: "new", severity: "warning", resolved: false, instanceId: "PVE", title: "Disk filling", lines: [], items: [item("PVE", "disk", "warning", "Disk filling")] });
  await gate.send({ kind: "new", severity: "warning", resolved: false, instanceId: "NAS", title: "Fan slow", lines: [], items: [item("NAS", "fan", "warning", "Fan slow")] });
  await gate.send({ kind: "resolved", severity: "warning", resolved: true, instanceId: "NAS", title: "Fan slow", lines: [], items: [item("NAS", "fan", "warning", "Fan slow")] });
  await gate.send({ kind: "resolved", severity: "warning", resolved: true, instanceId: "UPS", title: "On battery", lines: [], items: [item("UPS", "battery", "warning", "On battery")] });
  check("during quiet hours, warnings and their fixes wait", out.length === 0);
  await gate.send({ kind: "new", severity: "critical", resolved: false, instanceId: "Router", title: "Router is unreachable", lines: [], items: [item("Router", "unreachable", "critical", "Router is unreachable")] });
  check("critical alerts still go out at once", out.length === 1 && out[0].severity === "critical");
  await gate.flush();
  check("nothing is summarised while it is still quiet", out.length === 1);

  open = [{ instanceId: "PVE", key: "disk" }];
  store.settings.set("quietHours", { enabled: true, from: hm(nowMin + 60), to: hm(nowMin + 120), timezone: "UTC", letThrough: "critical" });
  await gate.flush();
  const d = out[1];
  check("when quiet hours end, one summary is sent", out.length === 2 && d?.kind === "digest", JSON.stringify(out.map((n) => n.title)));
  const still = d.items.filter((i) => !i.fixed).map((i) => i.title), fixed = d.items.filter((i) => i.fixed).map((i) => i.title).sort();
  check("it lists what is still broken, and what came and went or got fixed", still.join() === "Disk filling" && fixed.join() === "Fan slow,On battery", `${still} / ${fixed}`);
  check("the queue is emptied, so the summary is not sent twice", (await gate.flush(), out.length === 2));
  check("the end of the quiet hours is remembered for escalation", gate.endedAt() > 0);
  const mail = renderEmail(d);
  check("the summary email reads well", /Quiet hours summary: 1 still not fixed, 2 fixed/.test(mail.subject) && /\[fixed\] Fan slow/.test(mail.text), mail.subject);

  // channels: escalation routing and a summary cut to each channel's level
  const got = [];
  const srv = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { got.push({ path: req.url, body: JSON.parse(b) }); res.end("ok"); }); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = (p) => `http://127.0.0.1:${srv.address().port}/${p}`;
  const channels = [
    { id: 1, name: "team", type: "webhook", config: { url: url("normal") }, enabled: true, minSeverity: "warning", route: "normal" },
    { id: 2, name: "me", type: "webhook", config: { url: url("both") }, enabled: true, minSeverity: "info", route: "both" },
    { id: 3, name: "boss", type: "webhook", config: { url: url("escalation") }, enabled: true, minSeverity: "critical", route: "escalation" },
    { id: 4, name: "crit", type: "webhook", config: { url: url("crit") }, enabled: true, minSeverity: "critical", route: "normal" },
  ];
  const notifier = createNotifier({ channels: { list: () => channels, recordResult() {} }, push: { list: () => [] }, settings: { get: (_k, d) => d, set() {} }, outbox: { waiting: () => 0, add() {}, list: () => [], targets: () => [] } }, { warn() {} }, { active: () => [], blocks: () => false, timezone: () => null });
  await notifier.send({ kind: "new", severity: "critical", resolved: false, instanceId: "PVE", title: "x", lines: [] });
  check("ordinary alerts skip channels kept for escalations only", got.map((g) => g.path).sort().join() === "/both,/crit,/normal", got.map((g) => g.path).join());
  got.length = 0;
  await notifier.escalate({ kind: "escalation", severity: "critical", resolved: false, instanceId: "PVE", title: "y", lines: [] });
  check("escalations go to the escalation channels only", got.map((g) => g.path).sort().join() === "/both,/escalation" && got[0].body.kind === "escalation", got.map((g) => g.path).join());
  got.length = 0;
  await notifier.send(d);
  check("a channel only gets the part of the summary at its level (critical-only gets none of these warnings)", got.map((g) => g.path).sort().join() === "/both,/normal", got.map((g) => g.path).join());
  srv.close();
}

// ---- through the server --------------------------------------------------------------------------------------------
{
  const PORT = 3981;
  const dir = mkdtempSync(join(tmpdir(), "lumina-rules-"));
  const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: dir, LUMINA_TLS: "off", LOG_LEVEL: "error" }, stdio: "ignore" });
  const base = `http://127.0.0.1:${PORT}`;
  try {
    await until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } }, 20000);
    const jar = { cookie: "" };
    const api = async (method, path, b) => {
      const res = await fetch(base + path, { method, headers: { ...(b ? { "content-type": "application/json" } : {}), ...(jar.cookie ? { cookie: jar.cookie } : {}) }, body: b ? JSON.stringify(b) : undefined });
      const sc = res.headers.get("set-cookie"); if (sc && !sc.startsWith("lumina_session=;")) jar.cookie = sc.split(";")[0];
      let d = null; try { d = await res.json(); } catch { /* empty */ }
      return { status: res.status, data: d };
    };
    await api("POST", "/api/auth/setup", { username: "boss", password: "correct horse battery", setupCode: readFileSync(join(dir, "setup-code"), "utf8").trim() });
    const ups = (name, dependsOn) => api("POST", "/api/instances", { moduleId: "apcupsd", instanceId: name, config: { host: "127.0.0.1", port: 1 }, pollIntervalSec: 60, dependsOn });
    await ups("Router");
    check("a device can be added behind another", (await ups("UPS", "Router")).status === 201);
    check("but not behind one that does not exist", (await ups("Other", "Nope")).status === 400);
    const deps = async () => Object.fromEntries((await api("GET", "/api/instances")).data.map((i) => [i.instanceId, i.dependsOn]));
    check("the device list says what each depends on", (await deps()).UPS === "Router");
    const loop = await api("PUT", "/api/instances/Router", { config: { host: "127.0.0.1", port: 1 }, dependsOn: "UPS" });
    check("a loop is refused with a clear reason", loop.status === 400 && /already depends on/.test(loop.data?.error), JSON.stringify(loop.data));
    check("the edit form gets the current choice", (await api("GET", "/api/instances/UPS/config")).data?.dependsOn === "Router");
    await api("PUT", "/api/instances/Router/name", { name: "Gateway" });
    check("renaming the one depended on keeps the link", (await deps()).UPS === "Gateway", JSON.stringify(await deps()));
    await api("PUT", "/api/instances/UPS", { config: { host: "127.0.0.1", port: 1 }, dependsOn: null });
    check("the link can be removed", (await deps()).UPS === null);
    await api("PUT", "/api/instances/UPS", { config: { host: "127.0.0.1", port: 1 }, dependsOn: "Gateway" });
    await api("DELETE", "/api/instances/Gateway");
    check("deleting the one depended on removes the link", (await deps()).UPS === null);

    const rules = await api("GET", "/api/alert-rules");
    check("quiet hours and escalation start switched off", rules.data?.quietHours?.enabled === false && rules.data?.escalation?.enabled === false, JSON.stringify(rules.data));
    const bad = await api("PUT", "/api/alert-rules", { quietHours: { enabled: true, from: "25:00", to: "07:00" }, escalation: { enabled: true, afterMinutes: 15 } });
    check("a time that does not exist is refused", bad.status === 400);
    const good = await api("PUT", "/api/alert-rules", { quietHours: { enabled: true, from: "22:00", to: "07:00", timezone: "", letThrough: "critical" }, escalation: { enabled: true, afterMinutes: 30, minSeverity: "warning" } });
    const again = await api("GET", "/api/alert-rules");
    check("the rules are saved", good.status === 200 && again.data.quietHours.from === "22:00" && again.data.quietHours.timezone === null && again.data.escalation.afterMinutes === 30, JSON.stringify(again.data));
    const ch = await api("POST", "/api/channels", { name: "Boss", type: "webhook", config: { url: "http://127.0.0.1:1/x" }, minSeverity: "critical", route: "escalation" });
    const listed = (await api("GET", "/api/channels")).data.find((c) => c.id === ch.data.id);
    check("a channel can be kept for escalations only", listed?.route === "escalation", JSON.stringify(listed));
    const anon = await fetch(`${base}/api/alert-rules`);
    check("anonymous viewers can't read the rules", anon.status === 401 || anon.status === 403, String(anon.status));
  } finally {
    child.kill();
  }
}
process.exit(ok ? 0 : 1);
