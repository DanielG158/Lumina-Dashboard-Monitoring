// The one-time drive health setup in the iLO's settings: the button is there before an address is typed, says what is missing,
// and then shows what to paste. The iLO card says where to find it, also for a server without RAID volumes. Once it is set up
// (against a fake ssh), the card shows the drives it read and names the ones it has no reading for.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import http from "node:http";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
const { chromium } = createRequire(ROOT + "/")("playwright-core");
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// an iLO 4 whose controller passes the drives through (HBA mode): drives, but no volumes
const S = "/redfish/v1/Systems/1/SmartStorage/";
const M = (...ids) => ({ Members: ids.map((id) => ({ "@odata.id": id })) });
const routes = {
  "/redfish/v1/Systems/1/": { PowerState: "On", Model: "Fake server", Status: { Health: "OK" } },
  [S]: { Status: { Health: "OK" } },
  [S + "ArrayControllers/"]: M(S + "ArrayControllers/0/"),
  [S + "ArrayControllers/0/"]: { Model: "Fake controller", Status: { Health: "OK" }, links: { LogicalDrives: { href: S + "ArrayControllers/0/LogicalDrives/" }, PhysicalDrives: { href: S + "ArrayControllers/0/DiskDrives/" } } },
  [S + "ArrayControllers/0/LogicalDrives/"]: M(),
  [S + "ArrayControllers/0/DiskDrives/"]: M(...[0, 1, 2].map((n) => S + `ArrayControllers/0/DiskDrives/${n}/`)),
  ...Object.fromEntries(["TESTA0000001", "001730TESTAB", "TESTC0000003"].map((serial, n) => [S + `ArrayControllers/0/DiskDrives/${n}/`, { Location: `1I:1:${n + 1}`, Model: "FAKE1200", SerialNumber: serial, CapacityGB: 1200, MediaType: "HDD", InterfaceType: "SAS", Status: { Health: "OK" }, CurrentTemperatureCelsius: 35 }])),
};
const ilo = http.createServer((q, s) => { q.resume(); q.on("end", () => { s.writeHead(200, { "content-type": "application/json" }); s.end(JSON.stringify(routes[q.url] ?? { Members: [] })); }); }).listen(0, "127.0.0.1");
await new Promise((r) => ilo.once("listening", r));

const PORT = 3973, PW = "correct horse battery";
const dir = mkdtempSync(join(tmpdir(), "lumina-smart-ui-"));
// the server behind it: one plain drive, one that reports two numbers as its serial, and nothing about the third
const smart = (serial, defects) => ({ device: { protocol: "SCSI" }, scsi_model_name: "FAKE1200", serial_number: serial, smart_status: { passed: true }, temperature: { current: 35 }, power_on_time: { hours: 21000 }, scsi_grown_defect_list: defects, scsi_error_counter_log: { read: { total_uncorrected_errors: 0, gigabytes_processed: "1000" }, write: { total_uncorrected_errors: 0, gigabytes_processed: "1000" } } });
const bin = join(dir, "bin");
mkdirSync(bin);
writeFileSync(join(bin, "reply"), JSON.stringify({ lumina: 1, host: "serverx", drives: [{ via: "direct", device: "/dev/sda", smart: smart("TESTA0000001", 0) }, { via: "direct", device: "/dev/sdb", smart: smart("001730TESTAB        0EHTESTAB", 3) }] }));
writeFileSync(join(bin, "ssh"), `#!/bin/sh\ncat ${join(bin, "reply")}\n`);
chmodSync(join(bin, "ssh"), 0o755);
const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PORT: String(PORT), LUMINA_DATA: dir, LUMINA_TLS: "off", LOG_LEVEL: "error", LUMINA_STARTUP_GRACE_SECONDS: "0", LUMINA_DOWN_AFTER_SECONDS: "0", LUMINA_UI_DIR: ROOT + "/packages/ui/dist" }, stdio: ["ignore", "ignore", "inherit"] });
const base = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ } await sleep(300); }
const post = (path, body, cookie) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const first = await post("/api/auth/setup", { username: "boss", password: PW, setupCode: readFileSync(join(dir, "setup-code"), "utf8").trim() });
const cookie = (first.headers.get("set-cookie") ?? "").split(";")[0];
const added = await post("/api/instances", { moduleId: "ilo4", instanceId: "ServerX", config: { host: `http://127.0.0.1:${ilo.address().port}`, username: "u", password: "p", verifyTls: false }, pollIntervalSec: 10 }, cookie);
check("the iLO is added", added.ok, String(added.status));
let drives = 0;
for (let i = 0; i < 80 && !drives; i++) { drives = (await (await fetch(`${base}/api/instances`)).json())[0]?.data?.storage?.drives?.length ?? 0; await sleep(500); }
check("it lists its drives and no volume", drives === 3, String(drives));

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const errors = [];
const open = async (signedIn, w = 1300, h = 1000) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  if (signedIn) await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: base }]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/#/instances`);
  await page.waitForSelector("text=ServerX");
  return { ctx, page };
};
const openCard = async (page) => { const t = page.locator("#inst-ServerX .card-title"); if ((await t.getAttribute("aria-expanded")) !== "true") await t.click(); await sleep(800); };

let { ctx, page } = await open(true);
const card = () => page.locator("#inst-ServerX");
await openCard(page);
check("the card has a Drive health section although there is no RAID volume", /Drive health/.test(await card().innerText()));
await card().getByText("Drive health", { exact: true }).first().click();
await sleep(400);
const hint = await card().innerText();
check("it says where the setup is, and does not blame a RAID controller", /press Edit at the top of this card/i.test(hint) && /Show the server setup/.test(hint) && !/RAID controller keeps/.test(hint));

await card().getByRole("button", { name: "Edit", exact: true }).click();
const show = page.getByRole("button", { name: "Show the server setup" });
await show.waitFor({ timeout: 5000 }).catch(() => undefined);
check("the setup button is there before an address is typed", (await show.count()) === 1 && (await show.isVisible()));
await show.click();
check("pressing it then says what is missing, next to it", /Type the server's address/.test(await page.locator('form.add [role="alert"]').innerText()));
check("and makes no SSH key yet", !existsSync(join(dir, "ssh")));
const field = page.locator('label:has-text("Server address, for drive health") input');
await field.fill("127.0.0.1");
check("typing an address clears the message", (await page.locator('form.add [role="alert"]').count()) === 0);
await show.click();
await page.waitForSelector(".ssh-setup pre");
const text = await page.locator(".ssh-setup pre").innerText();
check("with an address it shows what to paste, limited to the read-only script", /lumina-smart/.test(text) && /restrict,from=/.test(text));
await field.fill("root@bad host");
await show.click();
await page.waitForSelector('form.add [role="alert"]');
check("a wrong address is explained next to the button", (await page.locator('form.add [role="alert"]').innerText()).length > 10, await page.locator('form.add [role="alert"]').innerText());
if (process.env.SHOT) { await field.fill(""); await show.click(); await show.scrollIntoViewIfNeeded(); await page.screenshot({ path: process.env.SHOT }); }
await ctx.close();

({ ctx, page } = await open(true));
await openCard(page);
await card().getByRole("button", { name: "Edit", exact: true }).click();
await page.locator('label:has-text("Server address, for drive health") input').fill("127.0.0.1");
await page.getByRole("button", { name: "Save changes" }).click();
let st = null;
for (let i = 0; i < 80 && !st?.smartRead?.matched; i++) { st = (await (await fetch(`${base}/api/instances`)).json())[0]?.data?.storage; await sleep(500); }
check("after saving, the drives are read, also the one whose serial field holds two numbers", st?.smartRead?.matched === 2 && st.drives.find((x) => x.location === "1I:1:2")?.smart?.defects === 3, JSON.stringify(st?.smartRead));
await page.reload(); await page.waitForSelector("text=ServerX"); await openCard(page);
await page.waitForFunction(() => /No reading from the server/.test(document.body.innerText), null, { timeout: 8000 }).catch(() => undefined);
const after = await card().innerText();
check("the card names the drive it has no reading for, and only that one", /No reading from the server for bay 1I:1:3:/.test(after), (after.match(/No reading[^\n]*/) ?? ["not shown"])[0]);
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace(".png", "-after.png"), fullPage: true });
await ctx.close();

({ ctx, page } = await open(true, 390, 844));
await openCard(page);
await card().getByRole("button", { name: "Edit", exact: true }).click();
await page.getByRole("button", { name: "Show the server setup" }).scrollIntoViewIfNeeded();
check("on a phone the button is there too and nothing runs off the side", (await page.getByRole("button", { name: "Show the server setup" }).isVisible()) && (await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)));
await ctx.close();

({ ctx, page } = await open(false));
await openCard(page);
check("someone who is not signed in sees neither the hint nor Edit", !/not set up/i.test(await card().innerText()) && (await card().getByRole("button", { name: "Edit", exact: true }).count()) === 0);
await ctx.close();
check("no browser errors", errors.length === 0, errors.slice(0, 3).join(" | "));

await browser.close();
child.kill("SIGTERM"); await new Promise((r) => child.on("exit", r));
ilo.close();
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
