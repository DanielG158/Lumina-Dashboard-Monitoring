// A homelab that does not exist, to look around in Lumina without connecting anything.
//
//   node scripts/demo.mjs            open http://localhost:4000 (sign in as demo / demo-lumina-demo)
//   node scripts/demo.mjs --shots    also draws the pictures in docs/screenshots, then stops
//
// The devices are small stand-ins that speak the real protocols, so every page shows what it would show for real ones. All names,
// figures and dates are made up. Everything lives in a temporary folder that is removed at the end.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const SHOTS = process.argv.includes("--shots"), PORT = Number(process.env.PORT ?? 4000), base = `http://127.0.0.1:${PORT}`;
const USER = "demo", PASS = "demo-lumina-demo", TZ = "Europe/Amsterdam";
const dir = mkdtempSync(join(tmpdir(), "lumina-demo-")), now = Math.floor(Date.now() / 1000), DAY = 86400, GB = 1e9;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** a made-up number that is the same every time it is asked for */
const rnd = (seed) => { const x = Math.sin(seed * 12.9898) * 43758.5453; return x - Math.floor(x); };
/** 0 at night, 1 in the evening */
const busy = (t) => { const h = ((t + 3600) % DAY) / 3600; return Math.max(0, Math.sin(((h - 7) / 17) * Math.PI)) ** 1.4; };

// ---- the servers' guests -----------------------------------------------------------------------------------------------
//            id   name              type    on  cores  GB  usual processor use (cores), disk GB
const GUESTS = [
  [100, "router-vpn", "qemu", 1, 2, 4, 0.15, 16], [101, "pi-hole", "lxc", 1, 1, 0.5, 0.02, 8], [102, "home-assistant", "qemu", 1, 4, 8, 0.35, 64], [103, "nextcloud", "qemu", 1, 4, 12, 0.6, 500],
  [104, "jellyfin", "lxc", 1, 6, 8, 0.9, 40], [105, "vaultwarden", "lxc", 1, 1, 0.5, 0.01, 4], [106, "gitea", "lxc", 1, 2, 2, 0.05, 30], [107, "paperless", "lxc", 1, 2, 4, 0.12, 60],
  [108, "immich", "qemu", 1, 6, 16, 0.8, 900], [109, "grafana", "lxc", 1, 2, 2, 0.08, 20], [110, "postgres", "lxc", 1, 4, 8, 0.25, 80], [111, "reverse-proxy", "lxc", 1, 1, 0.5, 0.03, 4],
  [112, "minecraft", "qemu", 1, 4, 8, 0.4, 40], [120, "windows-11", "qemu", 0, 8, 16, 0, 120], [121, "ubuntu-lab", "qemu", 0, 4, 8, 0, 60], [122, "k3s-test", "qemu", 0, 4, 8, 0, 60],
];
const use = (g, t) => (g[3] ? g[6] * (0.55 + 0.9 * busy(t) * (g[0] === 104 || g[0] === 112 ? 1.6 : 1) + 0.35 * rnd(g[0] + Math.floor(t / 600))) : 0);
const cpuNow = (t) => GUESTS.reduce((a, g) => a + use(g, t), 0.6);
const watts = (t) => (128 + cpuNow(t) * 9 + 6 * rnd(Math.floor(t / 1200))) * (0.92 + 0.16 * rnd(Math.floor(t / DAY)));

execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "365", "-subj", "/CN=atlas"], { stdio: "ignore" });
const tls = { key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) };
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));
const servers = [];

const STORAGE = [["ssd", "zfspool", "images,rootdir", 1280, 1920, 0.4], ["tank", "zfspool", "images", 7100, 16000, 6], ["backup", "dir", "backup", 3650, 4000, 11], ["local", "dir", "iso,vztmpl,snippets", 41, 94, 0.05]];
const DISKS = [["/dev/sda", "HUS728T8TALE6L4", "hdd", 8e12], ["/dev/sdb", "HUS728T8TALE6L4", "hdd", 8e12], ["/dev/sdc", "HUS728T8TALE6L4", "hdd", 8e12], ["/dev/nvme0n1", "Samsung SSD 990 PRO", "nvme", 2e12], ["/dev/nvme1n1", "Samsung SSD 990 PRO", "nvme", 2e12]];
/** VMs that Lumina suspended: a time limit can be tried out here from beginning to end */
const asleep = new Set();
const pve = https.createServer(tls, (q, s) => {
  q.resume();
  q.on("end", () => {
    const t = Date.now() / 1000, p = q.url.replace("/api2/json", ""), path = p.split("?")[0];
    const send = (data, code = 200) => { s.statusCode = code; s.setHeader("content-type", "application/json"); s.end(JSON.stringify({ data })); };
    const vm = /^\/nodes\/atlas\/qemu\/(\d+)(?:\/status\/(suspend|start|current))?$/.exec(path), g = vm && GUESTS.find((x) => x[0] === Number(vm[1]));
    if (q.method !== "GET") {
      if (g && vm[2] === "suspend") { asleep.add(g[0]); g[3] = 0; } else if (g && vm[2] === "start") { asleep.delete(g[0]); g[3] = 1; } else if (g && q.method === "DELETE") GUESTS.splice(GUESTS.indexOf(g), 1);
      return send("UPID:atlas:demo");
    }
    if (g && vm[2] === "current") return send({ status: g[3] ? "running" : "stopped", qmpstatus: g[3] ? "running" : "stopped", ...(asleep.has(g[0]) ? { lock: "suspended" } : {}) });
    if (path.startsWith("/nodes/atlas/tasks/")) return send({ status: "stopped", exitstatus: "OK" });
    if (path === "/version") return send({ version: "9.3.1", release: "9.3" });
    // the guest agent: enough of it to show that a VM wakes up with the right time
    const ask = /^\/nodes\/atlas\/qemu\/(\d+)\/agent\/(info|get-time)$/.exec(path);
    if (ask && ask[1] !== "112") return send({ result: ask[2] === "info" ? { version: "10.0.2", supported_commands: [{ name: "guest-set-time", enabled: true }, { name: "guest-exec", enabled: true }] } : Date.now() * 1e6 });
    const mem = GUESTS.reduce((a, g) => a + (g[3] ? g[5] * 0.62 * GB : 0), 14 * GB), up = 47 * DAY;
    if (path === "/nodes") return send([{ node: "atlas", status: "online", cpu: cpuNow(t) / 32, mem, maxmem: 128 * GB, disk: 41 * GB, maxdisk: 94 * GB, uptime: up }]);
    if (path === "/cluster/resources") return send([
      ...GUESTS.map(([vmid, name, type, on, cores, gb, , disk]) => ({ type, id: `${type}/${vmid}`, vmid, name, node: "atlas", status: on ? "running" : "stopped", ...(asleep.has(vmid) ? { lock: "suspended" } : {}), template: 0, cpu: on ? use(GUESTS.find((g) => g[0] === vmid), t) / cores : 0, maxcpu: cores, mem: on ? gb * GB * (0.4 + 0.4 * rnd(vmid)) : 0, maxmem: gb * GB, disk: type === "lxc" ? disk * GB * 0.4 : 0, maxdisk: disk * GB, uptime: on ? up - vmid * 900 : 0, netin: t * 2000 * rnd(vmid), netout: t * 900 * rnd(vmid + 1), diskread: t * 40000 * rnd(vmid + 2), diskwrite: t * 90000 * rnd(vmid + 3), tags: vmid < 112 ? "core" : "" })),
      ...STORAGE.map(([name, plugintype, content, used, total]) => ({ type: "storage", id: `storage/atlas/${name}`, storage: name, node: "atlas", plugintype, content, status: "available", disk: used * GB, maxdisk: total * GB, shared: 0 })),
    ]);
    if (path === "/cluster/status") return send([{ type: "node", name: "atlas", online: 1, local: 1, id: "node/atlas" }]);
    if (path.startsWith("/cluster/log") || path === "/cluster/ha/status/current") return send([]);
    if (path === "/nodes/atlas/network") return send([{ iface: "vmbr0", type: "bridge", active: 1, cidr: "10.0.10.2/24", gateway: "10.0.10.1", bridge_ports: "eno1" }]);
    if (path === "/cluster/tasks") return send([{ node: "atlas", user: "root@pam", type: "vzdump", id: "", status: "OK", starttime: now - 9 * 3600, endtime: now - 8 * 3600 }]);
    if (path === "/cluster/backup") return send([{ id: "nightly", enabled: 1, all: 1, exclude: "121,122", schedule: "02:00", storage: "backup", mode: "snapshot" }]);
    const only = new URL(q.url, "https://x").searchParams.get("path");
    if (path === "/access/permissions" && only) return send({ [only]: { "VM.Audit": 1, "VM.PowerMgmt": 1, "VM.Config.Disk": 1, "VM.Allocate": 1, "Datastore.Audit": 1, "Datastore.AllocateSpace": 1 } });
    if (path === "/access/permissions") return send({ "/": { "VM.Audit": 1, "VM.PowerMgmt": 1, "VM.Config.Disk": 1, "VM.Allocate": 1, "Datastore.Audit": 1, "Datastore.AllocateSpace": 1, "Sys.Audit": 1, "VM.Backup": 1, "Datastore.Allocate": 1 }, "/storage/backup": { "Datastore.Allocate": 1, "Datastore.Audit": 1 } });
    if (path === "/nodes/atlas/status") return send({ cpuinfo: { cpus: 32, sockets: 2, model: "Intel(R) Xeon(R) CPU E5-2640 v3 @ 2.60GHz" }, loadavg: [String(cpuNow(t).toFixed(2)), "3.1", "2.9"], memory: { used: mem, total: 128 * GB, available: 128 * GB - mem }, swap: { used: 0, total: 8 * GB }, rootfs: { used: 41 * GB, total: 94 * GB }, pveversion: "pve-manager/9.3.1/demo", kversion: "Linux 6.14.11-4-pve", wait: 0.004 });
    if (path === "/nodes/atlas/apt/update") return send(Array.from({ length: 12 }, (_, i) => ({ Package: `package-${i}`, Version: "2", OldVersion: "1", Origin: "Debian" })));
    if (path === "/nodes/atlas/disks/list") return send(DISKS.map(([devpath, model, type, size], i) => ({ devpath, model, type, size, serial: `DEMO${1000 + i}`, health: "PASSED", wearout: type === "nvme" ? 96 : "N/A", used: type === "nvme" ? "ZFS" : "ZFS" })));
    if (path === "/nodes/atlas/disks/smart") return send(/nvme/.test(p) ? { health: "PASSED", type: "text", text: "Percentage Used: 4%\nPower On Hours: 9,120\nTemperature: 41 Celsius\nMedia and Data Integrity Errors: 0" } : { health: "PASSED", type: "ata", attributes: [{ id: "  5", name: "Reallocated_Sector_Ct", raw: "0", value: 100, worst: 100, threshold: 5 }, { id: "  9", name: "Power_On_Hours", raw: "21840", value: 70, worst: 70, threshold: 0 }, { id: "194", name: "Temperature_Celsius", raw: "36", value: 64, worst: 50, threshold: 0 }] });
    if (path === "/nodes/atlas/disks/zfs") return send([{ name: "ssd", health: "ONLINE", size: 1920 * GB, alloc: 1280 * GB, free: 640 * GB, frag: 18 }, { name: "tank", health: "ONLINE", size: 24000 * GB, alloc: 10700 * GB, free: 13300 * GB, frag: 7 }]);
    const pool = /^\/nodes\/atlas\/disks\/zfs\/(\w+)$/.exec(path);
    if (pool) return send({ name: pool[1], state: "ONLINE", errors: "No known data errors", scan: "scrub repaired 0B in 05:12:44 with 0 errors on Sun Dec 14 05:36:45 2026", children: [{ name: pool[1], state: "ONLINE", leaf: 0, children: DISKS.filter((d) => (pool[1] === "ssd") === (d[2] === "nvme")).map((d) => ({ name: d[0], state: "ONLINE", leaf: 1, read: 0, write: 0, cksum: 0 })) }] });
    if (path === "/nodes/atlas/storage/backup/content") return send(GUESTS.filter((g) => g[0] < 121).flatMap((g) => [0, 1, 2].map((i) => ({ vmid: g[0], ctime: now - 8 * 3600 - i * DAY - g[0] * 60, size: g[7] * GB * 0.3 }))));
    const cfg = /^\/nodes\/atlas\/(qemu|lxc)\/(\d+)\/config$/.exec(path);
    if (cfg) return send({ onboot: ["112", "106"].includes(cfg[2]) ? 0 : 1, ...(cfg[1] === "qemu" ? { agent: cfg[2] === "112" ? 0 : 1, scsi0: `ssd:vm-${cfg[2]}-disk-0`, smbios1: `uuid=00000000-0000-4000-8000-${cfg[2].padStart(12, "0")}` } : {}) });
    const snap = /^\/nodes\/atlas\/(?:qemu|lxc)\/(\d+)\/snapshot$/.exec(path);
    if (snap) return send(snap[1] === "103" ? [{ name: "before-31", snaptime: now - 74 * DAY, description: "before the update to 31" }, { name: "current" }] : [{ name: "current" }]);
    const ip = /^\/nodes\/atlas\/lxc\/(\d+)\/interfaces$/.exec(path);
    if (ip) return send([{ name: "eth0", "ip-addresses": [{ "ip-address": `10.0.10.${ip[1]}`, "ip-address-type": "inet" }], inet: `10.0.10.${ip[1]}/24` }]);
    send(null, 403);
  });
});
servers.push(pve);

const inlet = (t) => 21.5 + 2.2 * busy(t) + 0.6 * rnd(Math.floor(t / 1800));
const S = "/redfish/v1/Systems/1/SmartStorage/ArrayControllers/", M = (...h) => ({ Members: h.map((x) => ({ "@odata.id": x })) });
const ilo = http.createServer((q, s) => {
  q.resume();
  q.on("end", () => {
    const t = Date.now() / 1000, ok = { Health: "OK", State: "Enabled" }, hot = (n, c, max) => ({ Name: n, ReadingCelsius: Math.round(c), Status: ok, UpperThresholdCritical: max });
    const fan = Math.round(18 + 10 * busy(t));
    const pages = {
      "/redfish/v1/Chassis/1/Power/": { PowerControl: [{ PowerConsumedWatts: Math.round(watts(t)), PowerCapacityWatts: 1000 }], PowerSupplies: [1, 2].map((n) => ({ Name: `Power Supply ${n}`, Status: ok, LastPowerOutputWatts: Math.round(watts(t) / 2), PowerCapacityWatts: 500, Model: "720478-B21", LineInputVoltage: 231 })) },
      "/redfish/v1/Chassis/1/Thermal/": { Temperatures: [hot("01-Inlet Ambient", inlet(t), 42), hot("02-CPU 1", 40 + 8 * busy(t), 70), hot("03-CPU 2", 40 + 7 * busy(t), 70), hot("04-P1 DIMM 1-6", 31, 89), hot("08-HD Max", 36, 60), hot("12-VR P1", 38, 115), hot("16-HD Controller", 58, 100)], Fans: [1, 2, 3, 4, 5, 6].map((n) => ({ FanName: `Fan ${n}`, CurrentReading: fan + (n % 3), Units: "Percent", Status: ok })) },
      "/redfish/v1/Systems/1/": { Model: "ProLiant DL380 Gen9", PowerState: "On", BiosVersion: "P89 v2.90", HostName: "atlas", Status: { Health: "OK" }, Memory: { TotalSystemMemoryGB: 128, Status: { HealthRollUp: "OK" } }, Processors: { Count: 2, ProcessorFamily: "Intel(R) Xeon(R) CPU E5-2640 v3", Status: { HealthRollUp: "OK" } }, Oem: { Hp: { PostState: "FinishedPost" } } },
      "/redfish/v1/Managers/1/": { FirmwareVersion: "iLO 4 v2.82", Status: ok }, "/redfish/v1/Managers/1/EthernetInterfaces/": M(),
      "/redfish/v1/Systems/1/LogServices/IML/Entries/": M(), "/redfish/v1/Managers/1/LogServices/IEL/Entries/": M(), "/redfish/v1/Systems/1/NetworkAdapters/": M(), "/redfish/v1/Systems/1/FirmwareInventory/": { Current: {} }, "/redfish/v1/Chassis/1/": { Model: "ProLiant DL380 Gen9" },
      "/redfish/v1/Systems/1/Processors/": M(...[1, 2].map((n) => `/redfish/v1/Systems/1/Processors/${n}/`)), ...Object.fromEntries([1, 2].map((n) => [`/redfish/v1/Systems/1/Processors/${n}/`, { Socket: `Proc ${n}`, Model: "Intel(R) Xeon(R) CPU E5-2640 v3 @ 2.60GHz", TotalCores: 8, TotalThreads: 16, Status: ok }])),
      "/redfish/v1/Systems/1/Memory/": M(...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `/redfish/v1/Systems/1/Memory/proc${n}/`)), ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`/redfish/v1/Systems/1/Memory/proc${n}/`, { SocketLocator: `PROC ${n < 5 ? 1 : 2} DIMM ${((n - 1) % 4) * 3 + 1}`, SizeMB: 16384, DIMMType: "DDR4", MaximumFrequencyMHz: 2133, DIMMStatus: "GoodInUse" }])), "/redfish/v1/Systems/1/SmartStorage/": { Status: ok }, [S]: M(`${S}0/`),
      [`${S}0/`]: { Model: "Smart Array P440ar", Status: ok, CurrentOperatingMode: "HBA", links: { LogicalDrives: { href: `${S}0/LogicalDrives/` }, PhysicalDrives: { href: `${S}0/DiskDrives/` } } }, [`${S}0/LogicalDrives/`]: M(), [`${S}0/DiskDrives/`]: M(`${S}0/DiskDrives/0/`, `${S}0/DiskDrives/1/`, `${S}0/DiskDrives/2/`),
      ...Object.fromEntries([0, 1, 2].map((i) => [`${S}0/DiskDrives/${i}/`, { Location: `1I:1:${i + 1}`, Model: "HUS728T8TALE6L4", CapacityMiB: 7630885, MediaType: "HDD", InterfaceType: "SATA", CurrentTemperatureCelsius: 35 + i, Status: ok, SerialNumber: `DEMO${1000 + i}` }])),
    };
    const j = q.method === "GET" ? pages[q.url] : null;
    s.statusCode = j ? 200 : 404; s.setHeader("content-type", "application/json"); s.end(JSON.stringify(j ?? {}));
  });
});
servers.push(ilo);

const rack = (t) => watts(t) + 46 + 8 * rnd(Math.floor(t / 900));
const ups = net.createServer((c) => {
  c.on("error", () => {});
  c.on("data", () => {
    const t = Date.now() / 1000, load = (rack(t) / 900) * 100;
    for (const [k, v] of [["MODEL", "Smart-UPS 1500"], ["STATUS", "ONLINE"], ["LINEV", "231.0 Volts"], ["LOADPCT", `${load.toFixed(1)} Percent`], ["BCHARGE", "100.0 Percent"], ["TIMELEFT", "38.0 Minutes"], ["NOMPOWER", "900 Watts"], ["BATTV", "27.3 Volts"], ["SELFTEST", "OK"], ["STESTI", "14 days"], ["NUMXFERS", "0"], ["BATTDATE", "2025-03-11"]]) { const b = Buffer.from(`${k.padEnd(9)}: ${v}\n`), h = Buffer.alloc(2); h.writeUInt16BE(b.length); c.write(Buffer.concat([h, b])); }
    c.end(Buffer.alloc(2));
  });
});
servers.push(ups);

const MONITORS = [["Nextcloud", 96], ["Home Assistant", 31], ["Jellyfin", 44], ["Immich", 72], ["Vaultwarden", 18], ["Gitea", 27], ["Paperless", 53], ["Reverse proxy", 6], ["Pi-hole", 4], ["Blog", 118], ["Router", 1]];
const beat = (m, t) => Math.max(1, Math.round(m[1] * (0.8 + 0.5 * rnd(m[1] + Math.floor(t / 300)))));
const kuma = http.createServer((q, s) => { const t = Date.now() / 1000; s.end(MONITORS.flatMap((m) => { const l = `{monitor_name="${m[0]}",monitor_type="http",monitor_url="https://example.com",monitor_hostname="null",monitor_port="null"}`; return [`monitor_status${l} 1`, `monitor_response_time${l} ${beat(m, t)}`]; }).join("\n") + "\n"); });
servers.push(kuma);

// what the network checks ask: a page that takes as long as the line it stands for
const CHECKS = [["Internet", 14], ["Provider's DNS", 9], ["Office VPN", 23], ["Access point", 3]];
const web = http.createServer((q, s) => { const c = CHECKS[Number(q.url.slice(1))] ?? ["", 0]; setTimeout(() => s.end("ok"), c[1] * (0.85 + 0.4 * Math.random())); });
servers.push(web);

const snmp = createRequire(`${ROOT}/packages/modules/snmp/`)("net-snmp"), SPORT = 16900 + (process.pid % 90);
const agent = snmp.createAgent({ port: SPORT, address: "127.0.0.1" }, () => undefined);
agent.getAuthorizer().addCommunity("demo");
const mib = agent.getMib(), T = snmp.ObjectType, col = (number, name, type) => ({ number, name, type, maxAccess: snmp.MaxAccess["read-only"] }), index = () => [{ columnName: "ifIndex" }]; // (the library writes into it, so each table needs its own)
mib.registerProvider({ name: "sysName", type: snmp.MibProviderType.Scalar, oid: "1.3.6.1.2.1.1.5", scalarType: T.OctetString, maxAccess: snmp.MaxAccess["read-only"] }); mib.setScalarValue("sysName", "gateway");
mib.registerProvider({ name: "ifEntry", type: snmp.MibProviderType.Table, oid: "1.3.6.1.2.1.2.2.1", maxAccess: snmp.MaxAccess["not-accessible"], tableColumns: [col(1, "ifIndex", T.Integer), col(2, "ifDescr", T.OctetString), col(3, "ifType", T.Integer), col(5, "ifSpeed", T.Gauge), col(8, "ifOperStatus", T.Integer), col(10, "ifInOctets", T.Counter), col(14, "ifInErrors", T.Counter), col(16, "ifOutOctets", T.Counter), col(20, "ifOutErrors", T.Counter)], tableIndex: index() });
mib.registerProvider({ name: "ifXEntry", type: snmp.MibProviderType.Table, oid: "1.3.6.1.2.1.31.1.1.1", maxAccess: snmp.MaxAccess["not-accessible"], tableColumns: [col(99, "ifIndex", T.Integer), col(1, "ifName", T.OctetString), col(6, "ifHCInOctets", T.Counter64), col(10, "ifHCOutOctets", T.Counter64), col(15, "ifHighSpeed", T.Gauge), col(18, "ifAlias", T.OctetString)], tableIndex: index() });
const LINKS = [["wan", "Fibre", 78e6, 11e6], ["lan", "Switch", 34e6, 96e6], ["iot", "Things", 1.4e6, 0.8e6], ["guest", "Visitors", 4e6, 0.7e6]];
const traffic = (l, t, out) => l[out ? 3 : 2] * (0.05 + 0.9 * busy(t) * (0.35 + 0.9 * rnd(l[2] / 1e5 + Math.floor(t / 420) + (out ? 7 : 0))));
const big = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(Math.floor(n))); return b; };
const octets = LINKS.map(() => [1e9, 1e9]);
LINKS.forEach((l, i) => mib.addTableRow("ifEntry", [i + 1, l[0], 6, 1e9, 1, 0, 0, 0, 0]));
let drawn = false;
const pump = () => LINKS.forEach((l, i) => { const t = Date.now() / 1000; octets[i][0] += traffic(l, t, 0) / 8; octets[i][1] += traffic(l, t, 1) / 8; try { if (drawn) mib.deleteTableRow("ifXEntry", [i + 1]); } catch { /* the first time there is none */ } mib.addTableRow("ifXEntry", [i + 1, l[0], big(octets[i][0]), big(octets[i][1]), 1000, l[1]]); });
pump(); drawn = true;
const pumping = setInterval(pump, 1000);

// ---- Lumina itself ---------------------------------------------------------------------------------------------------
const ports = { pve: await listen(pve), ilo: await listen(ilo), ups: await listen(ups), kuma: await listen(kuma), web: await listen(web) };
let child = null;
const start = async () => {
  child = spawn("node", [`${ROOT}/packages/core/dist/index.js`], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: dir, LUMINA_TLS: "off", LOG_LEVEL: "error", LUMINA_STARTUP_GRACE_SECONDS: "0" }, stdio: ["ignore", "ignore", "inherit"] });
  for (let i = 0; i < 160; i++) { try { if ((await fetch(`${base}/health`)).ok) return; } catch { /* not yet */ } await sleep(250); }
  throw new Error("Lumina did not start. Run `pnpm build` first.");
};
const stop = async () => { if (!child) return; const c = child; child = null; c.kill("SIGTERM"); await new Promise((r) => c.on("exit", r)); };
let cookie = "";
const api = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const c = r.headers.get("set-cookie"); if (c) cookie = c.split(";")[0];
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r.json();
};
const cleanUp = async () => { clearInterval(pumping); await stop().catch(() => undefined); for (const s of servers) { s.close(); s.closeAllConnections?.(); } try { agent.close(); } catch { /* gone */ } rmSync(dir, { recursive: true, force: true }); };
process.on("SIGINT", () => void cleanUp().then(() => process.exit(0)));

console.log("Setting up a homelab that does not exist…");
await start();
await api("POST", "/api/auth/setup", { username: USER, password: PASS, setupCode: readFileSync(join(dir, "setup-code"), "utf8").trim() });
const add = (moduleId, instanceId, config, pollIntervalSec) => api("POST", "/api/instances", { moduleId, instanceId, config, pollIntervalSec });
await add("proxmox", "Homelab", { host: `https://127.0.0.1:${ports.pve}`, tokenId: "lumina@pve!demo", tokenSecret: "demo-demo-demo", verifyTls: false, backupMaxAgeDays: 3 }, 10);
await add("ilo4", "Atlas iLO", { host: `http://127.0.0.1:${ports.ilo}`, username: "demo", password: "demo" }, 15);
await add("apcupsd", "UPS", { host: "127.0.0.1", port: ports.ups }, 10);
await add("uptime-kuma", "Uptime Kuma", { url: `http://127.0.0.1:${ports.kuma}`, apiKey: "demo" }, 15);
await add("netcheck", "Network", { targets: CHECKS.map((c, i) => `${c[0]} | http | http://127.0.0.1:${ports.web}/${i}`).join("\n") }, 15);
await add("snmp", "Gateway", { host: "127.0.0.1", port: SPORT, community: "demo", watch: "wan, lan" }, 10);
const energy = await api("GET", "/api/energy/settings");
await api("PUT", "/api/energy/settings", { ...energy.settings, timezone: TZ, billingDay: 1, currency: { symbol: "€", code: "EUR", decimals: 2, locale: "en-GB", position: "before" }, tariff: { ...energy.settings.tariff, type: "flat", flat: { price: 0.28 } }, fixedMonthly: 0, taxPercent: 0, budgetMonthly: 60 });
await api("PUT", "/api/settings", { sessionIdleMinutes: 480, alertConfirmPolls: 1, metricsRetentionDays: 31, publicView: true, siteName: "Demo" });
await stop();

// ---- a past --------------------------------------------------------------------------------------------------------------
{
  const D = createRequire(`${ROOT}/packages/core/package.json`)("better-sqlite3"), { describeMetric } = await import(`${ROOT}/packages/core/dist/daily.js`);
  const db = new D(join(dir, "lumina.db")), noise = (k, t, step) => rnd(k.length * 31 + Math.floor(t / step));
  const PAST = {
    Homelab: { "cpu:atlas": (t) => (cpuNow(t) / 32) * 100, "mem:atlas": (t) => 62 + 3 * busy(t), "rootfs:atlas": () => 43.6, "guests:running": () => 13, "guests:total": () => 16, ...Object.fromEntries(STORAGE.map(([n, , , used, total, day]) => [`storage:${n}@atlas`, (t) => Math.max(0, ((used - (day * (now - t)) / DAY) / total) * 100)])), ...Object.fromEntries(GUESTS.filter((g) => g[3]).map((g) => [`gcpu:${g[0]}`, (t) => use(g, t)])) },
    "Atlas iLO": { power: watts, "temp:inlet": inlet, "temp:max": () => 58, "fan:avg": (t) => 19 + 10 * busy(t), "fan:max": (t) => 21 + 10 * busy(t) },
    UPS: { watts: rack, load: (t) => (rack(t) / 900) * 100, battery: () => 100, runtime: () => 38, inputV: (t) => 230 + 3 * noise("v", t, 900) },
    "Uptime Kuma": { "monitors:up": () => 11, "monitors:down": () => 0, "response:avg": (t) => 40 + 8 * noise("r", t, 600), ...Object.fromEntries(MONITORS.map((m) => [`resp:${m[0]}`, (t) => beat(m, t)])) },
    Network: { "net:up": () => 4, "net:down": () => 0, "rtt:avg": (t) => 12 + 3 * noise("a", t, 600), ...Object.fromEntries(CHECKS.flatMap((c, i) => [[`rtt:${c[0]}`, (t) => c[1] * (0.95 + 0.3 * noise(c[0], t, 600))], [`loss:${c[0]}`, (t) => { const ago = now - t; return i === 2 && ago > 2.1 * DAY && ago < 2.25 * DAY ? 100 : i === 0 && ago > 5.4 * DAY && ago < 5.42 * DAY ? 60 : 0; }]])) },
    Gateway: { "traffic:in": (t) => LINKS.slice(0, 2).reduce((a, l) => a + traffic(l, t, 0), 0), "traffic:out": (t) => LINKS.slice(0, 2).reduce((a, l) => a + traffic(l, t, 1), 0), ...Object.fromEntries(LINKS.flatMap((l) => [[`if:${l[0]}:in`, (t) => traffic(l, t, 0)], [`if:${l[0]}:out`, (t) => traffic(l, t, 1)]])) },
  };
  const MODULE = { Homelab: "proxmox", "Atlas iLO": "ilo4", UPS: "apcupsd", "Uptime Kuma": "uptime-kuma", Network: "netcheck", Gateway: "snmp" };
  const series = db.prepare("INSERT OR IGNORE INTO series (instance_id, key) VALUES (?, ?)"), id = db.prepare("SELECT id FROM series WHERE instance_id = ? AND key = ?"), sample = db.prepare("INSERT OR IGNORE INTO samples VALUES (?, ?, ?)"), days = db.prepare("INSERT OR IGNORE INTO sample_days VALUES (?, ?, ?, ?, ?)");
  const daily = db.prepare("INSERT OR REPLACE INTO daily_stats (instance_id, key, day, label, kind, unit, min, min_at, max, max_at, sum, count, first_at, last_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  const minute = Math.floor(now / 60) * 60;
  db.transaction(() => {
    for (const [inst, keys] of Object.entries(PAST)) for (const [key, f] of Object.entries(keys)) {
      series.run(inst, key); const s = id.get(inst, key).id;
      for (let t = minute - 60; t > minute - 26 * 3600; t -= 60) sample.run(s, t, f(t));
      for (let t = Math.floor((minute - 26 * 3600) / 600) * 600; t > minute - 31 * DAY; t -= 600) sample.run(s, t, f(t));
      const meta = describeMetric(MODULE[inst], key);
      for (let d = 1; d < 364; d++) {
        const midnight = Math.floor(now / DAY) * DAY - d * DAY, v = [];
        // summers are warmer, and a year ago there was less to do
        const season = key === "temp:inlet" ? 3.5 * Math.cos(((d - 165) / 365) * 2 * Math.PI) : 0, grown = /^(power|watts|load|cpu)/.test(key) ? 1 - (d / 365) * 0.18 : 1;
        for (let h = 0; h < 24; h++) v.push([(f(midnight + h * 3600) + season) * grown, midnight + h * 3600]);
        const lo = v.reduce((a, x) => (x[0] < a[0] ? x : a)), hi = v.reduce((a, x) => (x[0] > a[0] ? x : a)), sum = v.reduce((a, x) => a + x[0], 0);
        days.run(s, midnight / DAY, sum / 24, lo[0], hi[0]);
        if (meta && d < 31) daily.run(inst, key, new Date(midnight * 1000).toISOString().slice(0, 10), meta.label, meta.kind, meta.unit, lo[0], lo[1], hi[0], hi[1], sum, 24, v[0][1], v[23][1]);
      }
    }
    const event = db.prepare("INSERT INTO events (instance_id, key, severity, title, detail, state, ts, resolved_ts) VALUES (?,?,?,?,?,'resolved',?,?)");
    for (const [inst, key, sev, title, detail, ago, len] of [["Network", "check-down:Office VPN", "critical", "Office VPN is not responding", "timed out", 2.25, 0.15], ["Uptime Kuma", "monitor:Blog", "critical", "Blog is down", null, 4.3, 0.02], ["Homelab", "guest-stopped:112", "critical", "minecraft (VM 112) stopped", "Off since 21:14, nobody asked for it", 6.1, 0.03], ["UPS", "on-battery", "warning", "UPS is running on battery", "97% charge", 11.4, 0.003], ["Network", "check-loss:Internet", "warning", "Internet is losing packets", "31% over 5 minutes", 5.42, 0.02]].sort((x, y) => y[5] - x[5])) event.run(inst, key, sev, title, detail, Math.floor(now - ago * DAY), Math.floor(now - (ago - len) * DAY));
  })();
  db.close();
}
await start();
await api("POST", "/api/auth/login", { username: USER, password: PASS });
for (let i = 0; i < 80; i++) { const l = await api("GET", "/api/instances"); if (l.length === 6 && l.every((x) => x.data)) break; await sleep(500); }

// a server that is only needed for the summer
await api("PUT", "/api/instances/Homelab/guests/112/limit", { amount: 3, unit: "months", graceAmount: 30, graceUnit: "days", note: "Summer world, Sam" });

if (!SHOTS) {
  console.log(`\nOpen http://localhost:${PORT}\nLook around without signing in, or sign in as ${USER} with the password ${PASS}.\nCtrl+C stops it and removes everything.`);
} else {
  await sleep(35_000); // two polls of everything, so that rates and guest details are there
  const { chromium } = createRequire(`${ROOT}/`)("playwright-core"), out = `${ROOT}/docs/screenshots`;
  mkdirSync(out, { recursive: true });
  const b = await chromium.launch({ args: ["--no-sandbox"] });
  const shot = async (file, hash, { w = 1600, h = 900, theme = "light", signedIn = false, scale = 1, act } = {}) => {
    const c = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: scale, timezoneId: TZ, locale: "en-GB", ...(w < 500 ? { hasTouch: true, isMobile: true } : {}) });
    if (signedIn) await c.addCookies([{ name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: base }]);
    await c.addInitScript((t) => localStorage.setItem("lumina:theme", t), theme);
    const p = await c.newPage(); await p.goto(`${base}/#/${hash}`, { waitUntil: "networkidle" }); await sleep(2500);
    if (act) { await act(p); await sleep(900); }
    await p.screenshot({ path: `${out}/${file}.png` }); await c.close(); console.log(`docs/screenshots/${file}.png`);
  };
  await shot("overview", "overview");
  await shot("overview-dark", "tv", { w: 1920, h: 1080, theme: "dark" });
  await shot("energy", "energy", { h: 1000 });
  await shot("network", "network", { h: 1000, act: (p) => p.getByRole("button", { name: "Internet" }).first().click().catch(() => undefined) });
  await shot("summary", "summary", { h: 1000, signedIn: true, act: (p) => p.getByRole("button", { name: "7 days" }).click() });
  await shot("phone-overview", "overview", { w: 390, h: 844, scale: 2 });
  await shot("phone-devices", "instances", { w: 390, h: 844, scale: 2 });
  await shot("phone-find", "overview", { w: 390, h: 844, scale: 2, theme: "dark", act: async (p) => { await p.getByRole("button", { name: "Find anything" }).click(); await p.getByRole("combobox").fill("ne"); } });
  await b.close(); await cleanUp(); process.exit(0);
}
