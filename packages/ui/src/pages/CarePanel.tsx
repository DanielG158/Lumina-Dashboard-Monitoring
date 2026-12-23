import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type Care, type Release } from "../api";
import { waitForServer } from "../components/AuthDialogs";
import { ask } from "../components/Dialog";
import { useLumina } from "../context";
import { dateTime, duration } from "../format";
import { ago } from "../summaries";

const err = (e: unknown) => (e instanceof Error ? e.message : String(e));
const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e8 ? `${Math.round(n / 1e6)} MB` : `${(n / 1e6).toFixed(1)} MB`);
const ms = (n: number | null) => (n === null ? "—" : n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(1)} s`);

function useCare() {
  const { notify } = useLumina();
  const [care, setCare] = useState<Care | null>(null);
  const load = useCallback(() => api.care().then(setCare).catch((e) => notify(err(e), true)), [notify]);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 60_000); return () => clearInterval(t); }, [load]);
  return { care, load };
}

/** "**Title**" and "- item" lines of the changelog, nothing else. */
function News({ list }: { list: Release[] }) {
  const words = (l: string) => l.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/).map((x, i) => (x.startsWith("**") ? <b key={i}>{x.slice(2, -2)}</b> : x.startsWith("*") && x.length > 2 ? <i key={i}>{x.slice(1, -1)}</i> : x.startsWith("`") ? <code key={i}>{x.slice(1, -1)}</code> : x));
  return (
    <div className="news">
      {list.map((r) => (
        <div key={r.version}>
          <h4>{r.version}{r.date && <span className="sub"> {r.date}</span>}</h4>
          {r.lines.map((l, i) => (l.startsWith("- ") ? <p key={i} className="item">{words(l.slice(2))}</p> : <p key={i}>{words(l)}</p>))}
        </div>
      ))}
    </div>
  );
}

/** How Lumina itself is doing, who notices when it is not, and whether there is a newer version. */
export function CarePanel() {
  const { notify } = useLumina();
  const { care, load } = useCare();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  if (!care) return <div className="empty">Loading…</div>;
  const c = care;
  const save = async (b: Parameters<typeof api.saveCare>[0], done: string) => {
    setBusy(true);
    try { const r = await api.saveCare(b); const failed = b.heartbeat ? r.heartbeat.error : b.updateCheck ? r.update.error : null; notify(failed ? `Saved, but it did not work: ${failed}` : done, !!failed); } catch (x) { notify(err(x), true); }
    setBusy(false);
    await load();
  };
  const beat = (e: FormEvent) => { e.preventDefault(); void save({ heartbeat: url.trim() }, "It works: the first sign of life was accepted").then(() => setUrl("")); };
  const slow = [...c.devices].sort((a, b) => (b.usualMs ?? 0) - (a.usualMs ?? 0));

  return (
    <div className="stack" style={{ maxWidth: 760, gap: 26 }}>
      <div className="stack">
        <h3 style={{ margin: 0 }}>How it is doing</h3>
        <div className="kv">
          <span className="sub">Version</span><span>{c.version}</span>
          <span className="sub">Running for</span><span>{duration((Date.now() - c.startedAt) / 1000)}</span>
          <span className="sub">Memory</span><span>{size(c.memoryBytes)}</span>
          <span className="sub">Processor</span><span>{c.cpuPct < 0.1 ? "less than 0.1" : c.cpuPct.toFixed(1)}% of one core{c.lagMs > 200 ? `, and it was held up for ${ms(c.lagMs)}` : ""}</span>
          <span className="sub">Database</span><span>{size(c.dbBytes)}</span>
          {c.disk && <><span className="sub">Its disk</span><span className={c.disk.free / c.disk.total < 0.1 && c.disk.free < 1.5e9 ? "bad" : undefined}>{size(c.disk.free)} of {size(c.disk.total)} free</span></>}
          {c.waiting > 0 && <><span className="sub">Messages waiting</span><span>{c.waiting}, to be sent when their channel can be reached</span></>}
        </div>
      </div>

      <div className="stack">
        <h3 style={{ margin: 0 }}>Checks</h3>
        <div className="hint">How long each device takes to answer. One that needs more time than its interval is asked less often than you set.</div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Device</th><th className="num">Asked every</th><th className="num">Last check</th><th className="num">Usually</th><th className="num">Readings kept</th></tr></thead>
            <tbody>{slow.map((d) => <tr key={d.instanceId}><td>{d.instanceId}{!d.up && <span className="tag" style={{ marginLeft: 6 }}>no answer</span>}</td><td className="num">{ms(d.intervalMs)}</td><td className="num">{ms(d.tookMs)}</td><td className={`num ${(d.usualMs ?? 0) > d.intervalMs ? "warn" : ""}`}>{ms(d.usualMs)}</td><td className="num">{d.readings}</td></tr>)}</tbody>
          </table>
        </div>
      </div>

      <div className="stack">
        <h3 style={{ margin: 0 }}>Sign of life</h3>
        <div className="hint">When the machine Lumina runs on is off, Lumina cannot tell you. Give it an address to call every minute, and the service behind it tells you when the calls stop: a <b>push monitor</b> of Uptime Kuma (best on another machine), or a free check at healthchecks.io. Give it a limit of about 5 minutes, so that a restart of Lumina does not set it off.</div>
        {c.heartbeat.host ? (
          <div className="subpanel row" style={{ marginTop: 0 }}>
            <span className={`dot ${c.heartbeat.error ? "down" : c.heartbeat.at ? "up" : "unknown"}`} />
            <div style={{ flex: 1, minWidth: 180 }}><b>{c.heartbeat.host}</b><div className="sub">{c.heartbeat.at ? `last call ${ago(c.heartbeat.at)}` : "first call within a minute"}</div>{c.heartbeat.error && <div className="error">It was not accepted: {c.heartbeat.error}</div>}</div>
            <button className="btn sm" disabled={busy} onClick={() => void save({ heartbeat: null }, "Lumina no longer calls it")}>Switch off</button>
          </div>
        ) : (
          <form className="row" onSubmit={beat} style={{ alignItems: "flex-end" }}>
            <label className="stack" style={{ gap: 4, flex: 1, minWidth: 220 }}><span>Address to call</span><input className="field" type="url" required maxLength={500} autoComplete="off" placeholder="https://…/api/push/…" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
            <button className="btn primary" disabled={busy || !url.trim()}>{busy ? "Trying…" : "Try and save"}</button>
          </form>
        )}
      </div>

      <div className="stack">
        <h3 style={{ margin: 0 }}>New versions</h3>
        <label className="row"><input type="checkbox" checked={c.update.enabled} disabled={busy} onChange={(e) => void save({ updateCheck: e.target.checked }, e.target.checked ? "Lumina looks once a day" : "Lumina no longer looks")} /> <span>Look once a day whether there is a newer version. Lumina reads the version number from its page on GitHub; nothing about your installation is sent.</span></label>
        {c.update.enabled && (c.update.latest ? (
          <>
            <div><b>Version {c.update.latest} is available.</b> <span className="sub">You have {c.version}. To update, run this on the server:</span></div>
            <div className="row"><code className="cmd">cd /opt/lumina && sudo bash install.sh</code><button className="btn sm" onClick={() => void navigator.clipboard?.writeText("cd /opt/lumina && sudo bash install.sh").then(() => notify("Copied"), () => notify("Select the command and copy it by hand", true))}>Copy</button></div>
            <News list={c.update.news} />
          </>
        ) : <div className="hint">{c.update.error ? `The last look did not work: ${c.update.error}` : `You have the newest version${c.update.checkedAt ? ` (looked ${ago(c.update.checkedAt)})` : ""}.`}</div>)}
      </div>
    </div>
  );
}

/** Copies Lumina makes of its own database every night, and the way back to one of them. */
export function NightlyCopies() {
  const { notify } = useLumina();
  const { care, load } = useCare();
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  if (!care) return null;
  const { enabled, keep, list, error } = care.copies;
  const set = async (b: { enabled: boolean; keep: number }) => { try { await api.saveCare({ copies: b }); } catch (x) { notify(err(x), true); } await load(); };
  const now = async () => { setBusy(true); try { await api.makeCopy(); notify("Copy made"); } catch (x) { notify(err(x), true); } setBusy(false); await load(); };
  async function back(name: string, at: number) {
    if (!(await ask({ title: `Go back to ${dateTime(at / 1000)}?`, body: <span>Devices, settings, accounts, alerts and energy figures become what they were then. The charts keep their history. The database of now is kept in the data folder under backups/. Lumina restarts, which takes a few seconds.</span>, confirm: "Go back and restart", danger: true }))) return;
    try { await api.restoreCopy(name); await api.restart(); notify("Restarting…"); await waitForServer(); } catch (x) { notify(err(x), true); }
  }
  const shown = more ? list : list.slice(0, 5);
  return (
    <div className="panel stack">
      <h3 style={{ margin: 0 }}>Nightly copies</h3>
      <div className="hint">Every night Lumina copies its own database (everything except the minute-by-minute chart history), so you can go back when something was changed or deleted by mistake. The copies are on the same machine: download a backup too, and keep it somewhere else.</div>
      <label className="row"><input type="checkbox" checked={enabled} onChange={(e) => void set({ enabled: e.target.checked, keep })} /> <span>Make a copy every night and keep the last{" "}
        <select className="field inline" aria-label="How many copies to keep" value={keep} disabled={!enabled} onChange={(e) => void set({ enabled, keep: Number(e.target.value) })}>{[...new Set([7, 14, 30, 60, keep])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}</select></span></label>
      {error && <div className="error">The last copy did not work: {error}</div>}
      {list.length > 0 && (
        <div className="table-wrap"><table>
          <thead><tr><th>Made</th><th className="num">Size</th><th className="num">Actions</th></tr></thead>
          <tbody>{shown.map((c) => <tr key={c.name}><td>{dateTime(c.at / 1000)} <span className="sub">{ago(c.at)}</span></td><td className="num">{size(c.bytes)}</td><td><div className="actions"><button className="btn sm" onClick={() => void back(c.name, c.at)}>Go back to this</button></div></td></tr>)}</tbody>
        </table></div>
      )}
      <div className="row"><button className="btn sm" disabled={busy} onClick={() => void now()}>{busy ? "Copying…" : "Make one now"}</button>{list.length > 5 && <button className="btn sm" onClick={() => setMore(!more)}>{more ? "Show fewer" : `Show all ${list.length}`}</button>}</div>
    </div>
  );
}
