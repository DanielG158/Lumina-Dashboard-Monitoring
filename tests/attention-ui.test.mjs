// The wall answers "does anyone have to do something?": only problems nobody has reacted to turn it amber or red. What is known stays
// in sight in one quiet line, notes are only counted, guests that are always off do not fill the screen, and each column of the
// Overview shows as much as it has room for.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import net from "node:net";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakePve } from "./helpers/pve-fake.mjs";
const { chromium } = createRequire(ROOT + "/")("playwright-core");

let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(250); } return false; };

const running = [["Shop", 0.6, 4], ["Files", 0.3, 2], ["Mail", 0.05, 2], ["Tiny", 0.9, 1]].map(([name, cpu, maxcpu], i) => ({ vmid: 100 + i, name, status: "running", cpu, maxcpu }));
const idle = Array.from({ length: 30 }, (_, i) => ({ vmid: 200 + i, name: `Lab ${i + 1}`, status: "stopped" }));
const storages = Array.from({ length: 12 }, (_, i) => ({ type: "storage", id: `storage/pve/pool${i}`, storage: `pool${i}`, node: "pve", plugintype: "dir", content: "images", status: "available", disk: 10 + i * 3, maxdisk: 100, shared: 0 }));
const disks = [{ devpath: "/dev/sda", model: "FAKE", serial: "TESTDISK01", size: 1e12, type: "hdd", health: "PASSED" }];
const pve = await fakePve({ guests: [...running, ...idle], storages, disks, smart: { "/dev/sda": { type: "ata", attributes: [{ id: 5, raw: "2" }, { id: 9, raw: "9000" }] } } });
// a UPS with too much on it is a warning that can be switched on and off; on battery for two minutes it is a power cut
let heavy = true, cut = false;
const nis = net.createServer((s) => s.on("data", () => {
  for (const l of [`MODEL    : Fake\n`, `STATUS   : ${cut ? "ONBATT" : "ONLINE"}\n`, `TONBATT  : ${cut ? 120 : 0} Seconds\n`, `LOADPCT  : ${heavy ? "090.0" : "020.0"} Percent\n`, `BCHARGE  : 100.0 Percent\n`, `TIMELEFT : 30.0 Minutes\n`]) { const b = Buffer.from(l), h = Buffer.alloc(2); h.writeUInt16BE(b.length); s.write(Buffer.concat([h, b])); }
  s.end(Buffer.alloc(2));
})).listen(0, "127.0.0.1");

const PORT = 3974, PW = "correct horse battery";
const dir = mkdtempSync(join(tmpdir(), "lumina-attn-"));
const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: dir, LUMINA_TLS: "off", LOG_LEVEL: "error", LUMINA_STARTUP_GRACE_SECONDS: "0", LUMINA_DOWN_AFTER_SECONDS: "0", LUMINA_UI_DIR: ROOT + "/packages/ui/dist" }, stdio: ["ignore", "ignore", "inherit"] });
const base = `http://127.0.0.1:${PORT}`;
await until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } });
let cookie = "";
const api = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get("set-cookie"); if (sc && !sc.startsWith("lumina_session=;")) cookie = sc.split(";")[0];
  let d = null; try { d = await res.json(); } catch { /* empty */ }
  return { status: res.status, data: d };
};
await api("POST", "/api/auth/setup", { username: "boss", password: PW, setupCode: readFileSync(join(dir, "setup-code"), "utf8").trim() });
await api("POST", "/api/instances", { moduleId: "proxmox", instanceId: "Rack", config: pve.config(), pollIntervalSec: 5 });
await api("POST", "/api/instances", { moduleId: "apcupsd", instanceId: "UPS", config: { host: "127.0.0.1", port: nis.address().port }, pollIntervalSec: 2 });
await api("POST", "/api/instances", { moduleId: "netcheck", instanceId: "Checks", config: { targets: "Site | tcp | 127.0.0.1:1" }, pollIntervalSec: 10 });
const active = async () => (await api("GET", "/api/alerts")).data.active;
check("a warning, a critical alert and a note are open", await until(async () => { const a = await active(); return a.some((x) => x.severity === "critical") && a.some((x) => x.key === "high-load") && a.some((x) => x.key.startsWith("disk-defects:")); }, 40000), JSON.stringify((await active()).map((a) => [a.severity, a.key])));

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const errors = [];
const open = async (hash, { w = 1920, h = 1080, signedIn = true } = {}) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  if (signedIn) await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: base }]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/#/${hash}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  return { ctx, page };
};
const h1 = (page) => page.locator(".banner h1").innerText();
const tone = (page) => page.locator(".banner").getAttribute("class");
const badge = async (page) => ((await page.locator(".nav .badge").count()) ? page.locator(".nav .badge").first().innerText() : "");

let { ctx, page } = await open("overview");
check("one critical problem: the headline is the problem and where it is", /critical/.test(await tone(page)) && /^Site is not responding on Checks$/.test(await h1(page)), await h1(page));
check("the badge counts the two problems, not the note", (await badge(page)) === "2", await badge(page));
check("the panel says how many notes there are", /2 NEW · 1 NOTE/i.test(await page.locator(".attention h2").innerText()), await page.locator(".attention h2").innerText());
let text = await page.locator("body").innerText();
check("thirty guests that are always off are one line, not thirty", /30 are off, as usual/.test(text) && !/Lab 1\b/.test(text), (text.match(/[^\n]*as usual/) ?? [""])[0]);
const busy = await page.locator(".busylist .n").allInnerTexts();
check("the busiest guests are listed by the work they do, not by their own percentage", busy.join() === "Shop,Tiny,Files,Mail", busy.join());
check("no containers: no empty count for them", !/containers running/.test(text));
const fit = () => page.evaluate(() => ({
  scroll: document.documentElement.scrollHeight - innerHeight,
  cut: [...document.querySelectorAll(".cols > div, .pbody")].filter((p) => p.scrollHeight > p.clientHeight + 1).length,
  sizes: [...document.querySelectorAll(".cols > div")].map((c) => Math.round(parseFloat(getComputedStyle(c).fontSize) * 10) / 10), base: parseFloat(getComputedStyle(document.querySelector(".wall, .tv")).fontSize),
  devices: document.querySelectorAll(".drow").length,
}));
let m = await fit();
check("everything fits on one screen, in text that is not squeezed", m.scroll <= 0 && m.cut === 0 && Math.min(...m.sizes) >= m.base * 0.86 - 0.1, JSON.stringify(m));
check("a long left column does not hide the devices on the right", m.devices === 3, String(m.devices));
check("a device with an open problem is not marked as fine", (await page.locator(".drow", { hasText: "Checks" }).locator(".dot").getAttribute("class")).includes("critical"));
await ctx.close();

// acknowledge both: the wall calms down, and says what is known
const ack = async (key, instanceId) => (await api("POST", "/api/alerts/ack", { key, instanceId, hours: null })).status;
check("the critical problem is acknowledged", (await ack("check-down:Site", "Checks")) === 200);
({ ctx, page } = await open("overview"));
check("only the warning is left in the headline", /warning/.test(await tone(page)) && /UPS load is high/i.test(await h1(page)) && (await badge(page)) === "1", `${await tone(page)}: ${await h1(page)}`);
check("the known problem is still listed, in one quiet line", (await page.locator(".arow.quiet").innerText()).replace(/\s+/g, " ").includes("Site is not responding · Checks known, boss"), await page.locator(".arow.quiet").innerText());
check("nor does the tile about the same thing keep shouting", !/critical|warning/.test(await page.locator(".kpi", { hasText: "Network checks" }).getAttribute("class")), await page.locator(".kpi", { hasText: "Network checks" }).getAttribute("class"));
await ack("high-load", "UPS");
await until(async () => /Nothing new/.test(await h1(page)), 8000);
check("everything known: nothing new, no alarm colour, and how many are known", /Nothing new/.test(await h1(page)) && !/warning|critical/.test(await tone(page)) && /2 known problems/.test(await page.locator(".banner .sub").innerText()) && (await badge(page)) === "", `${await h1(page)} / ${await page.locator(".banner .sub").innerText()}`);
check("the browser tab is quiet too", (await page.title()) === "Lumina", await page.title());
// a guest that stops by itself is news
pve.state.guests[1].status = "stopped";
await until(async () => /Files/.test(await h1(page)), 25000);
check("something new takes the headline at once", /warning/.test(await tone(page)) && /Files \(VM 101\) stopped/.test(await h1(page)), await h1(page));
text = await page.locator("body").innerText();
check("and is listed by name, apart from the ones that are always off", /Stopped in the last two days/.test(text) && /Files/.test(await page.locator(".chipgrid").innerText()) && /30 others are off, as usual/.test(text));
await ctx.close();

// ---- the wall display and other sizes ----
for (const [w, h, hash] of [[1920, 1080, "tv"], [1366, 768, "overview"], [2560, 1440, "tv"], [1280, 720, "tv"]]) {
  ({ ctx, page } = await open(hash, { w, h, signedIn: false }));
  m = await fit();
  check(`${hash} ${w}x${h}: fits, nothing cut off, the right column at a readable size`, m.scroll <= 0 && m.cut === 0 && m.sizes[1] >= 13, JSON.stringify(m));
  await ctx.close();
}

// ---- the Alerts page ----
({ ctx, page } = await open("alerts"));
const sections = await page.locator(".section-title").allInnerTexts();
check("the Alerts page has what is open first, then known ones and notes", /^Open/.test(await page.locator("section.panel h2").first().innerText()) && sections.includes("Known") && sections.includes("Notes"), sections.join());
const openRows = await page.locator("section.panel").first().locator("> .table-wrap tbody tr").allInnerTexts();
check("open holds only the new one", openRows.length === 1 && /Files \(VM 101\) stopped/.test(openRows[0]), openRows.join(" | "));
check("it says who acknowledged the others", /acknowledged by boss, until fixed/i.test(await page.locator("body").innerText()));
await page.getByRole("button", { name: "Undo acknowledge" }).first().click();
check("undoing it brings the problem back to open", await until(async () => (await page.locator("section.panel").first().locator("> .table-wrap tbody tr").count()) === 2, 5000));
await ctx.close();
({ ctx, page } = await open("alerts", { w: 390, h: 844, signedIn: false }));
check("on a phone nothing runs off the side", (await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1);
await ctx.close();

check("no browser errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close();
child.kill("SIGTERM"); await new Promise((r) => child.on("exit", r));
pve.close(); nis.close();
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
