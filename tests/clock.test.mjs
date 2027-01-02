// The clock of a VM that slept: it goes on from the time it was suspended, and Lumina sees to it that it is set. Against simulated Proxmox
// servers of several versions, because they can do different things: 9.3 sets it itself, older ones only run a command in the VM.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
import { Access, fullRights, powerPve, uuid, viewOnly } from "./helpers/pve-power-fake.mjs";
const C = await import(ROOT + "/packages/modules/proxmox/dist/clock.js");
const pve = (await import(ROOT + "/packages/modules/proxmox/dist/index.js")).default;

let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// time is moved on by hand, for Lumina and for the simulated servers alike
const real = Date.now; let shift = 0; Date.now = () => real() + shift;
const DAY = 86_400, T = "lumina@pam!lumina", U = "lumina@pam";

// ---- the parts -----------------------------------------------------------------------------------------------------------
check("whether the guest agent is switched on is read from every way Proxmox writes it", ["1", "enabled=1", "1,fstrim_cloned_disks=1", "fstrim_cloned_disks=1,enabled=1", 1, "yes"].every(C.agentOn) && ["", undefined, "0", "enabled=0,type=virtio", "fstrim_cloned_disks=1", "0,fstrim_cloned_disks=1"].every((x) => !C.agentOn(x)));
{
  const at = (v) => [{ Package: "pve-manager", Version: "9.9.9" }, { Package: "qemu-server", OldVersion: v, Version: "99.0.0" }];
  check("Proxmox sets clocks itself from qemu-server 9.2.19 on: the installed one counts, not the one that could be installed", C.clockWay("9.3.1", at("9.2.26")).sets && C.clockWay("9.2.31", at("9.2.19")).sets && !C.clockWay("9.3.0", at("9.2.18")).sets && !C.clockWay("8.4.1", at("8.4.2")).sets && !C.clockWay("7.4-17", at("7.4-4")).sets);
  check("without that list, the version of Proxmox says it", C.clockWay("9.3.1", null).sets && C.clockWay("10.0", null).sets && !C.clockWay("9.2.40", null).sets && !C.clockWay(undefined, null).sets);
  check("the right for a command in the VM has another name from version 9 on", C.clockWay("9.0.3", null).right === "VM.GuestAgent.Unrestricted" && C.clockWay("8.4.1", null).right === "VM.Monitor" && C.clockWay("7.4-17", null).right === "VM.Monitor");
}
{
  const t = Date.UTC(2027, 5, 30, 13, 0, 0), win = C.setTime("mswindows", t), ticks = BigInt(/FromFileTime\((\d+)\)/.exec(win.join(" "))[1]);
  check("the command for Linux and for FreeBSD", C.setTime("ubuntu", t).join(" ") === `date -s @${t / 1000}` && C.setTime("freebsd", t).join(" ") === `date -f %s ${t / 1000}`);
  check("the one for Windows names the same moment, and adds the time it takes to start", Number(ticks / 10_000n) - 11_644_473_600_000 === t && win.join(" ").endsWith("Set-Date ([DateTime]::FromFileTime(" + ticks + ")+((Get-Date)-(Get-Process -Id $PID).StartTime))"), win.join(" "));
  check("no word of them is split when Proxmox 7 takes them as one line", ["ubuntu", "freebsd", "mswindows"].every((o) => C.setTime(o, t).every((x) => !/[\s,;]/.test(x))));
}
check("times in words", C.howLong(45 * DAY) === "45 days" && C.howLong(3 * 3600) === "3 hours" && C.howLong(600) === "10 minutes" && C.howLong(51) === "51 seconds" && C.howLong(1) === "1 second");

// ---- with a Proxmox around it --------------------------------------------------------------------------------------------
const NEW = { version: "9.3.1", server: "9.2.26" }, V9 = { version: "9.0.11", server: "9.0.23" }, V8 = { version: "8.4.1", server: "8.4.2" }, V7 = { version: "7.4-17", server: "7.4-4" };
const nine = (v) => v.version.startsWith("9");
async function rig(version, vm = {}, { access = fullRights(T, nine(version)), mem = new Map(), ...o } = {}) {
  const fake = await powerPve({ vms: [{ vmid: 104, name: "web-dev", agent: {}, ...vm }], access, ...version, ...o });
  const w = { fake, mem, notes: [], warned: [] };
  w.open = async () => { w.inst = await pve.create(pve.configSchema.parse(fake.config()), { instanceId: "P", log: { info() {}, warn: (m) => w.warned.push(m), error() {} }, emit() {}, memory: { get: (k) => (mem.has(k) ? JSON.parse(mem.get(k)) : null), set: (k, v) => { mem.set(k, JSON.stringify(v)); } }, note: (a, v, d) => w.notes.push(`${a} ${v} ${d}`) }); };
  await w.open();
  const jobs = () => Object.values(mem.has("clocks") ? JSON.parse(mem.get("clocks")) : {});
  /** time goes on, Lumina looks, and what it does about the clock is waited for */
  w.look = async (s = 0) => { shift += s * 1000; w.data = await w.inst.poll(); for (const t = real(); real() - t < 20_000; await sleep(20)) if (jobs().every((j) => !j.held && (j.state === "right" || j.next > Date.now() / 1000))) break; await sleep(30); w.data = await w.inst.poll(); w.g = w.data.guests.find((g) => g.vmid === 104); w.a = w.inst.alerts(w.data); w.alert = w.a.conditions.find((c) => c.key === "guest-clock:104"); return w.g; };
  /** it is suspended, sleeps for so many days, and is still asleep */
  w.nap = async (days = 45) => { await w.inst.guests.suspend(104, uuid(104)); await w.look(); fake.sleptLonger(104, days * DAY); fake.state.writes.length = 0; fake.state.ran.length = 0; await w.look(5); };
  w.did = () => fake.state.writes.map((x) => `${x.path.split("/").slice(5).join("/")}${Object.keys(x.body).length ? ` ${JSON.stringify(x.body)}` : ""}`);
  w.end = async () => { await w.inst.dispose?.(); fake.close(); };
  w.right = () => Math.abs(fake.behind(104)) < 1.5;
  await w.look(); await w.look();
  return w;
}
const SYNC = '{"sync-time-on-resume":1}';
{
  const w = await rig(NEW);
  await w.nap();
  check("(the simulated VM sleeps)", w.g.status === "stopped" && w.g.suspended && w.g.woke === undefined && w.g.clock === undefined);
  await w.inst.guests.wake(104, uuid(104), true); await w.look();
  check("Proxmox 9.3: woken by Lumina, its clock is set on the way, with one request", w.right() && w.did().join("|") === `status/start ${SYNC}`, `${w.did().join("|")}, ${w.fake.behind(104)} s`);
  check("that is shown, and nobody is bothered", w.g.clock?.state === "right" && !w.g.clock.behind && w.g.may.clock === true && !w.alert && w.notes.length === 0, JSON.stringify(w.g.clock));
  await w.look(2 * DAY); check("for a day", w.g.clock === null);

  await w.nap(); w.fake.start(104); await w.look(5);
  check("somebody else wakes it: it is behind for as long as it slept", w.fake.behind(104) > 44 * DAY && w.g.woke > 0 && w.g.clock === null, `${w.fake.behind(104)} s`);
  check("and as long as nobody asked Lumina for it, it is left alone", w.did().length === 0);
  w.inst.guests.clock(104, uuid(104), true); await w.look(1);
  check("asked for, it is paused and goes on at once, and then its clock is right", w.right() && w.did().join("|") === `status/resume ${SYNC}|status/suspend|status/resume ${SYNC}` && !w.fake.vm(104).paused, `${w.did().join("|")}, ${w.fake.behind(104)} s`);
  check("how far it was behind is shown, and it is in the history of changes", w.g.clock?.state === "right" && Math.round(w.g.clock.behind / DAY) === 45 && w.g.clock.slept > 0 && w.notes.length === 1 && /^guest-clock 104 web-dev: its clock was 45 days behind and was set right by Proxmox$/.test(w.notes[0]), `${JSON.stringify(w.g.clock)} ${w.notes}`);
  w.inst.guests.clock(104, uuid(104), true); await w.look(5); check("told twice about the same sleep it does nothing more", w.did().length === 3);

  await w.look(2 * DAY); await w.nap(3); await w.inst.guests.wake(104, uuid(104), false); await w.look(5);
  check("when it is not wanted, it keeps the clock it had", w.did().join("|") === "status/start" && w.fake.behind(104) > 2 * DAY && w.g.clock === null && !w.alert, w.did().join("|"));
  await w.end();
}
{
  const w = await rig(NEW, { agent: { hwclock: false } });
  await w.nap(); w.fake.start(104); await w.look(); w.inst.guests.clock(104, uuid(104), true); await w.look(1);
  check("a Linux without \"hwclock\" reports an error although its clock is right: the clock counts", w.right() && w.g.clock.state === "right" && !w.alert && w.fake.state.ran.length === 0);
  await w.end();
}
{
  // the server and Lumina do not agree on the time: the server's counts, and nothing goes round in circles
  const w = await rig(NEW); w.fake.state.hostOff = 3600_000;
  await w.nap(); await w.inst.guests.wake(104, uuid(104), true); await w.look(1); await w.look(700);
  check("when Lumina's own clock is wrong, the server's counts", Math.abs(w.fake.behind(104) + 3600) < 2 && w.g.clock.state === "right" && w.did().length === 1, `${w.fake.behind(104)} s, ${w.did().join("|")}`);
  await w.end();
}
{
  const w = await rig(NEW, { off: 300 * DAY * 1000 });
  await w.nap(10); w.fake.start(104); await w.look(); w.inst.guests.clock(104, uuid(104), true); await w.look(1);
  check("one that is ahead of the time was set that way on purpose: left alone", w.did().length === 0 && w.g.clock === null, `${w.fake.behind(104) / DAY} days`);
  await w.end();
}
{
  const w = await rig(NEW, { agent: { up: false } });
  await w.nap(); await w.inst.guests.wake(104, uuid(104), true); await w.look(1);
  check("its guest agent does not answer yet: Lumina waits, and raises nothing", w.g.clock.state === "setting" && !w.alert && w.a.covered.includes("guest-clock:104"));
  await w.look(100); check("(still)", w.g.clock.state === "setting");
  await w.look(120);
  check("after three minutes people are asked to look, in a note that is sent like a warning", w.g.clock.state === "unseen" && w.alert?.severity === "info" && w.alert.tell === "warning" && w.alert.title === "Check the clock of web-dev (VM 104)" && /its guest agent does not answer/.test(w.alert.detail), JSON.stringify(w.alert));
  check("and it was never paused for nothing", w.did().join("|") === `status/start ${SYNC}`, w.did().join("|"));
  w.fake.vm(104).agent.up = true; await w.look(650);
  check("it answers later: then its clock is set after all, and the alert ends as fixed", w.right() && w.g.clock.state === "right" && !w.alert && !w.a.covered.includes("guest-clock:104"));
  await w.end();
}
{
  const w = await rig(NEW, { agent: undefined });
  await w.nap(); await w.inst.guests.wake(104, uuid(104), true); await w.look(1);
  check("no guest agent: people are told at once", w.g.clock.state === "unseen" && /not switched on in Proxmox/.test(w.alert?.detail ?? ""), w.alert?.detail);
  await w.look(DAY + 700); check("for a day, and then it ends quietly", w.g.clock === null && !w.alert && w.a.covered.includes("guest-clock:104"));
  await w.end();
}
{
  const w = await rig(NEW, { agent: { set: false } });
  await w.nap(); w.fake.start(104); await w.look(); w.inst.guests.clock(104, uuid(104), true); await w.look(1);
  check("the agent does not take the time from Proxmox: then a command in the VM does it", w.right() && w.fake.state.ran.length === 1 && w.notes[0]?.endsWith("set right with a command in the VM"), JSON.stringify(w.fake.state.ran));
  await w.end();
}
{
  const w = await rig(NEW, { agent: { set: false, exec: false } });
  await w.nap(); w.fake.start(104); await w.look(); w.inst.guests.clock(104, uuid(104), true); await w.look(1);
  check("nothing works: it is said how far it is behind, and why", w.g.clock.state === "wrong" && w.alert?.severity === "warning" && w.alert.title === "The clock of web-dev (VM 104) is 45 days behind" && /does not take commands, as is usual on Red Hat/.test(w.alert.detail), JSON.stringify(w.alert));
  for (let i = 0; i < 8; i++) await w.look(601);
  const pauses = w.did().filter((x) => x === "status/suspend").length;
  check("it is tried three times, not for ever, and the reason stays the true one", pauses === 3 && !w.fake.vm(104).paused && /does not take commands/.test(w.alert.detail), `${pauses} ${w.alert.detail}`);
  w.fake.vm(104).off = 0; await w.look(601); check("somebody sets it: noticed, and the alert ends as fixed", w.g.clock.state === "right" && !w.alert && !w.a.covered.includes("guest-clock:104"));
  await w.end();
}
{
  // letting it go on fails at first
  const w = await rig(NEW);
  await w.nap(); w.fake.start(104); await w.look(); w.fake.state.stuck = 2; w.inst.guests.clock(104, uuid(104), true); await w.look(1);
  check("Proxmox does not let it go on at first: it is asked again until it does", !w.fake.vm(104).paused && w.right() && w.g.clock.state === "right" && w.fake.state.stuck === 0, w.did().join("|"));
  await w.end();
}
{
  // Lumina was restarted in the moment between pausing and going on
  const w = await rig(NEW);
  await w.nap(); w.fake.start(104); await w.look();
  const t = Math.floor(Date.now() / 1000), job = { uid: uuid(104), since: t - 45 * DAY, woke: t, next: t, set: 0, state: "setting", behind: 45 * DAY, why: null, held: t };
  const paused = () => { const v = w.fake.vm(104); v.paused = true; v.froze = Date.now() + v.off; };
  await w.inst.dispose?.(); paused(); w.mem.set("clocks", JSON.stringify({ 104: job })); w.fake.state.writes.length = 0;
  await w.open(); await w.look(); await w.look(1);
  check("Lumina was restarted while it was paused: it goes on first of all", !w.fake.vm(104).paused && w.right() && w.g.clock.state === "right", w.did().join("|"));
  // the same, but Proxmox does not answer about it for a while
  await w.inst.dispose?.(); paused(); w.mem.set("clocks", JSON.stringify({ 104: { ...job, woke: Math.floor(Date.now() / 1000), next: Math.floor(Date.now() / 1000) + 3600, held: Math.floor(Date.now() / 1000) - 60 } }));
  await w.open(); w.data = await w.inst.poll(); w.a = w.inst.alerts(w.data);
  const held = w.a.conditions.find((c) => c.key === "guest-held:104");
  check("a VM that does not go on is a critical alert", held?.severity === "critical" && held.title === "web-dev (VM 104) is paused" && /Resume/.test(held.detail), JSON.stringify(held));
  await w.end();
}
{
  // put to sleep by somebody in the moment in which it was paused: it must not be woken by that
  const w = await rig(NEW);
  await w.nap(); const t = Math.floor(Date.now() / 1000);
  await w.inst.dispose?.(); w.mem.set("clocks", JSON.stringify({ 104: { uid: uuid(104), since: t - DAY, woke: t, next: t, set: 0, state: "setting", behind: DAY, why: null, held: t } })); w.fake.state.writes.length = 0;
  await w.open(); await w.look(); await w.look(700);
  check("one that was put to sleep meanwhile is never woken over its clock", w.fake.vm(104).lock === "suspended" && w.did().length === 0 && !w.mem.get("clocks").includes("104"), w.did().join("|"));
  await w.end();
}
{
  const w = await rig(NEW);
  await w.nap(); w.fake.start(104); await w.look(); w.fake.vm(104).lock = "backup"; w.inst.guests.clock(104, uuid(104), true); await w.look(1);
  check("while a backup of it runs, it waits", w.did().length === 0 && w.g.clock.state === "setting");
  w.inst.guests.clock(104, uuid(104), false); delete w.fake.vm(104).lock; await w.look(15); check("not wanted any more meanwhile: nothing is done", w.did().length === 0 && w.g.clock === null && w.fake.behind(104) > 44 * DAY);
  w.fake.vm(104).lock = "backup"; w.inst.guests.clock(104, uuid(104), true); await w.look(1);
  delete w.fake.vm(104).lock; await w.look(15); check("and sets the clock afterwards", w.right() && w.g.clock.state === "right");
  // another VM with its number
  await w.look(2 * DAY); await w.nap(); w.fake.start(104); await w.look(); w.fake.vm(104).conf.smbios1 = `uuid=${uuid(999)}`; w.inst.guests.clock(104, uuid(104), true); await w.look(1);
  check("another VM has its number now: nothing is done to that one", w.did().length === 0 && w.g.clock === null);
  await w.end();
}
{
  // a role that only holds what the time limits need, on Proxmox 9.3: Lumina may not look at the clock, and does not need to
  const access = new Access({ nine: true, acl: { "/": { [T]: ["Lim"], [U]: ["Lim"] } } }); access.roles.Lim = ["VM.Audit", "VM.PowerMgmt", "VM.Config.Disk", "Datastore.Audit", "Datastore.AllocateSpace", "Sys.Audit"];
  const w = await rig(NEW, {}, { access });
  await w.nap(); w.fake.start(104); await w.look(); w.inst.guests.clock(104, uuid(104), true); await w.look(1);
  check("without the right to look at the clock, Proxmox still sets it and says so", w.right() && w.g.clock.state === "right" && w.g.clock.behind === null && w.fake.state.ran.length === 0, `${w.did().join("|")} ${JSON.stringify(w.g.clock)}`);
  const c = await w.inst.guests.check(104);
  check("and no other right is asked for", c.clock.by === "server" && c.clock.right === null && c.setup.one.plain === "" && c.setup.one.clock === "" && c.setup.one.remove === c.setup.one.both, JSON.stringify(c.clock));
  await w.look(2 * DAY); w.fake.vm(104).agent.up = false; await w.nap(); w.fake.start(104); await w.look(); w.inst.guests.clock(104, uuid(104), true); await w.look(1);
  check("nor is it set when nobody answers in the VM: that is said", w.g.clock.state === "unseen" && /does not answer/.test(w.alert.detail), w.alert?.detail);
  await w.end();
}

// ---- older versions: a command in the VM ------------------------------------------------------------------------------------
for (const [name, v, form] of [["7.4", V7, "string"], ["8.4", V8, "array"], ["9.0", V9, "array"]]) {
  const w = await rig(v);
  await w.nap(); await w.inst.guests.wake(104, uuid(104), true); await w.look(1);
  const first = w.fake.state.writes.filter((x) => x.path.endsWith("/start")).map((x) => Object.keys(x.body).length), ex = w.fake.state.writes.filter((x) => x.path.endsWith("/agent/exec"));
  check(`Proxmox ${name} does not know the setting: woken without it, and a command in the VM sets the clock`, w.right() && first.join() === "1,0" && ex.length === 1 && (Array.isArray(ex[0].body.command) ? "array" : typeof ex[0].body.command) === form && /^date -s @\d{10}$/.test(w.fake.state.ran[0].line.join(" ")), `${JSON.stringify(ex[0]?.body)}, ${w.fake.behind(104)} s`);
  check("it is never paused for that", !w.did().includes("status/suspend") && w.g.clock.state === "right" && Math.round(w.g.clock.behind / DAY) === 45 && w.notes.length === 1 && /with a command in the VM$/.test(w.notes[0]), w.did().join("|"));
  await w.end();
}
for (const [os, ostype] of [["freebsd", "other"], ["mswindows", "win10"], [null, "win11"]]) {
  const w = await rig(V8, { agent: { os: os ?? "" }, conf: { ostype } });
  if (os === null) w.fake.vm(104).agent.os = ""; // an old agent that cannot say which system it is: then Proxmox's setting tells
  await w.nap(); await w.inst.guests.wake(104, uuid(104), true); await w.look(1);
  const line = w.fake.state.ran[0]?.line.join(" ") ?? "";
  check(`${os ?? "an old agent on Windows"}: its own command`, os === null ? /^powershell/.test(line) : w.right() && w.g.clock.state === "right", line);
  await w.end();
}
{
  const w = await rig(V8, { agent: { os: "rocky", exec: false } });
  await w.nap(); await w.inst.guests.wake(104, uuid(104), true); await w.look(1);
  check("Rocky Linux on an older Proxmox: its agent takes no commands, and that is said", w.g.clock.state === "wrong" && /does not take commands/.test(w.alert.detail) && /45 days behind/.test(w.alert.title) && w.fake.state.ran.length === 0, w.alert?.detail);
  check("in the dialog too", (await w.inst.guests.check(104)).clock.agent === "refuses");
  await w.end();
}
{
  const w = await rig(V8, { agent: { deny: "date: cannot set date: Operation not permitted\nsecond line" } });
  await w.nap(); await w.inst.guests.wake(104, uuid(104), true); await w.look(1);
  check("the command fails: with its own words", w.g.clock.state === "wrong" && /the command in it failed \(date: cannot set date: Operation not permitted\)/.test(w.alert.detail), w.alert?.detail);
  await w.look(2 * DAY); w.fake.vm(104).agent.deny = `@everyone <b>\u202e*look*</b> ${"x".repeat(500)}`; await w.nap(); await w.inst.guests.wake(104, uuid(104), true); await w.look(1);
  check("whatever is written in the VM, no more than a plain line of it gets into an alert", /failed \(everyone blook\/b x+\)/.test(w.alert.detail) && w.alert.detail.length < 420, w.alert?.detail);
  await w.end();
}
{
  const w = await rig(V8, { agent: { stubborn: true } });
  await w.nap(); await w.inst.guests.wake(104, uuid(104), true); await w.look(1); for (let i = 0; i < 6; i++) await w.look(601);
  check("something in it turns the clock back: three tries, and then it is only looked at", w.fake.state.ran.length === 3 && /turned it back/.test(w.alert.detail), w.alert?.detail);
  await w.end();
}
{
  // a view-only token that gets the rights to suspend, but none for the guest agent
  const access = viewOnly(T), w = await rig(V8, {}, { access });
  let c = await w.inst.guests.check(104);
  check("the dialog knows who would set the clock, and what is missing for it", c.clock.by === "lumina" && c.clock.right === "VM.Monitor" && c.clock.agent === "unknown" && w.g.may.clock === false, JSON.stringify(c.clock));
  access.pveum(c.setup.one.plain); c = await w.inst.guests.check(104);
  check("the usual commands do not give that right along the way", c.rights.suspend && c.rights.store && !c.rights.remove && c.clock.right === "VM.Monitor" && !/Monitor/.test(c.setup.one.plain + c.setup.one.remove) && c.setup.one.plain === "", c.setup.one.clock.replace(/\n/g, " ; "));
  w.inst.dispose?.(); await w.open(); await w.look();
  await w.nap(); await w.inst.guests.wake(104, uuid(104), true); await w.look(1);
  check("without it: woken, and people are told to check the clock, with the right that is missing", w.g.clock.state === "unseen" && /Lumina's token may not use its guest agent \(missing: VM\.Monitor\)/.test(w.alert.detail) && w.fake.state.ran.length === 0, w.alert?.detail);
  const had = [...access.of(T, "/vms/104")]; access.pveum(c.setup.one.clock); c = await w.inst.guests.check(104);
  check("the commands with the clock give that one right, for this VM only, and nothing is lost", c.clock.right === null && c.clock.agent === "ready" && had.every((p) => access.of(T, "/vms/104").has(p)) && !access.of(T, "/vms/105").has("VM.Monitor") && !access.of(T, "/vms/104").has("VM.Allocate"), [...access.of(T, "/vms/104")].join(", "));
  await w.look(650); check("and then the clock is set without waking it again", w.right() && w.g.clock.state === "right" && !w.alert, `${w.fake.behind(104)} s`);
  await w.end();
}
{
  const access = viewOnly(T), w = await rig(V8, {}, { access });
  const c = await w.inst.guests.check(104); access.pveum(c.setup.all.both); const d = await w.inst.guests.check(104);
  check("all of it for every VM in one go", d.rights.suspend && d.rights.store && d.rights.remove && d.clock.right === null && d.setup === null && access.of(T, "/vms/999").has("VM.Monitor"), c.setup.all.both.replace(/\n/g, " ; "));
  check("the role says in its name what is in it", /role add LuminaTimeLimitDeleteClock /.test(c.setup.all.both) && /role add LuminaTimeLimitClock /.test(c.setup.all.clock) && /role add LuminaTimeLimit /.test(c.setup.all.plain));
  await w.end();
}
{
  const states = [];
  for (const [vm, ver] of [[{}, NEW], [{ agent: undefined }, NEW], [{ agent: { up: false } }, NEW], [{ status: "stopped" }, NEW], [{}, V8], [{ agent: { exec: false } }, NEW]]) { const w = await rig(ver, vm); const c = (await w.inst.guests.check(104)).clock; states.push(`${c.by}:${c.agent}:${c.right}`); await w.end(); }
  check("what the dialog says about the guest agent", states.join(" ") === "server:ready:null server:off:null server:silent:null server:unknown:null lumina:ready:null server:ready:null", states.join(" "));
}
{
  // suspending and setting the clock do not get in each other's way
  const w = await rig(NEW, {}, { taskMs: 400 });
  await w.inst.guests.suspend(104, uuid(104)); await sleep(600); await w.look(); w.fake.sleptLonger(104, 45 * DAY); w.fake.start(104); await w.inst.poll(); w.fake.state.writes.length = 0;
  w.inst.guests.clock(104, uuid(104), true); await sleep(250);
  const no = await w.inst.guests.suspend(104, uuid(104)).then(() => null, (e) => e); check("while its clock is being set it is not suspended", no?.constructor.name === "GuestBusy" && /its clock is being set/.test(no.message), no?.message);
  await w.look(1); check("the clock is right after that, and the VM runs", w.right() && !w.fake.vm(104).paused && w.g.clock.state === "right", w.did().join("|"));
  await w.inst.guests.suspend(104, uuid(104)); await sleep(600); await w.look(); check("then it can be", w.fake.vm(104).lock === "suspended" && !w.mem.get("clocks").includes("104"));
  await w.end();
}
{
  // off is not asleep: it starts with the right time
  const w = await rig(NEW, { status: "stopped" });
  w.fake.start(104); await w.look(5); check("one that was only off is not taken for one that slept", w.g.status === "running" && w.g.woke === null && w.g.clock === null);
  await w.inst.guests.suspend(104, uuid(104)); await w.look(); w.fake.sleptLonger(104, 9 * DAY);
  const start = w.inst.actions.find((a) => a.id === "start"); w.fake.state.writes.length = 0;
  await start.run(start.input.parse({ node: "pve", type: "qemu", vmid: 104, clock: true }), {}); await w.look(1);
  check("\"Wake up\" on the card sets its clock too, also without a time limit", w.right() && w.did().join("|") === `status/start ${SYNC}` && w.g.clock.state === "right", w.did().join("|"));
  await w.inst.guests.suspend(104, uuid(104)); await w.look(); w.fake.state.writes.length = 0;
  await start.run(start.input.parse({ node: "pve", type: "qemu", vmid: 104 }), {}); await w.look(1);
  check("and a plain start is a plain start", w.did().join("|") === "status/start" && w.g.clock === null, w.did().join("|"));
  await w.end();
}
{
  const { trackGuests } = await import(ROOT + "/packages/modules/proxmox/dist/guests.js"), vm = (o) => [{ vmid: 104, node: "pve", ...o }], t = 1_800_000_000;
  const a = trackGuests({ 104: { off: t - 30 * DAY } }, vm({ status: "stopped", lock: "suspended" }), [], new Set(), t), b = trackGuests(a.book, vm({ status: "running" }), [], new Set(), t + 60), c = trackGuests(b.book, vm({ status: "running" }), [], new Set(), t + 120), d = trackGuests(c.book, vm({ status: "stopped" }), [], new Set(), t + 180), e = trackGuests(d.book, vm({ status: "running" }), [], new Set(), t + 240);
  check("one that slept before this version came is counted from when it went off", a.book[104].asleep === t - 30 * DAY && b.book[104].woke.join() === `${t - 30 * DAY},${t + 60}`);
  check("that is kept while it runs, and forgotten once it was switched off in between", c.book[104].woke.join() === b.book[104].woke.join() && !c.changed && !d.book[104].asleep && !e.book[104].woke, JSON.stringify([c.book, d.book, e.book]));
}
{
  // Proxmox takes its sample in the moment in which the VM is paused, and says so for some seconds more
  const w = await rig(NEW, {}, { slowMs: 1500 });
  await w.nap(); await sleep(1600); w.fake.start(104); await sleep(1600); await w.look(40); w.inst.guests.clock(104, uuid(104), true); await w.look(1);
  const said = async () => (await (await fetch(`${w.fake.url}/api2/json/cluster/resources`, { headers: { Authorization: `PVEAPIToken=${T}=secret-secret` } })).json()).data.find((x) => x.vmid === 104).status;
  check("(the simulated Proxmox still says that it is paused)", await said() === "paused");
  check("an instant of being paused is not taken for a VM that stopped", w.g.status === "running" && w.g.offSince === null && w.g.woke > 0 && !w.a.conditions.some((c) => c.key === "guest-stopped:104"), `${w.g.status} ${w.a.conditions.map((c) => c.key)}`);
  await sleep(1600); w.fake.vm(104).paused = true; w.fake.vm(104).froze = Date.now(); await w.look(60);
  check("nor is one that somebody paused for longer: it is shown as paused", w.g.status === "paused" && w.g.offSince === null && !w.a.conditions.some((c) => /^guest-(stopped|held):104$/.test(c.key)), `${w.g.status} ${w.a.conditions.map((c) => c.key)}`);
  await w.end();
}
{
  // the list could not be read: nothing is assumed about the alerts
  const w = await rig(NEW, { agent: undefined });
  const a = w.inst.alerts({ ...w.data, listed: false, guests: [] }); check("while the list of VMs cannot be read, such an alert stays as it is", a.unknown.includes("guest-clock:") && a.unknown.includes("guest-held:"));
  await w.end();
}
Date.now = real;
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
