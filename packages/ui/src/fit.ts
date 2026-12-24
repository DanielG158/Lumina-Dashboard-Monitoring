import { useLayoutEffect } from "react";

export type Side = "left" | "right";
export interface Fit {
  /** how much each column is leaving out at the moment, and the most it can leave out */
  level: Record<Side, number>;
  last: Record<Side, number>;
  /** the smallest text a column may ever shrink to, in pixels */
  floor: (base: number) => number;
  /** while something can still be left out, text shrinks no further than this share of the normal size: fewer rows beat tiny ones */
  comfort: number;
  /** the largest a column may grow, so that no panel ever outshouts the headline */
  max: number;
  /** at or below this width the page scrolls instead */
  scrollsBelow: number;
}

/** Sizes each column on its own, to the largest text at which nothing in it is cut off, so a short column does not waste space. */
export function useFitText(ref: React.RefObject<HTMLDivElement | null>, deps: unknown[], fit: Fit, onStuck: (side: Side) => void) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const run = () => {
      const columns = [...el.querySelectorAll<HTMLElement>(".cols > div")];
      if (window.innerWidth <= fit.scrollsBelow) { columns.forEach((c) => { c.style.fontSize = ""; }); return; }
      const base = parseFloat(getComputedStyle(el).fontSize) || 14;
      columns.forEach((col, n) => {
        const side: Side = n === 0 ? "left" : "right";
        const least = fit.floor(base), floor = fit.level[side] < fit.last[side] ? Math.max(least, base * fit.comfort) : least;
        // text marked data-whole says something: the column grows only as long as none of it is cut off at the side
        const cut = () => [...col.querySelectorAll<HTMLElement>("[data-whole]")].some((e) => e.scrollWidth > e.clientWidth + 1);
        const overflows = () => col.scrollHeight > col.clientHeight + 1 || [...col.querySelectorAll<HTMLElement>(".pbody")].some((p) => p.scrollHeight > p.clientHeight + 1);
        let lo = Math.min(floor, base), hi = Math.max(lo, base * fit.max);
        col.style.fontSize = `${hi}px`;
        if (hi > base && cut()) {
          let a = base, b = hi;
          for (let i = 0; i < 6; i++) { const mid = (a + b) / 2; col.style.fontSize = `${mid}px`; if (cut()) b = mid; else a = mid; }
          hi = a;
          col.style.fontSize = `${hi}px`;
        }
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
    run();
    const ro = new ResizeObserver(run);
    ro.observe(el);
    window.addEventListener("resize", run);
    // Content can settle after the first measurement (data arriving, wrapping changes), so check again every few seconds.
    const again = window.setInterval(run, 3000);
    return () => { ro.disconnect(); window.removeEventListener("resize", run); window.clearInterval(again); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
