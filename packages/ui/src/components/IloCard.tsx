import { useState } from "react";
import { Rise, watchedSince, type CountTrend } from "./Trend";
import { api } from "../api";
import { confirmTyped } from "../confirm";
import { useConfirmed } from "./useConfirmed";
import { healthDot } from "../status";
import { useLumina } from "../context";
import { Spark } from "./charts";
import { CardShell, barClass, clamp, type CardProps } from "./CardShell";
import { Section } from "./Section";

interface Port {
  name: string; mac: string | null; speedMbps: number | null; fullDuplex: boolean | null; health: string | null; state: string | null;
  ips: string[]; team: string | null; goodRx: number | null; badRx: number | null; goodTx: number | null; badTx: number | null;
}
interface Drive {
  location: string | null; model: string | null; serial: string | null; media: string | null; protocol: string | null; capacityGB: number | null;
  health: string | null; tempC: number | null; rpm: number | null; firmware: string | null; powerOnHours: number | null; ssdWearPct: number | null; reasons: string[];
  /** from the iLO's own pages: OK, Rebuilding, Failed, Predicted to fail ... */
  state?: string; role?: string; volume?: string | null; insertedAt?: number | null;
  /** reads and writes the drive could not recover, as the iLO counts them itself (iLO 5) */
  iloErrors?: { read: number; write: number } | null;
  /** the drive's own counters, read from the server over SSH (an iLO does not report bad sectors) */
  smart?: SmartInfo | null;
  smartTrend?: CountTrend | null;
}
interface SmartInfo {
  via: string; protocol: string | null; passed: boolean | null; powerOnHours: number | null; tempC: number | null;
  defects: number | null; pending: number | null; uncorrected: number | null; readTB: number | null; writtenTB: number | null; wearPct: number | null;
}
interface SmartRead { at: number | null; tried: number | null; error: string | null; matched: number }
/** time is already moved by the iLO's clock error; iloTime is what the iLO itself wrote */
interface Entry { id: string; time: string | null; iloTime?: string | null; severity: string; message: string }
interface IloSettings { ntp: string[] | null; timeZone: string | null; certExpires: string | null; defaultCert: boolean | null; ipmi: boolean | null; snmpPublic: boolean | null; virtualMedia: string[] }
interface IloData {
  model: string | null; serial: string | null; sku: string | null; hostName: string | null; powerState: string | null; health: string | null; healthParts?: { name: string; health: string }[];
  indicatorLed: string | null; postState: string | null; bios: string | null; provisioning: string | null; powerRegulator: string | null;
  hostOs: { name: string; description: string | null } | null; tpm: string | null;
  smartBattery: { model: string; health: string | null; maxCapW: number | null; firmware: string | null }[];
  cpu: { count: number | null; model: string | null; health: string | null;
    processors: { socket: string | null; model: string | null; cores: number | null; threads: number | null; maxMHz: number | null; ratedMHz?: number | null; l3KB?: number | null; health: string | null }[] | null };
  memory: { totalGiB: number | null; health: string | null;
    dimms: { slot: string; sizeGB: number | null; type: string | null; technology: string | null; mhz: number | null; rank: number | null; ecc: string | null; status: string | null; part?: string | null }[] | null; mode?: string | null };
  power: { nowW: number | null; avgW: number | null; minW: number | null; maxW: number | null; capacityW: number | null; intervalMin?: number | null; autoOn?: string | null; redundancy?: string | null };
  supplies: { name: string; model: string | null; serial: string | null; firmware: string | null; inputV: number | null; outputW: number | null; avgW?: number | null; mismatched?: boolean; maxW: number | null; capacityW: number | null; health: string | null; state: string | null }[];
  temperatures: { name: string; celsius: number; criticalC: number | null; context: string | null; health: string | null }[];
  fans: { name: string; reading: number | null; units: string; health: string | null }[];
  ilo: { firmware: string | null; license: string | null; licenseType: string | null; health: string | null; selfTests: { name: string; status: string; notes: string | null }[];
    hostName: string | null; ip: string | null; ipOrigin: string | null; mac: string | null; speedMbps: number | null;
    clock?: { offsetMs: number; ntp: string[] | null; timeZone: string | null } | null; settings?: IloSettings | null } | null;
  storage: { health: string | null; controllers: { model: string | null; location: string | null; firmware: string | null; health: string | null; mode?: string | null }[];
    logical?: { name: string; raid: string | null; type: string | null; capacityGiB: number | null; health: string | null; state: string; rebuilding: boolean; percent: number | null; reasons: string[]; members?: string[]; rebuildingOn?: string[] }[]; drives: Drive[]; webDetail?: boolean; smartRead?: SmartRead | null } | null;
  network: { name: string; firmware: string | null; ports: Port[] }[] | null;
  firmware: { name: string; version: string; location?: string | null }[] | null;
  logs: { iml: Entry[] | null; iel: Entry[] | null; imlTotal?: number | null; ielTotal?: number | null };
  warnings: string[];
}

const dimm = (s: string | null) => (s === "GoodInUse" ? "In use" : s ? s.replace(/([a-z])([A-Z])/g, "$1 $2") : "—");
const sevDot = (s: string) => (s === "Critical" ? "down" : s === "Warning" ? "pending" : "up");
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "—");
const count = (n: number | null) => (n === null ? "—" : n.toLocaleString());

const offsetText = (ms: number) => { const h = Math.abs(ms) / 3600_000; return `${h >= 1 ? `${Math.round(h * 10) / 10} h` : `${Math.round(Math.abs(ms) / 60_000)} min`} ${ms > 0 ? "ahead" : "behind"}`; };

function Log({ id, title, entries, total, offsetMs }: { id: string; title: string; entries: Entry[] | null; total?: number | null; offsetMs?: number | null }) {
  if (!entries) return null;
  const bad = entries.filter((e) => e.severity !== "OK" && e.severity !== "Informational").length;
  const moved = typeof offsetMs === "number" && Math.abs(offsetMs) > 120_000;
  const meta = [bad ? `${bad} warning/critical` : "", total && total > entries.length ? `newest ${entries.length} of ${total.toLocaleString()}` : "", moved ? "times corrected" : ""].filter(Boolean).join(" · ");
  return (
    <Section id={id} title={title} count={entries.length} meta={meta || undefined} defaultCollapsed>
      {moved && <div className="hint">The iLO's clock is {offsetText(offsetMs!)}, so the times it wrote are moved to the real time here. Hover a time to see what the iLO wrote.</div>}
      <table>
        <thead><tr><th></th><th>Time</th><th>Message</th></tr></thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.id}>
              <td><span className={`dot ${sevDot(e.severity)}`} title={e.severity} /></td>
              <td title={e.iloTime && e.iloTime !== e.time ? `The iLO wrote ${when(e.iloTime)}` : undefined}>{when(e.time)}</td>
              <td className="sub" style={{ whiteSpace: "normal" }}>{e.message}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}

/** The iLO's own settings that are worth a look, each with what it means. Only signed-in users get these. */
function IloChecklist({ id, s, clock }: { id: string; s: IloSettings; clock: { offsetMs: number } | null }) {
  const days = s.certExpires ? (Date.parse(s.certExpires) - Date.now()) / 86400_000 : null;
  const rows: { ok: boolean | null; what: string; detail: string }[] = [];
  if (s.ntp) rows.push(s.ntp.length
    ? { ok: !clock || Math.abs(clock.offsetMs) < 5 * 60_000, what: "Time server", detail: `${s.ntp.join(", ")}${s.timeZone ? ` · ${s.timeZone}` : ""}` }
    : { ok: false, what: "Time server", detail: `None set, so the clock drifts${clock ? ` (now ${offsetText(clock.offsetMs)})` : ""} and the logs carry wrong times.${clock && Math.round(clock.offsetMs / 3600_000) !== 0 && Math.abs(clock.offsetMs - Math.round(clock.offsetMs / 3600_000) * 3600_000) < 180_000 ? ` It looks set to local time while the time zone is ${s.timeZone ?? "UTC"}.` : ""} Set a time server and your time zone under Network, SNTP.` });
  if (s.defaultCert !== null || days !== null) rows.push({ ok: days !== null && days < 30 ? false : null, what: "Web certificate", detail: `${s.defaultCert ? "The iLO's own self-signed one, so browsers warn" : "Installed certificate"}${s.certExpires ? ` · valid until ${new Date(s.certExpires).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" })}` : ""}` });
  if (s.ipmi !== null) rows.push({ ok: s.ipmi ? false : true, what: "IPMI over the network", detail: s.ipmi ? "On. An old protocol that lets anyone who can reach the iLO try passwords quickly; turn it off under Access Settings if nothing uses it." : "Off" });
  if (s.snmpPublic !== null) rows.push({ ok: !s.snmpPublic, what: "SNMP community", detail: s.snmpPublic ? "\"public\" is set, so anyone on the network can read the server's details. Change or remove it under Management, SNMP." : "No default community" });
  if (s.virtualMedia.length) rows.push({ ok: null, what: "Virtual media", detail: `Mounted: ${s.virtualMedia.join(", ")}` });
  if (!rows.length) return null;
  const todo = rows.filter((r) => r.ok === false).length;
  return (
    <Section id={id} title="iLO settings" count={rows.length} meta={todo ? `${todo} worth changing` : "nothing to change"} defaultCollapsed>
      <div className="checklist">
        {rows.map((r) => (
          <div key={r.what}>
            <span className={`dot ${r.ok === false ? "pending" : r.ok ? "up" : "unknown"}`} title={r.ok === false ? "worth changing" : r.ok ? "fine" : "for information"} />
            <span>{r.what}</span>
            <span className={r.ok === false ? "sub warn" : "sub"} style={{ whiteSpace: "normal" }}>{r.detail}</span>
          </div>
        ))}
      </div>
    </Section>
  );
}

const lifeText = (h: number | null) => (h === null ? "—" : h < 24 * 60 ? `${Math.max(1, Math.round(h / 24))} days` : h < 8766 ? `${Math.round(h / 730.5)} months` : `${(h / 8766).toFixed(1)} years`);
const tbText = (x: number | null) => (x === null ? "—" : x >= 1000 ? `${(x / 1000).toFixed(1)} PB` : `${x.toLocaleString()} TB`);
const agoText = (t: number) => { const m = Math.round((Date.now() - t) / 60_000); return m < 1 ? "just now" : m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
/** worst first: the drive says it is failing, then many bad sectors or unrecoverable reads, then a few */
const unrecovered = (x: Drive): number | null => (!x.iloErrors ? x.smart?.uncorrected ?? null : Math.max(x.smart?.uncorrected ?? 0, x.iloErrors.read + x.iloErrors.write));
const smartLevel = (x: Drive) => {
  const worst = Math.max(x.smart?.defects ?? 0, unrecovered(x) ?? 0, x.smart?.pending ?? 0);
  return x.smart?.passed === false || x.state === "Failed" || x.state === "Predicted to fail" ? 3 : worst >= 10 ? 2 : worst > 0 ? 1 : 0;
};

/**
 * Each drive's own health counters. An iLO 5 counts the reads and writes a drive could not recover; everything else (bad sectors,
 * age, an iLO 4's drives) is read from the server itself over SSH (see the device's "Server address" setting).
 */
function DriveHealth({ id, drives, read, hasVolumes, canRead, canSetUp, busy, onRead }: { id: string; drives: Drive[]; read: SmartRead | null | undefined; hasVolumes: boolean; canRead: boolean; canSetUp: boolean; busy: boolean; onRead: () => void }) {
  const rows = drives.filter((x) => x.smart || x.iloErrors);
  const own = rows.some((x) => x.iloErrors);
  /** bad sectors, age and data volume are only known from the server itself */
  const full = rows.some((x) => x.smart);
  if (!read && !own) {
    if (!drives.length || !canSetUp) return null;
    return (
      <Section id={id} title="Drive health" meta="not set up" defaultCollapsed>
        <div className="hint">{hasVolumes ? "The RAID controller keeps each drive's own error counters (bad sectors, unreadable data, hours powered on) to itself, and the iLO only says OK or failed." : "The iLO only says whether a drive is OK or failed, not how many errors it has had."} Lumina can read each drive's error counters from the server itself: press <b>Edit</b> at the top of this card, fill in <b>Server address, for drive health</b> and press <b>Show the server setup</b>.</div>
      </Section>
    );
  }
  const worst = rows.reduce((a, x) => Math.max(a, smartLevel(x)), 0);
  const flagged = rows.filter((x) => smartLevel(x) > 0).length;
  const growing = rows.filter((x) => x.smartTrend?.rise).length;
  const since = watchedSince(rows.map((x) => x.smartTrend));
  /** drives the iLO lists but the server gave no reading for: said out loud, so a missing one is not taken for a healthy one */
  const missing = read?.at && !read.error && read.matched ? drives.filter((x) => !x.smart).map((x) => x.location ?? "?") : [];
  const meta = [read?.at ? `read ${agoText(read.at)}` : own ? "from the iLO" : "not read yet", growing ? `${growing} getting worse` : "", flagged ? `${flagged} to watch` : rows.length ? "no errors" : ""].filter(Boolean).join(" · ");
  return (
    <Section id={id} title="Drive health" count={rows.length || undefined} meta={meta}>
      {read?.error && <div className={read.at ? "hint" : "hint warn"} style={{ marginBottom: 6 }}>{read.at ? `The last reading over SSH failed, so its numbers are from ${agoText(read.at)}: ` : "Could not read the drives over SSH: "}{read.error.replace(/\.?$/, ".")}</div>}
      {read && !read.error && read.at && !read.matched && <div className="hint">The server answered, but none of its drives matched the iLO's drives by serial number.</div>}
      {missing.length > 0 && <div className="hint" style={{ marginBottom: 6 }}>No reading from the server for bay {missing.join(", ")}: the drive is asleep, or the server reports it under another serial number.</div>}
      {rows.length > 0 && (
        <table>
          <thead><tr><th></th><th>Bay</th>{full && <th className="num">Powered on</th>}<th className="num">Temp</th>{full && <th className="num" title="Sectors the drive has replaced with spare ones (grown defect list)">Bad sectors</th>}<th className="num" title="Reads and writes the drive could not recover, even with its own error correction. In RAID the controller fills them in from the other drives, which only works while those are healthy.">Unrecovered</th>{full && <><th className="num">Read</th><th className="num">Written</th></>}</tr></thead>
          <tbody>
            {rows.map((x, i) => {
              const m = x.smart ?? null;
              const lvl = smartLevel(x);
              const lost = unrecovered(x);
              return (
                <tr key={`${x.location}-${i}`}>
                  <td><span className={`dot ${lvl === 3 ? "down" : lvl === 2 ? "degraded" : lvl === 1 ? "info" : "up"}`} title={lvl === 3 ? x.state === "Failed" ? "This drive has failed" : "This drive is expected to fail" : lvl === 2 ? "Wearing out: plan a replacement" : lvl === 1 ? "A few errors: watch whether they grow" : "No errors"} /></td>
                  <td>{x.location ?? "—"}{m?.passed === false ? <small className="warn"> failing</small> : null}</td>
                  {full && <td className="num">{lifeText(m?.powerOnHours ?? null)}</td>}
                  <td className="num">{(m?.tempC ?? x.tempC) !== null ? `${m?.tempC ?? x.tempC}°C` : "—"}</td>
                  {full && <td className={`num${(m?.defects ?? 0) >= 10 ? " warn" : ""}`}>{count(m?.defects ?? null)}{m?.pending ? <div className="sub">{m.pending} waiting</div> : null}<Rise trend={x.smartTrend} name="defects" /><Rise trend={x.smartTrend} name="pending" /></td>}
                  <td className={`num${(lost ?? 0) >= 10 ? " warn" : ""}`} title={x.iloErrors ? `The iLO counts ${x.iloErrors.read} read and ${x.iloErrors.write} write` : undefined}>{count(lost)}<Rise trend={x.smartTrend} name="uncorrected" /></td>
                  {full && <><td className="num">{tbText(m?.readTB ?? null)}</td> <td className="num">{tbText(m?.writtenTB ?? null)}{m && m.wearPct !== null ? <div className="sub">wear {m.wearPct}%</div> : null}</td></>}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="hint" style={{ marginTop: 6, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span>{worst >= 2 ? "Replace the marked drives before another drive in the same volume fails: a rebuild has to read every sector of the others." : !read ? "This iLO counts the reads and writes a drive could not recover, even while it still calls the drive OK." : own ? "Read from the server over SSH. This iLO itself only reports the unrecovered reads and writes." : "Read from the server over SSH, because this iLO does not report these counters."}{!read && canSetUp ? <> For bad sectors and age too, press <b>Edit</b> at the top of this card and fill in <b>Server address, for drive health</b>.</> : null}{since ? ` Lumina has compared the counts since ${since} and alerts when one goes up.` : ""}</span>
        {canRead && read && <button className="btn sm" disabled={busy} onClick={onRead}>{busy ? "Reading…" : "Read now"}</button>}
      </div>
    </Section>
  );
}

const POWER_CONFIRM: Record<string, string> = {
  shutdown: "Send a graceful shutdown (power-button press) to this server? The operating system will shut itself down.",
  restart: "HARD RESET this server? This restarts it immediately without shutting the operating system down, and unsaved data and running VMs will be lost.",
  "force-off": "FORCE OFF this server? This cuts power immediately without shutting the operating system down, and running VMs will be lost.",
};

export function IloCard(props: CardProps) {
  const d = props.instance.data as IloData | null;
  const { can, instances } = useLumina();
  const track = useConfirmed(props.instance);
  const locked = props.instance.protected === true;
  /** without the iLO's web pages a drive's state is only known when the iLO gives a reason */
  // in HBA mode every drive is "OK" and "Unassigned", because the controller only passes them on: two columns that say nothing
  const passThrough = !!d?.storage && !(d.storage.logical ?? []).length && d.storage.controllers.some((c) => /hba/i.test(c.mode ?? "")) && d.storage.drives.every((x) => !x.state || x.state === "OK");
  const showState = !!d?.storage && !passThrough && (d.storage.webDetail === true || d.storage.drives.some((x) => x.state));
  // visitors do not get serial numbers: no column of dashes for them
  const driveSerials = !!d?.storage?.drives.some((x) => x.serial), supplySerials = !!d?.supplies.some((x) => x.serial);
  const [busy, setBusy] = useState<string | null>(null);
  const notify = useLumina().notify;

  async function power(action: string, label: string) {
    const warning = POWER_CONFIRM[action];
    if (warning && !(await confirmTyped(`${label}: ${props.instance.instanceId}?`, props.instance.instanceId, label, <><span>{warning}</span>{affected()}</>))) return;
    setBusy(action);
    try {
      await api.action(props.instance.instanceId, action, {});
      notify(`${label} sent`);
      const want = action === "power-on" ? "On" : action === "restart" ? null : "Off";
      if (want) track.expect("power", { doing: want === "On" ? "powering on" : "powering off", success: `${props.instance.instanceId} is ${want.toLowerCase()}`, done: (x) => (x as IloData | null)?.powerState === want }, action === "shutdown" ? 600 : 180);
      else if (d?.postState) {
        // A reset shows as the server leaving "finished start-up" (power-on self test) and getting back to it.
        let left = false;
        track.expect("power", {
          doing: "resetting", success: `${props.instance.instanceId} has restarted and finished starting up`,
          done: (x) => { const s = (x as IloData | null)?.postState ?? ""; if (!/FinishedPost/i.test(s)) left = true; return left && /FinishedPost/i.test(s); },
        }, 900);
      }
      setTimeout(() => void api.refresh(props.instance.instanceId).catch(() => undefined), 5000);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(null);
    }
  }
  async function readSmart() {
    setBusy("read-smart");
    try {
      const r = (await api.action(props.instance.instanceId, "read-smart", {})).result as { drives?: number } | undefined;
      notify(`Read the health of ${r?.drives ?? 0} drive${r?.drives === 1 ? "" : "s"}`);
      await api.refresh(props.instance.instanceId).catch(() => undefined);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(null);
    }
  }
  /** What runs on this machine, as far as Lumina can tell: a Proxmox node with the same host name. */
  function affected() {
    const host = ((props.instance.data as IloData | null)?.hostName ?? "").split(".")[0].toLowerCase();
    const guests = instances.filter((i) => i.moduleId === "proxmox" && i.enabled).flatMap((i) => ((i.data as { guests?: { name: string; node: string; status: string; template: boolean }[] } | null)?.guests ?? []).filter((g) => !g.template && g.status === "running"));
    const here = host ? guests.filter((g) => g.node.toLowerCase() === host) : [];
    const list = here.length ? here : guests;
    if (!list.length) return null;
    return (
      <div className="affected">
        <b>{here.length ? `${here.length} running guest${here.length === 1 ? "" : "s"} on this server:` : "Lumina cannot tell which guests run on this server. Running right now:"}</b>
        <div>{list.map((g) => `${g.name}${here.length ? "" : ` (${g.node})`}`).join(", ")}</div>
      </div>
    );
  }
  const sid = (name: string) => `ilo:${props.instance.instanceId}:${name}`;
  const hottest = d && d.temperatures.length ? Math.max(...d.temperatures.map((t) => t.celsius)) : null;
  const loading = d && !d.storage && !d.ilo;

  return (
    <CardShell {...props} tag={d?.model ?? "HPE iLO"} historyPrefer={["power"]}>
      {d && (
        <>
          {loading && <div className="sub" style={{ marginBottom: 8 }}>Loading hardware details from iLO — the first load takes about 30 seconds…</div>}
          {d.warnings.length > 0 && (
            <div className="error">
              Some data could not be read from the iLO:
              <ul style={{ margin: "4px 0 0 18px", padding: 0 }}>{d.warnings.map((w) => <li key={w} style={{ wordBreak: "break-word" }}>{w}</li>)}</ul>
            </div>
          )}

          <div className="grid">
            <div className="stat">
              <div className="label"><span className={`dot ${d.powerState === "On" ? "running" : "stopped"}`} />Server power</div>
              <div className="value">{d.powerState ?? "—"}</div>
              <div className="sub"><span className={`dot ${healthDot(d.health)}`} style={{ marginRight: 6 }} />Health: {d.health ?? "unknown"}{d.postState ? ` · ${d.postState}` : ""}</div>
              {d.healthParts && d.healthParts.filter((x) => x.health !== "OK").length > 0 && (
                <div className="sub" style={{ color: "var(--warn)" }}>{d.healthParts.filter((x) => x.health !== "OK").map((x) => `${x.name}: ${x.health}`).join(" · ")}</div>
              )}
              <div className="sub">{d.sku ?? ""}{d.serial ? ` · S/N ${d.serial}` : ""}</div>
              <div className="actions power" style={{ justifyContent: "flex-start", margin: "8px 0 2px", flexWrap: "wrap" }}>
                {track.waiting("power") && <span className="sub" role="status">{track.waiting("power")}…</span>}
                {can.operate && d.powerState === "Off" && <button className="btn sm primary" disabled={!!busy} onClick={() => power("power-on", "Power on")}>{busy === "power-on" ? "…" : "Power on"}</button>}
                {can.operate && !locked && d.powerState === "On" && <button className="btn sm" disabled={!!busy} onClick={() => power("shutdown", "Shutdown")}>{busy === "shutdown" ? "…" : "Shut down"}</button>}
                {can.operate && !locked && d.powerState === "On" && <button className="btn sm danger" disabled={!!busy} onClick={() => power("restart", "Hard reset")}>{busy === "restart" ? "…" : "Hard reset"}</button>}
                {can.operate && !locked && d.powerState === "On" && <button className="btn sm danger" disabled={!!busy} onClick={() => power("force-off", "Force off")}>{busy === "force-off" ? "…" : "Force off"}</button>}
              </div>
              {d.power.autoOn && <div className="sub" title="What the server does when mains power comes back after a cut (set in the BIOS, Server Availability)">After a power cut: {d.power.autoOn === "PowerOn" ? "turns on" : d.power.autoOn === "RestoreLastState" ? "returns to how it was" : d.power.autoOn === "PowerOff" || d.power.autoOn === "Off" ? "stays off" : d.power.autoOn}</div>}
              {d.hostOs && <div className="sub" title={d.hostOs.description ?? ""}>{d.hostName ? `${d.hostName} · ` : ""}{d.hostOs.name}</div>}
            </div>
            <div className="stat">
              <div className="label">Power draw</div>
              <div className="value">{d.power.nowW ?? "—"} <span className="sub">W</span></div>
              {d.power.capacityW ? (
                <div className="bar"><i className={barClass((d.power.nowW ?? 0) / d.power.capacityW)} style={{ width: clamp(((d.power.nowW ?? 0) / d.power.capacityW) * 100) }} /></div>
              ) : null}
              <Spark instanceId={props.instance.instanceId} metric="power" unit=" W" />
              <div className="sub" style={{ marginTop: 6 }}>avg {d.power.avgW ?? "—"} · min {d.power.minW ?? "—"} · max {d.power.maxW ?? "—"} W{d.power.intervalMin ? <span title="The iLO's own figures cover this period"> · last {d.power.intervalMin} min</span> : null}</div>
              {d.powerRegulator && <div className="sub">Regulator: {d.powerRegulator}</div>}
            </div>
            <div className="stat">
              <div className="label"><span className={`dot ${healthDot(d.cpu.health)}`} />Processors</div>
              <div className="value">{d.cpu.count ?? "—"} <span className="sub">socket{d.cpu.count === 1 ? "" : "s"}</span></div>
              <div className="sub">{(d.cpu.model ?? "").replace(/\(R\)|\(TM\)|CPU /g, "").replace(/\s+/g, " ").trim()}</div>
              {d.cpu.processors && <div className="sub">{d.cpu.processors.reduce((a, p) => a + (p.cores ?? 0), 0)} cores · {d.cpu.processors.reduce((a, p) => a + (p.threads ?? 0), 0)} threads{d.cpu.processors[0]?.l3KB ? ` · ${Math.round(d.cpu.processors[0].l3KB / 1024)} MB cache` : ""}</div>}
            </div>
            <div className="stat">
              <div className="label"><span className={`dot ${healthDot(d.memory.health)}`} />Memory</div>
              <div className="value">{d.memory.totalGiB ?? "—"} <span className="sub">GiB</span></div>
              {d.memory.dimms && (() => {
                const speeds = d.memory.dimms.map((m) => m.mhz).filter((v): v is number => !!v);
                const slowest = speeds.length ? Math.min(...speeds) : null;
                const mixed = speeds.length > 1 && Math.max(...speeds) !== slowest;
                return (
                  <>
                    <div className="sub">{[`${d.memory.dimms.length} DIMM${d.memory.dimms.length === 1 ? "" : "s"}`, d.memory.dimms[0]?.type, d.memory.mode ? d.memory.mode.replace(/([a-z])([A-Z])/g, "$1 $2") : null].filter(Boolean).join(" · ")}</div>
                    {slowest && <div className="sub" title={mixed ? "Modules rated for different speeds all run at the speed of the slowest one" : "The speed the modules are rated for"}>{mixed ? `runs at up to ${slowest} MHz (slowest module)` : `rated ${slowest} MHz`}</div>}
                  </>
                );
              })()}
            </div>
            <div className="stat">
              <div className="label"><span className={`dot ${healthDot(d.ilo?.health ?? null)}`} />iLO</div>
              <div className="value" style={{ fontSize: 16 }}>{d.ilo?.firmware ?? "…"}</div>
              <div className="sub">{d.ilo?.license ?? ""}{d.ilo?.licenseType ? ` (${d.ilo.licenseType})` : ""}</div>
              <div className="sub">{d.ilo?.ip ? `${d.ilo.ip}${d.ilo.ipOrigin ? ` · ${d.ilo.ipOrigin}` : ""}` : ""}</div>
              {d.ilo?.clock && Math.abs(d.ilo.clock.offsetMs) > 5 * 60_000 && <div className="sub warn" title="The iLO stamps its logs with this clock; Lumina corrects the times it shows">Clock {offsetText(d.ilo.clock.offsetMs)}{d.ilo.clock.ntp && d.ilo.clock.ntp.length ? "" : ", no time server"}</div>}
            </div>
            <div className="stat">
              <div className="label">BIOS</div>
              <div className="value" style={{ fontSize: 16 }}>{d.bios ?? "—"}</div>
              {d.provisioning && <div className="sub">Intelligent Provisioning {d.provisioning}</div>}
              <div className="sub">TPM: {d.tpm ?? "—"} · UID LED: {d.indicatorLed ?? "—"}</div>
              {d.smartBattery.map((b, i) => <div className="sub" key={i}><span className={`dot ${healthDot(b.health)}`} style={{ marginRight: 6 }} />{b.model}</div>)}
            </div>
          </div>

          {(d.temperatures.length > 0 || d.fans.length > 0) && (() => {
            const inlet = d.temperatures.find((t) => /inlet/i.test(t.name));
            const pct = d.fans.filter((f) => f.units === "Percent" && f.reading !== null).map((f) => f.reading as number);
            const avg = pct.length ? pct.reduce((a, b) => a + b, 0) / pct.length : null;
            const bad = d.fans.filter((f) => f.health && f.health !== "OK").length;
            return (
              <Section id={sid("cooling")} title="Cooling" meta={`${bad ? `${bad} fan problem · ` : ""}${avg !== null ? `fans ${Math.round(avg)}%` : ""}${hottest !== null ? ` · hottest ${hottest}°C` : ""}`.replace(/^ · /, "")}>
                <div className="cool-grid">
                  <div className="stat"><div className="label">Air intake</div><div className="value">{inlet ? `${inlet.celsius}°C` : "—"}</div><Spark instanceId={props.instance.instanceId} metric="temp:inlet" range="24h" unit="°C" /><div className="sub">last 24 h{inlet?.criticalC ? ` · limit ${inlet.criticalC}°C` : ""}</div></div>
                  <div className="stat"><div className="label">Hottest part</div><div className="value">{hottest !== null ? `${hottest}°C` : "—"}</div><Spark instanceId={props.instance.instanceId} metric="temp:max" range="24h" unit="°C" /><div className="sub">last 24 h</div></div>
                  <div className="stat"><div className="label">Fan speed (average)</div><div className="value">{avg !== null ? `${Math.round(avg)}%` : "—"}</div><Spark instanceId={props.instance.instanceId} metric="fan:avg" range="24h" unit="%" /><div className="sub">{pct.length ? `${pct.length} fans · fastest ${Math.max(...pct)}%` : "last 24 h"}</div></div>
                  <div className="stat"><div className="label">Server power</div><div className="value">{d.power.nowW !== null ? `${d.power.nowW} W` : "—"}</div><Spark instanceId={props.instance.instanceId} metric="power" range="24h" unit=" W" /><div className="sub">fans rise with heat and load</div></div>
                </div>
                <div className="hint">The iLO manages the fans itself and Lumina cannot change their speed, so this view is read-only. Rising fan speed with a steady load usually means dust or poor airflow.</div>
              </Section>
            );
          })()}

          <Section id={sid("temps")} title="Temperatures" count={d.temperatures.length} meta={hottest !== null ? `hottest ${hottest}°C` : undefined} defaultCollapsed>
            <table>
              <thead><tr><th></th><th>Sensor</th><th>Location</th><th className="num">°C</th><th className="num">Critical at</th></tr></thead>
              <tbody>
                {[...d.temperatures].sort((a, b) => b.celsius / (b.criticalC ?? 100) - a.celsius / (a.criticalC ?? 100)).map((t, i) => (
                  <tr key={`${t.name}-${i}`}>
                    <td><span className={`dot ${healthDot(t.health)}`} /></td>
                    <td>{t.name}</td>
                    <td className="sub">{t.context ?? "—"}</td>
                    <td className="num" style={{ color: t.criticalC && t.celsius > t.criticalC * 0.85 ? "var(--warn)" : undefined }}>{t.celsius}</td>
                    <td className="num sub">{t.criticalC ?? "—"}{t.criticalC ? <div className="bar" style={{ width: 70, marginLeft: "auto" }}><i className={barClass(t.celsius / t.criticalC)} style={{ width: clamp((t.celsius / t.criticalC) * 100) }} /></div> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          <Section id={sid("fans")} title="Fans" count={d.fans.length} meta={d.fans.some((f) => f.health && f.health !== "OK") ? `${d.fans.filter((f) => f.health && f.health !== "OK").length} not OK` : "all OK"}>
            <div className="fan-grid">
              {d.fans.map((f, i) => (
                <div key={`${f.name}-${i}`} title={f.health ?? undefined}>
                  <div className="sub"><span className={`dot ${healthDot(f.health)}`} style={{ marginRight: 6 }} />{f.name}</div>
                  <div className="v">{f.reading ?? "—"}{f.units === "Percent" ? "%" : ` ${f.units}`}{f.health && f.health !== "OK" ? <small className="warn"> {f.health}</small> : null}</div>
                  {f.units === "Percent" && f.reading !== null && <div className="bar thin"><i style={{ width: clamp(f.reading) }} /></div>}
                </div>
              ))}
            </div>
          </Section>

          <Section id={sid("psu")} title="Power supplies" count={d.supplies.length} meta={d.power.redundancy ? `${d.power.redundancy === "Failover" ? "redundant" : d.power.redundancy}` : undefined}>
            {(() => {
              // with redundant supplies HPE lets one carry the load and keeps the other on standby (a few watts): that is normal
              const loads = d.supplies.map((s) => s.outputW ?? 0);
              const standby = d.supplies.length > 1 ? d.supplies.filter((s) => s.outputW !== null && s.outputW <= 10 && Math.max(...loads) > 30).map((s) => s.name) : [];
              const mixed = d.supplies.some((s) => s.mismatched);
              return (
                <>
                  {d.supplies.length > 1 && <div className="hint">{d.supplies.length === 2 && d.power.redundancy ? "Either supply can run the server alone, so one can fail or be unplugged without it going down. " : ""}{standby.length ? `${standby.join(", ")} is on standby, carrying almost nothing until it is needed.` : ""}</div>}
                  {mixed && <div className="error">The power supplies do not match (different models or ratings). HPE expects identical supplies for redundancy.</div>}
                </>
              );
            })()}
            <table>
              <thead><tr><th></th><th>Bay</th><th>Model</th>{supplySerials && <th>Serial</th>}<th>Firmware</th><th className="num">Input</th><th className="num">Output</th><th className="num">Capacity</th></tr></thead>
              <tbody>
                {d.supplies.map((s, i) => (
                  <tr key={`${s.name}-${i}`}>
                    <td><span className={`dot ${healthDot(s.health)}`} title={s.state ?? ""} /></td>
                    <td>{s.name}</td>
                    <td>{s.model ?? "—"}</td>
                    {supplySerials && <td className="sub">{s.serial ?? "—"}</td>}
                    <td className="sub">{s.firmware ?? "—"}</td>
                    <td className="num">{s.inputV !== null ? `${s.inputV} V` : "—"}</td>
                    <td className="num">{s.outputW !== null ? `${s.outputW} W` : "—"}{d.supplies.length > 1 && s.outputW !== null && s.outputW <= 10 && Math.max(...d.supplies.map((x) => x.outputW ?? 0)) > 30 ? <span className="sub"> standby</span> : null}</td>
                    <td className="num">{s.capacityW !== null ? `${s.capacityW} W` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          {d.storage && (
            <Section id={sid("storage")} holds="bay:" title="Storage" count={d.storage.drives.length} meta={d.storage.controllers.map((c) => `${c.model ?? "controller"}${c.mode ? ` · ${c.mode}` : ""} (${c.health ?? "?"})`).join(" · ")}>
              {d.storage.controllers.some((c) => /hba/i.test(c.mode ?? "")) && (d.storage.logical ?? []).length === 0 && (
                <div className="hint" style={{ marginBottom: 6 }}>The {d.storage.controllers.find((c) => /hba/i.test(c.mode ?? ""))?.model ?? "controller"} is in HBA mode: each drive goes straight to the operating system (for example to ZFS), so there are no RAID volumes here and the drives' redundancy is set up in the operating system.</div>
              )}
              {(d.storage.logical ?? []).length > 0 && (
                <table>
                  <thead><tr><th></th><th>RAID volume</th><th>Level</th><th className="num">Size</th><th>Status</th></tr></thead>
                  <tbody>
                    {(d.storage.logical ?? []).map((l, i) => (
                      <tr key={i}>
                        <td><span className={`dot ${healthDot(l.health)}`} title={l.reasons.join(", ") || l.health || ""} /></td>
                        <td>{l.name}</td>
                        <td><span className="tag">{l.raid ?? "—"}</span></td>
                        <td className="num">{l.capacityGiB !== null ? `${l.capacityGiB.toLocaleString()} GiB` : "—"}</td>
                        <td>
                          {l.state}{l.rebuilding && l.percent !== null ? ` · ${l.percent}%` : ""}{l.reasons.length ? <small className="warn"> {l.reasons.join(", ")}</small> : null}
                          {l.rebuildingOn?.length ? <div className="sub">rebuilding onto bay {l.rebuildingOn.join(", ")}</div> : null}
                          {l.members?.length ? <div className="sub">{l.members.length} drive{l.members.length === 1 ? "" : "s"}: {l.members.join(", ")}</div> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <table>
                <thead><tr><th></th><th>Bay</th>{showState && <th>State</th>}{showState && <th>Used as</th>}<th>Model</th>{driveSerials && <th>Serial</th>}<th>Type</th><th className="num">Size</th><th className="num">Temp</th><th className="num">Speed</th><th>Firmware</th></tr></thead>
                <tbody>
                  {d.storage.drives.map((x, i) => (
                    <tr key={`${x.serial}-${i}`} data-row={`bay:${x.location}`}>
                      <td><span className={`dot ${x.state === "Failed" ? "down" : x.state === "Rebuilding" || x.state === "Predicted to fail" ? "degraded" : healthDot(x.health)}`} title={x.reasons.join(", ") || x.state || x.health || ""} /></td>
                      <td>{x.location ?? "—"}{x.insertedAt ? <span className="tag" style={{ marginLeft: 6 }} title={`First seen ${new Date(x.insertedAt).toLocaleString([], { hourCycle: "h23" })}`}>new</span> : null}</td>
                      {showState && <td style={{ color: x.state === "Failed" ? "var(--bad)" : x.state && x.state !== "OK" ? "var(--warn)" : undefined }}>{x.state ?? "—"}</td>}
                      {showState && <td className="sub">{x.volume ? x.volume : x.role ?? "—"}</td>}
                      <td>{x.model ?? "—"}</td>
                      {driveSerials && <td className="sub">{x.serial ?? "—"}</td>}
                      <td><span className="tag">{[x.media, x.protocol].filter(Boolean).join(" ")}</span></td>
                      <td className="num">{x.capacityGB !== null ? `${x.capacityGB} GB` : "—"}</td>
                      <td className="num">{x.tempC !== null ? `${x.tempC}°C` : "—"}</td>
                      <td className="num">{x.rpm ? `${x.rpm.toLocaleString()} rpm` : x.ssdWearPct !== null ? `wear ${x.ssdWearPct}%` : "—"}</td>
                      <td className="sub">{x.firmware ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}

          {d.storage && (
            <DriveHealth id={sid("drive-health")} drives={d.storage.drives} read={d.storage.smartRead} hasVolumes={(d.storage.logical ?? []).length > 0}
              canRead={can.operate} canSetUp={can.admin} busy={busy === "read-smart"} onRead={readSmart} />
          )}

          {d.cpu.processors && (
            <Section id={sid("cpus")} title="Processors" count={d.cpu.processors.length} defaultCollapsed>
              <table>
                <thead><tr><th></th><th>Socket</th><th>Model</th><th className="num">Cores</th><th className="num">Threads</th><th className="num" title="The processor's own rated speed (it runs faster for short bursts)">Speed</th><th className="num">L3 cache</th></tr></thead>
                <tbody>
                  {d.cpu.processors.map((p, i) => (
                    <tr key={i}>
                      <td><span className={`dot ${healthDot(p.health)}`} /></td>
                      <td>{p.socket ?? "—"}</td>
                      <td>{p.model ?? "—"}</td>
                      <td className="num">{p.cores ?? "—"}</td>
                      <td className="num">{p.threads ?? "—"}</td>
                      <td className="num">{p.ratedMHz ? `${(p.ratedMHz / 1000).toFixed(2)} GHz` : p.maxMHz ? <span title="The most the socket allows; the processor's own speed was not reported">up to {(p.maxMHz / 1000).toFixed(1)} GHz</span> : "—"}</td>
                      <td className="num">{p.l3KB ? `${Math.round(p.l3KB / 1024)} MB` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}

          {d.memory.dimms && (
            <Section id={sid("dimms")} holds="dimm:" title="Memory modules" count={d.memory.dimms.length} defaultCollapsed>
              <table>
                <thead><tr><th></th><th>Slot</th><th className="num">Size</th><th>Type</th><th className="num" title="The speed each module is rated for. All modules run at the speed of the slowest one.">Rated speed</th><th className="num">Ranks</th><th>ECC</th><th>Status</th></tr></thead>
                <tbody>
                  {d.memory.dimms.map((m) => (
                    <tr key={m.slot} data-row={`dimm:${m.slot}`}>
                      <td><span className={`dot ${m.status === "GoodInUse" ? "up" : "pending"}`} /></td>
                      <td>{m.slot}{m.part ? <div className="sub">{m.part}</div> : null}</td>
                      <td className="num">{m.sizeGB !== null ? `${m.sizeGB} GB` : "—"}</td>
                      <td>{[m.type, m.technology].filter(Boolean).join(" ")}</td>
                      <td className="num">{m.mhz ? `${m.mhz} MHz` : "—"}</td>
                      <td className="num">{m.rank ?? "—"}</td>
                      <td className="sub">{m.ecc ?? "—"}</td>
                      <td className="sub" title={m.status ?? ""}>{dimm(m.status)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}

          {d.network && (
            <Section id={sid("network")} title="Network ports" count={d.network.reduce((a, n) => a + n.ports.length, 0)} defaultCollapsed>
              <table>
                <thead><tr><th></th><th>Port</th><th>MAC</th><th>Address</th><th className="num">Link</th><th className="num">Rx ok / bad</th><th className="num">Tx ok / bad</th><th>Team</th></tr></thead>
                <tbody>
                  {d.network.flatMap((a) => a.ports.map((p) => (
                    <tr key={`${a.name}-${p.name}`}>
                      <td><span className={`dot ${p.state === "Enabled" ? "up" : "unknown"}`} title={p.state ?? ""} /></td>
                      <td>{p.name}</td>
                      <td className="sub">{p.mac ?? "—"}</td>
                      <td>{p.ips.join(", ") || "—"}</td>
                      <td className="num">{p.speedMbps ? `${p.speedMbps} Mb/s` : "down"}</td>
                      <td className="num">{count(p.goodRx)} / <span style={{ color: p.badRx ? "var(--bad)" : undefined }}>{count(p.badRx)}</span></td>
                      <td className="num">{count(p.goodTx)} / <span style={{ color: p.badTx ? "var(--bad)" : undefined }}>{count(p.badTx)}</span></td>
                      <td className="sub">{p.team ?? "—"}</td>
                    </tr>
                  )))}
                </tbody>
              </table>
            </Section>
          )}

          {(d.firmware || d.ilo) && (
            <Section id={sid("firmware")} title="Firmware" count={d.firmware?.some((f) => f.location) ? d.firmware.length : (d.firmware?.length ?? 0) + 3} defaultCollapsed>
              <table>
                <thead><tr><th>Component</th>{d.firmware?.some((f) => f.location) && <th>Where</th>}<th>Version</th></tr></thead>
                <tbody>
                  {d.firmware?.some((f) => f.location) ? d.firmware.map((f, i) => <tr key={`${f.name}-${f.location}-${i}`}><td>{f.name}</td><td className="sub">{f.location ?? "—"}</td><td className="sub">{f.version}</td></tr>) : [
                    { name: "iLO", version: d.ilo?.firmware ?? "" },
                    { name: "System ROM (BIOS)", version: d.bios ?? "" },
                    { name: "Smart Array controller", version: d.storage?.controllers[0]?.firmware ?? "" },
                    ...(d.network ?? []).map((n) => ({ name: n.name, version: n.firmware ?? "" })),
                    ...(d.firmware ?? []),
                  ].filter((f) => f.version).map((f) => <tr key={f.name}><td>{f.name}</td><td className="sub">{f.version}</td></tr>)}
                </tbody>
              </table>
            </Section>
          )}

          {d.ilo && d.ilo.selfTests.length > 0 && (
            <Section id={sid("selftests")} title="iLO self-tests" count={d.ilo.selfTests.length} meta={`${d.ilo.selfTests.filter((t) => t.status !== "OK" && t.status !== "Informational").length} failing`} defaultCollapsed>
              <table>
                <thead><tr><th></th><th>Test</th><th>Notes</th></tr></thead>
                <tbody>
                  {d.ilo.selfTests.map((t) => (
                    <tr key={t.name}>
                      <td><span className={`dot ${t.status === "OK" || t.status === "Informational" ? "up" : "down"}`} title={t.status} /></td>
                      <td>{t.name}</td>
                      <td className="sub" style={{ whiteSpace: "normal" }}>{t.notes ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}

          {d.ilo?.settings && <IloChecklist id={sid("settings")} s={d.ilo.settings} clock={d.ilo.clock ?? null} />}

          <Log id={sid("iml")} title="Hardware log (IML)" entries={d.logs.iml} total={d.logs.imlTotal} offsetMs={d.ilo?.clock?.offsetMs} />
          <Log id={sid("iel")} title="iLO event log" entries={d.logs.iel} total={d.logs.ielTotal} offsetMs={d.ilo?.clock?.offsetMs} />
        </>
      )}
    </CardShell>
  );
}
