// The Summary page in plain words, "Worth doing" on the Maintenance page, and setting up the report, in a real browser.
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
const DAY = 86400, now = Math.floor(Date.now() / 1000);

const got = [];
const hook = http.createServer((q, s) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { got.push(JSON.parse(b)); s.end("ok"); }); });
await new Promise((r) => hook.listen(0, "127.0.0.1", r));
const names = ["cloud", "photos", "mail", "dns", "git", "media", "wiki"];
const pve = await fakePve({ guests: names.map((name, i) => ({ vmid: 100 + i, name, status: "running", uptime: 40 * DAY })), configs: Object.fromEntries(names.map((_, i) => [100 + i, i === 1 ? { onboot: 1, agent: "1" } : { agent: "1" }])) });
const PORT = 3991, PW = "correct horse battery", base = `http://127.0.0.1:${PORT}`, dir = mkdtempSync(join(tmpdir(), "lumina-repui-"));
const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: dir, LUMINA_TLS: "off", LOG_LEVEL: "error", LUMINA_STARTUP_GRACE_SECONDS: "0", LUMINA_UI_DIR: ROOT + "/packages/ui/dist" }, stdio: ["ignore", "ignore", "inherit"] });
process.on("exit", () => child.kill());
await until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } });
let cookie = "";
const api = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get("set-cookie"); if (sc && !sc.startsWith("lumina_session=;")) cookie = sc.split(";")[0];
  let d = null; try { d = await res.json(); } catch { /* empty */ } return { status: res.status, data: d };
};
await api("POST", "/api/auth/setup", { username: "boss", password: PW, setupCode: readFileSync(join(dir, "setup-code"), "utf8").trim() });
await api("POST", "/api/instances", { moduleId: "proxmox", instanceId: "Rack", config: pve.config(), pollIntervalSec: 5 });
await until(async () => (await api("GET", "/api/instances")).data[0]?.data?.guests?.every((g) => g.setup));
{
  const db = new D(join(dir, "lumina.db")), ev = db.prepare("INSERT INTO events (instance_id, key, severity, title, detail, state, ts, resolved_ts) VALUES (?,?,?,?,NULL,'resolved',?,?)");
  ev.run("Rack", "a", "warning", "Backup of mail is old", now - 3 * DAY, now - 3 * DAY + 7200);
  ev.run("Rack", "b", "critical", "Storage is full", now - 20 * DAY, now - 20 * DAY + 600);
  db.close();
}
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const errors = [];
const open = async (hash, signedIn = true, w = 1440, h = 900) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  if (signedIn) await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: base }]);
  const page = await ctx.newPage(); page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/#/${hash}`, { waitUntil: "networkidle" }); await page.waitForTimeout(700);
  return { ctx, page };
};
const words = async (l) => (await l.innerText()).replace(/\s+/g, " ");

// ---- in plain words --------------------------------------------------------------------------------------------------
let { ctx, page } = await open("summary", false);
const short = (p) => p.getByRole("region", { name: "In short" });
await page.getByRole("button", { name: "7 days" }).click();
check("the Summary page starts with the period in plain words, for visitors too", await until(async () => /Backup of mail is old/.test(await words(short(page)).catch(() => "")), 6000), await words(short(page)).catch(() => "no panel"));
let t = await words(short(page));
check("with how long it lasted, and nothing from before the period", /Backup of mail is old Rack 2 h/.test(t) && !/Storage is full/.test(t));
check("a visitor is not told what is weak", !/Worth doing/.test(t));
await page.getByRole("button", { name: "30 days" }).click();
check("another period, another text", await until(async () => /Storage is full/.test(await words(short(page))), 6000));
await ctx.close();
({ ctx, page } = await open("summary", true, 390, 844));
t = await words(short(page));
check("signed in, it ends with what is worth doing", /Worth doing .*guests would stay off after a power cut/.test(t), t.slice(-300));
check("it fits a phone", (await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1);
await ctx.close();

// ---- worth doing -----------------------------------------------------------------------------------------------------
({ ctx, page } = await open("maintenance", false));
check("a visitor sees no suggestions on the Maintenance page", (await page.locator(".worth").count()) === 0);
await ctx.close();
({ ctx, page } = await open("maintenance"));
const worth = page.locator(".worth"), first = () => worth.locator(".advice", { hasText: "after a power cut" });
check("each suggestion is one line until it is opened", (await worth.locator(".advice").count()) >= 3 && (await worth.locator(".advice-body").count()) === 0, String(await worth.locator(".advice").count()));
check("the one that matters most is on top", /^6 guests would stay off after a power cut/.test((await worth.locator(".advice-head .what").first().innerText())));
await first().locator(".advice-head").click();
t = await words(first());
check("opened, it says why, and what to do", /do not start by themselves/.test(t) && /Start at boot/.test(t) && (await first().locator("li").count()) === 5, t.slice(0, 260));
await first().getByRole("button", { name: "Show all 6" }).click();
check("a long list can be shown whole", (await first().locator("li").count()) === 6);
await first().getByRole("button", { name: /Leave dns out/ }).click();
check("one guest can be left out of it", await until(async () => /^5 guests|^6 guests/.test(await first().locator(".what").innerText()) && !/dns/.test(await words(first())), 5000));
await first().getByRole("button", { name: "cloud", exact: true }).click(); await page.waitForTimeout(900);
check("a guest in it leads to its row", /#\/instances\/Rack\/100/.test(page.url()), page.url());
await page.goto(`${base}/#/maintenance`); await page.waitForTimeout(900);
await first().locator(".advice-head").click();
await first().getByRole("button", { name: "Not for me" }).click();
check("a suggestion can be put away for good", await until(async () => (await first().count()) === 0 && /hidden/.test(await words(worth)), 5000));
await worth.getByRole("button", { name: "Show everything again" }).click();
check("and brought back", await until(async () => (await first().count()) === 1, 5000));
await ctx.close();

// ---- the report ------------------------------------------------------------------------------------------------------
await api("POST", "/api/channels", { name: "Team chat", type: "webhook", minSeverity: "critical", enabled: true, config: { url: `http://127.0.0.1:${hook.address().port}/` } });
({ ctx, page } = await open("settings/notifications"));
await page.getByLabel("Send it").selectOption("week");
await page.getByRole("button", { name: "Save report settings" }).click(); await page.waitForTimeout(300);
check("a report that goes nowhere is not saved", /Choose where the report goes/.test(await page.locator("body").innerText()) && (await api("GET", "/api/report/settings")).data.every === "never");
await page.getByRole("checkbox", { name: "Team chat" }).check();
await page.locator("label", { hasText: /^On/ }).locator("select").selectOption("5");
await page.getByRole("button", { name: "Save report settings" }).click(); await page.waitForTimeout(500);
const s = (await api("GET", "/api/report/settings")).data;
check("every Friday at eight, to one channel", s.every === "week" && s.day === 5 && s.time === "08:00" && s.channels.length === 1, JSON.stringify(s));
got.length = 0;
await page.getByRole("button", { name: "Send one now" }).click();
check("one can be sent to see what it looks like", await until(() => got.length === 1, 5000) && /BACKUP|CAME UP AND FIXED/.test(got[0].lines.join("\n")) && got[0].kind === "report", JSON.stringify(got[0]?.title));
await ctx.close();
check("no browser errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close();
child.kill("SIGTERM"); await new Promise((x) => child.on("exit", x));
pve.close(); hook.close(); hook.closeAllConnections?.();
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
