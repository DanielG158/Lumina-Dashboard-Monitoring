import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, type GuestClock, type LimitCheck, type LimitMail, type LimitView, type SpanUnit, type TimeSpan } from "../api";
import { useLumina } from "../context";
import { confirmTyped } from "../confirm";
import { clockTime } from "../format";
import { ask, Modal } from "./Dialog";

/**
 * Time limits of VMs. When its time is over a VM is suspended to disk, and after a grace period Lumina asks whether to delete it.
 * What is shown here comes with the device's data, so it is also there on a Lumina that only watches this one.
 */

export interface LimitGuest {
  vmid: number; name: string; type: "qemu" | "lxc"; status: string; node: string; template: boolean; maxdisk: number;
  /** its memory is on disk and it is switched off */
  suspended?: boolean;
  limit?: LimitView;
  /** what Lumina's account in Proxmox may do with it (admins; null: not known); `clock`: it can be set, by Proxmox or by Lumina */
  may?: { suspend: boolean; remove: boolean; clock?: boolean | null } | null;
  setup?: { agent?: boolean | null } | null;
  /** what came of its clock after it was woken */
  clock?: GuestClock | null;
  lastBackup?: number | null; backupKnown?: "files" | "history" | null; backupCovered?: boolean;
  snapshots?: unknown[] | null;
}

const date = (s: number) => new Date(s * 1000).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
const gb = (b: number) => `${(b / 1024 ** 3).toFixed(b < 10 * 1024 ** 3 ? 1 : 0)} GB`;
const err = (e: unknown) => (e instanceof Error ? e.message : String(e));
const spanText = (n: number, u: SpanUnit) => `${n} ${n === 1 ? u.slice(0, -1) : u}`;
const dayNumber = (s: number) => Math.floor((s - new Date(s * 1000).getTimezoneOffset() * 60) / 86_400);
const daysLeft = (s: number) => dayNumber(s) - dayNumber(Date.now() / 1000);
const inDays = (s: number) => { const n = daysLeft(s); return n <= 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`; };
/** "a, b and c" */
const list = (l: string[]) => { const x = l.filter(Boolean); return x.length > 1 ? `${x.slice(0, -1).join(", ")} and ${x[x.length - 1]}` : x[0]; };
const vm = (g: LimitGuest) => `${g.name} (VM ${g.vmid})`;
const asleep = (l: LimitView | undefined) => !!l && ["suspended", "ask", "kept"].includes(l.state);
/** somebody started it a moment ago, and Lumina has not worked out yet until when it may run */
const upAgain = (g: LimitGuest) => asleep(g.limit) && g.status === "running" && !g.suspended;
const WARNED = [14, 3, 1];
/** "The owner and the admins are reminded 14, 3 and 1 days before", or what is left of that for a short time */
const warnedText = (endsAt: number, owner: boolean) => { const l = WARNED.filter((n) => n < daysLeft(endsAt)); return l.length ? `${owner ? "The owner and the admins are reminded" : "The admins are reminded"} ${l.length > 1 ? `${l.slice(0, -1).join(", ")} and ` : ""}${l[l.length - 1]} ${l.length > 1 || l[0] > 1 ? "days" : "day"} before. ` : ""; };

/** The state in two or three words, for a tag next to the name. */
function short(g: LimitGuest): { text: string; warn?: boolean; title?: string } | null {
  const l = g.limit;
  if (!l) return g.suspended ? { text: "suspended", title: "Its memory is on disk. It carries on where it was when it is started" } : null;
  if (upAgain(g)) return { text: "started again", warn: true, title: "Its time was over. It runs for 7 days unless an admin gives it more" };
  switch (l.state) {
    case "suspending": return { text: "being suspended" };
    case "deleting": return { text: "being deleted" };
    case "suspended": return { text: g.suspended ? "suspended" : "time over", title: `Its time was over on ${date(l.endsAt)}. On ${date(l.askAt ?? 0)} Lumina asks whether to delete it` };
    case "kept": return { text: g.suspended ? "suspended, kept" : "kept", title: "An admin chose to keep it" };
    case "ask": return { text: "delete or keep?", warn: true, title: "Its grace period is over" };
    default: return l.problem && l.endsAt < Date.now() / 1000 ? { text: "not suspended yet", warn: true, title: l.problem } : { text: `until ${date(l.endsAt)}`, warn: l.woke || daysLeft(l.endsAt) <= 3, title: `Time limit: it is suspended ${inDays(l.endsAt)}` };
  }
}
export function LimitTag({ g }: { g: LimitGuest }) {
  const s = short(g);
  return s && <span className={`tag${s.warn ? " warn" : ""}`} style={{ marginLeft: 6 }} title={s.title}>{s.text}</span>;
}

/** What it says and what comes next, in one or two sentences. */
function words(g: LimitGuest): { head: string; next: string } {
  const l = g.limit;
  if (!l) return { head: "Permanent", next: g.suspended ? "It was suspended by hand." : "It is never suspended by itself." };
  const grace = spanText(l.graceAmount, l.graceUnit);
  const since = `${g.suspended ? "Suspended" : "Off"} since ${l.sleptAt ? date(l.sleptAt) : "?"}`;
  if (upAgain(g)) return { head: "Started again", next: "Its time was over. It runs for 7 days, unless an admin gives it more time." };
  switch (l.state) {
    case "suspending": return { head: "Being suspended", next: "Its memory is written to disk. With a lot of memory that takes a few minutes." };
    case "deleting": return { head: "Being deleted", next: "" };
    case "suspended": return { head: since, next: `${g.suspended ? "Everything in it is kept." : "Somebody had switched it off before its time was over."} On ${date(l.askAt!)} Lumina asks whether to delete it.` };
    case "kept": return { head: since, next: "It was decided to keep it, so nobody is asked again." };
    case "ask": return { head: "Delete it or keep it?", next: `${since}, and its grace period of ${grace} is over. Nothing is deleted until an admin decides.` };
    default: return {
      head: `Until ${date(l.endsAt)}, ${clockTime(l.endsAt)}`,
      next: `${l.woke ? "It was started again after its time was over. " : ""}It is suspended ${inDays(l.endsAt)}, and ${grace} later Lumina asks whether to delete it.`,
    };
  }
}

const howLong = (s: number) => { const [n, u] = s >= 2 * 86_400 ? [s / 86_400, "days"] : s >= 2 * 3600 ? [s / 3600, "hours"] : s >= 120 ? [s / 60, "minutes"] : [s, Math.round(s) === 1 ? "second" : "seconds"]; return `${Math.round(n)} ${u}`; };
const STALE = "Check its clock afterwards: it goes on from the time it was suspended.";
/** What came of its clock after it was woken. */
function ClockLine({ g }: { g: LimitGuest }) {
  const c = g.clock;
  if (!c) return null;
  const good = c.state === "right" || c.state === "setting";
  return (
    <div className={`sub${good ? "" : " warn"}`}>
      {c.state === "setting" ? "Its clock is being set right."
        : c.state === "right" ? (c.behind ? `Its clock was ${howLong(c.behind)} behind and was set right.` : "Its clock shows the right time.")
        : c.state === "held" ? "It is paused. Lumina set its clock, and Proxmox does not let it go on yet. Lumina keeps asking; Resume in Proxmox does the same."
        : c.state === "wrong" ? `Its clock is ${howLong(c.behind ?? 0)} behind, and Lumina could not set it: ${c.why}.`
        : `Check its clock: it may still go on from the time it was suspended. Lumina can neither see nor set it: ${c.why}.`}
    </div>
  );
}

export interface LimitActions { edit: (g: LimitGuest, forDeleting?: boolean) => void; suspend: (g: LimitGuest) => void; keep: (g: LimitGuest) => void; remove: (g: LimitGuest) => void }
type Expect = (key: string, w: { doing: string; done: (d: unknown) => boolean; success: string; failed?: (d: unknown) => string | null }, seconds?: number) => void;

/** What an admin can do with the limit of a VM. `expect` follows it until the device shows the result. */
export function limitActions(instanceId: string, notify: (msg: string, bad?: boolean) => void, open: LimitActions["edit"], expect?: Expect): LimitActions {
  const find = (d: unknown, g: LimitGuest) => ((d as { guests?: LimitGuest[] } | null)?.guests ?? []).find((x) => x.vmid === g.vmid);
  return {
    edit: open,
    suspend: (g) => void (async () => {
      const grace = g.limit ? spanText(g.limit.graceAmount, g.limit.graceUnit) : "";
      if (!(await confirmTyped(`Suspend ${vm(g)} now?`, g.name, "Suspend now", <span>Its memory is written to disk and it is switched off. Nothing in it is lost, but whoever is using it is cut off. Its grace period of {grace} begins.</span>))) return;
      try {
        await api.suspendGuest(instanceId, g.vmid);
        notify(`${g.name} is being suspended`);
        expect?.(String(g.vmid), { doing: "suspending", success: `${g.name} is suspended`, done: (d) => asleep(find(d, g)?.limit), failed: (d) => { const l = find(d, g)?.limit; return l?.state === "running" && l.problem ? `${g.name} could not be suspended: ${l.problem}` : null; } }, 3600);
      } catch (e) { notify(err(e), true); }
    })(),
    keep: (g) => void (async () => {
      try { await api.keepGuest(instanceId, g.vmid); notify(`${g.name} stays ${g.suspended ? "suspended" : "off"}. Nobody is asked about it again.`); } catch (e) { notify(err(e), true); }
    })(),
    remove: (g) => void (async () => {
      if (g.may?.remove === false) return open(g, true);
      const snaps = g.snapshots?.length ?? 0;
      if (!(await confirmTyped(`Delete ${vm(g)} for good?`, g.name, "Delete", (
        <>
          <span>{list([`Its disks${g.maxdisk ? ` (${gb(g.maxdisk)})` : ""}`, snaps ? `its ${snaps === 1 ? "snapshot" : `${snaps} snapshots`}` : "", g.suspended ? "its saved memory" : ""])} are deleted from {g.node}. This cannot be undone.</span>
          {g.lastBackup
            ? <span>Its last backup is from {date(g.lastBackup)}. Backup files are not touched.</span>
            : <b className="bad">{g.backupKnown ? "Lumina found no backup of it. After this nothing is left of it." : "Lumina cannot see whether there is a backup of it. Look in Proxmox first."}</b>}
        </>
      )))) return;
      try {
        const r = await api.deleteGuest(instanceId, g.vmid, g.name);
        if (r.done) return notify(`${g.name} was deleted`);
        notify(`${g.name} is being deleted`);
        expect?.(String(g.vmid), { doing: "deleting", success: `${g.name} was deleted`, done: (d) => Array.isArray((d as { guests?: unknown[] } | null)?.guests) && !find(d, g), failed: (d) => { const l = find(d, g)?.limit; return l && l.state !== "deleting" ? l.problem : null; } }, 1800);
      } catch (e) { notify(err(e), true); }
    })(),
  };
}

export function LimitButtons({ g, act, busy }: { g: LimitGuest; act: LimitActions; busy?: boolean }) {
  const s = g.limit?.state;
  if (s === "suspending" || s === "deleting") return null;
  if (upAgain(g)) return <button className="btn sm" disabled={busy} onClick={() => act.edit(g)}>Give it more time</button>;
  return (
    <>
      {s === "ask" && <button className="btn sm" disabled={busy} onClick={() => act.keep(g)}>Keep</button>}
      <button className="btn sm" disabled={busy} onClick={() => act.edit(g)}>{!s ? "Set a time limit" : s === "running" ? "Change" : "Give it more time"}</button>
      {s === "running" && g.status === "running" && <button className="btn sm" disabled={busy} onClick={() => act.suspend(g)}>Suspend now</button>}
      {(s === "ask" || s === "kept") && <button className="btn sm danger" disabled={busy} onClick={() => act.remove(g)}>Delete…</button>}
    </>
  );
}

/** The part of a VM's details that is about its time limit. */
export function LimitBlock({ g, act, busy }: { g: LimitGuest; act: LimitActions | null; busy?: boolean }) {
  const w = words(g), l = g.limit;
  return (
    <div className="limit-block">
      <div className="cap">Time limit</div>
      <div>{w.head}</div>
      {w.next && <div className="sub">{w.next}</div>}
      {l?.problem && <div className="sub warn">{l.problem}{/[.?!]$/.test(l.problem) ? "" : "."}</div>}
      <ClockLine g={g} />
      {l?.mailProblem && <div className="sub warn">Its owner does not get the mails: {l.mailProblem}</div>}
      {l?.note && <div className="sub">Project: {l.note}</div>}
      {l?.owner && <div className="sub">Owner: {l.owner}</div>}
      {act && !l && g.may?.suspend === false && <div className="sub">Lumina's token needs a higher role in Proxmox for this first. The next window shows how.</div>}
      {act && <div className="row limit-do"><LimitButtons g={g} act={act} busy={busy} /></div>}
    </div>
  );
}

// ---- the dialog --------------------------------------------------------------------------------------------------------

const MOST: Record<SpanUnit, number> = { days: 3650, months: 120, years: 10 };

/** What Lumina's token in Proxmox still has to be allowed, with the commands that allow it. */
function Needs({ c, forDeleting = false, forClock = false, again, busy }: { c: LimitCheck["check"]; forDeleting?: boolean; forClock?: boolean; again: () => void; busy: boolean }) {
  const [all, setAll] = useState(false);
  const [remove, setRemove] = useState(forDeleting);
  const [clock, setClock] = useState(forClock);
  const [copied, setCopied] = useState(false);
  const pre = useRef<HTMLPreElement>(null);
  const text = c.setup?.[all ? "all" : "one"][remove ? (clock ? "both" : "remove") : clock ? "clock" : "plain"] ?? "";
  const enough = c.rights.suspend && c.rights.store && (!remove || c.rights.remove) && (!clock || !c.clock.right);
  const items: [boolean, string, string][] = [
    [c.rights.suspend, "Suspend it and wake it up", "VM.PowerMgmt, VM.Config.Disk"],
    [c.rights.store, `Write its memory to storage ${c.room.storage}`, "Datastore.AllocateSpace"],
    [c.rights.remove, "Delete it, if an admin decides so after the grace period", "VM.Allocate, optional"],
    // where Proxmox sets the clock itself no right is needed for it
    ...(c.clock.by === "lumina" ? [[!c.clock.right, "Set its clock right when it wakes up", `${c.clock.right}, optional`] as [boolean, string, string]] : []),
  ];
  return (
    <div className="limit-needs">
      <b>{!c.rights.suspend || !c.rights.store ? "Lumina needs a higher role in Proxmox first" : forClock ? "To set its clock, Lumina needs one more right in Proxmox" : "To delete it from here, Lumina needs a higher role in Proxmox"}</b>
      <ul>
        {items.map(([ok, what, name]) => <li key={what}><span className={`dot ${ok ? "up" : "warning"}`} aria-hidden="true" /><span>{what} <span className="sub">{ok ? "allowed" : `missing: ${name}`}</span></span></li>)}
      </ul>
      <div className="row">
        <div className="seg" role="group" aria-label="Which VMs" style={{ marginBottom: 0 }}>
          <button type="button" className={all ? "" : "on"} aria-pressed={!all} onClick={() => { setAll(false); setCopied(false); }}>Only this VM</button>
          <button type="button" className={all ? "on" : ""} aria-pressed={all} onClick={() => { setAll(true); setCopied(false); }}>Every VM here</button>
        </div>
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={remove} onChange={(e) => { setRemove(e.target.checked); setCopied(false); }} /> Deleting too</label>
        {c.clock.right && <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={clock} onChange={(e) => { setClock(e.target.checked); setCopied(false); }} /> Setting the clock too</label>}
      </div>
      {clock && c.clock.right && <div className="sub">Know what you allow: with {c.clock.right}, Lumina's token may run any command {all ? "in every VM here that has a guest agent" : "in this VM, through its guest agent"}. Lumina only uses it to set the clock. Proxmox 9.3 and newer do that without this right.</div>}
      {text ? (
        <>
          <div>Run this once on <b>{c.node}</b> as root (in Proxmox: the server, then <b>Shell</b>):</div>
          <div className="ssh-setup" style={{ marginTop: 0 }}>
            <pre ref={pre} tabIndex={0} aria-label="Commands for the server">{text}</pre>
          </div>
          <div className="row">
            <button type="button" className="btn sm" onClick={async () => {
              try { await navigator.clipboard.writeText(text); setCopied(true); }
              catch { const r = document.createRange(); r.selectNodeContents(pre.current!); const s = getSelection(); s?.removeAllRanges(); s?.addRange(r); /* the browser does not allow it: it is selected, ready to be copied by hand */ }
            }}>{copied ? "Copied" : "Copy"}</button>
            <button type="button" className="btn sm" disabled={busy} onClick={again}>{busy ? "Checking…" : "Check again"}</button>
          </div>
          <div className="sub">It adds a role of its own for <b>{c.account}</b> and leaves what that token may do already as it is. With it, Lumina can also start and stop {all ? "every VM on this Proxmox" : "this VM"}.{c.setup?.owner ? ` If it still does not work after that, give the user ${c.setup.owner} the same role: a token never may do more than its user.` : ""}</div>
        </>
      ) : enough ? <div role="status">Nothing is missing for that.</div> : <div>Give <b>{c.account}</b> these rights in Proxmox under Datacenter, Permissions, then check again. <button type="button" className="btn sm" disabled={busy} onClick={again}>{busy ? "Checking…" : "Check again"}</button></div>}
    </div>
  );
}

/** Who sets its clock when it wakes up, or what is in the way of that. */
function ClockHint({ k, on, open, onHow }: { k: LimitCheck["check"]["clock"]; on: boolean; open: boolean; onHow: () => void }) {
  if (!on) return <div className="hint">Its clock then goes on from the time it was suspended.</div>;
  if (k.agent === "off") return <div className="hint warn">That takes the guest agent, and this VM has none yet. Install qemu-guest-agent in it, switch on QEMU Guest Agent in its Options in Proxmox, then shut it down and start it once.</div>;
  if (k.right) return <div className="hint warn">Lumina's token on this Proxmox needs one more right for that. {!open && <button type="button" className="btn sm" style={{ marginLeft: 6 }} onClick={onHow}>Show how</button>}</div>;
  if (k.agent === "silent") return <div className="hint warn">The guest agent is switched on in Proxmox, but it does not answer in this VM. Install qemu-guest-agent in it and start it.</div>;
  if (k.agent === "refuses") return k.by === "server"
    ? <div className="hint warn">The guest agent in this VM is set up so that Proxmox may not set its clock.</div>
    : <div className="hint warn">The guest agent in this VM takes no commands, as is usual on Red Hat, Rocky and Alma Linux. Let its own time service do it: in /etc/chrony.conf change the line to <code>makestep 1 -1</code> and restart chronyd. Proxmox 9.3 and newer can do it without that.</div>;
  return <div className="hint">{k.by === "server" ? "Proxmox does that, through the guest agent in the VM." : "Lumina does that, with a command through the guest agent in the VM."}</div>;
}

type Choice = SpanUnit | "permanent" | "keep";
const counted = (u: Choice): u is SpanUnit => u !== "permanent" && u !== "keep";
function Span({ label, amount, unit, onAmount, onUnit, permanent, keep, autoFocus }: { label: string; amount: string; unit: Choice; onAmount: (v: string) => void; onUnit: (u: Choice) => void; permanent?: boolean; /** what leaving it alone is called */ keep?: string; autoFocus?: boolean }) {
  return (
    <div className="stack" style={{ gap: 4 }}>
      <span className="sub">{label}</span>
      <div className="limit-span">
        {counted(unit) && <input className="field" type="number" inputMode="numeric" required min={1} max={MOST[unit]} step={1} value={amount} autoFocus={autoFocus} aria-label={`${label}: how many`} onChange={(e) => onAmount(e.target.value)} />}
        <select className="field" value={unit} aria-label={`${label}: unit`} onChange={(e) => onUnit(e.target.value as Choice)}>
          {keep && <option value="keep">{keep}</option>}
          <option value="days">{keep ? "days from today" : "days"}</option><option value="months">{keep ? "months from today" : "months"}</option><option value="years">{keep ? "years from today" : "years"}</option>
          {permanent && <option value="permanent">permanent (never suspended)</option>}
        </select>
      </div>
    </div>
  );
}

export function LimitDialog({ instanceId, guest: g, forDeleting = false, onClose, onDone, onRemove }: {
  instanceId: string; guest: LimitGuest; onClose: () => void; onDone: (msg: string, woken: boolean) => void;
  /** opened from "Delete…", because Lumina's token may not do that yet; `onRemove` goes on once it may */
  forDeleting?: boolean; onRemove: (g: LimitGuest) => void;
}) {
  const was = g.limit;
  const [c, setC] = useState<LimitCheck | null>(null);
  const [asking, setAsking] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const [amount, setAmount] = useState(String(was?.amount ?? 6));
  // whoever only wants to change the address must not give it six more months by accident
  const [unit, setUnit] = useState<Choice>(was?.state === "running" ? "keep" : was?.unit ?? "months");
  const [grace, setGrace] = useState(String(was?.graceAmount ?? 30));
  const [graceUnit, setGraceUnit] = useState<SpanUnit>(was?.graceUnit ?? "days");
  const [note, setNote] = useState(was?.note ?? "");
  const [owner, setOwner] = useState(was?.owner ?? "");
  const [clock, setClock] = useState(was?.clock ?? true);
  const [clockHow, setClockHow] = useState(false);
  const [dates, setDates] = useState<{ endsAt: number; askAt: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const look = useCallback(async () => {
    setAsking(true); setFailed(null);
    try { setC(await api.limitCheck(instanceId, g.vmid)); } catch (e) { setFailed(err(e)); } finally { setAsking(false); }
  }, [instanceId, g.vmid]);
  useEffect(() => { void look(); }, [look]);

  const fits = (n: string, u: SpanUnit) => /^\d+$/.test(n) && Number(n) >= 1 && Number(n) <= MOST[u];
  const span: TimeSpan | null = unit !== "permanent" && fits(grace, graceUnit) && (!counted(unit) || fits(amount, unit))
    ? { amount: counted(unit) ? Number(amount) : 1, unit: counted(unit) ? unit : "days", graceAmount: Number(grace), graceUnit } : null;
  const over = unit === "keep" ? was?.sleptAt ?? was?.endsAt : undefined;
  const wanted = span ? JSON.stringify([span, over]) : "";
  useEffect(() => {
    setDates(null);
    if (!wanted) return;
    let on = true;
    const t = window.setTimeout(() => { api.limitDates(...(JSON.parse(wanted) as [TimeSpan, number | undefined])).then((d) => { if (on) setDates(d); }).catch(() => undefined); }, 150);
    return () => { on = false; window.clearTimeout(t); };
  }, [wanted]);

  const k = c?.check, permanent = unit === "permanent", same = unit === "keep", sleeping = asleep(was) && (k?.suspended ?? g.suspended ?? false);
  const missing = !!k && (!k.rights.suspend || !k.rights.store), stuck = !!k && !missing && c!.obstacle !== null;
  // one step at a time: without the role there is nothing to fill in yet
  const needs = !!k && !stuck && (missing || (forDeleting && !k.rights.remove)), form = !!k && !stuck && !forDeleting && (!missing || !!was);
  const ready = !!k && (permanent ? !!was : !!span && (!!was || c.obstacle === null));
  const tight = k && k.room.free !== null && k.room.free < k.room.need;
  /** once it wakes up, somebody sets its clock */
  const timed = !!k && (permanent ? was?.clock ?? true : clock) && k.clock.agent !== "off" && !k.clock.right;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true); setError(null);
    try {
      const about = { note: note.trim() || null, owner: owner.trim() || null, clock };
      const r = await api.setLimit(instanceId, g.vmid, permanent ? { permanent: true } : same ? { keep: true, graceAmount: span!.graceAmount, graceUnit: span!.graceUnit, ...about } : { ...span!, ...about });
      onDone(same ? `Saved. The time of ${g.name} stays as it was` : `${g.name} ${r.limit ? `runs until ${date(r.limit.endsAt)}` : "is permanent: it is never suspended"}${r.woken ? ". It is waking up" : ""}`, r.woken);
    } catch (x) { setError(err(x)); setBusy(false); }
  }

  return (
    <Modal label={`Time limit for ${g.name}`} onClose={onClose}>
      <form className="dialog stack limit" onSubmit={save}>
        <div>
          <h2>Time limit</h2>
          <div className="sub">{vm(g)} on {g.node}</div>
        </div>
        {failed && <div className="error" role="alert">{failed} <button type="button" className="btn sm" disabled={asking} onClick={() => void look()}>Try again</button></div>}
        {!k && !failed && <div className="sub" role="status">Asking Proxmox whether this VM can be suspended…</div>}
        {stuck && <div className="error" role="alert">This VM cannot have a time limit. {c!.obstacle}</div>}
        {needs && <Needs c={k!} forDeleting={forDeleting} again={() => void look()} busy={asking} />}
        {forDeleting && k?.rights.remove && <div role="status">Lumina may delete this VM now.</div>}
        {form && (
          <>
            <Span label={sleeping && !same ? "Wake it up, and suspend it again after" : "Suspend it after"} amount={amount} unit={unit} onAmount={setAmount} onUnit={setUnit} permanent autoFocus
              keep={!was ? undefined : asleep(was) ? `as it is (it stays ${g.suspended ? "suspended" : "off"})` : `as it is, until ${date(was.endsAt)}`} />
            {!permanent && <Span label="Then keep it before asking whether to delete it (grace period)" amount={grace} unit={graceUnit} onAmount={setGrace} onUnit={(u) => setGraceUnit(u as SpanUnit)} />}
            {!permanent && <label className="stack" style={{ gap: 4 }}><span className="sub">Project (optional)</span><input className="field" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} /></label>}
            {!permanent && (
              <div className="stack" style={{ gap: 4 }}>
                <label className="stack" style={{ gap: 4 }}><span className="sub">E-mail of its owner (optional; several with a comma)</span><input className="field" type="email" multiple autoComplete="off" spellCheck={false} placeholder="name@example.org" value={owner} maxLength={600} onChange={(e) => setOwner(e.target.value)} /></label>
                {!c!.mail.ready ? <div className="hint warn">Lumina cannot send mail yet, so nobody is reminded that way. Add an e-mail channel under Settings, Notifications.</div>
                  : <div className="hint">{owner.trim()
                    ? <>{owner.trim() !== (was?.owner ?? "") || (counted(unit) && !!was) ? "The owner gets a mail when you save this, and the" : "The owner gets the"} reminders: before it is suspended, when it is, and before it can be deleted. {c!.mail.admins.length ? <>The admins ({c!.mail.admins.join(", ")}) get a copy, and the answers.</> : "No admin gets a copy."}</>
                    : c!.mail.admins.length ? <>The admins ({c!.mail.admins.join(", ")}) are reminded by mail. With an address here its owner is too, and can answer to ask for more time.</> : "With an address here its owner is reminded by mail."}</div>}
              </div>
            )}
            {!permanent && (
              <div className="stack" style={{ gap: 4 }}>
                <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={clock} onChange={(e) => setClock(e.target.checked)} /> Set its clock right when it wakes up</label>
                <ClockHint k={k!.clock} on={clock} open={clockHow} onHow={() => setClockHow(true)} />
                {clock && clockHow && k!.clock.right && !needs && <Needs c={k!} forClock again={() => void look()} busy={asking} />}
              </div>
            )}
            <div className="limit-plan" aria-live="polite">
              {permanent ? <>It is never suspended.{was ? "" : " That is how every VM starts, so there is nothing to save."}</>
                : !span ? "Type a number of days, months or years, ten years at most."
                : dates && same && asleep(was) ? <>It stays {g.suspended ? "suspended" : "off"}. {was!.state === "kept" ? "It was decided to keep it, so nobody is asked again." : <>On <b>{date(dates.askAt)}</b> Lumina asks whether to delete it.</>}</>
                : dates ? <>It runs until <b>{date(dates.endsAt)}, {clockTime(dates.endsAt)}</b>{same ? ", as before" : ""}. {warnedText(dates.endsAt, !!owner.trim() && c!.mail.ready)}Then its memory is written to disk and it is switched off; everything in it is kept. On <b>{date(dates.askAt)}</b> Lumina asks whether to delete it.</>
                : "…"}
              {sleeping && !same && (timed ? " Saving wakes it up, and its clock is set right." : ` Saving wakes it up. ${STALE}`)}
            </div>
            {(c!.protected || tight || !c!.told || k!.startsWithHost || g.backupCovered) && !permanent && (
              <ul className="limit-notes">
                {c!.protected && <li className="warn">{instanceId} is protected in Lumina, so nothing on it is suspended. Unlock it on its card.</li>}
                {tight && <li className="warn">Storage {k!.room.storage} has {gb(k!.room.free!)} free. Proxmox sets aside {gb(k!.room.need)} for the memory of this VM, so suspending it would fail now.</li>}
                {!c!.told && <li className="warn">Nobody gets the reminders as a message: there is no e-mail channel, and no other channel or phone takes warnings (Settings, Notifications). They only show in Lumina.</li>}
                {k!.startsWithHost && <li>It starts together with its server. When the server is restarted it wakes up, and Lumina suspends it again the same evening.</li>}
                {g.backupCovered && <li>It is in a backup job. Proxmox does not back up a suspended VM and reports the job as failed; Lumina raises no alert when that is the only reason.</li>}
              </ul>
            )}
          </>
        )}
        {error && <div className="error" role="alert">{error}</div>}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" onClick={onClose}>{form || forDeleting ? "Cancel" : "Close"}</button>
          {forDeleting && k?.rights.remove && <button type="button" className="btn danger" onClick={() => { onClose(); onRemove({ ...g, may: { suspend: true, remove: true } }); }}>Delete…</button>}
          {form && <button className="btn primary" disabled={busy || !ready}>{busy ? "Saving…" : sleeping && !same ? "Save and wake it up" : was ? "Save" : "Set time limit"}</button>}
        </div>
      </form>
    </Modal>
  );
}

/** Before somebody starts a VM whose time is over: what will happen to it. */
export const confirmWake = (g: LimitGuest) => {
  const timed = g.limit?.clock !== false && g.may?.clock !== false && g.setup?.agent !== false;
  return ask({ title: `Wake up ${vm(g)}?`, body: <span>It carries on where it was{timed ? ", and its clock is set right" : ""}. Its time limit is over, so Lumina suspends it again after 7 days, unless an admin gives it more time.{timed ? "" : ` ${STALE}`}</span>, confirm: "Wake up" });
};
export const isAsleep = (g: LimitGuest) => asleep(g.limit);

// ---- the mails -------------------------------------------------------------------------------------------------------------

/** Who is reminded by mail, and through which channel. The owner of a VM is entered with its time limit. */
function Mails() {
  const { notify } = useLumina();
  const [m, setM] = useState<LimitMail | null>(null);
  const [edit, setEdit] = useState(false);
  const [admins, setAdmins] = useState("");
  const [channel, setChannel] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.limitMail().then(setM).catch(() => undefined), []);
  useEffect(() => { void load(); const t = window.setInterval(() => void load(), 30_000); return () => window.clearInterval(t); }, [load]);
  if (!m) return null;
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); } catch (e) { notify(err(e), true); } finally { setBusy(false); } };
  if (m.channel === null) return <div className="limit-mail"><b>E-mail</b><span>Lumina cannot send mail yet. With an e-mail channel it reminds the owner of a VM and the admins before it is suspended, and before it can be deleted.</span><a className="btn sm" href="#/settings/notifications">Add an e-mail channel</a></div>;
  return (
    <div className="limit-mail">
      <b>E-mail</b>
      <span>Reminders go to the owner of each VM, and {m.admins.length ? <>a copy to the admins: {m.admins.join(", ")}</> : "to no admin"}. {m.refused && <span className="warn">The mail server refused an address: {m.refused}. </span>}{m.error && m.waiting > 0 && <span className="warn">The mail server does not take them right now ({m.error}). {m.waiting === 1 ? "1 mail is" : `${m.waiting} mails are`} waiting, and Lumina tries again.</span>}</span>
      <span className="row" style={{ gap: 6 }}>
        <button className="btn sm" onClick={() => { setAdmins(m.admins.join(", ")); setChannel(m.channel); setEdit((e) => !e); }}>{edit ? "Close" : "Change"}</button>
        <button className="btn sm" disabled={busy || !m.admins.length} title="Sends the admins the mail that an owner gets three days before the end" onClick={() => void run(async () => { const r = await api.limitMailExample(); notify(r.ok ? `An example is on its way to ${r.to?.join(", ")}` : `The mail server said: ${r.error}`, !r.ok); await load(); })}>Send an example</button>
      </span>
      {edit && (
        <form className="limit-mail-form" data-unsaved="the addresses" onSubmit={(e) => { e.preventDefault(); void run(async () => { setM(await api.saveLimitMail({ channel, admins })); setEdit(false); notify("Saved"); }); }}>
          <label className="stack" style={{ gap: 4 }}><span className="sub">Admins who get a copy (several with a comma)</span><input className="field" type="email" multiple autoComplete="off" spellCheck={false} value={admins} maxLength={2000} onChange={(e) => setAdmins(e.target.value)} /></label>
          {m.channels.length > 1 && <label className="stack" style={{ gap: 4 }}><span className="sub">Sent through</span><select className="field" value={channel ?? ""} onChange={(e) => setChannel(Number(e.target.value))}>{m.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
          <div className="row"><button className="btn sm primary" disabled={busy}>Save</button>{m.own && <button type="button" className="btn sm" disabled={busy} onClick={() => void run(async () => { setM(await api.saveLimitMail({ channel, admins: null })); setEdit(false); notify("Copies go to whoever the channel writes to"); })}>Use the addresses of the channel</button>}</div>
        </form>
      )}
    </div>
  );
}

// ---- all of them, on the Maintenance page ---------------------------------------------------------------------------------

const ORDER: Record<LimitView["state"], number> = { ask: 0, deleting: 1, suspending: 1, running: 2, suspended: 3, kept: 4 };

export function LimitList() {
  const L = useLumina();
  const [picking, setPicking] = useState(false);
  const [dialog, setDialog] = useState<{ instanceId: string; guest: LimitGuest; forDeleting?: boolean } | null>(null);
  if (!L.can.operate) return null;
  const devices = L.instances.filter((i) => i.moduleId === "proxmox" && i.enabled);
  if (!devices.length) return null;
  const vms = devices.flatMap((i) => (((i.data as { guests?: LimitGuest[] } | null)?.guests ?? []).filter((g) => g.type === "qemu" && !g.template)).map((guest) => ({ instanceId: i.instanceId, guest })));
  const rows = vms.filter((x) => x.guest.limit).sort((a, b) => ORDER[a.guest.limit!.state] - ORDER[b.guest.limit!.state] || a.guest.limit!.endsAt - b.guest.limit!.endsAt);
  const free = vms.filter((x) => !x.guest.limit).sort((a, b) => a.instanceId.localeCompare(b.instanceId) || a.guest.vmid - b.guest.vmid);
  const actions = (instanceId: string) => limitActions(instanceId, L.notify, (guest, forDeleting) => setDialog({ instanceId, guest, forDeleting }));
  const low = devices.filter((i) => { const mine = vms.filter((x) => x.instanceId === i.instanceId && x.guest.may); return mine.length > 0 && mine.every((x) => !x.guest.may!.suspend); }).map((i) => i.instanceId);
  return (
    <section className="panel limits">
      <div className="panel-head"><h2>Time limits for VMs {rows.length > 0 && <span className="tag">{rows.length}</span>}</h2>{L.can.admin && <button className="btn sm primary" onClick={() => setPicking((p) => !p)}>{picking ? "Close" : "+ Add"}</button>}</div>
      {picking && L.can.admin && (
        <div className="subpanel stack" style={{ marginBottom: 12 }}>
          <label className="stack" style={{ gap: 4 }}><span className="sub">Which VM</span>
            <select className="field" value="" onChange={(e) => { const x = free[Number(e.target.value)]; if (x) { setDialog(x); setPicking(false); } }}>
              <option value="">Choose a VM…</option>
              {devices.map((i) => <optgroup key={i.instanceId} label={`${i.instanceId}${low.includes(i.instanceId) ? " (needs a higher role first)" : ""}`}>{free.map((x, n) => (x.instanceId === i.instanceId ? <option key={n} value={n}>{x.guest.vmid} · {x.guest.name}{x.guest.status === "running" ? "" : " (off)"}</option> : null))}</optgroup>)}
            </select></label>
        </div>
      )}
      {rows.length === 0 && <div className="empty">No VM has a time limit. A server for a project of six months can be suspended when they are over: everything in it is kept, and after a grace period Lumina asks whether to delete it.</div>}
      {rows.length > 0 && (
        <div className="table-wrap">
          <table className="stacked">
            <thead><tr><th></th><th>VM</th><th>On</th><th>Now</th><th>Project and owner</th>{L.can.admin && <th className="num">Actions</th>}</tr></thead>
            <tbody>
              {rows.map(({ instanceId, guest: g }) => {
                const l = g.limit!, w = words(g), warn = short(g)?.warn;
                return (
                  <tr key={`${instanceId}/${g.vmid}`}>
                    <td><span className={`dot ${warn ? "warning" : g.status === "running" ? "running" : "idle"}`} title={g.status === "running" ? "running" : g.suspended ? "suspended" : "off"} /></td>
                    <td><button className="linkish" onClick={() => L.show(instanceId, String(g.vmid))}>{g.name}</button> <span className="sub">{g.vmid}</span></td>
                    <td data-label="On">{instanceId}</td>
                    <td style={{ whiteSpace: "normal", minWidth: 240 }}><div>{w.head}</div><div className="sub">{w.next}</div>{l.problem && <div className="sub warn">{l.problem}</div>}<ClockLine g={g} />{l.mailProblem && <div className="sub warn">Its owner does not get the mails: {l.mailProblem}</div>}</td>
                    <td className="sub" style={{ whiteSpace: "normal" }}>{l.note}{l.owner && <div style={{ overflowWrap: "break-word" }}>{l.owner}</div>}{!l.note && !l.owner && "—"}</td>
                    {L.can.admin && <td><div className="actions"><LimitButtons g={g} act={actions(instanceId)} /></div></td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {L.can.admin && <Mails />}
      <div className="hint" style={{ marginTop: 8 }}>
        A VM is suspended at 20:00 on its last day: its memory is written to disk, and it carries on where it was if it is started again. Nothing is ever deleted without an admin typing its name.
        {L.can.admin && (low.length ? ` Before the first one on ${low.join(" and ")}: Lumina's token there may only look and needs a higher role. Choose a VM, and Lumina shows the commands.` : " Lumina's token needs a role in Proxmox that allows it; what is missing is shown when you add one.")}
        {" "}Containers cannot have one: Proxmox calls suspending them experimental.
      </div>
      {dialog && <LimitDialog instanceId={dialog.instanceId} guest={dialog.guest} forDeleting={dialog.forDeleting} onClose={() => setDialog(null)} onDone={(msg) => { setDialog(null); L.notify(msg); }} onRemove={actions(dialog.instanceId).remove} />}
    </section>
  );
}
