import { ago } from "../summaries";
import { Spark } from "./charts";
import { CardShell, type CardProps } from "./CardShell";

type State = "up" | "down" | "pending" | "maintenance" | "unknown";
interface KumaData {
  monitors: { name: string; type: string; target: string; status: State; responseMs: number | null; certDays: number | null; message?: string | null; value?: number | null; lastBeat?: number | null; sent?: { number: number | null; message: string | null } | null; silent?: boolean }[];
  statusPage?: { ok: boolean; error: string | null } | null;
  summary: { up: number; down: number; pending: number; maintenance: number };
}

type Monitor = KumaData["monitors"][number];
/** the number a push monitor sent, also while Uptime Kuma holds it back between two reports of a problem */
const pushed = (m: Monitor): number | null => m.value ?? m.responseMs ?? m.sent?.number ?? null;
/** what the tile of a push monitor shows, and the line under it */
function pushWords(m: Monitor): { value: string; sub: string } {
  const heard = m.lastBeat ? ago(m.lastBeat) : null, n = pushed(m);
  if (m.sent) return { value: m.sent.message ?? (m.sent.number !== null ? String(m.sent.number) : "problem"), sub: heard ? `reported a problem ${heard}` : "its script reports a problem" };
  if (m.status === "down") return { value: "down", sub: heard ? `last report ${heard}` : m.silent ? "its script has stopped reporting" : "no number received" };
  return { value: m.message ?? (n !== null ? String(n) : m.status === "up" ? "OK" : m.status), sub: heard ? `reported ${heard}` : "push monitor" };
}

const ORDER: Record<State, number> = { down: 0, pending: 1, maintenance: 2, unknown: 3, up: 4 };

export function KumaCard(props: CardProps) {
  const d = props.instance.data as KumaData | null;
  const monitors = d ? [...d.monitors].sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.name.localeCompare(b.name)) : [];
  const showTarget = monitors.some((m) => (m.type === "push" ? m.message : m.target));
  const showCert = monitors.some((m) => m.certDays !== null);
  return (
    <CardShell {...props} tag="Uptime Kuma" historyPrefer={["response:avg"]}>
      {d && (
        <>
          <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))" }}>
            {(["up", "down", "pending", "maintenance"] as const).map((k) => (
              <div className="stat" key={k}>
                <div className="label"><span className={`dot ${k}`} />{k[0].toUpperCase() + k.slice(1)}</div>
                <div className="value">{d.summary[k]}</div>
              </div>
            ))}
          </div>
          {d.statusPage && !d.statusPage.ok && <div className="error" style={{ marginBottom: 8 }}>{d.statusPage.error}</div>}
          {monitors.some((m) => m.type === "push") && (
            <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", marginBottom: 8 }}>
              {monitors.filter((m) => m.type === "push").map((m) => (
                <div className="stat" key={m.name}>
                  <div className="label"><span className={`dot ${m.status}`} />{m.name}</div>
                  <div className="value" style={{ fontSize: "1.3em" }}>{pushWords(m).value}</div>
                  {pushed(m) !== null && <Spark instanceId={props.instance.instanceId} metric={`push:${m.name}`} range="24h" />}
                  <div className="sub">{pushWords(m).sub}</div>
                </div>
              ))}
            </div>
          )}
          {monitors.some((m) => m.type === "push") && !monitors.some((m) => m.type === "push" && pushed(m) !== null) && <div className="hint" style={{ marginBottom: 8 }}>A push monitor can send a number, such as a temperature: add <code>&amp;ping=38</code> to its address, and it is shown here with a graph.</div>}
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th></th><th>Monitor</th><th>Type</th>{showTarget && <th>Target</th>}<th className="num">Response</th>{showCert && <th className="num">Certificate</th>}</tr>
              </thead>
              <tbody>
                {monitors.map((m, i) => (
                  <tr key={`${m.name}-${i}`} data-row={m.name}>
                    <td><span className={`dot ${m.status}`} /></td>
                    <td>{m.name}</td>
                    <td><span className="tag">{m.type}</span></td>
                    {showTarget && <td className="sub">{m.type === "push" ? (m.message ?? "") : m.target}</td>}
                    <td className="num" title={m.type === "push" ? "The number this push monitor sends" : undefined}>{m.type === "push" ? (pushed(m) ?? "—") : m.responseMs === null ? "—" : `${m.responseMs} ms`}</td>
                    {showCert && <CertCell days={m.certDays} />}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {monitors.length === 0 && <div className="empty">No monitors reported.</div>}
        </>
      )}
    </CardShell>
  );
}

/** Days until the monitored site's certificate runs out, as Uptime Kuma reports it. */
function CertCell({ days }: { days: number | null }) {
  if (days === null) return <td className="num sub">—</td>;
  const d = Math.floor(days);
  const cls = d <= 3 ? "bad" : d <= 14 ? "warn" : "";
  const text = d < 0 ? `expired ${-d} d ago` : d === 0 ? "expires today" : `${d} days`;
  return <td className={`num ${cls}`.trim()}>{text}</td>;
}
