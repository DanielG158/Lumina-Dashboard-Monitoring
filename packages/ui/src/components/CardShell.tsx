import { useContext, useEffect, useState, type ReactNode } from "react";
import { api, type InstanceUpdate } from "../api";
import { RemoteView, useLumina } from "../context";
import { ago, every, summarize } from "../summaries";
import { isRetrying, isStale, plainError } from "../status";
import { isKnown, markOf, markWords, standingOf } from "../attention";
import { ask } from "./Dialog";
import { ErrorBoundary } from "./ErrorBoundary";
import { HistorySection } from "./charts";
import { Icon, ModuleIcon } from "./Icons";

export interface CardProps {
  instance: InstanceUpdate;
}

/** The Instances page can open or close every card at once; each card keeps its own choice in this browser. */
export const setAllCards = (open: boolean) => window.dispatchEvent(new CustomEvent("lumina:cards", { detail: open }));

function useOpen(key: string): [boolean, () => void] {
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(key) === "1"; } catch { return false; }
  });
  useEffect(() => {
    const all = (e: Event) => {
      const o = Boolean((e as CustomEvent<boolean>).detail);
      try { localStorage.setItem(key, o ? "1" : "0"); } catch { /* storage unavailable */ }
      setOpen(o);
    };
    window.addEventListener("lumina:cards", all);
    return () => window.removeEventListener("lumina:cards", all);
  }, [key]);
  return [open, () => setOpen((o) => {
    try { localStorage.setItem(key, o ? "0" : "1"); } catch { /* storage unavailable */ }
    return !o;
  })];
}

export const slug = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "-");

export function CardShell({ instance, tag, children, historyPrefer }: CardProps & { tag: string; children: ReactNode; historyPrefer?: string[] }) {
  const { can, alertsFor, notify, edit, go, instances, reloadInstances, maintenanceFor } = useLumina();
  const remote = instance.remote;
  const viewRemote = useContext(RemoteView);
  const maint = remote ? null : maintenanceFor(instance.instanceId);
  const [open, toggle] = useOpen(`lumina:card:${instance.instanceId}`);
  const [busy, setBusy] = useState(false);
  const WEIGHT: Record<string, number> = { critical: 0, warning: 1, info: 3 };
  const alerts = (remote
    ? remote.alerts.map((a) => ({ key: `${a.title}|${a.detail}`, severity: a.severity, title: a.title, detail: a.detail, known: a.acknowledged === true, quiet: false }))
    : alertsFor(instance.instanceId).map((a) => ({ key: a.key, severity: a.severity, title: a.origin ? `${a.origin.device}: ${a.origin.title}` : a.title, detail: a.detail, known: isKnown(a), quiet: ["held", "away"].includes(standingOf(a)) }))
  ).sort((a, b) => (a.known && a.severity !== "info" ? 2 : WEIGHT[a.severity]) - (b.known && b.severity !== "info" ? 2 : WEIGHT[b.severity])); // worst first, what is known after it, notes last
  // a closed device is a tile: its worst three, or two and how many more
  const most = open ? 6 : alerts.length > 3 ? 2 : 3;
  const mark = markOf(instance, alerts.filter((a) => a.severity !== "info" && !a.quiet));
  const ids = instances.map((i) => i.instanceId);
  const idx = ids.indexOf(instance.instanceId);

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
    return label;
  }

  const move = (delta: number) => {
    const next = [...ids];
    const j = idx + delta;
    if (j < 0 || j >= next.length) return;
    [next[idx], next[j]] = [next[j], next[idx]];
    void run("move", async () => { await api.reorder(next); await reloadInstances(); });
  };

  return (
    <section className={open ? "panel inst open" : "panel inst"} data-status={instance.status} id={`inst-${slug(instance.instanceId)}`}>
      <div className="card-head">
        <button className="card-title" onClick={toggle} aria-expanded={open}>
          <ModuleIcon moduleId={instance.moduleId} />
          <span className={`dot ${mark}`} role="img" aria-label={markWords(mark)} title={markWords(mark)} />
          <span className="name" title={instance.instanceId}>{instance.instanceId}</span>
          <span className="tag">{tag}</span>
          {instance.protected && <span className="tag" title="Protected: nothing on it can be stopped, restarted or deleted from Lumina" style={{ borderColor: "var(--accent)" }}>protected</span>}
          <span className="chevron" style={{ marginLeft: 2 }}><Icon name={open ? "chev-down" : "chev-right"} size={14} /></span>
        </button>
        <span className="card-summary">{summarize(instance)}</span>
        <div className="card-tools">
          <span className="meta">{remote ? `${remote.label} · ${instance.at ? ago(instance.at) : "no data yet"}` : instance.enabled ? `${ago(instance.at)}${open ? ` · every ${every(instance.intervalMs)}` : ""}` : "paused"}</span>
          {!remote && can.operate && instance.enabled && (
            <button className="btn sm icon" title="Refresh now" disabled={busy} onClick={() => run("refresh", () => api.refresh(instance.instanceId))}><Icon name="refresh" size={14} /></button>
          )}
          {!remote && can.admin && (
            <>
              {/* the rarer management buttons; a closed device tile on the Devices grid shows them only once it is opened */}
              <span className="card-admin">
              <button className="btn sm" disabled={busy} title={instance.enabled ? "Stop checking this device; it no longer counts toward the health status" : "Start checking this device again"} onClick={() => run("toggle", async () => {
                const was = instance.enabled;
                await api.setEnabled(instance.instanceId, !was);
                await reloadInstances();
                if (was) notify(`${instance.instanceId} paused: it is not checked and does not count toward the health status`, false, { label: "Undo", run: () => void run("resume", async () => { await api.setEnabled(instance.instanceId, true); await reloadInstances(); }) });
              })}>
                {instance.enabled ? "Pause" : "Resume"}
              </button>
              <button className="btn sm" disabled={busy} title={instance.protected ? "Allow stop, restart and delete actions on this device again" : "Switch off every stop, restart, shutdown and delete action for this device (buttons, API and schedules)"}
                onClick={() => {
                  void (async () => {
                    if (instance.protected && !(await ask({ title: `Unprotect ${instance.instanceId}?`, body: <span>Its stop, restart and shutdown buttons come back.</span>, confirm: "Unprotect", danger: true }))) return;
                    await run("protect", async () => { await api.setProtected(instance.instanceId, !instance.protected); await reloadInstances(); notify(instance.protected ? "Unprotected" : "Protected: stop, restart and delete actions are switched off"); });
                  })();
                }}>{instance.protected ? "Unprotect" : "Protect"}</button>
              <button className="btn sm icon" title="Move up" disabled={busy || idx <= 0} onClick={() => move(-1)}><Icon name="chev-up" size={14} /></button>
              <button className="btn sm icon" title="Move down" disabled={busy || idx === ids.length - 1} onClick={() => move(1)}><Icon name="chev-down" size={14} /></button>
              </span>
              <button className="btn sm" onClick={() => edit(instance.instanceId)}>Edit</button>
              <span className="card-admin">
              <button
                className="btn sm danger"
                disabled={busy}
                onClick={() => {
                  void (async () => {
                    if (!(await ask({ title: `Remove ${instance.instanceId}?`, body: <span>Its settings and all of its history are deleted. This cannot be undone. To only stop checking it, use Pause.</span>, confirm: "Remove", danger: true, typeName: instance.instanceId }))) return;
                    await run("remove", async () => { await api.removeInstance(instance.instanceId); await reloadInstances(); notify("Device removed"); });
                  })();
                }}
              >Remove</button>
              </span>
            </>
          )}
        </div>
      </div>

      {maint && (
        <div className="pills"><button className="pill maint" onClick={() => go("maintenance")} title={maint.note ?? undefined}><i className="dot info" /><span>Maintenance: {maint.name} until {new Date(maint.endsAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} — notifications are muted</span></button></div>
      )}
      {alerts.length > 0 && (
        <div className="pills">
          {alerts.slice(0, most).map((a) => (
            <button key={a.key} className={`pill ${a.known ? "known" : a.severity}`} title={`${a.known ? "Known: someone acknowledged it. " : ""}${a.detail ?? a.title}`} onClick={() => go("alerts")}>
              <i className={`dot ${a.severity}`} /><span>{a.title}</span>
            </button>
          ))}
          {alerts.length > most && <button className="pill" title="Open the Alerts page" onClick={() => go("alerts")}>+{alerts.length - most} more</button>}
        </div>
      )}

      {instance.enabled && instance.status !== "connected" && instance.error && (() => {
        const why = plainError(instance.error);
        return (
          <div className={isRetrying(instance) ? "problem warn" : "problem"}>
            <b>{why.cause}.</b> {isRetrying(instance) ? "Lumina is trying again." : why.next}
            {instance.okAt ? ` Last good data ${ago(instance.okAt)}.` : " No data has been read from it yet."}
            {instance.error !== why.cause && instance.error !== "unreachable" && <details><summary>Technical detail</summary><code>{instance.error}</code></details>}
          </div>
        );
      })()}
      {open && isStale(instance) && <div className="problem warn">The figures below are the last ones received{instance.okAt ? `, ${ago(instance.okAt)}` : ""}. They are not live.</div>}
      {!instance.enabled && open && <div className="empty">This device is paused, so nothing is being checked. Resume it to see data again.</div>}

      {open && instance.enabled && (
        <>
          <div className={isStale(instance) ? "is-old" : undefined}>
            <ErrorBoundary what={`The details of ${instance.instanceId}`}>{children}</ErrorBoundary>
          </div>
          {!viewRemote && <HistorySection instanceId={instance.instanceId} prefer={historyPrefer} />}
        </>
      )}
    </section>
  );
}

/** Amber from 90%, red from 97%: the lines the alerts use for disks, so a bar never says more than its alert. */
export const barClass = (ratio: number) => (ratio >= 0.97 ? "bad" : ratio >= 0.9 ? "warn" : "");
export const lowBarClass = (ratio: number) => (ratio < 0.2 ? "bad" : ratio < 0.5 ? "warn" : "");
export const clamp = (n: number) => `${Math.max(0, Math.min(100, n))}%`;
