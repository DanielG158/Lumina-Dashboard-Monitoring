import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ask, Modal } from "../components/Dialog";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { AddInstance } from "../components/AddInstance";
import { CardShell, setAllCards, slug, type CardProps } from "../components/CardShell";
import { CloudflareCard } from "../components/CloudflareCard";
import { IloCard } from "../components/IloCard";
import { KumaCard } from "../components/KumaCard";
import { ProxmoxCard } from "../components/ProxmoxCard";
import { NetCheckCard } from "../components/NetCheckCard";
import { TplinkRouterCard } from "../components/TplinkRouterCard";
import { IloSnmpCard } from "../components/IloSnmpCard";
import { OmadaCard } from "../components/OmadaCard";
import { SnmpCard } from "../components/SnmpCard";
import { RemoteCard } from "../components/RemoteCard";
import { CARDS } from "../components/cards";
import { UpsCard } from "../components/UpsCard";
import { standingOf } from "../attention";
import { useLumina } from "../context";
import { ExpandSearch } from "../components/ExpandSearch";
import { Ghost, SkelCards, lastDeviceCount, useHandoff } from "../components/Skeleton";

Object.assign(CARDS, {
  proxmox: ProxmoxCard,
  apcupsd: UpsCard,
  ilo4: IloCard,
  "ilo-snmp": IloSnmpCard,
  cloudflare: CloudflareCard,
  "uptime-kuma": KumaCard,
  lumina: RemoteCard,
  netcheck: NetCheckCard,
  snmp: SnmpCard,
  omada: OmadaCard,
  "tplink-router": TplinkRouterCard,
});

interface Props {
  adding: boolean;
  editing: string | null;
  onClose: () => void;
  onDone: (msg: string) => void;
}

export function InstancesPage({ adding, editing, onClose, onDone }: Props) {
  // Anything typed into the popup is not thrown away by a stray Escape or click outside.
  const touched = useRef(false);
  useEffect(() => { touched.current = false; }, [adding, editing]);
  const close = () => {
    if (!touched.current) return onClose();
    void ask({ title: "Close without saving?", body: <span>What you typed has not been saved.</span>, confirm: "Discard", danger: true }).then((ok) => { if (ok) onClose(); });
  };
  // arriving from the Overview with a device (and maybe one row of it) to look at
  useEffect(() => {
    let timer: number | undefined;
    const find = () => {
      const [, id, row] = location.hash.replace(/^#\/?/, "").split("/").map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
      if (!id) return;
      let tries = 0;
      const look = () => {
        const card = document.getElementById(`inst-${slug(id)}`);
        const line = row ? card?.querySelector<HTMLElement>(`tr[data-row="${CSS.escape(row)}"]`) : null;
        if ((!card || (row && !line)) && ++tries < 20) { timer = window.setTimeout(look, 200); return; }
        const target = line ?? card;
        target?.scrollIntoView({ block: line ? "center" : "start" });
        target?.classList.add("flash");
        window.setTimeout(() => target?.classList.remove("flash"), 3000);
      };
      look();
    };
    find();
    window.addEventListener("hashchange", find);
    return () => { window.clearTimeout(timer); window.removeEventListener("hashchange", find); };
  }, []);
  const L = useLumina();
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("all");
  const [problems, setProblems] = useState(false);
  const modName = (id: string) => L.modules.find((m) => m.id === id)?.name ?? id;
  const kinds = [...new Set(L.instances.map((i) => i.moduleId))];
  const sick = (i: (typeof L.instances)[number]) => i.enabled && (i.status !== "connected" || L.alertsFor(i.instanceId).some((a) => standingOf(a) === "problem"));
  const shown = L.instances.filter((i) =>
    (kind === "all" || i.moduleId === kind) &&
    (!problems || sick(i)) &&
    (!q.trim() || `${i.instanceId} ${modName(i.moduleId)}`.toLowerCase().includes(q.trim().toLowerCase())));
  const filtering = q.trim() !== "" || kind !== "all" || problems;
  const phase = useHandoff(L.loaded.instances !== "loading");
  const skeleton = <SkelCards n={Math.min(lastDeviceCount(), 6)} className="inst-grid" />;
  return (
    <div>
      <div className="page-title">
        <h1>Devices</h1>
        <span className="grow" />
        {L.instances.length >= 4 && <ExpandSearch className="from-right" placeholder="Find a device…" label="Find a device" value={q} onChange={setQ} />}
        {L.can.admin && !adding && !editing && <button className="btn primary" onClick={L.startAdding}>+ Add device</button>}
      </div>

      {(adding || editing) && L.can.admin && (
        // A popup over the page: the list behind keeps its scroll position, so editing a card at the bottom does not throw you to the top.
        <Modal label={editing ? `Edit ${editing}` : "Add device"} onClose={close}>
          <div className="modal-sheet" onInput={(e) => { if (!(e.target as HTMLElement).closest("[data-nodirty]")) touched.current = true; }}>
            <AddInstance key={editing ?? "new"} modules={L.modules} editing={editing ?? undefined} onClose={close} onDone={onDone} />
          </div>
        </Modal>
      )}

      {phase === "wait" && lastDeviceCount(0) >= 4 && <div className="filterbar skel-chips" aria-hidden="true">{[38, 92, 104, 96, 118, 132].map((w, i) => <span key={i} className="skel-bar" style={{ width: w, "--i": i } as CSSProperties} />)}</div>}
      {phase === "wait" && skeleton}
      {phase !== "wait" && L.instances.length === 0 && !adding && (
        <div className="panel empty">
          No devices yet.{" "}
          {L.can.admin ? <>Click <b>Add device</b> to connect Proxmox, a UPS, iLO, Cloudflare or Uptime Kuma.</> : "An admin can add them after signing in."}
        </div>
      )}

      {L.instances.length >= 4 && (
        <div className="filterbar" role="search">
          <div className="chips">
            <button className={`chip ${kind === "all" ? "on" : ""}`} onClick={() => setKind("all")}>All {L.instances.length}</button>
            <button className={`chip ${problems ? "on" : ""}`} onClick={() => setProblems(!problems)}>Needs attention {L.instances.filter(sick).length}</button>
            {kinds.length > 1 && kinds.map((k) => (
              <button key={k} className={`chip ${kind === k ? "on" : ""}`} onClick={() => setKind(kind === k ? "all" : k)}>{modName(k)} {L.instances.filter((i) => i.moduleId === k).length}</button>
            ))}
          </div>
          <span className="grow" />
          <button className="btn sm all-cards" onClick={() => setAllCards(false)}>Collapse all</button>
          <button className="btn sm all-cards" onClick={() => setAllCards(true)}>Expand all</button>
        </div>
      )}
      {filtering && <div className="sub" style={{ margin: "0 0 8px" }}>Showing {shown.length} of {L.instances.length}. Moving a card up or down moves it in the full list.{" "}<button className="btn sm" onClick={() => { setQ(""); setKind("all"); setProblems(false); }}>Show everything</button></div>}
      {filtering && shown.length === 0 && <div className="panel empty">Nothing matches.</div>}

      {/* closed devices sit side by side as tiles on a wide screen; an open one takes the whole row */}
      <div className={phase === "in" ? "inst-grid handoff-in" : "inst-grid"}>
      {phase === "in" && <Ghost>{skeleton}</Ghost>}
      {shown.map((i) => {
        const Card = CARDS[i.moduleId];
        return (
          <ErrorBoundary key={i.instanceId} what={i.instanceId}>
            {Card ? (
              <Card instance={i} />
            ) : (
              <CardShell instance={i} tag={i.moduleId}>
                <pre style={{ fontSize: 12, overflow: "auto" }}>{JSON.stringify(i.data, null, 2)}</pre>
              </CardShell>
            )}
          </ErrorBoundary>
        );
      })}
      </div>
    </div>
  );
}
