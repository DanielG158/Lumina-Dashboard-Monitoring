import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type PushDevice } from "../api";
import { useLumina } from "../context";
import { canInstall, deviceName, hurdle, install, installed, onInstallChange, thisDevice, turnOff, turnOn, type Hurdle } from "../device";
import { ago } from "../summaries";
import { HoldButton } from "./HoldButton";

const err = (e: unknown) => (e instanceof Error ? e.message : String(e));
const WEIGHTS: [string, string][] = [["info", "Everything"], ["warning", "Warnings and critical"], ["critical", "Critical only"]];

const WHY: Record<Exclude<Hurdle, "ready">, { title: string; text: string }> = {
  insecure: { title: "Not possible at this address", text: "Browsers allow notifications only over HTTPS. Open Lumina at its https:// address with a certificate this device trusts." },
  certificate: { title: "This browser does not trust Lumina's certificate", text: "Clicking past the warning is enough to see the page, but not for notifications. Open Lumina at an address with a trusted certificate, for example your own domain through a tunnel or a reverse proxy, or install Lumina's certificate on this device." },
  iphone: { title: "Add Lumina to the home screen first", text: "On an iPhone or iPad, tap Share and then Add to Home Screen. Open Lumina from there and come back to this page: only then can it show notifications." },
  blocked: { title: "This browser blocks notifications from Lumina", text: "Allow them again in the browser's site settings (the icon left of the address), then reload this page." },
  unsupported: { title: "This browser cannot do it", text: "It has no support for notifications from websites. Current versions of Chrome, Edge, Firefox and Safari do." },
};

/** Notifications straight to this phone or browser, and the list of those that have them. */
export function PushDevices() {
  const { notify, auth, can } = useLumina();
  const [state, setState] = useState<{ publicKey: string; devices: PushDevice[] } | null>(null);
  const [me, setMe] = useState<string | null>(null);
  const [way, setWay] = useState<Hurdle | null>(null);
  const [name, setName] = useState(deviceName());
  const [min, setMin] = useState("warning");
  const [busy, setBusy] = useState(false);
  const [, redraw] = useState(0);
  const load = useCallback(async () => {
    try { const [s, h, d] = await Promise.all([api.pushDevices(), hurdle(), thisDevice().catch(() => null)]); setState(s); setWay(h); setMe(d); }
    catch (e) { notify(err(e), true); }
  }, [notify]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => onInstallChange(() => redraw((n) => n + 1)), []);
  if (!state || !way) return <div className="empty">Loading…</div>;
  const here = state.devices.find((d) => d.hash === me);
  const others = state.devices.filter((d) => d !== here);

  async function on(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try { await turnOn(state!.publicKey, name.trim(), min); notify("Notifications are on for this browser"); }
    catch (x) { notify(err(x), true); }
    setBusy(false);
    await load();
  }
  async function test(d: PushDevice) {
    try { const r = await api.testPushDevice(d.id); notify(r.ok ? `Test sent to ${d.name}` : `Test failed: ${r.error}`, !r.ok); } catch (x) { notify(err(x), true); }
    await load();
  }
  const change = async (d: PushDevice, s: string) => { try { await api.updatePushDevice(d.id, s); } catch (x) { notify(err(x), true); } await load(); };
  const remove = async (d: PushDevice) => { try { await api.deletePushDevice(d.id); if (d === here) await turnOff(); } catch (x) { notify(err(x), true); } await load(); };

  const row = (d: PushDevice) => (
    <div key={d.id} className="subpanel row" style={{ marginTop: 0 }}>
      <span className={`dot ${d.lastError ? "down" : "up"}`} />
      <div style={{ flex: 1, minWidth: 180 }}>
        <b>{d.name}</b>{d === here && <span className="tag" style={{ marginLeft: 6 }}>this browser</span>}
        <div className="sub">{[can.admin && state.devices.some((x) => x.username !== auth?.user?.username) ? d.username : "", d.lastOk ? `last message ${ago(d.lastOk * 1000)}` : "no message yet"].filter(Boolean).join(" · ")}</div>
        {d.lastError && <div className="error" style={{ marginTop: 2 }}>Last message failed: {d.lastError}{d.waiting ? `. ${d.waiting === 1 ? "One message waits" : `${d.waiting} messages wait`} and will be sent when it works again.` : ""}</div>}
      </div>
      <div className="row row-actions">
        <select className="field" aria-label={`What ${d.name} gets`} value={d.minSeverity} onChange={(e) => void change(d, e.target.value)}>{WEIGHTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <button type="button" className="btn sm" onClick={() => void test(d)}>Send test</button>
        {d === here ? <button type="button" className="btn sm" onClick={() => void remove(d)}>Turn off</button>
          : <HoldButton label="Remove" what={`"${d.name}" from the devices that get notifications`} consequence="It gets no more messages from Lumina until they are turned on there again." onConfirm={() => void remove(d)} />}
      </div>
    </div>
  );

  return (
    <div className="stack">
      <h3 style={{ margin: 0 }}>On this phone or browser</h3>
      <div className="hint">Lumina can send alerts straight to this device, also when the page is closed. No other app or account is needed. The text is encrypted for this one browser, so the push service of Google, Apple, Mozilla or Microsoft that passes it on cannot read it.</div>
      {here ? row(here) : !auth?.user ? <div className="empty">Create an account first. Notifications belong to one.</div> : way !== "ready" ? (
        <div className="subpanel" style={{ marginTop: 0 }}><b>{WHY[way].title}</b><div className="hint" style={{ marginTop: 4 }}>{WHY[way].text}</div></div>
      ) : (
        <form className="row" style={{ alignItems: "flex-end" }} onSubmit={on}>
          <label className="stack" style={{ gap: 4 }}><span>Name of this device</span><input className="field" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="stack" style={{ gap: 4 }}><span>Send</span><select className="field" value={min} onChange={(e) => setMin(e.target.value)}>{WEIGHTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <button className="btn primary" disabled={busy}>{busy ? "One moment…" : "Turn on notifications here"}</button>
        </form>
      )}
      {here && <div className="hint">They keep coming when you are signed out. Turn them off here before you give this device to someone else.</div>}
      {canInstall() && !installed() && (
        <div className="subpanel row" style={{ marginTop: 0 }}>
          <div style={{ flex: 1, minWidth: 200 }}><b>Use Lumina as an app</b><div className="sub">Its own icon and window, without the browser's bars.</div></div>
          <button type="button" className="btn sm" onClick={() => void install().then((ok) => { if (ok) notify("Lumina is now among your apps"); })}>Install</button>
        </div>
      )}
      {others.length > 0 && <><h4 style={{ margin: "6px 0 0" }}>Other devices</h4>{others.map(row)}</>}
    </div>
  );
}
