// Time limits of VMs through the real server: who may do what, what visitors get, the messages that go out (also through a second Lumina
// that watches this one), a rename, a removal, and a restart in the middle of it. The clock is moved by changing the stored dates.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { powerPve, viewOnly } from "./helpers/pve-power-fake.mjs";
import { fakeSmtp } from "./helpers/smtp-fake.mjs";
const Database = createRequire(ROOT + "/packages/core/package.json")("better-sqlite3");

let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 25000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(200); } return false; };
const now = () => Math.floor(Date.now() / 1000);
/** a time zone in which it is evening right now, so that VMs are suspended while the test runs */
let off = 21 - new Date().getUTCHours(); if (off > 14) off -= 24; if (off < -12) off += 24;
const EVENING_TZ = off === 0 ? "UTC" : `Etc/GMT${off > 0 ? "-" : "+"}${Math.abs(off)}`;

const smtp = await fakeSmtp(), subjects = () => smtp.mails.map((m) => m.subject);
const hooks = {};
const hook = http.createServer((q, s) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { (hooks[q.url] ??= []).push(JSON.parse(b)); s.end("ok"); }); }).listen(0, "127.0.0.1");
await new Promise((r) => hook.on("listening", r));
const titles = (u) => (hooks[u] ?? []).map((m) => m.title ?? m.text ?? JSON.stringify(m));

const fake = await powerPve({ vms: [{ vmid: 104, name: "web-dev" }, { vmid: 105, name: "db-prod" }, { vmid: 106, name: "batch" }, { vmid: 107, name: "timed", agent: {} }], access: viewOnly(), taskMs: 600 });
const dir = mkdtempSync(join(tmpdir(), "lumina-lima-"));
class Server {
  constructor(name, port) { this.port = port; this.data = join(dir, name); this.base = `http://127.0.0.1:${port}`; this.log = ""; }
  async up() {
    this.child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(this.port), LUMINA_DATA: this.data, LUMINA_TLS: "off", LUMINA_UI_DIR: "/nonexistent", LOG_LEVEL: "warn", LUMINA_LIMIT_SECONDS: "1", LUMINA_CONFIRM_SECONDS: "0", LUMINA_CLEAR_SECONDS: "0", LUMINA_STARTUP_GRACE_SECONDS: "0" }, stdio: ["ignore", "pipe", "pipe"] });
    process.on("exit", () => this.child.kill()); // also when a check throws
    for (const o of [this.child.stdout, this.child.stderr]) o.on("data", (d) => (this.log += d));
    return until(async () => { try { return (await fetch(`${this.base}/health`)).ok; } catch { return false; } });
  }
  async down(signal = "SIGTERM") { const gone = new Promise((r) => this.child.on("exit", r)); this.child.kill(signal); await gone; }
  async api(method, path, { j, body, headers = {} } = {}) {
    const res = await fetch(this.base + path, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(j?.cookie ? { cookie: j.cookie } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = res.headers.get("set-cookie"); if (sc && j && !sc.startsWith("lumina_session=;")) j.cookie = sc.split(";")[0];
    let d = null; try { d = await res.json(); } catch { /* empty */ }
    return { status: res.status, data: d };
  }
  async first() { const admin = { cookie: "" }; await this.api("POST", "/api/auth/setup", { j: admin, body: { username: "boss", password: "correct horse battery", setupCode: readFileSync(join(this.data, "setup-code"), "utf8").trim() } }); return admin; }
  /** changes the stored dates, as if time had passed */
  sql(q, ...a) { const db = new Database(join(this.data, "lumina.db")); try { return /^select/i.test(q) ? db.prepare(q).all(...a) : db.prepare(q).run(...a); } finally { db.close(); } }
}
const S = new Server("office", 3995), H = new Server("home", 3996);
check("the server starts", await S.up());
const admin = await S.first(), op = { cookie: "" }, anon = { cookie: "" };
await S.api("POST", "/api/users", { j: admin, body: { username: "helper", password: "operator pass 123", role: "operator" } });
await S.api("POST", "/api/auth/login", { j: op, body: { username: "helper", password: "operator pass 123" } });
{ const e = (await S.api("GET", "/api/energy/settings", { j: admin })).data.settings; const r = await S.api("PUT", "/api/energy/settings", { j: admin, body: { ...e, timezone: EVENING_TZ } }); check(`it is evening in the site's time zone (${EVENING_TZ})`, r.status === 200, JSON.stringify(r.data).slice(0, 120)); }
await S.api("POST", "/api/channels", { j: admin, body: { name: "hook", type: "webhook", config: { url: `http://127.0.0.1:${hook.address().port}/office` }, minSeverity: "warning" } });
let r = await S.api("POST", "/api/instances", { j: admin, body: { moduleId: "proxmox", instanceId: "Prox", config: fake.config(), pollIntervalSec: 5 } });
const guest = async (id, who = admin, s = S, inst = "Prox") => ((await s.api("GET", "/api/instances", { j: who })).data.find((i) => i.instanceId === inst)?.data?.guests ?? []).find((g) => g.vmid === id);
check("the simulated Proxmox is read", r.status === 201 && await until(async () => !!(await guest(104))));

// the second Lumina watches the first, and is the only one that would reach somebody who is away
check("a second Lumina starts", await H.up());
const homeAdmin = await H.first();
const token = (await S.api("POST", "/api/tokens", { j: admin, body: { name: "home", detail: true } })).data.token;
await H.api("POST", "/api/channels", { j: homeAdmin, body: { name: "hook", type: "webhook", config: { url: `http://127.0.0.1:${hook.address().port}/home` }, minSeverity: "warning" } });
await H.api("POST", "/api/instances", { j: homeAdmin, body: { moduleId: "lumina", instanceId: "Office", config: { url: S.base, token, label: "Office" }, pollIntervalSec: 10 } });

// ---- who may do what ------------------------------------------------------------------------------------------------------------
const L = "/api/instances/Prox/guests/104/limit", good = { amount: 6, unit: "months", graceAmount: 30, graceUnit: "days", note: "Timesheet", owner: "ann@example.org" };
const all = [["GET", L], ["PUT", L, good], ["POST", `${L}/suspend`, {}], ["POST", `${L}/keep`, {}], ["POST", `${L}/delete`, { name: "web-dev" }], ["GET", "/api/limit-dates?amount=1&unit=days&graceAmount=1&graceUnit=days"], ["GET", "/api/limit-mail"], ["PUT", "/api/limit-mail", { channel: null, admins: null }], ["POST", "/api/limit-mail/test", {}]];
const codes = async (j) => (await Promise.all(all.map(([m, p, body]) => S.api(m, p, { j, body })))).map((x) => x.status);
check("operators cannot use any of it, and visitors have to sign in", (await codes(op)).every((c) => c === 403) && (await codes(anon)).every((c) => c === 401), `${await codes(op)} | ${await codes(anon)}`);
const viaToken = await S.api("PUT", L, { body: good, headers: { authorization: `Bearer ${token}` } });
check("an access token, also one with full detail, cannot either", viaToken.status === 401 && (await S.api("GET", L, { headers: { authorization: `Bearer ${token}` } })).status === 401);

r = await S.api("GET", L, { j: admin });
check("an admin is reminded that the token needs a higher role, with the commands", r.status === 200 && /higher role/.test(r.data.obstacle) && r.data.check.setup.one.plain.includes("/vms/104") && r.data.check.setup.all.remove.includes("VM.Allocate") && r.data.check.account === "lumina@pam!lumina", r.data.obstacle);
check("the secret of the token is not in the answer", !JSON.stringify(r.data).includes("secret-secret"));
r = await S.api("PUT", L, { j: admin, body: good }); check("without the role there is no limit", r.status === 409 && !(await guest(104)).limit, r.data?.error);
fake.state.access.pveum((await S.api("GET", L, { j: admin })).data.check.setup.all.remove);
r = await S.api("GET", L, { j: admin }); check("after running them on the server it is ready", r.data.obstacle === null && r.data.check.setup.one.remove === "" && r.data.limit === null);
check("only setting its clock is still missing something on this version, and nothing waits for that", r.data.check.clock.by === "lumina" && r.data.check.clock.right === "VM.Monitor" && /VM\.Monitor/.test(r.data.check.setup.one.clock));
check("nonsense is refused with a readable reason", (await S.api("PUT", L, { j: admin, body: { ...good, amount: 0 } })).status === 400 && (await S.api("PUT", L, { j: admin, body: { ...good, unit: "weeks" } })).status === 400 && (await S.api("PUT", "/api/instances/Prox/guests/abc/limit", { j: admin, body: good })).status === 400 && (await S.api("PUT", "/api/instances/Nope/guests/104/limit", { j: admin, body: good })).status === 404);
// ---- mail --------------------------------------------------------------------------------------------------------------------------------
r = await S.api("GET", "/api/limit-mail", { j: admin }); check("without an e-mail channel Lumina says that it cannot send mail", r.data.channel === null && (await S.api("GET", L, { j: admin })).data.mail.ready === false && (await S.api("POST", "/api/limit-mail/test", { j: admin, body: {} })).status === 409);
// "critical only", like many people have it: the mails about time limits go through it all the same
await S.api("POST", "/api/channels", { j: admin, body: { name: "Mail", type: "email", config: smtp.config({ to: "it@example.org, boss@example.org" }), minSeverity: "critical" } });
r = await S.api("GET", "/api/limit-mail", { j: admin }); check("with one the admins are the people it writes to", r.data.channels.length === 1 && r.data.admins.join() === "it@example.org,boss@example.org" && r.data.own === false, JSON.stringify(r.data));
check("addresses that are none are refused, also a line that would add a header", (await S.api("PUT", "/api/limit-mail", { j: admin, body: { channel: null, admins: "it@example.org, nobody" } })).status === 400 && (await S.api("PUT", "/api/limit-mail", { j: admin, body: { channel: null, admins: "it@example.org\r\nBcc: x@example.org" } })).status === 400 && (await S.api("PUT", "/api/limit-mail", { j: admin, body: { channel: 999, admins: null } })).status === 400);
r = await S.api("PUT", "/api/limit-mail", { j: admin, body: { channel: null, admins: "it@example.org" } }); check("the admins can be other people than those", r.data.admins.join() === "it@example.org" && r.data.own === true);
r = await S.api("POST", "/api/limit-mail/test", { j: admin, body: {} }); check("an example can be sent to them", r.data.ok && smtp.mails.length === 1 && smtp.mails[0].envelope.rcpt.join() === "it@example.org" && /This is an example/.test(smtp.mails[0].text), JSON.stringify(r.data));
smtp.state.refuse["it@example.org"] = "550 5.7.1 Relaying denied"; r = await S.api("POST", "/api/limit-mail/test", { j: admin, body: {} }); check("and what the mail server has against it is said", r.data.ok === false && /Relaying denied/.test(r.data.error), r.data.error); smtp.state.refuse = {}; smtp.mails.length = 0;
check("a limit with an address that is none is not set", (await S.api("PUT", L, { j: admin, body: { ...good, owner: "ann(at)example.org" } })).status === 400 && !(await guest(104)).limit);
const dates = (await S.api("GET", "/api/limit-dates?amount=6&unit=months&graceAmount=30&graceUnit=days", { j: admin })).data;
r = await S.api("PUT", L, { j: admin, body: good });
check("six months: suspended on the date that was shown", r.status === 200 && r.data.limit.endsAt === dates.endsAt && dates.hour === 20 && dates.tz === EVENING_TZ, JSON.stringify(r.data));
const g = await guest(104), seen = await guest(104, anon);
check("the page has it at once, with the project", g.limit?.state === "running" && g.limit.note === good.note && g.limit.by === "boss");
check("visitors see the date, not the project or an address, and nothing about rights", seen.limit?.endsAt === g.limit.endsAt && seen.limit.note === null && seen.limit.owner === null && seen.limit.by === null && seen.may === undefined && !/Timesheet|ann@/.test(JSON.stringify(seen)));
check("its owner has a mail about it, and nobody else", await until(() => smtp.mails.length === 1) && smtp.mails[0].envelope.rcpt.join() === "ann@example.org" && /^\[Lumina\] web-dev runs until /.test(smtp.mails[0].subject) && smtp.mails[0].replyTo === "it@example.org" && smtp.mails[0].cc === "", JSON.stringify({ ...smtp.mails[0], raw: 0, html: 0, text: 0 }));
check("the second Lumina shows it too", await until(async () => { const o = (await H.api("GET", "/api/instances", { j: homeAdmin })).data[0]; return o?.data?.remote?.find((x) => x.instanceId === "Prox")?.data?.guests?.find((x) => x.vmid === 104)?.limit?.state === "running"; }, 30000));

// ---- time passes ------------------------------------------------------------------------------------------------------------------
const alerts = async (s, j) => (await s.api("GET", "/api/alerts", { j })).data.active;
S.sql("UPDATE guest_limits SET set_at = ?, ends_at = ? WHERE vmid = 104", now() - 100 * 86400, now() + 86400);
check("the day before, the note is there", await until(async () => (await alerts(S, admin)).some((a) => a.key === "limit:104:soon1" && a.severity === "info" && a.tell === "warning")));
check("and it is sent, although it is only a note and the channel wants warnings", await until(async () => titles("/office").some((t) => /web-dev \(VM 104\) will be suspended/.test(t))), titles("/office").join(" | "));
check("its owner is reminded by mail, the admin gets a copy, and an answer goes to the admin", await until(() => smtp.mails.length === 2) && /Reminder: web-dev will be suspended tomorrow, on /.test(smtp.mails[1].subject) && smtp.mails[1].to === "ann@example.org" && smtp.mails[1].cc === "it@example.org" && smtp.mails[1].replyTo === "it@example.org" && smtp.mails[1].envelope.rcpt.join() === "ann@example.org,it@example.org" && /Do you still need it\? Answer this mail/.test(smtp.mails[1].text) && /Timesheet/.test(smtp.mails[1].text) && !/<script|undefined|null/.test(smtp.mails[1].html), subjects().join(" | "));
check("through the other Lumina as well", await until(async () => titles("/home").some((t) => /web-dev \(VM 104\) will be suspended/.test(t)), 40000), titles("/home").join(" | "));
check("visitors see that alert without the project", (await alerts(S, anon)).find((a) => a.key === "limit:104:soon1")?.detail === null);
S.sql("UPDATE guest_limits SET ends_at = ? WHERE vmid = 104", now() - 60);
check("its time is over: it is suspended to disk", await until(async () => fake.vm(104).lock === "suspended" && (await guest(104)).limit?.state === "suspended"), JSON.stringify((await guest(104)).limit));
check("only that one, and only once", fake.state.writes.length === 1 && fake.vm(105).status === "running", JSON.stringify(fake.state.writes));
check("people are told, on both", await until(async () => titles("/office").some((t) => /web-dev \(VM 104\) was suspended$/.test(t)) && titles("/home").some((t) => /web-dev \(VM 104\) was suspended$/.test(t)), 40000), `${titles("/office").join(" | ")} || ${titles("/home").join(" | ")}`);
check("and by mail", await until(() => smtp.mails.length === 3) && /web-dev was suspended$/.test(smtp.mails[2].subject), subjects().join(" | "));
check("not yet: deleting is refused while the grace period runs", (await S.api("POST", `${L}/delete`, { j: admin, body: { name: "web-dev" } })).status === 409);
S.sql("UPDATE guest_limits SET ask_at = ? WHERE vmid = 104", now() - 60);
await S.api("POST", "/api/instances/Prox/refresh", { j: admin });
check("after the grace period the question is asked, on both", await until(async () => (await alerts(S, admin)).some((a) => a.key === "limit:104:ask" && a.severity === "warning") && titles("/office").some((t) => /^Delete web-dev \(VM 104\) or keep it\?$/.test(t)) && titles("/home").some((t) => /Delete web-dev \(VM 104\) or keep it\?/.test(t)), 40000));
check("by mail too, and only once each", await until(() => smtp.mails.length === 4) && /web-dev may be deleted now$/.test(smtp.mails[3].subject) && smtp.mails[3].cc === "it@example.org", subjects().join(" | "));
check("until then nothing was called \"fixed\", which would be wrong", ![...(hooks["/office"] ?? []), ...(hooks["/home"] ?? [])].some((m) => m.resolved || /fixed|resolved/i.test(m.title ?? "")), JSON.stringify([...(hooks["/office"] ?? []), ...(hooks["/home"] ?? [])].filter((m) => m.resolved)).slice(0, 300));
check("a wrong name deletes nothing", (await S.api("POST", `${L}/delete`, { j: admin, body: { name: "db-prod" } })).status === 400 && fake.vm(104));
await S.api("POST", "/api/instances/Prox/protected", { j: admin, body: { on: true } });
check("nor anything on a protected device", (await S.api("POST", `${L}/delete`, { j: admin, body: { name: "web-dev" } })).status === 403 && fake.vm(104));
await S.api("POST", "/api/instances/Prox/protected", { j: admin, body: { on: false } });
r = await S.api("POST", `${L}/delete`, { j: admin, body: { name: "web-dev" } });
check("with the right name it is deleted, and it is gone from the list", r.status === 200 && r.data.done && !fake.vm(104) && !(await guest(104)) && fake.vm(105), JSON.stringify(r.data));
check("the question is closed, and not called fixed either", await until(async () => !(await alerts(S, admin)).some((a) => a.key.startsWith("limit:104:"))) && !(hooks["/office"] ?? []).some((m) => m.resolved));
await sleep(11000); check("also not on the other Lumina", !(await alerts(H, homeAdmin)).some((a) => /limit:104/.test(a.key)) && !(hooks["/home"] ?? []).some((m) => m.resolved), JSON.stringify((hooks["/home"] ?? []).filter((m) => m.resolved)));
check("the last mail says that it was deleted", await until(() => smtp.mails.length === 5) && /web-dev was deleted$/.test(smtp.mails[4].subject), subjects().join(" | "));
const log = (await S.api("GET", "/api/audit?limit=100", { j: admin })).data;
check("the audit log has every step, with who did it", ["limit-set", "guest-suspended", "guest-delete", "guest-deleted", "limit-mail-sent"].every((a) => log.some((e) => e.action === a && e.target === "Prox/104")) && log.find((e) => e.action === "guest-delete").user === "boss" && log.find((e) => e.action === "guest-suspended").user === "time limit");

// ---- the mail server is down, an address is wrong, and people who get alerts by mail as well ---------------------------------------------
smtp.mails.length = 0; smtp.state.down = true;
await S.api("PUT", "/api/instances/Prox/guests/106/limit", { j: admin, body: { ...good, owner: "ann@example.org" } });
check("the mail server is down: the mail waits, and that is shown", await until(async () => { const x = (await S.api("GET", "/api/limit-mail", { j: admin })).data; return x.waiting === 1 && !!x.error; }));
await S.down(); smtp.state.down = false; await S.up(); check("it survives a restart, and goes out when the mail server is back", await until(() => smtp.mails.length === 1) && /batch runs until/.test(smtp.mails[0].subject), subjects().join(" | "));
smtp.state.refuse["gone@example.org"] = "550 5.1.1 User unknown";
r = await S.api("PUT", "/api/instances/Prox/guests/106/limit", { j: admin, body: { keep: true, graceAmount: 30, graceUnit: "days", note: null, owner: "gone@example.org" } });
check("an address that does not exist: an alert says so, and it is shown at the VM", r.status === 200 && await until(async () => (await alerts(S, admin)).some((a) => a.key === "limit:106:mail" && /did not take the address/.test(a.detail) && !/@/.test(a.detail)) && /User unknown/.test((await guest(106)).limit.mailProblem)), JSON.stringify((await guest(106)).limit));
check("but not to visitors", (await guest(106, anon)).limit.mailProblem === null && !/gone@/.test(JSON.stringify((await alerts(S, anon)))));
await S.api("PUT", "/api/instances/Prox/guests/106/limit", { j: admin, body: { keep: true, graceAmount: 30, graceUnit: "days", note: null, owner: "ann@example.org" } });
check("with the right one it is over", await until(async () => !(await alerts(S, admin)).some((a) => a.key === "limit:106:mail")));
{ const c = (await S.api("GET", "/api/channels", { j: admin })).data.find((x) => x.type === "email"); await S.api("PUT", `/api/channels/${c.id}`, { j: admin, body: { name: c.name, type: c.type, enabled: true, minSeverity: "warning", config: { ...c.config, to: "it@example.org" } } }); }
await until(() => smtp.mails.length === 2); smtp.mails.length = 0;
S.sql("UPDATE guest_limits SET set_at = 1, ends_at = ?, mailed = '[]' WHERE vmid = 106", now() + 3 * 86400);
check("an admin who also gets warnings by mail gets one mail about it, not two", await until(() => smtp.mails.length === 1) && !!(await sleep(9000), smtp.mails.length === 1) && /Reminder: batch will be suspended in 3 days/.test(smtp.mails[0].subject), subjects().join(" | "));
await S.api("PUT", "/api/instances/Prox/guests/106/limit", { j: admin, body: { permanent: true } });

// ---- its clock, when it wakes up --------------------------------------------------------------------------------------------------------
{
  const C = "/api/instances/Prox/guests/107/limit", sleeps = () => until(async () => (await guest(107))?.limit?.state === "suspended" && (await guest(107)).suspended);
  fake.state.access.pveum((await S.api("GET", C, { j: admin })).data.check.setup.all.clock);
  r = await S.api("PUT", C, { j: admin, body: { ...good, amount: 1, unit: "days", owner: null, clock: false } }); check("the choice about its clock is stored", r.data.limit.clock === false && (await S.api("GET", C, { j: admin })).data.limit.clock === false);
  r = await S.api("PUT", C, { j: admin, body: { ...good, amount: 1, unit: "days", owner: null } }); check("without a word about it, it is set", r.data.limit.clock === true);
  S.sql("UPDATE guest_limits SET set_at = ?, ends_at = ? WHERE vmid = 107", now() - 86400, now() - 60); await sleeps(); S.sql("UPDATE guest_limits SET slept_at = ? WHERE vmid = 107", now() - 3600);
  fake.sleptLonger(107, 45 * 86400); fake.start(107);
  check("somebody starts it in Proxmox after 45 days: its clock is set, here with a command in the VM", await until(() => Math.abs(fake.behind(107)) < 2, 40000) && fake.state.ran.length === 1, `${fake.behind(107)} s`);
  check("signed-in people see what came of it, visitors do not", await until(async () => (await guest(107, op)).clock?.state === "right") && Math.round((await guest(107, op)).clock.behind / 86400) === 45 && (await guest(107, anon)).clock === undefined, JSON.stringify((await guest(107)).clock));
  const e = (await S.api("GET", "/api/audit?limit=50", { j: admin })).data.find((x) => x.action === "guest-clock");
  check("and the audit log says that Lumina did it, and how", e?.user === "Lumina" && e.target === "Prox/107" && /^timed: its clock was 45 days behind and was set right with a command in the VM$/.test(e.detail), JSON.stringify(e));
  await S.api("POST", `${C}/suspend`, { j: admin }); await sleeps(); fake.sleptLonger(107, 5 * 86400);
  r = await S.api("POST", "/api/instances/Prox/actions/start", { j: op, body: { node: "pve", type: "qemu", vmid: 107, clock: true } });
  check("\"Wake up\" on the card by an operator: the same", r.status === 200 && await until(() => fake.vm(107).status === "running" && Math.abs(fake.behind(107)) < 2, 40000) && fake.state.ran.length === 2, `${r.status} ${fake.behind(107)} s`);
  await S.api("PUT", C, { j: admin, body: { permanent: true } });
}

// ---- a restart in the middle, a rename, a removal ------------------------------------------------------------------------------------
fake.state.taskMs = 4000;
await S.api("PUT", "/api/instances/Prox/guests/105/limit", { j: admin, body: { ...good, amount: 1, unit: "days" } });
S.sql("UPDATE guest_limits SET set_at = ?, ends_at = ? WHERE vmid = 105", now() - 86400, now() - 30);
check("a second one begins to be suspended", await until(async () => (await guest(105))?.limit?.state === "suspending"));
await S.down("SIGKILL"); check("Lumina is killed and starts again", await S.up());
check("it takes up where it was: suspended, and only asked for once", await until(async () => (await guest(105))?.limit?.state === "suspended") && fake.state.writes.filter((w) => w.path.endsWith("/105/status/suspend")).length === 1);
await S.api("PUT", "/api/instances/Prox/name", { j: admin, body: { name: "Prox new" } });
check("a renamed device keeps its limits", await until(async () => (await guest(105, admin, S, "Prox new"))?.limit?.state === "suspended"));
r = await S.api("PUT", "/api/instances/Prox%20new/guests/105/limit", { j: admin, body: { amount: 2, unit: "years", graceAmount: 1, graceUnit: "months", note: null } });
check("more time wakes it up", r.status === 200 && r.data.woken && await until(async () => fake.vm(105).status === "running" && (await guest(105, admin, S, "Prox new"))?.status === "running"));
await S.api("DELETE", "/api/instances/Prox%20new", { j: admin });
check("a removed device takes its limits with it", S.sql("SELECT count(*) AS n FROM guest_limits")[0].n === 0);
check("nothing went wrong in the log", !/unhandled|uncaught|failed: .*limits/i.test(S.log), S.log.slice(-300));

await S.down(); await H.down(); hook.close(); fake.close(); smtp.close();
console.log(ok ? "\nall time limit server checks passed" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
