import { CardShell, clamp, lowBarClass, barClass, type CardProps } from "./CardShell";
import { Spark } from "./charts";

interface UpsData {
  name: string | null;
  model: string | null;
  status: string;
  onBattery: boolean;
  lowBattery: boolean;
  loadPct: number | null;
  batteryPct: number | null;
  runtimeMin: number | null;
  inputV: number | null;
  batteryV: number | null;
  nominalW: number | null;
  tempC: number | null;
  selfTest: string | null;
  selfTestIntervalH?: number | null;
  lastSelfTest?: string | null;
  testFields?: Record<string, string>;
  lastTransfer: string | null;
  transfers: number | null;
  timeOnBattery: string | null;
  battDate?: string | null;
}

const SELF_TEST: Record<string, string> = { OK: "Passed", BT: "Failed (battery)", NG: "Failed", NO: "None yet", IP: "In progress" };
/** "fitted Nov 2025 · 1 yr ago" from apcupsd's BATTDATE (the date the battery was installed or made). */
function batteryAge(date: string | null | undefined): { text: string; old: boolean } | null {
  const m = date?.match(/^(\d{4})-(\d{2})-(\d{2})$/) ?? date?.match(/^(\d{2})\/(\d{2})\/(\d{2,4})$/);
  if (!m) return null;
  const t = date!.includes("-") ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : Date.UTC(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[1] - 1, +m[2]);
  if (!Number.isFinite(t) || t > Date.now()) return null;
  const months = Math.floor((Date.now() - t) / (30.44 * 86_400_000));
  const when = new Date(t).toLocaleDateString([], { month: "short", year: "numeric", timeZone: "UTC" });
  const age = months < 1 ? "this month" : months < 24 ? `${months} mo ago` : `${Math.floor(months / 12)} yr ago`;
  return { text: `fitted ${when} · ${age}`, old: months >= 36 };
}

/** "2026-12-20 14:50:02 +0700" as apcupsd writes it, in this browser's own time */
function when(raw: string): string {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2}):?(\d{2})/.exec(raw);
  const d = m ? new Date(`${m[1]}T${m[2]}${m[3]}:${m[4]}`) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString([], { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : raw;
}

const fmt = (n: number | null, unit = "", digits = 0) => (n === null ? "—" : `${n.toFixed(digits)}${unit}`);

export function UpsCard(props: CardProps) {
  const d = props.instance.data as UpsData | null;
  const state = !d ? "unknown" : d.lowBattery ? "bad" : d.onBattery ? "warn" : "ok";
  const age = batteryAge(d?.battDate);
  const watts = d && d.loadPct !== null && d.nominalW !== null ? Math.round((d.loadPct / 100) * d.nominalW) : null;

  return (
    <CardShell {...props} tag={d?.model ?? "UPS (apcupsd)"} historyPrefer={["load"]}>
      {d && (
        <div className="grid">
          <div className="stat">
            <div className="label"><span className={`dot ${state === "ok" ? "connected" : state === "warn" ? "degraded" : "disconnected"}`} />Status</div>
            <div className="value">{d.onBattery ? "On battery" : d.status.startsWith("ONLINE") ? "Online" : d.status}</div>
            <div className="sub">{d.name ?? "UPS"} · {d.status}</div>
          </div>
          <div className="stat">
            <div className="label">Battery</div>
            <div className="value">{fmt(d.batteryPct, "%", 0)}</div>
            <div className="bar"><i className={lowBarClass((d.batteryPct ?? 100) / 100)} style={{ width: clamp(d.batteryPct ?? 0) }} /></div>
            <div className="sub" style={{ marginTop: 6 }}>{fmt(d.batteryV, " V", 1)}</div>
            {age && <div className={`sub${age.old ? " warn" : ""}`} title={age.old ? "UPS batteries usually last 3 to 5 years. Plan a replacement." : "When the battery was fitted, as the UPS reports it"}>{age.text}</div>}
          </div>
          <div className="stat">
            <div className="label">Load</div>
            <div className="value">{fmt(d.loadPct, "%", 0)}</div>
            <div className="bar"><i className={barClass((d.loadPct ?? 0) / 100)} style={{ width: clamp(d.loadPct ?? 0) }} /></div>
            <Spark instanceId={props.instance.instanceId} metric="load" unit="%" />
            <div className="sub" style={{ marginTop: 6 }}>{watts !== null ? `≈ ${watts} W of ${d.nominalW} W` : ""}</div>
          </div>
          <div className="stat">
            <div className="label">Runtime remaining</div>
            <div className="value">{fmt(d.runtimeMin, " min", 0)}</div>
            <div className="sub">Input {fmt(d.inputV, " V", 0)}{d.tempC !== null ? ` · ${d.tempC.toFixed(0)}°C` : ""}</div>
          </div>
          <div className="stat">
            <div className="label">Last self-test</div>
            <div className="value">{d.selfTest ? SELF_TEST[d.selfTest] ?? d.selfTest : "—"}</div>
            <div className="sub" title={d.testFields ? Object.entries(d.testFields).map(([k, v]) => `${k}: ${v}`).join("\n") : undefined}>
              {d.lastSelfTest ? when(d.lastSelfTest) : "date not reported by apcupsd"}{d.selfTestIntervalH ? ` · runs every ${d.selfTestIntervalH >= 48 ? `${Math.round(d.selfTestIntervalH / 24)} days` : `${d.selfTestIntervalH} h`}` : ""}
            </div>
            <div className="sub">{d.transfers ?? 0} transfer{d.transfers === 1 ? "" : "s"} to battery{d.lastTransfer ? ` · last: ${d.lastTransfer}` : ""}</div>
          </div>
        </div>
      )}
    </CardShell>
  );
}
