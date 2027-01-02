/**
 * The clock of a VM that slept. Suspending writes its memory to disk, clock and all: once it is woken it goes on from the time it was
 * suspended. A time service in it may notice, but some never correct so much. Newer versions of Proxmox set the clock while they wake a VM,
 * when they are asked to. For a VM that somebody else woke, and with older versions, Lumina sees to it afterwards. All of it takes the
 * QEMU guest agent in the VM. Tried out on a real Proxmox VE 9.3; the older versions follow Proxmox's own source.
 */
import { OtherGuest, type ModuleMemory } from "@lumina/sdk";

type Conf = Record<string, unknown>;
const text = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const words = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** The first line of what a command in a VM wrote. It ends up in an alert, and whoever works in that VM can write what they like. */
const said = (v: unknown) => text(v).trim().split("\n")[0].replace(/[^ -~]|[@<>*`|]/g, "").slice(0, 120);
const pause = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

/** The guest agent is switched on for this VM in Proxmox: "1", "enabled=1,fstrim_cloned_disks=1" or "fstrim_cloned_disks=1,enabled=1". */
export const agentOn = (v: unknown) => text(v).split(",").some((p, i) => /^(1|on|yes|true)$/i.test(p.startsWith("enabled=") ? p.slice(8) : i === 0 ? p : ""));

// ---- what this Proxmox can do ------------------------------------------------------------------------------------------

/** "9.2.26" is at least [9, 2, 19]. What is not known is not. */
export function atLeast(version: string | null | undefined, min: number[]): boolean {
  const n = (version ?? "").match(/\d+/g)?.map(Number) ?? [];
  for (let i = 0; i < min.length; i++) if ((n[i] ?? -1) !== min[i]) return (n[i] ?? -1) > min[i];
  return true;
}
export interface ClockWay {
  /** Proxmox can set the clock of a VM itself: its package qemu-server from 9.2.19 on, which came with Proxmox VE 9.3 */
  sets: boolean;
  /** the right that Lumina's account needs to do it with a command in the VM instead */
  right: string;
}
export function clockWay(version: string | null | undefined, packages: Record<string, unknown>[] | null | undefined): ClockWay {
  const p = packages?.find((x) => x.Package === "qemu-server"), installed = p ? text(p.OldVersion ?? p.Version) : "";
  return { sets: installed ? atLeast(installed, [9, 2, 19]) : atLeast(version, [9, 3]), right: atLeast(version, [9]) ? "VM.GuestAgent.Unrestricted" : "VM.Monitor" };
}

/** What Proxmox is told when it wakes a VM. A version that does not know it refuses the whole request, and says why. */
export const SYNC = { "sync-time-on-resume": 1 };
export const unknownSync = (err: unknown) => /-> 400 .*sync-time-on-resume/s.test(words(err));

/**
 * The command that sets the clock in there, word by word. No word has a blank, a comma or a semicolon in it: Proxmox 7 takes the command as
 * one line and splits it at those.
 */
export function setTime(os: string, atMs: number): string[] {
  const s = String(Math.round(atMs / 1000));
  if (os === "freebsd") return ["date", "-f", "%s", s];
  if (os !== "mswindows") return ["date", "-s", `@${s}`];
  // Windows counts in 100 ns since 1601. PowerShell takes seconds to start, and by then the time has moved on: what it took is added.
  const ticks = (BigInt(Math.round(atMs)) + 11_644_473_600_000n) * 10_000n;
  return ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "Set-Date", `([DateTime]::FromFileTime(${ticks})+((Get-Date)-(Get-Process`, "-Id", "$PID).StartTime))"];
}

/** "45 days", "3 hours", "50 seconds" */
export function howLong(s: number): string {
  const [n, unit] = s >= 2 * 86_400 ? [s / 86_400, "days"] : s >= 2 * 3600 ? [s / 3600, "hours"] : s >= 120 ? [s / 60, "minutes"] : [s, Math.round(s) === 1 ? "second" : "seconds"];
  return `${Math.round(n)} ${unit}`;
}

// ---- looking after it --------------------------------------------------------------------------------------------------

/** What is shown about the clock of a VM that was woken. */
export interface GuestClock {
  /** wrong: behind, and it could not be set; unseen: nobody can see it; held: the VM was paused for a moment for it, and does not go on yet */
  state: "setting" | "right" | "wrong" | "unseen" | "held";
  /** how far it was behind (seconds), when that could be read */
  behind: number | null;
  /** for how long the VM had slept (seconds), when that is known */
  slept: number | null;
  why: string | null;
}

interface Job {
  uid: string | null;
  /** since when it had slept, and when it was woken (seconds) */
  since: number | null;
  woke: number;
  /** when it is looked at again */
  next: number;
  /** how often its clock was set */
  set: number;
  /** since when it is paused for it. Written down before it is: a restart of Lumina in that moment must not leave it that way */
  held?: number;
  /** since when its guest agent does not answer */
  silent?: number;
  state: "setting" | "right" | "wrong" | "unseen";
  behind: number | null;
  why: string | null;
}

/** Seconds. Its memory is still being read, or its agent is not up yet: look again soon. */
const SOON = 10;
/** An agent that has not answered for so long is not there. */
const PATIENCE = 180;
/** What could not be set may have been set by somebody else meanwhile. */
const AGAIN = 600;
/** For so long people see what came of it. */
const SHOWN = 86_400;
/** Less than this is no more than asking takes. */
const CLOSE = 3;
/** Something in there that turns it back is not fought for ever. */
const MOST = 3;
/** Proxmox renews its list only every ten seconds or so: for so long a VM can be in it as paused that goes on already. */
const LISTED = 30;

const SILENT = "its guest agent does not answer";
const REFUSES = "its guest agent does not take commands, as is usual on Red Hat, Rocky and Alma Linux";
const TURNED = "it was set, but something turned it back";

export interface ClockDeps {
  pve: { get: <T>(path: string) => Promise<T>; post: <T>(path: string, body: Record<string, unknown>) => Promise<T> };
  /** the VM, asked for right now, and only when it is still the one that was meant */
  same: (vmid: number, uid: string | null) => Promise<{ base: string; node: string; name: string; conf: Conf; now: { status?: string; qmpstatus?: string; lock?: string } }>;
  outcome: (task: string) => Promise<{ ok: boolean; said: string } | null>;
  memory?: ModuleMemory;
  /** for the history of changes */
  note: (vmid: number, what: string) => void;
  warn: (what: string) => void;
}

export function clockKeeper({ pve, same, outcome, memory, note, warn }: ClockDeps) {
  const now = () => Math.floor(Date.now() / 1000);
  const jobs = new Map<number, Job>(Object.entries(memory?.get<Record<string, Job>>("clocks") ?? {}).map(([k, j]) => [Number(k), j]));
  const keep = () => memory?.set("clocks", Object.fromEntries(jobs));
  let going: Promise<void> | null = null, at: number | null = null;
  /** when Lumina last paused a VM for its clock */
  const paused = new Map<number, number>();

  async function settled(task: string): Promise<{ ok: boolean; said: string }> {
    for (const until = Date.now() + 60_000; Date.now() < until; await pause(250)) { const end = await outcome(task); if (end) return end; }
    return { ok: false, said: "it takes too long" };
  }

  /** How far the server's clock is from this one (ms): that one counts, as it does for Proxmox. It only tells seconds, so a little is nothing. */
  async function offset(node: string): Promise<number> {
    try {
      const a = Date.now(), t = Number((await pve.get<{ time?: number }>(`/nodes/${encodeURIComponent(node)}/time`))?.time) * 1000, b = Date.now();
      return Number.isNaN(t) || (t - b < 2000 && t + 1000 - a > -2000) ? 0 : t + 500 - (a + b) / 2;
    } catch { return 0; /* not allowed to ask */ }
  }

  /** How many seconds it is behind (0: it is right). "ahead": that is not from sleeping, somebody wants it so; "closed": Lumina may not ask. */
  async function read(base: string, off: number): Promise<number | "ahead" | "silent" | "closed"> {
    const asked = Date.now();
    let t: number;
    try { t = Number((await pve.get<{ result?: number | string }>(`${base}/agent/get-time`))?.result) / 1e6; }
    catch (err) {
      if (/-> 403/.test(words(err))) return "closed";
      if (/agent is not running|no qemu guest agent/i.test(words(err))) return "silent";
      throw err;
    }
    if (!(t > 0)) throw new Error("its guest agent did not say what time it is");
    // it was read at some moment between asking and answering: only what is certain counts
    const late = (asked + off - t) / 1000;
    if (t - (Date.now() + off) > 60_000) return "ahead";
    return late > CLOSE ? Math.round(late) : 0;
  }

  /** Lets a VM that is paused go on, with its clock set on the way. Proxmox is asked until it does: no VM may stay paused over its clock. */
  async function release(base: string): Promise<string | null> {
    for (let n = 1; ; n++) {
      try {
        const is = await pve.get<{ qmpstatus?: string; lock?: string }>(`${base}/status/current`);
        if (is.qmpstatus !== "paused" || /^suspend/.test(text(is.lock))) return null; // it goes on already; or it was put to sleep meanwhile, and this would wake it
        const task = await pve.post<string>(`${base}/status/resume`, SYNC), end = await settled(task);
        if (end.ok) return task;
        throw new Error(end.said);
      } catch (err) { if (n === 5) throw err; await pause(n * 1000); }
    }
  }

  /**
   * Proxmox sets the clock whenever a VM goes on after a pause, so it is paused and goes on at once: 0.3 seconds when this was tried. Says
   * what Proxmox reports about it; null: this version cannot do it, or Lumina may not.
   */
  async function hold(vmid: number, j: Job, base: string, node: string): Promise<"set" | "silent" | "failed" | null> {
    // To a VM that runs this does nothing. A version that does not know it says so here, and no VM is paused for nothing.
    try { await settled(await pve.post<string>(`${base}/status/resume`, SYNC)); } catch (err) { if (unknownSync(err) || /-> 403/.test(words(err))) return null; throw err; }
    j.held = now(); paused.set(vmid, j.held); keep();
    let failed: unknown = null;
    try { const end = await settled(await pve.post<string>(`${base}/status/suspend`, {})); if (!end.ok) failed = new Error(end.said); } catch (err) { failed = err; }
    const task = await release(base); // also when pausing failed: nobody knows how far it got
    delete j.held; keep();
    if (failed) throw failed;
    const log = task ? await pve.get<{ t?: string }[]>(`/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(task)}/log`).catch(() => []) : [], says = (re: RegExp) => log.some((l) => re.test(text(l.t)));
    return says(/synced guest clock/) ? "set" : says(/agent configured but not running/) ? "silent" : "failed";
  }

  /** One command in the VM, through its guest agent. `why`: what stood in the way (null: it was run, and says it worked). */
  async function command(base: string, conf: Conf, off: number): Promise<{ ran: boolean; why: string | null }> {
    try {
      const info = await pve.get<{ result?: { supported_commands?: { name?: string; enabled?: unknown }[] } }>(`${base}/agent/info`);
      if (!info?.result?.supported_commands?.some((c) => c.name === "guest-exec" && c.enabled)) return { ran: false, why: REFUSES };
      const [os, version] = await Promise.all([
        pve.get<{ result?: { id?: string } }>(`${base}/agent/get-osinfo`).then((r) => r?.result?.id, () => undefined), // (old agents cannot say)
        pve.get<{ version?: string }>("/version").then((r) => r?.version, () => undefined),
      ]);
      const system = os ?? (/^w/.test(text(conf.ostype)) ? "mswindows" : "linux"), lead = 150;
      let when = Date.now() + off + lead;
      // "date" only takes whole seconds: the command is sent so that it gets there when one begins
      if (system !== "mswindows") { when = Math.ceil(when / 1000) * 1000; await pause(when - lead - off - Date.now()); }
      const line = setTime(system, when), one = version !== undefined && !atLeast(version, [8]);
      const send = (asLine: boolean) => pve.post<{ pid?: number }>(`${base}/agent/exec`, { command: asLine ? line.join(" ") : line });
      const pid = (await send(one).catch((err) => { if (/-> 400/.test(words(err))) return send(!one); throw err; }))?.pid;
      for (const until = Date.now() + 25_000; Date.now() < until; await pause(400)) {
        const s = await pve.get<{ exited?: unknown; exitcode?: number; "err-data"?: string }>(`${base}/agent/exec-status?pid=${Number(pid)}`);
        if (s?.exited) return { ran: true, why: s.exitcode ? `the command in it failed (${said(s["err-data"]) || `code ${s.exitcode}`})` : null };
      }
      return { ran: true, why: "the command in it did not finish" };
    } catch (err) {
      const m = words(err), right = /\(\/vms\/\d+, ([\w.|]+)\)/.exec(m)?.[1].split("|").pop();
      if (/-> 403/.test(m)) return { ran: false, why: `Lumina's token may not use its guest agent${right ? ` (missing: ${right})` : ""}` };
      if (/has been disabled|is not allowed/.test(m)) return { ran: false, why: REFUSES };
      if (/agent is not running/i.test(m)) return { ran: false, why: SILENT };
      throw err;
    }
  }

  async function step(vmid: number, j: Job): Promise<void> {
    const { base, node, name, conf, now: is } = await same(vmid, j.uid), t = now();
    if (j.held) {
      if (is.qmpstatus === "paused") await release(base);
      delete j.held; j.next = t; return keep();
    }
    if (is.status !== "running" || is.lock || (is.qmpstatus ?? "running") !== "running") {
      // Its memory is still being read, Proxmox is busy with it, or somebody paused it. One that is off (again) needs nothing.
      if (is.status !== "running" && t - j.woke > AGAIN) jobs.delete(vmid); else j.next = t + (t - j.woke > AGAIN ? 60 : SOON);
      return keep();
    }
    const end = (state: Job["state"], why: string | null = null) => { Object.assign(j, { state, why, next: t + AGAIN }); keep(); };
    if (!agentOn(conf.agent)) return end("unseen", "its guest agent is not switched on in Proxmox");

    const off = await offset(node);
    let late = await read(base, off);
    if (late === "silent") {
      j.silent ??= t;
      if (t - j.silent >= PATIENCE) return end("unseen", SILENT);
      j.next = t + SOON; return keep();
    }
    delete j.silent;
    if (late === "ahead") { jobs.delete(vmid); return keep(); }
    if (late === 0) return end("right");
    if (typeof late === "number") j.behind = Math.max(late, j.behind ?? 0);

    if (jobs.get(vmid) !== j) return; // not wanted any more, since a moment ago
    let why = (j.set < MOST ? null : j.why) ?? TURNED, how: string | null = null;
    if (j.set < MOST) {
      const told = await hold(vmid, j, base, node);
      if (told !== null) {
        j.set++; how = "by Proxmox"; late = await read(base, off);
        if (late === "closed") late = told === "set" ? 0 : told === "silent" ? "silent" : late; // nobody may look, but Proxmox says what came of it
      }
      if (late !== 0 && late !== "silent") {
        const c = await command(base, conf, off);
        if (c.ran) { j.set++; how = "with a command in the VM"; late = await read(base, off); if (late === "closed" && !c.why) late = 0; }
        if (c.why) why = c.why;
      }
    }
    if (late !== 0) return end(typeof late === "number" ? "wrong" : "unseen", late === "silent" ? SILENT : why);
    end("right");
    if (how) note(vmid, `${name}: its clock was ${j.behind ? `${howLong(j.behind)} ` : ""}behind and was set right ${how}`);
  }

  function failed(vmid: number, j: Job, err: unknown) {
    if (err instanceof OtherGuest) { jobs.delete(vmid); return keep(); }
    warn(`the clock of VM ${vmid}: ${words(err)}`);
    j.next = now() + (j.held ? SOON : 60);
    if (now() - j.woke > 1800 && j.state === "setting") Object.assign(j, { state: "unseen", why: words(err).replace(/^proxmox \w+ \S+ (-> \d+ )?/, "") });
    keep();
  }

  function work() {
    const t = now();
    let gone = false;
    for (const [vmid, j] of jobs) if (t - j.woke > SHOWN && j.state !== "wrong" && !j.held) gone = jobs.delete(vmid);
    if (gone) keep();
    if (going) return;
    const due = [...jobs].filter(([, j]) => j.next <= t && (j.state !== "right" || j.held));
    if (due.length) going = (async () => { for (const [vmid, j] of due) { at = vmid; if (jobs.get(vmid) === j) await step(vmid, j).catch((err) => failed(vmid, j, err)); } })().finally(() => { going = null; at = null; });
  }

  return {
    /** This VM was woken: its clock is looked after from now on. `since`: since when it slept (seconds). */
    watch(vmid: number, uid: string | null, since: number | null) {
      const old = jobs.get(vmid), t = now();
      if (old && (since !== null && old.since !== null ? since === old.since : t - old.woke < AGAIN)) return; // told twice about the same
      jobs.set(vmid, { uid, since, woke: t, next: t, set: 0, state: "setting", behind: null, why: null, ...(old?.held ? { held: old.held } : {}) });
      keep(); work();
    },
    /** It is put to sleep again, or its clock is nobody's business. One that is paused right now still goes on first. */
    forget(vmid: number) { const j = jobs.get(vmid); if (j && !j.held) { jobs.delete(vmid); keep(); } },
    /** something is being done about its clock right now */
    busy: (vmid: number) => at === vmid,
    /** Proxmox may list it as paused now: that was Lumina, and it goes on already or in a moment */
    justPaused: (vmid: number) => now() - (paused.get(vmid) ?? 0) <= LISTED,
    /** called with every look at Proxmox; goes on in the background, one VM after the other */
    work,
    of(vmid: number): GuestClock | null {
      const j = jobs.get(vmid);
      return j ? { state: j.held && now() - j.held > LISTED ? "held" : j.state, behind: j.behind, slept: j.since === null ? null : Math.max(0, j.woke - j.since), why: j.why } : null;
    },
  };
}
