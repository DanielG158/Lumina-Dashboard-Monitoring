import { flushSync } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { useSpeedUnit } from "./components/UnitToggle";
import { api, type AlertsPayload, type AuthStatus, type InstanceUpdate, type MaintenanceStatus, type ModuleInfo } from "./api";
import { LoginDialog, SetupScreen } from "./components/AuthDialogs";
import { Icon, LuminaMark } from "./components/Icons";
import { ThemeMenu } from "./components/ThemeMenu";
import { LuminaContext, canOf, roleOf, type Load, type Lumina } from "./context";
import { DialogHost } from "./components/Dialog";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Finder } from "./components/Finder";
import { HelpDialog } from "./components/Help";
import { TabBar } from "./components/TabBar";
import { hasUnsaved, okToLeave } from "./unsaved";
import { AlertsPage } from "./pages/AlertsPage";
import { AuditPage } from "./pages/AuditPage";
import { NetworkPage } from "./pages/NetworkPage";
import { EnergyPage } from "./pages/EnergyPage";
import { SummaryPage } from "./pages/SummaryPage";
import { MaintenancePage } from "./pages/MaintenancePage";
import { InstancesPage } from "./pages/InstancesPage";
import { Overview } from "./pages/Overview";
import { WallPage } from "./pages/WallPage";
import { SettingsPage } from "./pages/SettingsPage";
import { sortOut } from "./attention";
import { parseWithin } from "./jump";
import { badge, keepUp } from "./device";
import { applyTheme } from "./theme";
import "./styles.css";

const NAV_ICON: Record<string, string> = { overview: "dash", instances: "cube", alerts: "bell", summary: "chart", energy: "bolt", network: "netcheck", maintenance: "wrench", settings: "gear", audit: "list" };
const TABS = ["overview", "instances", "alerts", "summary", "energy", "network", "maintenance", "settings", "audit", "tv"] as const;
type Tab = (typeof TABS)[number];
const readTabOf = (hash: string): Tab => {
  const t = hash.replace(/^#\/?/, "").split(/[/?]/)[0] as Tab;
  return TABS.includes(t) ? t : "overview";
};
const readTab = () => readTabOf(location.hash);

const byPosition = (a: InstanceUpdate, b: InstanceUpdate) => a.position - b.position || a.instanceId.localeCompare(b.instanceId);
const EMPTY_ALERTS: AlertsPayload = { active: [], recent: [], muted: [] };

export function App() {
  useSpeedUnit(); // re-draw everything when the speed unit is switched
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [modules, setModules] = useState<ModuleInfo[]>([]);
  const [instances, setInstances] = useState<InstanceUpdate[]>([]);
  const [alerts, setAlerts] = useState<AlertsPayload>(EMPTY_ALERTS);
  const [maintenance, setMaintenance] = useState<MaintenanceStatus | null>(null);
  const [connected, setConnected] = useState(false);
  const [toast, setToast] = useState<{ msg: string; bad?: boolean; action?: { label: string; run: () => void } } | null>(null);
  const [loaded, setLoaded] = useState<{ instances: Load; alerts: Load }>({ instances: "loading", alerts: "loading" });
  const [help, setHelp] = useState(false);
  const [finding, setFinding] = useState(false);
  const [tab, setTab] = useState<Tab>(readTab());
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [login, setLogin] = useState<{ notice?: string } | null>(null);
  const [clock, setClock] = useState(Date.now());
  const toastTimer = useRef<number | undefined>(undefined);

  const role = roleOf(auth);
  const can = canOf(role);

  const notify = useCallback((msg: string, bad = false, action?: { label: string; run: () => void }) => {
    setToast({ msg, bad, action });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), action ? 10_000 : bad ? 7000 : 4000);
  }, []);

  // A failed first load is shown as such; a later failure keeps what was already there.
  const mark = useCallback((k: "instances" | "alerts", v: Load) => setLoaded((l) => (l[k] === v || (l[k] === "ok" && v === "failed") ? l : { ...l, [k]: v })), []);
  const reloadAlerts = useCallback(async () => { try { setAlerts(await api.alerts()); mark("alerts", "ok"); } catch { mark("alerts", "failed"); } }, [mark]);
  const reloadMaintenance = useCallback(async () => { try { setMaintenance(await api.maintenance()); } catch { /* not allowed or offline */ } }, []);
  const reloadInstances = useCallback(async () => { try { setInstances((await api.instances()).sort(byPosition)); mark("instances", "ok"); } catch { mark("instances", "failed"); } }, [mark]);
  const reloadAuth = useCallback(async () => {
    try { setAuth(await api.authStatus()); } catch { setAuth({ setupRequired: false, setupCodeRequired: false, openAccess: false, publicView: true, user: null }); }
  }, []);

  useEffect(() => { applyTheme(); void reloadAuth(); }, [reloadAuth]);
  useEffect(() => {
    const t = setInterval(() => setClock(Date.now()), 30_000);
    // and on the minute itself, so the clock in the bar and the large one on the Overview never differ
    let turn = 0;
    const next = () => { turn = window.setTimeout(() => { setClock(Date.now()); next(); }, 60_000 - (Date.now() % 60_000) + 20); };
    next();
    return () => { clearInterval(t); clearTimeout(turn); };
  }, []);

  // A screen that is left on for weeks must not quietly show old numbers: say so when the link drops or no fresh data arrives,
  // and pick up a new Lumina version by itself.
  const [lostAt, setLostAt] = useState<number | null>(null);
  const everConnected = useRef(false);
  useEffect(() => {
    if (connected) { everConnected.current = true; setLostAt(null); return; }
    // a page that never managed to connect at all has to say so too, only a little later
    const t = window.setTimeout(() => setLostAt(Date.now()), everConnected.current ? 8_000 : 20_000);
    return () => window.clearTimeout(t);
  }, [connected]);
  useEffect(() => {
    if (lostAt === null) return;
    const t = setInterval(() => setClock(Date.now()), 5_000);
    return () => clearInterval(t);
  }, [lostAt]);
  const newest = instances.reduce((m, i) => (i.enabled && i.at ? Math.max(m, i.at) : m), 0);
  const slowest = instances.reduce((m, i) => (i.enabled ? Math.max(m, i.intervalMs) : m), 0);
  const noFresh = connected && newest > 0 && clock - newest > Math.max(5 * 60_000, slowest * 6);
  const stale = lostAt !== null || noFresh;
  useEffect(() => { document.body.classList.toggle("is-stale", stale); return () => document.body.classList.remove("is-stale"); }, [stale]);
  useEffect(() => {
    const loaded = () => document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.getAttribute("src") ?? null;
    const check = async (force = false) => {
      try {
        const html = await (await fetch("/", { cache: "no-store" })).text();
        const now = /<script[^>]+type="module"[^>]+src="([^"]*\/assets\/[^"]+)"/.exec(html)?.[1];
        const mine = loaded();
        if (now && mine && now !== mine) window.location.reload();
        else if (force) window.location.reload();
      } catch { /* still offline: try again later */ }
    };
    const timer = setInterval(() => void check(), 10 * 60_000);
    // After a restart the page may be an old build: compare once the link is back.
    if (connected && everConnected.current && lostAt === null) void check();
    // Disconnected for 5+ minutes while the server answers: the socket is stuck, so start over.
    const stuck = lostAt !== null ? setTimeout(() => { fetch("/health", { cache: "no-store" }).then((r) => { if (r.ok) window.location.reload(); }).catch(() => undefined); }, 5 * 60_000) : undefined;
    return () => { clearInterval(timer); if (stuck) clearTimeout(stuck); };
  }, [connected, lostAt]);

  useEffect(() => {
    // The browser's Back and Forward buttons ask about unsaved edits too, like the menu does.
    let here = location.hash;
    const onHash = () => {
      const next = readTab(), target = location.hash;
      if (next === readTabOf(here) || !hasUnsaved()) { here = target; return setTab(next); }
      history.replaceState(null, "", here);
      void okToLeave().then((ok) => { if (ok) { here = target; location.hash = target; } });
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    const onUnauthorized = () => {
      if (auth?.user) { notify("Your session ended — please sign in again", true); void reloadAuth(); }
      else setLogin({ notice: "Sign in to do that." });
    };
    window.addEventListener("lumina:unauthorized", onUnauthorized);
    return () => window.removeEventListener("lumina:unauthorized", onUnauthorized);
  }, [auth?.user, notify, reloadAuth]);

  // With account setup skipped there is no account to wait for: open access must load data like any other install.
  const allowed = !!auth && (auth.openAccess || (!auth.setupRequired && (auth.publicView || !!auth.user)));
  const identity = auth?.user?.username ?? "";

  useEffect(() => {
    if (!allowed) return;
    api.modules().then(setModules).catch(() => undefined);
    void reloadAlerts();
    void reloadInstances();
    void reloadMaintenance();
    const socket: Socket = io();
    let timer: number | undefined;
    socket.on("connect", () => setConnected(true));
    socket.on("disconnect", () => setConnected(false));
    socket.on("snapshot", (list: InstanceUpdate[]) => { setInstances([...list].sort(byPosition)); mark("instances", "ok"); });
    // while the first load has not succeeded, keep asking
    const retry = window.setInterval(() => { if (!socket.connected) { void reloadInstances(); void reloadAlerts(); } }, 15_000);
    socket.on("module:update", (u: InstanceUpdate) =>
      setInstances((prev) => {
        const i = prev.findIndex((x) => x.instanceId === u.instanceId);
        const next = i === -1 ? [...prev, u] : prev.map((x, k) => (k === i ? { ...u, position: x.position, dependsOn: x.dependsOn } : x));
        return next.sort(byPosition);
      }),
    );
    socket.on("alerts:changed", () => { window.clearTimeout(timer); timer = window.setTimeout(() => void reloadAlerts(), 300); });
    socket.on("instances:reordered", () => void reloadInstances());
    socket.on("maintenance:changed", () => void reloadMaintenance());
    return () => { window.clearTimeout(timer); window.clearInterval(retry); socket.disconnect(); };
  }, [allowed, identity, mark, reloadAlerts, reloadInstances, reloadMaintenance]);

  // A wall display should keep the screen awake and show problems in the tab title.
  useEffect(() => {
    document.body.classList.toggle("kiosk", tab === "tv");
    let lock: { release: () => Promise<void> } | null = null;
    if (tab === "tv") (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<typeof lock> } }).wakeLock?.request("screen").then((l) => { lock = l; }).catch(() => undefined);
    return () => { document.body.classList.remove("kiosk"); void lock?.release().catch(() => undefined); };
  }, [tab]);
  useEffect(() => { const n = sortOut(alerts.active).problem.length; document.title = n ? `(${n}) Lumina` : "Lumina"; if (loaded.alerts === "ok") badge(n); }, [alerts.active, loaded.alerts]);
  // for admins, and only when they switched the daily look on
  const [newer, setNewer] = useState<string | null>(null);
  useEffect(() => { if (!can.admin) { setNewer(null); return; } const look = () => void api.update().then((u) => setNewer(u.latest)).catch(() => undefined); look(); const t = setInterval(look, 3 * 3_600_000); return () => clearInterval(t); }, [can.admin]);
  useEffect(() => { if (identity) void keepUp().catch(() => undefined); }, [identity]);

  const go = useCallback((t: string, keepScroll = false) => {
    const apply = () => { location.hash = `#/${t}`; setTab(t.split("/")[0] as Tab); if (!keepScroll) window.scrollTo({ top: 0 }); };
    // the page turns over instead of jumping: the old one lifts away, the new one settles, and the tab's rule slides across
    const move = () => {
      const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
      const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      if (!doc.startViewTransition || calm || document.hidden) return apply();
      doc.startViewTransition(() => flushSync(apply));
    };
    if (!hasUnsaved()) return move();
    void okToLeave().then((ok) => { if (ok) move(); });
  }, []);
  const show = useCallback((id: string, row?: string) => {
    // the card and its guest tables are opened before the page draws them
    try {
      const inner = parseWithin(row);
      for (const card of inner.device ? [id, inner.device] : [id]) localStorage.setItem(`lumina:card:${card}`, "1");
      if (inner.row) for (const s of ["vms", "cts"]) localStorage.setItem(`lumina:section:proxmox:${inner.device ?? id}:${s}`, "0");
    } catch { /* storage unavailable: the card just stays closed */ }
    go(`instances/${encodeURIComponent(id)}${row ? `/${encodeURIComponent(row)}` : ""}`, true);
  }, [go]);

  const ctx: Lumina = useMemo(() => ({
    auth, role, can, modules, instances, alerts, connected, notify, loaded, show,
    alertsFor: (id) => alerts.active.filter((a) => a.instanceId === id),
    maintenance,
    maintenanceFor: (id) => maintenance?.active.find((a) => a.scope.includes("*") || a.scope.includes(id)) ?? null,
    reloadMaintenance,
    reloadAuth, reloadAlerts, reloadInstances,
    requireLogin: () => setLogin({}),
    go,
    edit: (id) => { setAdding(false); setEditing(id); if (location.hash !== "#/instances") go("instances"); },
    startAdding: () => { setEditing(null); setAdding(true); if (location.hash !== "#/instances") go("instances"); },
  }), [auth, role, can, modules, instances, alerts, maintenance, connected, notify, loaded, show, reloadAuth, reloadAlerts, reloadInstances, reloadMaintenance, go]);

  async function enterTv() {
    try { await document.documentElement.requestFullscreen?.(); } catch { /* not allowed */ }
    go("tv");
  }
  async function exitTv() {
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
    go("overview");
  }

  useEffect(() => {
    if (tab === "tv") return;
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      // the search box opens from anywhere, also while typing in a field; not on top of another dialog
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        if (document.querySelector(".overlay:not(.finder-over)")) return;
        e.preventDefault(); setFinding((f) => !f); return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || document.querySelector(".overlay")) return;
      if (e.key === "?") setHelp(true);
      else if (e.key === "/") { const s = document.querySelector<HTMLInputElement>('input[type="search"]'); e.preventDefault(); if (s) s.focus(); else setFinding(true); }
      else if (e.key.toLowerCase() === "t") void enterTv();
      else if (/^[1-8]$/.test(e.key)) { const b = document.querySelectorAll<HTMLButtonElement>(".nav button")[Number(e.key) - 1]; b?.click(); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  // The menu gets a row of its own when it does not fit next to the rest. How much there is differs per person (an admin has more
  // pages) and per site (a name, a count, a newer version), so it is measured instead of guessed from the width of the screen.
  const bar = useRef<HTMLElement>(null);
  const [twoRows, setTwoRows] = useState(false);
  const measure = useCallback(() => {
    const el = bar.current;
    if (!el || el.children.length < 3) return;
    const [brand, nav, right] = [...el.children] as HTMLElement[];
    const menu = [...nav.children].reduce((w, c) => w + (c as HTMLElement).offsetWidth + 2, 0);
    setTwoRows(brand.offsetWidth + menu + right.offsetWidth + 60 > el.clientWidth);
  }, []);
  useLayoutEffect(measure); // after every change of what is in it
  useEffect(() => {
    window.addEventListener("resize", measure);
    void document.fonts?.ready.then(measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure]);

  if (!auth) return <div className="authscreen"><div className="sub">Loading…</div></div>;
  if (auth.setupRequired && !auth.openAccess) return <><SetupScreen codeRequired={auth.setupCodeRequired} onDone={async () => { await reloadAuth(); }} /><DialogHost /></>;
  if (!auth.publicView && !auth.user && !auth.openAccess) {
    return <div className="authscreen"><LoginDialog notice="Sign in to view this dashboard." onClose={() => undefined} onDone={() => void reloadAuth()} /></div>;
  }

  // the badge counts what nobody has reacted to yet; notes and known problems are on the page itself
  const live = sortOut(alerts.active).problem;
  const crit = live.filter((a) => a.severity === "critical").length;
  const tabs: [Tab, string][] = [["overview", "Overview"], ["instances", "Devices"], ["alerts", "Alerts"], ["summary", "Summary"], ["energy", "Energy"], ["network", "Network"], ["maintenance", "Maintenance"]];
  if (auth.user || auth.openAccess) tabs.push(["settings", "Settings"]);
  if (can.admin) tabs.push(["audit", "Audit log"]);

  const finish = (msg: string) => { setAdding(false); setEditing(null); notify(msg); void reloadInstances(); };

  return (
    <LuminaContext.Provider value={ctx}>
      {tab === "tv" ? (
        <ErrorBoundary what="The wall display"><WallPage onExit={() => void exitTv()} /></ErrorBoundary>
      ) : (
        <div className={`app ${tab === "overview" ? "fit" : ""}`}>
          <header className={twoRows ? "topbar two" : "topbar"} ref={bar}>
            <div className="brand"><LuminaMark size={28} />Lumina<span className="version" title={`Lumina version ${__LUMINA_VERSION__}`}>v{__LUMINA_VERSION__}</span>{newer && <a className="tag new" href="#/settings/care" title="See what is new and how to update">{newer} available</a>}{auth.siteName ? <small>{auth.siteName}</small> : null}</div>
            <nav className="nav" aria-label="Sections">
              {tabs.map(([id, label]) => (
                <button key={id} className={tab === id ? "on" : ""} onClick={() => go(id)}>
                  <Icon name={NAV_ICON[id] ?? "default"} size={17} />
                  <span className="nav-label">{label}</span>
                  {tab === id && <span className="nav-ink" aria-hidden="true" />}
                  {id === "alerts" && live.length > 0 && <span className={`badge ${crit ? "" : "warn"}`} title={`${live.length} problem${live.length === 1 ? "" : "s"} nobody has acknowledged`}>{live.length}</span>}
                  {id === "maintenance" && (maintenance?.active.length ?? 0) > 0 && <span className="badge" style={{ background: "var(--accent)", color: "var(--on-accent)" }}>on</span>}
                </button>
              ))}
            </nav>
            <div className="right">
              <span className="live" role="status" title={connected ? "Receiving live updates" : "Reconnecting…"}><span className={`dot ${connected ? "up" : "down"}`} /><span className="live-text">{connected ? "live" : "offline"}</span></span>
              <span className="clock">{new Date(clock).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</span>
              <button className="btn sm find" onClick={() => setFinding(true)} title="Find any device, VM, disk, page or action (Ctrl K)" aria-label="Find anything"><Icon name="search" size={14} /><span className="find-label">Find</span><kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</kbd></button>
              <ThemeMenu />
              <button className="btn sm help-enter" onClick={() => setHelp(true)} title="What this page shows, and keyboard shortcuts">Help</button>
              <button className="btn sm tv-enter" onClick={() => void enterTv()} title="Full-screen wall display that stays awake">TV mode</button>
              {auth.user ? (
                <button className="btn sm account" onClick={() => go("settings")} title="Account and settings">{auth.user.username} · {auth.user.role}</button>
              ) : (
                <button className="btn sm primary" onClick={() => setLogin({})}>Sign in</button>
              )}
            </div>
          </header>
          <TabBar tabs={tabs} current={tab} icons={NAV_ICON} alerts={live.length} critical={crit > 0} onGo={go} onHelp={() => setHelp(true)} />

          {auth.openAccess && (
            <div className="panel notice" style={{ borderColor: "var(--warn)", display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", padding: "8px 14px" }}>
              <span className="dot pending" />
              <span style={{ flex: 1, minWidth: 220 }}><b>Open access.</b> No accounts exist, so anyone who can reach this page can control everything.</span>
              <button className="btn sm primary" onClick={() => { go("settings"); }}>Create an admin account</button>
            </div>
          )}
          <ErrorBoundary key={tab} what="This page">
            <div className="page-turn">
            {tab === "overview" && <Overview />}
            {tab === "instances" && <InstancesPage adding={adding} editing={editing} onClose={() => { setAdding(false); setEditing(null); }} onDone={finish} />}
            {tab === "alerts" && <AlertsPage />}
            {tab === "summary" && <SummaryPage />}
            {tab === "energy" && <EnergyPage />}
            {tab === "network" && <NetworkPage />}
            {tab === "maintenance" && <MaintenancePage />}
            {tab === "settings" && (auth.user || auth.openAccess) && <SettingsPage />}
            {tab === "audit" && can.admin && <AuditPage />}
            </div>
          </ErrorBoundary>
        </div>
      )}

      {login && <LoginDialog notice={login.notice} onClose={() => setLogin(null)} onDone={() => { setLogin(null); void reloadAuth(); notify("Signed in"); }} />}
      {stale && (
        <div className="stale-banner" role="alert">
          {lostAt !== null ? (everConnected.current ? "Connection to Lumina lost" : "Cannot connect to Lumina") : "No fresh data"}
          <span className="sub">
            {lostAt !== null ? "Trying to reconnect. " : "Lumina is not receiving updates. "}
            {newest ? <>What you see is from {new Date(newest).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} and may be out of date.</> : "Nothing has been received yet."}
          </span>
        </div>
      )}
      {finding && <Finder onClose={() => setFinding(false)} onTv={() => void enterTv()} onHelp={() => setHelp(true)} />}
      {help && <HelpDialog page={tab} onClose={() => setHelp(false)} />}
      <DialogHost />
      {toast && <div className={`toast ${toast.bad ? "bad" : ""}`} role="status">{toast.msg}{toast.action && <button className="btn sm" style={{ marginLeft: 10 }} onClick={() => { const a = toast.action!; setToast(null); a.run(); }}>{toast.action.label}</button>}</div>}
    </LuminaContext.Provider>
  );
}
