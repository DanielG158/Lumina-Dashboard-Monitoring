import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

const COUNT_KEY = "lumina:lastDeviceCount";
/** How many devices there were last time, so the placeholders take about the room the real list will. */
export function lastDeviceCount(fallback = 4): number {
  try { const n = Number(localStorage.getItem(COUNT_KEY)); return n > 0 ? Math.min(n, 12) : fallback; } catch { return fallback; }
}
export function rememberDeviceCount(n: number) {
  try { localStorage.setItem(COUNT_KEY, String(n)); } catch { /* private window */ }
}

/** grey bars in the shape of a list of rows: a status mark, a name, and a line of detail */
export function SkelRows({ n, label = "Loading" }: { n: number; label?: string }) {
  return (
    <div className="skel" role="status" aria-label={label}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="skel-row" style={{ "--i": i } as CSSProperties}>
          <span className="skel-dot" />
          <span className="skel-bar" style={{ width: `${22 + ((i * 37) % 18)}%` }} />
          <span className="skel-bar faint" style={{ width: `${34 + ((i * 53) % 26)}%` }} />
        </div>
      ))}
    </div>
  );
}

/** placeholders in the shape of folded device cards: the icon, the name, a line of summary and the age on the right */
export function SkelCards({ n, label = "Loading devices", className = "stack" }: { n: number; label?: string; className?: string }) {
  return (
    <div className={`skel ${className}`} role="status" aria-label={label}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="panel skel-card" style={{ "--i": i } as CSSProperties}>
          <div className="skel-row head"><span className="skel-box" /><span className="skel-dot" /><span className="skel-bar tall" style={{ width: `${9 + ((i * 29) % 6)}%` }} /><span className="skel-bar" style={{ width: `${18 + ((i * 41) % 16)}%`, marginLeft: 24 }} /><span className="skel-bar faint" style={{ width: "9%" }} /></div>
        </div>
      ))}
    </div>
  );
}

export type Phase = "wait" | "in" | "static";
/**
 * The skeleton hands over to the real content instead of being swapped out: "wait" while loading, then "in" for a moment
 * (the caller adds the class `handoff-in` to the content's container and draws <Ghost> inside it, so the skeleton fades
 * on top while the rows settle in under it), then "static". Content that was already there on first draw never animates.
 */
export function useHandoff(ready: boolean): Phase {
  const waited = useRef(!ready);
  const [arriving, setArriving] = useState(false);
  useEffect(() => {
    if (!ready || !waited.current) return;
    waited.current = false;
    setArriving(true);
    // not cleared on cleanup: a second effect run (StrictMode) must not leave it arriving forever
    window.setTimeout(() => setArriving(false), 700);
  }, [ready]);
  if (!ready) return "wait";
  return arriving || waited.current ? "in" : "static";
}

/** the skeleton, laid over the content that just arrived, fading out */
export function Ghost({ children }: { children: ReactNode }) {
  return <div className="handoff-out" aria-hidden="true">{children}</div>;
}
