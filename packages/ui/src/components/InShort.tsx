import { useEffect, useState } from "react";
import { api, type Report } from "../api";

/** A period in plain words, on top of the Summary page. The same text can be sent every week or month (Settings, Notifications). */
export function InShort({ from, to, live }: { from: string; to: string; live: boolean }) {
  const [r, setR] = useState<Report | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => void api.report(from, to).then((x) => alive && setR(x)).catch(() => alive && setR(null));
    load();
    const t = live ? setInterval(load, 60_000) : undefined;
    return () => { alive = false; if (t) clearInterval(t); };
  }, [from, to, live]);
  // the text of the period before stays until the new one is there, so the page does not jump
  if (!r) return null;
  return (
    <section className={`panel inshort${r.from === from && r.to === to ? "" : " dim"}`} aria-label="In short">
      <h2 className={`inshort-head ${r.tone}`}>{r.headline}</h2>
      <div className="inshort-cols">
        {r.sections.map((s) => (
          <div key={s.id} className="inshort-part">
            <h3>{s.title}</h3>
            <ul>
              {s.lines.map((l, i) => (
                <li key={i}>
                  <span className="t">{l.text}{l.note && <small>{l.note}</small>}</span>
                  {l.value && <span className={`v ${l.tone ?? ""}`}>{l.value}</span>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
