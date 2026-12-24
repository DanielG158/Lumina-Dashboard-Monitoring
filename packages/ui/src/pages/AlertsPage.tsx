import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type ActiveAlert, type EventRow, type NoisyAlert } from "../api";
import { useLumina } from "../context";
import { ago, every } from "../summaries";
import { ask } from "../components/Dialog";
import { Section } from "../components/Section";
import { habitOf, isKnown, isOld, placeOf, quietSince, sortOut, span, standingOf, titleOf } from "../attention";
import { jumpTo } from "../jump";
import { humanKey, plainDetail, press } from "../status";

const when = (s: number) => new Date(s * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function length(a: number, b: number) {
  const s = Math.max(0, b - a);
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172800 ? `${(s / 3600).toFixed(1)} h` : `${Math.round(s / 86400)} d`;
}

export function AlertsPage() {
  const L = useLumina();
  const [busy, setBusy] = useState<string | null>(null);
  const { active, recent, muted, muteUntil } = L.alerts;
  const [picked, setPicked] = useState<number[]>([]);
  const chosen = active.filter((a) => picked.includes(a.id));

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try { await fn(); await L.reloadAlerts(); } catch (err) { L.notify(err instanceof Error ? err.message : String(err), true); } finally { setBusy(null); }
  }
  async function mute(list: typeof active, value: string) {
    const hours = value === "forever" ? null : Number(value);
    const what = list.length === 1 ? `“${list[0].title}”` : `${list.length} problems`;
    if (hours === null && !(await ask({ title: `Mute ${what} until someone unmutes it?`, body: <span>It stops being raised and nobody is told about it, on {list.length === 1 ? list[0].instanceId : "the devices concerned"}. To only quieten the reminders, use Acknowledge.</span>, confirm: "Mute", danger: true }))) return;
    await act("mute", async () => { for (const a of list) await api.mute(a.key, a.instanceId, hours); });
    setPicked([]);
  }
  const acknowledge = (list: typeof active, v: string) => act("ack", async () => { for (const a of list) await api.acknowledge(a.key, a.instanceId, v === "fixed" ? null : Number(v)); });
  const ackOptions = <><option value="">Acknowledge…</option><option value="4">for 4 hours</option><option value="24">for 24 hours</option><option value="168">for 7 days</option><option value="fixed">until it is fixed</option></>;
  const muteOptions = <><option value="">Mute…</option><option value="1">for 1 hour</option><option value="24">for 24 hours</option><option value="168">for 7 days</option><option value="forever">until unmuted</option></>;
  const mutedTitle = (key: string) => recent.find((e) => e.key === key)?.title ?? humanKey(key);
  const groups = useMemo(() => sortOut(active), [active]);
  const open = [...groups.problem, ...groups.away];
  // arriving from the search with one alert to look at
  useEffect(() => {
    let stop = () => {};
    const find = () => { const id = /^#\/?alerts\/(\d+)$/.exec(location.hash)?.[1]; stop(); if (id) stop = jumpTo(() => document.querySelector<HTMLElement>(".alerts-page"), `alert:${id}`); };
    find();
    window.addEventListener("hashchange", find);
    return () => { stop(); window.removeEventListener("hashchange", find); };
  }, []);

  /** what else there is to know about one alert, as small tags after its title */
  const tags = (a: ActiveAlert): ReactNode => {
    const t = (text: string, title: string) => <span key={text} className="tag" style={{ marginLeft: 6 }} title={title}>{text}</span>;
    return [
      a.suppressed && t("in maintenance", "Notifications are muted while a maintenance window is open"),
      a.heldBy && t(`held back: ${a.heldBy} is down`, "Nobody is notified while the device this one depends on is down. If it is still broken once that one is back, it is reported then."),
      a.waitingFor && t(`checking ${a.waitingFor} first`, "Lumina waits a moment to see whether the device this one depends on is down too, before telling anyone"),
      a.flaps ? t("comes and goes", `It came up ${a.flaps} times within ${a.flapDay ? "a day" : "an hour"}. It is announced once and stays listed until it has been quiet for a while.`) : null,
      quietSince(a) && t(`quiet since ${when(quietSince(a) as number)}`, "It is not there at the moment"),
      standingOf(a) === "problem" && isOld(a) && t("no longer in the headline", "It has been open for more than three days. The headline and the wall display show what is new; this one stays listed. Acknowledge it if you know about it."),
      a.acknowledged && t(`acknowledged${a.acknowledged.by ? ` by ${a.acknowledged.by}` : ""}${a.acknowledged.until ? `, until ${when(a.acknowledged.until)}` : ", until fixed"}`, "It no longer sets the headline and the badge, and the daily reminder emails skip it"),
      !a.acknowledged && a.origin?.acknowledged && t(`acknowledged at ${a.origin.site}`, "Someone said on the other Lumina that they know about it"),
    ];
  };
  const table = (rows: ActiveAlert[], what: string) => (
    <div className="table-wrap">
      <table className="stacked alerts">
        <colgroup>{L.can.operate && <col className="c-pick" />}<col className="c-mark" /><col /><col className="c-where" /><col className="c-since" />{L.can.operate && <col className="c-act" />}</colgroup>
        <thead><tr>{L.can.operate && <th><input type="checkbox" aria-label={`Select all ${what}`} checked={rows.every((a) => picked.includes(a.id))} onChange={(e) => { const ids = rows.map((a) => a.id); setPicked((p) => [...p.filter((x) => !ids.includes(x)), ...(e.target.checked ? ids : [])]); }} /></th>}<th></th><th>Problem</th><th>Where</th><th>Since</th>{L.can.operate && <th className="num">Actions</th>}</tr></thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id} data-row={`alert:${a.id}`}>
              {L.can.operate && <td className="a-pick"><input type="checkbox" aria-label={`Select ${a.title}`} checked={picked.includes(a.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, a.id] : p.filter((x) => x !== a.id)))} /></td>}
              <td className="a-mark"><span className={`dot ${a.severity}`} title={a.severity} /><span className="sr-only">{a.severity}</span></td>
              <td className="a-what" style={{ whiteSpace: "normal" }}><b>{titleOf(a)}</b>{tags(a)}{a.detail && <div className="sub" title={a.detail}>{plainDetail(a.detail)}</div>}{habitOf(a) && <div className="sub habit">{habitOf(a)}</div>}</td>
              <td className="a-where" data-label="Where"><span className="link" {...press(() => L.show(a.instanceId, a.key.startsWith("guest-stopped:") ? a.key.slice("guest-stopped:".length) : undefined))}>{placeOf(a)}</span></td>
              <td className="a-since sub" data-label="Since">{ago(a.since * 1000)}</td>
              {L.can.operate && <td className="a-do"><div className="actions">
                {a.acknowledged
                  ? <button className="btn sm" disabled={busy === a.key} title="Count it as open again, and send the daily reminders for it" onClick={() => act(a.key, () => api.unacknowledge(a.key, a.instanceId))}>Undo acknowledge</button>
                  : a.severity !== "info" && <select className="field" style={{ height: 28, padding: "0 6px" }} value="" disabled={busy === a.key} aria-label={`Acknowledge ${a.title}`} title="Say you know about it: it moves to Known, no longer turns the Overview red, and the daily reminder emails skip it. You are still told when it is fixed."
                      onChange={(e) => { const v = e.target.value; if (v) void act(a.key, () => api.acknowledge(a.key, a.instanceId, v === "fixed" ? null : Number(v))); }}>
                      {ackOptions}
                    </select>}
                <select className="field" style={{ height: 28, padding: "0 6px" }} value="" disabled={busy !== null} aria-label={`Mute ${a.title}`} title={`Stop raising and notifying about this on ${a.instanceId}`} onChange={(e) => { if (e.target.value) void mute([a], e.target.value); }}>{muteOptions}</select></div></td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="stack alerts-page">
      <div className="page-title"><h1>Alerts</h1><span className="grow" /><span className="sub desk">A problem is raised once it lasts, not at the first bad reading.</span>{L.can.operate && <a className="btn sm" href="#/settings/notifications">Get them on your phone</a>}</div>

      <section className="panel">
        <div className="panel-head"><h2>Open <span className="tag">{open.length}</span></h2>{open.length > 0 && L.can.operate && <span className="meta desk">Acknowledge what you know about: it moves to Known and stops turning the Overview red</span>}</div>
        {L.can.operate && chosen.length > 0 && (
          <div className="row bulk">
            <b>{chosen.length} selected</b>
            <select className="field" value="" disabled={busy !== null} aria-label="Acknowledge the selected problems" onChange={(e) => { if (e.target.value) void acknowledge(chosen, e.target.value).then(() => setPicked([])); }}>{ackOptions}</select>
            <select className="field" value="" disabled={busy !== null} aria-label="Mute the selected problems" onChange={(e) => { if (e.target.value) void mute(chosen, e.target.value); }}>{muteOptions}</select>
            <button className="btn sm" onClick={() => setPicked([])}>Clear selection</button>
          </div>
        )}
        {L.loaded.alerts !== "ok" && active.length === 0 ? (
          <div className="empty">{L.loaded.alerts === "failed" ? "Alerts could not be loaded. Lumina keeps trying." : "Loading alerts…"}</div>
        ) : open.length === 0 ? (
          <div className="empty"><span className="dot up" style={{ marginRight: 8 }} />{groups.known.length ? "Nothing new. What is open is known." : "All clear — nothing needs attention."}</div>
        ) : table(open, "problems")}
        {groups.known.length > 0 && <Section id="alerts:known" holds="alert:" title="Known" count={groups.known.length} meta="acknowledged, not fixed yet">{table(groups.known, "known problems")}</Section>}
        {groups.held.length > 0 && <Section id="alerts:held" holds="alert:" title="Held back" count={groups.held.length} meta="nobody is told while maintenance or an outage explains it">{table(groups.held, "problems held back")}</Section>}
        {groups.note.length > 0 && <Section id="alerts:notes" holds="alert:" title="Notes" count={groups.note.length} meta="worth knowing, nothing to do right now">{table(groups.note, "notes")}</Section>}
      </section>

      {muted.length > 0 && (
        <section className="panel">
          <div className="panel-head"><h2>Muted <span className="tag">{muted.length}</span></h2></div>
          <div className="chips">
            {muted.map((k) => {
              // "instance<TAB>key" is a mute on one device; a bare key is an older mute that applies everywhere
              const t = k.indexOf("\t");
              const inst = t > 0 ? k.slice(0, t) : undefined;
              const key = t > 0 ? k.slice(t + 1) : k;
              return (
                <span key={k} className="pill">
                  <span title={key}>{mutedTitle(key)} <span className="sub">{inst ? `on ${inst}` : "on every device"}{muteUntil?.[k] ? `, until ${when(muteUntil[k])}` : ""}</span></span>
                  {L.can.operate && <button className="btn sm" style={{ padding: "0 7px" }} disabled={busy === k} onClick={() => act(k, () => api.unmute(key, inst))}>Unmute</button>}
                </span>
              );
            })}
          </div>
        </section>
      )}

      <Noisy busy={busy !== null} onMute={(n, v) => act("mute", () => api.mute(n.key, n.instanceId, v === "forever" ? null : Number(v)))} options={muteOptions} />
      <History />
      <div className="hint">Refresh rates are set per device (Devices → Edit). Current: {L.instances.map((i) => `${i.instanceId} ${every(i.intervalMs)}`).join(" · ") || "—"}</div>
    </div>
  );
}

/** What rings most often. Usually a limit that is too tight or something nobody ever fixed, and the first place to look for quiet. */
function Noisy({ busy, onMute, options }: { busy: boolean; onMute: (n: NoisyAlert, v: string) => void; options: ReactNode }) {
  const L = useLumina();
  const [r, setR] = useState<{ days: number; total: number; list: NoisyAlert[] } | null>(null);
  useEffect(() => {
    let alive = true;
    api.noisyAlerts().then((x) => alive && setR(x)).catch(() => undefined);
    return () => { alive = false; };
  }, [L.alerts.muted.length]);
  const list = (r?.list ?? []).filter((n) => n.times >= 5 && !L.alerts.muted.includes(`${n.instanceId}\t${n.key}`) && !L.alerts.muted.includes(n.key)).slice(0, 8);
  if (!r || list.length === 0) return null;
  const share = Math.round((list.reduce((a, n) => a + n.times, 0) / Math.max(1, r.total)) * 100);
  return (
    <section className="panel">
      <Section id="alerts:noisy" title="Comes up most often" count={list.length} meta={`${share}% of all ${r.total.toLocaleString()} alerts in ${r.days} days`} defaultCollapsed>
        <div className="table-wrap">
          <table className="stacked">
            <thead><tr><th></th><th>Problem</th><th>Where</th><th className="num">Times</th><th className="num">Usually lasts</th><th>Last</th>{L.can.operate && <th className="num">Actions</th>}</tr></thead>
            <tbody>
              {list.map((n) => (
                <tr key={`${n.instanceId}:${n.key}`}>
                  <td><span className={`dot ${n.severity}`} title={n.severity} /></td>
                  <td style={{ whiteSpace: "normal" }}>{n.title}</td>
                  <td data-label="Where"><span className="link" {...press(() => L.show(n.instanceId))}>{n.instanceId}</span></td>
                  <td className="num" data-label="Times">{n.times.toLocaleString()}</td>
                  <td className="num" data-label="Usually lasts">{n.typicalSec === null ? "—" : span(n.typicalSec)}</td>
                  <td className="sub" data-label="Last">{ago(n.last * 1000)}</td>
                  {L.can.operate && <td><div className="actions"><select className="field" style={{ height: 28, padding: "0 6px" }} value="" disabled={busy} aria-label={`Mute ${n.title}`} onChange={(e) => { if (e.target.value) onMute(n, e.target.value); }}>{options}</select></div></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </section>
  );
}

const PERIODS: [string, string, number][] = [["24h", "Last 24 hours", 86400], ["7d", "Last 7 days", 7 * 86400], ["30d", "Last 30 days", 30 * 86400], ["90d", "Last 90 days", 90 * 86400], ["all", "Everything kept", 0]];

function csvCell(v: unknown) {
  const t = String(v ?? "");
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

/** Every alert that was ever raised (as far back as it is kept), with filters, search and paging. */
function History() {
  const L = useLumina();
  const [period, setPeriod] = useState("7d");
  const [severity, setSeverity] = useState("");
  const [state, setState] = useState("");
  const [instance, setInstance] = useState("");
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<EventRow[]>([]);
  const [total, setTotal] = useState(0);
  const [more, setMore] = useState(false);
  const [names, setNames] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 300); return () => clearTimeout(t); }, [text]);

  const filters = useCallback(() => {
    const secs = PERIODS.find((p) => p[0] === period)?.[2] ?? 0;
    return { severity, state, instance, q, since: secs ? Math.floor(Date.now() / 1000) - secs : undefined };
  }, [period, severity, state, instance, q]);

  const load = useCallback(async (append: boolean, before?: number) => {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const r = await api.alertHistory({ ...filters(), before, limit: 50 });
      if (mine !== seq.current) return;
      setRows((cur) => (append ? [...cur, ...r.events] : r.events));
      setTotal(r.total); setMore(r.hasMore); setNames(r.instances);
    } catch (e) { L.notify(e instanceof Error ? e.message : String(e), true); } finally { if (mine === seq.current) setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters]);

  useEffect(() => { void load(false); }, [load]);
  // New alerts arrive while the page is open.
  useEffect(() => { const t = setTimeout(() => void load(false), 500); return () => clearTimeout(t); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [L.alerts.active.length, L.alerts.recent[0]?.id]);

  function exportCsv() {
    const head = ["raised", "severity", "state", "device", "problem", "details", "resolved"];
    const lines = rows.map((e) => [new Date(e.ts * 1000).toISOString(), e.severity, e.state, e.instanceId, e.title, e.detail ?? "", e.resolvedTs ? new Date(e.resolvedTs * 1000).toISOString() : ""].map(csvCell).join(","));
    const blob = new Blob([[head.join(","), ...lines].join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `lumina-alerts-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(a.href);
  }

  const instances = [...new Set([...names, ...L.instances.map((i) => i.instanceId)])].sort();
  const filtered = Boolean(severity || state || instance || q || period !== "all");
  return (
    <section className="panel">
      <div className="panel-head"><h2>History <span className="tag">{total}</span></h2><span className="meta">{loading ? "loading…" : `showing ${rows.length} of ${total}`}</span></div>
      <div className="row" style={{ flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
        <input className="field" type="search" placeholder="Search problems and details" value={text} onChange={(e) => setText(e.target.value)} style={{ minWidth: 220, flex: 1 }} aria-label="Search alert history" />
        <select className="field" value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Period">{PERIODS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        <select className="field" value={severity} onChange={(e) => setSeverity(e.target.value)} aria-label="Severity"><option value="">Any severity</option><option value="critical">Critical</option><option value="warning">Warning</option><option value="info">Info</option></select>
        <select className="field" value={state} onChange={(e) => setState(e.target.value)} aria-label="State"><option value="">Active and resolved</option><option value="firing">Still active</option><option value="resolved">Resolved</option></select>
        <select className="field" value={instance} onChange={(e) => setInstance(e.target.value)} aria-label="Device"><option value="">All devices</option>{instances.map((n) => <option key={n} value={n}>{n}</option>)}</select>
        {filtered && <button className="btn sm" onClick={() => { setPeriod("all"); setSeverity(""); setState(""); setInstance(""); setText(""); }}>Show everything</button>}
        <button className="btn sm" disabled={rows.length === 0} onClick={exportCsv} title="Download the rows shown as a spreadsheet file">Export CSV</button>
      </div>
      {rows.length === 0 && !loading ? <div className="empty">{filtered ? "Nothing matches these filters." : "Nothing has been raised yet."}</div> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th></th><th>Raised</th><th>Problem</th><th>Where</th><th>Lasted</th></tr></thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id}>
                  <td><span className={`dot ${e.state === "firing" ? e.severity : "up"}`} title={`${e.severity}, ${e.state}`} /></td>
                  <td style={{ whiteSpace: "nowrap" }}>{new Date(e.ts * 1000).toLocaleString([], { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</td>
                  <td style={{ whiteSpace: "normal" }}>{e.title}{e.detail && <div className="sub" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }} title={e.detail}>{plainDetail(e.detail)}</div>}</td>
                  <td>{e.instanceId}</td>
                  <td className="sub">{e.state === "firing" ? "still active" : e.resolvedTs ? length(e.ts, e.resolvedTs) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {more && <div style={{ marginTop: 10 }}><button className="btn" disabled={loading} onClick={() => void load(true, rows[rows.length - 1]?.id)}>Show 50 more</button></div>}
    </section>
  );
}
