import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLumina } from "../context";
import { Spark } from "../components/charts";
import { Icon } from "../components/Icons";
import { ago, gather, summarize } from "../summaries";
import { healthDot, healthLevel, instanceDot, isDown, isRetrying, isWaiting, levelDot, plainDetail, press, type Level } from "../status";
import { useOverviewDetail } from "../overviewPref";
import { orderOf, useBurnInLayout, useDisplayPrefs } from "../shuffle";
import { forecastText, useCycleEnergy, useForecasts } from "../hooks";
import { deviceOf, headlineOf, isKnown, placeOf, quietSince, sortOut, titleOf } from "../attention";
import { clockTime, mbps, money } from "../format";
import { Ghost, SkelRows, lastDeviceCount, rememberDeviceCount, useHandoff } from "../components/Skeleton";

function useNow(ms: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/**
 * Detail levels, most to least. Each step shows a little less so that what remains can stay readable. Each column has its own level:
 * a long list on the left is no reason to hide devices on the right.
 */
interface LeftLevel { chips: number; busy: number; storage: number; /** the list of servers repeats what the devices on the right say */ servers: boolean }
interface RightLevel { alerts: number; recent: number; devices: "all" | "troubled" }
const LEFT_LEVELS: LeftLevel[] = [
  { chips: 999, busy: 6, storage: 999, servers: true }, { chips: 999, busy: 5, storage: 8, servers: true }, { chips: 999, busy: 4, storage: 6, servers: true }, { chips: 24, busy: 4, storage: 5, servers: true },
  { chips: 16, busy: 4, storage: 5, servers: false }, { chips: 12, busy: 3, storage: 4, servers: false }, { chips: 8, busy: 3, storage: 3, servers: false }, { chips: 6, busy: 0, storage: 3, servers: false }, { chips: 4, busy: 0, storage: 0, servers: false },
];
const RIGHT_LEVELS: RightLevel[] = [
  { alerts: 12, recent: 4, devices: "all" }, { alerts: 8, recent: 2, devices: "all" }, { alerts: 8, recent: 0, devices: "all" }, { alerts: 6, recent: 0, devices: "all" },
  { alerts: 8, recent: 0, devices: "troubled" }, { alerts: 6, recent: 0, devices: "troubled" }, { alerts: 5, recent: 0, devices: "troubled" }, { alerts: 4, recent: 0, devices: "troubled" }, { alerts: 3, recent: 0, devices: "troubled" },
];
type Side = "left" | "right";
const LAST: Record<Side, number> = { left: LEFT_LEVELS.length - 1, right: RIGHT_LEVELS.length - 1 };
/** Smallest text a column may ever shrink to; below this nobody can read a wall from across the room. */
const FLOOR = 13;
/** While something can still be left out, text shrinks no further than this share of the normal size: fewer rows beat tiny ones. */
const COMFORT = 0.86;
/** Largest a column may grow, so no panel ever outshouts the headline in the banner. */
const MAX_SCALE = 1.25;

/** Sizes each column on its own, to the largest text at which nothing in it is cut off, so a short column does not waste space. */
function useFitText(ref: React.RefObject<HTMLDivElement | null>, deps: unknown[], level: Record<Side, number>, onStuck: (side: Side) => void) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const columns = [...el.querySelectorAll<HTMLElement>(".cols > div")];
      if (window.innerWidth <= 1000) { columns.forEach((c) => { c.style.fontSize = ""; }); return; }
      const base = parseFloat(getComputedStyle(el).fontSize) || 14;
      columns.forEach((col, n) => {
        const side: Side = n === 0 ? "left" : "right";
        const floor = level[side] < LAST[side] ? Math.max(FLOOR, base * COMFORT) : FLOOR;
        const overflows = () => col.scrollHeight > col.clientHeight + 1 || [...col.querySelectorAll<HTMLElement>(".pbody")].some((p) => p.scrollHeight > p.clientHeight + 1);
        let lo = Math.min(floor, base), hi = Math.max(lo, base * MAX_SCALE);
        col.style.fontSize = `${hi}px`;
        if (!overflows()) return;
        for (let i = 0; i < 7; i++) {
          const mid = (lo + hi) / 2;
          col.style.fontSize = `${mid}px`;
          if (overflows()) hi = mid; else lo = mid;
        }
        col.style.fontSize = `${lo}px`;
        // Even the smallest comfortable text does not fit: show less rather than shrinking further or clipping.
        if (overflows()) onStuck(side);
      });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    window.addEventListener("resize", fit);
    // Content can settle after the first measurement (data arriving, wrapping changes), so check again every few seconds.
    const again = window.setInterval(fit, 3000);
    return () => { ro.disconnect(); window.removeEventListener("resize", fit); window.clearInterval(again); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** "A", "A and B", "A, B +2 more" */
const names = (list: string[]) => {
  const u = [...new Set(list)];
  return u.length <= 1 ? u[0] ?? "" : u.length === 2 ? `${u[0]} and ${u[1]}` : `${u[0]}, ${u[1]} +${u.length - 2} more`;
};
const rank = (l: Level) => (l === "critical" ? 0 : l === "warning" ? 1 : 2);
const MAX_TILES = 6;

interface Kpi {
  key: string;
  label: string;
  value: ReactNode;
  unit?: string;
  sub?: string;
  level: Level;
  go: string;
  spark?: { instanceId: string; metric: string; unit: string };
  icon: string;
  /** the alerts that say the same as this tile: once all of them are known, the tile stops calling for attention too */
  about?: RegExp;
}

export function Overview({ kiosk = false, onExit }: { kiosk?: boolean; onExit?: () => void }) {
  const L = useLumina();
  const detail = useOverviewDetail();
  const now = useNow(1000);
  // which numbers count as old only changes slowly, so this is not redone every second
  const tick = Math.floor(now / 15_000);
  const fleet = useMemo(() => gather(L.instances), [L.instances, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const energy = useCycleEnergy();
  const forecasts = useForecasts();
  const everything = L.alerts.active;
  // Only what nobody has reacted to yet sets the headline. Known problems stay in sight, but quietly; notes only as a number.
  const sorted = useMemo(() => sortOut(everything), [everything]);
  // alerts held back because the device they sit behind is down are folded into that device's own alert
  const active = sorted.problem;
  const heldBack = everything.filter((a) => a.suppressed).length;
  const behind = new Map<string, Set<string>>();
  for (const a of everything) if (a.heldBy && !a.suppressed) behind.set(a.heldBy, (behind.get(a.heldBy) ?? new Set()).add(a.instanceId));
  const heldDevices = new Set([...behind.values()].flatMap((s) => [...s]));
  const maintNow = L.maintenance?.active ?? [];
  const inMaint = maintNow.length > 0;
  const critList = active.filter((a) => a.severity === "critical");
  const warnList = active.filter((a) => a.severity === "warning");
  const crit = critList.length, warn = warnList.length;
  const maintained = (id: string) => L.maintenanceFor(id) !== null;
  /** every open problem of this device is one somebody said they know about */
  const allKnown = (id: string, keys = "") => { const l = everything.filter((a) => a.instanceId === id && a.severity !== "info" && a.key.startsWith(keys)); return l.length > 0 && l.every(isKnown); };
  const down = L.instances.filter((i) => isDown(i, now) && !maintained(i.instanceId) && !heldDevices.has(i.instanceId) && !allKnown(i.instanceId, "unreachable"));
  // one missed answer is not worth changing the headline for: it has to last a moment
  const lasting = (i: (typeof L.instances)[number]) => !i.failingSince || now - i.failingSince >= Math.max(10_000, Math.min(i.intervalMs, 30_000));
  const retrying = L.instances.filter((i) => i.enabled && i.status === "degraded" && lasting(i) && !maintained(i.instanceId) && !heldDevices.has(i.instanceId));
  const waiting = L.instances.filter(isWaiting);
  const loadingNow = L.loaded.instances === "loading";
  const devPhase = useHandoff(!loadingNow);
  useEffect(() => { if (L.loaded.instances === "ok") rememberDeviceCount(L.instances.length); }, [L.loaded.instances, L.instances.length]);
  const failed = L.loaded.instances === "failed" || L.loaded.alerts === "failed";
  const level: Level = crit || down.length ? "critical" : warn || retrying.length || failed ? "warning" : loadingNow || L.loaded.alerts === "loading" || waiting.length ? "neutral" : "ok";
  const quiet = level === "ok" && inMaint;
  const title = loadingNow ? "Loading…"
    : down.length ? `${names(down.map((i) => i.instanceId))} unreachable`
    : crit === 1 ? headlineOf(critList[0])
    : crit ? `${crit} critical issues: ${names(critList.map(deviceOf))}`
    : warn === 1 ? headlineOf(warnList[0])
    : warn ? `${warn} warnings: ${names(warnList.map(deviceOf))}`
    : retrying.length ? `${names(retrying.map((i) => i.instanceId))} ${retrying.every(isRetrying) ? "not answering, retrying" : "needs a look"}`
    : failed ? "Could not load the latest status"
    : waiting.length ? "Waiting for first data…"
    : L.loaded.alerts === "loading" ? "Checking for problems…"
    : quiet ? "Maintenance in progress"
    : fleet.total === 0 ? (fleet.paused.length ? "Everything is paused" : "Nothing connected yet")
    : sorted.known.length || sorted.away.length ? "Nothing new"
    : "All systems operational";
  const guestsNow = fleet.guests.filter((g) => !g.stale);
  const monitorsNow = fleet.monitors.filter((m) => !m.stale);
  const sub = [
    inMaint ? `${maintNow[0].name}${maintNow.length > 1 ? ` +${maintNow.length - 1}` : ""} until ${clockTime(maintNow[0].endsAt)} · notifications muted` : null,
    L.loaded.instances !== "ok" ? null : `${fleet.online}/${fleet.total} devices online`,
    sorted.known.length ? `${sorted.known.length} known problem${sorted.known.length === 1 ? "" : "s"}` : null,
    sorted.away.length ? `${sorted.away.length} that come${sorted.away.length === 1 ? "s" : ""} and go${sorted.away.length === 1 ? "es" : ""}` : null,
    heldDevices.size ? `${heldDevices.size} behind ${names([...behind.keys()])} held back` : null,
    guestsNow.length ? `${guestsNow.filter((g) => g.status === "running").length}/${guestsNow.length} guests running` : null,
    monitorsNow.length ? `${monitorsNow.filter((m) => m.status === "up").length}/${monitorsNow.length} monitors up` : null,
    fleet.paused.length ? `${fleet.paused.length} paused (not counted)` : null,
    fleet.stale.length ? `old data from ${names(fleet.stale.map((i) => i.instanceId))} left out` : null,
  ].filter(Boolean).join("  ·  ");

  const stoppedUnexpectedly = new Set(everything.filter((a) => a.severity !== "info" && a.key.startsWith("guest-stopped:")).map((a) => `${a.instanceId}|${a.key.slice("guest-stopped:".length)}`));
  const isBad = (g: (typeof fleet.guests)[number]) => !g.stale && g.status !== "running" && stoppedUnexpectedly.has(`${g.instanceId}|${g.vmid}`);
  const vms = fleet.guests.filter((g) => g.type === "qemu");
  const cts = fleet.guests.filter((g) => g.type === "lxc");
  const running = (list: typeof fleet.guests) => list.filter((g) => !g.stale && g.status === "running").length;
  const current = <T extends { stale: boolean }>(list: T[]) => list.filter((x) => !x.stale);
  const px = fleet.proxmox[0];
  const manyNodes = fleet.proxmox.length > 1;
  const busiest = (f: (p: (typeof fleet.proxmox)[number]) => number) => fleet.proxmox.reduce((a, p) => (f(p) > f(a) ? p : a), fleet.proxmox[0]);
  const avg = (f: (p: (typeof fleet.proxmox)[number]) => number) => (fleet.proxmox.length ? fleet.proxmox.reduce((a, p) => a + f(p), 0) / fleet.proxmox.length : 0);
  const open = (instanceId: string, row?: string) => () => L.show(instanceId, row);

  // Tiles show what no panel below already shows. Counts of devices, alerts, guests and monitors live in the banner and the panels.
  const kpis: Kpi[] = [];
  if (energy && energy.source && !energy.settingsNote) {
    const b = energy.budget;
    kpis.push({
      key: "energy", icon: "bolt", label: "Energy this cycle", value: energy.kwh >= 100 ? energy.kwh.toFixed(0) : energy.kwh.toFixed(1), unit: "kWh",
      sub: `${money(energy.currency, energy.cost.total)}${energy.projection ? ` · ≈ ${money(energy.currency, energy.projection.cost.total)}/mo` : ""}`,
      level: b && b.usedPct >= 100 ? "critical" : b && b.projectedPct !== null && b.projectedPct > 100 ? "warning" : "neutral", go: "energy",
    });
  }
  if (fleet.backups) {
    const b = fleet.backups;
    kpis.push({
      key: "backups", icon: "disk", label: "Backups fresh", value: `${b.fresh}/${b.tracked}`,
      sub: b.stale ? `${b.stale} older than ${b.maxAgeDays} days${b.staleOff ? (b.staleOff === b.stale ? (b.stale === 1 ? ", and off" : ", all off") : `, ${b.staleOff} of them off`) : ""}` : b.oldestDays !== null ? `${b.oldestDays < 1 ? "all within a day" : `oldest ${Math.round(b.oldestDays)} day${Math.round(b.oldestDays) === 1 ? "" : "s"}`}${b.uncovered ? ` · ${b.uncovered} not in a job` : ""}` : "no backups found",
      // amber while there is an alert about it that nobody has reacted to; someone who muted or acknowledged it has seen it
      level: b.stale && active.some((a) => /^backup-(stale|missing):/.test(a.key)) ? "warning" : "ok", go: "instances",
    });
  }
  if (px) {
    const cpu = avg((p) => p.cpu), mem = avg((p) => p.mem);
    // With several nodes the level follows the worst one: a busy node must not hide behind an idle one.
    const bc = busiest((p) => p.cpu), bm = busiest((p) => p.mem);
    const peakCpu = bc.cpu, peakMem = bm.mem;
    kpis.push({
      key: "host", icon: "cpu", label: manyNodes ? `Host load · ${fleet.proxmox.length} nodes` : "Host load", value: Math.round(cpu), unit: manyNodes ? "% CPU avg" : "% CPU",
      sub: manyNodes ? `RAM ${Math.round(mem)}% · busiest ${bc.node} ${Math.round(peakCpu)}%` : `RAM ${Math.round(mem)}%`,
      level: peakCpu > 90 || peakMem > 95 ? "critical" : peakCpu > 75 || peakMem > 85 ? "warning" : "ok", go: "instances",
      ...(manyNodes ? {} : { spark: { instanceId: px.instanceId, metric: `cpu:${px.node}`, unit: "%" } }),
    });
  }

  if (fleet.servers.length) {
    const sv = fleet.servers;
    if (sv.length === 1 && sv[0].stale) {
      kpis.push({ key: "power", icon: "bolt", label: "Server power", value: "—", sub: "server not reachable", level: "critical", go: "instances" });
    } else if (sv.length === 1) {
      const i = sv[0];
      kpis.push({
        key: "power", icon: "bolt", label: "Server power", value: i.powerState === "On" ? (i.powerW ?? "—") : i.powerState ?? "—", unit: i.powerState === "On" ? "W" : undefined,
        sub: [i.inletC != null ? `inlet ${i.inletC}°C` : null, i.health ? `health ${i.health}` : null].filter(Boolean).join(" · "),
        level: allKnown(i.instanceId) ? "ok" : healthLevel(i.health) === "critical" ? "critical" : healthLevel(i.health) === "warning" || i.powerState !== "On" ? "warning" : i.critical && i.hottestC != null && i.hottestC >= i.critical * 0.9 ? "warning" : "ok",
        go: "instances", spark: { instanceId: i.instanceId, metric: "power", unit: " W" },
      });
    } else {
      // Several servers: total draw, and the sub line names whichever one is the problem.
      const live = current(sv);
      const gone = sv.filter((x) => x.stale);
      const on = live.filter((x) => x.powerState === "On");
      const watts = on.reduce((a, x) => a + (x.powerW ?? 0), 0);
      const off = live.filter((x) => x.powerState !== "On");
      const unwell = live.filter((x) => ["warning", "critical"].includes(healthLevel(x.health)));
      const sick = unwell.filter((x) => !allKnown(x.instanceId));
      const hot = live.filter((x) => x.critical && x.hottestC != null && x.hottestC >= x.critical * 0.9);
      const inlets = live.map((x) => x.inletC).filter((x): x is number => x != null);
      kpis.push({
        key: "power", icon: "bolt", label: `Server power · ${sv.length} servers`, value: on.some((x) => x.powerW != null) ? watts : "—", unit: "W",
        sub: [
          sick.length ? `${sick.map((x) => x.instanceId).join(", ")} unhealthy` : null,
          off.length ? `${off.map((x) => x.instanceId).join(", ")} off` : null,
          gone.length ? `${gone.map((x) => x.instanceId).join(", ")} not reachable` : null,
          !sick.length && !off.length && !gone.length && inlets.length ? `hottest inlet ${Math.max(...inlets)}°C` : null,
          !sick.length && !off.length && !gone.length ? (unwell.length ? `${unwell.map((x) => x.instanceId).join(", ")}: known problem` : "all healthy") : null,
        ].filter(Boolean).join(" · "),
        level: gone.length || sick.some((x) => healthLevel(x.health) === "critical") ? "critical" : sick.length || off.length || hot.length ? "warning" : "ok", go: "instances",
      });
    }
  }

  if (fleet.ups) {
    const u = fleet.ups;
    kpis.push({
      key: "ups", icon: "apcupsd", about: /^(on-battery|low-battery|replace-battery|comm-lost)$/, label: "UPS battery", value: u.batteryPct != null ? Math.round(u.batteryPct) : "—", unit: "%",
      sub: [u.onBattery ? "ON BATTERY" : "online", u.runtimeMin != null ? `${Math.round(u.runtimeMin)} min` : null, u.loadPct != null ? `load ${Math.round(u.loadPct)}%` : null].filter(Boolean).join(" · "),
      level: u.onBattery ? ((u.batteryPct ?? 100) < 40 ? "critical" : "warning") : (u.batteryPct ?? 100) < 90 ? "warning" : "ok",
      go: "instances", spark: { instanceId: u.instanceId, metric: "battery", unit: "%" },
    });
  }
  {
    const nets = L.instances.filter((i) => i.moduleId === "netcheck" && i.data && i.enabled && !isDown(i, now));
    if (nets.length) {
      const all = nets.flatMap((i) => ((i.data as { targets: { ok: boolean; ms: number | null; lossPct: number }[] }).targets));
      const up = all.filter((t) => t.ok).length;
      const times = all.filter((t) => t.ok && t.ms !== null).map((t) => t.ms as number);
      const loss = all.length ? all.reduce((a, t) => a + t.lossPct, 0) / all.length : 0;
      const speed = nets.map((i) => (i.data as { speed: { downMbps: number | null } | null }).speed?.downMbps).find((x) => x != null);
      const warn = nets.some((i) => { const d = i.data as { targets: { ok: boolean; lossPct: number; window?: { lossPct: number } | null }[]; warn?: { lossPct: number } }; return d.targets.some((t) => t.ok && (t.window ? t.window.lossPct : 0) >= (d.warn?.lossPct ?? 20)); });
      kpis.push({
        key: "net", icon: "netcheck", about: /^check-(down|loss):/, label: "Network checks", value: `${up}/${all.length}`,
        sub: [times.length ? `${Math.round(times.reduce((a, b) => a + b, 0) / times.length)} ms` : null, loss > 0 ? `${Math.round(loss)}% loss` : null, speed != null ? `↓ ${mbps(speed)}` : null].filter(Boolean).join(" · ") || "all answering",
        level: up < all.length ? "critical" : warn ? "warning" : "ok", go: "instances", spark: { instanceId: nets[0].instanceId, metric: "net:up", unit: "" },
      });
    }
  }
  {
    const om = L.instances.filter((i) => i.moduleId === "omada" && i.data && i.enabled && !isDown(i, now));
    if (om.length) {
      const sums = om.map((i) => (i.data as { summary: { total: number; online: number; clients: number } }).summary);
      const total = sums.reduce((a, x) => a + x.total, 0), online = sums.reduce((a, x) => a + x.online, 0), clients = sums.reduce((a, x) => a + x.clients, 0);
      kpis.push({ key: "wifi", icon: "omada", label: "Wi-Fi and network", value: `${online}/${total}`, sub: `${clients} client${clients === 1 ? "" : "s"} on Wi-Fi`, level: online < total ? "critical" : "ok", go: "instances" });
    }
  }
  if (fleet.tunnels) kpis.push({ key: "tun", icon: "cloudflare", about: /^tunnel/, label: "Tunnels healthy", value: `${fleet.tunnels.healthy}/${fleet.tunnels.total}`, level: fleet.tunnels.healthy < fleet.tunnels.total ? "critical" : "ok", go: "instances" });
  // the Storage panel lists every volume, so a tile is only worth it when one is filling up
  if (fleet.worstStorage && fleet.worstStorage.pct >= 80) {
    const s = fleet.worstStorage;
    kpis.push({ key: "stor", icon: "disk", about: /^storage-full:/, label: "Fullest storage", value: Math.round(s.pct), unit: "%", sub: `${s.name} on ${s.node}`, level: s.pct >= 97 ? "critical" : s.pct >= 90 ? "warning" : "ok", go: "instances" }); // the same lines as the alerts
  }

  for (const k of kpis) {
    const same = k.about ? everything.filter((a) => k.about!.test(a.key)) : [];
    if (rank(k.level) < 2 && same.length && same.every(isKnown)) k.level = "neutral";
  }
  const problems = kpis.filter((k) => rank(k.level) < 2).length;
  const tiles = [...kpis].sort((a, b) => rank(a.level) - rank(b.level)).slice(0, Math.max(MAX_TILES, problems));

  const [trim, setTrim] = useState<Record<Side, number>>({ left: 0, right: 0 });
  const lv = LEFT_LEVELS[trim.left], rv = RIGHT_LEVELS[trim.right];
  const chipRows = lv.chips;
  const guests = [...vms, ...cts];
  const hasIlo4 = L.instances.some((i) => i.moduleId === "ilo4" && i.data);
  const bareLeft = guests.length === 0 && fleet.monitors.length === 0;
  // the detailed single-server panel keeps its place when nothing else is on the left; otherwise two or more servers get a compact list
  const showServers = fleet.servers.length >= 2 ? !(bareLeft && hasIlo4) : fleet.servers.length === 1 && bareLeft && !hasIlo4;
  const monitorRank = (m: (typeof fleet.monitors)[number]) => (m.stale ? 2 : m.status === "down" ? 0 : m.status === "pending" ? 1 : 3);
  const monitors = [...fleet.monitors].sort((a, b) => monitorRank(a) - monitorRank(b) || a.name.localeCompare(b.name));
  const storages = [...fleet.storages].sort((a, b) => b.pct - a.pct).filter((s, i) => i < lv.storage || s.pct >= 80);
  // notes come and go without anyone having to know; what is worth a line here is what was a problem
  const recent = L.alerts.recent.filter((e) => e.severity !== "info").slice(0, rv.recent);
  const alertRows = kiosk ? Math.min(8, rv.alerts) : rv.alerts;
  /** the worst thing open on a device: its line must not look fine while the list above says otherwise */
  const worstOn = (id: string): Level => { const l = active.filter((a) => a.instanceId === id); return l.some((a) => a.severity === "critical") ? "critical" : l.length ? "warning" : "ok"; };
  const fine = (i: (typeof L.instances)[number]) => i.enabled && i.status === "connected" && !isDown(i, now) && worstOn(i.instanceId) === "ok";
  const deviceRows = rv.devices === "troubled" ? L.instances.filter((i) => !fine(i)) : L.instances;
  const clock = new Date(now);
  const wallRef = useRef<HTMLDivElement>(null);
  // The way out of TV mode appears when someone touches the mouse or screen, so a stray tap cannot leave by accident.
  const [awake, setAwake] = useState(false);
  useEffect(() => {
    if (!kiosk || !onExit) return;
    let timer: number | undefined;
    const wake = () => { setAwake(true); window.clearTimeout(timer); timer = window.setTimeout(() => setAwake(false), 5000); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onExit(); else if (e.key === "Tab") wake(); };
    const events = ["mousemove", "pointerdown", "touchstart"];
    events.forEach((n) => window.addEventListener(n, wake, { passive: true }));
    window.addEventListener("keydown", onKey);
    return () => { window.clearTimeout(timer); events.forEach((n) => window.removeEventListener(n, wake)); window.removeEventListener("keydown", onKey); };
  }, [kiosk, onExit]);
  const prefs = useDisplayPrefs();
  const { layout, fading } = useBurnInLayout(prefs.mode === "always" || (prefs.mode === "tv" && kiosk), prefs.seconds, tiles.map((k) => k.key));
  const oL = (k: string) => orderOf(layout.left, k);
  const oR = (k: string) => 1 + orderOf(layout.right, k);
  // New content or a new screen size starts again from full detail.
  const stoppedNow = guests.filter((g) => g.status !== "running").length;
  useEffect(() => { setTrim({ left: 0, right: 0 }); }, [devPhase, kiosk, detail, guests.length, stoppedNow, monitors.length, active.length, sorted.known.length, L.instances.length, tiles.length, fleet.storages.length]);
  useEffect(() => { const reset = () => setTrim({ left: 0, right: 0 }); window.addEventListener("resize", reset); return () => window.removeEventListener("resize", reset); }, []);
  useFitText(wallRef, [kiosk, detail, guests.length, stoppedNow, monitors.length, active.length, sorted.known.length, sorted.note.length, recent.length, deviceRows.length, L.instances.length, tiles.length, fleet.storages.length, layout.sig, trim], trim,
    (side) => setTrim((t) => (t[side] >= LAST[side] ? t : { ...t, [side]: t[side] + 1 })));

  const more = (hidden: number, what: string, go: () => void) => hidden > 0 && <div className="sub more" {...press(go)}>+{hidden} more {what}</div>;
  const lastSeen = (n: number, what: string) => n > 0 && <div className="sub" style={{ marginTop: 6 }}>{n} {what} on unreachable devices {n === 1 ? "is" : "are"} not counted.</div>;
  const guestChip = (g: (typeof fleet.guests)[number], easy: boolean) => {
    const up = g.status === "running" && !g.stale;
    const bad = isBad(g);
    const what = g.stale ? `last seen ${g.status}; its device cannot be reached` : `${g.status}${bad ? " (stopped unexpectedly)" : ""}`;
    return (
      <div key={`${g.instanceId}-${g.vmid}`} className={`gchip ${up ? "" : bad ? "bad" : "off"} ${g.stale ? "stale" : ""}`} {...press(open(g.instanceId, String(g.vmid)))}
        title={`${g.name} (${g.type === "qemu" ? "VM" : "CT"} ${g.vmid}) on ${g.node}: ${what}${up ? ` · CPU ${Math.round(g.cpu * 100)}% · RAM ${(g.mem / 1024 ** 3).toFixed(1)}/${(g.maxmem / 1024 ** 3).toFixed(1)} GB` : ""}`}>
        <span className={`dot ${up ? "up" : bad ? "down" : "unknown"}`} />
        <span className="n">{g.name}</span>
        <span className="id">{g.stale ? "last seen" : `${g.type === "qemu" ? "VM" : "CT"} ${g.vmid}`}{easy && manyNodes && !g.stale ? ` · ${g.node}` : ""}</span>
      </div>
    );
  };
  const monitorChip = (m: (typeof fleet.monitors)[number], right: string) => (
    <div key={`${m.instanceId}-${m.name}`} className={`gchip ${m.stale ? "off stale" : m.status === "down" ? "bad" : m.status === "pending" ? "warn" : ""}`} {...press(open(m.instanceId, m.name))} title={`${m.name}: ${m.stale ? `last seen ${m.status}` : m.status}${m.target ? ` · ${m.target}` : ""}`}>
      <span className={`dot ${m.stale ? "unknown" : m.status}`} /><span className="n">{m.name}</span><span className="id">{m.stale ? "last seen" : right}</span>
    </div>
  );

  return (
    <div ref={wallRef} className={kiosk ? "tv" : "wall fit"}>
      {kiosk && <button className={`btn tv-exit ${awake ? "show" : ""}`} onClick={onExit}>Exit TV mode (Esc)</button>}

      <div className={`stage-inner ${fading ? "fade" : ""}`} style={{ transform: `translate(${layout.dx}px, ${layout.dy}px)` }}>
      <div className={`banner ${level === "ok" ? (inMaint ? "maint" : "") : level}`}>
        <span className={`dot ${level === "ok" ? (inMaint ? "info" : "up") : levelDot(level)}`} style={{ width: 16, height: 16 }} />
        <div style={{ minWidth: 0 }}>
          <h1 role="status" aria-live="polite">{title}</h1>
          <div className="sub">{sub}</div>
        </div>
        <div className="clockbig" aria-label={`Time ${clock.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`}>
          <b>{clock.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</b>
          <span>{clock.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</span>
        </div>
      </div>

      {tiles.length > 0 && (
        <div className="kpis">
          {tiles.map((k) => (
            <div key={k.key} className={`kpi ${k.level}`} style={{ order: rank(k.level) * 100 + orderOf(layout.kpis, k.key) }} {...press(() => L.go(k.go))}>
              <div className="k-label"><Icon name={k.icon} size={14} />{k.label}</div>
              <div className="k-value">{k.value}{k.unit && <small>{k.unit}</small>}</div>
              <div className="k-sub" title={k.sub}>{k.sub ?? " "}</div>
              {k.spark && <Spark instanceId={k.spark.instanceId} metric={k.spark.metric} unit={k.spark.unit} />}
            </div>
          ))}
        </div>
      )}

      <div className="cols">
        <div>
          {guests.length > 0 && detail === "easy" && (() => {
            const live = current(guests);
            // A guest that has been off for days is off on purpose. Listing dozens of those hides the one that stopped this morning.
            const NEWS_S = 2 * 86400;
            const off = live.filter((g) => g.status !== "running").sort((a, b) => Number(isBad(b)) - Number(isBad(a)) || (b.offSince ?? 0) - (a.offSince ?? 0));
            const tracked = off.every((g) => typeof g.offSince === "number");
            const stopped = tracked ? off.filter((g) => isBad(g) || now / 1000 - (g.offSince as number) < NEWS_S) : off;
            const usual = off.length - stopped.length;
            const pct = (a: number, b: number) => (b ? (a / b) * 100 : 0);
            // Guests that were stopped on purpose are normal: the bars only turn red for ones that stopped on their own.
            const stat = (list: typeof guests, label: string) => {
              const l = current(list);
              if (!l.length) return null;
              return <div className="bigstat"><div className="num">{running(l)}<small>/{l.length}</small></div><div className="lbl">{label} running</div><div className="bar"><i className={l.some(isBad) ? "bad" : ""} style={{ width: `${pct(running(l), l.length)}%` }} /></div></div>;
            };
            // by processor time actually used, so a small guest at 90% of one core does not outrank a big one doing real work
            const busy = live.filter((g) => g.status === "running").sort((a, b) => b.cpu * b.maxcpu - a.cpu * a.maxcpu || b.mem - a.mem).slice(0, lv.busy);
            const gb = (b: number) => (b / 1024 ** 3 >= 10 ? Math.round(b / 1024 ** 3) : (b / 1024 ** 3).toFixed(1));
            return (
              <section className="wpanel" style={{ order: oL("guests") }}>
                <h2>Virtual machines &amp; containers <span className="meta">{running(live)}/{live.length} running</span></h2>
                <div className="pbody">
                  <div className="bigrow">{stat(vms, "virtual machines")}{stat(cts, "containers")}</div>
                  {stopped.length > 0 && (
                    <>
                      <div className="sub" style={{ marginTop: 8 }}>{tracked ? "Stopped in the last two days" : "Not running"}</div>
                      <div className="chipgrid">{stopped.slice(0, chipRows).map((g) => guestChip(g, true))}</div>
                      {more(stopped.length - chipRows, "not running", () => L.go("instances"))}
                    </>
                  )}
                  {live.length > 0 && stopped.length === 0 && (
                    <div className="okline"><span className="dot up" /> {off.length === 0 ? "Everything is running." : "Nothing stopped lately."}{usual > 0 && <span className="sub click" {...press(() => L.go("instances"))}>{usual} {usual === 1 ? "is" : "are"} off, as usual</span>}</div>
                  )}
                  {stopped.length > 0 && usual > 0 && <div className="sub more" style={{ marginTop: 4 }} {...press(() => L.go("instances"))}>{usual} other{usual === 1 ? " is" : "s are"} off, as usual</div>}
                  {busy.length > 1 && (
                    <div className="busylist">
                      <div className="srow brow head sub"><span>Busiest now</span><span>CPU</span><span /><span>RAM</span><span /></div>
                      {busy.map((g) => {
                        const cpu = Math.min(100, g.cpu * 100), mem = pct(g.mem, g.maxmem);
                        return (
                          <div key={`${g.instanceId}-${g.vmid}`} className="srow brow click" {...press(open(g.instanceId, String(g.vmid)))} title={`${g.name} on ${g.node}: ${cpu.toFixed(1)}% of ${g.maxcpu} core${g.maxcpu === 1 ? "" : "s"}, ${gb(g.mem)} of ${gb(g.maxmem)} GB memory`}>
                            <span className="n">{g.name}{manyNodes && <span className="sub"> · {g.node}</span>}</span>
                            <span className="bar"><i className={cpu >= 90 ? "warn" : ""} style={{ width: `${cpu}%` }} /></span><span className="p">{cpu < 10 ? cpu.toFixed(1) : Math.round(cpu)}%</span>
                            <span className="bar"><i style={{ width: `${Math.min(100, mem)}%` }} /></span><span className="p">{gb(g.mem)} GB</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {lastSeen(guests.length - live.length, "guests")}
                </div>
              </section>
            );
          })()}
          {guests.length > 0 && detail === "full" && (() => {
            const listed = trim.left >= 3 ? [...guests].sort((a, b) => Number(isBad(b)) - Number(isBad(a)) || Number(a.status === "running") - Number(b.status === "running")) : guests;
            return (
              <section className="wpanel" style={{ order: oL("guests") }}>
                <h2>Virtual machines &amp; containers <span className="meta">{running(vms)}/{current(vms).length} VMs · {running(cts)}/{current(cts).length} CTs running</span></h2>
                <div className="pbody">
                  <div className="chipgrid">{listed.slice(0, chipRows).map((g) => guestChip(g, false))}</div>
                  {more(listed.length - chipRows, "guests", () => L.go("instances"))}
                </div>
              </section>
            );
          })()}
          {monitors.length > 0 && detail === "easy" && (() => {
            const live = current(monitors);
            const upN = live.filter((m) => m.status === "up").length;
            const trouble = live.filter((m) => m.status !== "up");
            const slow = live.filter((m) => m.status === "up" && m.type !== "push" && m.responseMs != null).sort((a, b) => (b.responseMs as number) - (a.responseMs as number)).slice(0, 3);
            return (
              <section className="wpanel" style={{ order: oL("monitors") }}>
                <h2>Monitors <span className="meta">{upN}/{live.length} up</span></h2>
                <div className="pbody">
                  <div className="bigrow">
                    <div className="bigstat"><div className="num">{upN}<small>/{live.length}</small></div><div className="lbl">monitors up</div><div className="bar"><i className={trouble.length ? "bad" : ""} style={{ width: `${live.length ? (upN / live.length) * 100 : 0}%` }} /></div></div>
                  </div>
                  {trouble.length === 0 ? live.length > 0 && <div className="okline"><span className="dot up" /> Everything answers.{slow.length > 0 && trim.left < 6 && <span className="sub"> Slowest: {slow.map((m) => `${m.name} ${m.responseMs} ms`).join(" · ")}</span>}</div> : (
                    <>
                      <div className="sub" style={{ marginTop: 8 }}>Not answering</div>
                      <div className="chipgrid wide">{trouble.slice(0, chipRows).map((m) => monitorChip(m, m.status))}</div>
                      {more(trouble.length - chipRows, "not answering", () => L.go("instances"))}
                    </>
                  )}
                  {lastSeen(monitors.length - live.length, "monitors")}
                </div>
              </section>
            );
          })()}
          {monitors.length > 0 && detail === "full" && (
            <section className="wpanel" style={{ order: oL("monitors") }}>
              <h2>Monitors <span className="meta">{current(monitors).filter((m) => m.status === "up").length}/{current(monitors).length} up</span></h2>
              <div className="pbody">
                <div className="chipgrid wide">{monitors.slice(0, chipRows).map((m) => monitorChip(m, m.responseMs != null && m.type !== "push" ? `${m.responseMs} ms` : m.status))}</div>
                {more(monitors.length - chipRows, "monitors", () => L.go("instances"))}
              </div>
            </section>
          )}
          {manyNodes && (
            <section className="wpanel" style={{ order: oL("hosts") }}>
              <h2>Hosts <span className="meta">{fleet.proxmox.length} nodes</span></h2>
              <div className="pbody storlist">
                <div className="srow hrow head sub"><span /><span>CPU</span><span /><span>RAM</span><span /><span className="g">Guests</span></div>
                {[...fleet.proxmox].sort((a, b) => a.node.localeCompare(b.node)).map((p) => {
                  const mine = fleet.guests.filter((g) => g.instanceId === p.instanceId && g.node === p.node);
                  const bar = (v: number, warn: number, bad: number) => <span className="bar"><i className={v >= bad ? "bad" : v >= warn ? "warn" : ""} style={{ width: `${Math.min(100, v)}%` }} /></span>;
                  return (
                    <div key={`${p.instanceId}-${p.node}`} className="srow hrow click" {...press(open(p.instanceId))} title={`${p.node}: CPU ${Math.round(p.cpu)}%, RAM ${Math.round(p.mem)}%`}>
                      <span className="n">{p.node}</span>
                      {bar(p.cpu, 75, 90)}<span className="p">{Math.round(p.cpu)}%</span>
                      {bar(p.mem, 85, 95)}<span className="p">{Math.round(p.mem)}%</span>
                      <span className="g">{running(mine)}/{mine.length}</span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
          {showServers && (lv.servers || bareLeft) && (
            <section className="wpanel" style={{ order: oL("servers") }}>
              <h2>Servers <span className="meta">{fleet.servers.length}</span></h2>
              <div className="pbody storlist">
                {fleet.servers.map((v) => (
                  <div key={v.instanceId} className="vrow click" {...press(open(v.instanceId))}>
                    <span className="n"><span className={`dot ${v.stale ? "unknown" : healthDot(v.health)}`} style={{ marginRight: 8 }} /><b>{v.instanceId}</b></span>
                    <span className="sub">{v.stale ? "cannot be reached" : <>{v.powerState ?? "—"}{v.powerW != null ? ` · ${v.powerW} W` : ""}{v.inletC != null ? ` · inlet ${v.inletC}°C` : ""}{v.health && v.health !== "OK" ? ` · ${v.health}` : ""}</>}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
          {storages.length > 0 && (
            <section className="wpanel" style={{ order: oL("storage") }}>
              <h2>Storage <span className="meta">{fleet.storages.length} volumes</span></h2>
              <div className="pbody storlist">
                {storages.map((s) => (
                  <div key={`${s.node}-${s.name}`} className="srow" title={`${(s.used / 1024 ** 3).toFixed(0)} of ${(s.total / 1024 ** 3).toFixed(0)} GB`}>
                    <span className="n">{s.name}{manyNodes && <span className="sub"> · {s.node}</span>}</span>
                    <span className="bar"><i className={s.pct >= 97 ? "bad" : s.pct >= 90 ? "warn" : ""} style={{ width: `${Math.min(100, s.pct)}%` }} /></span>
                    <span className="p">{Math.round(s.pct)}%</span>
                    {(() => { const f = forecastText(forecasts.get(`${s.name}@${s.node}`)); return f && (f.warn || f.text.startsWith("full")) ? <span className={`f ${f.warn ? "warn" : ""}`}>{f.text}</span> : <span className="f" />; })()}
                  </div>
                ))}
                {more(fleet.storages.length - storages.length, "volumes", () => L.go("instances"))}
              </div>
            </section>
          )}
          {guests.length === 0 && monitors.length === 0 && L.instances.some((i) => i.moduleId === "ilo4" && i.data) && (
            <section className="wpanel">
              <h2>Servers</h2>
              <div className="pbody stack">
                {L.instances.filter((i) => i.moduleId === "ilo4" && i.data).map((i) => {
                  const d = i.data as { model: string | null; powerState: string | null; health: string | null; power: { nowW: number | null }; temperatures: { name: string; celsius: number }[]; fans: { reading: number | null; units: string }[]; healthParts?: { name: string; health: string }[] };
                  const inlet = d.temperatures.find((t) => /inlet/i.test(t.name))?.celsius ?? null;
                  const pct = d.fans.filter((f) => f.units === "Percent" && f.reading !== null).map((f) => f.reading as number);
                  const bad = (d.healthParts ?? []).filter((x) => x.health !== "OK");
                  return (
                    <div key={i.instanceId} className="row click" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }} {...press(open(i.instanceId))}>
                      <span><span className={`dot ${isDown(i, now) ? "down" : healthDot(d.health)}`} style={{ marginRight: 8 }} /><b>{i.instanceId}</b> <span className="sub">{d.model ?? ""}</span></span>
                      <span className="sub">{isDown(i, now) ? `cannot be reached · last seen ${ago(i.okAt ?? i.at, now)}` : <>{d.powerState ?? "—"} · {d.power.nowW ?? "—"} W{inlet !== null ? ` · inlet ${inlet}°C` : ""}{pct.length ? ` · fans ${Math.round(pct.reduce((a, b) => a + b, 0) / pct.length)}%` : ""}{bad.length ? ` · ${bad.map((x) => `${x.name}: ${x.health}`).join(", ")}` : ""}</>}</span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
          {guests.length === 0 && monitors.length === 0 && !hasIlo4 && !showServers && !manyNodes && (
            <section className="wpanel">{L.loaded.instances === "loading" ? <div className="pbody"><SkelRows n={6} label="Loading" /></div> : <div className="empty">{L.loaded.instances === "failed" ? "The device list could not be loaded." : L.instances.length ? "Waiting for data…" : L.can.admin ? "Nothing connected yet — open the Devices tab and add one." : "Nothing is connected yet. An admin can add devices."}</div>}</section>
          )}
        </div>

        <div>
          <section className="wpanel attention">
            <h2>Needs attention <span className="meta">{[active.length ? `${active.length} open` : "", sorted.note.length ? `${sorted.note.length} note${sorted.note.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ")}</span></h2>
            <div className="pbody alist">
              {L.loaded.alerts !== "ok" && active.length === 0 && <div className="arow"><span className={`dot ${L.loaded.alerts === "failed" ? "warning" : "unknown"}`} style={{ marginTop: 5 }} /><span>{L.loaded.alerts === "failed" ? "Alerts could not be loaded. Lumina keeps trying." : "Loading alerts…"}</span></div>}
              {L.loaded.alerts === "ok" && active.length === 0 && (down.length || waiting.length || loadingNow
                ? <div className="arow"><span className="dot unknown" style={{ marginTop: 5 }} /><span>No alert raised yet.</span></div>
                : <div className="arow"><span className="dot up" style={{ marginTop: 5 }} /><span>{sorted.known.length || sorted.away.length ? "Nothing new. What is open is known." : "All clear — nothing needs attention."}</span></div>)}
              {heldBack > 0 && <div className="sub">{heldBack} alert{heldBack === 1 ? " is" : "s are"} being held back by maintenance.</div>}
              {active.slice(0, alertRows).map((a) => (
                <div key={a.id} className={`arow click ${a.severity}`} {...press(open(a.instanceId, a.key.startsWith("guest-stopped:") ? a.key.slice("guest-stopped:".length) : undefined))}>
                  <span className={`dot ${a.severity}`} style={{ marginTop: 5 }} />
                  <div style={{ minWidth: 0 }}>
                    <div className="t">{titleOf(a)}{a.flaps ? <span className="tag" title={`It came up ${a.flaps} times within an hour`}>comes and goes</span> : null}</div>
                    <div className="sub clamp" title={a.detail ?? undefined}>{[titleOf(a).includes(placeOf(a)) ? "" : placeOf(a), plainDetail(a.detail), a.key === "unreachable" && behind.has(a.instanceId) ? `${[...behind.get(a.instanceId)!].join(", ")} behind it held back` : ""].filter(Boolean).join(" · ")}</div>
                  </div>
                  <span className="when sub">{ago(a.since * 1000, now)}</span>
                </div>
              ))}
              {more(active.length - alertRows, "— open Alerts", () => L.go("alerts"))}
              {/* known, or gone for the moment: in sight, one line each, without the colour that calls for someone */}
              {[...sorted.known, ...sorted.away].slice(0, Math.max(2, alertRows - active.length)).map((a) => (
                <div key={a.id} className="arow click quiet" {...press(() => L.go("alerts"))} title={a.detail ?? undefined}>
                  <span className={`dot ${a.severity}`} />
                  <span className="n">{titleOf(a)}{titleOf(a).includes(deviceOf(a)) ? "" : <span className="sub"> · {placeOf(a)}</span>}</span>
                  <span className="when sub">{quietSince(a) && !isKnown(a) ? `quiet ${ago((quietSince(a) as number) * 1000, now).replace(" ago", "")}` : a.acknowledged?.by ? `known, ${a.acknowledged.by}` : "known"}</span>
                </div>
              ))}
              {more(sorted.known.length + sorted.away.length - Math.max(2, alertRows - active.length), "known", () => L.go("alerts"))}
            </div>
          </section>

          <section className="wpanel" style={{ order: oR("devices") }}>
            <h2>Devices <span className="meta">{fleet.paused.length ? `${fleet.paused.length} paused` : ""}</span></h2>
            <div className={`pbody devices ${devPhase === "in" ? "handoff-in" : ""}`}>
              {devPhase === "wait" && <SkelRows n={Math.min(lastDeviceCount(), 8)} label="Loading devices" />}
              {devPhase === "in" && <Ghost><SkelRows n={Math.min(lastDeviceCount(), 8)} /></Ghost>}
              {deviceRows.map((i) => (
                <div key={i.instanceId} className="drow" {...press(open(i.instanceId))} title={summarize(i)}>
                  <span className={`dot ${worstOn(i.instanceId) !== "ok" && instanceDot(i) === "connected" ? worstOn(i.instanceId) : instanceDot(i)}`} />
                  <b>{i.instanceId}</b>
                  {L.maintenanceFor(i.instanceId) && <span className="tag">maintenance</span>}
                  <span className="s">{summarize(i)}</span>
                </div>
              ))}
              {L.instances.length > deviceRows.length && <div className="sub more" {...press(() => L.go("instances"))}>{L.instances.length - deviceRows.length} {deviceRows.length ? "more " : ""}{L.instances.length - deviceRows.length === 1 ? "device is" : "devices are"} fine</div>}
              {L.instances.length === 0 && devPhase !== "wait" && <div className="sub">{L.loaded.instances === "failed" ? "The device list could not be loaded. Lumina keeps trying." : "No devices yet."}</div>}
            </div>
          </section>

          {recent.length > 0 && (
            <section className="wpanel" style={{ order: oR("recent") }}>
              <h2>Recent activity</h2>
              <div className="pbody alist">
                {recent.map((e) => (
                  <div key={e.id} className="arow" style={{ padding: "5px 9px" }}>
                    <span className={`dot ${e.state === "resolved" ? "up" : e.severity}`} style={{ marginTop: 5 }} />
                    <div style={{ minWidth: 0 }}><span className="t">{e.title}</span> <span className="sub">{e.state === "resolved" ? "resolved" : "raised"}</span></div>
                    <span className="when sub">{ago((e.state === "resolved" && e.resolvedTs ? e.resolvedTs : e.ts) * 1000, now)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
      </div>
    </div>
  );
}
