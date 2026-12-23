// One box finds everything: devices, guests by name, number or address, disks, monitors, pages, settings and actions. What a visitor
// may not see or do is not offered to them, and nothing dangerous is one Enter away.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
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

const pve = await fakePve({
  guests: [{ vmid: 101, name: "web-shop", status: "running", cpu: 0.2 }, { vmid: 107, name: "mail", status: "stopped" }, { vmid: 210, name: "shop-db", status: "running" }, ...Array.from({ length: 12 }, (_, i) => ({ vmid: 300 + i, name: `lab-${i}`, status: "stopped" }))],
  storages: [{ type: "storage", id: "storage/pve/vault", storage: "vault", node: "pve", plugintype: "dir", content: "images", status: "available", disk: 40e9, maxdisk: 100e9, shared: 0 }],
  disks: [{ devpath: "/dev/sda", model: "FAKE", serial: "TESTDISK01", size: 1e12, type: "hdd", health: "PASSED" }],
});
const PORT = 3971, PW = "correct horse battery";
const dir = mkdtempSync(join(tmpdir(), "lumina-find-"));
const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: dir, LUMINA_TLS: "off", LOG_LEVEL: "error", LUMINA_STARTUP_GRACE_SECONDS: "0", LUMINA_DOWN_AFTER_SECONDS: "0", LUMINA_UI_DIR: ROOT + "/packages/ui/dist" }, stdio: ["ignore", "ignore", "inherit"] });
process.on("exit", () => child.kill()); // also when a check throws
const base = `http://127.0.0.1:${PORT}`;
await until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } });
let cookie = "";
const api = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get("set-cookie"); if (sc && !sc.startsWith("lumina_session=;")) cookie = sc.split(";")[0];
  let d = null; try { d = await res.json(); } catch { /* empty */ } return { status: res.status, data: d };
};
await api("POST", "/api/auth/setup", { username: "boss", password: PW, setupCode: readFileSync(join(dir, "setup-code"), "utf8").trim() });
await api("POST", "/api/instances", { moduleId: "proxmox", instanceId: "Rack", config: pve.config(), pollIntervalSec: 5 });
await until(async () => (await api("GET", "/api/instances")).data[0]?.data?.guests?.length === 15);

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const errors = [];
const open = async (signedIn, w = 1600, h = 900) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  if (signedIn) await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: base }]);
  const page = await ctx.newPage(); page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/#/overview`, { waitUntil: "networkidle" }); await page.waitForTimeout(900);
  return { ctx, page };
};
const box = (p) => p.getByRole("combobox", { name: /Find a device/ });
const rows = async (p) => (await p.locator(".finder-row").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
const type = async (p, q) => { await box(p).fill(q); await p.waitForTimeout(120); return rows(p); };

let { ctx, page } = await open(true);
await page.keyboard.press("Control+k");
check("Ctrl K opens it with the cursor in the box", (await box(page).count()) === 1 && (await box(page).evaluate((e) => e === document.activeElement)));
let r = await rows(page);
check("before anything is typed it offers the pages", r.some((x) => /^Devices/.test(x)) && r.some((x) => /^Energy/.test(x)), r.join(" | "));
r = await type(page, "shop");
check("a guest is found by part of its name, the best match first", /^web-shop/.test(r.find((x) => /shop/.test(x))) || /^shop-db/.test(r[0]), r.slice(0, 3).join(" | "));
check("...with what and where it is", r.some((x) => /web-shop\s*VM 101 · pve · running/.test(x)), r.join(" | "));
r = await type(page, "210");
check("by its number", /^shop-db/.test(r[0]), r[0]);
r = await type(page, "testdisk01");
check("a disk by its serial number", /^\/dev\/sda/.test(r[0]), r[0]);
r = await type(page, "vault");
check("a storage volume, with how full it is", /^vault\s*40% of/.test(r[0]), r[0]);
r = await type(page, "certificate");
check("a part of Settings by what it is about", /^Server and HTTPS/.test(r[0]), r[0]);
r = await type(page, "mail");
check("looking for a machine does not list ways to change it", r.length >= 1 && !r.some((x) => /Action/i.test(x) && /mail/.test(x)), r.join(" | "));
r = await type(page, "start mail");
check("'start' and a name offers to start it", /^Start mail/.test(r[0]), r[0]);
r = await type(page, "stop web");
check("stopping is not offered here: that asks for the name on its own card", !r.some((x) => /^Stop/.test(x)), r.join(" | "));
r = await type(page, "zzzz");
check("nothing found is said in words", r.length === 0 && /Nothing here is called/.test(await page.locator(".finder").innerText()));

await type(page, "lab 7");
await page.keyboard.press("Enter");
await page.waitForTimeout(1200);
check("Enter opens the guest's row, also one that is folded away because it is always off", /#\/instances\/Rack\/307/.test(page.url()) && (await page.locator('tr[data-row="307"]').count()) === 1, page.url());
check("the others that are off stay folded", (await page.locator('tr[data-row="305"]').count()) === 0 && (await page.getByRole("button", { name: /^Show \d+ that are off/ }).count()) === 1);
await page.getByRole("button", { name: /^Show \d+ that are off/ }).click();
check("and can be shown", (await page.locator('tr[data-row="305"]').count()) === 1);
await page.keyboard.press("Control+k");
r = await rows(page);
check("where you went last is offered first next time", /^lab-7/.test(r[0]), r[0]);
await type(page, "dev"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowUp"); await page.keyboard.press("Escape");
check("Escape closes it", (await page.locator(".finder").count()) === 0);

await page.keyboard.press("Control+k"); await type(page, "start mail"); await page.keyboard.press("Enter");
check("the action really starts the guest", await until(async () => (pve.state.posts ?? []).some((p) => /\/qemu\/107\/status\/start$/.test(p)), 5000), JSON.stringify(pve.state.posts));
await page.waitForTimeout(400);
await page.keyboard.press("Control+k"); await type(page, "dark press"); await page.keyboard.press("Enter"); await page.waitForTimeout(200);
check("a theme can be picked from it", (await page.evaluate(() => document.documentElement.dataset.theme)) === "dark");
await ctx.close();

({ ctx, page } = await open(false));
await page.getByRole("button", { name: "Find anything" }).click();
r = await type(page, "start mail");
check("a visitor is not offered actions", !r.some((x) => /^Start/.test(x)), r.join(" | "));
r = await type(page, "testdisk01");
check("and finds nothing by a serial number", r.length === 0, r.join(" | "));
r = await type(page, "users");
check("nor Settings", !r.some((x) => /^Users/.test(x)), r.join(" | "));
await ctx.close();

({ ctx, page } = await open(false, 390, 844));
await page.getByRole("button", { name: "Find anything" }).click();
await type(page, "shop");
check("on a phone it fits, with rows large enough for a finger", (await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1 && (await page.locator(".finder-row").first().evaluate((e) => e.offsetHeight)) >= 44);
await ctx.close();
check("no browser errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close();
child.kill("SIGTERM"); await new Promise((x) => child.on("exit", x));
pve.close();
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
