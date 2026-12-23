import { useCallback, useEffect, useState } from "react";
import { api, type Advice } from "../api";
import { useLumina } from "../context";
import { Icon } from "./Icons";

const WEIGHT = { 3: "Matters most", 2: "Worth an hour", 1: "Tidying up" } as const;
const SHOWN = 5;
const flip = (id: string) => (s: Set<string>) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; };

/** Things that are not wrong now but will cost something one day. Each can be hidden, whole or one line of it. */
export function WorthDoing() {
  const L = useLumina();
  const [data, setData] = useState<{ list: Advice[]; hidden: number } | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [more, setMore] = useState<Set<string>>(new Set());
  const load = useCallback(() => api.checkup().then(setData).catch(() => undefined), []);
  useEffect(() => { void load(); }, [load]);
  if (!data || (!data.list.length && !data.hidden)) return null;
  const hide = async (id: string, what: string) => {
    try { await api.hideAdvice(id); } catch (e) { L.notify(e instanceof Error ? e.message : String(e), true); return; }
    await load();
    L.notify(`${what} is hidden`);
  };
  const back = async () => { try { await api.showAdvice(); } catch (e) { L.notify(e instanceof Error ? e.message : String(e), true); } await load(); };
  return (
    <section className="panel worth">
      <div className="panel-head"><h2>Worth doing <span className="tag">{data.list.length}</span></h2><span className="meta">Nothing here is broken. These are things that cost you something one day.</span></div>
      {!data.list.length && <div className="empty">Nothing left to suggest.</div>}
      {data.list.map((a) => {
        const on = open.has(a.id), all = more.has(a.id), items = all ? a.items : a.items.slice(0, SHOWN);
        return (
          <article key={a.id} className="advice">
            <h3><button className="advice-head" aria-expanded={on} onClick={() => setOpen(flip(a.id))}>
              <span className="chevron"><Icon name={on ? "chev-down" : "chev-right"} size={14} /></span>
              <span className="what">{a.title}</span>
              {a.instanceId && !a.title.includes(a.instanceId) && <span className="sub">{a.instanceId}</span>}
              <span className={`tag w${a.weight}`}>{WEIGHT[a.weight]}</span>
            </button></h3>
            {on && (
              <div className="advice-body">
                <p>{a.why} {a.how}</p>
                {items.length > 0 && !(items.length === 1 && a.title.includes(items[0].label) && !items[0].detail) && (
                  <ul className="advice-items">
                    {items.map((x) => (
                      <li key={x.id}>
                        {x.row && a.instanceId ? <button className="linkish" onClick={() => L.show(a.instanceId!, x.row)}>{x.label}</button> : <b>{x.label}</b>}
                        {x.detail && <span className="sub">{x.detail}</span>}
                        {a.items.length > 1 && <button className="x" title={`Leave ${x.label} out of this`} aria-label={`Leave ${x.label} out of "${a.title}"`} onClick={() => void hide(`${a.id}/${x.id}`, x.label)}>×</button>}
                      </li>
                    ))}
                  </ul>
                )}
                <div className="row">
                  {a.items.length > SHOWN && <button className="btn sm" onClick={() => setMore(flip(a.id))}>{all ? "Show fewer" : `Show all ${a.items.length}`}</button>}
                  {a.page && <a className="btn sm" href={`#/${a.page}`}>Go there</a>}
                  <button className="btn sm" onClick={() => void hide(a.id, "The suggestion")}>Not for me</button>
                </div>
              </div>
            )}
          </article>
        );
      })}
      {data.hidden > 0 && <div className="sub worth-hidden">{data.hidden === 1 ? "1 suggestion is hidden." : `${data.hidden} suggestions are hidden.`} <button className="linkish" onClick={() => void back()}>Show everything again</button></div>}
    </section>
  );
}
