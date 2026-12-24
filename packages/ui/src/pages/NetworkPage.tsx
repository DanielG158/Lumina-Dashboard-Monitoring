import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { api, type InstanceUpdate, type SpeedResult, type UptimeRow } from "../api";
import { RANGE_NAME, RANGE_S, Spark, fmt, useMetrics, type Range } from "../components/charts";
import { TimePlot, useWidth, type Point } from "../components/plot";
import { clamp, barClass } from "../components/CardShell";
import { ChecksEditor } from "../components/ChecksEditor";
import { UnitToggle, useSpeedUnit } from "../components/UnitToggle";
import { bitrate, mbps } from "../format";
import { useLumina } from "../context";
import { ago } from "../summaries";

interface Check { name: string; kind: string; target: string; ok: boolean; ms: number | null; lossPct: number; recentLossPct?: number; window?: { minutes: number; checks: number; failed: number; lossPct: number } | null; error: string | null }
interface NetData {
  targets: Check[]; speed: { at: number; downMbps: number | null; upMbps: number | null; latencyMs: number | null; error: string | null } | null;
  speedRunning: boolean; speedEnabled: boolean; warn: { latencyMs: number; lossPct: number; minDownMbps: number | null };
  summary: { up: number; down: number; avgMs: number | null; avgLossPct: number };
}
interface Iface { index: number; name: string; up: boolean; speedMbps: number | null; inBps: number | null; outBps: number | null; watched: boolean; utilPct: number | null }
interface SnmpData { sysName: string | null; interfaces: Iface[] }
const err = (e: unknown) => (e instanceof Error ? e.message : String(e));
const metricName = (n: string) => n.replace(/[,\s]+/g, " ").trim();
const PERIODS: [string, string, number][] = [["24h", "24 hours", 86400], ["7d", "7 days", 7 * 86400], ["30d", "30 days", 30 * 86400], ["all", "Everything", 0]];

export function NetworkPage() {
  const L = useLumina();
  useSpeedUnit();
  const nets = L.instances.filter((i) => i.moduleId === "netcheck" && i.data);
  const snmps = L.instances.filter((i) => i.moduleId === "snmp" && i.data);
  const allNets = L.instances.filter((i) => i.moduleId === "netcheck");

  const checks = nets.flatMap((i) => (i.data as NetData).targets);
  const up = checks.filter((c) => c.ok).length;
  const times = checks.filter((c) => c.ok && c.ms !== null).map((c) => c.ms as number);
  const loss = checks.length ? checks.reduce((a, c) => a + c.lossPct, 0) / checks.length : 0;
  const latest = nets.map((i) => (i.data as NetData).speed).filter(Boolean).sort((a, b) => (b!.at - a!.at))[0] ?? null;
  const links = snmps.flatMap((i) => (i.data as SnmpData).interfaces);
  const watched = links.some((l) => l.watched) ? links.filter((l) => l.watched) : links.filter((l) => l.up);
  const sum = (list: Iface[], k: "inBps" | "outBps") => list.reduce((a, l) => a + (l[k] ?? 0), 0);
  // the speed test gets a whole panel only when it is used; otherwise one line says that it exists
  const speedy = allNets.filter((i) => (i.data as NetData | null)?.speedEnabled || (i.data as NetData | null)?.speed);

  return (
    <div className="stack">
      <div className="page-title"><h1>Network</h1><span className="grow" /><UnitToggle /></div>

      {allNets.length === 0 && snmps.length === 0 ? (
        <section className="panel">
          <div className="empty">
            Nothing is monitoring the network yet. Add <b>Network checks</b> (ping, ports, DNS, web, and an internet speed test) or <b>Router / switch (SNMP)</b> under Devices.
            {L.can.admin && <div style={{ marginTop: 10 }}><button className="btn primary" onClick={() => L.startAdding()}>Add one now</button></div>}
          </div>
        </section>
      ) : (
        <>
          <div className="grid figures">
            {checks.length > 0 && <div className="stat"><div className="label">Checks up</div><div className="value">{up}/{checks.length}</div></div>}
            {times.length > 0 && <div className="stat"><div className="label">Average latency</div><div className="value">{Math.round((times.reduce((a, b) => a + b, 0) / times.length) * 10) / 10}<span className="sub"> ms</span></div></div>}
            {checks.length > 0 && <div className="stat"><div className="label">Average packet loss</div><div className="value">{Math.round(loss * 10) / 10}<span className="sub"> %</span></div></div>}
            {latest && <div className="stat"><div className="label">Last speed test</div><div className="value" style={{ fontSize: 18 }}>{mbps(latest.downMbps)} ↓</div><div className="sub">{mbps(latest.upMbps)} ↑ · {ago(latest.at)}</div></div>}
            {snmps.length > 0 && <div className="stat"><div className="label">Links up</div><div className="value">{links.filter((l) => l.up).length}/{links.length}</div></div>}
            {snmps.length > 0 && <div className="stat"><div className="label">Traffic now</div><div className="value" style={{ fontSize: 18 }}>{bitrate(sum(watched, "inBps"))} ↓</div><div className="sub">{bitrate(sum(watched, "outBps"))} ↑ on {links.some((l) => l.watched) ? "the watched links" : "all links"}</div></div>}
          </div>

          {nets.length > 0 && <AnsweredPanel nets={nets} />}
          {L.can.admin && allNets.length > 0 && <ChecksPanel instances={allNets} />}
          {snmps.length > 0 && <TrafficPanel snmps={snmps} />}
          {snmps.length > 0 && <LinksPanel snmps={snmps} />}
          {allNets.length > 0 && (speedy.length > 0 || L.can.admin) && <SpeedPanel instances={allNets} off={speedy.length === 0} />}
          {allNets.length === 0 && L.can.admin && <div className="hint">Want to know when the internet, a website or a port stops answering? <button className="btn sm" onClick={() => L.startAdding()}>Add network checks</button></div>}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The list of checks, as a form

function ChecksPanel({ instances }: { instances: InstanceUpdate[] }) {
  const L = useLumina();
  const [id, setId] = useState(instances[0].instanceId);
  const inst = instances.find((i) => i.instanceId === id) ?? instances[0];
  const live = (inst.data as NetData | null)?.targets;
  const [cfg, setCfg] = useState<Record<string, unknown> | null>(null);
  const [poll, setPoll] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [opts, setOpts] = useState({ packets: "4", latency: "150", loss: "20", every: "30" });
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [version, setVersion] = useState(0);

  const load = useCallback(() => {
    api.getConfig(id).then(({ config, pollIntervalSec }) => {
      setCfg(config); setPoll(pollIntervalSec); setText(String(config.targets ?? ""));
      setOpts({ packets: String(config.packets ?? 4), latency: String(config.warnLatencyMs ?? 150), loss: String(config.warnLossPct ?? 20), every: String(pollIntervalSec ?? Math.round(inst.intervalMs / 1000)) });
      setVersion((v) => v + 1);
    }).catch((e) => L.notify(err(e), true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => { if (open) load(); }, [open, load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!cfg) return;
    setSaving(true);
    try {
      await api.updateInstance(id, { ...cfg, targets: text, packets: Number(opts.packets), warnLatencyMs: Number(opts.latency), warnLossPct: Number(opts.loss) }, Number(opts.every) || poll);
      L.notify("Checks saved");
      await L.reloadInstances();
      setOpen(false);
    } catch (x) { L.notify(err(x), true); } finally { setSaving(false); }
  }
  const num = (k: keyof typeof opts) => (e: React.ChangeEvent<HTMLInputElement>) => setOpts({ ...opts, [k]: e.target.value });
  const unchanged = cfg !== null && text === String(cfg.targets ?? "") && opts.packets === String(cfg.packets ?? 4) && opts.latency === String(cfg.warnLatencyMs ?? 150) && opts.loss === String(cfg.warnLossPct ?? 20) && opts.every === String(poll ?? Math.round(inst.intervalMs / 1000));

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>What is checked</h2>
        <span className="meta">
          {instances.length > 1 && <select className="field" style={{ marginRight: 8 }} value={id} onChange={(e) => { setId(e.target.value); setCfg(null); }} aria-label="Instance">{instances.map((i) => <option key={i.instanceId}>{i.instanceId}</option>)}</select>}
          <button className="btn sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? "Close" : "Edit checks"}</button>
        </span>
      </div>
      {!open && <div className="sub">{(live ?? []).length ? `${(live ?? []).length} checks: ${(live ?? []).map((t) => t.name).join(", ")}` : "No checks yet."} Press <b>Edit checks</b> to add, change or remove them.</div>}
      {open && !cfg && <div className="empty">Loading…</div>}
      {open && cfg && (
        <form data-unsaved="the network check" className="stack" onSubmit={save}>
          <ChecksEditor key={`${id}:${version}`} value={text} live={live} onChange={(t, errs) => { setText(t); setErrors(errs); }} />
          <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
            <label className="stack" style={{ gap: 4 }}><span>Check every (seconds)</span><input className="field" type="number" min={10} max={3600} style={{ width: 110 }} value={opts.every} onChange={num("every")} /></label>
            <label className="stack" style={{ gap: 4 }}><span>Pings per check</span><input className="field" type="number" min={1} max={10} style={{ width: 100 }} value={opts.packets} onChange={num("packets")} /></label>
            <label className="stack" style={{ gap: 4 }}><span>Warn when slower than (ms)</span><input className="field" type="number" min={1} style={{ width: 140 }} value={opts.latency} onChange={num("latency")} /></label>
            <label className="stack" style={{ gap: 4 }}><span>Warn when packet loss is at least (%)</span><input className="field" type="number" min={1} max={100} style={{ width: 160 }} value={opts.loss} onChange={num("loss")} /></label>
          </div>
          <div className="hint">Pings give latency and packet loss. If a network drops pings on purpose, use a TCP port check instead. A check that stops answering raises a critical alert.</div>
          {errors.length > 0 && <div className="error">Fix the checks marked in red before saving.</div>}
          <div className="row"><button className="btn primary" disabled={saving || errors.length > 0 || unchanged || !text.trim()}>{saving ? "Saving…" : "Save checks"}</button><button type="button" className="btn" onClick={() => load()}>Discard changes</button></div>
        </form>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Internet speed

function SpeedPanel({ instances, off }: { instances: InstanceUpdate[]; off: boolean }) {
  const L = useLumina();
  useSpeedUnit();
  const [id, setId] = useState(instances[0].instanceId);
  const inst = instances.find((i) => i.instanceId === id) ?? instances[0];
  const d = inst.data as NetData | null;
  const [period, setPeriod] = useState("7d");
  const [rows, setRows] = useState<SpeedResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(15);

  const load = useCallback(() => {
    const secs = PERIODS.find((p) => p[0] === period)?.[2] ?? 0;
    return api.speedTests({ instance: inst.instanceId, since: secs ? Math.floor(Date.now() / 1000) - secs : undefined, limit: 1000 }).then(setRows).catch((e) => L.notify(err(e), true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inst.instanceId, period]);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 60_000); return () => clearInterval(t); }, [load]);
  useEffect(() => { void load(); // a new result arrived
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d?.speed?.at]);

  async function run() {
    setBusy(true);
    try {
      await api.action(inst.instanceId, "speedtest", {});
      await api.refresh(inst.instanceId).catch(() => undefined);
      await load();
      L.notify("Speed test finished");
    } catch (e) { L.notify(err(e), true); } finally { setBusy(false); }
  }

  if (off && rows.length === 0) {
    return (
      <section className="panel">
        <div className="panel-head"><h2>Internet speed</h2><span className="meta">switched off</span></div>
        <div className="sub">Lumina can measure the internet connection every few hours and warn when it gets slow. It is off, because each test uses the connection and tells the test server your address.</div>
        {L.can.admin && <SpeedSettings id={inst.instanceId} />}
      </section>
    );
  }

  const ok = rows.filter((r) => r.downMbps !== null);
  const avg = (f: (r: SpeedResult) => number | null) => { const v = ok.map(f).filter((x): x is number => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const best = ok.length ? Math.max(...ok.map((r) => r.downMbps as number)) : null;
  const worst = ok.length ? Math.min(...ok.map((r) => r.downMbps as number)) : null;

  function exportCsv() {
    const lines = ["time,download_mbit_s,upload_mbit_s,response_ms,error", ...rows.map((r) => [new Date(r.ts * 1000).toISOString(), r.downMbps ?? "", r.upMbps ?? "", r.latencyMs ?? "", JSON.stringify(r.error ?? "")].join(","))];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" })); a.download = `lumina-speedtests-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Internet speed</h2>
        <span className="meta">
          {instances.length > 1 && <select className="field" style={{ marginRight: 8 }} value={inst.instanceId} onChange={(e) => setId(e.target.value)} aria-label="Instance">{instances.map((i) => <option key={i.instanceId}>{i.instanceId}</option>)}</select>}
          {d?.speedRunning ? "testing now…" : d?.speedEnabled ? (d.speed ? `last test ${ago(d.speed.at)}` : "first test soon") : "switched off"}
        </span>
      </div>

      <div className="grid figures">
        <div className="stat"><div className="label">Download</div><div className="value" style={{ fontSize: 24 }}>{mbps(d?.speed?.downMbps)}</div><div className="sub">{ok.length ? `average ${mbps(avg((r) => r.downMbps))}` : ""}</div></div>
        <div className="stat"><div className="label">Upload</div><div className="value" style={{ fontSize: 24 }}>{mbps(d?.speed?.upMbps)}</div><div className="sub">{ok.length ? `average ${mbps(avg((r) => r.upMbps))}` : ""}</div></div>
        <div className="stat"><div className="label">Response</div><div className="value" style={{ fontSize: 24 }}>{d?.speed?.latencyMs ?? "—"}<span className="sub"> ms</span></div><div className="sub">to the test server</div></div>
        <div className="stat"><div className="label">Best / worst download</div><div className="value" style={{ fontSize: 18 }}>{mbps(best)}</div><div className="sub">worst {mbps(worst)} · {ok.length} test{ok.length === 1 ? "" : "s"}</div></div>
      </div>
      {d?.speed?.error && <div className="error">{d.speed.error}</div>}

      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8, margin: "10px 0" }}>
        <div className="seg" role="group" aria-label="Period">{PERIODS.map(([k, label]) => <button key={k} className={k === period ? "on" : ""} onClick={() => setPeriod(k)}>{label}</button>)}</div>
        <div className="row" style={{ gap: 8 }}>
          {L.can.operate && <button className="btn primary" disabled={busy || !d?.speedEnabled || d?.speedRunning} title={d?.speedEnabled ? "Download and upload test data now" : "Switch speed tests on first (settings below)"} onClick={() => void run()}>{busy || d?.speedRunning ? "Testing…" : "Run speed test now"}</button>}
          <button className="btn" disabled={rows.length === 0} onClick={exportCsv}>Export CSV</button>
        </div>
      </div>

      <SpeedChart rows={rows} />

      {rows.length > 0 && (
        <div className="table-wrap" style={{ marginTop: 10 }}>
          <table>
            <thead><tr><th>When</th><th className="num">Download</th><th className="num">Upload</th><th className="num">Response</th><th>Result</th></tr></thead>
            <tbody>
              {rows.slice(0, shown).map((r) => (
                <tr key={r.id}>
                  <td>{new Date(r.ts * 1000).toLocaleString([], { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</td>
                  <td className="num">{mbps(r.downMbps)}</td><td className="num">{mbps(r.upMbps)}</td><td className="num">{r.latencyMs ?? "—"} ms</td>
                  <td className="sub">{r.error ?? (d?.warn.minDownMbps && r.downMbps !== null && r.downMbps < d.warn.minDownMbps ? "below your limit" : "ok")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > shown && <div style={{ marginTop: 8 }}><button className="btn sm" onClick={() => setShown((n) => n + 30)}>Show more</button></div>}
        </div>
      )}
      {rows.length === 0 && <div className="hint" style={{ marginTop: 8 }}>No results in this period yet. Results are kept for two years.</div>}

      {L.can.admin && <SpeedSettings id={inst.instanceId} />}
    </section>
  );
}

function SpeedChart({ rows }: { rows: SpeedResult[] }) {
  useSpeedUnit();
  const pts = useMemo(() => [...rows].filter((r) => r.downMbps !== null || r.upMbps !== null).sort((a, b) => a.ts - b.ts), [rows]);
  const line = (k: "downMbps" | "upMbps") => pts.filter((p) => p[k] !== null).map((p): Point => [p.ts, p[k] as number, p[k] as number, p[k] as number]);
  if (pts.length === 0) return <div className="empty" style={{ padding: "24px 0" }}>The chart appears after the first speed test.</div>;
  // tests run hours apart: only a much longer pause than usual is a gap
  const gaps = pts.slice(1).map((p, i) => p.ts - pts[i].ts).sort((a, b) => a - b);
  return <TimePlot lines={[{ id: "down", label: "Download", points: line("downMbps") }, { id: "up", label: "Upload", points: line("upMbps"), tone: "second" }]} format={mbps} step={Math.max(3600, gaps[Math.floor(gaps.length / 2)] ?? 0)}
    {...(pts.length === 1 ? { from: pts[0].ts - 3600, to: pts[0].ts + 3600 } : {})} label="Internet speed over time" />;
}

function SpeedSettings({ id }: { id: string }) {
  const L = useLumina();
  const [cfg, setCfg] = useState<Record<string, unknown> | null>(null);
  const [poll, setPoll] = useState<number | null>(null);
  const [f, setF] = useState({ on: false, hours: "6", mb: "25", min: "", down: "", up: "" });
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    api.getConfig(id).then(({ config, pollIntervalSec }) => {
      if (!alive) return;
      setCfg(config); setPoll(pollIntervalSec);
      setF({ on: Boolean(config.speedTest), hours: String(config.speedTestEveryHours ?? 6), mb: String(config.speedTestMB ?? 25), min: config.minDownMbps != null ? String(config.minDownMbps) : "", down: String(config.speedTestDownloadUrl ?? "https://speed.cloudflare.com/__down"), up: String(config.speedTestUploadUrl ?? "https://speed.cloudflare.com/__up") });
    }).catch((e) => L.notify(err(e), true));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  if (!cfg) return null;

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const next: Record<string, unknown> = { ...cfg, speedTest: f.on, speedTestEveryHours: Number(f.hours), speedTestMB: Number(f.mb), speedTestDownloadUrl: f.down.trim(), speedTestUploadUrl: f.up.trim() };
      if (f.min.trim() === "") delete next.minDownMbps; else next.minDownMbps = Number(f.min);
      await api.updateInstance(id, next, poll);
      L.notify("Speed test settings saved");
      await L.reloadInstances();
    } catch (x) { L.notify(err(x), true); } finally { setSaving(false); }
  }
  const num = (k: "hours" | "mb" | "min") => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <div style={{ marginTop: 14 }}>
      <button className="btn sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? "Hide speed test settings" : "Speed test settings"}</button>
      {open && (
        <form data-unsaved="speed test settings" className="subpanel stack" onSubmit={save} style={{ marginTop: 8 }}>
          <label className="check"><span><input type="checkbox" checked={f.on} onChange={(e) => setF({ ...f, on: e.target.checked })} /> Run internet speed tests automatically</span></label>
          <div className="hint">Each test downloads and uploads test data, which uses your internet connection and tells the test server your address. Nothing runs unless this is ticked.</div>
          <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
            <label className="stack" style={{ gap: 4 }}><span>Every (hours)</span><input className="field" type="number" min={1} max={168} style={{ width: 100 }} value={f.hours} onChange={num("hours")} /></label>
            <label className="stack" style={{ gap: 4 }}><span>Test size (MB)</span><input className="field" type="number" min={1} max={200} style={{ width: 100 }} value={f.mb} onChange={num("mb")} /></label>
            <label className="stack" style={{ gap: 4 }}><span>Warn below (Mbit/s)</span><input className="field" type="number" min={0} style={{ width: 130 }} value={f.min} placeholder="no limit" onChange={num("min")} /></label>
          </div>
          <div className="hint">About {Math.round((Number(f.mb) * 1.4 * (24 / Math.max(1, Number(f.hours)))) || 0)} MB of data per day at these settings. A faster connection can use a larger test for a more accurate figure.</div>
          <label className="stack" style={{ gap: 4 }}><span>Download test address</span><input className="field" value={f.down} onChange={(e) => setF({ ...f, down: e.target.value })} /></label>
          <label className="stack" style={{ gap: 4 }}><span>Upload test address</span><input className="field" value={f.up} onChange={(e) => setF({ ...f, up: e.target.value })} /></label>
          <div><button className="btn primary" disabled={saving}>{saving ? "Saving…" : "Save"}</button></div>
        </form>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------

const RANGE_CHOICE: Range[] = ["1h", "24h", "7d", "30d", "1y"];
function RangePick({ value, onPick, ranges = RANGE_CHOICE }: { value: Range; onPick: (r: Range) => void; ranges?: Range[] }) {
  return <div className="seg" role="group" aria-label="Period">{ranges.map((r) => <button key={r} className={r === value ? "on" : ""} onClick={() => onPick(r)}>{RANGE_NAME[r]}</button>)}</div>;
}
/** 100%, 99.98%, 81.3%: enough digits to see that something was missed, and never "100%" when something was. */
const pctText = (v: number) => (v >= 100 ? "100%" : v >= 99.995 ? "99.99%" : v >= 99 ? `${v.toFixed(2)}%` : `${v.toFixed(1)}%`);
const outText = (pct: number, seconds: number) => { const s = ((100 - pct) / 100) * seconds; return s < 60 ? null : s < 5400 ? `${Math.round(s / 60)} min` : s < 172_800 ? `${Math.round(s / 3600)} h` : `${(s / 86_400).toFixed(1)} days`; };

/**
 * One check over time as a row of ticks: short and grey when everything was answered, taller and amber when some of it was not, full
 * height and red when most of it was not. The height says the same as the colour.
 */
function Strip({ points, range, label }: { points: Point[]; range: Range; label: string }) {
  const [box, W] = useWidth<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);
  // the read-out is placed on the screen, not in the table: a table that scrolls sideways would cut it off
  const [spot, setSpot] = useState({ x: 0, y: 0 });
  const { seconds, step } = RANGE_S[range];
  const H = 26, n = Math.round(seconds / step);
  const end = Math.floor(Date.now() / 1000 / step) * step;
  const by = new Map(points.map((p) => [p[0], p[1]]));
  // two cells share a tick when there is not even three pixels for each
  const join = Math.max(1, Math.ceil((n * 3) / Math.max(1, W)));
  const cells = Array.from({ length: Math.floor(n / join) }, (_, i) => {
    const t = end - (Math.floor(n / join) * join - 1 - i * join) * step;
    const v = Array.from({ length: join }, (_, k) => by.get(t + k * step)).filter((x): x is number => x !== undefined);
    return { t, loss: v.length ? v.reduce((a, b) => a + b, 0) / v.length : null };
  });
  const cw = W / Math.max(1, cells.length);
  const h = at !== null ? cells[at] : null;
  const time = (t: number) => new Date(t * 1000).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return (
    <div ref={box} className="strip" onPointerLeave={() => setAt(null)} onPointerMove={(e) => {
      const r = e.currentTarget.getBoundingClientRect(), i = Math.min(cells.length - 1, Math.max(0, Math.floor((e.clientX - r.left) / cw)));
      setAt(i); setSpot({ x: Math.min(r.left + i * cw - 60, window.innerWidth - 230), y: r.bottom + 6 });
    }}>
      {W > 0 && (
        <svg width={W} height={H} role="img" aria-label={label}>
          {cells.map((c, i) => {
            const tall = c.loss === null ? 0.1 : 0.32 + 0.68 * Math.min(1, c.loss / 50);
            const hh = Math.max(2, Math.round(H * tall));
            return <rect key={c.t} x={i * cw} y={H - hh} width={Math.max(1, cw - (cw >= 3 ? 1 : 0))} height={hh} className={c.loss === null ? "none" : c.loss < 2 ? "ok" : c.loss < 50 ? "part" : "gone"} />;
          })}
          {h && <rect x={(at as number) * cw - 0.5} y={0} width={Math.max(2, cw)} height={H} className="pick" />}
        </svg>
      )}
      {h && <div className="tip" style={{ position: "fixed", left: Math.max(8, spot.x), top: spot.y }}><b>{h.loss === null ? "not checked" : h.loss < 0.05 ? "everything answered" : `${pctText(100 - h.loss)} answered`}</b><div className="sub">{time(h.t)}</div></div>}
    </div>
  );
}

function AnsweredPanel({ nets }: { nets: InstanceUpdate[] }) {
  const [range, setRange] = useState<Range>("7d");
  const [month, setMonth] = useState<UptimeRow[]>([]);
  useEffect(() => { let alive = true; api.uptime(30).then((r) => alive && setMonth(r.checks)).catch(() => undefined); return () => { alive = false; }; }, []);
  return (
    <section className="panel">
      <div className="panel-head"><h2>Checks</h2><span className="meta"><RangePick value={range} onPick={setRange} ranges={["24h", "7d", "30d"]} /></span></div>
      {nets.map((i) => <CheckTable key={i.instanceId} inst={i} range={range} month={month.filter((m) => m.instanceId === i.instanceId)} named={nets.length > 1} />)}
      <div className="strip-legend sub"><span><i className="ok" />answered</span><span><i className="part" />some lost</span><span><i className="gone" />mostly lost</span><span><i className="none" />not checked</span></div>
    </section>
  );
}

function CheckTable({ inst, range, month, named }: { inst: InstanceUpdate; range: Range; month: UptimeRow[]; named: boolean }) {
  const L = useLumina();
  const d = inst.data as NetData;
  const [open, setOpen] = useState<string | null>(null);
  const { series, ready } = useMetrics(inst.instanceId, d.targets.map((t) => `loss:${metricName(t.name)}`), range);
  return (
    <div className="table-wrap">
      {named && <div className="sub" style={{ margin: "6px 0" }}>{inst.instanceId}</div>}
      <table className="checks stacked">
        <thead><tr><th></th><th>Check</th><th className="num">Now</th><th className="c-strip">Last {RANGE_NAME[range]}</th><th className="num">Answered</th><th className="num">30 days</th></tr></thead>
        <tbody>
          {d.targets.map((t) => {
            const n = metricName(t.name), pts = series[`loss:${n}`] ?? [];
            const pct = pts.length ? 100 - pts.reduce((a, p) => a + p[1], 0) / pts.length : null;
            const out = pct === null || t.kind === "ping" ? null : outText(pct, pts.length * RANGE_S[range].step);
            const m = month.find((x) => x.name === n);
            const lossy = (t.window ? t.window.lossPct : 0) >= d.warn.lossPct || (t.ms ?? 0) >= d.warn.latencyMs;
            return [
              <tr key={t.name} className={open === t.name ? "is-open" : undefined}>
                <td><span className={`dot ${t.ok ? (lossy ? "degraded" : "connected") : "disconnected"}`} title={t.error ?? undefined} /></td>
                <td><button className="guest-name" aria-expanded={open === t.name} onClick={() => setOpen(open === t.name ? null : t.name)}>{t.name}</button> <span className="tag">{t.kind}</span>{L.can.operate && <div className="sub">{t.target}</div>}</td>
                <td className="num" data-label="Now">{t.ok ? `${t.ms ?? "—"} ms` : <span className="bad-text" title={t.error ?? undefined}>{t.error ?? "no answer"}</span>}</td>
                <td className={ready ? "c-strip" : "c-strip dim"}><Strip points={pts} range={range} label={`${t.name}: ${pct === null ? "no history yet" : `${pctText(pct)} answered in the last ${RANGE_NAME[range]}`}`} /></td>
                <td className="num" data-label="Answered">{pct === null ? "—" : pctText(pct)}{out && <div className="sub">{out} without</div>}</td>
                <td className="num" data-label="30 days">{m ? pctText(m.pct) : "—"}{m && m.days.length < 30 && <div className="sub">since {new Date(`${m.days[0].day}T12:00:00`).toLocaleDateString([], { day: "numeric", month: "short" })}</div>}</td>
              </tr>,
              open === t.name && <tr key={`${t.name}-more`} className="guest-more"><td colSpan={6}><Latency id={inst.instanceId} name={n} range={range} limit={d.warn.latencyMs} /></td></tr>,
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

function Latency({ id, name, range, limit }: { id: string; name: string; range: Range; limit: number }) {
  const key = `rtt:${name}`;
  const { series, ready } = useMetrics(id, [key], range);
  const pts = series[key] ?? [];
  const now = Math.floor(Date.now() / 1000);
  const near = pts.some((p) => p[3] > limit * 0.5);
  return <TimePlot lines={[{ id: "rtt", label: "Latency", points: pts }]} format={(v) => fmt(v, " ms")} step={RANGE_S[range].step} height={170} dim={!ready} from={pts.length ? Math.max(pts[0][0], now - RANGE_S[range].seconds) : undefined} to={now}
    limit={near ? { value: limit, label: `slow from ${limit} ms` } : null} label={`Latency of ${name}, last ${RANGE_NAME[range]}`} />;
}

const bytesText = (b: number) => (b >= 1e12 ? `${(b / 1e12).toFixed(2)} TB` : b >= 1e9 ? `${(b / 1e9).toFixed(b >= 1e11 ? 0 : 1)} GB` : `${Math.round(b / 1e6)} MB`);

/** What goes through a link over time, and how much that was altogether. */
function TrafficPanel({ snmps }: { snmps: InstanceUpdate[] }) {
  useSpeedUnit();
  const [id, setId] = useState(snmps[0].instanceId);
  const [link, setLink] = useState("");
  const [range, setRange] = useState<Range>("24h");
  const inst = snmps.find((i) => i.instanceId === id) ?? snmps[0];
  const d = inst.data as SnmpData;
  const ifs = d.interfaces.filter((l) => l.up);
  const picks = [...ifs.filter((l) => l.watched), ...ifs.filter((l) => !l.watched)].slice(0, 16);
  const all = ifs.some((l) => l.watched) ? "All watched links" : "All links";
  // the link to the internet is what most people come to look at
  const wan = picks.find((l) => /wan|pppoe|internet/i.test(l.name));
  const chosen = link && (link === "*" || picks.some((l) => l.name === link)) ? link : wan ? wan.name : "*";
  const keys = chosen === "*" ? ["traffic:in", "traffic:out"] : [`if:${metricName(chosen)}:in`, `if:${metricName(chosen)}:out`];
  const { series, ready } = useMetrics(inst.instanceId, keys, range);
  // the frame of the last choice stays while the next one loads
  const got = keys.every((k) => series[k]) ? keys : Object.keys(series).length === 2 ? Object.keys(series) : keys;
  const inn = series[got[0]] ?? [], out = series[got[1]] ?? [];
  const { step, seconds } = RANGE_S[range];
  const moved = (pts: Point[]) => bytesText(pts.reduce((a, p) => a + (p[1] * step) / 8, 0));
  const peak = (pts: Point[]) => bitrate(Math.max(0, ...pts.map((p) => p[3])));
  const now = Math.floor(Date.now() / 1000);
  return (
    <section className="panel">
      <div className="panel-head"><h2>Traffic</h2>{inn.length > 1 && <span className="meta">{moved(inn)} in, {moved(out)} out in {RANGE_NAME[range]} · {step > 60 ? <span title={`The lines show the average of every ${Math.round(step / 60)} minutes. For a moment there was more than that.`}>for a moment up to {peak(inn)} and {peak(out)}</span> : <>at most {peak(inn)} and {peak(out)}</>}</span>}</div>
      <div className="row" style={{ marginBottom: 10 }}>
        <RangePick value={range} onPick={setRange} />
        {snmps.length > 1 && <select className="field" value={inst.instanceId} aria-label="Device" onChange={(e) => { setId(e.target.value); setLink(""); }}>{snmps.map((i) => <option key={i.instanceId} value={i.instanceId}>{i.instanceId}</option>)}</select>}
        <select className="field" value={chosen} aria-label="Link" onChange={(e) => setLink(e.target.value)}><option value="*">{all}</option>{picks.map((l) => <option key={l.index} value={l.name}>{l.name}</option>)}</select>
      </div>
      <TimePlot lines={[{ id: "in", label: "In", points: inn }, { id: "out", label: "Out", points: out, tone: "second" }]} format={bitrate} step={step} dim={!ready} from={inn.length && inn[0][0] - (now - seconds) > seconds * 0.5 ? undefined : now - seconds} to={now} label={`Traffic of ${chosen === "*" ? all.toLowerCase() : chosen} on ${inst.instanceId}, last ${RANGE_NAME[range]}`} />
    </section>
  );
}

function LinksPanel({ snmps }: { snmps: InstanceUpdate[] }) {
  useSpeedUnit();
  return (
    <section className="panel">
      <div className="panel-head"><h2>Links</h2><span className="meta">from SNMP</span></div>
      {snmps.map((i) => {
        const d = i.data as SnmpData;
        return (
          <div key={i.instanceId} className="table-wrap">
            <div className="sub" style={{ margin: "6px 0" }}>{d.sysName ?? i.instanceId}</div>
            <table className="links">
              <colgroup><col className="c-mark" /><col className="c-name" /><col className="c-num" /><col className="c-num" /><col className="c-num" /><col /></colgroup>
              <thead><tr><th></th><th>Interface</th><th className="num">Speed</th><th className="num">In</th><th className="num">Out</th><th>Load</th></tr></thead>
              <tbody>
                {d.interfaces.map((l) => (
                  <tr key={l.index}>
                    <td><span className={`dot ${l.up ? "connected" : l.watched ? "disconnected" : "pending"}`} /></td>
                    <td>{l.name}{l.watched && <span className="tag" style={{ marginLeft: 6 }}>watched</span>}</td>
                    <td className="num">{l.speedMbps ? mbps(l.speedMbps) : "—"}</td>
                    <td className="num">{bitrate(l.inBps)}</td><td className="num">{bitrate(l.outBps)}</td>
                    <td style={{ minWidth: 120 }}>{l.up && l.utilPct !== null ? <div className="bar"><i className={barClass(l.utilPct / 100)} style={{ width: clamp(l.utilPct) }} /></div> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </section>
  );
}
