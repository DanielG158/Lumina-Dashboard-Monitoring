import { useEffect, useRef, useState } from "react";
import { deviceMark, deviceOf, isKnown, isOld, markWords, placeOf, quietSince, standingOf, titleOf } from "../attention";
import { useFitText, type Side } from "../fit";
import { clockTime } from "../format";
import { forecastText, useForecasts } from "../hooks";
import { orderOf, turned, useBurnInLayout, useDisplayPrefs } from "../shuffle";
import { isDown, plainDetail } from "../status";
import { ago, summarize } from "../summaries";
import { names, rank, useWall } from "../wall";

/**
 * TV mode: the facts of the Overview for somebody who stands a few metres away and has no mouse. Large text comes first (the smallest is a
 * forty-fifth of the height of the screen, 24 pixels at 1920 × 1080); what does not fit at that size is told in fewer words, not in
 * smaller ones. Every device is on it, whatever its state.
 */
interface LeftLevel { rows: number; detail: boolean; quiet: number; storage: number; recent: number }
const LEFT: LeftLevel[] = [
  { rows: 8, detail: true, quiet: 6, storage: 8, recent: 4 }, { rows: 8, detail: true, quiet: 6, storage: 6, recent: 2 }, { rows: 8, detail: true, quiet: 5, storage: 5, recent: 0 }, { rows: 8, detail: true, quiet: 4, storage: 3, recent: 0 },
  { rows: 8, detail: true, quiet: 3, storage: 0, recent: 0 }, { rows: 7, detail: true, quiet: 0, storage: 0, recent: 0 }, { rows: 5, detail: true, quiet: 0, storage: 0, recent: 0 }, { rows: 9, detail: false, quiet: 0, storage: 0, recent: 0 },
  { rows: 7, detail: false, quiet: 0, storage: 0, recent: 0 }, { rows: 5, detail: false, quiet: 0, storage: 0, recent: 0 }, { rows: 3, detail: false, quiet: 0, storage: 0, recent: 0 },
];
/** Two lines for each device, one line, the ones that are fine by name only, and at last only their number. */
type RightLevel = "roomy" | "lines" | "names" | "count";
const RIGHT: RightLevel[] = ["roomy", "lines", "names", "count"];
const LAST: Record<Side, number> = { left: LEFT.length - 1, right: RIGHT.length - 1 };
const FIT = { floor: (base: number) => base * 0.8, comfort: 1, max: 1.35, scrollsBelow: 600 };

export function WallPage({ onExit }: { onExit: () => void }) {
  const { L, now, fleet, sorted, fresh, old, heldBack, behind, down, waiting, loadingNow, level, mark, inMaint, title, sub, tiles, manyNodes } = useWall(true);
  const forecasts = useForecasts();
  const ref = useRef<HTMLDivElement>(null);
  const [trim, setTrim] = useState<Record<Side, number>>({ left: 0, right: 0 });
  const lv = LEFT[trim.left], rv = RIGHT[trim.right];

  // The way out appears when someone touches the mouse or screen, so a stray tap cannot leave by accident.
  const [awake, setAwake] = useState(false);
  useEffect(() => {
    let timer: number | undefined;
    const wake = () => { setAwake(true); window.clearTimeout(timer); timer = window.setTimeout(() => setAwake(false), 5000); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onExit(); else if (e.key === "Tab") wake(); };
    const events = ["mousemove", "pointerdown", "touchstart"];
    events.forEach((n) => window.addEventListener(n, wake, { passive: true }));
    window.addEventListener("keydown", onKey);
    return () => { window.clearTimeout(timer); events.forEach((n) => window.removeEventListener(n, wake)); window.removeEventListener("keydown", onKey); };
  }, [onExit]);

  const prefs = useDisplayPrefs();
  const { layout, fading } = useBurnInLayout(prefs.mode !== "off", prefs.seconds, tiles.map((k) => k.key));
  const quiet = [...old, ...sorted.known, ...sorted.away];
  const storages = [...fleet.storages].sort((a, b) => b.pct - a.pct).slice(0, lv.storage);
  // what is over; what is still open is listed above
  const recent = L.alerts.recent.filter((e) => e.severity !== "info" && e.state === "resolved").slice(0, lv.recent);
  const devices = turned(L.instances, layout.turn);
  const problemsOn = (id: string) => L.alerts.active.filter((a) => a.instanceId === id && standingOf(a) === "problem");
  const fine = (i: (typeof L.instances)[number]) => i.enabled && /^connected$|known$/.test(deviceMark(i, L.alerts.active));

  // New content or a new screen size starts again from full detail.
  const content = [fresh.length, quiet.length, L.instances.length, tiles.length, fleet.storages.length, title.length].join();
  useEffect(() => { setTrim({ left: 0, right: 0 }); }, [content]);
  useEffect(() => { const reset = () => setTrim({ left: 0, right: 0 }); window.addEventListener("resize", reset); return () => window.removeEventListener("resize", reset); }, []);
  useFitText(ref, [content, layout.sig, trim, recent.length], { level: trim, last: LAST, ...FIT }, (side) => setTrim((t) => (t[side] >= LAST[side] ? t : { ...t, [side]: t[side] + 1 })));

  /** what a device says about itself, with its problems in front */
  const state = (i: (typeof L.instances)[number]) => {
    const mine = problemsOn(i.instanceId).filter((a) => a.key !== "unreachable"), news = mine.filter((a) => !isOld(a, now / 1000)), maint = L.maintenanceFor(i.instanceId);
    const known = L.alerts.active.filter((a) => a.instanceId === i.instanceId && standingOf(a) === "known").length;
    const says = news.length ? `${news.length} problem${news.length === 1 ? "" : "s"}${mine.length > news.length ? `, ${mine.length - news.length} older` : ""}` : mine.length ? `${mine.length} older problem${mine.length === 1 ? "" : "s"}` : known ? `${known} known problem${known === 1 ? "" : "s"}` : null;
    return <>{maint && <span>maintenance until {clockTime(maint.endsAt)} · </span>}{says && <><b className={news.length ? (news.some((a) => a.severity === "critical") ? "bad" : "warn") : "calm"}>{says}</b> · </>}{says && i.moduleId === "lumina" ? summarize(i).replace(/ · (\d+ problems?|no problems)$/, "") : summarize(i)}</>;
  };
  const clock = new Date(now), time = clock.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const good = L.instances.filter(fine), shown = rv === "roomy" || rv === "lines" ? devices : devices.filter((i) => !fine(i));

  return (
    <div ref={ref} className="tv">
      <button className={`btn tv-exit ${awake ? "show" : ""}`} onClick={onExit}>Exit TV mode (Esc)</button>
      <div className={`stage-inner ${fading ? "fade" : ""}`} style={{ transform: `translate(${layout.dx / 20}em, ${layout.dy / 20}em)` }}>
        <div className={`banner ${level === "ok" ? (inMaint ? "maint" : "") : level}`}>
          <span className={`dot ${mark}`} />
          <div style={{ minWidth: 0 }}>
            <h1 className={title.length > 36 ? "long" : undefined} role="status" aria-live="polite">{title}</h1>
            {sub && <div className="sub">{sub}</div>}
          </div>
          <div className="clockbig" aria-label={`Time ${time}`}>
            <b>{time}</b>
            <span>{clock.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}</span>
          </div>
        </div>

        {tiles.length > 0 && (
          <div className="kpis" style={{ gridTemplateColumns: `repeat(${tiles.length}, minmax(0, 1fr))` }}>
            {tiles.map((k) => (
              <div key={k.key} className={`kpi ${k.level}`} style={{ order: rank(k.level) * 100 + orderOf(layout.kpis, k.key) }}>
                <div className="k-label">{k.label}</div>
                <div className="k-value">{k.value}{k.unit && <small>{k.unit}</small>}</div>
                <div className="k-sub">{k.sub ?? " "}</div>
              </div>
            ))}
          </div>
        )}

        <div className="cols">
          <div>
            <section className="wpanel attention">
              <h2>Needs attention</h2>
              <div className="pbody alist">
                {L.loaded.alerts !== "ok" && fresh.length === 0 && <div className="arow plain"><span className={`dot ${L.loaded.alerts === "failed" ? "warning" : "unknown"}`} /><span className="t">{L.loaded.alerts === "failed" ? "Alerts could not be loaded. Lumina keeps trying." : "Loading alerts…"}</span></div>}
                {L.loaded.alerts === "ok" && fresh.length === 0 && (
                  <div className="arow plain"><span className={`dot ${down.length || waiting.length || loadingNow ? "unknown" : "up"}`} /><span className="t">{down.length || waiting.length || loadingNow ? "No alert raised yet" : old.length ? "Nothing new in the last three days" : quiet.length ? "Nothing new. What is open is known" : "All clear"}</span></div>
                )}
                {fresh.slice(0, lv.rows).map((a) => (
                  <div key={a.id} className={`arow ${a.severity}`}>
                    <span className={`dot ${a.severity}`} />
                    <div>
                      <div className="t">{titleOf(a)}</div>
                      {lv.detail && <div className="sub clamp">{[titleOf(a).includes(placeOf(a)) ? "" : placeOf(a), plainDetail(a.detail), a.key === "unreachable" && behind.has(a.instanceId) ? `${[...behind.get(a.instanceId)!].join(", ")} behind it` : ""].filter(Boolean).join(" · ")}</div>}
                    </div>
                    <span className="when">{ago(a.since * 1000, now).replace(" ago", "")}</span>
                  </div>
                ))}
                {fresh.length > lv.rows && <div className="sub">and {fresh.length - lv.rows} more new: {names(fresh.slice(lv.rows).map(deviceOf))}</div>}
                {heldBack > 0 && <div className="sub">{heldBack} alert{heldBack === 1 ? " is" : "s are"} held back by maintenance</div>}
                {quiet.slice(0, lv.quiet).map((a) => (
                  <div key={a.id} className="arow quiet">
                    <span className={`dot ${a.severity}`} />
                    <span className="n">{titleOf(a)}{titleOf(a).includes(deviceOf(a)) ? "" : ` · ${placeOf(a)}`}</span>
                    <span className="when">{old.includes(a) ? `open ${ago(a.since * 1000, now).replace(" ago", "")}` : quietSince(a) && !isKnown(a) ? "quiet now" : "known"}</span>
                  </div>
                ))}
                {quiet.length > lv.quiet && <div className="sub">{lv.quiet ? "and " : ""}{quiet.length - lv.quiet} {lv.quiet ? "more " : ""}older or known: {names(quiet.slice(lv.quiet).map(deviceOf))}</div>}
              </div>
            </section>
            {storages.length > 0 && (
              <section className="wpanel">
                <h2>Storage</h2>
                <div className="pbody storlist">
                  {storages.map((s) => {
                    const f = forecastText(forecasts.get(`${s.name}@${s.node}`));
                    return (
                      <div key={`${s.node}-${s.name}`} className="srow">
                        <span className="n">{[s.name, ...s.also].join(", ")}{manyNodes && ` · ${s.node}`}</span>
                        <span className="bar"><i className={s.pct >= 97 ? "bad" : s.pct >= 90 ? "warn" : ""} style={{ width: `${Math.min(100, s.pct)}%` }} /></span>
                        <span className="p">{Math.round(s.pct)}%</span>
                        <span className={`f ${f?.warn ? "warn" : ""}`}>{f && (f.warn || f.text.startsWith("full")) ? f.text : ""}</span>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
            {recent.length > 0 && (
              <section className="wpanel">
                <h2>Fixed lately</h2>
                <div className="pbody alist">
                  {recent.map((e) => (
                    <div key={e.id} className="arow quiet"><span className="dot up" /><span className="n">{e.title}</span><span className="when">{ago((e.resolvedTs ?? e.ts) * 1000, now)}</span></div>
                  ))}
                </div>
              </section>
            )}
          </div>

          <div>
            <section className="wpanel">
              <h2>Devices</h2>
              <div className={`pbody devices ${rv}`}>
                {shown.map((i) => (
                  <div key={i.instanceId} className="drow">
                    <span className={`dot ${deviceMark(i, L.alerts.active)}`} title={markWords(deviceMark(i, L.alerts.active))} />
                    <b>{i.instanceId}</b>
                    <span className={isDown(i, now) ? "s bad" : "s"} data-whole="">{state(i)}</span>
                  </div>
                ))}
                {(rv === "names" || rv === "count") && good.length > 0 && (
                  <div className="fine"><span className="dot up" /><span>{rv === "names" ? <>{shown.length ? `${good.length} more are fine: ` : "All fine: "}{good.map((i) => i.instanceId).join("\u00a0· ")}</> : `${good.length} ${shown.length ? "other " : ""}devices are fine`}</span></div>
                )}
                {L.instances.length === 0 && <div className="sub">{L.loaded.instances === "failed" ? "The device list could not be loaded. Lumina keeps trying." : loadingNow ? "Loading devices…" : "No devices yet"}</div>}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
