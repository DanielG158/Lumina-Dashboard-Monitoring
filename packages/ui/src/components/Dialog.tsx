import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
/** Open dialogs, oldest first: only the newest one answers Escape. */
const stack: symbol[] = [];

/** Every popup behaves the same: Escape closes it, Tab stays inside it, and focus goes back where it was. */
export function Modal({ label, onClose, children, className = "", role = "dialog" }: { label: string; onClose: () => void; children: ReactNode; className?: string; role?: "dialog" | "alertdialog" }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const me = Symbol(label);
    stack.push(me);
    const before = document.activeElement as HTMLElement | null;
    const box = ref.current!;
    if (!box.contains(document.activeElement)) (box.querySelector<HTMLElement>("[autofocus], input:not([disabled]), select, textarea") ?? box.querySelector<HTMLElement>(FOCUSABLE))?.focus();
    const key = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== me) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close.current(); return; }
      if (e.key !== "Tab") return;
      const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || !box.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !box.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", key, true);
    document.body.classList.add("modal-open");
    return () => {
      document.removeEventListener("keydown", key, true);
      stack.splice(stack.indexOf(me), 1);
      if (!stack.length) document.body.classList.remove("modal-open");
      before?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // It belongs to the window, not to the card it was opened from: inside a page, the bars at the top and bottom would lie over it.
  return createPortal(
    // Closing needs the press to start on the backdrop, so dragging a text selection out of the box does not close it.
    <div className={`overlay ${className}`} onMouseDown={(e) => { if (e.target === e.currentTarget) close.current(); }}>
      <div ref={ref} className="modal-box" role={role} aria-modal="true" aria-label={label}>{children}</div>
    </div>,
    document.body,
  );
}

export interface Question {
  title: string;
  body?: ReactNode;
  /** label of the button that goes ahead */
  confirm: string;
  danger?: boolean;
  /** this exact name has to be typed before the button works */
  typeName?: string;
  /** asks for one value (see askText) */
  field?: { label: string; value?: string; password?: boolean; minLength?: number };
}

let current: (Question & { id: number; done: (ok: boolean, value?: string) => void }) | null = null;
let nextId = 0;
const listeners = new Set<() => void>();
const set = (v: typeof current) => { current = v; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** Asks the person in Lumina's own dialog. Resolves false when they cancel, press Escape or click outside. */
export function ask(q: Question): Promise<boolean> {
  current?.done(false);
  return new Promise((resolve) => set({ ...q, id: ++nextId, done: (ok) => { set(null); resolve(ok); } }));
}

/** Asks for one value in Lumina's own dialog. Resolves null when they cancel; a password is typed unseen. */
export function askText(q: Omit<Question, "typeName" | "field"> & { field: NonNullable<Question["field"]> }): Promise<string | null> {
  current?.done(false);
  return new Promise((resolve) => set({ ...q, id: ++nextId, done: (ok, value) => { set(null); resolve(ok ? value ?? "" : null); } }));
}

function Asked({ q }: { q: NonNullable<typeof current> }) {
  const [typed, setTyped] = useState(q.field?.value ?? "");
  const [show, setShow] = useState(false);
  const f = q.field;
  const matches = f ? typed.trim().length >= (f.minLength ?? 1) && typed !== f.value : !q.typeName || typed.trim().toLowerCase() === q.typeName.trim().toLowerCase();
  const submit = (e: FormEvent) => { e.preventDefault(); if (matches) q.done(true, f ? (f.password ? typed : typed.trim()) : undefined); };
  return (
    <Modal label={q.title} role="alertdialog" className="ask" onClose={() => q.done(false)}>
      <form className="dialog stack" onSubmit={submit}>
        <h2>{q.title}</h2>
        {q.body && <div className="stack" style={{ gap: 8 }}>{q.body}</div>}
        {q.typeName && (
          <label className="stack" style={{ gap: 4 }}>
            <span className="sub">Type <b className="name">{q.typeName}</b> to go ahead</span>
            <input className="field" autoFocus autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Type the name to confirm" />
          </label>
        )}
        {f && (
          <label className="stack" style={{ gap: 4 }}>
            <span className="sub">{f.label}</span>
            <input className="field" autoFocus autoComplete={f.password ? "new-password" : "off"} spellCheck={false} type={f.password && !show ? "password" : "text"} value={typed} onChange={(e) => setTyped(e.target.value)} />
            {f.password && <span className="row" style={{ gap: 6 }}><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} aria-label="Show what is typed" /><span className="sub">Show{f.minLength ? ` · at least ${f.minLength} characters` : ""}</span></span>}
          </label>
        )}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" autoFocus={!q.typeName && !f} onClick={() => q.done(false)}>Cancel</button>
          <button className={`btn ${q.danger ? "danger solid" : "primary"}`} disabled={!matches}>{q.confirm}</button>
        </div>
      </form>
    </Modal>
  );
}

export function DialogHost() {
  const q = useSyncExternalStore(subscribe, () => current);
  return q ? <Asked key={q.id} q={q} /> : null;
}
