// Drive health behind a hardware RAID controller: the script that runs on the server (against a fake /sys and a fake smartctl),
// the parser for smartctl's JSON, Lumina's SSH key and the locked-down setup, the ssh call (against a fake ssh), and the iLO card
// end to end: SMART numbers attached to the iLO's bays by serial, alerts, a failed reading and what anonymous viewers see.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import http from "node:http";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "lumina-smart-"));
process.env.LUMINA_DATA = join(dir, "data");
const sdk = await import(ROOT + "/packages/sdk/dist/index.js");
const ilo = await import(ROOT + "/packages/modules/ilo4/dist/index.js");
const { redactState, forViewer } = await import(ROOT + "/packages/core/dist/redact.js");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const conds = (r) => (Array.isArray(r) ? r : r.conditions);

// ===== smartctl JSON =====
const sas = (serial, { defects = 0, unread = 0, hours = 60000, vendorKeys = "scsi" } = {}) => ({
  device: { name: "/dev/sda", type: "cciss", protocol: "SCSI" },
  ...(vendorKeys === "scsi" ? { scsi_vendor: "TOSHIBA", scsi_product: "AL14SEB120N" } : { vendor: "TOSHIBA", product: "AL14SEB120N" }),
  serial_number: serial, smart_status: { passed: true }, temperature: { current: 35 }, power_on_time: { hours, minutes: 29 },
  scsi_grown_defect_list: defects,
  scsi_error_counter_log: { read: { total_uncorrected_errors: unread, gigabytes_processed: "3521614.050" }, write: { total_uncorrected_errors: 0, gigabytes_processed: "191546.279" } },
});
{
  const d = sdk.parseSmartctl(sas("TESTA0000001", { defects: 36, unread: 19, hours: 63609 }), "cciss,5", "/dev/sda");
  check("SAS drive: bad sectors, unrecovered reads, hours, data read and written", d.protocol === "SAS" && d.defects === 36 && d.uncorrected === 19 && d.powerOnHours === 63609 && d.readTB === 3521.6 && d.writtenTB === 191.5 && d.tempC === 35 && d.passed === true && d.model === "TOSHIBA AL14SEB120N", JSON.stringify(d));
  check("smartctl 7.2's names for vendor and product work too", sdk.parseSmartctl(sas("X", { vendorKeys: "old" })).model === "TOSHIBA AL14SEB120N");
  const ata = sdk.parseSmartctl({ device: { protocol: "ATA", type: "sat" }, model_name: "ST4000VN008", serial_number: "ZDH1", smart_status: { passed: true }, power_on_time: { hours: 20000 }, temperature: { current: 33 }, logical_block_size: 512,
    ata_smart_attributes: { table: [{ id: 5, raw: { value: 8 } }, { id: 197, raw: { value: 2 } }, { id: 187, raw: { value: 3 } }, { id: 241, raw: { value: 20_000_000_000 } }] } });
  check("SATA drive: reallocated, pending, uncorrectable and written from its attributes", ata.defects === 8 && ata.pending === 2 && ata.uncorrected === 3 && ata.writtenTB === 10.2, JSON.stringify(ata));
  const nvme = sdk.parseSmartctl({ device: { protocol: "NVMe" }, model_name: "Samsung 980", serial_number: "S1", smart_status: { passed: true }, nvme_smart_health_information_log: { power_on_hours: 900, media_errors: 0, percentage_used: 7, data_units_written: 10_000_000, data_units_read: 20_000_000, temperature: 41, critical_warning: 0 } });
  check("NVMe drive: wear, media errors, data written", nvme.wearPct === 7 && nvme.uncorrected === 0 && nvme.writtenTB === 5.1 && nvme.readTB === 10.2 && nvme.powerOnHours === 900 && nvme.tempC === 41, JSON.stringify(nvme));
  const failing = sdk.parseSmartctl({ device: { protocol: "NVMe" }, serial_number: "S2", nvme_smart_health_information_log: { critical_warning: 4 } });
  check("an NVMe drive whose reliability is degraded counts as failing", failing.passed === false);
  const r = sdk.parseSmartReport(JSON.stringify({ lumina: 1, host: "prox1", drives: [{ via: "cciss,0", device: "/dev/sda", smart: sas("A") }, { via: "cciss,0", device: "/dev/sdb", smart: sas("a") }, { via: "direct", device: "/dev/sdc", smart: sas("B") }] }));
  check("a drive reached twice (two volumes on one controller) is counted once", r.drives.length === 2 && r.host === "prox1", JSON.stringify(r.drives.map((x) => x.serial)));
  let e1 = ""; try { sdk.parseSmartReport('{"lumina":1,"error":"smartctl is not installed on this server (apt install smartmontools)"}'); } catch (e) { e1 = e.message; }
  check("a report that says smartctl is missing is an error saying so", /not installed/.test(e1), e1);
  let e2 = ""; try { sdk.parseSmartReport("Welcome to Debian\n$ "); } catch (e) { e2 = e.message; }
  check("anything else (a login banner, a shell) is refused", /not a drive report/.test(e2), e2);
}

// ===== the same drive under two spellings of its serial number =====
{
  const two = "001730TESTAB        0EHTESTAB";
  const key = sdk.serialMatcher([two, "TESTA0000001", "WD 123456789"]);
  check("a serial field holding two numbers matches the iLO, which shows only the first", key(two) === key("001730TESTAB") && key(two) === "001730TESTAB", key(two));
  check("case and single spaces still do not matter, and other drives keep their whole number", key("testa0000001") === "TESTA0000001" && key("WD 123456789") === key("WD123456789"));
  check("a short first part is not enough to go by", sdk.serialMatcher(["AB1  99887766"])("AB1  99887766") === "AB199887766");
  const clash = sdk.serialMatcher(["001730TESTAB   0EH1", "001730TESTAB   0EH2"]);
  check("two drives that share the first number are never mixed up", clash("001730TESTAB   0EH1") !== clash("001730TESTAB   0EH2") && ![clash("001730TESTAB   0EH1"), clash("001730TESTAB   0EH2")].includes(clash("001730TESTAB")));
}

// ===== the script on the server, against a fake /sys and a fake smartctl =====
{
  const sys = join(dir, "sys");
  const dev = (path) => { mkdirSync(join(sys, "devices", path), { recursive: true }); return join(sys, "devices", path); };
  const block = (name, target, { model, vendor, removable = "0" }) => {
    mkdirSync(join(sys, "block", name), { recursive: true });
    writeFileSync(join(target, "model"), model + "\n");
    writeFileSync(join(target, "vendor"), vendor + "\n");
    writeFileSync(join(sys, "block", name, "removable"), removable + "\n");
    symlinkSync(target, join(sys, "block", name, "device"));
  };
  block("sda", dev("pci0/host0/target0:1:0/0:1:0:0"), { model: "LOGICAL VOLUME", vendor: "HP" });
  block("sdb", dev("pci0/host0/target0:1:0/0:1:0:1"), { model: "LOGICAL VOLUME", vendor: "HP" }); // the RAID 1 on the same controller
  block("sdc", dev("usb1/host5/target5:0:0/5:0:0:0"), { model: "SD/MMC CRW", vendor: "Generic-", removable: "1" });
  block("sdd", dev("pci1/host7/target7:0:0/7:0:0:0"), { model: "ST4000VN008-2DR1", vendor: "ATA" });
  const calls = join(dir, "smartctl-calls.log");
  const fakeSmartctl = join(dir, "smartctl");
  writeFileSync(fakeSmartctl, `#!/bin/sh
echo "$*" >> ${calls}
case "$*" in
  "-j --version") echo '{"smartctl":{"version":[7,3]}}' ;;
  "-j -a -d cciss,0 /dev/sda"|"-j -a -d cciss,1 /dev/sda"|"-j -a -d cciss,2 /dev/sda")
    n=$(echo "$*" | sed 's/.*cciss,\\([0-9]*\\).*/\\1/'); echo "{\\"device\\":{\\"protocol\\":\\"SCSI\\"},\\"serial_number\\":\\"S$n\\",\\"scsi_grown_defect_list\\":$n}" ;;
  "-j -a -n standby /dev/sdd") echo '{"device":{"protocol":"ATA"},"serial_number":"D1","model_name":"ST4000VN008"}' ;;
  *) echo '{"smartctl":{"exit_status":2}}' ;;
esac
`);
  chmodSync(fakeSmartctl, 0o755);
  const script = join(dir, "lumina-smart");
  writeFileSync(script, sdk.LUMINA_SMART_SCRIPT);
  const shells = ["sh", ...(existsSync("/bin/dash") ? ["dash"] : []), "bash"];
  for (const sh of shells) {
    const syn = spawnSync(sh, ["-n", script]);
    check(`the script is valid ${sh}`, syn.status === 0, syn.stderr.toString());
  }
  const run = (env) => execFileSync("sh", [script], { env: { ...process.env, ...env } }).toString();
  const out = run({ LUMINA_SMART_SYS: sys, LUMINA_SMARTCTL: fakeSmartctl });
  let rep = null; try { rep = sdk.parseSmartReport(out); } catch (e) { console.log(out); }
  check("it reports the drives behind the Smart Array and the one seen directly", rep && rep.drives.map((d) => d.serial).join(",") === "S0,S1,S2,D1", JSON.stringify(rep?.drives.map((d) => [d.via, d.serial])));
  const log = readFileSync(calls, "utf8");
  check("the second volume on the same controller is not asked again", !/\/dev\/sdb/.test(log), log);
  check("it stops asking after four numbers in a row answer nothing", /cciss,6 /.test(log) && !/cciss,7 /.test(log));
  check("the card reader is skipped", !/\/dev\/sdc/.test(log));
  check("disks seen directly are not woken from standby", /-n standby \/dev\/sdd/.test(log));
  let e = ""; try { sdk.parseSmartReport(run({ LUMINA_SMART_SYS: sys, LUMINA_SMARTCTL: join(dir, "nope") })); } catch (x) { e = x.message; }
  check("without smartctl it says how to install it", /apt install smartmontools/.test(e), e);
}

// ===== Lumina's key, the setup to paste, the ssh call =====
{
  for (const [text, want] of [["192.168.1.10", "192.168.1.10:22"], ["prox1.lan:2222", "prox1.lan:2222"], ["[fd00::5]:22", "fd00::5:22"]]) {
    const t = sdk.parseSshTarget(text);
    check(`server address "${text}" is understood`, `${t.host}:${t.port}` === want, JSON.stringify(t));
  }
  for (const bad of ["root@prox1", "-oProxyCommand=x", "prox1 ls", "prox1:99999", ""]) {
    let threw = false; try { sdk.parseSshTarget(bad); } catch { threw = true; }
    check(`"${bad}" is refused as a server address`, threw);
  }
  check("the iLO settings refuse a bad server address", !ilo.default.configSchema.safeParse({ host: "https://x", username: "u", password: "p", smartHost: "root@prox1" }).success && ilo.default.configSchema.safeParse({ host: "https://x", username: "u", password: "p", smartHost: "prox1:22" }).success);

  const pub = await sdk.ensureSshKey();
  const f = sdk.sshFiles();
  check("Lumina makes its own ed25519 key in its data folder, readable only by itself", /^ssh-ed25519 \S+ lumina@/.test(pub) && (statSync(f.key).mode & 0o077) === 0, pub.slice(0, 40));
  check("and keeps using the same key", (await sdk.ensureSshKey()) === pub);
  check("the address Lumina connects from is found", (await sdk.sourceAddressFor("127.0.0.1")) === "127.0.0.1");

  const { line, install } = sdk.smartSetup(pub, "10.8.0.6");
  check("the key line may only run the script, from Lumina's address, with nothing else allowed", line.startsWith(`restrict,from="10.8.0.6",command="/usr/local/bin/lumina-smart" ssh-ed25519 `), line.slice(0, 90));
  // run the setup in a sandbox: the same text with the two system paths moved into the test folder
  const box = join(dir, "box");
  mkdirSync(join(box, "bin"), { recursive: true });
  const boxed = install.replaceAll("/usr/local/bin/lumina-smart", join(box, "bin", "lumina-smart")).replaceAll("/root/.ssh", join(box, "ssh"));
  execFileSync("sh", ["-c", boxed]); execFileSync("sh", ["-c", boxed]);
  const ak = readFileSync(join(box, "ssh", "authorized_keys"), "utf8");
  check("pasting the setup installs the script and adds the key once, even when pasted twice", readFileSync(join(box, "bin", "lumina-smart"), "utf8") === sdk.LUMINA_SMART_SCRIPT.trimEnd() + "\n" && ak.trim() === line.replaceAll("/usr/local/bin/lumina-smart", join(box, "bin", "lumina-smart")) && (statSync(join(box, "bin", "lumina-smart")).mode & 0o111) !== 0, ak);

  // a fake ssh on the PATH: records how it was called, answers with a prepared reply or an error
  const fakeBin = join(dir, "bin");
  mkdirSync(fakeBin);
  const argsFile = join(dir, "ssh-args"), reply = join(dir, "ssh-reply"), mode = join(dir, "ssh-mode");
  writeFileSync(join(fakeBin, "ssh"), `#!/bin/sh
printf '%s\\n' "$@" > ${argsFile}
if [ "$(cat ${mode})" = denied ]; then echo "root@prox1.lan: Permission denied (publickey)." >&2; exit 255; fi
cat ${reply}
`);
  chmodSync(join(fakeBin, "ssh"), 0o755);
  process.env.PATH = `${fakeBin}:${process.env.PATH}`;
  writeFileSync(mode, "ok");
  writeFileSync(reply, JSON.stringify({ lumina: 1, host: "prox1", drives: [{ via: "cciss,0", device: "/dev/sda", smart: sas("A1") }] }));
  const r = await sdk.readSmartOverSsh({ host: "prox1.lan", port: 2222 });
  const args = readFileSync(argsFile, "utf8").trim().split("\n");
  const has = (...xs) => xs.every((x) => args.includes(x));
  check("ssh is called with Lumina's key only, no password, no config files, and remembers the server on first contact", has("-F", "none", "IdentitiesOnly=yes", "BatchMode=yes", "PasswordAuthentication=no", "StrictHostKeyChecking=accept-new", "GlobalKnownHostsFile=/dev/null", f.key) && args.includes(`UserKnownHostsFile=${f.knownHosts}`), args.join(" "));
  check("as root on the given port, with the address after -- so it cannot be read as an option", args.slice(-7).join(" ") === "-p 2222 -l root -- prox1.lan lumina-smart", args.slice(-7).join(" "));
  check("and its reply becomes the drive list", r.drives.length === 1 && r.drives[0].serial === "A1");
  writeFileSync(mode, "denied");
  let e = ""; try { await sdk.readSmartOverSsh({ host: "prox1.lan", port: 22 }); } catch (x) { e = x.message; }
  check("a refused key is explained with what to do", /does not accept Lumina's key yet.*Show the server setup/.test(e), e);
  writeFileSync(mode, "ok");
}

// ===== the iLO card end to end =====
{
  const S = "/redfish/v1/Systems/1/SmartStorage/";
  const M = (...ids) => ({ Members: ids.map((id) => ({ "@odata.id": id })) });
  const disk = (loc, serial) => ({ Location: loc, Model: "AL14SEB120N", SerialNumber: serial, CapacityGB: 1200, MediaType: "HDD", InterfaceType: "SAS", Status: { Health: "OK" }, CurrentTemperatureCelsius: 35 });
  const routes = {
    "/redfish/v1/Systems/1/": { PowerState: "On", Model: "ProLiant DL380 Gen9", Status: { Health: "OK" } },
    [S]: { Status: { Health: "OK" } },
    [S + "ArrayControllers/"]: M(S + "ArrayControllers/0/"),
    [S + "ArrayControllers/0/"]: { Model: "Smart Array P440ar", Status: { Health: "OK" }, links: { LogicalDrives: { href: S + "ArrayControllers/0/LogicalDrives/" }, PhysicalDrives: { href: S + "ArrayControllers/0/DiskDrives/" } } },
    [S + "ArrayControllers/0/LogicalDrives/"]: M(S + "ArrayControllers/0/LogicalDrives/1/"),
    [S + "ArrayControllers/0/LogicalDrives/1/"]: { Raid: "5", CapacityMiB: 5722112, Status: { Health: "OK" }, LogicalDriveNumber: 1 },
    [S + "ArrayControllers/0/DiskDrives/"]: M(S + "ArrayControllers/0/DiskDrives/0/", S + "ArrayControllers/0/DiskDrives/1/", S + "ArrayControllers/0/DiskDrives/2/"),
    [S + "ArrayControllers/0/DiskDrives/0/"]: disk("2I:3:6", "TESTA0000001"),
    [S + "ArrayControllers/0/DiskDrives/1/"]: disk("2I:3:5", "TESTB0000002"),
    [S + "ArrayControllers/0/DiskDrives/2/"]: disk("1I:3:3", "TESTC0000003"), // the server adds a second number to this one
  };
  const srv = http.createServer((q, s) => { q.resume(); q.on("end", () => { s.writeHead(200, { "content-type": "application/json" }); s.end(JSON.stringify(routes[q.url] ?? { Members: [] })); }); }).listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  writeFileSync(join(dir, "ssh-reply"), JSON.stringify({ lumina: 1, host: "prox1", drives: [
    { via: "cciss,5", device: "/dev/sda", smart: sas("testa0000001", { defects: 36, unread: 19, hours: 63609 }) }, // lower case: still the same drive
    { via: "cciss,4", device: "/dev/sda", smart: sas("TESTB0000002", { defects: 1, unread: 1 }) },
    { via: "cciss,1", device: "/dev/sda", smart: sas("TESTC0000003        0EHC0003") },
    { via: "cciss,9", device: "/dev/sda", smart: sas("NOT-IN-ILO") },
  ] }));
  const quiet = { log: { info() {}, warn() {}, error() {} } };
  const inst = await ilo.default.create({ host: `http://127.0.0.1:${srv.address().port}`, username: "u", password: "p", verifyTls: false, smartHost: "prox1.lan" }, quiet);
  const res = await inst.actions.find((a) => a.id === "read-smart").run({}, quiet);
  check("'Read drive health now' reads the server at once", res.drives === 4, JSON.stringify(res));
  let d = await inst.poll();
  for (let i = 0; i < 30 && !d.storage; i++) { await new Promise((r) => setTimeout(r, 250)); d = await inst.poll(); }
  const by = Object.fromEntries((d.storage?.drives ?? []).map((x) => [x.location, x.smart]));
  check("each iLO bay gets its drive's SMART numbers, matched by serial number", by["2I:3:6"]?.defects === 36 && by["2I:3:6"]?.uncorrected === 19 && by["2I:3:5"]?.defects === 1 && by["1I:3:3"]?.defects === 0, JSON.stringify(by));
  check("the reading is described: when, and how many drives matched", d.storage.smartRead?.matched === 3 && d.storage.smartRead.error === null && Math.abs(d.storage.smartRead.at - Date.now()) < 60_000, JSON.stringify(d.storage.smartRead));
  const al = conds(inst.alerts(d)).filter((a) => a.key.startsWith("drive-smart:"));
  const a6 = al.find((a) => a.key === "drive-smart:TESTA0000001"), a5 = al.find((a) => a.key === "drive-smart:TESTB0000002");
  check("a drive with many bad sectors and unrecovered reads is a warning, saying the controller still calls it OK", a6?.severity === "warning" && /wearing out/.test(a6.title) && /36 bad sectors.*19 reads or writes it could not recover/.test(a6.detail) && /still reports it OK/.test(a6.detail), JSON.stringify(a6));
  check("one bad sector is only a note", a5?.severity === "info" && /1 bad sector replaced/.test(a5.title), JSON.stringify(a5));
  check("a clean drive raises nothing", al.length === 2, JSON.stringify(al.map((a) => a.key)));
  // the counts go up between two readings, with a restart of Lumina in between
  check("the first reading is only the starting point for growth", !conds(inst.alerts(d)).some((x) => x.key.startsWith("drive-growth:")) && d.storage.drives[0].smartTrend?.rise === null, JSON.stringify(d.storage.drives[0].smartTrend));
  {
    const before = readFileSync(join(dir, "ssh-reply"), "utf8");
    const kept = new Map(), memory = { get: (k) => (kept.has(k) ? JSON.parse(kept.get(k)) : null), set: (k, v) => { kept.set(k, JSON.stringify(v)); } };
    const cfg = { host: `http://127.0.0.1:${srv.address().port}`, username: "u", password: "p", verifyTls: false, smartHost: "prox1.lan" };
    const first = await ilo.default.create(cfg, { ...quiet, memory });
    await first.actions.find((a) => a.id === "read-smart").run({}, quiet); await first.dispose();
    writeFileSync(join(dir, "ssh-reply"), JSON.stringify({ lumina: 1, host: "prox1", drives: [{ via: "cciss,5", device: "/dev/sda", smart: sas("TESTA0000001", { defects: 36, unread: 27 }) }, { via: "cciss,4", device: "/dev/sda", smart: sas("TESTB0000002", { defects: 1, unread: 1 }) }] }));
    const second = await ilo.default.create(cfg, { ...quiet, memory });
    let e = await second.poll();
    for (let i = 0; i < 30 && !e.storage; i++) { await new Promise((r) => setTimeout(r, 100)); e = await second.poll(); }
    const early = second.alerts(e);
    check("just after a restart, before the first reading, drive alerts are left as they are instead of being closed", e.storage.drives.every((x) => !x.smart) ? early.unknown.includes("drive-smart:") : true, early.unknown.join(","));
    await second.actions.find((a) => a.id === "read-smart").run({}, quiet);
    e = await second.poll();
    const g = conds(second.alerts(e)).filter((x) => x.key.startsWith("drive-growth:"));
    check("a drive whose count grew is reported as getting worse, from what to what, and only that drive", g.length === 1 && g[0].severity === "warning" && /bay 2I:3:6 is getting worse/.test(g[0].title) && /19 → 27 reads or writes it could not recover/.test(g[0].detail) && !!g[0].rev, JSON.stringify(g));
    const seen = redactState({ instanceId: "i", moduleId: "ilo4", status: "connected", enabled: true, data: e, error: null }).data.storage;
    check("visitors see the growth but no serial number", seen.drives.some((x) => x.smartTrend?.rise?.uncorrected?.to === 27) && !JSON.stringify(seen).includes("TESTA0000001"));
    const shown = conds(second.alerts(e)).flatMap((x) => [forViewer({ ...x }), forViewer({ ...x, key: `remote:Prox-1:${x.key}` })]);
    check("nor in any alert, also one passed on by another Lumina, while two drives stay two alerts", !/TESTA0000001|TESTB0000002/.test(JSON.stringify(shown)) && new Set(shown.map((x) => x.key)).size === shown.length && shown.some((x) => /19 → 27/.test(x.detail ?? "")), JSON.stringify(shown.map((x) => x.key)));
    const other = redactState({ instanceId: "Office", moduleId: "lumina", status: "connected", enabled: true, error: null, data: { label: "Office", devices: [], alerts: conds(second.alerts(e)).map((x) => ({ instanceId: "Prox-1", since: 1, ...x })), remote: [] } }).data;
    check("nor on the card of another Lumina", other.alerts.length >= 3 && !/TESTA0000001|TESTB0000002/.test(JSON.stringify(other)));
    await second.dispose();
    writeFileSync(join(dir, "ssh-reply"), before);
  }
  // the server stops accepting the key: the last good reading stays, with the reason it could not be refreshed
  writeFileSync(join(dir, "ssh-mode"), "denied");
  let threw = ""; try { await inst.actions.find((a) => a.id === "read-smart").run({}, quiet); } catch (e) { threw = e.message; }
  d = await inst.poll();
  check("a failed reading says why and keeps the last good numbers", /does not accept Lumina's key/.test(threw) && /does not accept/.test(d.storage.smartRead.error) && d.storage.drives.find((x) => x.location === "2I:3:6")?.smart?.defects === 36, JSON.stringify(d.storage.smartRead));
  const st = redactState({ instanceId: "i", moduleId: "ilo4", status: "connected", enabled: true, data: d, error: null }).data.storage;
  check("anonymous viewers see the numbers and why the reading failed, but not the server's address nor serial numbers", /does not accept Lumina's key yet/.test(st.smartRead.error) && !/127\.0\.0\.1|\d+\.\d+\.\d+\.\d+/.test(st.smartRead.error) && st.drives.every((x) => x.serial === null) && st.drives.find((x) => x.location === "2I:3:6").smart.defects === 36, JSON.stringify(st.smartRead));
  const plain = await ilo.default.create({ host: `http://127.0.0.1:${srv.address().port}`, username: "u", password: "p", verifyTls: false }, quiet);
  let p = await plain.poll();
  for (let i = 0; i < 30 && !p.storage; i++) { await new Promise((r) => setTimeout(r, 250)); p = await plain.poll(); }
  check("without a server address nothing changes: no reading, no SMART on the drives", p.storage && p.storage.smartRead === undefined && p.storage.drives.every((x) => x.smart === undefined), JSON.stringify(p.storage?.smartRead));
  await inst.dispose(); await plain.dispose();
  srv.close();
}

console.log(ok ? "\nall smart-ssh checks passed" : "\nSOME smart-ssh CHECKS FAILED");
process.exit(ok ? 0 : 1);
