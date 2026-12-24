import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ActiveAlert } from "./api";
import { deviceOf, headlineOf, isKnown, isOld, isPowerCut, sortOut } from "./attention";
import { useHandoff, rememberDeviceCount } from "./components/Skeleton";
import { useLumina } from "./context";
import { clockTime, mbps, money } from "./format";
import { useCycleEnergy } from "./hooks";
import { healthLevel, isDown, isRetrying, isWaiting, levelDot, type Level } from "./status";
import { gather } from "./summaries";

/*
 * What the Overview and the wall display say, worked out in one place: the headline, the key figures and which problems are new. Two
 * screens in the same room must not disagree.
 */

function useNow(ms: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** "A", "A and B", "A, B +2 more" */
export const names = (list: string[]) => {
  const u = [...new Set(list)];
  return u.length <= 1 ? u[0] ?? "" : u.length === 2 ? `${u[0]} and ${u[1]}` : `${u[0]}, ${u[1]} +${u.length - 2} more`;
};
export const rank = (l: Level) => (l === "critical" ? 0 : l === "warning" ? 1 : 2);
export const MAX_TILES = 6;

export interface Kpi {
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

export function useWall(kiosk = false) {
  const L = useLumina();
  const now = useNow(1000);
  // which numbers count as old only changes slowly, so this is not redone every second
  const tick = Math.floor(now / 15_000);
  const fleet = useMemo(() => gather(L.instances), [L.instances, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const energy = useCycleEnergy();
  const everything = L.alerts.active;
  // Only what nobody has reacted to yet sets the headline. Known problems stay in sight, but quietly; notes only as a number.
  const sorted = useMemo(() => sortOut(everything), [everything]);
  // alerts held back because the device they sit behind is down are folded into that device's own alert
  const active = sorted.problem;
  // What is new leads. What has been open for days stays listed in one line each, and says so, but does not hide the next thing.
  const power = active.find(isPowerCut) ?? null;
  const fresh = active.filter((a) => a === power || !isOld(a, now / 1000)), old = active.filter((a) => !fresh.includes(a));
  if (power) fresh.sort((a, b) => Number(isPowerCut(b)) - Number(isPowerCut(a)));
  const heldBack = everything.filter((a) => a.suppressed).length;
  const behind = new Map<string, Set<string>>();
  for (const a of everything) if (a.heldBy && !a.suppressed) behind.set(a.heldBy, (behind.get(a.heldBy) ?? new Set()).add(a.instanceId));
  const heldDevices = new Set([...behind.values()].flatMap((s) => [...s]));
  const maintNow = L.maintenance?.active ?? [];
  const inMaint = maintNow.length > 0;
  const critList = fresh.filter((a) => a.severity === "critical");
  const warnList = fresh.filter((a) => a.severity === "warning");
  const crit = critList.length, warn = warnList.length;
  const maintained = (id: string) => L.maintenanceFor(id) !== null;
  /** every open problem of this device is one somebody said they know about, or has been open for days */
  const allKnown = (id: string, keys = "") => { const l = everything.filter((a) => a.instanceId === id && a.severity !== "info" && a.key.startsWith(keys)); return l.length > 0 && l.every((a) => isKnown(a) || old.includes(a)); };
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
  /** the sign in front of the headline keeps the colour and shape of the worst older problem, also when the words are calm */
  const mark = level !== "ok" ? levelDot(level) : old.length ? (old.some((a) => a.severity === "critical") ? "critical" : "warning") : inMaint ? "info" : "up";
  const title = loadingNow ? "Loading…"
    : power ? headlineOf(power)
    : down.length ? `${names(down.map((i) => i.instanceId))} unreachable`
    : crit === 1 ? headlineOf(critList[0])
    : crit ? `${crit} critical issues: ${names(critList.map(deviceOf))}`
    : warn === 1 ? headlineOf(warnList[0])
    : warn ? `${warn} warnings: ${names(warnList.map(deviceOf))}`
    : retrying.length ? `${names(retrying.map((i) => i.instanceId))} ${retrying.every(isRetrying) ? "not answering, retrying" : "needs a look"}`
    : failed ? "Could not load the latest status"
    : waiting.length ? "Waiting for first data…"
    : L.loaded.alerts === "loading" ? "Checking for problems…"
    : old.length === 1 ? `Still open: ${headlineOf(old[0])}`
    : old.length ? `${old.length} problems still open`
    : quiet ? "Maintenance in progress"
    : fleet.total === 0 ? (fleet.paused.length ? "Everything is paused" : "Nothing connected yet")
    : sorted.known.length || sorted.away.length ? "Nothing new"
    : "All systems operational";
  // what is new, but does not fit in the headline: it must not go unsaid because something worse came first
  const said = (a: ActiveAlert) => (power ? isPowerCut(a) : down.length ? a.key === "unreachable" && down.some((i) => i.instanceId === a.instanceId) : crit ? a.severity === "critical" : true);
  const also = fresh.filter((a) => !said(a));
  const oldest = old.length ? Math.floor((now / 1000 - Math.min(...old.map((a) => a.since))) / 86_400) : 0;
  const guestsNow = fleet.guests.filter((g) => !g.stale);
  const monitorsNow = fleet.monitors.filter((m) => !m.stale);
  const left = power && fleet.ups?.onBattery && fleet.ups.runtimeMin != null ? `about ${Math.round(fleet.ups.runtimeMin)} min left on the battery` : null;
  const sub = [
    left,
    also.length === 1 ? `also new: ${headlineOf(also[0])}` : also.length ? `also new: ${also.length} problems (${names(also.map(deviceOf))})` : null,
    // when nothing is new they are the headline itself
    old.length ? (fresh.length || down.length ? `${old.length} older one${old.length === 1 ? "" : "s"} still open` : old.length > 1 ? `the oldest for ${oldest} days: ${names(old.map(deviceOf))}` : `for ${oldest} days`) : null,
    inMaint ? `${maintNow[0].name}${maintNow.length > 1 ? ` +${maintNow.length - 1}` : ""} until ${clockTime(maintNow[0].endsAt)} · notifications muted` : null,
    L.loaded.instances !== "ok" ? null : `${fleet.online}/${fleet.total} devices online`,
    sorted.known.length ? `${sorted.known.length} known problem${sorted.known.length === 1 ? "" : "s"}` : null,
    sorted.away.length ? `${sorted.away.length} that come${sorted.away.length === 1 ? "s" : ""} and go${sorted.away.length === 1 ? "es" : ""}` : null,
    heldDevices.size ? `${heldDevices.size} behind ${names([...behind.keys()])} held back` : null,
    // the wall display has tiles for these two
    !kiosk && guestsNow.length ? `${guestsNow.filter((g) => g.status === "running").length}/${guestsNow.length} guests running` : null,
    !kiosk && monitorsNow.length ? `${monitorsNow.filter((m) => m.status === "up").length}/${monitorsNow.length} monitors up` : null,
    fleet.paused.length ? `${fleet.paused.length} paused (not counted)` : null,
    !kiosk && fleet.stale.length ? `old data from ${names(fleet.stale.map((i) => i.instanceId))} left out` : null,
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

  // Tiles show what no panel below already shows. On the Overview the guests and monitors have a panel; the wall display has a tile for each.
  const kpis: Kpi[] = [];
  if (kiosk && guestsNow.length) {
    const lost = guestsNow.filter(isBad), off = guestsNow.filter((g) => g.status !== "running").length;
    kpis.push({ key: "guests", icon: "proxmox", about: /^guest-stopped:/, label: "Guests running", value: `${guestsNow.length - off}/${guestsNow.length}`, sub: lost.length ? `${names(lost.map((g) => g.name))} stopped` : off ? `${off} ${off === 1 ? "is" : "are"} off` : "all of them", level: lost.length ? "warning" : "ok", go: "instances" });
  }
  if (kiosk && monitorsNow.length) {
    const lost = monitorsNow.filter((m) => m.status === "down");
    kpis.push({ key: "monitors", icon: "uptime-kuma", about: /^monitor-down:/, label: "Monitors up", value: `${monitorsNow.filter((m) => m.status === "up").length}/${monitorsNow.length}`, sub: lost.length ? `${names(lost.map((m) => m.name))} down` : "all answering", level: lost.length ? "critical" : "ok", go: "instances" });
  }
  if (energy && energy.source && !energy.settingsNote) {
    const b = energy.budget;
    kpis.push({
      key: "energy", icon: "bolt", label: "Energy this cycle", value: energy.kwh >= 100 ? energy.kwh.toFixed(0) : energy.kwh.toFixed(1), unit: "kWh",
      sub: `${money(energy.currency, energy.cost.total)}${energy.projection ? ` · ≈ ${money(energy.currency, energy.projection.cost.total)}/mo` : ""}`,
      level: b && b.usedPct >= 100 ? "warning" : "neutral", go: "energy",
    });
  }
  if (fleet.backups) {
    const b = fleet.backups;
    kpis.push({
      key: "backups", icon: "disk", label: "Backups fresh", value: `${b.fresh}/${b.tracked}`,
      sub: b.stale ? `${b.stale} older than ${b.maxAgeDays} days${b.staleOff ? (b.staleOff === b.stale ? (b.stale === 1 ? ", and off" : ", all off") : `, ${b.staleOff} of them off`) : ""}` : b.oldestDays !== null ? `${b.oldestDays < 1 ? "all within a day" : `oldest ${Math.round(b.oldestDays)} day${Math.round(b.oldestDays) === 1 ? "" : "s"}`}${b.uncovered ? ` · ${b.uncovered} not in a job` : ""}` : "no backups found",
      // amber while there is an alert about it that nobody has reacted to; someone who muted or acknowledged it has seen it
      level: b.stale && fresh.some((a) => /^backup-(stale|missing):/.test(a.key)) ? "warning" : "ok", go: "instances",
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
      sub: [u.onBattery ? "ON BATTERY" : "online", u.runtimeMin != null ? `${Math.round(u.runtimeMin)} min` : null, u.loadPct != null && !(kiosk && u.onBattery) ? `load ${Math.round(u.loadPct)}%` : null].filter(Boolean).join(" · "),
      level: u.onBattery ? (power || (u.batteryPct ?? 100) < 40 ? "critical" : "warning") : (u.batteryPct ?? 100) < 90 ? "warning" : "ok",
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
    if (rank(k.level) < 2 && same.length && same.every((a) => isKnown(a) || old.includes(a))) k.level = "neutral";
  }
  const problems = kpis.filter((k) => rank(k.level) < 2).length;
  const tiles = [...kpis].sort((a, b) => rank(a.level) - rank(b.level)).slice(0, kiosk ? 5 : Math.max(MAX_TILES, problems));

  return { L, now, fleet, energy, everything, sorted, active, fresh, old, power, heldBack, behind, heldDevices, down, waiting, loadingNow, devPhase, level, mark, quiet, inMaint, title, sub, tiles, allKnown, guestsNow, monitorsNow, stoppedUnexpectedly, isBad, vms, cts, running, current, manyNodes, open };
}
