// What a person sees when things go wrong: open access still shows data, old numbers are not shown as current,
// the banner names what is down, the guest table's columns line up, and phones do not scroll sideways.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import https from "node:https";
import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
const { chromium } = createRequire(ROOT + "/")("playwright-core");
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x !== "" ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 40000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(300); } return false; };
const PORT = 3972;
const dir = mkdtempSync(join(tmpdir(), "lumina-wall-"));
const base = `http://127.0.0.1:${PORT}`;

execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "2", "-subj", "/CN=fake"], { stdio: "ignore" });
let broken = false;
const posts = [];
const guest = (vmid, name, status) => ({ type: "qemu", id: `qemu/${vmid}`, vmid, name, node: "pve", status, cpu: 0.02, mem: 1e9, maxmem: 2e9, maxdisk: 2e10, uptime: status === "running" ? 90000 : 0, template: 0 });
const pve = https.createServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (q, s) => {
  const send = (code, data) => { s.statusCode = code; s.setHeader("content-type", "application/json"); s.end(JSON.stringify({ data })); };
  if (broken) return send(500, null);
  const p = q.url.replace("/api2/json", "").split("?")[0];
  if (q.method === "POST") { posts.push(p); return send(200, "UPID:x"); }
  if (p === "/nodes") return send(200, [{ node: "pve", status: "online", cpu: 0.1, mem: 1e9, maxmem: 8e9, disk: 1e9, maxdisk: 1e10, uptime: 100 }]);
  if (p === "/cluster/resources") return send(200, [guest(101, "web-server", "running"), guest(102, "spare-box", "stopped")]);
  send(200, []);
}).listen(0, "127.0.0.1");
await new Promise((r) => pve.once("listening", r));

const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: join(dir, "data"), LUMINA_TLS: "off", LOG_LEVEL: "silent", LUMINA_STARTUP_GRACE_SECONDS: "0", LUMINA_DOWN_AFTER_SECONDS: "20", LUMINA_UI_DIR: ROOT + "/packages/ui/dist" }, stdio: ["ignore", "ignore", "inherit"] });
await until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } });
const api = async (method, path, body) => { const r = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), origin: base }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, data: await r.json().catch(() => null) }; };
const skipped = await api("POST", "/api/auth/skip-setup", { setupCode: readFileSync(join(dir, "data", "setup-code"), "utf8").trim() });
check("(setup) account setup can be skipped", skipped.status === 200, JSON.stringify(skipped));

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const errors = [];
const open = async (hash, w = 1366, h = 768) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/#/${hash}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  return { ctx, page };
};

const added = await api("POST", "/api/instances", { moduleId: "proxmox", instanceId: "Rack-PVE", config: { host: `https://127.0.0.1:${pve.address().port}`, tokenId: "u@pam!t", tokenSecret: "s", verifyTls: false, backupMaxAgeDays: 0 }, pollIntervalSec: 5 });
check("(setup) the Proxmox is added", added.status < 300, JSON.stringify(added.data));
const state = async () => (await api("GET", "/api/instances")).data[0];
await until(async () => (await state())?.data?.guests?.length === 2);

let { ctx, page } = await open("overview");
let text = await page.locator("body").innerText();
check("with account setup skipped the dashboard loads its data", /Rack-PVE/.test(text) && /Virtual machines/.test(text) && /Open access/.test(text), text.slice(0, 200));
check("no more than six tiles", (await page.locator(".kpi").count()) <= 6, String(await page.locator(".kpi").count()));
await page.locator(".drow", { hasText: "Rack-PVE" }).press("Enter");
await page.waitForTimeout(1200);
check("a device on the Overview opens from the keyboard", /#\/instances\/Rack-PVE/.test(page.url()) && (await page.locator('button.card-title[aria-expanded="true"]').count()) === 1, page.url());

const head = await page.locator("table.stacked thead th").allInnerTexts();
const cells = await page.locator('tr[data-row="101"] td').allInnerTexts();
const at = (label) => cells[head.findIndex((h) => h.trim() === label)];
check("Uptime and Last backup sit under their own headings", /^1d/.test(at("Uptime") ?? "") && /not in a job|today|ago|none/.test(at("Last backup") ?? ""), JSON.stringify([head, cells]));
check("a guest nobody reported as crashed is grey, not red", (await page.locator('tr[data-row="102"] .dot.idle').count()) === 1);

await page.locator('tr[data-row="101"]').getByRole("button", { name: "Stop" }).click();
const dlg = page.getByRole("alertdialog");
check("stopping asks in Lumina's own dialog and wants the name", (await dlg.count()) === 1 && (await dlg.getByRole("button", { name: "Stop guest" }).isDisabled()));
await page.keyboard.press("Escape");
check("Escape closes it and nothing is sent", (await dlg.count()) === 0 && posts.length === 0);

await page.getByRole("button", { name: "Pause", exact: true }).click();
await page.waitForSelector(".toast button");
await page.locator(".toast button", { hasText: "Undo" }).click();
check("pausing can be undone from the message", await until(async () => (await state()).enabled === true, 5000));

await page.getByRole("button", { name: "Remove", exact: true }).click();
check("removing a device needs its name typed", (await dlg.getByRole("button", { name: "Remove" }).isDisabled()));
await dlg.getByRole("button", { name: "Cancel" }).click();
await ctx.close();

// ---- one failed check is amber; a device that stays away is red, named, and its old numbers are not counted ----
await until(async () => (await state()).status === "connected", 10000);
({ ctx, page } = await open("overview"));
broken = true;
await until(async () => (await state()).status === "degraded", 15000);
await page.waitForTimeout(700);
check("one missed check does not change the headline yet", !/retrying/.test(await page.locator(".banner h1").innerText()), await page.locator(".banner h1").innerText());
await until(async () => /retrying/.test(await page.locator(".banner h1").innerText()) || (await state()).status === "disconnected", 15000);
const amber = await page.locator(".banner").getAttribute("class");
check("missing checks for a moment turns the banner amber, not red", /warning/.test(amber) && /retrying/.test(await page.locator(".banner h1").innerText()), `${amber}: ${await page.locator(".banner h1").innerText()}`);
await until(async () => (await state()).status === "disconnected", 45000);
await page.waitForTimeout(1500);
check("then the banner is red and names the device", /critical/.test(await page.locator(".banner").getAttribute("class")) && /Rack-PVE unreachable/.test(await page.locator(".banner h1").innerText()), await page.locator(".banner h1").innerText());
text = await page.locator("body").innerText();
check("its guests are marked as last seen instead of counted as running", /not counted/.test(text) && !/1\/2 guests running/.test(text) && !/Host load/i.test(text), text.slice(0, 600));
await ctx.close();
broken = false;

// ---- phones ----
for (const hash of ["overview", "instances", "alerts", "energy", "network", "maintenance", "settings"]) {
  ({ ctx, page } = await open(hash, 390, 800));
  const m = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, hidden: [...document.querySelectorAll(".tabbar button")].filter((b) => { const r = b.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth + 1 || r.height < 40; }).length, dot: !!document.querySelector(".live .dot")?.getBoundingClientRect().width }));
  check(`phone ${hash}: no sideways scrolling, every section reachable, live dot shown`, m.over <= 1 && m.hidden === 0 && m.dot, JSON.stringify(m));
  await ctx.close();
}

// ---- keyboard, settings address, wall ----
({ ctx, page } = await open("overview"));
await page.keyboard.press("?");
check("? opens help for the page", (await page.getByRole("dialog", { name: "Help: Overview" }).count()) === 1);
await page.keyboard.press("Escape");
await page.goto(`${base}/#/settings/backup`);
await page.waitForTimeout(600);
await page.reload({ waitUntil: "networkidle" });
check("the open part of Settings survives a reload", (await page.locator(".seg button.on").innerText()) === "Backup & restore");
await ctx.close();

await until(async () => (await state()).status === "connected", 20000);
for (const [w, h] of [[1920, 1080], [1366, 768], [1280, 650]]) {
  ({ ctx, page } = await open("tv", w, h));
  await page.waitForTimeout(4000);
  const m = await page.evaluate(() => ({
    scroll: document.documentElement.scrollHeight - innerHeight,
    cut: [...document.querySelectorAll(".cols > div, .pbody")].filter((p) => p.scrollHeight > p.clientHeight + 1).length,
    who: [...document.querySelectorAll(".tv .stage-inner *")].filter((e) => parseFloat(getComputedStyle(e).fontSize) < 10.5).map((e) => `${e.className}:${e.textContent.slice(0, 30)}`).slice(0, 4),
    smallest: Math.min(...[...document.querySelectorAll(".tv .stage-inner *")].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && e.getBoundingClientRect().width > 0).map((e) => parseFloat(getComputedStyle(e).fontSize))),
    exit: getComputedStyle(document.querySelector(".tv-exit")).pointerEvents,
  }));
  check(`TV ${w}x${h}: fits, nothing cut off, no text under 10.5px, hidden exit not clickable`, m.scroll <= 1 && m.cut === 0 && m.smallest >= 10.5 && m.exit === "none", JSON.stringify(m));
  await ctx.close();
}

// ---- the headline leads on the wall, and the lost-connection notice can be read from across the room ----
({ ctx, page } = await open("tv", 1920, 1080));
await page.waitForTimeout(2500);
const sizes = await page.evaluate(() => {
  const px = (e) => parseFloat(getComputedStyle(e).fontSize);
  return { h1: px(document.querySelector(".banner h1")), rest: Math.max(...[...document.querySelectorAll(".bigstat .num, .wpanel h2, .kpi .k-value")].map(px)) };
});
check("on the wall the headline is larger than any count or panel title", sizes.h1 > sizes.rest, JSON.stringify(sizes));
await ctx.setOffline(true);
await page.waitForTimeout(10000);
const lost = await page.evaluate(() => { const b = document.querySelector(".stale-banner"); return b ? parseFloat(getComputedStyle(b).fontSize) : 0; });
check("a lost connection is said in large text on the wall", lost >= 30, String(lost));
await ctx.close();

// ---- phone tables, the energy time zone, unsaved edits, no browser prompts ----
({ ctx, page } = await open("alerts", 390, 800));
const t = await page.evaluate(() => ({ tables: document.querySelectorAll("table").length, stacked: document.querySelectorAll("table.stacked").length, labelled: document.querySelectorAll("table.stacked td[data-label]").length }));
check("every wide table stacks on a phone, with its column names", t.tables > 0 && t.tables === t.stacked && t.labelled > 0, JSON.stringify(t));
await ctx.close();

({ ctx, page } = await open("energy"));
let prompts = 0;
page.on("dialog", (d) => { prompts++; void d.dismiss(); });
const tzAfter = (await api("GET", "/api/energy/settings")).data?.settings?.timezone;
check("opening Energy does not set the time zone by itself, it offers it", tzAfter === null && (await page.getByRole("button", { name: /^Use / }).count()) === 1, String(tzAfter));
await page.goto(`${base}/#/settings/users`);
await page.waitForTimeout(800);
await page.locator("form[data-unsaved] input").first().fill("someone");
await page.getByRole("button", { name: "General", exact: true }).click();
check("switching Settings sections with unsaved edits asks first", (await page.getByRole("alertdialog", { name: "Leave without saving?" }).count()) === 1);
await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
await page.goBack();
await page.waitForTimeout(500);
check("the browser Back button asks too, and staying keeps the edits", (await page.getByRole("alertdialog", { name: "Leave without saving?" }).count()) === 1);
await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
await page.waitForTimeout(300);
check("after choosing to stay, the page and the typed text are still there", /#\/settings/.test(page.url()) && (await page.locator("form[data-unsaved] input").first().inputValue()) === "someone", page.url());
await page.goto(`${base}/#/maintenance`);
await page.waitForTimeout(800);
check("scheduled stop is not called safe", !/Only safe actions/.test(await page.locator("body").innerText()));
check("no browser prompts were used", prompts === 0, String(prompts));
await ctx.close();

// ---- a mute can end by itself ----
const muted = await api("POST", "/api/alerts/mute", { key: "unreachable", instanceId: "Rack-PVE", hours: 1 });
const al = (await api("GET", "/api/alerts")).data;
check("a timed mute records when it ends", muted.status === 200 && al.muted.length === 1 && al.muteUntil[al.muted[0]] > Date.now() / 1000 + 3000, JSON.stringify(al.muteUntil));
await api("DELETE", "/api/alerts/mute?key=unreachable&instanceId=Rack-PVE");
check("unmuting forgets the end time", Object.keys((await api("GET", "/api/alerts")).data.muteUntil).length === 0);

check("no browser errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close();
child.kill("SIGTERM"); await new Promise((r) => child.on("exit", r));
pve.close();
process.exit(ok ? 0 : 1);
