import { useEffect, useRef, useState } from "react";
import { Spark } from "../components/charts";
import { Icon } from "../components/Icons";
import { ago, summarize } from "../summaries";
import { healthDot, isDown, levelDot, plainDetail, press, type Level } from "../status";
import { useOverviewDetail } from "../overviewPref";
import { orderOf, useBurnInLayout, useDisplayPrefs } from "../shuffle";
import { forecastText, useForecasts } from "../hooks";
import { deviceMark, deviceOf, isKnown, markWords, placeOf, quietSince, titleOf } from "../attention";
import { Ghost, SkelRows, lastDeviceCount } from "../components/Skeleton";
import { useFitText, type Side } from "../fit";
import { rank, useWall } from "../wall";

/**
 * Detail levels, most to least. Each step shows a little less so that what remains can stay readable. Each column has its own level:
 * a long list on the left is no reason to hide devices on the right.
 */
interface LeftLevel { chips: number; busy: number; storage: number; /** the counts as large figures with a bar, or as one line */ big: boolean; /** the list of servers repeats what the devices on the right say */ servers: boolean }
interface RightLevel {
  alerts: number;
  /** the place and the reason under each problem, or only its one line */
  detail: boolean;
  /** lines for what is no news: older, known, or gone for the moment */
  quiet: number;
  recent: number;
  /** how many devices have a line; null: every one of them */
  devices: number | null;
}
const LEFT_LEVELS: LeftLevel[] = [
  { chips: 999, busy: 6, storage: 999, big: true, servers: true }, { chips: 999, busy: 5, storage: 8, big: true, servers: true }, { chips: 999, busy: 4, storage: 6, big: true, servers: true }, { chips: 24, busy: 5, storage: 6, big: false, servers: true },
  { chips: 16, busy: 4, storage: 6, big: false, servers: false }, { chips: 12, busy: 3, storage: 5, big: false, servers: false }, { chips: 8, busy: 3, storage: 3, big: false, servers: false }, { chips: 6, busy: 0, storage: 3, big: false, servers: false }, { chips: 4, busy: 0, storage: 0, big: false, servers: false },
];
const RIGHT_LEVELS: RightLevel[] = [
  { alerts: 12, detail: true, quiet: 8, recent: 4, devices: null }, { alerts: 8, detail: true, quiet: 6, recent: 2, devices: null }, { alerts: 8, detail: true, quiet: 4, recent: 0, devices: null }, { alerts: 8, detail: true, quiet: 2, recent: 0, devices: null },
  { alerts: 10, detail: false, quiet: 3, recent: 0, devices: null }, { alerts: 10, detail: false, quiet: 0, recent: 0, devices: null }, { alerts: 6, detail: true, quiet: 2, recent: 0, devices: 99 }, { alerts: 12, detail: false, quiet: 2, recent: 0, devices: 99 },
  // the troubled devices say what the problems above them say already, so they go before the problems do
  { alerts: 12, detail: false, quiet: 0, recent: 0, devices: 99 }, { alerts: 10, detail: false, quiet: 0, recent: 0, devices: 5 }, { alerts: 9, detail: false, quiet: 0, recent: 0, devices: 3 },
  { alerts: 8, detail: false, quiet: 0, recent: 0, devices: 0 }, { alerts: 6, detail: false, quiet: 0, recent: 0, devices: 0 }, { alerts: 4, detail: false, quiet: 0, recent: 0, devices: 0 }, { alerts: 3, detail: false, quiet: 0, recent: 0, devices: 0 },
];
/** Nothing on the Overview gets smaller than twelve pixels: 14 for a column, and the smaller words in it are 88% of that. */
const FIT = { floor: () => 14, comfort: 0.92, max: 1.25, scrollsBelow: 1000 };
const LAST: Record<Side, number> = { left: LEFT_LEVELS.length - 1, right: RIGHT_LEVELS.length - 1 };

export function Overview() {
  const detail = useOverviewDetail();
  const forecasts = useForecasts();
  const { L, now, fleet, sorted, active, fresh, old, heldBack, behind, waiting, loadingNow, devPhase, down, level, mark, inMaint, title, sub, tiles, isBad, vms, cts, running, current, manyNodes, open } = useWall();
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
  const fine = (i: (typeof L.instances)[number]) => i.enabled && /^connected$|known$/.test(deviceMark(i, L.alerts.active));
  const quiet = [...old, ...sorted.known, ...sorted.away], quietRows = quiet.length === rv.quiet + 1 ? quiet.length : rv.quiet;
  const troubled = L.instances.filter((i) => !fine(i)), deviceRows = rv.devices === null ? L.instances : troubled.slice(0, rv.devices);
  const folded = [troubled.length - deviceRows.length, L.instances.length - troubled.length];
  const clock = new Date(now);
  const wallRef = useRef<HTMLDivElement>(null);
  const prefs = useDisplayPrefs();
  const { layout, fading } = useBurnInLayout(prefs.mode === "always", prefs.seconds, tiles.map((k) => k.key));
  const oL = (k: string) => orderOf(layout.left, k);
  const oR = (k: string) => 1 + orderOf(layout.right, k);
  // New content or a new screen size starts again from full detail.
  const stoppedNow = guests.filter((g) => g.status !== "running").length;
  useEffect(() => { setTrim({ left: 0, right: 0 }); }, [devPhase, detail, guests.length, stoppedNow, monitors.length, active.length, fresh.length, sorted.known.length, L.instances.length, tiles.length, fleet.storages.length]);
  useEffect(() => { const reset = () => setTrim({ left: 0, right: 0 }); window.addEventListener("resize", reset); return () => window.removeEventListener("resize", reset); }, []);
  useFitText(wallRef, [detail, guests.length, stoppedNow, monitors.length, active.length, fresh.length, sorted.known.length, sorted.note.length, recent.length, deviceRows.length, L.instances.length, tiles.length, fleet.storages.length, layout.sig, trim], { level: trim, last: LAST, ...FIT },
    (side) => setTrim((t) => (t[side] >= LAST[side] ? t : { ...t, [side]: t[side] + 1 })));

  const more = (hidden: number, what: string, go: () => void) => hidden > 0 && <div className="sub more" {...press(go)}>+{hidden} more {hidden === 1 && /^\w+s$/.test(what) ? what.slice(0, -1) : what}</div>;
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
    <div ref={wallRef} className="wall fit">
      <div className={`stage-inner ${fading ? "fade" : ""}`} style={{ transform: `translate(${layout.dx}px, ${layout.dy}px)` }}>
      <div className={`banner ${level === "ok" ? (inMaint ? "maint" : "") : level}`}>
        <span className={`dot ${mark}`} />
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
                  {lv.big ? <div className="bigrow">{stat(vms, "virtual machines")}{stat(cts, "containers")}</div>
                    : <div className="statline">{([[vms, "virtual machines"], [cts, "containers"]] as const).filter(([l]) => current(l).length).map(([l, label]) => <span key={label}><b className={current(l).some(isBad) ? "bad" : ""}>{running(current(l))}/{current(l).length}</b> {label}</span>)}</div>}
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
            const trouble = live.filter((m) => m.status !== "up"), plain = !lv.big && trouble.length === 0 && live.length === monitors.length;
            const slow = live.filter((m) => m.status === "up" && m.type !== "push" && m.responseMs != null).sort((a, b) => (b.responseMs as number) - (a.responseMs as number)).slice(0, 3);
            return (
              <section className="wpanel" style={{ order: oL("monitors") }}>
                {/* with little room and nothing wrong, the title says it all */}
                <h2 className={plain ? "alone" : undefined}>Monitors{plain && <span className="sub"><span className="dot up" /> everything answers</span>} <span className="meta">{upN}/{live.length} up</span></h2>
                {!plain && <div className="pbody">
                  {lv.big && <div className="bigrow">
                    <div className="bigstat"><div className="num">{upN}<small>/{live.length}</small></div><div className="lbl">monitors up</div><div className="bar"><i className={trouble.length ? "bad" : ""} style={{ width: `${live.length ? (upN / live.length) * 100 : 0}%` }} /></div></div>
                  </div>}
                  {trouble.length === 0 ? live.length > 0 && <div className="okline"><span className="dot up" /> Everything answers.{slow.length > 0 && trim.left < 6 && <span className="sub"> Slowest: {slow.map((m) => `${m.name} ${m.responseMs} ms`).join(" · ")}</span>}</div> : (
                    <>
                      <div className="sub" style={{ marginTop: 8 }}>Not answering</div>
                      <div className="chipgrid wide">{trouble.slice(0, chipRows).map((m) => monitorChip(m, m.status))}</div>
                      {more(trouble.length - chipRows, "not answering", () => L.go("instances"))}
                    </>
                  )}
                  {lastSeen(monitors.length - live.length, "monitors")}
                </div>}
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
                    <span className="n">{[s.name, ...s.also].join(", ")}{manyNodes && <span className="sub"> · {s.node}</span>}</span>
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
            <h2>Needs attention <span className="meta">{[fresh.length ? `${fresh.length} new` : "", old.length ? `${old.length} older` : "", sorted.note.length ? `${sorted.note.length} note${sorted.note.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ")}</span></h2>
            <div className="pbody alist">
              {L.loaded.alerts !== "ok" && active.length === 0 && <div className="arow"><span className={`dot ${L.loaded.alerts === "failed" ? "warning" : "unknown"}`} style={{ marginTop: 5 }} /><span>{L.loaded.alerts === "failed" ? "Alerts could not be loaded. Lumina keeps trying." : "Loading alerts…"}</span></div>}
              {L.loaded.alerts === "ok" && fresh.length === 0 && (down.length || waiting.length || loadingNow
                ? <div className="arow"><span className="dot unknown" style={{ marginTop: 5 }} /><span>No alert raised yet.</span></div>
                : <div className="arow"><span className="dot up" style={{ marginTop: 5 }} /><span>{old.length ? "Nothing new in the last three days." : sorted.known.length || sorted.away.length ? "Nothing new. What is open is known." : "All clear — nothing needs attention."}</span></div>)}
              {heldBack > 0 && <div className="sub">{heldBack} alert{heldBack === 1 ? " is" : "s are"} being held back by maintenance.</div>}
              {fresh.slice(0, rv.alerts).map((a) => (
                <div key={a.id} className={`arow click ${a.severity}`} title={rv.detail ? undefined : `${placeOf(a)}${a.detail ? `: ${a.detail}` : ""}`} {...press(open(a.instanceId, a.key.startsWith("guest-stopped:") ? a.key.slice("guest-stopped:".length) : undefined))}>
                  <span className={`dot ${a.severity}`} />
                  {rv.detail ? (
                    <div style={{ minWidth: 0 }}>
                      <div className="t">{titleOf(a)}{a.flaps ? <span className="tag" title={`It came up ${a.flaps} times within ${a.flapDay ? "a day" : "an hour"}`}>comes and goes</span> : null}</div>
                      <div className="sub clamp" title={a.detail ?? undefined}>{[titleOf(a).includes(placeOf(a)) ? "" : placeOf(a), plainDetail(a.detail), a.key === "unreachable" && behind.has(a.instanceId) ? `${[...behind.get(a.instanceId)!].join(", ")} behind it held back` : ""].filter(Boolean).join(" · ")}</div>
                    </div>
                  ) : <span className="n t">{titleOf(a)}{titleOf(a).includes(deviceOf(a)) ? "" : <span className="sub"> · {placeOf(a)}</span>}</span>}
                  <span className="when sub">{ago(a.since * 1000, now)}</span>
                </div>
              ))}
              {more(fresh.length - rv.alerts, "new — open Alerts", () => L.go("alerts"))}
              {/* no news any more, known, or gone for the moment: in sight, one line each, without the colour that calls for someone */}
              {quiet.slice(0, quietRows).map((a) => (
                <div key={a.id} className="arow click quiet" {...press(() => L.go("alerts"))} title={a.detail ?? undefined}>
                  <span className={`dot ${a.severity}`} />
                  <span className="n">{titleOf(a)}{titleOf(a).includes(deviceOf(a)) ? "" : <span className="sub"> · {placeOf(a)}</span>}</span>
                  <span className="when sub">{old.includes(a) ? `open ${ago(a.since * 1000, now).replace(" ago", "")}` : quietSince(a) && !isKnown(a) ? `quiet ${ago((quietSince(a) as number) * 1000, now).replace(" ago", "")}` : a.acknowledged?.by ? `known, ${a.acknowledged.by}` : "known"}</span>
                </div>
              ))}
              {quiet.length > quietRows && <div className="sub more" {...press(() => L.go("alerts"))}>{quietRows ? "+" : ""}{quiet.length - quietRows} {quietRows ? "more " : ""}older or known</div>}
            </div>
          </section>

          <section className="wpanel" style={{ order: oR("devices") }}>
            <h2>Devices <span className="meta">{fleet.paused.length ? `${fleet.paused.length} paused` : ""}</span></h2>
            <div className={`pbody devices ${devPhase === "in" ? "handoff-in" : ""}`}>
              {devPhase === "wait" && <SkelRows n={Math.min(lastDeviceCount(), 8)} label="Loading devices" />}
              {devPhase === "in" && <Ghost><SkelRows n={Math.min(lastDeviceCount(), 8)} /></Ghost>}
              {deviceRows.map((i) => (
                <div key={i.instanceId} className="drow" {...press(open(i.instanceId))} title={summarize(i)}>
                  <span className={`dot ${deviceMark(i, L.alerts.active)}`} title={markWords(deviceMark(i, L.alerts.active))} />
                  <b>{i.instanceId}</b>
                  {L.maintenanceFor(i.instanceId) && <span className="tag">maintenance</span>}
                  <span className="s">{summarize(i)}</span>
                </div>
              ))}
              {rv.devices !== null && folded[0] > 0 && <div className="sub more" {...press(() => L.go("instances"))}>{folded[0]} {deviceRows.length ? "more " : ""}{folded[0] === 1 ? "device has" : "devices have"} a problem</div>}
              {rv.devices !== null && folded[1] > 0 && <div className="sub more" {...press(() => L.go("instances"))}>{folded[1]} {troubled.length ? (folded[1] === 1 ? "other is" : "others are") : folded[1] === 1 ? "device is" : "devices are"} fine</div>}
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
