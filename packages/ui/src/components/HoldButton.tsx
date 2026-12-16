import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useLumina } from "../context";

interface Props {
  /** what the button says, e.g. "Delete" */
  label: string;
  /** what is deleted, read out and shown on hover: "Press and hold to delete <what>." */
  what: string;
  /** one sentence on what happens next, added to the hover text */
  consequence?: string;
  onConfirm: () => void;
  disabled?: boolean;
  ms?: number;
}

/**
 * A delete that needs a held press instead of a second dialog: red ink fills the button from the left while it is held,
 * and letting go early drains it back. A quick click only nudges the button and says how it works.
 * Works with the mouse, a finger, and the keyboard (hold Enter or Space).
 */
export function HoldButton({ label, what, consequence, onConfirm, disabled, ms = 1000 }: Props) {
  const { notify } = useLumina();
  const [state, setState] = useState<"idle" | "holding" | "done">("idle");
  const [nudge, setNudge] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const startedAt = useRef(0);
  const fire = useRef(onConfirm);
  fire.current = onConfirm;
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const start = () => {
    if (disabled || state !== "idle") return;
    startedAt.current = Date.now();
    setState("holding");
    timer.current = window.setTimeout(() => {
      setState("done");
      try { navigator.vibrate?.(12); } catch { /* not on this device */ }
      fire.current();
      // the button usually disappears with its row; if it stays (the delete failed), it is ready again
      timer.current = window.setTimeout(() => setState("idle"), 700);
    }, ms);
  };
  const stop = () => {
    if (state !== "holding") return;
    window.clearTimeout(timer.current);
    setState("idle");
    if (Date.now() - startedAt.current < 250) {
      setNudge(true);
      window.setTimeout(() => setNudge(false), 420);
      notify(`Press and hold ${label} to ${label.toLowerCase()} ${what}.`);
    }
  };
  const key = (e: KeyboardEvent, down: boolean) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    if (down && !e.repeat) start();
    if (!down) stop();
  };
  const tip = `Press and hold to ${label.toLowerCase()} ${what}.${consequence ? ` ${consequence}` : ""}`;
  return (
    <button
      type="button"
      className={`btn sm danger hold ${state} ${nudge ? "nudge" : ""}`}
      style={{ ["--hold-ms" as string]: `${ms}ms` }}
      disabled={disabled}
      title={tip}
      aria-label={`${label} ${what}`}
      aria-description={tip}
      onPointerDown={(e: PointerEvent) => { if (e.button === 0) { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); start(); } }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onKeyDown={(e) => key(e, true)}
      onKeyUp={(e) => key(e, false)}
      onBlur={stop}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className="hold-label">{label}</span>
      <span className="hold-fill" aria-hidden="true">{label}</span>
    </button>
  );
}
