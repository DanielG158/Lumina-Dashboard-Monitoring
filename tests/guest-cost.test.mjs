import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
const { openDb } = await import(ROOT + "/packages/core/dist/db.js");
const { computeEnergy, defaultEnergySettings, EnergySettingsSchema } = await import(ROOT + "/packages/core/dist/energy.js");
const store = openDb(":memory:");
const t0 = Date.UTC(2026, 8, 1, 0, 0) / 1000;
const rows = [], g = [];
for (let i = 0; i < 8; i++) {
  const ts = t0 + i * 1800;
  rows.push({ sourceKey: "power:ilo", ts, avg: 200, peak: 200, min: 200, samples: 30 });
  g.push({ instanceId: "pve", vmid: 101, ts, cores: 1 }, { instanceId: "pve", vmid: 102, ts, cores: 0 });
  if (i < 4) g.push({ instanceId: "pve", vmid: 103, ts, cores: 1 });
}
store.energy.upsert(rows); store.energy.upsertGuests(g);
const s = EnergySettingsSchema.parse({ timezone: "UTC", tariff: { type: "flat", flat: { price: 1000 } }, taxPercent: 10, gapFill: "off" });
const r = computeEnergy(store, s, "custom", null, Date.UTC(2026, 8, 2, 12) / 1000, { from: "2026-09-01", to: "2026-09-01" });
let ok = true; const check = (n, a, b) => { const p = Math.abs(a - b) < 1e-6; if (!p) ok = false; console.log(p ? "PASS" : "FAIL", n, a, b); };
const by = Object.fromEntries(r.guests.list.map((x) => [x.vmid, x]));
check("server kWh", r.guests.serverKwh, 0.8);
check("A kWh", by[101].kwh, 0.42); check("B kWh", by[102].kwh, 0.15); check("C kWh", by[103].kwh, 0.15);
check("host kWh", r.guests.hostKwh, 0.08);
check("A cost with 10% tax", by[101].cost, 0.42 * 1000 * 1.1);
check("C hours", by[103].hoursRunning, 2);
check("sum = server", r.guests.list.reduce((a, x) => a + x.kwh, 0) + r.guests.hostKwh, 0.8);
check("coverage", r.guests.coverage, 1);
const r2 = computeEnergy(store, s, "custom", null, Date.UTC(2026, 8, 2, 12) / 1000, { from: "2026-08-31", to: "2026-08-31" });
console.log(r2.guests === null || r2.kwh === 0 ? "PASS empty day has no guest split" : "FAIL empty day");

// ---- several servers and several Proxmox hosts -----------------------------------------------------------------------
{
  const { ALL_SERVERS, linkServers, listSources, resolveSource } = await import(ROOT + "/packages/core/dist/energy.js");
  const yes = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
  const st = openDb(":memory:");
  const now = Date.UTC(2026, 8, 2, 12) / 1000, day0 = Date.UTC(2026, 8, 1) / 1000;
  const rows = [], g = [];
  for (let ts = day0 - 86400; ts < now; ts += 1800) {
    rows.push({ sourceKey: "power:Srv-1", ts, avg: 300, peak: 320, min: 280, samples: 30 }, { sourceKey: "power:Srv-4", ts, avg: 200, peak: 210, min: 190, samples: 30 });
    g.push({ instanceId: "Dev", vmid: 101, ts, cores: 1 }, { instanceId: "Prod", vmid: 101, ts, cores: 1 }, { instanceId: "Dell", vmid: 101, ts, cores: 8 });
  }
  st.energy.upsert(rows); st.energy.upsertGuests(g);
  const cfg = EnergySettingsSchema.parse({ timezone: "UTC", tariff: { type: "flat", flat: { price: 1000 } }, gapFill: "off" });
  yes("with two servers and no UPS, both are counted", resolveSource(st, cfg, now)?.key === ALL_SERVERS && listSources(st, now).length === 3, JSON.stringify(resolveSource(st, cfg, now)?.label));
  const links = linkServers([{ instanceId: "Srv-1", hostName: "srv1.lan" }, { instanceId: "Srv-4", hostName: "" }], [{ instanceId: "Dev", nodes: ["srv1"] }, { instanceId: "Prod", nodes: ["srv4"] }, { instanceId: "Dell", nodes: ["srv3"] }]);
  yes("a server is found by the host name its iLO knows, or by its own name", JSON.stringify(links) === JSON.stringify([{ power: "power:Srv-1", proxmox: ["Dev"] }, { power: "power:Srv-4", proxmox: ["Prod"] }]), JSON.stringify(links));
  yes("one server and one Proxmox belong together whatever they are called", linkServers([{ instanceId: "iLO", hostName: null }], [{ instanceId: "Homelab", nodes: ["pve"] }])[0].proxmox.join() === "Homelab");
  yes("a server nobody can place is left unlinked instead of guessed", linkServers([{ instanceId: "A", hostName: "x" }, { instanceId: "B", hostName: "y" }], [{ instanceId: "P", nodes: ["pve"] }]).every((l) => l.proxmox.length === 0));
  const d = computeEnergy(st, cfg, "yesterday", null, now, undefined, links);
  yes("a day of 300 W and 200 W is 12 kWh", Math.abs(d.kwh - 12) < 1e-6 && Math.round(d.avgW) === 500 && Math.round(d.peakW) === 530, `${d.kwh} ${d.avgW} ${d.peakW}`);
  const share = Object.fromEntries(d.guests.list.map((x) => [x.instanceId, x.kwh]));
  yes("each server's electricity goes to its own guests only", Math.abs(share.Dev - 7.2 * 0.9) < 1e-6 && Math.abs(share.Prod - 4.8 * 0.9) < 1e-6 && !("Dell" in share), JSON.stringify(share));
  yes("and the host nobody measures is named", d.guests.unmeasured.join() === "Dell" && Math.abs(d.guests.serverKwh - 12) < 1e-6, JSON.stringify(d.guests.unmeasured));
  const single = computeEnergy(st, { ...cfg, source: "power:Srv-1" }, "yesterday", null, now, undefined, links);
  yes("with one server chosen, only its own guests are priced", Math.abs(single.kwh - 7.2) < 1e-6 && single.guests.list.length === 1 && single.guests.list[0].instanceId === "Dev" && single.guests.unmeasured.join() === "Prod,Dell", JSON.stringify(single.guests.unmeasured));
  const extra = computeEnergy(st, { ...cfg, extraWatts: 100 }, "yesterday", null, now, undefined, links);
  yes("extra watts for unmetered equipment are added once, not per server", Math.abs(extra.kwh - 14.4) < 1e-6, String(extra.kwh));

  yes("the same length of time before it is there to compare with", Math.abs(d.previous.kwh - 12) < 1e-6 && d.previous.cost === d.cost.total, JSON.stringify(d.previous));
  const today = computeEnergy(st, cfg, "today", null, now, undefined, links);
  yes("half of today is compared with half of yesterday", Math.abs(today.kwh - 6) < 1e-6 && Math.abs(today.previous.kwh - 6) < 1e-6, `${today.kwh} vs ${today.previous?.kwh}`);
  yes("nothing is said when the time before was not measured", computeEnergy(st, cfg, "7d", null, now, undefined, links).previous === null);
  yes("an hour that has not begun is not in the chart", today.series.length === 13 && today.series.at(-1).label === "12:00", today.series.map((p) => p.label).join());
  yes("nor is tomorrow", computeEnergy(st, { ...cfg, billingDay: 1 }, "cycle", null, now, undefined, links).series.map((p) => p.label).join() === "2026-09-01,2026-09-02");
}
process.exit(ok ? 0 : 1);
