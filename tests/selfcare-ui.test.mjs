// Settings > Lumina itself, the nightly copies, the year view of a chart, and a menu that never hides a page.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakePve } from "./helpers/pve-fake.mjs";
const { chromium } = createRequire(ROOT + "/")("playwright-core");
const D = createRequire(ROOT + "/packages/core/package.json")("better-sqlite3");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(200); } return false; };

const web = http.createServer((q, s) => {
  if (q.url === "/u/package.json") return s.end('{"version":"99.0.0"}');
  if (q.url === "/u/CHANGELOG.md") return s.end("# C\n\n## 99.0.0 — 2027-01-01\n**Better charts**\n- *Everything* is `new` <img src=x onerror=alert(1)>\n");
  s.end("ok");
});
await new Promise((r) => web.listen(0, "127.0.0.1", r));
const web0 = `http://127.0.0.1:${web.address().port}`;
const pve = await fakePve({ guests: [{ vmid: 101, name: "web", status: "running" }] });
const PORT = 3992, PW = "correct horse battery", base = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), "lumina-careui-"));
const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: dir, LUMINA_TLS: "off", LOG_LEVEL: "error", LUMINA_RESTART: "1", LUMINA_UPDATE_URL: `${web0}/u`, LUMINA_UI_DIR: ROOT + "/packages/ui/dist" }, stdio: ["ignore", "ignore", "inherit"] });
process.on("exit", () => child.kill()); // also when a check throws
await until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } });
let cookie = "";
const api = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get("set-cookie"); if (sc && !sc.startsWith("lumina_session=;")) cookie = sc.split(";")[0];
  let d = null; try { d = await res.json(); } catch { /* empty */ } return { status: res.status, data: d };
};
await api("POST", "/api/auth/setup", { username: "administrator", password: PW, setupCode: readFileSync(join(dir, "setup-code"), "utf8").trim() });
await api("POST", "/api/instances", { moduleId: "proxmox", instanceId: "Rack", config: pve.config(), pollIntervalSec: 5 });
await until(async () => (await api("GET", "/api/instances")).data[0]?.data?.guests?.length === 1);
{
  // 200 days of history, with a gap of a month in the middle
  const db = new D(join(dir, "lumina.db"));
  db.prepare("INSERT OR IGNORE INTO series (instance_id, key) VALUES ('Rack', 'cpu:pve')").run();
  const { id } = db.prepare("SELECT id FROM series WHERE instance_id = 'Rack' AND key = 'cpu:pve'").get(), today = Math.floor(Date.now() / 86400_000);
  for (let i = 1; i <= 200; i++) if (i < 80 || i > 110) db.prepare("INSERT OR REPLACE INTO sample_days VALUES (?, ?, ?, ?, ?)").run(id, today - i, 20 + (i % 30), 5, 60);
  db.prepare("INSERT OR REPLACE INTO samples VALUES (?, ?, ?)").run(id, Math.floor(Date.now() / 60000) * 60 - 120, 30);
  db.close();
}
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const errors = [];
const open = async (hash, w = 1440, h = 900, signedIn = true) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  if (signedIn) await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: base }]);
  const page = await ctx.newPage(); page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/#/${hash}`, { waitUntil: "networkidle" }); await page.waitForTimeout(700);
  return { ctx, page };
};
const text = (p) => p.locator("#root").innerText();

let { ctx, page } = await open("settings/care");
let t = await text(page);
check("it says how Lumina is doing", /Running for/.test(t) && /Memory\s+[\d.]+ MB/.test(t) && /Its disk\s+[\d.]+ GB of [\d.]+ GB free/.test(t), t.match(/How it is doing[\s\S]{0,200}/)?.[0].replace(/\s+/g, " "));
check("and how long each device takes to answer", /Rack\s+5\.0 s\s+\d+ ms/.test(t));
await page.getByLabel("Address to call").fill(`${web0}/api/push/key`);
await page.getByRole("button", { name: "Try and save" }).click();
check("a sign of life can be set up, and only where it goes is shown", await until(async () => /last call/.test(await text(page)) && !/api\/push\/key/.test(await text(page)), 8000));
check("looking for new versions is off until it is switched on", !(await page.getByRole("checkbox", { name: /Look once a day/ }).isChecked()) && !/99\.0\.0/.test(await text(page)));
await page.getByRole("checkbox", { name: /Look once a day/ }).click();
check("switched on, it shows what is new", await until(async () => /Version 99\.0\.0 is available/.test(await text(page)) && /Better charts/.test(await text(page)), 8000));
check("text from the changelog stays text", (await page.locator(".news img").count()) === 0 && /<img src=x/.test(await text(page)) && (await page.locator(".news code").innerText()) === "new");
await page.reload({ waitUntil: "networkidle" }); await page.waitForTimeout(600);
check("the top bar mentions it", (await page.getByRole("link", { name: "99.0.0 available" }).count()) === 1);
await ctx.close();

// the menu
for (const w of [1330, 1440, 1536, 1700, 1920]) {
  ({ ctx, page } = await open("overview", w));
  const r = await page.evaluate(() => { const n = document.querySelector(".nav"); const box = n.getBoundingClientRect(); return { hidden: n.scrollWidth - n.clientWidth, out: [...n.children].filter((c) => c.getBoundingClientRect().right > innerWidth + 1).length, count: n.children.length, wide: document.documentElement.scrollWidth - innerWidth, x: box.width }; });
  check(`every page is in the menu at ${w} px`, r.hidden <= 0 && r.out === 0 && r.count === 9 && r.wide <= 1, JSON.stringify(r));
  await ctx.close();
}

// on a phone the pages are at the bottom, and the rest behind "More"
({ ctx, page } = await open("overview", 390, 844));
const bar = page.getByRole("navigation", { name: "Pages" });
let b = await page.evaluate(() => { const n = document.querySelector(".tabbar").getBoundingClientRect(), top = document.querySelector(".topbar").getBoundingClientRect(); return { bottom: Math.round(innerHeight - n.bottom), top: top.height, small: [...document.querySelectorAll(".tabbar button")].filter((x) => x.offsetHeight < 44 || x.offsetWidth < 44).length, wide: document.documentElement.scrollWidth - innerWidth }; });
check("on a phone there is one slim row on top and the pages are at the bottom", b.bottom === 0 && b.top <= 60 && b.small === 0 && b.wide <= 0 && (await bar.getByRole("button").count()) === 5, JSON.stringify(b));
await bar.getByRole("button", { name: "Alerts" }).click(); await page.waitForTimeout(500);
check("a tab opens its page", /#\/alerts/.test(page.url()) && (await bar.locator("[aria-current=page]").innerText()).trim().toLowerCase() === "alerts", page.url());
await bar.getByRole("button", { name: "More" }).click(); await page.waitForTimeout(200);
const more = page.getByRole("dialog", { name: "More pages" });
check("More has all the others", (await more.getByRole("button").allInnerTexts()).join() === "Energy,Network,Maintenance,Settings,Audit log,Help", (await more.getByRole("button").allInnerTexts()).join());
await more.getByRole("button", { name: "Energy" }).click(); await page.waitForTimeout(500);
check("and then says where you are", /#\/energy/.test(page.url()) && (await more.count()) === 0 && /energy/i.test(await bar.getByRole("button").last().innerText()), await bar.getByRole("button").last().innerText());
await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(200);
check("the end of a page is not hidden behind the bar", await page.evaluate(() => { const last = [...document.querySelectorAll(".app .panel")].at(-1); return !last || last.getBoundingClientRect().bottom <= document.querySelector(".tabbar").getBoundingClientRect().top; }));
await ctx.close();

// copies
({ ctx, page } = await open("settings/backup"));
await page.getByRole("button", { name: "Make one now" }).click();
check("a copy can be made", await until(async () => (await page.getByRole("button", { name: "Go back to this" }).count()) === 1, 8000));
await page.getByRole("button", { name: "Go back to this" }).click(); await page.waitForTimeout(300);
t = await page.locator(".dialog").innerText();
check("going back says what changes and what stays", /become what they were then/.test(t) && /charts keep their history/.test(t) && /Lumina restarts/.test(t), t.replace(/\s+/g, " "));
await page.keyboard.press("Escape"); await page.waitForTimeout(200);
check("and can be called off", (await page.locator(".dialog").count()) === 0 && (await api("GET", "/health")).status === 200);
await ctx.close();
({ ctx, page } = await open("settings/backup", 390, 844));
check("it fits a phone", (await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1);
await ctx.close();

// a year
({ ctx, page } = await open("instances/Rack"));
const card = page.locator(".inst").first();
if ((await card.locator("button.section-head", { hasText: "History" }).count()) === 0) { await card.locator("button").first().click(); await page.waitForTimeout(400); }
await card.locator("button.section-head", { hasText: "History" }).click();
await page.waitForTimeout(500);
const pick = async (name) => { const s = page.getByLabel("What to show"); if (await s.count()) await s.selectOption({ label: name }); else await page.locator(".chip", { hasText: name }).first().click(); };
await pick("CPU · pve");
await page.getByRole("button", { name: "1y", exact: true }).click();
const svg = page.locator("svg[aria-label*='last year']");
await until(async () => (await svg.count()) === 1, 5000);
const months = (await svg.locator("text.axis").allTextContents()).filter((x) => /^[A-Z][a-z]{2}( \d{4})?$/.test(x));
check("a year is drawn with months under it", months.length >= 4, months.join(", "));
check("a month without readings is a gap, not a line", (await svg.locator("path.plot-line").count()) === 2, String(await svg.locator("path.plot-line").count()));
const box = await svg.boundingBox(); await svg.hover({ position: { x: box.width * 0.6, y: 60 } }); await page.waitForTimeout(150);
t = await page.locator(".tip").innerText();
check("a point is named by its day, with the lowest and highest of that day", /[A-Z][a-z]{2} \d+, \d{4}|\d+ [A-Z][a-z]{2} \d{4}/.test(t) && !/\d\d:\d\d/.test(t) && /5\.?0?% to 60/.test(t), t.replace(/\s+/g, " "));
await ctx.close();
check("no browser errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close();
child.kill("SIGTERM"); await new Promise((x) => child.on("exit", x));
pve.close(); web.close(); web.closeAllConnections?.();
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
