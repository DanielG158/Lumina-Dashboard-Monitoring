import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { api } from "../api";
import { useLumina } from "../context";
import { buildIndex, find, type Found } from "../finder";
import { getSpeedUnit, setSpeedUnit } from "../format";
import { THEMES, getTheme, setTheme } from "../theme";
import { Modal } from "./Dialog";
import { Icon } from "./Icons";

const RECENT = "lumina:finder";
const recent = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENT) ?? "[]") as string[]; } catch { return []; } };
const remember = (id: string) => { try { localStorage.setItem(RECENT, JSON.stringify([id, ...recent().filter((x) => x !== id)].slice(0, 6))); } catch { /* not remembered */ } };

/** One box that finds any device, guest, disk, monitor, page or action by name. */
export function Finder({ onClose, onTv, onHelp }: { onClose: () => void; onTv: () => void; onHelp: () => void }) {
  const L = useLumina();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  const items = useMemo(() => {
    const start = (instanceId: string, g: { node: string; type: string; vmid: number; name: string }) => {
      void api.action(instanceId, "start", { node: g.node, type: g.type, vmid: g.vmid }).then(() => { L.notify(`start sent to ${g.name}`); L.show(instanceId, String(g.vmid)); }).catch((e) => L.notify(e instanceof Error ? e.message : String(e), true));
    };
    const more: Found[] = [
      { id: "do:tv", label: "TV mode", words: "wall display full screen kiosk", kind: "Action", icon: "screen", run: onTv },
      { id: "do:help", label: "Help", words: "keys shortcuts what is this", kind: "Action", icon: "list", run: onHelp },
      { id: "do:unit", label: `Show speeds in ${getSpeedUnit() === "bits" ? "MB/s" : "Mbit/s"}`, words: "units megabytes megabits", kind: "Action", icon: "netcheck", run: () => setSpeedUnit(getSpeedUnit() === "bits" ? "bytes" : "bits") },
      ...THEMES.filter((t) => t.id !== getTheme()).map((t): Found => ({ id: `do:theme:${t.id}`, label: t.name, words: `theme colours colors dark light ${t.id}`, kind: "Theme", icon: "dash", run: () => setTheme(t.id) })),
      ...(L.auth?.user ? [] : [{ id: "do:signin", label: "Sign in", words: "login log in account", kind: "Action", icon: "gear", run: () => L.requireLogin() }]),
    ];
    return [...buildIndex(L, { start }), ...more];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [L.instances, L.alerts.active, L.auth, L.modules]);

  const shown = useMemo(() => {
    if (q.trim()) return find(q, items);
    // nothing typed yet: where you went last, what is wrong, and the pages
    const last = recent().map((id) => items.find((x) => x.id === id)).filter((x): x is Found => !!x);
    const seen = new Set(last.map((x) => x.id));
    return [...last, ...items.filter((x) => x.kind === "Problem" && !seen.has(x.id)).slice(0, 5), ...items.filter((x) => x.kind === "Page" && !seen.has(x.id))];
  }, [q, items]);
  const pick = Math.min(at, Math.max(0, shown.length - 1));
  useEffect(() => { list.current?.querySelector(`[data-n="${pick}"]`)?.scrollIntoView({ block: "nearest" }); }, [pick, q]);

  const go = (f: Found | undefined) => { if (!f) return; remember(f.id); onClose(); f.run(); };
  const keys = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
    if (step) { e.preventDefault(); setAt(Math.min(shown.length - 1, Math.max(0, pick + step))); }
    else if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); go(shown[pick]); }
  };
  return (
    <Modal label="Find anything" className="finder-over" onClose={onClose}>
      <div className="finder">
        <input autoFocus type="text" role="combobox" aria-expanded="true" aria-controls="finder-list" aria-activedescendant={shown.length ? `finder-${pick}` : undefined} aria-label="Find a device, guest, page or action"
          placeholder="Find a device, VM, disk, page or action" autoComplete="off" autoCorrect="off" spellCheck={false} value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }} onKeyDown={keys} />
        <div id="finder-list" ref={list} className="finder-list" role="listbox" aria-label="Results">
          {shown.map((f, n) => (
            <div key={f.id} id={`finder-${n}`} data-n={n} role="option" aria-selected={n === pick} className={n === pick ? "finder-row on" : "finder-row"} onMouseMove={() => { if (n !== pick) setAt(n); }} onClick={() => go(f)}>
              <span className="mark">{f.dot ? <span className={`dot ${f.dot}`} /> : <Icon name={f.icon ?? "default"} size={16} />}</span>
              <span className="l">{f.label}{f.sub && <span className="sub">{f.sub}</span>}</span>
              <span className="kind">{f.kind}</span>
            </div>
          ))}
          {q.trim() && shown.length === 0 && <div className="empty">Nothing here is called “{q.trim()}”.</div>}
        </div>
        <div className="finder-foot sub"><span><kbd>↑</kbd><kbd>↓</kbd> choose</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div>
      </div>
    </Modal>
  );
}
