import { useEffect, useState, type FormEvent } from "react";
import { api, type Channel, type ReportSettings as Settings } from "../api";
import { useLumina } from "../context";

const err = (e: unknown) => (e instanceof Error ? e.message : String(e));
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** The report of the week or month: when, and where to. */
export function ReportSettings({ channels }: { channels: Channel[] | null }) {
  const { notify } = useLumina();
  const [s, setS] = useState<(Settings & { timezone: string | null }) | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.reportSettings().then(setS).catch((e) => notify(err(e), true)); }, [notify]);
  if (!s) return null;
  const list = (channels ?? []).filter((c) => c.enabled);
  const body = () => ({ every: s.every, day: s.day, time: s.time, channels: s.channels.filter((id) => list.some((c) => c.id === id)), devices: s.devices });
  const nowhere = !body().channels.length && !s.devices;
  async function save(e: FormEvent) {
    e.preventDefault();
    if (s!.every !== "never" && nowhere) return notify("Choose where the report goes first", true);
    try { await api.saveReportSettings(body()); notify(s!.every === "never" ? "No report is sent" : "The report is set up"); } catch (x) { notify(err(x), true); }
  }
  async function now() {
    setBusy(true);
    try { await api.sendReport(body()); notify("The report of the last days is on its way"); } catch (x) { notify(err(x), true); }
    setBusy(false);
  }
  const toggle = (id: number) => setS({ ...s, channels: s.channels.includes(id) ? s.channels.filter((x) => x !== id) : [...s.channels, id] });
  return (
    <form data-unsaved="the report settings" className="stack" onSubmit={save}>
      <h3 style={{ margin: "8px 0 0" }}>Report</h3>
      <div className="hint">What is still open, what came up and was fixed, electricity, backups, room on the disks and what is worth doing, in a few lines. The <a href="#/summary">Summary page</a> starts with the same text for any period.</div>
      <div className="row" style={{ alignItems: "flex-end" }}>
        <label className="stack" style={{ gap: 4 }}><span>Send it</span><select className="field" value={s.every} onChange={(e) => setS({ ...s, every: e.target.value as Settings["every"] })}><option value="never">Never</option><option value="week">Every week</option><option value="month">Every month, on the 1st</option></select></label>
        {s.every === "week" && <label className="stack" style={{ gap: 4 }}><span>On</span><select className="field" value={s.day} onChange={(e) => setS({ ...s, day: Number(e.target.value) })}>{DAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}</select></label>}
        {s.every !== "never" && <label className="stack" style={{ gap: 4 }}><span>At</span><input className="field" style={{ width: 90 }} required pattern="([01]?[0-9]|2[0-3]):[0-5][0-9]" title="24-hour clock, for example 08:00" value={s.time} onChange={(e) => setS({ ...s, time: e.target.value })} /></label>}
      </div>
      {s.every !== "never" && (
        <fieldset className="stack" style={{ gap: 6 }}>
          <legend className="sub">Where to{s.timezone ? "" : " (the time is that of the server; choose a time zone on the Energy page for your own)"}</legend>
          {list.map((c) => <label key={c.id} className="row"><input type="checkbox" checked={s.channels.includes(c.id)} onChange={() => toggle(c.id)} /> <span>{c.name}</span></label>)}
          <label className="row"><input type="checkbox" checked={s.devices} onChange={(e) => setS({ ...s, devices: e.target.checked })} /> <span>Every phone and browser that gets notifications (the main figures; a tap opens the rest)</span></label>
        </fieldset>
      )}
      <div className="row"><button className="btn primary">Save report settings</button>{s.every !== "never" && <button type="button" className="btn" disabled={busy || nowhere} onClick={() => void now()}>{busy ? "Sending…" : "Send one now"}</button>}</div>
    </form>
  );
}
