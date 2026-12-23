// Lumina as an app on this phone or computer: turning notifications on, what a notification does when it is tapped, the page when
// Lumina cannot be reached, and words for every reason why a browser cannot do it.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import { spawn } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakePve } from "./helpers/pve-fake.mjs";
const { chromium } = createRequire(ROOT + "/")("playwright-core");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(200); } return false; };

const got = [];
const service = http.createServer((q, s) => { q.resume(); q.on("end", () => { got.push(q.url); s.statusCode = 201; s.end(); }); });
await new Promise((r) => service.listen(0, "127.0.0.1", r));
const svc = `127.0.0.1:${service.address().port}`;
const pve = await fakePve({ guests: [{ vmid: 101, name: "web", status: "running" }], storages: [{ type: "storage", id: "storage/pve/vault", storage: "vault", node: "pve", plugintype: "dir", content: "images", status: "available", disk: 94e9, maxdisk: 100e9, shared: 0 }] });
const PORT = 3993, PW = "correct horse battery";
const dir = mkdtempSync(join(tmpdir(), "lumina-pushui-"));
const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: dir, LUMINA_TLS: "off", LOG_LEVEL: "silent", LUMINA_STARTUP_GRACE_SECONDS: "0", LUMINA_PUSH_HOSTS: svc, LUMINA_UI_DIR: ROOT + "/packages/ui/dist" }, stdio: ["ignore", "ignore", "inherit"] });
process.on("exit", () => child.kill()); // also when a check throws
const base = `http://127.0.0.1:${PORT}`;
await until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } });
const jar = () => ({ cookie: "" });
const api = async (j, method, path, body) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(j.cookie ? { cookie: j.cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get("set-cookie"); if (sc && !sc.startsWith("lumina_session=;")) j.cookie = sc.split(";")[0];
  let d = null; try { d = await res.json(); } catch { /* empty */ } return { status: res.status, data: d };
};
const boss = jar(), op = jar();
await api(boss, "POST", "/api/auth/setup", { username: "boss", password: PW, setupCode: readFileSync(join(dir, "setup-code"), "utf8").trim() });
await api(boss, "POST", "/api/users", { username: "helper", password: PW, role: "operator" });
await api(op, "POST", "/api/auth/login", { username: "helper", password: PW });
await api(boss, "PUT", "/api/settings", { sessionIdleMinutes: 480, alertConfirmPolls: 1, metricsRetentionDays: 14, publicView: true });
await api(boss, "POST", "/api/instances", { moduleId: "proxmox", instanceId: "Rack", config: pve.config(), pollIntervalSec: 5 });
const alertOf = async () => (await api(boss, "GET", "/api/alerts")).data.active.find((a) => a.key === "storage-full:storage/pve/vault");
await until(async () => !!(await alertOf()));

// ---- the files that make it an app -----------------------------------------------------------------------------------
{
  const m = await fetch(`${base}/manifest.webmanifest`), manifest = await m.json();
  const size = (b) => `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
  const icons = await Promise.all(manifest.icons.map(async (i) => size(Buffer.from(await (await fetch(base + i.src)).arrayBuffer())) === i.sizes));
  check("the manifest names the app, and its icons have the sizes it says", manifest.display === "standalone" && icons.length >= 3 && icons.every(Boolean) && manifest.icons.some((i) => i.purpose === "maskable") && /json/.test(m.headers.get("content-type")), m.headers.get("content-type"));
  const sw = await fetch(`${base}/sw.js`);
  check("the service worker is never kept as an old copy", !/immutable|max-age=[1-9]/.test(sw.headers.get("cache-control") ?? "") && /javascript/.test(sw.headers.get("content-type")), sw.headers.get("cache-control"));
}

// the small headless build cannot show notifications; the full one can
const browser = await chromium.launch({ channel: "chromium", args: ["--no-sandbox", "--host-resolver-rules=MAP lumina.test 127.0.0.1"] });
const errors = [];
const ua = createECDH("prime256v1"); ua.generateKeys();
const sub = { endpoint: `http://${svc}/this-browser`, p256dh: ua.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
/** the browser's own push service cannot be reached from a test, so signing up there is played */
const fake = (s) => {
  const make = (key) => ({ endpoint: s.endpoint, options: { applicationServerKey: key }, unsubscribe: async () => { localStorage.removeItem("test:sub"); return true; }, toJSON: () => ({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }) });
  PushManager.prototype.subscribe = async function (o) { localStorage.setItem("test:sub", JSON.stringify([...o.applicationServerKey])); return make(o.applicationServerKey.buffer); };
  PushManager.prototype.getSubscription = async () => { const k = localStorage.getItem("test:sub"); return k ? make(new Uint8Array(JSON.parse(k)).buffer) : null; };
};
const open = async (j, { url = base, w = 1280, h = 900, permission = "granted", agent, stub = true } = {}) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, ...(agent ? { userAgent: agent } : {}) });
  if (permission === "granted" && url === base) await ctx.grantPermissions(["notifications"], { origin: base });
  if (j) await ctx.addCookies([{ name: j.cookie.split("=")[0], value: j.cookie.slice(j.cookie.indexOf("=") + 1), url }]);
  if (stub) await ctx.addInitScript(fake, sub);
  if (permission !== "granted") await ctx.addInitScript((p) => { Object.defineProperty(Notification, "permission", { get: () => p }); }, permission);
  const page = await ctx.newPage(); page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${url}/#/settings/notifications`, { waitUntil: "networkidle" }); await page.waitForTimeout(700);
  return { ctx, page };
};

let { ctx, page } = await open(boss);
const turnOn = (p) => p.getByRole("button", { name: "Turn on notifications here" });
check("a browser that can do it is offered to turn them on, with a name filled in", (await turnOn(page).count()) === 1 && /Chrome on Linux/.test(await page.getByLabel("Name of this device").inputValue()), await page.getByLabel("Name of this device").inputValue().catch(() => ""));
await page.getByLabel("Name of this device").fill("Test laptop");
await turnOn(page).click();
check("one click later this browser is in the list", await until(async () => /Test laptop\s*this browser/i.test(await page.locator("main, #root").first().innerText()), 8000));
await page.getByRole("button", { name: "Send test" }).click();
check("the test message goes to this browser's push service", await until(async () => got.includes("/this-browser"), 5000), got.join());
await page.reload({ waitUntil: "networkidle" }); await page.waitForTimeout(600);
check("after a reload it is still known", /this browser/i.test(await page.locator("#root").innerText()) && (await turnOn(page).count()) === 0);

// ---- a notification arrives ----------------------------------------------------------------------------------------
const a = await alertOf();
// real push events, delivered the way the browser's push service would
const cdp = await ctx.newCDPSession(page);
let registration = null;
cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => { registration = e.registrations.find((r) => !r.isDeleted) ?? registration; });
await cdp.send("ServiceWorker.enable");
await until(() => registration, 5000);
const push = async (m) => { await cdp.send("ServiceWorker.deliverPushMessage", { origin: base, registrationId: registration.registrationId, data: JSON.stringify(m) }); await sleep(500); };
const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.getRegistration()).getNotifications()).map((n) => ({ title: n.title, body: n.body, tag: n.tag, silent: n.silent, stays: n.requireInteraction, actions: (n.actions ?? []).map((x) => x.title) })));
const tap = async (action) => {
  const w = ctx.serviceWorkers().at(-1);
  await Promise.race([w.evaluate(async (x) => { const [n] = await self.registration.getNotifications(); self.dispatchEvent(new NotificationEvent("notificationclick", { notification: n, action: x })); }, action), sleep(6000).then(() => { throw new Error("the service worker does not answer"); })]);
  await sleep(900);
};
await push({ title: "Storage vault on pve is nearly full", body: "Rack. 94% used", severity: "warning", resolved: false, tag: "t1", key: a.key, instanceId: "Rack", url: "/#/alerts", open: 1 });
let list = await shown();
check("a message becomes a notification, with a button to say 'I know'", list.length === 1 && list[0].title === "Storage vault on pve is nearly full" && list[0].actions.join() === "I know", JSON.stringify(list));
await tap("ack");
check("'I know' acknowledges the alert as the person signed in here", (await alertOf())?.acknowledged?.by === "boss", JSON.stringify((await alertOf())?.acknowledged));
check("...and says so on the screen", (list = await shown()).length === 1 && list[0].title === "Acknowledged" && list[0].silent, JSON.stringify(list));
await push({ title: "Fixed: Storage vault on pve is nearly full", body: "", severity: "warning", resolved: true, tag: "t1", url: "/#/alerts", open: 0 });
list = await shown();
check("'fixed' takes its place too, without a sound", list.length === 1 && /^Fixed: /.test(list[0].title) && list[0].silent && list[0].actions.length === 0, JSON.stringify(list));
await page.goto(`${base}/#/energy`); await page.waitForTimeout(300);
await tap("");
check("tapping it opens the Alerts page in the window that is open already", /#\/alerts$/.test(page.url()) && ctx.pages().length === 1, page.url());

// ---- removed from another place ------------------------------------------------------------------------------------
await api(boss, "DELETE", `/api/push/${(await api(boss, "GET", "/api/push")).data.devices[0].id}`);
await page.goto(`${base}/#/settings/notifications`); await page.reload({ waitUntil: "networkidle" }); await page.waitForTimeout(900);
check("removed by an admin: it stops here too, instead of signing up again by itself", (await turnOn(page).count()) === 1 && (await api(boss, "GET", "/api/push")).data.devices.length === 0 && (await page.evaluate(() => localStorage.getItem("test:sub"))) === null);
await ctx.close();

// ---- everyone with an account --------------------------------------------------------------------------------------
({ ctx, page } = await open(op, { w: 390, h: 844 }));
check("an operator can turn it on for their phone, and sees nothing of the channels", (await turnOn(page).count()) === 1 && (await page.getByRole("button", { name: "+ Add channel" }).count()) === 0);
check("it fits a phone", (await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1);
await ctx.close();

// ---- why not -------------------------------------------------------------------------------------------------------
const says = async (o, re, what) => { const x = await open(o.j ?? boss, o); const t = await x.page.locator("#root").innerText(); check(what, re.test(t) && (await turnOn(x.page).count()) === 0, (t.match(/On this phone or browser[\s\S]{0,420}/)?.[0] ?? t.slice(0, 200)).replace(/\s+/g, " ")); await x.ctx.close(); };
await says({ permission: "denied" }, /blocks notifications from Lumina/, "blocked in the browser: it says where to allow them again");
await says({ agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1", w: 390, h: 844 }, /Add Lumina to the home screen first/, "an iPhone: it says to add Lumina to the home screen first");
{
  const x = await browser.newContext(); await x.addCookies([{ name: boss.cookie.split("=")[0], value: boss.cookie.slice(boss.cookie.indexOf("=") + 1), url: `http://lumina.test:${PORT}` }]);
  const p = await x.newPage(); await p.goto(`http://lumina.test:${PORT}/#/settings/notifications`, { waitUntil: "networkidle" }); await p.waitForTimeout(700);
  check("over plain HTTP: it says that browsers want HTTPS", /only over HTTPS/.test(await p.locator("#root").innerText()));
  await x.close();
}

// ---- Lumina cannot be reached ---------------------------------------------------------------------------------------
({ ctx, page } = await open(null));
await page.goto(`${base}/#/overview`); await page.reload({ waitUntil: "networkidle" });
await until(async () => page.evaluate(() => !!navigator.serviceWorker.controller), 5000);
child.kill("SIGTERM"); await new Promise((x) => child.on("exit", x));
await page.goto(`${base}/?again`, { waitUntil: "load" }).catch(() => undefined); await page.waitForTimeout(500);
check("when Lumina is down, the app says so in plain words instead of the browser's error page", /Lumina cannot be reached/.test(await page.locator("body").innerText()), (await page.locator("body").innerText()).slice(0, 80));
await ctx.close();
check("no browser errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close();
pve.close(); service.close(); service.closeAllConnections?.();
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
