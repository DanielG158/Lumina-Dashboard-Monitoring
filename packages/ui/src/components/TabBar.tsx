import { useState } from "react";
import { Modal } from "./Dialog";
import { Icon } from "./Icons";

interface Props {
  tabs: [string, string][];
  current: string;
  icons: Record<string, string>;
  /** problems nobody has reacted to, and whether one of them is critical */
  alerts: number;
  critical: boolean;
  onGo: (id: string) => void;
  onHelp: () => void;
}
/** the pages people open on a phone; everything else is behind "More" */
const FIRST = ["overview", "instances", "alerts", "summary"];

/** On a phone the pages are at the bottom, where the thumb is, and the top of the screen is left to the page itself. */
export function TabBar({ tabs, current, icons, alerts, critical, onGo, onHelp }: Props) {
  const [open, setOpen] = useState(false);
  const main = tabs.filter(([id]) => FIRST.includes(id)), rest = tabs.filter(([id]) => !FIRST.includes(id));
  const inRest = rest.find(([id]) => id === current);
  const pick = (id: string) => { setOpen(false); onGo(id); };
  return (
    <>
      <nav className="tabbar" aria-label="Pages">
        {main.map(([id, label]) => (
          <button key={id} className={id === current ? "on" : ""} aria-current={id === current ? "page" : undefined} onClick={() => pick(id)}>
            <Icon name={icons[id] ?? "default"} size={21} /><span>{label}</span>
            {id === "alerts" && alerts > 0 && <b className={critical ? "badge" : "badge warn"}>{alerts}</b>}
          </button>
        ))}
        <button className={inRest ? "on" : ""} aria-label={inRest ? `More pages, now ${inRest[1]}` : "More pages"} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
          <Icon name={inRest ? icons[inRest[0]] ?? "default" : "more"} size={21} /><span>{inRest ? inRest[1] : "More"}</span>
        </button>
      </nav>
      {open && (
        <Modal label="More pages" className="more-over" onClose={() => setOpen(false)}>
          <div className="more-sheet">
            {rest.map(([id, label]) => <button key={id} className={id === current ? "on" : ""} onClick={() => pick(id)}><Icon name={icons[id] ?? "default"} size={20} />{label}</button>)}
            <button onClick={() => { setOpen(false); onHelp(); }}><Icon name="help" size={20} />Help</button>
          </div>
        </Modal>
      )}
    </>
  );
}
