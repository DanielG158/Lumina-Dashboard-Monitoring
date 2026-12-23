// What iLO and Proxmox know but Lumina used to show wrongly or not at all: log paging and clock error, one login session,
// rated CPU speed, the full firmware list, iLO settings; ZFS cache apart from used memory, kernel restart, SMART details,
// guest addresses, filesystems, snapshots and I/O rates. Plus what anonymous viewers are not shown.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import http from "node:http";
import https from "node:https";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const ilo = await import(ROOT + "/packages/modules/ilo4/dist/index.js");
const pvem = await import(ROOT + "/packages/modules/proxmox/dist/index.js");
const { redactState } = await import(ROOT + "/packages/core/dist/redact.js");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const quiet = { log: { info() {}, warn() {}, error() {} } };
const conds = (r) => (Array.isArray(r) ? r : r.conditions);

// ===== iLO: pure helpers =====
{
  const H = 3600_000;
  const items = [1, 2, 3].map((i) => ({ Id: String(i), Created: new Date(Date.UTC(2026, 0, 1, 10, i)).toISOString().replace(/\.000Z$/, "Z"), Severity: "OK", Message: `e${i}` }));
  const e = ilo.newestEntries(items, 2, 7 * H);
  check("log entries come newest first and only as many as asked", e.length === 2 && e[0].message === "e3" && e[1].message === "e2", JSON.stringify(e.map((x) => x.message)));
  check("their times are moved back by the iLO's clock error, keeping what the iLO wrote", e[0].time === "2026-01-01T03:03:00.000Z" && e[0].iloTime === "2026-01-01T10:03:00Z", JSON.stringify(e[0]));
  check("a clock within two minutes is left alone", ilo.newestEntries(items, 1, 60_000)[0].time === "2026-01-01T10:03:00.000Z");
  const s = ilo.iloSettings({ dateTime: { NTPServers: ["", ""], TimeZone: { Name: "Atlantic/Reykjavik" } }, cert: { X509CertificateInformation: { Issuer: "/C=US/O=Hewlett Packard Enterprise/OU=ISS/CN=Default Issuer (Do not trust)", ValidNotAfter: "2031-09-23T00:00:00Z" } }, network: { IPMI: { ProtocolEnabled: true } }, snmp: { ReadCommunities: ["public", "", ""] }, media: [{ Inserted: true, Image: "http://x/a.iso" }, { Inserted: false }] });
  check("iLO settings: no time server, the factory certificate, IPMI on, SNMP public, a mounted image", s.ntp.length === 0 && s.defaultCert === true && s.certExpires === "2031-09-23T00:00:00Z" && s.ipmi === true && s.snmpPublic === true && s.virtualMedia.length === 1, JSON.stringify(s));
  const fw = ilo.firmwareList({ Current: { SystemRomActive: [{ Name: "System ROM", VersionString: "P89 v3.40", Location: "System Board" }], PowerSupplies: [{ Name: "Power Supply", VersionString: "2.00", Location: "Bay 1" }, { Name: "Power Supply", VersionString: "2.00", Location: "Bay 2" }], Empty: [{ Name: "x", VersionString: "" }] } });
  check("the full firmware list keeps every part and where it sits", fw.length === 3 && fw[2].location === "Bay 2" && fw[0].name === "System ROM", JSON.stringify(fw));
}

// ===== iLO: end to end against a fake iLO 4 =====
{
  const H = 3600_000;
  const iloNow = () => new Date(Date.now() + 7 * H).toISOString().replace(/\.\d+Z$/, "Z");
  const entry = (i, total) => ({ Id: String(i), Created: new Date(Date.now() + 7 * H - (total - i) * 60_000).toISOString().replace(/\.\d+Z$/, "Z"), Severity: i === total ? "Warning" : "OK", Message: `event ${i}` });
  const page = (base, total, from, to) => ({ Total: total, Members: Array.from({ length: to - from + 1 }, (_, k) => ({ "@odata.id": `${base}${from + k}/` })), Items: Array.from({ length: to - from + 1 }, (_, k) => entry(from + k, total)) });
  const IEL = "/redfish/v1/Managers/1/LogServices/IEL/Entries/";
  const seen = { logins: 0, basic: 0, logouts: 0, expired: false, bad: 0, ielPages: [] };
  let token = "tok1";
  const routes = {
    "/redfish/v1/Systems/1/": { Model: "ProLiant DL360 Gen9", PowerState: "On", PowerAutoOn: "PowerOn", Status: { Health: "OK" }, Oem: { Hp: { PowerAutoOn: "PowerOn" } } },
    "/redfish/v1/Chassis/1/Power/": { PowerControl: [{ PowerConsumedWatts: 120, PowerMetrics: { IntervalInMin: 20 } }], Redundancy: [{ Mode: "Failover" }], PowerSupplies: [{ Name: "HpServerPowerSupply", LastPowerOutputWatts: 114, Oem: { Hp: { BayNumber: 1, AveragePowerOutputWatts: 110, Mismatched: false } }, Status: { Health: "OK" } }, { Name: "HpServerPowerSupply", LastPowerOutputWatts: 6, Oem: { Hp: { BayNumber: 2, AveragePowerOutputWatts: 6 } }, Status: { Health: "OK" } }] },
    "/redfish/v1/Chassis/1/Thermal/": { Temperatures: [], Fans: [] },
    "/redfish/v1/Managers/1/": { FirmwareVersion: "iLO 4 v2.77", Status: { Health: "OK" }, Oem: { Hp: {} } },
    "/redfish/v1/Managers/1/NetworkService/": { IPMI: { ProtocolEnabled: true } },
    "/redfish/v1/Managers/1/SnmpService/": { ReadCommunities: ["public"] },
    "/redfish/v1/Managers/1/SecurityService/HttpsCert/": { X509CertificateInformation: { Issuer: "CN=Default Issuer (Do not trust)", ValidNotAfter: "2031-09-23T00:00:00Z" } },
    "/redfish/v1/Systems/1/Processors/": { Members: [{ "@odata.id": "/redfish/v1/Systems/1/Processors/1/" }] },
    "/redfish/v1/Managers/1/EthernetInterfaces/": { Members: [] },
    "/redfish/v1/Systems/1/Processors/1/": { Socket: "Proc 1", Model: "Intel(R) Xeon(R) CPU E5-2660 v4 @ 2.00GHz", TotalCores: 14, TotalThreads: 28, MaxSpeedMHz: 4000, Oem: { Hp: { RatedSpeedMHz: 2000, Cache: [{ Name: "L1-Cache", InstalledSizeKB: 896 }, { Name: "L3-Cache", InstalledSizeKB: 35840 }] } } },
    "/redfish/v1/Systems/1/FirmwareInventory/": { Current: { SystemRomActive: [{ Name: "System ROM", VersionString: "P89 v3.40 (08/29/2024)", Location: "System Board" }], SystemRomBackup: [{ Name: "Redundant System ROM", VersionString: "P89 v2.92", Location: "System Board" }], SmartArray: [{ Name: "Smart Array P440ar Controller", VersionString: "7.20", Location: "Embedded RAID 1" }] } },
    "/redfish/v1/Systems/1/LogServices/IML/Entries/": page("/redfish/v1/Systems/1/LogServices/IML/Entries/", 2, 1, 2),
    [IEL]: page(IEL, 45, 1, 30),
    [`${IEL}?page=2`]: page(IEL, 45, 31, 45),
  };
  const srv = http.createServer((q, s) => {
    let raw = "";
    q.on("data", (c) => (raw += c));
    q.on("end", () => {
      const send = (code, body, headers = {}) => { s.writeHead(code, { "content-type": "application/json", ...headers }); s.end(JSON.stringify(body)); };
      if (q.url === "/redfish/v1/Sessions/" && q.method === "POST") { seen.logins++; token = `tok${seen.logins}`; return send(201, {}, { "x-auth-token": token, location: `/redfish/v1/Sessions/s${seen.logins}/` }); }
      if (/^\/redfish\/v1\/Sessions\/s\d+\/$/.test(q.url) && q.method === "DELETE") { seen.logouts++; return send(200, {}); }
      if (q.headers.authorization) seen.basic++;
      if (q.headers["x-auth-token"] !== token || seen.expired) { seen.expired = false; seen.bad++; return send(401, {}); }
      if (q.url.startsWith(IEL)) seen.ielPages.push(q.url);
      if (q.url === "/redfish/v1/Managers/1/DateTime/") return send(200, { DateTime: iloNow(), NTPServers: ["", ""], TimeZone: { Name: "Atlantic/Reykjavik" } });
      const b = routes[q.url];
      if (!b) return send(404, {});
      send(200, b);
    });
  }).listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  const inst = await ilo.default.create({ host: `http://127.0.0.1:${srv.address().port}`, username: "u", password: "p", verifyTls: false }, quiet);
  let d = await inst.poll();
  for (let i = 0; i < 40 && !(d.logs?.iel && d.ilo && d.firmware && d.cpu?.processors); i++) { await new Promise((r) => setTimeout(r, 250)); d = await inst.poll(); }
  check("[iLO] one login session for everything, never the password on each request", seen.logins === 1 && seen.basic === 0, JSON.stringify(seen));
  check("[iLO] the event log shows its newest entries, read from the last page", d.logs.iel?.[0]?.message === "event 45" && d.logs.iel.length === 40 && d.logs.ielTotal === 45 && seen.ielPages.includes(`${IEL}?page=2`), JSON.stringify({ first: d.logs.iel?.[0], n: d.logs.iel?.length, pages: seen.ielPages }));
  const off = d.ilo?.clock?.offsetMs ?? 0;
  check("[iLO] the clock error is measured", Math.abs(off - 7 * H) < 5000, String(off));
  check("[iLO] log times are corrected to the real time", Math.abs(Date.parse(d.logs.iel[0].time) - Date.now()) < 120_000, d.logs.iel[0].time);
  check("[iLO] the processor's rated speed and cache are read, not the socket's maximum", d.cpu.processors[0].ratedMHz === 2000 && d.cpu.processors[0].maxMHz === 4000 && d.cpu.processors[0].l3KB === 35840, JSON.stringify(d.cpu.processors[0]));
  check("[iLO] the firmware list is the complete inventory", d.firmware.length === 3 && d.firmware.some((f) => f.name === "Redundant System ROM"), JSON.stringify(d.firmware));
  check("[iLO] power: what happens after a cut, redundancy, the averaging window and each supply's average", d.power.autoOn === "PowerOn" && d.power.redundancy === "Failover" && d.power.intervalMin === 20 && d.supplies[0].avgW === 110, JSON.stringify([d.power, d.supplies[0]]));
  check("[iLO] settings worth a look are read", d.ilo.settings?.ipmi === true && d.ilo.settings.snmpPublic === true && d.ilo.settings.defaultCert === true && d.ilo.settings.ntp?.length === 0, JSON.stringify(d.ilo.settings));
  const al = conds(inst.alerts(d));
  const clk = al.find((a) => a.key === "ilo-clock");
  check("[iLO] the clock raises an info alert that spots local time with a UTC zone", clk?.severity === "info" && /7 h ahead/.test(clk.title) && /local time/.test(clk.detail) && /Atlantic\/Reykjavik/.test(clk.detail), JSON.stringify(clk));
  check("[iLO] the newest hardware-log warning counts as recent with the corrected time", al.some((a) => /^iml:/.test(a.key)) || !d.logs.iml?.some((e) => e.severity === "Warning"), JSON.stringify(d.logs.iml));
  // the session runs out (an iLO restart): one new login, then on as before
  seen.expired = true;
  for (let i = 0; i < 4; i++) { await inst.refresh?.(); d = await inst.poll(); }
  check("[iLO] an expired session is replaced by one new login, still without the password on requests", seen.logins === 2 && seen.basic === 0 && seen.bad >= 1, JSON.stringify(seen));
  await inst.dispose?.();
  check("[iLO] the session is closed when the instance stops", seen.logouts === 1, JSON.stringify(seen));
  const anon = redactState({ instanceId: "i", moduleId: "ilo4", status: "connected", enabled: true, data: d, error: null }).data;
  check("[iLO] anonymous viewers get no security settings and no logs", anon.ilo.settings === null && anon.logs.iel === null && anon.logs.ielTotal === null && anon.ilo.clock?.offsetMs === d.ilo.clock.offsetMs, JSON.stringify(anon.ilo));
  srv.close();
}

// ===== Proxmox: pure helpers =====
{
  const sas = pvem.parseSmart({ type: "text", health: "OK", text: "Current Drive Temperature:     31 C\nAccumulated power on time, hours:minutes 2335:36\nElements in grown defect list: 1\n" });
  check("SAS SMART text: power-on hours, temperature, grown defects", sas.powerOnHours === 2335 && sas.tempC === 31 && sas.defects === 1, JSON.stringify(sas));
  const ata = pvem.parseSmart({ type: "ata", attributes: [{ id: 5, name: "Reallocated_Sector_Ct", raw: "2" }, { id: 9, name: "Power_On_Hours", raw: "2976" }, { id: 194, name: "Temperature_Celsius", raw: "33 (Min/Max 33/33)" }, { id: 197, name: "Current_Pending_Sector", raw: "1" }, { id: 241, name: "Total_LBAs_Written", raw: "19637055184" }] });
  check("SATA SMART attributes: hours, temperature, bad and waiting sectors kept apart, terabytes written", ata.powerOnHours === 2976 && ata.tempC === 33 && ata.defects === 2 && ata.pending === 1 && ata.writtenTB === 10.1, JSON.stringify(ata));
  check("a drive that counts writes in gigabytes is not shown as a few megabytes", pvem.parseSmart({ attributes: [{ id: 241, name: "Total_LBAs_Written", raw: "3546" }] }).writtenTB === null);
  const ips = pvem.guestAddresses([{ name: "lo", "ip-addresses": [{ "ip-address": "127.0.0.1", "ip-address-type": "inet" }] }, { name: "eth0", "ip-addresses": [{ "ip-address": "fe80::1", "ip-address-type": "inet6" }, { "ip-address": "2001:db8::5", "ip-address-type": "inet6" }, { "ip-address": "192.0.2.5", "ip-address-type": "inet" }] }]);
  check("guest addresses: loopback and link-local left out, IPv4 first", JSON.stringify(ips) === JSON.stringify(["192.0.2.5", "2001:db8::5"]), JSON.stringify(ips));
  const fs = pvem.guestFilesystems([{ name: "a", mountpoint: "C:\\", type: "NTFS", "used-bytes": 30, "total-bytes": 100 }, { name: "b", mountpoint: "D:\\", type: "CDFS", "used-bytes": 5, "total-bytes": 5 }, { name: "c", mountpoint: "System Reserved", type: "NTFS" }, { name: "a", mountpoint: "C:\\", "used-bytes": 30, "total-bytes": 100 }]);
  check("guest filesystems: no CD, no partitions without a size, no duplicates", fs.length === 1 && fs[0].mount === "C:\\", JSON.stringify(fs));
  const versions = [{ Package: "proxmox-kernel-7.0.14-30-pve-signed", CurrentState: "Installed" }, { Package: "proxmox-kernel-7.0.14-33-pve-signed", CurrentState: "Installed" }, { Package: "proxmox-kernel-7.0", CurrentState: "Installed" }];
  const ks = pvem.kernelState("7.0.14-30-pve", versions);
  check("a newer installed kernel than the running one means a restart is needed", ks.rebootNeeded && ks.installed === "7.0.14-33" && ks.running === "7.0.14-30", JSON.stringify(ks));
  check("running the newest kernel needs no restart", pvem.kernelState("7.0.14-33-pve", versions).rebootNeeded === false);
  check("kernel versions compare by number, not as text", pvem.newerKernel("6.8.12-10", "6.8.12-9") && !pvem.newerKernel("6.8.12-9", "6.8.12-10"));
}

// ===== Proxmox: end to end against a fake Proxmox =====
{
  const dir = mkdtempSync(join(tmpdir(), "lumina-insight-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "2", "-subj", "/CN=fake"], { stdio: "ignore" });
  const G = 1024 ** 3;
  let counters = { diskread: 1000, diskwrite: 5000, netin: 100, netout: 200 };
  const srv = https.createServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (q, s) => {
    const send = (code, obj) => { s.statusCode = code; s.setHeader("content-type", "application/json"); s.end(JSON.stringify(obj)); };
    const p = q.url.replace("/api2/json", "");
    if (p === "/nodes") return send(200, { data: [{ node: "pve", status: "online", cpu: 0.1, mem: 46 * G, maxmem: 48 * G, disk: 1e9, maxdisk: 1e10, uptime: 100 }] });
    if (p === "/cluster/resources") return send(200, { data: [
      { type: "qemu", id: "qemu/101", vmid: 101, name: "web", node: "pve", status: "running", cpu: 0.1, maxcpu: 2, mem: 1 * G, maxmem: 2 * G, memhost: 1.5 * G, maxdisk: 32 * G, disk: 0, uptime: 500, template: 0, ...counters },
      { type: "lxc", id: "lxc/102", vmid: 102, name: "db", node: "pve", status: "running", cpu: 0.01, maxcpu: 1, mem: 0.2 * G, maxmem: 1 * G, memhost: 0, maxdisk: 8 * G, disk: 3 * G, uptime: 500, template: 0, ...counters },
      { type: "lxc", id: "lxc/103", vmid: 103, name: "off", node: "pve", status: "stopped", maxmem: 1 * G, maxdisk: 8 * G, disk: 0, uptime: 0, template: 0 },
    ] });
    if (p === "/nodes/pve/status") return send(200, { data: { pveversion: "pve-manager/9.3.1/x", kversion: "Linux 7.0.14-30-pve #1", "current-kernel": { release: "7.0.14-30-pve" }, memory: { total: 48 * G, used: 40 * G, available: 10 * G }, ksm: { shared: 2 * G }, wait: 0.004, swap: { used: 13 * G, total: 24 * G } } });
    if (p.startsWith("/nodes/pve/rrddata")) return send(200, { data: [{ time: 1, arcsize: 8 * G, pressurecpusome: 5.5, pressureiosome: 0.7, pressurememorysome: 0 }, { time: 2 }] });
    if (p === "/nodes/pve/apt/update") return send(200, { data: [{ Package: "proxmox-kernel-7.0", OldVersion: "7.0.14-33", Version: "7.0.14-34", Origin: "Proxmox" }, { Package: "libc6", OldVersion: "2.41-1", Version: "2.41-2", Origin: "Debian" }] });
    if (p === "/nodes/pve/apt/versions") return send(200, { data: [{ Package: "proxmox-kernel-7.0.14-30-pve-signed", CurrentState: "Installed" }, { Package: "proxmox-kernel-7.0.14-33-pve-signed", CurrentState: "Installed" }] });
    if (p === "/nodes/pve/certificates/info") return send(200, { data: [{ filename: "pve-ssl.pem", notafter: Math.floor(Date.now() / 1000) + 5 * 86400 }] });
    if (p === "/nodes/pve/subscription") return send(200, { data: { status: "notfound" } });
    if (p === "/nodes/pve/disks/list") return send(200, { data: [{ devpath: "/dev/sda", model: "AL15SEB090N", size: 9e11, type: "hdd", health: "OK" }] });
    if (p.startsWith("/nodes/pve/disks/smart")) return send(200, { data: { type: "text", health: "OK", text: "Current Drive Temperature: 31 C\nAccumulated power on time, hours:minutes 2335:36\nElements in grown defect list: 12\n" } });
    if (p === "/nodes/pve/qemu/101/agent/network-get-interfaces") return send(200, { data: { result: [{ name: "eth0", "ip-addresses": [{ "ip-address": "192.0.2.10", "ip-address-type": "ipv4" }] }] } });
    if (p === "/nodes/pve/qemu/101/agent/get-fsinfo") return send(200, { data: { result: [{ name: "sda1", mountpoint: "/", type: "ext4", "used-bytes": 10 * G, "total-bytes": 30 * G }, { name: "sdb1", mountpoint: "/data", type: "xfs", "used-bytes": 50 * G, "total-bytes": 100 * G }] } });
    if (p === "/nodes/pve/lxc/102/interfaces") return send(200, { data: [{ name: "eth0", "ip-addresses": [{ "ip-address": "192.0.2.11", "ip-address-type": "inet" }] }] });
    if (p === "/nodes/pve/qemu/101/snapshot") return send(200, { data: [{ name: "current" }, { name: "before-upgrade", snaptime: Math.floor(Date.now() / 1000) - 40 * 86400, description: "old one" }] });
    send(200, { data: [] });
  }).listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  const inst = await pvem.default.create({ host: `https://127.0.0.1:${srv.address().port}`, tokenId: "u@pam!t", tokenSecret: "s", verifyTls: false, backupMaxAgeDays: 0 }, quiet);
  const realNow = Date.now;
  let data = await inst.poll();
  for (let i = 0; i < 20 && !(data.guests.find((g) => g.vmid === 101)?.fs && data.guests.find((g) => g.vmid === 102)?.ips && data.disks[0]?.smart); i++) { await new Promise((r) => setTimeout(r, 200)); data = await inst.poll(); }
  const n = data.nodes[0].details;
  check("[PVE] the ZFS cache is read apart from used memory", n.arc === 8 * G && n.memAvailable === 10 * G && n.ksmShared === 2 * G && n.ioWait === 0.004, JSON.stringify({ arc: n.arc, av: n.memAvailable }));
  check("[PVE] pressure, updates, kernel, certificate and subscription are read", n.pressure?.cpu === 5.5 && n.updates?.count === 2 && n.kernelState?.rebootNeeded === true && n.certExpires > 0 && n.subscription === "notfound", JSON.stringify({ p: n.pressure, u: n.updates?.count, k: n.kernelState }));
  const web = data.guests.find((g) => g.vmid === 101), db = data.guests.find((g) => g.vmid === 102), off = data.guests.find((g) => g.vmid === 103);
  check("[PVE] a VM's addresses and filesystems come from its guest agent; disk use adds up its filesystems", JSON.stringify(web.ips) === '["192.0.2.10"]' && web.fs.length === 2 && web.disk === 60 * G && web.diskTotal === 130 * G && web.memhost === 1.5 * G, JSON.stringify({ ips: web.ips, disk: web.disk, total: web.diskTotal }));
  check("[PVE] a container's addresses and disk use are read; a stopped one shows no disk use", JSON.stringify(db.ips) === '["192.0.2.11"]' && db.disk === 3 * G && db.memhost === null && off.disk === null, JSON.stringify({ db: [db.ips, db.disk], off: off.disk }));
  check("[PVE] snapshots are listed without 'current'", web.snapshots?.length === 1 && web.snapshots[0].name === "before-upgrade" && web.snapshots[0].description === "old one", JSON.stringify(web.snapshots));
  check("[PVE] SMART details are read for each disk", data.disks[0].smart?.powerOnHours === 2335 && data.disks[0].smart.defects === 12, JSON.stringify(data.disks[0].smart));
  // rates: counters a minute and a half later
  counters = { diskread: 1000 + 90 * 1024, diskwrite: 5000 + 90 * 2048, netin: 100 + 90 * 512, netout: 200 };
  Date.now = () => realNow() + 90_000;
  data = await inst.poll();
  Date.now = realNow;
  const r = data.guests.find((g) => g.vmid === 101).rates;
  check("[PVE] disk and network rates are measured over at least a minute", r && r.diskRead / 1024 > 0.85 && r.diskRead / 1024 <= 1.001 && r.diskWrite / 2048 > 0.85 && r.diskWrite / 2048 <= 1.001 && r.netIn / 512 > 0.85 && r.netOut === 0, JSON.stringify(r));
  const al = conds(inst.alerts(data));
  check("[PVE] memory is not 'almost full' when part of it is ZFS cache (46 of 48 GB used, 8 GB of it cache)", !al.some((a) => /^node-mem:/.test(a.key)), JSON.stringify(al.map((a) => a.key)));
  check("[PVE] a pending kernel raises an info alert without naming versions", al.some((a) => a.key === "kernel-reboot:pve" && a.severity === "info" && !/7\.0\.14/.test(a.detail ?? "")));
  check("[PVE] a web certificate expiring in five days is a warning", al.some((a) => a.key === "cert:pve" && a.severity === "warning"));
  check("[PVE] twelve grown defects on a disk is a warning", al.some((a) => a.key === "disk-defects:pve:/dev/sda" && a.severity === "warning"));
  const m = inst.metrics(data);
  check("[PVE] the memory history leaves out the ZFS cache", Math.abs(m["mem:pve"] - (38 / 48) * 100) < 0.5, String(m["mem:pve"]));
  const anon = redactState({ instanceId: "p", moduleId: "proxmox", status: "connected", enabled: true, data, error: null }).data;
  const aw = anon.guests.find((g) => g.vmid === 101);
  check("[PVE] anonymous viewers get no addresses, snapshot names or notes, kernel or package versions", aw.ips === null && aw.snapshots[0].name === "snapshot" && aw.snapshots[0].description === null && anon.nodes[0].details.kernelState.running === "" && anon.nodes[0].details.kernelState.rebootNeeded === true && anon.nodes[0].details.updates.list.length === 0 && anon.nodes[0].details.updates.count === 2, JSON.stringify({ ips: aw.ips, k: anon.nodes[0].details.kernelState }));
  await inst.dispose?.();
  srv.close();
}

process.exit(ok ? 0 : 1);
