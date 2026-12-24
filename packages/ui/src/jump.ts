import { reveal } from "./components/Section";

/**
 * Brings one thing into view and marks it for a moment. It may not be drawn yet (the page has just opened, its section was closed), so it
 * is looked for during four seconds; when the row does not exist, the box it should be in is shown instead.
 */
export function jumpTo(where: () => HTMLElement | null, row?: string): () => void {
  let timer: number | undefined, tries = 0;
  const look = () => {
    if (row) reveal(row);
    const box = where(), line = row ? box?.querySelector<HTMLElement>(`[data-row="${CSS.escape(row)}"]`) : null;
    if ((!box || (row && !line)) && ++tries < 20) { timer = window.setTimeout(look, 200); return; }
    const target = line ?? box;
    target?.scrollIntoView({ block: line ? "center" : "start" });
    target?.classList.add("flash");
    window.setTimeout(() => target?.classList.remove("flash"), 3000);
  };
  look();
  return () => window.clearTimeout(timer);
}

/** A device behind another Lumina is drawn inside that Lumina's card: "in:Office: Rack|101" is guest 101 there. */
export const within = (device: string, row?: string) => `in:${device}|${row ?? ""}`;
export function parseWithin(row: string | undefined): { device: string | null; row: string | undefined } {
  if (!row?.startsWith("in:")) return { device: null, row };
  const i = row.lastIndexOf("|");
  return { device: row.slice(3, i), row: row.slice(i + 1) || undefined };
}
