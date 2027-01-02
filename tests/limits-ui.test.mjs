// Time limits of VMs in a real browser: the dialog with what Lumina still has to be allowed, the commands, the dates, the list on the
// Maintenance page, keeping and deleting, and what an operator, a visitor and a phone get to see. SHOTS=<folder> saves pictures.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { powerPve, viewOnly } from "./helpers/pve-power-fake.mjs";
import { fakeSmtp } from "./helpers/smtp-fake.mjs";
const { chromium } = createRequire(ROOT + "/")("playwright-core");
const Database = createRequire(ROOT + "/packages/core/package.json")("better-sqlite3");

let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(200); } return false; };
const now = () => Math.floor(Date.now() / 1000), DAY = 86400;
const names = ["portal-dev", "portal-test", "billing-dev", "old-crm", "demo-may", "db-prod", "mail-prod", "web-prod"];
const fake = await powerPve({ vms: [...names.map((name, i) => ({ vmid: 101 + i, name, ...(i === 0 ? { agent: {} } : {}), conf: { onboot: name.endsWith("prod") ? 1 : 0 } })), { vmid: 200, name: "proxy", type: "lxc" }], access: viewOnly(), taskMs: 700, jobs: [{ id: "nightly", enabled: 1, schedule: "02:00", storage: "local", mode: "snapshot", vmid: "101,106,107,108" }] });
const dir = mkdtempSync(join(tmpdir(), "lumina-limu-")), PORT = 3994, base = `http://127.0.0.1:${PORT}`, data = join(dir, "data");
const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: data, LUMINA_TLS: "off", LUMINA_UI_DIR: ROOT + "/packages/ui/dist", LOG_LEVEL: "error", LUMINA_LIMIT_SECONDS: "1", LUMINA_CONFIRM_SECONDS: "0", LUMINA_CLEAR_SECONDS: "0", LUMINA_STARTUP_GRACE_SECONDS: "0" }, stdio: "ignore" });
process.on("exit", () => child.kill()); // also when a check throws
await until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } });
const api = async (method, path, { j, body } = {}) => {
  const res = await fetch(base + path, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(j?.cookie ? { cookie: j.cookie } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = res.headers.get("set-cookie"); if (sc && j && !sc.startsWith("lumina_session=;")) j.cookie = sc.split(";")[0];
  let d = null; try { d = await res.json(); } catch { /* empty */ }
  return { status: res.status, data: d };
};
const admin = { cookie: "" }, op = { cookie: "" };
await api("POST", "/api/auth/setup", { j: admin, body: { username: "boss", password: "correct horse battery", setupCode: readFileSync(join(data, "setup-code"), "utf8").trim() } });
await api("POST", "/api/users", { j: admin, body: { username: "helper", password: "operator pass 123", role: "operator" } });
await api("POST", "/api/auth/login", { j: op, body: { username: "helper", password: "operator pass 123" } });
await api("POST", "/api/instances", { j: admin, body: { moduleId: "proxmox", instanceId: "Prox-dev", config: fake.config(), pollIntervalSec: 5 } });
const guests = async () => (await api("GET", "/api/instances", { j: admin })).data[0]?.data?.guests ?? [];
await until(async () => (await guests()).length === 9 && (await guests())[0].setup);

const smtp = await fakeSmtp();
const browser = await chromium.launch({ args: ["--no-sandbox"] }), errors = [];
const SHOTS = process.env.SHOTS;
async function open(j, hash, { w = 1440, h = 1000, theme } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, ...(w < 700 ? { hasTouch: true, isMobile: true } : {}), locale: "en-GB", permissions: ["clipboard-read", "clipboard-write"] });
  if (j?.cookie) await ctx.addCookies([{ name: "lumina_session", value: j.cookie.split("=")[1], url: base }]);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(e.message)); p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  if (theme) await p.addInitScript((t) => localStorage.setItem("lumina:theme", t), theme);
  await p.goto(`${base}/#/${hash}`, { waitUntil: "networkidle" }); await sleep(900);
  return p;
}
const shot = async (p, name, full = true) => { if (SHOTS) await p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: full }); };
const card = async (p) => { await p.locator(".card-title", { hasText: "Prox-dev" }).click(); await sleep(600); };
const row = (p, name) => p.locator("tr[data-row]", { has: p.getByRole("button", { name, exact: true }) }).first();
const under = (p, name) => row(p, name).locator("xpath=following-sibling::tr[1][contains(@class,'guest-more')]");
const details = async (p, name) => { if (!(await under(p, name).count())) { await row(p, name).getByRole("button", { name, exact: true }).click(); await sleep(300); } return under(p, name); };
const dialog = (p) => p.locator(".dialog");
const wide = (p) => p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);

// ---- the reminder: what Lumina's token needs first --------------------------------------------------------------------------------
let p = await open(admin, "instances"); await card(p);
let more = await details(p, "portal-dev");
check("a VM without a limit is \"Permanent\", with a button to change that", /Time limit\s*Permanent/i.test(await more.innerText()) && (await more.getByRole("button", { name: "Set a time limit" }).count()) === 1);
check("and a reminder that Lumina's token needs a higher role first", /needs a higher role in Proxmox/.test(await more.innerText()));
await shot(p, "1-details-viewonly");
await more.getByRole("button", { name: "Set a time limit" }).click();
await until(async () => /missing/.test(await dialog(p).innerText()));
let text = await dialog(p).innerText();
check("the dialog says what is missing, in words and by name", /Lumina needs a higher role in Proxmox first/.test(text) && /missing: VM\.PowerMgmt, VM\.Config\.Disk/.test(text) && /missing: Datastore\.AllocateSpace/.test(text) && /missing: VM\.Allocate, optional/.test(text), text.slice(0, 300).replace(/\n/g, " / "));
check("and gives the commands for this VM only", /acl modify \/vms\/101 /.test(await dialog(p).locator("pre").innerText()) && !/VM\.Allocate/.test(await dialog(p).locator("pre").innerText()));
const saveButton = dialog(p).getByRole("button", { name: "Set time limit" });
check("one step at a time: nothing to fill in or save yet", (await saveButton.count()) === 0 && (await dialog(p).getByLabel(/^Suspend it after/).count()) === 0 && (await dialog(p).getByRole("button", { name: "Close" }).count()) === 1);
check("its heading is not under the bar at the top", await dialog(p).locator("h2").evaluate((h) => { const b = h.getBoundingClientRect(); return document.elementFromPoint(b.left + 5, b.top + b.height / 2) === h; }));
await shot(p, "2-dialog-needs", false);
await dialog(p).getByRole("button", { name: "Every VM here" }).click(); await dialog(p).getByText("Deleting too").click();
const commands = await dialog(p).locator("pre").innerText();
check("the choice changes the commands: every VM, deleting too", /acl modify \/vms --roles LuminaTimeLimitDelete/.test(commands) && /VM\.Allocate/.test(commands), commands.split("\n")[1]);
await dialog(p).getByRole("button", { name: "Copy" }).click(); await sleep(200);
check("Copy puts exactly these commands on the clipboard", (await p.evaluate(() => navigator.clipboard.readText())) === commands && (await dialog(p).getByRole("button", { name: "Copied" }).count()) === 1);
await dialog(p).getByRole("button", { name: "Check again" }).click(); await sleep(500);
check("checking again without having run them changes nothing", /needs a higher role/.test(await dialog(p).innerText()));
fake.state.access.pveum(commands);
await dialog(p).getByRole("button", { name: "Check again" }).click();
check("after running them the way is free", await until(async () => !/higher role/.test(await dialog(p).innerText()) && (await saveButton.count()) === 1 && !(await saveButton.isDisabled())));

// ---- its clock ----------------------------------------------------------------------------------------------------------------------
const clock = () => dialog(p).getByLabel("Set its clock right when it wakes up");
check("its clock is set when it wakes up, if nobody objects; what is missing for that here is said", (await clock().isChecked()) && /needs one more right for that/.test(await dialog(p).innerText()) && !/VM\.Monitor/.test(await dialog(p).innerText()));
await dialog(p).getByRole("button", { name: "Show how" }).click(); await sleep(200); text = await dialog(p).innerText();
check("with the commands for it, and what else that right would allow", /To set its clock, Lumina needs one more right in Proxmox/.test(text) && /Know what you allow: with VM\.Monitor, Lumina's token may run any command in this VM, through its guest agent/.test(text) && /VM\.Monitor/.test(await dialog(p).locator("pre").innerText()) && /acl modify \/vms\/101 /.test(await dialog(p).locator("pre").innerText()), text.slice(0, 900).replace(/\n/g, " / "));
await shot(p, "2b-dialog-clock", false);
await dialog(p).getByText("Setting the clock too").click(); await sleep(100); check("without it nothing is missing", /Nothing is missing for that/.test(await dialog(p).innerText()) && (await dialog(p).locator("pre").count()) === 0);
await dialog(p).getByText("Setting the clock too").click(); fake.state.access.pveum(await dialog(p).locator("pre").innerText()); await dialog(p).getByRole("button", { name: "Check again" }).click();
check("after running them Lumina says that it does it", await until(async () => /Lumina does that, with a command through the guest agent in the VM\./.test(await dialog(p).innerText())) && (await dialog(p).locator("pre").count()) === 0 && (await saveButton.count()) === 1);
await clock().uncheck(); check("whoever does not want it is told what happens then", /Its clock then goes on from the time it was suspended\./.test(await dialog(p).innerText())); await clock().check();

// ---- setting it ---------------------------------------------------------------------------------------------------------------------
const amount = dialog(p).getByLabel(/^Suspend it after: how many/), unit = dialog(p).getByLabel(/^Suspend it after: unit/);
check("days, months, years or permanent can be chosen", (await unit.locator("option").allInnerTexts()).join("|") === "days|months|years|permanent (never suspended)");
await amount.fill("0"); await sleep(300); check("nought months cannot be saved", await saveButton.isDisabled());
await amount.fill("121"); await sleep(300); check("nor more than ten years", (await saveButton.isDisabled()) && /ten years at most/.test(await dialog(p).innerText()));
await unit.selectOption("permanent"); await sleep(200); check("permanent needs no number, and there is nothing to save for a VM that is permanent already", (await amount.count()) === 0 && (await saveButton.isDisabled()));
await unit.selectOption("days"); await dialog(p).getByLabel(/^Suspend it after: how many/).fill("3");
check("a short time promises only the warnings that will come", await until(async () => /The admins are reminded 1 day before\./.test(await dialog(p).locator(".limit-plan").innerText())), await dialog(p).locator(".limit-plan").innerText());
await unit.selectOption("months"); await dialog(p).getByLabel(/^Suspend it after: how many/).fill("6");
await dialog(p).getByLabel(/^Project/).fill("Customer portal"); await dialog(p).getByLabel(/^E-mail of its owner/).fill("ann@example.org");
const six = new Date(); six.setMonth(six.getMonth() + 6);
await until(async () => new RegExp(String(six.getFullYear())).test(await dialog(p).locator(".limit-plan").innerText()));
text = await dialog(p).locator(".limit-plan").innerText();
check("the plan names both dates", /It runs until .*\d{4}, \d\d:\d\d/.test(text) && /On .*\d{4} Lumina asks whether to delete it/.test(text), text);
check("and what a backup job will say", /It is in a backup job/.test(await dialog(p).innerText()));
check("and that nobody gets the reminders as a message while there is no channel for them", /Nobody gets the reminders as a message/.test(await dialog(p).innerText()) && /Lumina cannot send mail yet/.test(await dialog(p).innerText()));
await shot(p, "3a-dialog-no-mail", false);
// the admin adds an e-mail channel, and opens the dialog again
await dialog(p).getByRole("button", { name: "Cancel" }).click(); await api("POST", "/api/channels", { j: admin, body: { name: "Mail", type: "email", config: smtp.config({ to: "it@example.org" }), minSeverity: "critical" } });
await more.getByRole("button", { name: "Set a time limit" }).click(); await until(async () => /It runs until/.test(await dialog(p).innerText()));
check("with one, the admins are named, and what an address of the owner is good for", /The admins \(it@example\.org\) are reminded by mail\. With an address here its owner is too/.test(await dialog(p).innerText()) && !/Nobody gets the reminders/.test(await dialog(p).innerText()));
await dialog(p).getByLabel(/^Project/).fill("Customer portal");
await dialog(p).getByLabel(/^E-mail of its owner/).fill("ann@"); await saveButton.click(); await sleep(400); check("a slip in the address is caught by the page", (await dialog(p).count()) === 1 && smtp.mails.length === 0);
await dialog(p).getByLabel(/^E-mail of its owner/).fill("ann@example.org"); await sleep(400);
check("and what will be sent is said before it is saved", /The owner gets a mail when you save this, and the reminders: before it is suspended, when it is, and before it can be deleted\. The admins \(it@example\.org\) get a copy, and the answers\./.test(await dialog(p).innerText()) && /The owner and the admins are reminded 14, 3 and 1 days before/.test(await dialog(p).innerText()), (await dialog(p).innerText()).replace(/\n/g, " / ").slice(0, 700));
await shot(p, "3-dialog-ready", false);
await saveButton.click();
check("saved: a message, and the date next to its name", await until(async () => /portal-dev runs until/.test(await p.locator("body").innerText()) && /until \d/.test(await row(p, "portal-dev").innerText())));
more = under(p, "portal-dev"); text = await more.innerText();
check("its details say when it is suspended, what comes after, and for whom it is", /It is suspended in \d+ days, and 30 days later Lumina asks/.test(text) && /Project: Customer portal/.test(text) && /Owner: ann@example\.org/.test(text) && (await more.getByRole("button", { name: "Change" }).count()) === 1 && (await more.getByRole("button", { name: "Suspend now" }).count()) === 1, text.replace(/\n/g, " / ").slice(0, 400));

check("its owner has the mail", await until(() => smtp.mails.length === 1) && smtp.mails[0].envelope.rcpt.join() === "ann@example.org" && /portal-dev runs until/.test(smtp.mails[0].subject), smtp.mails.map((x) => x.subject).join(" | "));
// ---- changing something else than its time ------------------------------------------------------------------------------------------------
const ends = async (id) => (await guests()).find((g) => g.vmid === id).limit?.endsAt, before = await ends(101);
await more.getByRole("button", { name: "Change" }).click(); await until(async () => /It runs until/.test(await dialog(p).innerText()));
check("opened again, its time is left as it is unless something else is chosen", (await unit.inputValue()) === "keep" && /as it is, until \d/.test(await unit.locator("option").first().innerText()) && /, as before\./.test(await dialog(p).locator(".limit-plan").innerText()) && (await dialog(p).getByLabel(/^E-mail of its owner/).inputValue()) === "ann@example.org");
await shot(p, "3b-dialog-change", false);
await dialog(p).getByLabel(/^Project/).fill("Customer portal 2"); await dialog(p).getByRole("button", { name: "Save" }).click();
check("the project can be changed without giving it six more months, and nobody is written to", await until(async () => /Project: Customer portal 2/.test(await more.innerText())) && (await ends(101)) === before && smtp.mails.length === 1);

// ---- every state, for the list ---------------------------------------------------------------------------------------------------------
const set = (id, b) => api("PUT", `/api/instances/Prox-dev/guests/${id}/limit`, { j: admin, body: { graceAmount: 30, graceUnit: "days", note: null, ...b } });
await set(102, { amount: 3, unit: "months", note: "Portal, test team", owner: "tester@example.org" }); await set(103, { amount: 1, unit: "years" }); await set(104, { amount: 1, unit: "days", note: "CRM 2019", owner: "finance@example.org" }); await set(105, { amount: 1, unit: "days" });
const sql = (q, ...a) => { const db = new Database(join(data, "lumina.db")); try { db.prepare(q).run(...a); } finally { db.close(); } };
sql("UPDATE guest_limits SET set_at = ?, ends_at = ? WHERE vmid = 102", now() - 90 * DAY, now() + 2 * DAY);
for (const id of [104, 105]) { fake.vm(id).lock = "suspended"; fake.vm(id).status = "stopped"; }
// Lumina has to see them off before the dates say that they have been for weeks, or it takes them for started again
await until(async () => { await api("POST", "/api/instances/Prox-dev/refresh", { j: admin }); return (await guests()).filter((g) => [104, 105].includes(g.vmid) && g.status === "stopped").length === 2; });
sql("UPDATE guest_limits SET set_at = 1, ends_at = ?, slept_at = ?, ask_at = ? WHERE vmid = 104", now() - 45 * DAY, now() - 45 * DAY, now() - 15 * DAY);
sql("UPDATE guest_limits SET set_at = 1, ends_at = ?, slept_at = ?, ask_at = ? WHERE vmid = 105", now() - 5 * DAY, now() - 5 * DAY, now() + 25 * DAY);
await api("POST", "/api/instances/Prox-dev/refresh", { j: admin });
await until(async () => (await guests()).find((g) => g.vmid === 104)?.limit?.state === "ask");
await sleep(6000);
check("one that waits for an answer is marked in the VM list", /delete or keep\?/.test(await row(p, "old-crm").innerText()) && /suspended/.test(await row(p, "demo-may").innerText()));
check("a suspended VM is woken up, not started, and offers no snapshot or backup", (await row(p, "demo-may").getByRole("button", { name: "Wake up" }).count()) === 1 && (await row(p, "demo-may").getByRole("button", { name: "Snapshot" }).count()) === 0 && (await row(p, "demo-may").getByRole("button", { name: "Backup" }).count()) === 0);
check("a container has no time limit", !/Time limit/i.test(await (await details(p, "proxy")).innerText()));
await shot(p, "4-list");

const m = await open(admin, "maintenance"), list = m.locator("section.limits");
await until(async () => (await list.locator("tbody tr").count()) === 5);
const first = await list.locator("tbody tr").first().innerText();
check("the Maintenance page lists them all, the one that waits for an answer first", (await list.locator("tbody tr").count()) === 5 && /old-crm/.test(first) && /Delete it or keep it\?/.test(first) && /CRM 2019/.test(first), first.replace(/\n/g, " / "));
check("with Keep, more time and Delete for it", (await list.locator("tbody tr").first().getByRole("button").allInnerTexts()).join("|") === "old-crm|Keep|Give it more time|Delete…", (await list.locator("tbody tr").first().getByRole("button").allInnerTexts()).join("|"));
check("and no delete for one that is still in its grace period or running", (await list.getByRole("button", { name: "Delete…" }).count()) === 1);
await shot(m, "5-maintenance");
const mail = list.locator(".limit-mail");
check("under the list: who is reminded by mail", /Reminders go to the owner of each VM, and a copy to the admins: it@example\.org/.test(await mail.innerText()), await mail.innerText());
smtp.mails.length = 0; await mail.getByRole("button", { name: "Send an example" }).click(); check("an example goes to the admins", await until(() => smtp.mails.some((x) => /This is an example/.test(x.text) && x.envelope.rcpt.join() === "it@example.org")));
await mail.getByRole("button", { name: "Change" }).click(); await mail.getByLabel(/^Admins who get a copy/).fill("it@example.org, chief@example.org"); await shot(m, "5b-mail-settings"); await mail.getByRole("button", { name: "Save" }).click();
check("the admins can be changed there", await until(async () => /it@example\.org, chief@example\.org/.test(await mail.innerText()) && (await mail.locator("form").count()) === 0));
await list.getByRole("button", { name: "+ Add" }).click();
check("a VM can be chosen there too, without containers and without those that have one", (await list.locator("select option").allInnerTexts()).filter((x) => /·/.test(x)).join("|") === "106 · db-prod|107 · mail-prod|108 · web-prod", (await list.locator("select option").allInnerTexts()).join("|"));
await list.locator("select").selectOption({ label: "106 · db-prod" });
await until(async () => /It runs until/.test(await dialog(m).innerText()));
check("which opens the same dialog, with what to know about this one", /db-prod \(VM 106\)/.test(await dialog(m).innerText()) && /starts together with its server/.test(await dialog(m).innerText()));
await m.keyboard.press("Escape"); check("Escape closes it", await until(async () => (await dialog(m).count()) === 0));

// ---- the alert leads to it, keep, delete ---------------------------------------------------------------------------------------------------
const a = await open(admin, "alerts");
await until(async () => /Delete old-crm/.test(await a.locator("body").innerText()));
await a.locator("tr", { hasText: "Delete old-crm (VM 104) or keep it?" }).locator(".a-where .link").click();
check("the alert leads to the VM, with its details open", await until(async () => (await a.locator("tr.guest-more").getByRole("button", { name: "Delete…" }).count()) === 1));
await shot(a, "6-ask", false);
await a.locator("tr.guest-more").getByRole("button", { name: "Delete…" }).click();
text = await dialog(a).innerText();
check("deleting says what goes, that it cannot be undone, and that there is no backup", /cannot be undone/.test(text) && /found no backup|cannot see whether/.test(text) && /Type\s*old-crm\s*to go ahead/.test(text), text.replace(/\n/g, " / "));
await shot(a, "7-delete", false);
const yes = dialog(a).getByRole("button", { name: "Delete", exact: true });
check("the button works only once the name is typed", await yes.isDisabled());
await dialog(a).locator("input").fill("old-cr"); check("not with half of it", await yes.isDisabled());
await a.keyboard.press("Escape"); await sleep(300); check("cancelled: nothing happened", !!fake.vm(104) && !fake.state.writes.some((w) => w.method === "DELETE"));
await list.locator("tbody tr").first().getByRole("button", { name: "Keep" }).click();
check("Keep: it stays suspended, and the question is gone", await until(async () => /suspended, kept|It was decided to keep it/i.test(await list.innerText()) && !/Delete it or keep it/.test(await list.innerText())));
fake.state.access = viewOnly(); await api("GET", "/api/instances/Prox-dev/guests/104/limit", { j: admin }); await api("POST", "/api/instances/Prox-dev/refresh", { j: admin });
await until(async () => (await guests()).find((g) => g.vmid === 104)?.may?.remove === false); await sleep(1500);
await a.locator("tr.guest-more").getByRole("button", { name: "Delete…" }).click();
check("when the token may not delete, Delete shows what is missing instead", await until(async () => /needs a higher role/.test(await dialog(a).innerText())) && /VM\.Allocate/.test(await dialog(a).locator("pre").innerText()));
await shot(a, "7b-delete-needs", false);
fake.state.access.pveum(await dialog(a).locator("pre").innerText()); await dialog(a).getByRole("button", { name: "Check again" }).click();
await until(async () => /may delete this VM now/.test(await dialog(a).innerText())); await dialog(a).getByRole("button", { name: "Delete…" }).click(); await sleep(300);
check("once it may, it goes on to the question", /for good\?/.test(await dialog(a).innerText())); await dialog(a).locator("input").fill("old-crm"); await dialog(a).getByRole("button", { name: "Delete", exact: true }).click();
check("with the name typed it is deleted, and it disappears from the page", await until(async () => !fake.vm(104) && /old-crm was deleted/.test(await a.locator("body").innerText()) && (await row(a, "old-crm").count()) === 0));

fake.state.access.pveum((await api("GET", "/api/instances/Prox-dev/guests/101/limit", { j: admin })).data.check.setup?.all.both ?? "");
await api("GET", "/api/instances/Prox-dev/guests/101/limit", { j: admin }); await until(async () => (await guests()).find((g) => g.vmid === 101)?.may?.clock === true); await sleep(1500);
// ---- suspend now, wake up ------------------------------------------------------------------------------------------------------------------
more = under(p, "portal-dev");
await more.getByRole("button", { name: "Suspend now" }).click(); await dialog(p).locator("input").fill("portal-dev"); await dialog(p).getByRole("button", { name: "Suspend now" }).click();
check("Suspend now asks for the name, and the page says when it is done", await until(async () => fake.vm(101).lock === "suspended" && /portal-dev is suspended/.test(await p.locator("body").innerText()), 30000));
fake.sleptLonger(101, 45 * DAY);
await row(p, "portal-dev").getByRole("button", { name: "Wake up" }).click();
check("waking one whose time is over says that it is suspended again after 7 days", /suspends it again after 7 days/.test(await dialog(p).innerText()));
check("and that its clock is set", /It carries on where it was, and its clock is set right\./.test(await dialog(p).innerText()) && !/Check its clock/.test(await dialog(p).innerText()), (await dialog(p).innerText()).replace(/\n/g, " / "));
await dialog(p).getByRole("button", { name: "Wake up" }).click();
check("it runs again", await until(async () => fake.vm(101).status === "running" && /portal-dev is running again/.test(await p.locator("body").innerText()), 30000));
check("and its details say so", await until(async () => /started again/i.test(await more.innerText())), (await more.innerText()).slice(-260).replace(/\n/g, " / "));
check("what came of its clock is shown there too", await until(async () => /Its clock was 45 days behind and was set right\./.test(await more.innerText()), 30000) && Math.abs(fake.behind(101)) < 2, (await more.innerText()).slice(-300).replace(/\n/g, " / "));
await shot(p, "7c-clock-set", false);
await (await details(p, "demo-may")).getByRole("button", { name: "Give it more time" }).click(); await until(async () => /It runs until/.test(await dialog(p).innerText()));
check("a VM without a guest agent: what it takes to have its clock set, and that somebody should check it", /That takes the guest agent, and this VM has none yet\./.test(await dialog(p).innerText()) && /Saving wakes it up\. Check its clock afterwards/.test(await dialog(p).innerText()));
await shot(p, "7d-no-agent", false);
check("more time for a sleeping one: the dialog says that saving wakes it", /Saving wakes it up/.test(await dialog(p).innerText()) && (await dialog(p).getByRole("button", { name: "Save and wake it up" }).count()) === 1);
await dialog(p).getByRole("button", { name: "Save and wake it up" }).click();
check("and it does", await until(async () => fake.vm(105).status === "running"));
{
  const k = await open(admin, "alerts"); await until(async () => /Check the clock of demo-may/.test(await k.locator("body").innerText()), 30000);
  await k.locator("tr", { hasText: "Check the clock of demo-may (VM 105)" }).locator(".a-where .link").click();
  check("without a guest agent a note asks to check its clock, and leads to the VM", await until(async () => /Check its clock: it may still go on from the time it was suspended\. Lumina can neither see nor set it: its guest agent is not switched on in Proxmox\./.test(await k.locator("tr.guest-more").innerText())), (await k.locator("tr.guest-more").innerText()).slice(-260).replace(/\n/g, " / "));
  await shot(k, "7e-check-clock", false); await k.close();
}

// ---- a VM that cannot be suspended -----------------------------------------------------------------------------------------------------------
fake.vm(107).conf.hostpci0 = "0000:01:00.0";
await (await details(p, "mail-prod")).getByRole("button", { name: "Set a time limit" }).click();
check("a VM with a card of the server in it: the reason, and nothing to save", await until(async () => /cannot have a time limit\. A card of the server is passed through/.test(await dialog(p).innerText())) && (await dialog(p).getByRole("button", { name: "Set time limit" }).count()) === 0);
await p.keyboard.press("Escape");

// ---- operators, visitors, phones ----------------------------------------------------------------------------------------------------------------
const o = await open(op, "maintenance");
await until(async () => (await o.locator("section.limits tbody tr").count()) === 4);
check("operators see the list, without anything to press but the names", (await o.locator("section.limits tbody tr").count()) === 4 && (await o.locator("section.limits").getByRole("button", { name: /Change|Keep|Delete|Suspend|Give|Add/ }).count()) === 0);
await o.goto(`${base}/#/instances`); await sleep(800); await card(o); const od = await details(o, "portal-test");
check("and the limit in a VM's details, also without buttons", /Until /.test(await od.innerText()) && (await od.locator(".limit-block button").count()) === 0);
const v = await open(null, "instances"); await card(v); const vd = await details(v, "portal-test");
check("visitors see the date, not the project and no address", /Until /.test(await vd.innerText()) && !/test team|@example/.test(await v.locator("body").innerText()));
await v.goto(`${base}/#/maintenance`); await sleep(800); check("and no list on the Maintenance page", (await v.locator("section.limits").count()) === 0);

fake.state.access = viewOnly(); await api("GET", "/api/instances/Prox-dev/guests/106/limit", { j: admin });
const f = await open(admin, "maintenance", { w: 390, h: 844 });
await until(async () => (await f.locator("section.limits tbody tr").count()) === 4);
check("on a phone the list fits", !(await wide(f)));
await shot(f, "8-phone-maintenance");
await f.goto(`${base}/#/instances/Prox-dev/106`); await sleep(1200); if (!(await f.locator("tr[data-row='106']").count())) await card(f);
await f.locator("tr[data-row='106'] .guest-name").click(); await sleep(400); await f.locator("tr.guest-more").getByRole("button", { name: "Set a time limit" }).last().click();
await until(async () => /missing/.test(await dialog(f).innerText())); await sleep(400);
check("and the dialog with the commands", !(await wide(f)) && await dialog(f).evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
await shot(f, "9-phone-dialog", false);
const small = await dialog(f).locator("button, select, input:not([type=checkbox])").evaluateAll((l) => l.map((e) => [e.textContent || e.getAttribute("aria-label"), Math.round(e.getBoundingClientRect().height)]).filter(([, h]) => h < 40));
check("everything to touch is large enough", small.length === 0, JSON.stringify(small));
if (SHOTS) { const d = await open(admin, "maintenance", { theme: "dark" }); await until(async () => (await d.locator("section.limits tbody tr").count()) === 4); await shot(d, "10-dark"); await d.locator("section.limits").getByRole("button", { name: "Change" }).first().click(); await sleep(900); await shot(d, "11-dark-dialog", false); }
check("no errors in the browser", errors.length === 0, errors.slice(0, 3).join(" | "));

await browser.close(); child.kill(); fake.close(); smtp.close();
console.log(ok ? "\nall time limit page checks passed" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
