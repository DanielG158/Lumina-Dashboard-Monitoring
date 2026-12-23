// Chart history: the compact storage, moving over what older versions kept, the year view, and the small copy of the database.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import { createRequire } from "node:module";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { openDb } = await import(ROOT + "/packages/core/dist/db.js");
const { clockOffset, RANGES } = await import(ROOT + "/packages/core/dist/metrics.js");
const D = createRequire(ROOT + "/packages/core/package.json")("better-sqlite3");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const dir = mkdtempSync(join(tmpdir(), "lumina-history-"));
const now = Math.floor(Date.now() / 1000), minute = Math.floor(now / 60) * 60;

// ---- moving over from the old layout -------------------------------------------------------------------------------
{
  const file = join(dir, "old.db");
  openDb(file);
  const old = new D(file);
  old.exec("CREATE TABLE metrics (instance_id TEXT NOT NULL, key TEXT NOT NULL, ts INTEGER NOT NULL, value REAL NOT NULL); CREATE INDEX metrics_lookup ON metrics(instance_id, key, ts); DROP TABLE series; DROP TABLE samples; DROP TABLE sample_days;");
  const ins = old.prepare("INSERT INTO metrics VALUES (?, ?, ?, ?)");
  old.transaction(() => {
    for (const [inst, key] of [["Rack with a long name", "cpu:a-node-with-a-name"], ["Rack with a long name", "storage:vault@a-node-with-a-name"], ["UPS", "power"]])
      for (let i = 0; i < 40_000; i++) ins.run(inst, key, minute - i * 60, (key.length * 7 + i * 13) % 101);
    ins.run("UPS", "power", minute, 1); // the same minute twice, as a restart could leave it
  })();
  old.prepare("INSERT INTO daily_stats (instance_id, key, day, label, kind, unit, min, min_at, max, max_at, sum, count, first_at, last_at) VALUES ('UPS','power','2026-01-05','Power','power','W',100,1,300,2,20000,100,1,2)").run();
  const expect = old.prepare("SELECT COUNT(*) n, ROUND(SUM(value)) s FROM metrics WHERE instance_id = 'Rack with a long name'").get();
  const q = (t) => `SELECT (ts / 3600) * 3600 AS t, AVG(value) AS v, MIN(value) AS lo, MAX(value) AS hi FROM ${t} AND ts >= ? GROUP BY t ORDER BY t`;
  const before = old.prepare(q("metrics WHERE instance_id = 'Rack with a long name' AND key = 'cpu:a-node-with-a-name'")).all(minute - 86400);
  old.pragma("wal_checkpoint(TRUNCATE)"); old.close();
  const size = statSync(file).size;
  const store = openDb(file);
  const raw = new D(file, { readonly: true });
  const got = raw.prepare("SELECT COUNT(*) n, ROUND(SUM(value)) s FROM samples JOIN series ON series.id = samples.series WHERE instance_id = 'Rack with a long name'").get();
  check("every sample is there after the move", got.n === expect.n && got.s === expect.s, JSON.stringify([expect, got]));
  check("the old table is gone", !raw.prepare("SELECT 1 FROM sqlite_master WHERE name = 'metrics'").get());
  check("and the file is a lot smaller", statSync(file).size < size / 2.5, `${(size / 1e6).toFixed(1)} MB -> ${(statSync(file).size / 1e6).toFixed(1)} MB`);
  const after = store.metrics.query("Rack with a long name", "cpu:a-node-with-a-name", minute - 86400, 3600);
  check("a chart shows the same as before", JSON.stringify(after) === JSON.stringify(before), `${after.length} points`);
  check("the names are found without reading all samples", store.metrics.keys("Rack with a long name").join() === "cpu:a-node-with-a-name,storage:vault@a-node-with-a-name" && store.metrics.instancesWithKeyLike("storage:%").join() === "Rack with a long name" && store.metrics.instancesWithKey("power").join() === "UPS");
  const d = store.metrics.days("UPS", "power", Date.UTC(2026, 0, 1) / 1000, 0);
  check("days that were summarised before the move are in the year view", d[0]?.v === 200 && d[0].lo === 100 && d[0].hi === 300 && d[0].t === Date.UTC(2026, 0, 5, 12) / 1000, JSON.stringify(d[0]));
  raw.close();
  openDb(file);
  check("opening it again changes nothing", openDb(file).metrics.query("Rack with a long name", "cpu:a-node-with-a-name", minute - 86400, 3600).length === after.length);
}

// ---- days ----------------------------------------------------------------------------------------------------------
{
  const store = openDb(join(dir, "days.db"));
  const J = 7 * 3600; // Jakarta
  check("Jakarta is seven hours ahead, all year", clockOffset("Asia/Jakarta") === J && clockOffset("Asia/Jakarta", Date.UTC(2026, 6, 1)) === J);
  check("a place with summer time is told apart", clockOffset("Europe/Amsterdam", Date.UTC(2026, 6, 1)) === 7200 && clockOffset("Europe/Amsterdam", Date.UTC(2026, 11, 1)) === 3600);
  // 10 December in Jakarta runs from 9 December 17:00 to 10 December 17:00 UTC
  const start = Date.UTC(2026, 11, 9, 17) / 1000;
  store.metrics.insertMany([{ instanceId: "A", key: "t", ts: start - 60, value: 1000 }, { instanceId: "A", key: "t", ts: start, value: 10 }, { instanceId: "A", key: "t", ts: start + 86340, value: 30 }, { instanceId: "A", key: "t", ts: start + 86400, value: 2000 }]);
  store.metrics.rollDays(0, J);
  let d = store.metrics.days("A", "t", start, J);
  check("a day runs from midnight to midnight at the place", d[0].v === 20 && d[0].lo === 10 && d[0].hi === 30 && d[0].t === start + 43200, JSON.stringify(d));
  store.metrics.rollDays(start + 50_000, J);
  check("summing a day up again in the middle of it does not cut it short", store.metrics.days("A", "t", start, J)[0].v === 20);
  store.metrics.insertMany([{ instanceId: "B", key: "t", ts: start + 10, value: 7 }]);
  store.metrics.purge(start + 5, 0); store.metrics.rollDays(0, J, true);
  check("filling in missing days leaves whole days alone and adds the others", store.metrics.days("A", "t", start, J)[0].v === 20 && store.metrics.days("B", "t", start, J)[0].v === 7, JSON.stringify([store.metrics.days("A", "t", start, J)[0], store.metrics.days("B", "t", start, J)[0]]));
  store.metrics.purge(start + 90_000, 0);
  d = store.metrics.days("A", "t", 0, J);
  check("the minutes go, the days stay, and so does the name", d.length === 3 && store.metrics.query("A", "t", 0, 60).length === 0 && store.metrics.keys("A").join() === "t", JSON.stringify(d.length));
  store.metrics.purge(Infinity, start + 10 * 86400);
  check("when the days are gone too, the name goes", store.metrics.keys("A").length === 0);
  store.metrics.insertMany([{ instanceId: "A", key: "t", ts: 600, value: 5 }]);
  check("...and it can come back", store.metrics.query("A", "t", 0, 60)[0]?.v === 5);
  check("the long ranges are one point a day", RANGES["1y"].bucket === 86400 && RANGES["90d"].bucket === 86400 && RANGES["30d"].bucket < 86400);
}

// ---- the same minute, renaming, removing ---------------------------------------------------------------------------
{
  const store = openDb(join(dir, "names.db"));
  const put = (instanceId, value, ts = 6000) => store.metrics.insertMany([{ instanceId, key: "cpu", ts, value }]);
  put("Old", 10); put("Old", 20);
  check("a restart within a minute: the two halves are averaged", store.metrics.query("Old", "cpu", 0, 60)[0].v === 15);
  store.instances.save("Old", "x", {});
  put("New", 99); // left behind by a device of that name that was removed long ago
  store.instances.rename("Old", "New");
  check("a renamed device keeps its history, not somebody else's", store.metrics.query("New", "cpu", 0, 60)[0]?.v === 15 && store.metrics.query("Old", "cpu", 0, 60).length === 0);
  put("New", 40, 6060);
  check("and goes on with it", store.metrics.query("New", "cpu", 0, 60).length === 2);
  store.instances.delete("New");
  check("removing a device removes its history", store.metrics.query("New", "cpu", 0, 60).length === 0 && store.metrics.keys("New").length === 0);
}

// ---- the small copy ------------------------------------------------------------------------------------------------
{
  const file = join(dir, "live.db"), copy = join(dir, "copy.db");
  const store = openDb(file);
  store.settings.set("siteName", "Home");
  store.metrics.insertMany(Array.from({ length: 5000 }, (_, i) => ({ instanceId: "A", key: "cpu", ts: i * 60, value: i % 100 })));
  store.metrics.rollDays(0, 0);
  store.events.insert({ instanceId: "A", key: "k", severity: "warning", title: "T", detail: null });
  store.channels.create({ name: "x", type: "webhook", config: { url: "https://secret.example" }, enabled: true, minSeverity: "info" });
  store.smallCopy(copy);
  const c = new D(copy, { readonly: true });
  const n = (t) => c.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
  check("the small copy has everything but the minutes and the sign-ins", n("settings") >= 1 && n("events") === 1 && n("channels") === 1 && n("sample_days") > 0 && n("series") === 1 && n("samples") === 0 && n("sessions") === 0);
  c.close();
  const live = new D(file, { readonly: true });
  const names = (db) => db.prepare("SELECT type || ' ' || name AS x FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY 1").all().map((r) => r.x).join();
  const again = new D(copy, { readonly: true });
  check("with the same tables and indexes", names(live) === names(again));
  again.close(); live.close();
  const back = openDb(copy);
  check("and Lumina can start from it, with its secrets", back.settings.get("siteName", "") === "Home" && back.channels.list()[0].config.url === "https://secret.example");
  check("new entries go on counting where it was", back.events.insert({ instanceId: "A", key: "k2", severity: "info", title: "T2", detail: null }) === 2);
}
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
