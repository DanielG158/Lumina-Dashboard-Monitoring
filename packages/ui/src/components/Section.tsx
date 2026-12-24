import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "./Icons";

/** Someone looks for one row, such as "storage:local@atlas": the section that holds it opens, without changing what this browser remembers. */
export const reveal = (row: string) => window.dispatchEvent(new CustomEvent("lumina:reveal", { detail: row }));

function useCollapsed(key: string, initial: boolean, holds?: string): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? initial : v === "1";
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    if (!holds) return;
    const look = (e: Event) => { if (String((e as CustomEvent<string>).detail).startsWith(holds)) setCollapsed(false); };
    window.addEventListener("lumina:reveal", look);
    return () => window.removeEventListener("lumina:reveal", look);
  }, [holds]);
  return [
    collapsed,
    () => setCollapsed((c) => {
      try { localStorage.setItem(key, c ? "0" : "1"); } catch { /* storage unavailable */ }
      return !c;
    }),
  ];
}

interface Props {
  id: string;
  title: string;
  count?: number;
  meta?: string;
  defaultCollapsed?: boolean;
  /** the rows in it carry `data-row` beginning with this, so that the search can open it */
  holds?: string;
  children: ReactNode;
}

export function Section({ id, title, count, meta, defaultCollapsed = false, holds, children }: Props) {
  const [collapsed, toggle] = useCollapsed(`lumina:section:${id}`, defaultCollapsed, holds);
  return (
    <div className="section">
      <button className="section-head" onClick={toggle} aria-expanded={!collapsed}>
        <span className="chevron"><Icon name={collapsed ? "chev-right" : "chev-down"} size={14} /></span>
        <span className="section-title">{title}</span>
        {count !== undefined && <span className="tag">{count}</span>}
        {meta && <span className="meta">{meta}</span>}
      </button>
      {!collapsed && <div className="table-wrap">{children}</div>}
    </div>
  );
}
