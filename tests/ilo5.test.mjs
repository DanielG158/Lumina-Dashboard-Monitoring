// A fake iLO 5 (Gen10) that answers the way HPE's iLO 5 Redfish does, to check the module reads it.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
const http = await import("node:http");
const mod = (await import(ROOT + "/packages/modules/ilo4/dist/index.js")).default;
const { healthComponents } = await import(ROOT + "/packages/modules/ilo4/dist/index.js");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const M = (...ids) => ({ Members: ids.map((i) => ({ "@odata.id": i })) });
const routes = {
  "/redfish/v1/Systems/1/": {
    PowerState: "On", Model: "ProLiant DL380 Gen10", SKU: "826565-B21", BiosVersion: "U30 v2.76 (02/09/2023)",
    Status: { Health: "Warning", HealthRollup: "Warning" },
    ProcessorSummary: { Count: 2, Model: "Intel Xeon Gold 6138", Status: { HealthRollup: "OK" } },
    MemorySummary: { TotalSystemMemoryGiB: 256, Status: { HealthRollup: "Warning" } },
    Oem: { Hpe: { PostState: "FinishedPost", PowerRegulatorMode: "Dynamic", AggregateHealthStatus: {
      AgentlessManagementService: "Unavailable", FanRedundancy: "Redundant", PowerSupplyRedundancy: "NotRedundant",
      Fans: { Status: { Health: "OK" } }, Memory: { Status: { Health: "Warning" } }, Storage: { Status: { Health: "OK" } }, Temperatures: { Status: { Health: "OK" } } } } },
  },
  "/redfish/v1/Chassis/1/Power/": { PowerControl: [{ PowerConsumedWatts: 288 }], PowerSupplies: [{ Name: "HpeServerPowerSupply", Status: { Health: "OK", State: "Enabled" }, Oem: { Hpe: { BayNumber: 1 } } }] },
  "/redfish/v1/Chassis/1/Thermal/": { Temperatures: [{ Name: "01-Inlet Ambient", ReadingCelsius: 26, UpperThresholdCritical: 42 }], Fans: [{ Name: "Fan 1", Reading: 32, ReadingUnits: "Percent", Status: { Health: "OK", State: "Enabled" } }] },
  "/redfish/v1/Chassis/1/": { Oem: { Hpe: {} } },
  "/redfish/v1/UpdateService/FirmwareInventory/": M("/redfish/v1/UpdateService/FirmwareInventory/1/"),
  "/redfish/v1/UpdateService/FirmwareInventory/1/": { Name: "iLO 5", Version: "2.81 Jul 07 2023" },
  "/redfish/v1/Managers/1/": { FirmwareVersion: "iLO 5 v2.81", Status: { Health: "OK" }, Oem: { Hpe: { License: { LicenseString: "iLO Advanced", LicenseType: "Perpetual" } } } },
  "/redfish/v1/Managers/1/EthernetInterfaces/": M("/redfish/v1/Managers/1/EthernetInterfaces/1/"),
  "/redfish/v1/Managers/1/EthernetInterfaces/1/": { MacAddress: "aa", SpeedMbps: 1000 },
  "/redfish/v1/Systems/1/SmartStorage/": { Status: { Health: "OK" } },
  "/redfish/v1/Systems/1/SmartStorage/ArrayControllers/": M("/redfish/v1/Systems/1/SmartStorage/ArrayControllers/0/"),
  "/redfish/v1/Systems/1/SmartStorage/ArrayControllers/0/": { Model: "HPE Smart Array P408i-a SR Gen10", Status: { Health: "OK" }, Links: { PhysicalDrives: { "@odata.id": "/redfish/v1/Systems/1/SmartStorage/ArrayControllers/0/DiskDrives/" } } },
  "/redfish/v1/Systems/1/SmartStorage/ArrayControllers/0/DiskDrives/": M("/redfish/v1/Systems/1/SmartStorage/ArrayControllers/0/DiskDrives/0/"),
  "/redfish/v1/Systems/1/SmartStorage/ArrayControllers/0/DiskDrives/0/": { Location: "1I:1:1", Model: "EG001200JWJNQ", CapacityMiB: 1144641, MediaType: "HDD", InterfaceType: "SAS", Status: { Health: "OK" }, CurrentTemperatureCelsius: 34 },
  "/redfish/v1/Systems/1/BaseNetworkAdapters/": M("/redfish/v1/Systems/1/BaseNetworkAdapters/1/"),
  "/redfish/v1/Systems/1/BaseNetworkAdapters/1/": { Name: "HPE Ethernet 1Gb 4-port 331i", PhysicalPorts: [{ Name: "Port 1", MacAddress: "bb", SpeedMbps: 1000, Status: { Health: "OK", State: "Enabled" } }] },
  "/redfish/v1/Systems/1/Processors/": M("/redfish/v1/Systems/1/Processors/1/"),
  "/redfish/v1/Systems/1/Processors/1/": { Id: "1", Socket: "Proc 1", Model: "Intel Xeon Gold 6138", TotalCores: 20, TotalThreads: 40, Status: { Health: "OK" } },
  "/redfish/v1/Systems/1/Memory/": M("/redfish/v1/Systems/1/Memory/1/", "/redfish/v1/Systems/1/Memory/2/"),
  "/redfish/v1/Systems/1/Memory/1/": { DeviceLocator: "PROC 1 DIMM 1", CapacityMiB: 32768, MemoryDeviceType: "DDR4", OperatingSpeedMhz: 2666, RankCount: 2, ErrorCorrection: "MultiBitECC", Status: { State: "Enabled", Health: "OK" }, Oem: { Hpe: { DIMMStatus: "GoodInUse" } } },
  "/redfish/v1/Systems/1/Memory/2/": { DeviceLocator: "PROC 1 DIMM 2", Status: { State: "Absent" }, Oem: { Hpe: { DIMMStatus: "NotPresent" } } },
  "/redfish/v1/Systems/1/LogServices/IML/Entries/": M(), "/redfish/v1/Managers/1/LogServices/IEL/Entries/": M(),
};
const srv = http.createServer((req, res) => { const b = routes[req.url]; if (!b) { res.writeHead(404); res.end("{}"); return; } res.setHeader("content-type", "application/json"); res.end(JSON.stringify(b)); }).listen(0, "127.0.0.1");
await new Promise((r) => srv.once("listening", r));
const inst = await mod.create({ host: `http://127.0.0.1:${srv.address().port}`, username: "u", password: "p", verifyTls: false }, { log: { info() {}, warn() {}, error() {} } });
let d = await inst.poll();
for (let i = 0; i < 30 && !(d.storage && d.memory.dimms && d.firmware); i++) { await new Promise((r) => setTimeout(r, 300)); d = await inst.poll(); }
check("overall health and power are read", d.health === "Warning" && d.power.nowW === 288 && d.postState === "FinishedPost");
check("processor and memory health use iLO 5's spelling (HealthRollup)", d.cpu.health === "OK" && d.memory.health === "Warning", `${d.cpu.health}/${d.memory.health}`);
check("the iLO's own breakdown names what is wrong", d.healthParts.some((x) => x.name === "Memory" && x.health === "Warning") && d.healthParts.some((x) => x.name === "Power Supply Redundancy"), JSON.stringify(d.healthParts));
check("drives are found through the standard @odata.id link", d.storage?.drives.length === 1 && d.storage.drives[0].capacityGB === 1200 && d.storage.drives[0].tempC === 34, JSON.stringify(d.storage?.drives));
check("memory modules use iLO 5 names; empty slots are left out", d.memory.dimms?.length === 1 && d.memory.dimms[0].sizeGB === 32 && d.memory.dimms[0].mhz === 2666 && d.memory.dimms[0].type === "DDR4", JSON.stringify(d.memory.dimms));
check("firmware list comes from the update service", d.firmware?.some((f) => f.version.startsWith("2.81")), JSON.stringify(d.firmware));
check("network adapters are found under BaseNetworkAdapters", d.network?.[0]?.name?.includes("331i") && d.network[0].ports.length === 1);
check("iLO 5 license is read from Oem.Hpe", d.ilo?.license === "iLO Advanced");
check("PSU bay number is read from Oem.Hpe", d.supplies[0].name === "Bay 1", d.supplies[0].name);
const alerts = inst.alerts(d).conditions;
const sh = alerts.find((a) => a.key === "server-health");
check("a Warning is a warning alert, not critical, and says why", sh?.severity === "warning" && sh.detail === "Reported by iLO: Power Supply Redundancy: NotRedundant", JSON.stringify(sh));
const mh = alerts.find((a) => a.key === "memory-health");
check("the memory has its own alert, graded like the iLO grades it, so the summary does not repeat it", mh?.severity === "warning" && /does not say which module/.test(mh.detail), JSON.stringify(mh));
check("healthComponents tolerates missing data", healthComponents({}).length === 0);
await inst.dispose?.();

// ===== what an iLO 5 says about drives: its own error counts, and why it is not happy, without its web pages =====
{
  const { driveVerdict, stateFromReasons } = await import(ROOT + "/packages/modules/ilo4/dist/index.js");
  const C = "/redfish/v1/Systems/1/SmartStorage/ArrayControllers/0/";
  const drive = (n, over = {}) => ({ Location: `1I:3:${n}`, Model: "AL14SEB120N", SerialNumber: `FAKE000${n}`, CapacityMiB: 1144641, MediaType: "HDD", InterfaceType: "SAS", Status: { Health: "OK" }, CurrentTemperatureCelsius: 41, DiskDriveStatusReasons: ["None"], DiskDriveUse: "Data", UncorrectedReadErrors: 0, UncorrectedWriteErrors: 0, ...over });
  const set = (list) => { routes[C + "DiskDrives/"] = M(...list.map((_, i) => `${C}DiskDrives/${i}/`)); list.forEach((x, i) => { routes[`${C}DiskDrives/${i}/`] = x; }); };
  const store = new Map(), memory = { get: (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), set: (k, v) => { store.set(k, JSON.stringify(v)); } };
  const look = async () => {
    const i = await mod.create({ host: `http://127.0.0.1:${srv.address().port}`, username: "u", password: "p", verifyTls: false }, { log: { info() {}, warn() {}, error() {} }, memory });
    let x = await i.poll(); for (let n = 0; n < 40 && !x.storage; n++) { await new Promise((r) => setTimeout(r, 200)); x = await i.poll(); }
    const by = Object.fromEntries(i.alerts(x).conditions.filter((c) => c.key.startsWith("drive")).map((c) => [c.key, c])); await i.dispose?.();
    return { s: x.storage, by };
  };
  routes[C + "LogicalDrives/"] = M(C + "LogicalDrives/1/");
  routes[C + "LogicalDrives/1/"] = { LogicalDriveNumber: 1, Raid: "5", CapacityMiB: 100, Status: { Health: "OK" }, LogicalDriveStatusReasons: ["Ok"] };
  routes[C].Links.LogicalDrives = { "@odata.id": C + "LogicalDrives/" };
  set([drive(1, { UncorrectedReadErrors: 19 }), drive(2, { UncorrectedReadErrors: 1 }), drive(3)]);
  const a = await look();
  check("[drives] an iLO 5's own count of unrecovered reads and writes is read, without any SSH setup", a.s.drives[0].iloErrors?.read === 19 && a.s.drives[2].iloErrors.write === 0 && a.s.smartRead === undefined, JSON.stringify(a.s.drives.map((x) => x.iloErrors)));
  check("[drives] 19 of them is a warning although the iLO calls the drive OK, one is a note, none is nothing", a.by["drive-smart:FAKE0001"]?.severity === "warning" && /still reports it OK/.test(a.by["drive-smart:FAKE0001"].detail) && a.by["drive-smart:FAKE0002"]?.severity === "info" && !a.by["drive-smart:FAKE0003"], JSON.stringify(a.by));
  check("[drives] a volume whose reason is just 'Ok' has nothing to explain", a.s.logical[0]?.reasons.length === 0, JSON.stringify(a.s.logical[0]?.reasons));
  set([drive(1, { UncorrectedReadErrors: 24, UncorrectedWriteErrors: 1 }), drive(2, { UncorrectedReadErrors: 1 }), drive(3)]);
  const b = await look();
  check("[drives] the count going up is an alert, across a restart", /19 → 25 reads or writes it could not recover/.test(b.by["drive-growth:FAKE0001"]?.detail ?? "") && !b.by["drive-growth:FAKE0002"], JSON.stringify(b.by["drive-growth:FAKE0001"]));
  check("[drives] the page gets it under one name, whoever counted", b.s.drives[0].smartTrend.rise.uncorrected.to === 25 && b.s.drives[0].smartTrend.rise.iloUncorrected === undefined && b.s.drives[0].smartTrend.points.every((p) => typeof p.c.uncorrected === "number"), JSON.stringify(b.s.drives[0].smartTrend));

  set([
    drive(1, { Status: { Health: "Warning" }, DiskDriveStatusReasons: ["PredictiveFail"] }), drive(2, { Status: { Health: "Critical" }, DiskDriveStatusReasons: ["Failed"] }),
    drive(3, { Status: { Health: "Warning" }, DiskDriveStatusReasons: ["Rebuilding"] }), drive(4, { Status: { Health: "Warning" } }), drive(5, { DiskDriveStatusReasons: ["NonAuthenticDrive"] }), drive(6, { DiskDriveUse: "Spare" }),
  ]);
  const c = await look();
  const t = (n) => c.by[`drive:FAKE000${n}`];
  check("[drives] without the web pages, a predicted failure is called that and not 'has failed'", t(1)?.severity === "warning" && /is predicted to fail/.test(t(1).title), JSON.stringify(t(1)));
  check("[drives] a failed drive is still critical", t(2)?.severity === "critical" && /has failed/.test(t(2).title), JSON.stringify(t(2)));
  check("[drives] a rebuilding drive is not a broken one", !t(3) && c.s.drives[2].state === "Rebuilding");
  check("[drives] a 'Warning' without a reason is not turned into a failure", t(4)?.severity === "warning" && /needs a look/.test(t(4).title) && /marks it "Warning" without saying why/.test(t(4).detail), JSON.stringify(t(4)));
  check("[drives] other reasons are named, and a spare is a spare", /not a supported drive/.test(t(5)?.title ?? "") && !t(6) && c.s.drives[5].role === "Spare", JSON.stringify([t(5), c.s.drives[5].role]));
  check("[drives] the worst of several reasons counts", stateFromReasons(["Rebuilding", "PredictiveFail"]) === "Predicted to fail" && stateFromReasons(["TransientDataDrive", "Unknown"]) === null && stateFromReasons(["Unrecoverable"]) === "Failed");
  check("[drives] verdicts: worn-out SSD, critical without a reason, a rebuild that is also expected to fail", driveVerdict({ state: "Worn out", health: "Warning" }) === "other" && driveVerdict({ health: "Critical", reasons: [] }) === "failed" && driveVerdict({ state: "Rebuilding", health: "Warning", reasons: ["PredictiveFail"] }) === "predicted" && driveVerdict({ state: "OK", health: "OK", reasons: [] }) === null);
}

// ===== parts that are gone: what is left of them may well be fine =====
{
  const { missingParts } = await import(ROOT + "/packages/modules/ilo4/dist/index.js");
  const fans = (...n) => { routes["/redfish/v1/Chassis/1/Thermal/"] = { Temperatures: [], Fans: n.map((i) => ({ FanName: `Fan ${i}`, CurrentReading: 19, Units: "Percent", Status: { Health: "OK", State: "Enabled" } })) }; };
  const entry = (Id, Message, minutesAgo, Severity = "Warning") => ({ Id: String(Id), Created: new Date(Date.now() - minutesAgo * 60_000).toISOString(), Severity, Message });
  const log = (...e) => { routes["/redfish/v1/Systems/1/LogServices/IML/Entries/"] = { Members: [], Items: e }; };
  const store = new Map(), memory = { get: (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), set: (k, v) => { store.set(k, JSON.stringify(v)); } };
  const look = async () => {
    const i = await mod.create({ host: `http://127.0.0.1:${srv.address().port}`, username: "u", password: "p", verifyTls: false }, { log: { info() {}, warn() {}, error() {} }, memory });
    let x = await i.poll(); for (let n = 0; n < 60 && !x.logs.iml; n++) { await new Promise((r) => setTimeout(r, 200)); x = await i.poll(); }
    const a = i.alerts(x); await i.dispose?.();
    return { x, one: a.conditions.find((c) => c.key === "iml:1"), two: a.conditions.find((c) => c.key === "iml:2"), quiet: a.covered };
  };
  const notRedundant = "System Fans Not Redundant (Location System)", cord = "System Power Supply: Input Power Loss or Unplugged Power Cord, Verify Power Supply Input (Power Supply 2)";
  fans(1, 2, 3, 4, 5, 6, 7); log(entry(9, "Server power restored", 60, "OK")); await look();
  fans(4, 5, 6, 7); log(entry(1, notRedundant, 10), entry(2, cord, 10));
  let r = await look();
  check("[parts] three of seven fans are gone: the warning stays although the other four are fine, and names them, across a restart", r.one?.severity === "warning" && r.one.detail === `${notRedundant}. No longer there: Fan 1, Fan 2, Fan 3` && !r.quiet.includes("iml:1"), JSON.stringify([r.one, r.x.gone]));
  check("[parts] a cord that is back in is history as before", !r.two && r.quiet.includes("iml:2"), JSON.stringify(r.two));
  routes["/redfish/v1/Systems/1/"].PowerState = "Off"; fans();
  r = await look();
  check("[parts] a server that is off lists no fans, and that is not read as fans that are gone", !r.x.gone.fans, JSON.stringify(r.x.gone));
  routes["/redfish/v1/Systems/1/"].PowerState = "On"; fans(1, 2, 3, 4, 5, 6, 7);
  r = await look();
  check("[parts] all fans are back: the entry is history", !r.one && r.quiet.includes("iml:1") && !r.x.gone.fans, JSON.stringify([r.one, r.x.gone]));
  fans(4, 5, 6, 7); log(entry(1, notRedundant, 10, "Repaired")); r = await look();
  check("[parts] an entry that the iLO marks as repaired is over, and may be told as fixed", !r.one && !r.quiet.includes("iml:1"), JSON.stringify([r.one, r.quiet]));
  log(entry(1, notRedundant, 4 * 1440), entry(2, "A fault of another kind", 4 * 1440)); r = await look();
  check("[parts] after three days an entry is closed without a word: nobody said that it was fixed", !r.one && !r.two && r.quiet.includes("iml:1") && r.quiet.includes("iml:2"), JSON.stringify(r.quiet));
  const seen = {}, t0 = 1e12, H = 3600_000;
  missingParts(seen, ["a", "b"], t0);
  check("[parts] a part is remembered for three days, and the note is not rewritten with every look", missingParts(seen, ["a", "b"], t0 + 60_000).changed === false && missingParts(seen, ["a"], t0 + 2 * H).gone[0] === "b" && missingParts(seen, ["a"], t0 + 80 * H).gone.length === 0 && !("b" in seen), JSON.stringify(seen));
}
srv.close();
process.exit(ok ? 0 : 1);
