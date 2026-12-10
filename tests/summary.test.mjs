// The Summary page: lowest, average and highest of every reading per day (with when), earlier days filled in from the minute
// history, problems and failed checks per device, and the /api/summary endpoint.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { openDb } = await import(ROOT + "/packages/core/dist/db.js");
const { DailyStats, buildSummary, describeMetric, dayOf, dayStart, addDays } = await import(ROOT + "/packages/core/dist/daily.js");
const ilo4 = (await import(ROOT + "/packages/modules/ilo4/dist/index.js")).default;
const ups = (await import(ROOT + "/packages/modules/apcupsd/dist/index.js")).default;

let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(300); } return false; };

// ---- days in a time zone ----------------------------------------------------------------------------------------------
{
  const tz = "Asia/Jakarta"; // UTC+7, no summer time
  check("a moment belongs to the day of the site's time zone", dayOf(Date.UTC(2026, 11, 10, 18, 30), tz) === "2026-12-11" && dayOf(Date.UTC(2026, 11, 10, 16, 59), tz) === "2026-12-10");
  check("a day starts at local midnight", dayStart("2026-12-11", tz) === Date.UTC(2026, 11, 10, 17, 0));
  check("summer time is handled", dayStart("2026-07-01", "Europe/Amsterdam") === Date.UTC(2026, 5, 30, 22, 0) && dayStart("2026-01-01", "Europe/Amsterdam") === Date.UTC(2025, 11, 31, 23, 0));
  check("days can be counted across months and years", addDays("2026-12-30", 3) === "2027-01-02" && addDays("2026-03-01", -1) === "2026-02-28");
}

// ---- what readings are called ------------------------------------------------------------------------------------------
{
  check("known metrics get a name, kind and unit", describeMetric("ilo4", "temp:inlet")?.kind === "temperature" && describeMetric("apcupsd", "inputV")?.unit === "V" && describeMetric("proxmox", "storage:ZFS@pve")?.label === "ZFS (pve)");
  check("a UPS's load is a share of its capacity, a router's is a load average", describeMetric("apcupsd", "load")?.unit === "%" && describeMetric("snmp", "load")?.label === "Load average");
  check("counts and internal numbers are left out", describeMetric("proxmox", "gcpu:101") === null && describeMetric("uptime-kuma", "monitors:up") === null && describeMetric("proxmox", "guests:running") === null);

  const ilo = await ilo4.create(ilo4.configSchema.parse({ host: "https://127.0.0.1:1", username: "u", password: "p" }), { log: { info() {}, warn() {}, error() {} } });
  const r = ilo.readings({
    power: { nowW: 120 },
    temperatures: [{ name: "01-Inlet Ambient", celsius: 24, health: "OK" }, { name: "02-CPU 1", celsius: 40, health: "OK" }, { name: "11-PS 1 Inlet", celsius: 31, health: "OK" }, { name: "03-CPU 2", celsius: 0, health: null }],
    fans: [{ name: "Fan 1", reading: 19, units: "Percent" }],
    supplies: [{ name: "Bay 1", inputV: 223, outputW: 110 }, { name: "Bay 2", inputV: 0, outputW: 0 }],
    storage: { drives: [{ location: "1I:1:1", model: "AL15", tempC: 33 }] },
  });
  const keys = r.map((x) => x.key);
  check("an iLO reports every sensor, fan, supply and drive", ["power", "temp:inlet", "sensor:02-CPU 1", "fan:Fan 1", "psu:Bay 1:in", "psu:Bay 1:out", "drive:1I:1:1"].every((k) => keys.includes(k)), keys.join(","));
  check("the inlet sensor carries on the existing air-intake history, and a power supply's inlet keeps its own name", r.filter((x) => x.key === "temp:inlet").length === 1 && r.find((x) => x.key === "temp:inlet")?.value === 24 && keys.includes("sensor:11-PS 1 Inlet"));
  check("sensors of parts that are not fitted are left out, and so is a supply with no input", !keys.includes("sensor:03-CPU 2") && !keys.includes("psu:Bay 2:in"));
  const u = (await ups.create({ host: "127.0.0.1", port: 1 }, { log: { info() {}, warn() {}, error() {} } })).readings({ inputV: 224, batteryV: 27.1, loadPct: 30, nominalW: 700, batteryPct: 100, runtimeMin: 20, tempC: null });
  check("a UPS reports its voltages and an estimate of its load in watts", u.find((x) => x.key === "inputV")?.unit === "V" && u.find((x) => x.key === "batteryV")?.value === 27.1 && u.find((x) => x.key === "watts")?.value === 210 && !u.some((x) => x.key === "tempC"));
}

// ---- recording ----------------------------------------------------------------------------------------------------------
{
  const dir = mkdtempSync(join(tmpdir(), "lumina-summary-"));
  const store = openDb(join(dir, "lumina.db"));
  const tz = "Asia/Jakarta";
  const day = "2026-12-10";
  const at = (h, m = 0) => dayStart(day, tz) + h * 3_600_000 + m * 60_000;
  const t = (x) => Math.floor(x / 1000);

  // minute history from before the update, as kept for the charts
  store.metrics.insertMany([
    { instanceId: "Server", key: "power", ts: t(at(1)), value: 100 },
    { instanceId: "Server", key: "power", ts: t(at(2)), value: 300 },
    { instanceId: "Server", key: "power", ts: t(at(-3)), value: 90 }, // the day before
    { instanceId: "Server", key: "gcpu:101", ts: t(at(1)), value: 2 },
  ]);
  const daily = new DailyStats(store, () => tz);
  const temp = (v) => [{ key: "sensor:CPU", label: "CPU", kind: "temperature", unit: "°C", value: v }];
  daily.record("Server", "ilo4", temp(40), { power: 200, "gcpu:101": 3 }, at(3));
  daily.record("Server", "ilo4", temp(55), { power: 250 }, at(4));
  daily.recordPoll("Server", true, at(3));
  daily.recordPoll("Server", false, at(4));
  daily.flush();
  daily.record("Server", "ilo4", temp(35), { power: 210 }, at(5, 30));
  daily.recordPoll("Server", true, at(5, 30));
  daily.flush();

  const rows = store.daily.range(day, day);
  const cpu = rows.find((r) => r.key === "sensor:CPU");
  check("lowest, highest and average of a day are kept, with when", cpu && cpu.min === 35 && cpu.minAt === t(at(5, 30)) && cpu.max === 55 && cpu.maxAt === t(at(4)) && Math.abs(cpu.sum / cpu.count - (40 + 55 + 35) / 3) < 1e-9, JSON.stringify(cpu));
  const power = rows.find((r) => r.key === "power");
  check("earlier days and hours come from the minute history", power && power.min === 100 && power.max === 300 && power.count === 5, JSON.stringify(power));
  check("the day before got its own row", store.daily.range(addDays(day, -1), addDays(day, -1)).some((r) => r.key === "power" && r.max === 90));
  check("internal numbers are not summarised", !rows.some((r) => r.key === "gcpu:101"));

  // a second recorder (a restart) must not fill the history in twice
  const again = new DailyStats(store, () => tz);
  again.record("Server", "ilo4", temp(36), { power: 205 }, at(6));
  again.flush();
  check("a restart does not count the history twice", store.daily.range(day, day).find((r) => r.key === "power").count === 6);

  const s = buildSummary({ store, from: day, to: day, tz, instances: [{ instanceId: "Server", moduleId: "ilo4" }], active: [{ instanceId: "Server", severity: "warning" }] });
  const srv = s.devices[0];
  check("failed checks are counted per device", srv.checks.total === 3 && srv.checks.failed === 1, JSON.stringify(srv.checks));
  check("what is still open is counted", srv.activeNow.warning === 1);
  const p = srv.readings.find((r) => r.key === "power");
  check("power readings say how much energy they used", p.kwh > 0 && p.kwh < 2, String(p.kwh));
  check("a removed device is left out", buildSummary({ store, from: day, to: day, tz, instances: [], active: [] }).devices.length === 0);
  const week = buildSummary({ store, from: addDays(day, -6), to: day, tz, instances: [{ instanceId: "Server", moduleId: "ilo4" }], active: [] });
  const wp = week.devices[0].readings.find((r) => r.key === "power");
  check("over several days the lowest is the lowest of all of them, with one entry per day", wp.min === 90 && wp.days.length === 2, JSON.stringify(wp.days));
}

// ---- through the server --------------------------------------------------------------------------------------------
{
  const PORT = 3984;
  const dir = mkdtempSync(join(tmpdir(), "lumina-summary-srv-"));
  const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: dir, LUMINA_TLS: "off", LOG_LEVEL: "error" }, stdio: "ignore" });
  const base = `http://127.0.0.1:${PORT}`;
  try {
    await until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } }, 20000);
    const { readFileSync } = await import("node:fs");
    let cookie = "";
    const api = async (method, path, b) => {
      const res = await fetch(base + path, { method, headers: { ...(b ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: b ? JSON.stringify(b) : undefined });
      const sc = res.headers.get("set-cookie"); if (sc && !sc.startsWith("lumina_session=;")) cookie = sc.split(";")[0];
      let d = null; try { d = await res.json(); } catch { /* empty */ }
      return { status: res.status, data: d };
    };
    await api("POST", "/api/auth/setup", { username: "boss", password: "correct horse battery", setupCode: readFileSync(join(dir, "setup-code"), "utf8").trim() });
    await api("POST", "/api/instances", { moduleId: "apcupsd", instanceId: "UPS", config: { host: "127.0.0.1", port: 1 }, pollIntervalSec: 2 });
    const anon = async (q = "") => { const r = await fetch(`${base}/api/summary${q}`); return { status: r.status, data: await r.json() }; };
    const counted = await until(async () => ((await anon()).data.devices?.find((d) => d.instanceId === "UPS")?.checks.failed ?? 0) >= 2, 15000);
    const s = await anon();
    check("viewers can read the summary, and checks a device failed are counted", s.status === 200 && counted && s.data.from === s.data.today && s.data.to === s.data.today, JSON.stringify(s.data).slice(0, 300));
    check("a date that is not a date is refused", (await anon("?from=yesterday")).status === 400);
    check("a period running backwards is refused", (await anon("?from=2026-12-10&to=2026-12-01")).status === 400);
    check("more than a year at a time is refused", (await anon("?from=2024-01-01&to=2026-01-01")).status === 400);
    await api("PUT", "/api/instances/UPS/name", { name: "Battery" });
    const after = await anon();
    const b = after.data.devices.find((d) => d.instanceId === "Battery");
    check("renaming a device keeps its summary", b && b.checks.failed >= 2 && !after.data.devices.some((d) => d.instanceId === "UPS"), JSON.stringify(after.data.devices));
  } finally {
    child.kill();
  }
}
process.exit(ok ? 0 : 1);
