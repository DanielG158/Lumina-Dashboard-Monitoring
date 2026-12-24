// The wall display (#/tv), and the rules it shares with the Overview: new things lead, old ones stay in one line, every device is there with
// its state in words, and the text can be read from across the room. Also: the same mark for a device everywhere, and a search that lands
// on the row itself. SHOTS=<folder> also saves a picture of each step.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakePve } from "./helpers/pve-fake.mjs";
const req = createRequire(ROOT + "/"), { chromium } = req("playwright-core"), D = createRequire(ROOT + "/packages/core/package.json")("better-sqlite3");
const PORT = 3968, base = `http://127.0.0.1:${PORT}`, dir = mkdtempSync(join(tmpdir(), "lumina-tv-")), PW = "correct horse battery", SHOTS = process.env.SHOTS;
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(250); } return false; };

let cut = false;
const nis = net.createServer((s) => s.on("data", () => { for (const l of [`MODEL    : Fake\n`, `STATUS   : ${cut ? "ONBATT" : "ONLINE"}\n`, `TONBATT  : ${cut ? 90 : 0} Seconds\n`, `LOADPCT  : 020.0 Percent\n`, `BCHARGE  : 97.0 Percent\n`, `TIMELEFT : 28.0 Minutes\n`]) { const b = Buffer.from(l), h = Buffer.alloc(2); h.writeUInt16BE(b.length); s.write(Buffer.concat([h, b])); } s.end(Buffer.alloc(2)); })).listen(0, "127.0.0.1");
const vol = (name, pct) => ({ type: "storage", id: `storage/pve/${name}`, storage: name, node: "pve", plugintype: "dir", content: "images", status: "available", disk: pct * 1e10, maxdisk: 1e12, shared: 0 });
const pve = await fakePve({
  guests: Array.from({ length: 14 }, (_, i) => ({ vmid: 100 + i, name: ["router", "dns", "files", "photos", "mail", "git", "wiki", "games", "build", "db", "cache", "proxy", "cam", "lab"][i], status: i < 12 ? "running" : "stopped", type: i % 2 ? "lxc" : "qemu" })),
  storages: [vol("vault", 98), vol("fast", 41), vol("local", 22)], disks: [{ devpath: "/dev/sda", model: "FAKE 4TB", serial: "TVDISK01", size: 4e12, type: "hdd", health: "PASSED" }],
});
let child;
const start = () => { child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: dir, LUMINA_TLS: "off", LOG_LEVEL: "silent", LUMINA_STARTUP_GRACE_SECONDS: "0", LUMINA_CONFIRM_SECONDS: "0", LUMINA_CLEAR_SECONDS: "0", LUMINA_DOWN_AFTER_SECONDS: "0" }, stdio: ["ignore", "ignore", "inherit"] }); return until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } }); };
const stop = () => new Promise((r) => { child.on("exit", r); child.kill("SIGTERM"); });
process.on("exit", () => child?.kill());
let cookie = "";
const api = async (method, path, body) => { const r = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), cookie }, body: body ? JSON.stringify(body) : undefined }); const c = r.headers.get("set-cookie"); if (c) cookie = c.split(";")[0]; let d = null; try { d = await r.json(); } catch { /* empty */ } return { status: r.status, data: d }; };
const active = async () => (await api("GET", "/api/alerts")).data.active;
await start();
await api("POST", "/api/auth/setup", { username: "boss", password: PW, setupCode: readFileSync(join(dir, "setup-code"), "utf8").trim() });
await api("PUT", "/api/settings", { sessionIdleMinutes: 480, alertConfirmPolls: 1, metricsRetentionDays: 14, publicView: true });
const LONG = "Living room access point and switch behind the television";
await api("POST", "/api/instances", { moduleId: "proxmox", instanceId: "Rack", config: pve.config(), pollIntervalSec: 5 });
await api("POST", "/api/instances", { moduleId: "apcupsd", instanceId: "UPS", config: { host: "127.0.0.1", port: nis.address().port }, pollIntervalSec: 2 });
await api("POST", "/api/instances", { moduleId: "netcheck", instanceId: "Garage", config: { targets: "Door | tcp | 127.0.0.1:1" }, pollIntervalSec: 10 });
for (const id of ["Attic", LONG, "Cellar", "Shed"]) await api("POST", "/api/instances", { moduleId: "netcheck", instanceId: id, config: { targets: `Self | tcp | 127.0.0.1:${PORT}` }, pollIntervalSec: 10 });
await until(async () => { const a = await active(); return a.some((x) => x.key.startsWith("storage-full:")) && a.some((x) => x.key.startsWith("check-down:")); });

// the full disk has been there for three weeks
const age = async (like, days) => { await stop(); const db = new D(join(dir, "lumina.db")); db.prepare("UPDATE events SET ts = ts - ? WHERE key LIKE ? AND state = 'firing'").run(days * 86400, like); db.close(); await start(); await until(async () => (await active()).length >= 2); };
await age("storage-full:%", 21);

const browser = await chromium.launch({ args: ["--no-sandbox"] }), errors = [];
const open = async (hash, w = 1920, h = 1080, signedIn = false) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  if (signedIn) await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: base }]);
  const page = await ctx.newPage(); page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/#/${hash}`, { waitUntil: "networkidle" }); await page.waitForTimeout(2600);
  return { ctx, page };
};
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) }); };
const head = async (page) => ({ h1: await page.locator(".banner h1").innerText(), sub: (await page.locator(".banner .sub").count()) ? await page.locator(".banner .sub").innerText() : "", tone: await page.locator(".banner").getAttribute("class"), mark: await page.locator(".banner > .dot").getAttribute("class") });
const measure = (page) => page.evaluate(() => {
  const words = [...document.querySelectorAll(".tv .stage-inner *")].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && e.getBoundingClientRect().width > 0);
  const small = words.map((e) => [parseFloat(getComputedStyle(e).fontSize), `${e.className || e.tagName}: ${e.textContent.slice(0, 24)}`]).sort((a, b) => a[0] - b[0])[0];
  return {
    scroll: document.documentElement.scrollHeight - innerHeight, cut: [...document.querySelectorAll(".cols > div, .pbody, .stage-inner")].filter((p) => p.scrollHeight > p.clientHeight + 1).length,
    wide: words.filter((e) => e.getBoundingClientRect().right > innerWidth).length, small, text: document.querySelector(".devices").innerText, rows: document.querySelectorAll(".drow").length, tiles: document.querySelectorAll(".kpi").length,
  };
});

// ---- what leads ---------------------------------------------------------------------------------------------------------
let { ctx, page } = await open("tv");
let t = await head(page), m = await measure(page);
await shot(page, "tv-old-and-new");
check("a new problem leads, not the critical one of three weeks ago", /Door is not responding on Garage/.test(t.h1) && /critical/.test(t.tone), JSON.stringify(t));
check("the older one is still said, in one line", /1 older one still open/.test(t.sub) && /open 21d/.test(await page.locator(".arow.quiet").first().innerText()), `${t.sub} | ${await page.locator(".arow.quiet").first().innerText()}`);
check("every device is there by name, also the one with the long name", ["Rack", "UPS", "Garage", "Attic", "Living room", "Cellar", "Shed"].every((n) => m.text.includes(n)) && m.rows === 7, m.text.replace(/\n/g, " / ").slice(0, 400));
check("its state is in words", /1 problem · /.test(m.text) && /1 older problem · /.test(m.text));
check("text for across the room: nothing under 24 pixels, nothing cut off, nothing off the side", m.small[0] >= 23.9 && m.scroll <= 1 && m.cut === 0 && m.wide === 0, JSON.stringify({ ...m, text: undefined }));
await ctx.close();

// everything open is old news
await age("check-down:%", 9);
({ ctx, page } = await open("tv")); t = await head(page); await shot(page, "tv-only-old");
check("nothing new: calm words, and they say that something is still open", /^2 problems still open$/.test(t.h1) && !/critical|warning/.test(t.tone) && /the oldest for 21 days: (Rack|Garage) and (Rack|Garage)/.test(t.sub), JSON.stringify(t));
check("the sign in front keeps the colour and shape of the worst of them", /critical/.test(t.mark), t.mark);
check("no tile calls out about it either", (await page.locator(".kpi.critical, .kpi.warning").count()) === 0);
await ctx.close();
({ ctx, page } = await open("overview", 1366, 768)); t = await head(page); await shot(page, "over-only-old");
check("the Overview says the same", /^2 problems still open$/.test(t.h1) && /Nothing new in the last three days/.test(await page.locator(".attention").innerText()), JSON.stringify(t));
await ctx.close();

// ---- the power goes -------------------------------------------------------------------------------------------------------
cut = true;
await until(async () => (await active()).some((a) => a.key === "on-battery" && a.severity === "critical"));
({ ctx, page } = await open("tv")); t = await head(page); await shot(page, "tv-power-cut");
check("a power cut is the headline at once, with the time that is left", /^Power cut: the UPS is running on battery$/.test(t.h1) && /critical/.test(t.tone) && /about 28 min left/.test(t.sub), JSON.stringify(t));
await ctx.close();

// ---- sizes ------------------------------------------------------------------------------------------------------------------
for (const [w, h, least] of [[1366, 768, 17], [1280, 720, 15.9], [2560, 1440, 31.9], [3840, 2160, 47.9], [1080, 1920, 22], [768, 1024, 14]]) {
  ({ ctx, page } = await open("tv", w, h)); m = await measure(page); await shot(page, `tv-${w}x${h}`);
  check(`${w}x${h}: all of it fits, at a size to match`, m.scroll <= 1 && m.cut === 0 && m.wide === 0 && m.small[0] >= least && /Shed/.test(m.text), JSON.stringify({ ...m, text: undefined }));
  await ctx.close();
}
// forty devices: the ones that are fine by name
const more = Array.from({ length: 33 }, (_, i) => `Room ${String(i + 1).padStart(2, "0")}`);
for (const id of more) await api("POST", "/api/instances", { moduleId: "netcheck", instanceId: id, config: { targets: `Self | tcp | 127.0.0.1:${PORT}` }, pollIntervalSec: 30 });
await until(async () => (await api("GET", "/api/instances")).data.every((i) => i.status === "connected" || i.instanceId === "Rack"));
({ ctx, page } = await open("tv")); m = await measure(page); await shot(page, "tv-forty");
check("forty devices: the troubled ones have a line, the others are named", m.cut === 0 && m.small[0] >= 23.9 && ["Garage", "Rack", "UPS", "Room 01", "Room 33", "Attic"].every((n) => m.text.includes(n)) && /more are fine/.test(m.text), JSON.stringify({ ...m, text: m.text.slice(0, 160) }));
await ctx.close();
for (const id of more) await api("DELETE", `/api/instances/${encodeURIComponent(id)}`);

// ---- the same mark on every page ---------------------------------------------------------------------------------------------
({ ctx, page } = await open("instances", 1366, 768)); await shot(page, "devices-1366");
const dev = await page.evaluate(() => [...document.querySelectorAll("section.inst")].map((s) => ({ name: s.querySelector(".name").textContent, dot: s.querySelector(".card-title .dot").className, right: s.querySelector(".name").getBoundingClientRect().right, box: s.getBoundingClientRect().right })));
const mark = (n) => dev.find((d) => d.name === n)?.dot ?? "";
check("a device with a problem is not green on the Devices page", /critical/.test(mark("Rack")) && /critical/.test(mark("Garage")) && /critical/.test(mark("UPS")) && /connected/.test(mark("Attic")), JSON.stringify(dev.map((d) => [d.name.slice(0, 9), d.dot])));
check("a long name stays inside its own tile", dev.every((d) => d.right <= d.box), JSON.stringify(dev.find((d) => d.right > d.box) ?? "all"));
check("seven closed devices fit on a laptop", (await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)) <= 0, String(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)));
await ctx.close();
const over = await open("overview");
const marks = await over.page.evaluate(() => Object.fromEntries([...document.querySelectorAll(".drow")].map((r) => [r.querySelector("b").textContent, r.querySelector(".dot").className])));
check("and has the same mark on the Overview", dev.every((d) => marks[d.name] === d.dot), JSON.stringify(marks));
await over.ctx.close();

// ---- the search lands on the thing itself ---------------------------------------------------------------------------------------
({ ctx, page } = await open("overview", 1366, 768, true));
const seek = async (what, row) => {
  await page.keyboard.press("Control+k"); await page.keyboard.type(what); await page.waitForTimeout(250); await page.keyboard.press("Enter");
  const el = page.locator(`[data-row="${row}"]`);
  await until(async () => (await el.count()) > 0, 6000); await page.waitForTimeout(700);
  return (await el.count()) ? el.evaluate((e) => { const b = e.getBoundingClientRect(); return { seen: b.top >= 0 && b.bottom <= innerHeight, marked: e.classList.contains("flash") }; }) : null;
};
let hit = await seek("vault", "storage:vault@pve");
check("looking for a volume ends at its row, in view and marked", hit?.seen && hit.marked, JSON.stringify(hit));
const disks = page.locator(".section-head", { hasText: "Disks" });
check("disks that are all fine start as one closed line", (await disks.getAttribute("aria-expanded")) === "false");
hit = await seek("TVDISK01", "disk:/dev/sda@pve"); await shot(page, "find-disk");
check("a disk by its serial number, also when its section was closed", hit?.seen && hit.marked, JSON.stringify(hit));
await api("POST", "/api/alerts/ack", { key: "check-down:Door", instanceId: "Garage", hours: null });
const id = (await active()).find((a) => a.key === "check-down:Door").id;
await page.waitForTimeout(1500);
hit = await seek("door not responding", `alert:${id}`);
check("a problem somebody acknowledged is found too", hit?.seen === true, JSON.stringify(hit));
await ctx.close();

// ---- alerts on a phone ------------------------------------------------------------------------------------------------------------
({ ctx, page } = await open("alerts", 390, 844, true)); await shot(page, "alerts-phone");
const phone = await page.evaluate(() => { const r = document.querySelector("table.alerts tbody tr"), box = (s) => r.querySelector(s).getBoundingClientRect(); return { labels: getComputedStyle(r.querySelector("[data-label]"), "::before").content, title: box(".a-what").top, where: box(".a-where").top, since: box(".a-since").top, side: document.documentElement.scrollWidth - innerWidth }; });
check("on a phone an alert reads like a note: the problem, then where and since when, without column names", phone.labels === "none" && phone.title < phone.where && Math.abs(phone.where - phone.since) < 6 && phone.side <= 1, JSON.stringify(phone));
await ctx.close();

// ---- guests on a phone --------------------------------------------------------------------------------------------------------------
({ ctx, page } = await open("instances", 390, 844, true));
await page.locator("section.inst", { hasText: "Rack" }).locator("button.card-title").click(); await page.waitForTimeout(900); await shot(page, "guests-phone");
const guest = page.locator('tr[data-row="100"]');
const shut = await guest.evaluate((r) => ({ h: Math.round(r.getBoundingClientRect().height), buttons: [...r.querySelectorAll(".actions .btn")].filter((b) => b.getClientRects().length).length, text: r.innerText.replace(/\s+/g, " ") }));
await guest.locator(".guest-name").click(); await page.waitForTimeout(300); await guest.scrollIntoViewIfNeeded(); await shot(page, "guest-phone-open");
const wide = await guest.evaluate((r) => ({ buttons: [...r.querySelectorAll(".actions .btn")].filter((b) => b.getClientRects().length).length, side: document.documentElement.scrollWidth - innerWidth }));
check("a guest on a phone is two short lines, and its buttons appear when it is opened", shut.h <= 90 && shut.buttons === 0 && /router/.test(shut.text) && wide.buttons >= 3 && wide.side <= 1, JSON.stringify({ shut, wide }));
await ctx.close();

check("no browser errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close(); await stop(); pve.close(); nis.close();
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
