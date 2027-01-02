import { Fragment, useEffect, useState } from "react";
import { Rise, type CountTrend } from "./Trend";
import { api } from "../api";
import { useConfirmed } from "./useConfirmed";
import { isStale } from "../status";
import { useLumina } from "../context";
import { confirmTyped } from "../confirm";
import { Spark } from "./charts";
import { CardShell, barClass, clamp, type CardProps } from "./CardShell";
import { Section } from "./Section";
import { forecastText, useForecasts } from "../hooks";
import { ExpandSearch } from "./ExpandSearch";
import { ask, Modal } from "./Dialog";
import { LimitBlock, LimitDialog, LimitTag, confirmWake, isAsleep, limitActions, type LimitActions, type LimitGuest } from "./TimeLimit";

interface NodeDetails {
  version: string | null; kernel: string | null; cpuModel: string | null; cpus: number | null; sockets: number | null;
  loadavg: number[] | null; swap: { used: number; total: number } | null; rootfs: { used: number; total: number } | null;
  bootMode: string | null;
  /** ZFS read cache, counted in "used" memory but handed back when programs need it */
  arc?: number | null; memAvailable?: number | null; ioWait?: number | null; ksmShared?: number | null;
  pressure?: { cpu: number; io: number; mem: number } | null;
  updates?: { count: number; list: { pkg: string; from: string | null; to: string; origin: string | null }[] } | null;
  kernelState?: { running: string; installed: string; rebootNeeded: boolean } | null;
  certExpires?: number | null; certName?: string | null; subscription?: string | null;
}
interface PveNode {
  node: string; status: string; cpu: number; mem: number; maxmem: number; disk: number; maxdisk: number; uptime: number;
  details?: NodeDetails;
}
interface PveGuestBackup { lastBackup: number | null; backupCount: number; backupCovered: boolean; backupExcluded: boolean; backupKnown?: "files" | "history" | null }
interface PveGuest extends Partial<PveGuestBackup>, Pick<LimitGuest, "suspended" | "limit" | "may" | "setup" | "clock"> {
  vmid: number; name: string; type: "qemu" | "lxc"; status: string; node: string; cpu: number; mem: number; maxmem: number;
  maxdisk: number; uptime: number; template: boolean;
  /** seconds: since when it is off (0: since before Lumina first looked); null while it runs */
  offSince?: number | null; consoleUrl?: string | null; tags: string[]; pool: string | null; ha: string | null;
  disk?: number | null; diskTotal?: number | null; memhost?: number | null;
  rates?: { diskRead: number; diskWrite: number; netIn: number; netOut: number } | null;
  ips?: string[] | null; fs?: { mount: string; type: string | null; used: number; total: number }[] | null;
  snapshots?: { name: string; time: number | null; description: string | null }[] | null;
}
interface Storage { id: string; name: string; node: string; kind: string; content: string[]; shared: boolean; status: string; used: number; total: number }
interface Disk {
  node: string; dev: string; model: string | null; serial: string | null; sizeBytes: number; kind: string | null; health: string | null; wearout: number | null; usedBy: string | null;
  smart?: { powerOnHours: number | null; tempC: number | null; defects: number | null; pending?: number | null; uncorrected?: number | null; writtenTB: number | null } | null;
  smartTrend?: CountTrend | null;
}
interface Iface { node: string; iface: string; kind: string; active: boolean; address: string | null; gateway: string | null; ports: string | null; comment: string | null }
interface Task { node: string; user: string; type: string; id: string | null; status: string; start: number; end: number | null }
interface LogEntry { time: number; node: string; user: string; tag: string; msg: string }
interface Backup { id: string; enabled: boolean; schedule: string; storage: string | null; mode: string | null; target: string; comment: string | null }
interface Ha { id: string; type: string; status: string; node: string | null }
interface ZfsDevice { name: string; kind: "pool" | "group" | "disk"; depth: number; state: string | null; read: number; write: number; cksum: number; note: string | null }
interface ZfsPool {
  node: string; name: string; health: string; size: number; alloc: number; free: number; frag: number | null; scan: string | null; status: string | null; action: string | null;
  errors: string | null; activity: { kind: "resilver" | "scrub"; percent: number | null; eta: string | null } | null; devices: ZfsDevice[]; problems: string[];
}
interface ProxmoxData {
  nodes: PveNode[]; guests: PveGuest[]; storage: Storage[]; pools: { id: string; comment: string }[]; disks: Disk[]; network: Iface[];
  tasks: Task[]; log: LogEntry[]; backups: Backup[]; ha: Ha[];
  cluster: { name: string; quorate: boolean; nodes: number } | null; warnings: string[];
  backupPolicy?: { maxAgeDays: number; listOk: boolean };
  zfs?: ZfsPool[] | null;
}

const EMPTY: ProxmoxData = {
  nodes: [], guests: [], storage: [], pools: [], disks: [], network: [], tasks: [], log: [], backups: [], ha: [], cluster: null, warnings: [],
};

const gb = (b: number) => (b / 1024 ** 3).toFixed(1);
const size = (b: number) => (b >= 1024 ** 4 ? `${(b / 1024 ** 4).toFixed(2)} TB` : `${gb(b)} GB`);
const pct = (n: number) => `${Math.round(n * 100)}%`;
const when = (s: number) => new Date(s * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
function span(s: number) {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m` : `${Math.max(0, Math.round(s))}s`;
}
const rate = (b: number) => (b < 1024 ? `${Math.round(b)} B/s` : b < 1024 ** 2 ? `${(b / 1024).toFixed(b < 10 * 1024 ? 1 : 0)} kB/s` : `${(b / 1024 ** 2).toFixed(1)} MB/s`);
const day = (s: number) => new Date(s * 1000).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
const age = (s: number) => { const d = Math.floor((Date.now() / 1000 - s) / 86400); return d < 1 ? "today" : d === 1 ? "1 day old" : `${d} days old`; };
const hours = (h: number) => (h >= 8760 ? `${(h / 8760).toFixed(1)} y` : h >= 48 ? `${Math.round(h / 24)} d` : `${h} h`);
/** snapshots kept for weeks keep growing and slow the disk down; they are marked from this age */
const OLD_SNAPSHOT_DAYS = 30;
const taskDot = (s: string) => (s === "OK" ? "up" : s === "running" ? "pending" : s.startsWith("WARNINGS") ? "pending" : "down");
const healthDot = (h: string | null) => (h === "OK" || h === "PASSED" ? "up" : h && h !== "UNKNOWN" ? "down" : "unknown");

interface GuestTableProps {
  id: string;
  /** more than one host: show which one each guest runs on */
  manyNodes: boolean;
  title: string;
  guests: PveGuest[];
  pending: string | null;
  maxAgeDays: number;
  canOperate: boolean;
  /** the instance is protected: no stop or reboot buttons */
  locked?: boolean;
  /** guests an alert says stopped by themselves; any other stopped guest was stopped on purpose */
  crashed: Set<string>;
  waiting: (vmid: number) => string | null;
  onAction: (op: "start" | "stop" | "reboot", g: PveGuest) => void;
  onDialog: (kind: "snapshot" | "backup", g: PveGuest) => void;
  /** admins: leave a guest out of the backup warnings, or watch it again */
  onNeedsBackup?: (g: PveGuest, needed: boolean) => void;
  /** admins: give a VM a time limit, suspend it, keep it or delete it */
  limit?: LimitActions;
}

function backupCell(g: PveGuest, maxAgeDays: number) {
  if (g.template) return <span className="sub">—</span>;
  if (g.backupExcluded) return <span className="sub">excluded</span>;
  if (g.lastBackup) {
    const days = (Date.now() / 1000 - g.lastBackup) / 86400;
    const stale = maxAgeDays > 0 && days > maxAgeDays;
    return <span className={stale ? "warn" : undefined} style={{ color: stale ? "var(--warn)" : undefined }} title={`${new Date(g.lastBackup * 1000).toLocaleString([], { hourCycle: "h23" })}${g.backupKnown === "history" ? "\nFrom Proxmox's job history: this token may not list the backup files themselves" : ""}`}>{days < 1 ? "today" : `${Math.floor(days)} d ago`}{g.backupCount && g.backupCount > 1 ? <span className="sub"> · {g.backupCount}</span> : null}</span>;
  }
  if (g.backupCovered && g.backupKnown === null) return <span className="sub" title="This token may read neither the backup files nor Proxmox's job history">not known</span>;
  return g.backupCovered ? <span className="warn" style={{ color: "var(--warn)" }}>none found</span> : <span className="sub">not in a job</span>;
}

function GuestTable({ id, manyNodes, title, guests, pending, maxAgeDays, canOperate, locked, crashed, waiting, onAction, onDialog, onNeedsBackup, limit }: GuestTableProps) {
  const running = guests.filter((g) => g.status === "running").length;
  const unprotected = guests.filter((g) => !g.template && !g.backupExcluded && !g.backupCovered && !g.lastBackup).length;
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<number>>(new Set());
  const toggle = (vmid: number) => setOpen((o) => { const n = new Set(o); if (n.has(vmid)) n.delete(vmid); else n.add(vmid); return n; });
  const cols = 9 + (manyNodes ? 1 : 0) + (canOperate ? 1 : 0);
  const stale = (g: PveGuest) => !g.template && !g.backupExcluded && maxAgeDays > 0 && g.backupKnown !== null && (g.lastBackup ? (Date.now() / 1000 - g.lastBackup) / 86400 > maxAgeDays : !!g.backupCovered);
  /** somebody has to say what becomes of it */
  const undecided = (g: PveGuest) => g.limit?.state === "ask" || g.limit?.state === "deleting";
  // problems first: stopped by itself, then old or missing backups, then the rest by host and number
  const score = (g: PveGuest) => (crashed.has(String(g.vmid)) && g.status !== "running" ? 0 : undecided(g) || stale(g) ? 1 : 2);
  const wanted = q.trim().toLowerCase();
  // Guests that have been off for days are folded away: they are off on purpose, and dozens of them push everything else down the page.
  // One that is searched for, or that a link points at, is always shown.
  const KEY = `lumina:offguests:${id}`;
  const [all, setAll] = useState(() => { try { return localStorage.getItem(KEY) === "1"; } catch { return false; } });
  const showAll = (on: boolean) => { setAll(on); try { localStorage.setItem(KEY, on ? "1" : "0"); } catch { /* not remembered */ } };
  const linked = location.hash.split("/")[3];
  // an alert about its time limit leads here: what can be done about it is in its details
  const wantsAnswer = guests.some((g) => String(g.vmid) === linked && g.limit);
  useEffect(() => { if (wantsAnswer) setOpen((o) => new Set(o).add(Number(linked))); }, [linked, wantsAnswer]);
  const resting = (g: PveGuest) => g.status !== "running" && !crashed.has(String(g.vmid)) && !waiting(g.vmid) && !undecided(g) && typeof g.offSince === "number" && Date.now() / 1000 - g.offSince > 2 * 86400;
  const folded = guests.filter((g) => resting(g) && String(g.vmid) !== linked).length;
  const fold = folded > 3 && !all && !wanted;
  const sorted = guests
    .filter((g) => !fold || !resting(g) || String(g.vmid) === linked)
    .filter((g) => !wanted || `${g.vmid} ${g.name} ${g.node} ${g.status} ${g.pool ?? ""} ${g.tags.join(" ")}`.toLowerCase().includes(wanted))
    .sort((a, b) => score(a) - score(b) || a.node.localeCompare(b.node) || a.vmid - b.vmid);
  return (
    <Section id={id} title={title} count={guests.length} meta={`${running} running${unprotected ? ` · ${unprotected} not in a backup job` : ""}`}>
      {guests.length > 8 && <ExpandSearch className="table-search" placeholder={`Find in ${title.toLowerCase()}…`} label={`Find in ${title}`} value={q} onChange={setQ} />}
      {sorted.length === 0 && <div className="empty">{wanted ? "Nothing matches." : "None of them is running."}</div>}
      <table className="stacked guests">
        <thead>
          <tr>
            <th></th><th>ID</th><th>Name</th>{manyNodes && <th>Node</th>}<th className="num">CPU</th><th className="num">RAM</th>
            <th className="num">Disk</th><th className="num" title="Disk read (r) and write (w), then network in and out, per second over the last minute">Disk · net</th><th className="num">Last backup</th><th className="num">Uptime</th>{canOperate && <th className="num">Actions</th>}
          </tr>
        </thead>
        <tbody>
          {sorted.map((g) => {
            const up = g.status === "running";
            const busy = (op: string) => pending === `${g.vmid}:${op}`;
            const more = open.has(g.vmid);
            const snaps = g.snapshots ?? [];
            const oldest = snaps.reduce<number | null>((a, x) => (x.time && (a === null || x.time < a) ? x.time : a), null);
            const oldSnap = oldest !== null && (Date.now() / 1000 - oldest) / 86400 > OLD_SNAPSHOT_DAYS;
            return (
              <Fragment key={`${g.node}-${g.vmid}`}>
              <tr data-row={g.vmid} className={more ? "is-open" : undefined}>
                <td><span className={`dot ${up ? "running" : crashed.has(String(g.vmid)) ? "stopped" : "idle"}`} title={up ? "running" : g.suspended ? "suspended" : crashed.has(String(g.vmid)) ? `${g.status}, by itself` : g.status} /></td>
                <td className="g-id" data-label="ID">{g.vmid}</td>
                <td className="guest-cell">
                  <button type="button" className="guest-name" aria-expanded={more} title={more ? "Hide details" : "Addresses, filesystems and snapshots"} onClick={() => toggle(g.vmid)}>{g.name}</button>
                  {snaps.length > 0 && <span className={`tag${oldSnap ? " warn" : ""}`} style={{ marginLeft: 6 }} title={oldSnap ? `The oldest is ${age(oldest!)}: old snapshots keep growing and slow the disk down` : snaps.map((x) => x.name).join(", ")}>{snaps.length} snapshot{snaps.length === 1 ? "" : "s"}</span>}
                  {g.template && <span className="tag" style={{ marginLeft: 6 }}>template</span>}
                  <LimitTag g={g} />
                  {g.ha && <span className="tag" style={{ marginLeft: 6 }}>HA</span>}
                  {g.pool && <span className="tag" style={{ marginLeft: 6 }}>pool: {g.pool}</span>}
                  {g.tags.map((t) => <span className="tag" key={t} style={{ marginLeft: 6 }}>{t}</span>)}
                  {up && g.ips && g.ips.length > 0 && <div className="sub guest-ip">{g.ips[0]}{g.ips.length > 1 ? <span title={g.ips.slice(1).join("\n")}> +{g.ips.length - 1}</span> : null}</div>}
                </td>
                {manyNodes && <td className="g-node" data-label="Node">{g.node}</td>}
                <td className="num g-cpu" data-label="CPU">{up ? pct(g.cpu) : "—"}</td>
                <td className="num g-ram" data-label="RAM">
                  {up ? `${gb(g.mem)} / ${gb(g.maxmem)} GB` : `${gb(g.maxmem)} GB`}
                  {up && g.memhost ? <div className="sub" title="What this VM really takes from the host's memory, including what the guest does not count as used">host {gb(g.memhost)} GB</div> : null}
                </td>
                <td className="num g-disk" data-label="Disk">
                  {(() => {
                    const total = g.diskTotal ?? g.maxdisk;
                    if (typeof g.disk !== "number" || !(total > 0)) return <span title={up && g.type === "qemu" ? "How much is used is only known with the QEMU guest agent running in the VM" : undefined}>{gb(g.maxdisk)} GB</span>;
                    return <span title={g.diskTotal ? `Filesystems the guest agent reports on; the VM's disks are ${gb(g.maxdisk)} GB` : undefined}>{gb(g.disk)} / {gb(total)} GB<div className="bar thin"><i className={barClass(g.disk / total)} style={{ width: clamp((g.disk / total) * 100) }} /></div></span>;
                  })()}
                </td>
                <td className="num g-io" data-label="Disk · net">
                  {up && g.rates ? <><div><span className="sub">r</span> {rate(g.rates.diskRead)} <span className="sub">w</span> {rate(g.rates.diskWrite)}</div><div className="sub">in {rate(g.rates.netIn)} · out {rate(g.rates.netOut)}</div></> : <span className="sub">—</span>}
                </td>
                <td className="num g-backup" data-label="Last backup">{backupCell(g, maxAgeDays)}</td>
                <td className="num g-up" data-label="Uptime">{up ? span(g.uptime) : "—"}</td>
                {canOperate && <td className="g-do">
                  <div className="actions">
                    {waiting(g.vmid) && <span className="sub" role="status">{waiting(g.vmid)}…</span>}
                    {!g.template && !up && <button className="btn sm" disabled={!!pending || !!waiting(g.vmid)} onClick={() => onAction("start", g)}>{busy("start") ? "…" : g.suspended ? "Wake up" : "Start"}</button>}
                    {!g.template && up && !locked && <button className="btn sm" disabled={!!pending || !!waiting(g.vmid)} onClick={() => onAction("reboot", g)}>{busy("reboot") ? "…" : "Reboot"}</button>}
                    {!g.template && up && !locked && <button className="btn sm danger" disabled={!!pending || !!waiting(g.vmid)} onClick={() => onAction("stop", g)}>{busy("stop") ? "…" : "Stop"}</button>}
                    {!g.template && up && g.consoleUrl && /^https?:\/\//i.test(g.consoleUrl) && <a className="btn sm" href={g.consoleUrl} target="_blank" rel="noopener noreferrer" title="Open the console in Proxmox (you sign in there)">Console</a>}
                    {/* Proxmox does neither of these to a suspended VM */}
                    {!g.template && !g.suspended && <button className="btn sm" disabled={!!pending} title="Take a snapshot" onClick={() => onDialog("snapshot", g)}>Snapshot</button>}
                    {!g.template && !g.suspended && <button className="btn sm" disabled={!!pending} title="Back up now" onClick={() => onDialog("backup", g)}>Backup</button>}
                  </div>
                </td>}
              </tr>
              {more && (
                <tr className="guest-more">
                  <td colSpan={cols}>
                    <div className="guest-more-grid">
                      <div>
                        <div className="cap">Addresses</div>
                        {g.ips && g.ips.length ? g.ips.map((ip) => <div key={ip}>{ip}</div>) : <div className="sub">{!up ? "Not running" : g.type === "qemu" ? "Not known: the QEMU guest agent did not answer" : "None reported"}</div>}
                      </div>
                      <div>
                        <div className="cap">{g.type === "qemu" ? "Filesystems (from the guest agent)" : "Root disk"}</div>
                        {g.fs && g.fs.length ? g.fs.map((f) => (
                          <div key={f.mount} className="fs-row">
                            <span>{f.mount}{f.type ? <span className="sub"> {f.type}</span> : null}</span>
                            <span className="sub">{gb(f.used)} / {gb(f.total)} GB · {pct(f.used / f.total)}</span>
                            <div className="bar thin"><i className={barClass(f.used / f.total)} style={{ width: clamp((f.used / f.total) * 100) }} /></div>
                          </div>
                        )) : typeof g.disk === "number" && g.maxdisk > 0 ? (
                          <div className="fs-row"><span>/</span><span className="sub">{gb(g.disk)} / {gb(g.maxdisk)} GB · {pct(g.disk / g.maxdisk)}</span><div className="bar thin"><i className={barClass(g.disk / g.maxdisk)} style={{ width: clamp((g.disk / g.maxdisk) * 100) }} /></div></div>
                        ) : <div className="sub">{up ? "Not known without the guest agent" : "Not running"}</div>}
                      </div>
                      <div>
                        <div className="cap">Snapshots</div>
                        {snaps.length ? [...snaps].sort((a, b) => (b.time ?? 0) - (a.time ?? 0)).map((x) => {
                          const old = x.time !== null && (Date.now() / 1000 - x.time) / 86400 > OLD_SNAPSHOT_DAYS;
                          return <div key={x.name}>{x.name} <span className={`sub${old ? " warn" : ""}`}>{x.time ? `${day(x.time)} · ${age(x.time)}` : ""}</span>{x.description ? <div className="sub">{x.description}</div> : null}</div>;
                        }) : <div className="sub">{g.snapshots ? "None" : "Not read yet"}</div>}
                      </div>
                      <div>
                        <div className="cap">Activity, last minute</div>
                        {up && g.rates ? (
                          <div className="kv">
                            <span className="sub">Disk read</span><span>{rate(g.rates.diskRead)}</span>
                            <span className="sub">Disk write</span><span>{rate(g.rates.diskWrite)}</span>
                            <span className="sub">Network in</span><span>{rate(g.rates.netIn)}</span>
                            <span className="sub">Network out</span><span>{rate(g.rates.netOut)}</span>
                            {g.memhost ? <><span className="sub">Host memory</span><span>{gb(g.memhost)} GB</span></> : null}
                          </div>
                        ) : <div className="sub">{up ? "Measured after the first minute" : "Not running"}</div>}
                      </div>
                      {g.type === "qemu" && !g.template && (g.limit || limit) && <LimitBlock g={g} act={limit ?? null} busy={!!pending || !!waiting(g.vmid)} />}
                      {onNeedsBackup && !g.template && (
                        <div>
                          <div className="cap">Backup warnings</div>
                          <div className="sub" style={{ marginBottom: 6 }}>{g.backupExcluded ? "Marked as not needing backups" : g.backupCovered ? "In a backup job" : "In no backup job"}</div>
                          <button className="btn sm" disabled={!!pending} onClick={() => onNeedsBackup(g, !!g.backupExcluded)}>{busy("needs-backup") ? "…" : g.backupExcluded ? "Warn about it again" : "Doesn't need backups"}</button>
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {folded > 3 && !wanted && <div className="fold"><button className="btn sm" onClick={() => showAll(!all)}>{all ? "Hide the ones that are off" : `Show ${folded} that are off`}</button>{!all && <span className="sub">off for more than two days</span>}</div>}
    </Section>
  );
}

/** One Proxmox host: processor, memory (with the ZFS cache told apart), disks and the state of its software. */
function NodePanel({ n, instanceId }: { n: PveNode; instanceId: string }) {
  const d = n.details;
  const arc = Math.min(Math.max(0, d?.arc ?? 0), n.mem);
  const used = n.mem - arc;
  const ks = d?.kernelState;
  const certDays = d?.certExpires ? (d.certExpires * 1000 - Date.now()) / 86400_000 : null;
  const p = d?.pressure;
  return (
    <div className="node-panel">
      <div className="node-head">
        <span className={`dot ${n.status}`} />
        <b>{n.node}</b>
        <span className="sub">{n.status === "online" ? `up ${span(n.uptime)}` : n.status}{d?.version ? ` · Proxmox VE ${d.version}` : ""}{d?.bootMode ? ` · ${d.bootMode} boot` : ""}</span>
        {ks?.rebootNeeded && <span className="tag warn" title="A newer kernel is installed; it is used after the next restart">restart for new kernel</span>}
      </div>
      <div className="node-grid">
        <div className="stat">
          <div className="label">Processor</div>
          <div className="value">{pct(n.cpu)}</div>
          <Spark instanceId={instanceId} metric={`cpu:${n.node}`} unit="%" />
          {d?.loadavg && <div className="sub">Load {d.loadavg.map((l) => l.toFixed(2)).join(" · ")}</div>}
          {d?.cpuModel && <div className="sub">{d.cpuModel.replace(/\(R\)|\(TM\)|CPU /g, "").replace(/\s+/g, " ").trim()}{d.cpus ? ` · ${d.cpus} threads` : ""}</div>}
          {p && p.cpu >= 1 && <div className={`sub${p.cpu >= 20 ? " warn" : ""}`}>Something waited for the processor {p.cpu.toFixed(1)}% of the time</div>}
        </div>
        <div className="stat">
          <div className="label">Memory</div>
          <div className="value">{gb(used)} <span className="sub">of {gb(n.maxmem)} GB in use</span></div>
          <div className="bar split" title={arc ? `Programs ${gb(used)} GB, ZFS cache ${gb(arc)} GB, free ${gb(n.maxmem - n.mem)} GB` : undefined}>
            <i className={barClass(used / n.maxmem)} style={{ width: pct(used / n.maxmem) }} />
            {arc > 0 && <i className="cache" style={{ width: pct(arc / n.maxmem) }} />}
          </div>
          {arc > 0 && <div className="sub legend"><span><span className="key" /> programs</span><span><span className="key cache" /> ZFS cache {gb(arc)} GB, handed back when needed</span></div>}
          {d?.swap && d.swap.total > 0 && (
            <>
              <div className={`sub${d.swap.used / d.swap.total >= 0.5 ? " warn" : ""}`} style={{ marginTop: 6 }}>Swap {gb(d.swap.used)} / {gb(d.swap.total)} GB{d.swap.used / d.swap.total >= 0.5 ? ": memory has been short" : ""}</div>
              <div className="bar thin"><i className={barClass(d.swap.used / d.swap.total)} style={{ width: clamp((d.swap.used / d.swap.total) * 100) }} /></div>
            </>
          )}
          {d?.ksmShared ? <div className="sub" style={{ marginTop: 6 }} title="Kernel same-page merging: identical memory pages of different VMs are kept once">{gb(d.ksmShared)} GB saved by sharing identical pages</div> : null}
        </div>
        <div className="stat">
          <div className="label">Disks</div>
          <div className="value">{typeof d?.ioWait === "number" ? `${(d.ioWait * 100).toFixed(1)}%` : "—"} <span className="sub">IO delay</span></div>
          <div className="sub" style={{ marginTop: 6 }}>Root disk {gb(n.disk)} / {gb(n.maxdisk)} GB</div>
          <div className="bar thin"><i className={barClass(n.disk / n.maxdisk)} style={{ width: pct(n.disk / n.maxdisk) }} /></div>
          {p && <div className={`sub${p.io >= 10 ? " warn" : ""}`} style={{ marginTop: 6 }}>Something waited for the disks {p.io.toFixed(1)}% of the time</div>}
          {p && p.mem >= 1 && <div className="sub warn">and for memory {p.mem.toFixed(1)}% of the time</div>}
        </div>
        <div className="stat">
          <div className="label">Software</div>
          <div className="value" style={{ fontSize: 16 }}>{ks?.running ? `Kernel ${ks.running}` : d?.kernel ? d.kernel.split(" ").slice(0, 2).join(" ") : d?.version ? `Proxmox VE ${d.version}` : "—"}</div>
          {ks?.rebootNeeded && ks.installed && <div className="sub warn">{ks.installed} is installed and starts with the next restart</div>}
          {d?.updates && <div className={`sub${d.updates.list.some((u) => /kernel/.test(u.pkg)) ? " warn" : ""}`}>{d.updates.count ? `${d.updates.count} update${d.updates.count === 1 ? "" : "s"} available${d.updates.list.some((u) => /kernel/.test(u.pkg)) ? ", a kernel among them" : ""}` : "No updates waiting"}</div>}
          {certDays !== null && <div className={`sub${certDays < 30 ? " warn" : ""}`} title={d?.certName ?? undefined}>Web certificate valid until {day(d!.certExpires!)}</div>}
          {d?.subscription && d.subscription !== "active" && <div className="sub">{d.subscription === "notfound" ? "No subscription: community updates" : `Subscription ${d.subscription}`}</div>}
        </div>
      </div>
    </div>
  );
}

const gbFree = (s: Storage) => ((s.total - s.used) / 1024 ** 3).toFixed(0);

function GuestDialog({ instanceId, kind, guest, storages, onClose, onDone }: {
  instanceId: string; kind: "snapshot" | "backup"; guest: PveGuest; storages: Storage[]; onClose: () => void; onDone: (msg: string) => void;
}) {
  const targets = storages.filter((s) => s.content.includes("backup") && s.status === "available" && (s.node === guest.node || s.shared));
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [storage, setStorage] = useState(targets[0]?.name ?? "");
  const [mode, setMode] = useState("snapshot");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = `${guest.name} (${guest.type === "qemu" ? "VM" : "CT"} ${guest.vmid})`;
  const chosen = targets.find((s) => s.name === storage);
  const fullness = chosen && chosen.total ? chosen.used / chosen.total : 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const base = { node: guest.node, type: guest.type, vmid: guest.vmid };
    try {
      if (kind === "snapshot") {
        const res = (await api.action(instanceId, "snapshot", { ...base, ...(name.trim() ? { name: name.trim() } : {}), ...(description.trim() ? { description: description.trim() } : {}) })).result as { snapshot?: string };
        onDone(`Snapshot "${res.snapshot}" of ${label} started — see Recent tasks for progress`);
      } else {
        await api.action(instanceId, "backup", { ...base, storage, mode });
        onDone(`Backup of ${label} started on ${storage} — see Recent tasks for progress`);
      }
    } catch (err) {
      // Show Proxmox's explanation without the internal request line.
      setError((err instanceof Error ? err.message : String(err)).replace(/^proxmox \w+ \S+ -> \d+ /, ""));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal label={kind === "snapshot" ? "Take a snapshot" : "Back up now"} onClose={onClose}>
      <form className="dialog stack" onSubmit={submit}>
        <div>
          <h2>{kind === "snapshot" ? "Take a snapshot" : "Back up now"}</h2>
          <div className="sub">{label} on {guest.node}</div>
        </div>
        {kind === "snapshot" ? (
          <>
            <label className="stack" style={{ gap: 4 }}><span className="sub">Name (optional)</span>
              <input className="field" value={name} placeholder="automatic: lumina-date-time" maxLength={40} autoFocus onChange={(e) => setName(e.target.value)} /></label>
            <label className="stack" style={{ gap: 4 }}><span className="sub">Description (optional)</span>
              <input className="field" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} /></label>
            <div className="hint">{guest.type === "qemu" ? "Disk state only; the running memory is not included. " : ""}Snapshots live on the same storage as the guest, so they are not a replacement for a backup.</div>
          </>
        ) : targets.length === 0 ? (
          <div className="error">No backup storage is available on {guest.node}. Add a storage with the "VZDump backup file" content type in Proxmox first.</div>
        ) : (
          <>
            <label className="stack" style={{ gap: 4 }}><span className="sub">Store the backup on</span>
              <select className="field" value={storage} onChange={(e) => setStorage(e.target.value)}>
                {targets.map((s) => <option key={s.id} value={s.name}>{s.name} — {Math.round((s.used / s.total) * 100)}% used, {gbFree(s)} GB free</option>)}
              </select></label>
            {fullness >= 0.9 && <div className="error">This storage is {Math.round(fullness * 100)}% full. A backup of this guest could fill it.</div>}
            <label className="stack" style={{ gap: 4 }}><span className="sub">Mode</span>
              <select className="field" value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="snapshot">Snapshot — no downtime (recommended)</option>
                <option value="suspend">Suspend — brief pause while copying</option>
                <option value="stop">Stop — shuts the guest down, then restarts it</option>
              </select></label>
            {mode !== "snapshot" && guest.status === "running" && <div className="error">This will interrupt {guest.name} while the backup runs.</div>}
          </>
        )}
        {error && <div className="error">{error}</div>}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || (kind === "backup" && targets.length === 0)}>{busy ? "Starting…" : kind === "snapshot" ? "Take snapshot" : "Start backup"}</button>
        </div>
      </form>
    </Modal>
  );
}

const zfsDot = (state: string | null) => (state === null || state === "ONLINE" || state === "AVAIL" ? "up" : state === "DEGRADED" ? "degraded" : "down");

/** The same picture as `zpool status`: each pool, how full it is, what it is doing, and its disks with their error counts. */
function ZfsSection({ id, pools }: { id: string; pools: ZfsPool[] }) {
  if (!pools.length) return null;
  const bad = pools.filter((p) => p.health !== "ONLINE" || p.problems.length > 0 || (p.errors && !/no known data errors/i.test(p.errors))).length;
  const busy = pools.filter((p) => p.activity).length;
  return (
    <Section id={id} title="ZFS pools" count={pools.length} meta={[bad ? `${bad} need attention` : "all healthy", busy ? `${busy} busy` : ""].filter(Boolean).join(" · ")} defaultCollapsed={!bad && !busy}>
      {pools.map((p) => {
        const used = p.size > 0 ? p.alloc / p.size : 0;
        const dataErrors = p.errors && !/no known data errors/i.test(p.errors);
        return (
          <div key={`${p.node}/${p.name}`} className="zfs-pool">
            <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
              <span className={`dot ${zfsDot(p.health)}`} />
              <b>{p.name}</b>
              <span className="tag">{p.health}</span>
              <span className="sub">{p.node} · {gb(p.alloc)} / {gb(p.size)} GB ({pct(used)}){p.frag !== null ? ` · ${p.frag}% fragmented` : ""}</span>
            </div>
            <div className="bar" style={{ margin: "6px 0" }}><i className={barClass(used)} style={{ width: pct(used) }} /></div>
            {p.activity && (
              <div style={{ color: p.activity.kind === "resilver" ? "var(--warn)" : undefined }}>
                {p.activity.kind === "resilver" ? "Resilvering (rebuilding onto a disk)" : "Scrubbing (checking every block)"}
                {p.activity.percent !== null ? ` · ${p.activity.percent}% done` : ""}{p.activity.eta ? ` · ${p.activity.eta} to go` : ""}
                {p.activity.percent !== null && <div className="bar" style={{ margin: "4px 0" }}><i style={{ width: `${Math.min(100, p.activity.percent)}%` }} /></div>}
              </div>
            )}
            {!p.activity && p.scan && <div className="sub">Last check: {p.scan}</div>}
            {p.status && <div className="error" style={{ margin: "6px 0" }}>{p.status}{p.action ? ` What to do: ${p.action}` : ""}</div>}
            {dataErrors && <div className="error" style={{ margin: "6px 0" }}>{p.errors}</div>}
            {p.devices.length > 0 && (
              <table>
                <thead><tr><th></th><th>Device</th><th>State</th><th className="num">Read</th><th className="num">Write</th><th className="num">Checksum</th></tr></thead>
                <tbody>
                  {p.devices.filter((v) => v.kind !== "pool").map((v, i) => (
                    <tr key={i}>
                      <td><span className={`dot ${zfsDot(v.state)}`} /></td>
                      <td style={{ paddingLeft: 8 + Math.max(0, v.depth - 1) * 16 }} className={v.kind === "disk" ? "sub" : undefined}>{v.name}{v.note ? <small className="warn"> {v.note}</small> : null}</td>
                      <td style={{ color: v.state && !/^(ONLINE|AVAIL)$/.test(v.state) ? "var(--bad)" : undefined }}>{v.state ?? "—"}</td>
                      {[v.read, v.write, v.cksum].map((n, k) => <td key={k} className="num" style={{ color: n > 0 ? "var(--warn)" : undefined }}>{n}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
    </Section>
  );
}

export function ProxmoxCard(props: CardProps) {
  const { instance } = props;
  const { notify, can, alertsFor } = useLumina();
  const track = useConfirmed(instance);
  const crashed = new Set(alertsFor(instance.instanceId).filter((a) => a.severity !== "info" && a.key.startsWith("guest-stopped:")).map((a) => a.key.slice("guest-stopped:".length)));
  const data = { ...EMPTY, ...((instance.data ?? {}) as Partial<ProxmoxData>) };
  const [pending, setPending] = useState<string | null>(null);
  const forecasts = useForecasts();
  const [dialog, setDialog] = useState<{ kind: "snapshot" | "backup"; guest: PveGuest } | null>(null);
  const [timing, setTiming] = useState<{ guest: LimitGuest; forDeleting?: boolean } | null>(null);
  const sid = (name: string) => `proxmox:${instance.instanceId}:${name}`;

  /** Leave one guest out of the backup warnings, or watch it again: the list of IDs in this device's settings. */
  async function needsBackup(g: PveGuest, needed: boolean) {
    setPending(`${g.vmid}:needs-backup`);
    try {
      const c = await api.getConfig(instance.instanceId);
      const ids = String(c.config.backupExclude ?? "").split(/[,\s]+/).filter((x) => x && x !== String(g.vmid));
      if (!needed) ids.push(String(g.vmid));
      await api.updateInstance(instance.instanceId, { ...c.config, backupExclude: ids.join(", ") });
      notify(needed ? `Backup warnings include ${g.name} again` : `${g.name} is left out of the backup warnings`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setPending(null);
    }
  }

  /** One click for a whole Proxmox: stop (or resume) warning about guests without a recent backup, for example on a test server. */
  async function backupWarnings(on: boolean) {
    const days = data.backupPolicy?.maxAgeDays ?? 0;
    if (!on && !(await ask({ title: `Stop warning about missing backups on ${instance.instanceId}?`, body: <span>Its alerts about old and missing backups are closed. Failed backup jobs are still reported.</span>, confirm: "Turn off" }))) return;
    setPending("backup-warnings");
    try {
      const c = await api.getConfig(instance.instanceId);
      await api.updateInstance(instance.instanceId, { ...c.config, backupMaxAgeDays: on ? (days > 0 ? days : 8) : 0 });
      notify(on ? "Backup warnings are on again" : "Backup warnings are off for this Proxmox");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setPending(null);
    }
  }

  const runs = (vmid: number) => (d: unknown) => ((d as ProxmoxData | null)?.guests ?? []).some((x) => x.vmid === vmid && x.status === "running");
  const limitDo = limitActions(instance.instanceId, notify, (guest, forDeleting) => setTiming({ guest, forDeleting }), track.expect);
  const wakes = (g: LimitGuest) => track.expect(String(g.vmid), { doing: "waking up", success: `${g.name} is running again`, done: runs(g.vmid) }, 1800);

  async function run(op: "start" | "stop" | "reboot", g: PveGuest) {
    const verb = op === "stop" ? "Stop" : "Reboot";
    if (op === "start" && isAsleep(g) && !(await confirmWake(g))) return;
    if (op !== "start" && !(await confirmTyped(`${verb} ${g.name} (${g.type === "qemu" ? "VM" : "CT"} ${g.vmid}) on ${g.node}?`, g.name, `${verb} guest`,
      <span>It has been running for {span(g.uptime)}. {op === "stop" ? "Stopping cuts it off without shutting its system down, and it stays off until someone starts it." : "It is unavailable while it restarts."}</span>))) return;
    setPending(`${g.vmid}:${op}`);
    try {
      await api.action(instance.instanceId, op, { node: g.node, type: g.type, vmid: g.vmid, ...(op === "start" && g.suspended && g.limit?.clock !== false ? { clock: true } : {}) });
      if (op === "start" && g.suspended) { notify(`${g.name} is waking up`); wakes(g); return; }
      notify(`${op} sent to ${g.name}`);
      const find = (d: unknown) => ((d as ProxmoxData | null)?.guests ?? []).find((x) => x.vmid === g.vmid && x.node === g.node);
      track.expect(String(g.vmid), {
        doing: op === "start" ? "starting" : op === "stop" ? "stopping" : "rebooting",
        success: `${g.name} ${op === "start" ? "is running" : op === "stop" ? "has stopped" : "has restarted"}`,
        done: (d) => { const x = find(d); return !!x && (op === "start" ? x.status === "running" : op === "stop" ? x.status !== "running" : x.status === "running" && x.uptime < g.uptime); },
      }, op === "reboot" ? 300 : 120);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setPending(null);
    }
  }

  const nodes = data.nodes.filter((n) => typeof n.maxmem === "number");
  const hasSmart = data.disks.some((d) => d.smart);
  const updates = nodes.flatMap((n) => (n.details?.updates?.list ?? []).map((u) => ({ ...u, node: n.node })));
  const vms = data.guests.filter((g) => g.type === "qemu");
  const cts = data.guests.filter((g) => g.type === "lxc");

  return (
    <CardShell {...props} tag="Proxmox VE" historyPrefer={nodes[0] ? [`cpu:${nodes[0].node}`] : undefined}>
      {data.nodes.length === 0 && <div className="empty">No data yet — check credentials or wait for the first poll.</div>}

      {data.nodes.length > 0 && nodes.length === 0 && (
        <div className="error">
          Connected, but the API token has no permissions. In Proxmox, grant the token's user a role (e.g. PVEAuditor or
          PVEAdmin) at path / with Propagate ticked, and do the same for the token if Privilege Separation is on.
        </div>
      )}

      {data.cluster && (
        <div className="sub" style={{ marginBottom: 8 }}>
          <span className={`dot ${data.cluster.quorate ? "up" : "down"}`} style={{ marginRight: 6 }} />
          Cluster <b>{data.cluster.name}</b> · {data.cluster.quorate ? "quorate" : "NO QUORUM"} · {data.cluster.nodes} node{data.cluster.nodes === 1 ? "" : "s"}
        </div>
      )}

      {data.warnings.length > 0 && (
        <div className="error" title={data.warnings.join("\n")}>
          Some data is unavailable (token lacks permission?): {data.warnings.map((w) => w.split(":")[0]).join(", ")}
        </div>
      )}

      {nodes.map((n) => <NodePanel key={n.node} n={n} instanceId={instance.instanceId} />)}

      {can.admin && data.backupPolicy && (vms.length > 0 || cts.length > 0) && (
        <div className="sub" style={{ marginBottom: 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {data.backupPolicy.maxAgeDays > 0
            ? <>Backup warnings are on (older than {data.backupPolicy.maxAgeDays} days).<button className="btn sm" disabled={pending === "backup-warnings"} onClick={() => void backupWarnings(false)}>Turn off for this Proxmox</button></>
            : <>Backup warnings are off for this Proxmox.<button className="btn sm" disabled={pending === "backup-warnings"} onClick={() => void backupWarnings(true)}>Turn on</button></>}
        </div>
      )}
      {vms.length > 0 && <GuestTable manyNodes={data.nodes.length > 1} id={sid("vms")} title="Virtual machines" guests={vms} pending={pending} maxAgeDays={data.backupPolicy?.maxAgeDays ?? 0} canOperate={can.operate} locked={instance.protected === true || isStale(instance)} crashed={crashed} waiting={(v) => track.waiting(String(v))} onAction={run} onDialog={(kind, guest) => setDialog({ kind, guest })} onNeedsBackup={can.admin ? (g, needed) => void needsBackup(g, needed) : undefined} limit={can.admin ? limitDo : undefined} />}
      {cts.length > 0 && <GuestTable manyNodes={data.nodes.length > 1} id={sid("cts")} title="Containers" guests={cts} pending={pending} maxAgeDays={data.backupPolicy?.maxAgeDays ?? 0} canOperate={can.operate} locked={instance.protected === true || isStale(instance)} crashed={crashed} waiting={(v) => track.waiting(String(v))} onAction={run} onDialog={(kind, guest) => setDialog({ kind, guest })} onNeedsBackup={can.admin ? (g, needed) => void needsBackup(g, needed) : undefined} />}

      {data.storage.length > 0 && (
        <Section id={sid("storage")} holds="storage:" title="Storage" count={data.storage.length}>
          <table>
            <thead><tr><th></th><th>Name</th><th>Node</th><th>Type</th><th>Content</th><th className="num">Usage</th><th>Forecast</th></tr></thead>
            <tbody>
              {data.storage.map((s) => {
                const ratio = s.total ? s.used / s.total : 0;
                return (
                  <tr key={s.id} data-row={`storage:${s.name}@${s.node}`}>
                    <td><span className={`dot ${s.status === "available" ? "up" : "down"}`} /></td>
                    <td>{s.name}{s.shared && <span className="tag" style={{ marginLeft: 6 }}>shared</span>}</td>
                    <td className={data.nodes.length > 1 ? undefined : "opt"}>{s.node}</td>
                    <td className="opt"><span className="tag">{s.kind}</span></td>
                    <td className="sub opt">{s.content.join(", ")}</td>
                    <td className="num" style={{ minWidth: 190 }}>
                      {size(s.used)} / {size(s.total)} · {pct(ratio)}
                      <div className="bar"><i className={barClass(ratio)} style={{ width: clamp(ratio * 100) }} /></div>
                    </td>
                    <td className="sub">{(() => { const f = forecastText(forecasts.get(`${s.name}@${s.node}`), true); return f ? <span style={{ color: f.warn ? "var(--warn)" : undefined }}>{f.text}</span> : "—"; })()}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Section>
      )}

      <ZfsSection id={sid("zfs")} pools={data.zfs ?? []} />

      {data.disks.length > 0 && (
        <Section id={sid("disks")} holds="disk:" title="Disks (SMART)" count={data.disks.length} meta={[`${data.disks.filter((d) => healthDot(d.health) === "down").length} failing`, data.disks.some((d) => (d.smart?.defects ?? 0) > 0) ? `${data.disks.filter((d) => (d.smart?.defects ?? 0) > 0).length} with bad sectors` : ""].filter(Boolean).join(" · ")} defaultCollapsed={data.disks.every((d) => healthDot(d.health) !== "down" && !(d.smart?.defects ?? 0) && !(d.wearout !== null && d.wearout <= 20))}>
          <table>
            <thead><tr><th></th><th>Device</th><th>Node</th><th>Model</th>{data.disks.some((d) => d.serial) && <th>Serial</th>}<th>Type</th><th className="num">Size</th><th className="num" title="SSD life left, as SMART reports it (100% is new)">SSD life left</th>{hasSmart && <><th className="num">Powered on</th><th className="num">Temp</th><th className="num" title="Sectors the disk has replaced with spares (grown defects, reallocated or pending sectors). A rising number means it is wearing out.">Bad sectors</th><th className="num" title="Total written over the disk's life">Written</th></>}<th>Used by</th></tr></thead>
            <tbody>
              {data.disks.map((d) => (
                <tr key={`${d.node}-${d.dev}`} data-row={`disk:${d.dev}@${d.node}`}>
                  <td><span className={`dot ${healthDot(d.health)}`} title={d.health ?? "unknown"} /></td>
                  <td>{d.dev}</td>
                  <td>{d.node}</td>
                  <td>{d.model ?? "—"}{/LOGICAL VOLUME|PERC|MegaRAID/i.test(d.model ?? "") ? <div className="sub" style={{ whiteSpace: "normal" }}>a hardware RAID volume: the health of the drives inside it is on the server's iLO card ("Drive health")</div> : null}</td>
                  {data.disks.some((x) => x.serial) && <td className="sub">{d.serial ?? "—"}</td>}
                  <td><span className="tag">{d.kind ?? "?"}</span></td>
                  <td className="num">{size(d.sizeBytes)}</td>
                  <td className={`num${d.wearout !== null && d.wearout <= 20 ? " warn" : ""}`}>{d.wearout !== null ? `${d.wearout}%` : "—"}</td>
                  {hasSmart && <>
                    <td className="num">{d.smart?.powerOnHours != null ? <span title={`${d.smart.powerOnHours.toLocaleString()} hours`}>{hours(d.smart.powerOnHours)}</span> : "—"}</td>
                    <td className={`num${(d.smart?.tempC ?? 0) >= 55 ? " warn" : ""}`}>{d.smart?.tempC != null ? `${d.smart.tempC}°C` : "—"}</td>
                    <td className={`num${Math.max(d.smart?.defects ?? 0, d.smart?.pending ?? 0, d.smart?.uncorrected ?? 0) >= 10 ? " warn" : ""}`}>{d.smart?.defects != null ? d.smart.defects : "—"}{d.smart?.pending ? <div className="sub" title="Sectors that could not be read and wait to be replaced">{d.smart.pending} waiting</div> : null}{d.smart?.uncorrected ? <div className="sub" title="Reads the disk could not recover">{d.smart.uncorrected} unreadable</div> : null}<Rise trend={d.smartTrend} name="defects" /></td>
                    <td className="num">{d.smart?.writtenTB != null ? `${d.smart.writtenTB} TB` : "—"}</td>
                  </>}
                  <td className="sub">{d.usedBy ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {updates.length > 0 && (
        <Section id={sid("updates")} title="Updates" count={updates.length} meta={updates.some((u) => /kernel/.test(u.pkg)) ? "includes a kernel: restart after installing" : undefined} defaultCollapsed>
          <table>
            <thead><tr><th>Package</th>{nodes.length > 1 && <th>Node</th>}<th>Installed</th><th>New</th><th>From</th></tr></thead>
            <tbody>
              {updates.map((u) => (
                <tr key={`${u.node}-${u.pkg}`}>
                  <td>{u.pkg}{/kernel/.test(u.pkg) && <span className="tag warn" style={{ marginLeft: 6 }}>kernel</span>}</td>
                  {nodes.length > 1 && <td>{u.node}</td>}
                  <td className="sub">{u.from ?? "new"}</td>
                  <td>{u.to}</td>
                  <td className="sub">{u.origin ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="hint">Install them in Proxmox under the node's Updates. Lumina only reads this list.</div>
        </Section>
      )}

      {data.network.length > 0 && (
        <Section id={sid("network")} title="Network" count={data.network.length} defaultCollapsed>
          <table>
            <thead><tr><th></th><th>Interface</th><th>Node</th><th>Type</th><th>Address</th><th>Gateway</th><th>Ports</th></tr></thead>
            <tbody>
              {data.network.map((i) => (
                <tr key={`${i.node}-${i.iface}`}>
                  <td><span className={`dot ${i.active ? "up" : "unknown"}`} /></td>
                  <td>{i.iface}{i.comment && <span className="sub"> · {i.comment}</span>}</td>
                  <td>{i.node}</td>
                  <td><span className="tag">{i.kind}</span></td>
                  <td>{i.address ?? "—"}</td>
                  <td>{i.gateway ?? "—"}</td>
                  <td className="sub">{i.ports ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {data.backups.length > 0 && (
        <Section id={sid("backups")} title="Backup jobs" count={data.backups.length} defaultCollapsed>
          <table>
            <thead><tr><th></th><th>Schedule</th><th>Storage</th><th>Mode</th><th>Targets</th></tr></thead>
            <tbody>
              {data.backups.map((b) => (
                <tr key={b.id}>
                  <td><span className={`dot ${b.enabled ? "up" : "unknown"}`} /></td>
                  <td>{b.schedule || "—"}</td>
                  <td>{b.storage ?? "—"}</td>
                  <td><span className="tag">{b.mode ?? "?"}</span></td>
                  <td className="sub" style={{ whiteSpace: "normal" }}>{b.target}{b.comment ? ` · ${b.comment}` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {data.tasks.length > 0 && (
        <Section id={sid("tasks")} title="Recent tasks" count={data.tasks.length} defaultCollapsed>
          <table>
            <thead><tr><th></th><th>Started</th><th>Node</th><th>User</th><th>Task</th><th className="num">Duration</th><th>Status</th></tr></thead>
            <tbody>
              {data.tasks.map((t, i) => (
                <tr key={`${t.start}-${i}`}>
                  <td><span className={`dot ${taskDot(t.status)}`} /></td>
                  <td>{when(t.start)}</td>
                  <td>{t.node}</td>
                  <td>{t.user}</td>
                  <td>{t.type}{t.id ? ` ${t.id}` : ""}</td>
                  <td className="num">{t.end ? span(t.end - t.start) : "…"}</td>
                  <td className="sub" style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis" }}>{t.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {data.log.length > 0 && (
        <Section id={sid("log")} title="Cluster log" count={data.log.length} defaultCollapsed>
          <table>
            <thead><tr><th>Time</th><th>Node</th><th>User</th><th>Service</th><th>Message</th></tr></thead>
            <tbody>
              {data.log.map((l, i) => (
                <tr key={`${l.time}-${i}`}>
                  <td>{when(l.time)}</td>
                  <td>{l.node}</td>
                  <td>{l.user}</td>
                  <td><span className="tag">{l.tag}</span></td>
                  <td className="sub" style={{ whiteSpace: "normal" }}>{l.msg}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {data.ha.length > 0 && (
        <Section id={sid("ha")} title="High availability" count={data.ha.length} defaultCollapsed>
          <table>
            <thead><tr><th></th><th>Item</th><th>Type</th><th>Node</th><th>Status</th></tr></thead>
            <tbody>
              {data.ha.map((h) => (
                <tr key={h.id}>
                  <td><span className={`dot ${healthDot(h.status.startsWith("OK") || /active|started|idle/i.test(h.status) ? "OK" : h.status)}`} /></td>
                  <td>{h.id}</td>
                  <td><span className="tag">{h.type}</span></td>
                  <td>{h.node ?? "—"}</td>
                  <td className="sub">{h.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {data.pools.length > 0 && (
        <Section id={sid("pools")} title="Resource pools" count={data.pools.length} defaultCollapsed>
          <table>
            <thead><tr><th>Pool</th><th>Comment</th></tr></thead>
            <tbody>{data.pools.map((p) => <tr key={p.id}><td>{p.id}</td><td className="sub">{p.comment || "—"}</td></tr>)}</tbody>
          </table>
        </Section>
      )}
      {timing && <LimitDialog instanceId={instance.instanceId} guest={timing.guest} forDeleting={timing.forDeleting} onClose={() => setTiming(null)} onDone={(msg, woken) => { const g = timing.guest; setTiming(null); notify(msg); if (woken) wakes(g); }} onRemove={limitDo.remove} />}
      {dialog && (
        <GuestDialog
          instanceId={instance.instanceId}
          kind={dialog.kind}
          guest={dialog.guest}
          storages={data.storage}
          onClose={() => setDialog(null)}
          onDone={(msg) => { setDialog(null); notify(msg); }}
        />
      )}
    </CardShell>
  );
}
