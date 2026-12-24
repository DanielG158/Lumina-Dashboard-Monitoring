// Fewer, better alerts: losses judged over a while, one that keeps coming and going is one message, a problem two devices see is told
// once, an iLO's summary of a problem is not a second problem, a short hiccup is not "unreachable", and how often a thing happens.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "lumina-alertq-"));
process.env.LUMINA_DATA = dir;
process.env.LUMINA_DOWN_AFTER_SECONDS = "60";
const { AlertEngine, FLAP_AT, FLAP_QUIET_S } = await import(ROOT + "/packages/core/dist/alerts.js");
const { openDb } = await import(ROOT + "/packages/core/dist/db.js");
const { renderEmail } = await import(ROOT + "/packages/core/dist/email.js");
const { ModuleRegistry } = await import(ROOT + "/packages/core/dist/registry.js");
const net = await import(ROOT + "/packages/modules/netcheck/dist/index.js");
const ilo = await import(ROOT + "/packages/modules/ilo4/dist/index.js");
const pve = await import(ROOT + "/packages/modules/proxmox/dist/index.js");
const remote = await import(ROOT + "/packages/modules/lumina-remote/dist/index.js");
const sdk = await import(ROOT + "/packages/sdk/dist/index.js");

let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
let nDb = 0;
const makeEngine = (store = openDb(join(dir, `t${++nDb}.db`)), o = {}) => {
  const sent = [];
  let emits = 0;
  const engine = new AlertEngine(store, { emit() { emits++; } }, async (n) => { sent.push(n); }, () => ({ confirmPolls: o.confirm ?? 1, muted: o.muted ?? [] }), () => null, o.deps);
  return { engine, sent, store, emits: () => emits };
};
const cond = (key, extra = {}) => ({ key, severity: "warning", title: `Problem ${key}`, ...extra });
const poll = (engine, id, conditions, at, extra = {}) => engine.evaluate(id, { conditions, down: false, error: null, ...extra }, at);

// ---- packet loss -----------------------------------------------------------------------------------------------------
{
  const t0 = 1_800_000_000_000;
  const samples = (list, every = 30_000) => list.map((loss, i) => ({ at: t0 + i * every, loss, ok: loss < 100, error: loss < 100 ? null : "timed out" }));
  const at = (list, every) => net.lossWindow(samples(list, every), t0 + (list.length - 1) * (every ?? 30_000));
  check("one lost ping in two checks in a row is 5% over five minutes, not 25%", at([0, 0, 0, 0, 0, 0, 0, 0, 25, 25]).lossPct === 5, JSON.stringify(at([0, 0, 0, 0, 0, 0, 0, 0, 25, 25])));
  check("a line that keeps losing a quarter is noticed", at([25, 25, 25, 25, 25, 25, 25, 25, 25, 25]).lossPct === 25);
  check("with fewer than three checks nothing is said yet", at([100, 100]) === null);
  check("a check that runs every 5 minutes is judged on its last three", at([0, 0, 0, 50, 50, 50], 300_000).lossPct === 50 && at([0, 0, 0, 50, 50, 50], 300_000).checks === 3);
  const http = at([0, 100, 0, 0, 100, 0, 100, 0, 0, 0]);
  check("a site that fails now and then is counted in checks", http.failed === 3 && http.checks === 10 && http.lastError === "timed out", JSON.stringify(http));

  const inst = await net.default.create({ targets: "Line | ping | 192.0.2.1\nSite | http | https://example.com", packets: 4, warnLatencyMs: 150, warnLossPct: 20 }, { log: { info() {}, warn() {}, error() {} } });
  const base = { ok: true, ms: 5, lossPct: 0, error: null, recentLossPct: 0 };
  const data = (line, site) => ({ targets: [{ ...base, name: "Line", kind: "ping", target: "192.0.2.1", ...line }, { ...base, name: "Site", kind: "http", target: "https://example.com", ...site }], speed: null, icmpBlocked: false, warn: { latencyMs: 150, lossPct: 20, minDownMbps: null } });
  const w = (lossPct, extra = {}) => ({ window: { minutes: 5, checks: 10, failed: 0, lossPct, lastError: null, ...extra } });
  let r = inst.alerts(data({ lossPct: 50, ...w(5) }, w(0)));
  check("a single bad check raises nothing", r.conditions.length === 0, JSON.stringify(r.conditions));
  r = inst.alerts(data(w(24), w(30, { failed: 3, lastError: "HTTP 502" })));
  check("sustained loss does, with the figure over the whole window", /24% lost to 192.0.2.1 over the last 5 min/.test(r.conditions.find((c) => c.key === "check-loss:Line")?.detail ?? ""), JSON.stringify(r.conditions));
  const s = r.conditions.find((c) => c.key === "check-loss:Site");
  check("and a web check that keeps failing now and then is described as that", s?.title === "Site fails now and then" && /3 of the last 10 checks of https:\/\/example.com failed \(HTTP 502\)/.test(s.detail), JSON.stringify(s));
  r = inst.alerts(data({ window: null }, w(0)));
  check("right after a start it leaves an open alert as it is", r.unknown.includes("check-loss:Line") && !r.conditions.length, JSON.stringify(r));
  await inst.dispose();
}

// ---- coming and going ------------------------------------------------------------------------------------------------
{
  const { engine, sent, store, emits } = makeEngine();
  let t = Math.floor(Date.now() / 1000) - 3000;
  const blip = async (gap = 120) => { await poll(engine, "Net", [cond("loss")], t); t += 60; await poll(engine, "Net", [], t); t += gap; };
  for (let i = 0; i < FLAP_AT - 1; i++) await blip();
  check("the first times it comes and goes are ordinary: raised and resolved", sent.length === 2 * (FLAP_AT - 1) && sent.filter((n) => n.resolved).length === FLAP_AT - 1, sent.map((n) => (n.resolved ? "fixed" : "new")).join(" "));
  const before = sent.length;
  await blip();
  const last = sent[sent.length - 1];
  check("the fourth time within the hour it is announced once more, saying it keeps coming and going", sent.length === before + 1 && !last.resolved && last.lines.some((l) => /keeps coming and going: 4 times in the last hour/.test(l)), JSON.stringify(last?.lines));
  let a = engine.active()[0];
  check("and stays open while it is away, saying since when it is quiet", engine.active().length === 1 && a.flaps === 4 && a.goneAt === t - 120, JSON.stringify({ flaps: a?.flaps, goneAt: a?.goneAt, t }));
  const e0 = emits();
  await blip(); await blip(); await blip();
  a = engine.active()[0];
  check("it comes back three more times without a word", sent.length === before + 1 && a.flaps === 7, `${sent.length} sent, ${a.flaps} times`);
  check("open pages are told each time it goes or returns", emits() - e0 >= 6, String(emits() - e0));
  const gone = t - 120;
  await poll(engine, "Net", [], gone + FLAP_QUIET_S + 60);
  check("after seven times a quarter of an hour of quiet is not enough", sent.length === before + 1 && engine.active().length === 1);
  await poll(engine, "Net", [], gone + 90 * 60 - 5);
  check("still open just before it has been quiet long enough", engine.active().length === 1 && sent.length === before + 1);
  await poll(engine, "Net", [], gone + 90 * 60 + 1);
  check("then it is over, with one message that says so", engine.active().length === 0 && sent.length === before + 2 && sent.at(-1).resolved && sent.at(-1).lines.some((l) => /quiet for 90 minutes/.test(l)), JSON.stringify(sent.at(-1)));
  const row = store.events.recent(1)[0];
  check("the history has when it really ended, not when Lumina was sure of it", row.resolvedTs === gone, `${row.resolvedTs} vs ${gone}`);
  const mail = renderEmail(sent[before]);
  check("the email carries the note too", /keeps coming and going/.test(mail.text) && /keeps coming and going/.test(mail.html));
  check("seven visits, four entries in the history", store.events.search({ limit: 50 }).total === FLAP_AT, String(store.events.search({ limit: 50 }).total));

  const again = makeEngine(store);
  await poll(again.engine, "Net", [cond("loss")], Math.floor(Date.now() / 1000));
  check("after a restart it still knows how often it was raised within the hour", again.engine.active()[0]?.flaps >= FLAP_AT, String(again.engine.active()[0]?.flaps));
}
{
  // muting one that is flapping closes it at once; and a parent that is only "flapping, now back" does not hold others back
  const muted = [];
  const { engine, sent } = makeEngine(undefined, { muted });
  let t = Math.floor(Date.now() / 1000) - 2000;
  for (let i = 0; i < FLAP_AT; i++) { await poll(engine, "Net", [cond("loss")], t); await poll(engine, "Net", [], t + 30); t += 60; }
  check("(it is open and away)", engine.active()[0]?.goneAt > 0);
  muted.push("Net\tloss");
  const n = sent.length;
  await poll(engine, "Net", [], t);
  check("muting it closes it without a message", engine.active().length === 0 && sent.length === n);

  const failing = new Set();
  const dep = makeEngine(undefined, { deps: { parentOf: (id) => (id === "NAS" ? "Switch" : null), childrenOf: () => [], failing: (id) => failing.has(id), graceSec: () => 30 } });
  let u = Math.floor(Date.now() / 1000) - 2000;
  for (let i = 0; i < FLAP_AT; i++) {
    await dep.engine.evaluate("Switch", { conditions: null, down: true, error: "timeout" }, u);
    await poll(dep.engine, "Switch", [], u + 30); u += 60;
  }
  check("(the switch is still listed as coming and going, but answers now)", dep.engine.active()[0]?.key === "unreachable" && dep.engine.active()[0].goneAt !== null);
  await poll(dep.engine, "NAS", [cond("disk")], u);
  check("a device behind it is reported, because the switch is up", dep.sent.at(-1)?.instanceId === "NAS" && !dep.engine.active().find((a) => a.instanceId === "NAS")?.heldBy, JSON.stringify(dep.sent.at(-1)?.title));
}

// ---- it gets worse -------------------------------------------------------------------------------------------------
{
  const { engine, sent, store } = makeEngine();
  let t = Math.floor(Date.now() / 1000) - 20_000;
  const at = async (severity, title = "Storage is nearly full") => { t += 60; await poll(engine, "PVE", [cond("full", { severity, title })], t); };
  await at("warning");
  check("(a warning is told)", sent.length === 1 && sent[0].severity === "warning");
  engine.acknowledge("PVE", "full", "boss", null);
  await at("critical", "Storage is full");
  check("a warning that turns critical is told again, and says what it was", sent.length === 2 && sent[1].severity === "critical" && !sent[1].resolved && sent[1].title === "Storage is full" && sent[1].lines.includes("It was a warning before."), JSON.stringify(sent[1]));
  check("an 'I know' about the warning does not cover it, and there is no 'fixed' in between", engine.active().length === 1 && engine.active()[0].acknowledged === null && !sent.some((n) => n.resolved));
  check("the history shows both steps, but it counts as one time", store.events.search({ limit: 9 }).total === 2 && store.events.habit("PVE", "full", t - 86400).times === 1, JSON.stringify(store.events.habit("PVE", "full", t - 86400)));
  for (const s of ["warning", "critical", "warning", "critical"]) await at(s);
  check("going up and down around the line is not told each time", sent.length === 2, String(sent.length));
  await at("warning"); t += 3700; await at("warning"); await at("critical", "Storage is full");
  check("but after an hour at the lower level it is news again", sent.length === 3 && sent[2].severity === "critical", String(sent.length));

  const two = makeEngine(undefined, { confirm: 2 });
  let u = Math.floor(Date.now() / 1000) - 5000;
  const step = async (severity) => { u += 60; await poll(two.engine, "PVE", [cond("hot", { severity })], u); };
  await step("warning"); await step("warning"); await step("critical"); await step("warning");
  check("one poll above the line is not enough when two are asked for", two.sent.length === 1);
  await step("critical"); await step("critical");
  check("...two are", two.sent.length === 2 && two.sent[1].severity === "critical", String(two.sent.length));
}

// ---- how often -------------------------------------------------------------------------------------------------------
{
  const { engine, sent, store } = makeEngine();
  const now = Math.floor(Date.now() / 1000);
  // three visits on three different days, two minutes each
  for (const d of [9, 6, 3]) { const id = store.events.insert({ instanceId: "UPS", key: "bat", severity: "warning", title: "On battery", detail: null }); store.events.resolve(id); }
  const D = (await import("node:module")).createRequire(ROOT + "/packages/core/package.json")("better-sqlite3");
  const raw = new D(join(dir, `t${nDb}.db`));
  raw.prepare("UPDATE events SET ts = ? - id * 3 * 86400, resolved_ts = ? - id * 3 * 86400 + 120").run(now, now); raw.close();
  await poll(engine, "UPS", [cond("bat", { title: "On battery" })], now);
  check("a message says how often it happened lately and how long it usually takes", sent[0]?.lines.some((l) => l === "4th time in 30 days, usually over after 2 min."), JSON.stringify(sent[0]?.lines));
  const h = store.events.habit("UPS", "bat", now - 30 * 86400);
  check("the same figures are there for the Alerts page", h.times === 4 && h.typicalSec === 120, JSON.stringify(h));
  const noisy = store.events.noisiest(now - 30 * 86400, 10);
  check("and for the list of what comes up most", noisy.length === 1 && noisy[0].times === 4 && noisy[0].title === "On battery", JSON.stringify(noisy));
  await poll(engine, "UPS", [cond("bat"), cond("new")], now + 1);
  check("something that is new has no such note", !sent.at(-1).lines.some((l) => /time in 30 days/.test(l)), JSON.stringify(sent.at(-1).lines));
}

// ---- one disk, two devices -------------------------------------------------------------------------------------------
{
  const { engine, sent, store } = makeEngine();
  const now = Math.floor(Date.now() / 1000);
  const ids = (w, s) => sdk.diskIds("disk", { wwn: w, serial: s });
  const byPve = (sev = "info") => cond("disk-defects:pve:/dev/sdb", { severity: sev, title: "Disk /dev/sdb", same: { ids: ids("0x5000C500A1B2C3D4", "5000c500a1b2c3d4"), weight: 1 } });
  const byIlo = (sev = "info") => cond("drive-smart:TEST0001", { severity: sev, title: "Drive in bay 2", same: { ids: ids("5000c500a1b2c3d4", "TEST0001"), weight: 2 } });
  await poll(engine, "PVE", [byPve()], now);
  check("Proxmox sees it first: raised", sent.length === 1 && engine.active().length === 1);
  await poll(engine, "iLO", [byIlo()], now + 1);
  await poll(engine, "PVE", [byPve()], now + 2);
  check("the iLO, which knows the bay, takes over: one alert, and no 'fixed' for the other", engine.active().length === 1 && engine.active()[0].instanceId === "iLO" && !sent.some((n) => n.resolved), sent.map((n) => `${n.resolved ? "fixed " : ""}${n.title}`).join(" | "));
  check("it is known to be told by another one", engine.coveredNow().some((c) => c.instanceId === "PVE" && c.key === "disk-defects:pve:/dev/sdb"));
  const again = makeEngine(store);
  await poll(again.engine, "PVE", [byPve()], now + 3);
  check("after a restart Proxmox does not raise it again before the iLO has been read", again.sent.length === 0 && again.engine.active().every((a) => a.instanceId === "iLO"));
  await poll(engine, "PVE", [byPve("critical")], now + 4);
  check("when Proxmox says something worse than the iLO, it is raised", engine.active().some((a) => a.instanceId === "PVE" && a.severity === "critical"));
  await poll(engine, "iLO", [byIlo("critical")], now + 5); await poll(engine, "PVE", [byPve("critical")], now + 6);
  check("until the iLO says so too", engine.active().filter((a) => a.instanceId === "PVE").length === 0);
  engine.clearInstance("iLO");
  await poll(engine, "PVE", [byPve()], now + 7);
  check("without the iLO, Proxmox tells it again", engine.active().some((a) => a.instanceId === "PVE"));
  check("two disks without a usable number are never taken for one", sdk.diskIds("disk", { serial: "unknown" }).length === 0 && sdk.diskIds("disk", { serial: "0000000000" }).length === 0 && sdk.diskIds("disk", {}).length === 0);
  check("the world-wide name of a SATA drive is put together from its parts", sdk.wwnOf({ wwn: { naa: 5, oui: 9528, id: 65526794396 } }) === "5002538f41b3889c" && sdk.wwnOf({ logical_unit_id: "0x5000C500A1B2C3D4" }) === "5000c500a1b2c3d4" && sdk.wwnOf({}) === null);
}

// ---- the iLO: a cause and its summary --------------------------------------------------------------------------------
{
  const quiet = { log: { info() {}, warn() {}, error() {} } };
  const inst = await ilo.default.create({ host: "http://127.0.0.1:9", username: "u", password: "p", verifyTls: false }, quiet);
  const dimm = (status) => ({ slot: "PROC 2 DIMM 5", status, sizeGB: 32, type: "DDR4", part: "000000-001" });
  const parts = (o) => Object.entries({ "Bios Or Hardware Health": "Warning", Fans: "OK", Memory: "OK", Storage: "OK", "Power Supplies": "OK", ...o }).map(([name, health]) => ({ name, health }));
  const base = { powerState: "On", health: "Warning", healthParts: parts({ Memory: "Warning" }), memory: { health: "Warning", dimms: [dimm("Degraded")] }, storage: null, temperatures: [], fans: [], supplies: [] };
  let r = inst.alerts(base);
  const real = (x) => x.conditions.filter((c) => c.severity !== "info").map((c) => c.key);
  check("one worn memory module is one alert, not three", real(r).join() === "dimm:PROC 2 DIMM 5", real(r).join());
  check("the summaries of it are closed quietly", r.covered.sort().join() === "memory-health,server-health", r.covered.join());
  check("it is a warning, like the iLO itself says, and names the part to order", r.conditions[0].severity === "warning" && /is degraded/.test(r.conditions[0].title) && /32 GB DDR4 part 000000-001/.test(r.conditions[0].detail) && /Plan to replace it/.test(r.conditions[0].detail), JSON.stringify(r.conditions[0]));
  r = inst.alerts({ ...base, health: "Critical", memory: { health: "Critical", dimms: [dimm("MapOutError")] } });
  check("when the iLO calls the memory critical, so does Lumina", r.conditions[0].severity === "critical" && /The iLO says: map out error/.test(r.conditions[0].detail), JSON.stringify(r.conditions[0]));
  r = inst.alerts({ ...base, memory: { health: "Warning", dimms: [] } });
  check("a memory problem without a module to point at is still told", real(r).join() === "memory-health", real(r).join());
  r = inst.alerts({ ...base, healthParts: parts({ Memory: "Warning", Network: "Critical" }) });
  check("a part nothing else explains keeps the summary, naming only that part", real(r).sort().join() === "dimm:PROC 2 DIMM 5,server-health" && r.conditions.find((c) => c.key === "server-health").detail === "Reported by iLO: Network: Critical", JSON.stringify(r.conditions.map((c) => [c.key, c.detail])));
  r = inst.alerts({ ...base, healthParts: [], memory: { health: "OK", dimms: [] } });
  check("a server that is unwell without saying why is told", real(r).join() === "server-health", real(r).join());

  const { engine, sent } = makeEngine();
  const t = Math.floor(Date.now() / 1000);
  await poll(engine, "Srv", [cond("server-health"), cond("memory-health")], t);
  await poll(engine, "Srv", [cond("dimm:5")], t + 1, { covered: ["server-health", "memory-health"] });
  check("when the cause turns up later, the summaries close without being called fixed", engine.active().map((a) => a.key).join() === "dimm:5" && !sent.some((n) => n.resolved), sent.map((n) => `${n.resolved ? "fixed " : ""}${n.title}`).join(" | "));
  await inst.dispose();
}

// ---- Proxmox disks in the same words ---------------------------------------------------------------------------------
{
  const ata = pve.parseSmart({ attributes: [{ id: 5, raw: "2" }, { id: 197, raw: "8" }, { id: 198, raw: "8" }] });
  check("a sector that is waiting and unreadable is not counted as two bad ones", ata.defects === 2 && ata.pending === 8 && ata.uncorrected === 8, JSON.stringify(ata));
  check("each count is judged by itself: 2, 8 and 8 are a few, not eighteen", sdk.driveWear(ata).level === "few" && sdk.driveWear({ defects: 10 }).level === "many" && sdk.driveWear({ defects: 0, pending: null }).level === "none", sdk.driveWear(ata).facts);
  check("the age is in months for a young drive, in years for an old one", sdk.driveAge(2470) === "Powered on 3 months" && sdk.driveAge(63609) === "Powered on 7.3 years" && sdk.driveAge(700) === "Powered on 1 month" && sdk.driveAge(null) === null, sdk.driveAge(2470));
}

// ---- unreachable: three polls that also take a while -----------------------------------------------------------------
{
  const io = { emit() {}, to: () => ({ emit() {} }) };
  const log = { info() {}, warn() {}, error() {}, child: () => log };
  const reg = new ModuleRegistry(io, log);
  let up = true;
  const seen = [];
  reg.register({ id: "fake", name: "Fake", description: "", multiInstance: true, fields: [], pollIntervalMs: 3_600_000, configSchema: { parse: (x) => x }, create: async () => ({ poll: async () => { if (!up) throw new Error("timed out"); return {}; }, status: async () => "connected", actions: [] }) });
  reg.onPoll = (p) => seen.push(p);
  await reg.start("fake", "UPS", {});
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  up = false;
  const states = [];
  for (let i = 0; i < 40; i++) { clock += 2000; await reg.refresh("UPS"); states.push(reg.state("UPS").status); }
  Date.now = realNow;
  const firstDown = states.indexOf("disconnected");
  check("a device asked every 2 seconds is not called unreachable after 6 of them, but after a minute", states[2] === "degraded" && firstDown >= 29 && firstDown <= 31, `first at poll ${firstDown + 1}`);
  check("how long it has been failing is known", reg.state("UPS").failingSince !== null);
  up = true;
  await reg.refresh("UPS");
  check("one answer and it is fine again", reg.state("UPS").status === "connected" && reg.state("UPS").failingSince === null);
  await reg.stop("UPS");
}

// ---- another Lumina --------------------------------------------------------------------------------------------------
{
  const d = remote.digest(
    [{ instanceId: "Srv-1", moduleId: "ilo4", status: "connected" }, { instanceId: "Srv-2", moduleId: "ilo4", status: "connected" }, { instanceId: "Back", moduleId: "lumina", status: "connected" }],
    { active: [{ instanceId: "Srv-1", key: "drive:a", severity: "warning", title: "Drive in bay 3 is wearing out", acknowledged: { by: "", at: 1, until: null } }, { instanceId: "Srv-2", key: "unreachable", severity: "critical", title: "Srv-2 is unreachable", goneAt: 5 }], covered: [{ instanceId: "Srv-1", key: "server-health" }, { instanceId: "Back", key: "x" }] },
  );
  const inst = await remote.default.create({ url: "https://192.0.2.1", label: "Office", verifyTls: false }, {});
  const r = inst.alerts({ label: "Office", ...d });
  check("an alert from another Lumina says which device there", r.conditions[0].title === "Office · Srv-1: Drive in bay 3 is wearing out" && r.conditions[1].title === "Office: Srv-2 is unreachable", r.conditions.map((c) => c.title).join(" | "));
  check("and brings where it is from, whether someone there is on it, and that it is away", r.conditions[0].origin.device === "Srv-1" && r.conditions[0].origin.acknowledged === true && r.conditions[1].origin.goneAt === 5, JSON.stringify(r.conditions.map((c) => c.origin)));
  check("what the other one folded into another alert is not called fixed here", r.covered.join() === "remote:Srv-1:server-health", r.covered.join());
}

console.log(ok ? "\nall alert-quality checks passed" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
