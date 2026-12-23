import { useEffect, useState, type FormEvent } from "react";
import qrcode from "qrcode-generator";
import { api, type AlertRules, type AppSettings, type Channel, type ChannelRoute, type ChannelType, type ServerInfo, type UserInfo } from "../api";
import { readJsonFile, waitForServer } from "../components/AuthDialogs";
import { ask, askText } from "../components/Dialog";
import { okToLeave } from "../unsaved";
import { HoldButton } from "../components/HoldButton";
import { PushDevices } from "../components/PushDevices";
import { ReportSettings } from "../components/ReportSettings";
import { useLumina } from "../context";
import { CarePanel, NightlyCopies } from "./CarePanel";

type Section = "general" | "server" | "care" | "notifications" | "users" | "tokens" | "backup" | "account";
const err = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Field({ label, help, children }: { label: string; help?: string; children: React.ReactNode }) {
  return <label className="stack" style={{ gap: 4 }}><span>{label}</span>{children}{help && <span className="hint">{help}</span>}</label>;
}

function General() {
  const { notify, reloadAuth } = useLumina();
  const [s, setS] = useState<AppSettings | null>(null);
  useEffect(() => { api.settings().then(setS).catch((e) => notify(err(e), true)); }, [notify]);
  if (!s) return <div className="empty">Loading…</div>;
  const num = (k: "sessionIdleMinutes" | "alertConfirmPolls" | "metricsRetentionDays" | "forecastWarnDays" | "eventRetentionDays") => (e: React.ChangeEvent<HTMLInputElement>) => setS({ ...s, [k]: Number(e.target.value) });
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api.saveSettings({ sessionIdleMinutes: s!.sessionIdleMinutes, alertConfirmPolls: s!.alertConfirmPolls, metricsRetentionDays: s!.metricsRetentionDays, forecastWarnDays: s!.forecastWarnDays, eventRetentionDays: s!.eventRetentionDays, siteName: s!.siteName ?? "", publicView: s!.publicView });
      notify("Settings saved");
      await reloadAuth();
    } catch (x) { notify(err(x), true); }
  }
  return (
    <form data-unsaved="general settings" className="stack" onSubmit={save} style={{ maxWidth: 560 }}>
      <Field label="Public viewing" help="On: anyone who can reach this page can look at the dashboard without signing in (they can't change anything). Turn off to require a sign-in for everything — recommended if Lumina is reachable from the internet.">
        <label className="row"><input type="checkbox" checked={s.publicView} onChange={(e) => setS({ ...s, publicView: e.target.checked })} /> Let anyone view the dashboard</label>
      </Field>
      <Field label="Sign-in timeout (minutes of inactivity)" help="Operators and admins are signed out after this long without activity.">
        <input className="field" type="number" min={5} max={10080} value={s.sessionIdleMinutes} onChange={num("sessionIdleMinutes")} />
      </Field>
      <Field label="Alert confirmation (polls)" help="A problem must be seen this many times in a row before an alert is raised. Higher means fewer false alarms but slower alerts.">
        <input className="field" type="number" min={1} max={10} value={s.alertConfirmPolls} onChange={num("alertConfirmPolls")} />
      </Field>
      <Field label="Keep history for (days)" help="Minute by minute, for the charts up to 30 days. For longer views one point per day is kept for three years, whatever you choose here.">
        <input className="field" type="number" min={1} max={365} value={s.metricsRetentionDays} onChange={num("metricsRetentionDays")} />
      </Field>
      <Field label="Name shown next to the logo (optional)" help="For example the name of the site this Lumina watches (Office, Home). Leave it empty to show just Lumina.">
        <input className="field" maxLength={40} value={s.siteName ?? ""} placeholder="no name" onChange={(e) => setS({ ...s, siteName: e.target.value })} />
      </Field>
      <Field label="Keep alert history for (days)" help="The Alerts page keeps every alert that long, with search and filters. Alerts that are still active are never removed.">
        <input className="field" type="number" min={7} max={3650} value={s.eventRetentionDays} onChange={num("eventRetentionDays")} />
      </Field>
      <Field label="Warn when a storage volume will be full within (days)" help="Lumina predicts when each volume fills up from its recent history, and raises an alert when that is closer than this.">
        <input className="field" type="number" min={1} max={365} value={s.forecastWarnDays} onChange={num("forecastWarnDays")} />
      </Field>
      <div><button className="btn primary">Save</button></div>
    </form>
  );
}

function Server() {
  const { notify } = useLumina();
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [cfg, setCfg] = useState<ServerInfo["config"] | null>(null);
  const [names, setNames] = useState("");
  const [cert, setCert] = useState("");
  const [key, setKey] = useState("");
  const [next, setNext] = useState<{ url: string } | null>(null);
  const load = () => api.server().then((i) => { setInfo(i); setCfg(i.config); setNames(i.config.names.join(", ")); }).catch((e) => notify(err(e), true));
  useEffect(() => { void load(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!info || !cfg) return <div className="empty">Loading…</div>;
  const locked = (k: string) => info.overridden.includes(k);
  const scheme = info.running.https ? "https" : "http";

  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      const res = await api.saveServer({ ...cfg!, names: names.split(",").map((s) => s.trim()).filter(Boolean) });
      setNext({ url: res.url });
      notify("Saved — restart Lumina to apply");
    } catch (x) { notify(err(x), true); }
  }
  async function upload() {
    try {
      const r = await api.uploadCertificate(cert, key);
      notify(`Certificate saved (valid until ${r.certificate.validTo})`);
      setCert(""); setKey("");
      await load();
      setNext({ url: `https://${location.hostname}${cfg!.port === 443 ? "" : `:${cfg!.port}`}/` });
    } catch (x) { notify(err(x), true); }
  }
  async function restart() {
    if (!(await ask({ title: "Restart Lumina now?", body: <span>Checks pause for a few seconds and the page reconnects by itself.</span>, confirm: "Restart" }))) return;
    try { await api.restart(); notify("Restarting…"); await waitForServer(next?.url); } catch (x) { notify(err(x), true); }
  }

  return (
    <div className="stack" style={{ maxWidth: 680 }}>
      <div className="kv">
        <span className="sub">Version</span><span>{info.version}</span>
        <span className="sub">Listening</span><span>{scheme.toUpperCase()} on port {info.running.port}{info.running.redirectPort ? `, port ${info.running.redirectPort} redirects to HTTPS` : ""}</span>
        <span className="sub">Data folder</span><span><code>{info.dataDir}</code></span>
        {info.certificate && <><span className="sub">Certificate</span><span>{info.running.selfSigned ? "Self-signed" : "Custom"} · valid until {info.certificate.validTo}</span></>}
        {info.restoredFrom && <><span className="sub">Last restore</span><span className="sub">previous data kept in {info.restoredFrom}</span></>}
      </div>
      {info.running.https && info.running.selfSigned && <div className="hint">Browsers warn about self-signed certificates the first time. Choose "Advanced → continue", or upload a certificate your devices already trust.</div>}

      <form data-unsaved="server settings" className="stack" onSubmit={save}>
        <h3 style={{ margin: 0 }}>Network</h3>
        <Field label="HTTPS" help="Automatic creates and renews a self-signed certificate for this machine's names and IPs.">
          <select className="field" disabled={locked("tls")} value={cfg.tls} onChange={(e) => setCfg({ ...cfg, tls: e.target.value as "off" | "auto" | "custom" })}>
            <option value="off">Off (plain HTTP)</option>
            <option value="auto">Automatic (self-signed)</option>
            <option value="custom">My own certificate</option>
          </select>
        </Field>
        <div className="row" style={{ alignItems: "flex-start" }}>
          <Field label="Port" help={cfg.tls === "off" ? "80 or 3000 are typical for HTTP." : "443 is the HTTPS default."}>
            <input className="field" type="number" min={1} max={65535} disabled={locked("port")} value={cfg.port} onChange={(e) => setCfg({ ...cfg, port: Number(e.target.value) })} />
          </Field>
          <Field label="Redirect from HTTP port" help="e.g. 80 → sends http:// visitors to https://. 0 = off.">
            <input className="field" type="number" min={0} max={65535} disabled={locked("httpRedirectPort") || cfg.tls === "off"} value={cfg.httpRedirectPort} onChange={(e) => setCfg({ ...cfg, httpRedirectPort: Number(e.target.value) })} />
          </Field>
        </div>
        {cfg.tls === "auto" && (
          <Field label="Extra names for the certificate" help="Comma-separated hostnames or IPs people use to reach Lumina, e.g. lumina.home.lan">
            <input className="field" disabled={locked("names")} value={names} onChange={(e) => setNames(e.target.value)} />
          </Field>
        )}
        {cfg.tls !== "off" && (
          <label className="row"><input type="checkbox" disabled={locked("hsts")} checked={cfg.hsts} onChange={(e) => setCfg({ ...cfg, hsts: e.target.checked })} /> Send HSTS (only with a certificate browsers trust — it stops them letting you bypass certificate warnings)</label>
        )}
        {info.overridden.length > 0 && <div className="hint">Locked by environment variables on the server: {info.overridden.join(", ")}.</div>}
        <div className="row"><button className="btn primary">Save network settings</button></div>
      </form>

      <div className="stack">
        <h3 style={{ margin: 0 }}>Use my own certificate</h3>
        <div className="hint">Paste the certificate (PEM, include any intermediates) and its unencrypted private key. Saving selects "My own certificate".</div>
        <textarea className="field" rows={5} placeholder="-----BEGIN CERTIFICATE-----" value={cert} onChange={(e) => setCert(e.target.value)} />
        <textarea className="field" rows={4} placeholder="-----BEGIN PRIVATE KEY-----" value={key} onChange={(e) => setKey(e.target.value)} />
        <div><button className="btn" disabled={!cert || !key} onClick={() => void upload()}>Upload certificate</button></div>
      </div>

      {next && (
        <div className="panel">
          <b>Restart needed.</b> After restarting, Lumina will be at <a href={next.url}>{next.url}</a>.
          <div className="row" style={{ marginTop: 8 }}>
            {info.restartSupported ? <button className="btn primary" onClick={() => void restart()}>Restart now</button> : <span className="sub">Lumina can't restart itself here — restart the service from the host (e.g. <code>systemctl restart lumina</code>).</span>}
          </div>
        </div>
      )}
      {!next && info.restartSupported && <div><button className="btn" onClick={() => void restart()}>Restart Lumina</button></div>}
    </div>
  );
}

const ROUTES: [ChannelRoute, string][] = [["normal", "Alerts only"], ["both", "Alerts and escalations"], ["escalation", "Escalations only"]];

/** Quiet hours and escalation: when people are told, and who is told when nobody reacts. */
function AlertRulesForm({ channels }: { channels: Channel[] | null }) {
  const { notify } = useLumina();
  const [r, setR] = useState<AlertRules | null>(null);
  useEffect(() => { api.alertRules().then(setR).catch((e) => notify(err(e), true)); }, [notify]);
  if (!r) return <div className="empty">Loading…</div>;
  const q = r.quietHours, e = r.escalation;
  const setQ = (p: Partial<AlertRules["quietHours"]>) => setR({ ...r, quietHours: { ...q, ...p } });
  const setE = (p: Partial<AlertRules["escalation"]>) => setR({ ...r, escalation: { ...e, ...p } });
  const escalationChannels = (channels ?? []).filter((c) => c.enabled && c.route && c.route !== "normal");
  async function save(ev: FormEvent) {
    ev.preventDefault();
    try {
      const res = await api.saveAlertRules({ quietHours: { ...q, timezone: q.timezone?.trim() || null }, escalation: e });
      setR({ ...r!, quietNow: res.quietNow });
      notify("Alert rules saved");
    } catch (x) { notify(err(x), true); }
  }
  return (
    <form data-unsaved="the alert rules" className="stack" onSubmit={save}>
      <h3 style={{ margin: 0 }}>Quiet hours</h3>
      <label className="row"><input type="checkbox" checked={q.enabled} onChange={(x) => setQ({ enabled: x.target.checked })} /> Hold back messages at night{r.quietNow && q.enabled ? <span className="tag" style={{ marginLeft: 6 }}>quiet now</span> : null}</label>
      {q.enabled && (
        <>
          <div className="row" style={{ alignItems: "flex-start" }}>
            <Field label="From"><input className="field" required pattern="([01]?[0-9]|2[0-3]):[0-5][0-9]" placeholder="22:00" value={q.from} onChange={(x) => setQ({ from: x.target.value })} /></Field>
            <Field label="Until"><input className="field" required pattern="([01]?[0-9]|2[0-3]):[0-5][0-9]" placeholder="07:00" value={q.to} onChange={(x) => setQ({ to: x.target.value })} /></Field>
            <Field label="During quiet hours">
              <select className="field" value={q.letThrough} onChange={(x) => setQ({ letThrough: x.target.value as "critical" | "none" })}>
                <option value="critical">Critical alerts still go out</option>
                <option value="none">Everything waits</option>
              </select>
            </Field>
          </div>
          <Field label="Time zone (optional)" help={`Leave empty to use ${r.siteTimezone ? `the Energy page's time zone (${r.siteTimezone})` : "the server's clock"}. For example Asia/Jakarta.`}>
            <input className="field" maxLength={60} value={q.timezone ?? ""} placeholder={r.siteTimezone ?? "server time"} onChange={(x) => setQ({ timezone: x.target.value })} />
          </Field>
          <div className="hint">Use the 24-hour clock. What is held back is sent as one summary when the quiet hours end: what is still broken, and what came and went in the night.</div>
        </>
      )}

      <h3 style={{ margin: "8px 0 0" }}>Escalation</h3>
      <label className="row"><input type="checkbox" checked={e.enabled} onChange={(x) => setE({ enabled: x.target.checked })} /> When nobody acknowledges a problem in time, tell the escalation channels</label>
      {e.enabled && (
        <>
          <div className="row" style={{ alignItems: "flex-start" }}>
            <Field label="After (minutes)"><input className="field" type="number" min={1} max={1440} required value={e.afterMinutes} onChange={(x) => setE({ afterMinutes: Number(x.target.value) })} /></Field>
            <Field label="For">
              <select className="field" value={e.minSeverity} onChange={(x) => setE({ minSeverity: x.target.value as "warning" | "critical" })}>
                <option value="critical">Critical problems</option>
                <option value="warning">Warnings and critical problems</option>
              </select>
            </Field>
          </div>
          <div className={escalationChannels.length ? "hint" : "hint warn"}>
            {escalationChannels.length
              ? <>Escalations go to: {escalationChannels.map((c) => c.name).join(", ")}. Each problem is escalated once. Acknowledging it on the Alerts page stops that.</>
              : <>No channel gets escalations yet. Edit a channel below and choose "Alerts and escalations" or "Escalations only".</>}
          </div>
        </>
      )}
      <div><button className="btn primary">Save alert rules</button></div>
    </form>
  );
}

function Notifications() {
  const { notify } = useLumina();
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [types, setTypes] = useState<ChannelType[]>([]);
  const [form, setForm] = useState<{ id?: number; type: string; name: string; minSeverity: string; route: ChannelRoute; enabled: boolean; config: Record<string, string>; secretsSet: string[] } | null>(null);
  const load = () => Promise.all([api.channels(), api.channelTypes()]).then(([c, t]) => { setChannels(c); setTypes(t); }).catch((e) => notify(err(e), true));
  useEffect(() => { void load(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const def = types.find((t) => t.id === form?.type);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    const body = { name: form.name, type: form.type, enabled: form.enabled, minSeverity: form.minSeverity, route: form.route, config: form.config };
    try {
      if (form.id) await api.updateChannel(form.id, body); else await api.addChannel(body);
      setForm(null);
      notify("Channel saved");
      await load();
    } catch (x) { notify(err(x), true); }
  }
  async function test(c: Channel) {
    try {
      const r = await api.testChannel(c.id);
      notify(r.ok ? `Test sent to ${c.name}` : `Test failed: ${r.error}`, !r.ok);
      await load();
    } catch (x) { notify(err(x), true); }
  }

  return (
    <div className="stack" style={{ maxWidth: 760 }}>
      <AlertRulesForm channels={channels} />
      <ReportSettings channels={channels} />
      <h3 style={{ margin: "8px 0 0" }}>Channels</h3>
      <div className="hint">When an alert is raised or resolved, Lumina sends a message to every enabled channel whose minimum severity it meets. Channels kept for escalations only get just those. When a channel cannot be reached, its messages wait and are sent as soon as it works again.</div>
      {channels?.length === 0 && <div className="empty">No channels yet.</div>}
      {channels?.map((c) => (
        <div key={c.id} className="subpanel row" style={{ marginTop: 0 }}>
          <span className={`dot ${c.lastError ? "down" : c.enabled ? "up" : "unknown"}`} />
          <div style={{ flex: 1, minWidth: 180 }}>
            <b>{c.name}</b> <span className="tag">{types.find((t) => t.id === c.type)?.name ?? c.type}</span> <span className="tag">{c.minSeverity}+</span>
            {c.route === "both" && <span className="tag">+ escalations</span>}
            {c.route === "escalation" && <span className="tag">escalations only</span>}
            {!c.enabled && <span className="tag">off</span>}
            {c.lastError && <div className="error" style={{ marginTop: 2 }}>Last send failed: {c.lastError}{c.waiting ? `. ${c.waiting === 1 ? "One message waits" : `${c.waiting} messages wait`} and will be sent when it works again.` : ""}</div>}
          </div>
          <div className="row row-actions">
            <button className="btn sm" onClick={() => void test(c)}>Send test</button>
            <button className="btn sm" onClick={() => setForm({ id: c.id, type: c.type, name: c.name, minSeverity: c.minSeverity, route: c.route ?? "normal", enabled: c.enabled, config: { ...c.config }, secretsSet: c.secretsSet })}>Edit</button>
            <HoldButton label="Delete" what={`the notification channel "${c.name}"`} consequence="Alerts are no longer sent through it." onConfirm={async () => { await api.deleteChannel(c.id).catch((x) => notify(err(x), true)); await load(); }} />
          </div>
        </div>
      ))}
      {!form && <div><button className="btn primary" onClick={() => setForm({ type: types[0]?.id ?? "discord", name: "", minSeverity: "warning", route: "normal", enabled: true, config: {}, secretsSet: [] })}>+ Add channel</button></div>}
      {form && def && (
        <form data-unsaved="the notification channel" className="panel stack" onSubmit={save}>
          <h3 style={{ margin: 0 }}>{form.id ? "Edit channel" : "New channel"}</h3>
          <div className="row" style={{ alignItems: "flex-start" }}>
            <Field label="Type"><select className="field" disabled={!!form.id} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value, config: {}, secretsSet: [] })}>{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
            <Field label="Name"><input className="field" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Send"><select className="field" value={form.minSeverity} onChange={(e) => setForm({ ...form, minSeverity: e.target.value })}><option value="info">Everything</option><option value="warning">Warnings and critical</option><option value="critical">Critical only</option></select></Field>
            <Field label="Use for"><select className="field" value={form.route} onChange={(e) => setForm({ ...form, route: e.target.value as ChannelRoute })}>{ROUTES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
          </div>
          {def.fields.map((f) => (
            <Field key={f.key} label={f.label} help={f.help}>
              <input className="field" type={f.type === "password" ? "password" : "text"} autoComplete="off" required={f.required && !form.secretsSet.includes(f.key)}
                placeholder={form.secretsSet.includes(f.key) ? "unchanged — leave blank to keep" : f.placeholder}
                value={form.config[f.key] ?? ""} onChange={(e) => setForm({ ...form, config: { ...form.config, [f.key]: e.target.value } })} />
            </Field>
          ))}
          <label className="row"><input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> Enabled</label>
          <div className="row"><button className="btn primary">Save</button><button type="button" className="btn" onClick={() => setForm(null)}>Cancel</button></div>
        </form>
      )}
    </div>
  );
}

function Tokens() {
  const { notify } = useLumina();
  const [list, setList] = useState<Awaited<ReturnType<typeof api.tokens>> | null>(null);
  const [name, setName] = useState("");
  const [detail, setDetail] = useState(false);
  const [days, setDays] = useState("90");
  const [fresh, setFresh] = useState<{ name: string; token: string } | null>(null);
  const load = () => api.tokens().then(setList).catch((e) => notify(err(e), true));
  useEffect(() => { void load(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function create(e: FormEvent) {
    e.preventDefault();
    try { const t = await api.createToken(name.trim(), detail, days === "never" ? null : Number(days)); setFresh({ name: t.name, token: t.token }); setName(""); setDetail(false); await load(); } catch (x) { notify(err(x), true); }
  }
  return (
    <div className="stack" style={{ maxWidth: 760 }}>
      <div className="hint">An access token lets <b>another Lumina</b> (say, one at a second site) read this dashboard's devices and alerts, even when public viewing is off. It is read-only and, unless it is made with <b>Full detail</b>, sees exactly what an anonymous visitor sees: no logs, serial numbers or addresses, and it cannot change anything. On the other Lumina, add a device of type <b>Another Lumina</b> and paste the token there. Make one token per Lumina so you can revoke them separately.</div>
      {fresh && (
        <div className="panel stack" style={{ borderColor: "var(--accent)" }}>
          <b>Token for "{fresh.name}"</b>
          <code style={{ wordBreak: "break-all", userSelect: "all" }}>{fresh.token}</code>
          <div className="hint">Copy it now. It is shown only once; Lumina keeps only a fingerprint of it.</div>
          <div className="row"><button className="btn sm" onClick={() => { void navigator.clipboard?.writeText(fresh.token).then(() => notify("Copied"), () => notify("Select the token and copy it by hand", true)); }}>Copy</button><button className="btn sm" onClick={() => setFresh(null)}>I have saved it</button></div>
        </div>
      )}
      <div className="table-wrap">
        <table>
          <thead><tr><th>Name</th><th>Created</th><th>Last used</th><th>Expires</th><th className="num">Actions</th></tr></thead>
          <tbody>
            {list?.map((t) => (
              <tr key={t.id}>
                <td>{t.name}{t.detail && <span className="tag" style={{ marginLeft: 6 }} title="Can read everything a signed-in user sees (read-only)">full detail</span>}</td>
                <td className="sub">{new Date(t.createdAt * 1000).toLocaleDateString()}{t.createdBy ? ` · ${t.createdBy}` : ""}</td>
                <td className="sub">{t.lastUsed ? new Date(t.lastUsed * 1000).toLocaleString([], { hourCycle: "h23" }) : "never"}</td>
                <td className="sub" style={{ color: t.expiresAt && t.expiresAt * 1000 < Date.now() ? "var(--bad)" : t.expiresAt && t.expiresAt * 1000 - Date.now() < 14 * 86400_000 ? "var(--warn)" : undefined }}>{t.expiresAt ? (t.expiresAt * 1000 < Date.now() ? "expired " : "") + new Date(t.expiresAt * 1000).toLocaleDateString() : "never"}</td>
                <td><div className="actions"><HoldButton label="Revoke" what={`the token "${t.name}"`} consequence="Whatever uses it stops working immediately." onConfirm={async () => { try { await api.deleteToken(t.id); await load(); } catch (x) { notify(err(x), true); } }} /></div></td>
              </tr>
            ))}
            {list?.length === 0 && <tr><td colSpan={5} className="sub">No tokens yet.</td></tr>}
          </tbody>
        </table>
      </div>
      <form data-unsaved="the new access token" className="panel stack" onSubmit={create}>
        <h3 style={{ margin: 0 }}>New token</h3>
        <div className="row" style={{ alignItems: "flex-end" }}>
          <Field label="Name" help="Who or what will use it, for example Home Lumina."><input className="field" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Expires" help="After this the token stops working and a new one has to be made."><select className="field" value={days} onChange={(e) => setDays(e.target.value)}><option value="30">in 30 days</option><option value="90">in 90 days</option><option value="365">in 1 year</option><option value="never">never</option></select></Field>
          <button className="btn primary">Create</button>
        </div>
        <label className="row" style={{ alignItems: "flex-start", gap: 8 }}>
          <input type="checkbox" checked={detail} onChange={(e) => setDetail(e.target.checked)} />
          <span><b>Full detail</b> — lets the other Lumina show each device here like on this one (drives, guests, logs, addresses, serial numbers). It is still read-only, but it sees what a signed-in user sees, not just what an anonymous visitor sees. Leave it off if a summary is enough.</span>
        </label>
      </form>
    </div>
  );
}

function Users() {
  const { notify, auth } = useLumina();
  const [users, setUsers] = useState<UserInfo[] | null>(null);
  const [form, setForm] = useState({ username: "", password: "", role: "operator" });
  const load = () => api.users().then(setUsers).catch((e) => notify(err(e), true));
  useEffect(() => { void load(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function add(e: FormEvent) {
    e.preventDefault();
    try { await api.addUser(form.username.trim(), form.password, form.role); setForm({ username: "", password: "", role: "operator" }); notify("User added"); await load(); } catch (x) { notify(err(x), true); }
  }
  return (
    <div className="stack" style={{ maxWidth: 760 }}>
      <div className="hint"><b>Operators</b> can start, stop and restart VMs and servers, refresh, and mute alerts. <b>Admins</b> can also add, edit and remove devices, manage users, notifications, settings and backups. Anyone can view the dashboard without an account (unless you turn public viewing off).</div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>User</th><th>Role</th><th>Last sign-in</th><th className="num">Actions</th></tr></thead>
          <tbody>
            {users?.map((u) => (
              <tr key={u.id}>
                <td>{u.username}{u.id === auth?.user?.id && <span className="tag" style={{ marginLeft: 6 }}>you</span>}</td>
                <td>
                  <select className="field" style={{ padding: "3px 6px" }} value={u.role} onChange={async (e) => { try { await api.updateUser(u.id, { role: e.target.value }); await load(); } catch (x) { notify(err(x), true); } }}>
                    <option value="operator">Operator</option><option value="admin">Admin</option>
                  </select>
                </td>
                <td className="sub">{u.lastLogin ? new Date(u.lastLogin * 1000).toLocaleString([], { hourCycle: "h23" }) : "never"}{u.twoFactor && <span className="tag" style={{ marginLeft: 6 }} title="Signs in with an authenticator code as well">2-step</span>}</td>
                <td><div className="actions">
                  <button className="btn sm" onClick={async () => { const p = await askText({ title: `New password for ${u.username}`, body: <span>They are signed out everywhere and use the new one from now on.</span>, confirm: "Set password", field: { label: "New password", password: true, minLength: 8 } }); if (p) { try { await api.updateUser(u.id, { password: p }); notify("Password reset"); } catch (x) { notify(err(x), true); } } }}>Reset password</button>
                  {u.twoFactor && <button className="btn sm" title="For someone who lost their phone and recovery codes: turns the second step off for them and signs them out everywhere" onClick={async () => { if (await ask({ title: `Turn off two-step sign-in for ${u.username}?`, body: <span>They are signed out everywhere and can set it up again.</span>, confirm: "Turn off" })) { try { await api.updateUser(u.id, { resetTwoFactor: true }); await load(); notify("Two-factor sign-in turned off"); } catch (x) { notify(err(x), true); } } }}>Reset 2-step</button>}
                  <button className="btn sm danger" disabled={u.id === auth?.user?.id} onClick={async () => { if (await ask({ title: `Delete the account ${u.username}?`, body: <span>They can no longer sign in. Their entries in the audit log stay.</span>, confirm: "Delete", danger: true, typeName: u.username })) { try { await api.deleteUser(u.id); await load(); } catch (x) { notify(err(x), true); } } }}>Delete</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form data-unsaved="the new user" className="panel stack" onSubmit={add}>
        <h3 style={{ margin: 0 }}>Add user</h3>
        <div className="row" style={{ alignItems: "flex-end" }}>
          <Field label="Username"><input className="field" required value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></Field>
          <Field label="Password"><input className="field" type="password" required minLength={8} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
          <Field label="Role"><select className="field" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="operator">Operator</option><option value="admin">Admin</option></select></Field>
          <button className="btn primary">Add</button>
        </div>
      </form>
    </div>
  );
}

function Backup() {
  const { notify } = useLumina();
  const [pass, setPass] = useState("");
  const [history, setHistory] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [rpass, setRpass] = useState("");
  const [staged, setStaged] = useState(false);
  const [restartable, setRestartable] = useState(false);
  useEffect(() => { api.server().then((s) => setRestartable(s.restartSupported)).catch(() => undefined); }, []);

  async function download() {
    try {
      const blob = await api.backup(pass, history);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `lumina-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      notify("Backup downloaded — keep the passphrase safe, it can't be recovered");
    } catch (x) { notify(err(x), true); }
  }
  async function restore() {
    if (!file || !(await ask({ title: "Replace everything with this backup?", body: <span>All current settings, users and credentials are replaced. The current data is kept in the data folder under backups/ and can be put back by hand.</span>, confirm: "Replace", danger: true }))) return;
    try { await api.restore(await readJsonFile(file), rpass); setStaged(true); notify("Backup accepted — restart Lumina to apply it"); } catch (x) { notify(err(x), true); }
  }

  return (
    <div className="stack" style={{ maxWidth: 640 }}>
      <div className="hint">A backup is one file holding your devices, credentials, users, notification channels and settings, encrypted with a passphrase you choose. To move Lumina to another machine: install it there, open the page, choose “Restore from backup”, and pick this file.</div>
      <NightlyCopies />
      <div className="panel stack">
        <h3 style={{ margin: 0 }}>Download a backup</h3>
        <Field label="Passphrase" help="At least 8 characters. You need it to restore, and it can't be recovered."><input className="field" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} /></Field>
        <label className="row"><input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} /> Include chart history (larger file)</label>
        <div><button className="btn primary" disabled={pass.length < 8} onClick={() => void download()}>Download backup</button></div>
      </div>
      <div className="panel stack">
        <h3 style={{ margin: 0 }}>Restore a backup</h3>
        <input className="field" type="file" accept=".json,application/json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <Field label="Backup passphrase"><input className="field" type="password" autoComplete="off" value={rpass} onChange={(e) => setRpass(e.target.value)} /></Field>
        <div className="row">
          <button className="btn danger" disabled={!file || !rpass} onClick={() => void restore()}>Restore</button>
          {staged && (restartable
            ? <button className="btn primary" onClick={async () => { try { await api.restart(); await waitForServer(); } catch (x) { notify(err(x), true); } }}>Restart now to apply</button>
            : <span className="sub">Restart the service from the host to apply it.</span>)}
        </div>
      </div>
    </div>
  );
}

/** Optional: nobody has to use it. Turn it on with an authenticator app; turn it off again at any time. */
function TwoFactor() {
  const { notify } = useLumina();
  const [state, setState] = useState<{ enabled: boolean; recoveryLeft: number } | null>(null);
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => api.twoFactor().then(setState).catch((x) => notify(err(x), true));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try { await fn(); } catch (x) { notify(err(x), true); } finally { setBusy(false); }
  }
  if (!state) return null;
  const qr = setup ? (() => { const q = qrcode(0, "M"); q.addData(setup.uri); q.make(); return q.createDataURL(5, 8); })() : null;

  if (codes) {
    return (
      <div className="stack">
        <h3 style={{ margin: 0 }}>Recovery codes</h3>
        <div className="hint">Write these down or save them somewhere safe. Each works once, instead of an app code, if you lose your phone. <b>They are not shown again.</b></div>
        <pre style={{ margin: 0, padding: 10, columns: 2, background: "var(--bg-2, rgba(128,128,128,.12))", borderRadius: 6 }}>{codes.join("\n")}</pre>
        <div className="row">
          <button className="btn" onClick={() => void navigator.clipboard?.writeText(codes.join("\n")).then(() => notify("Copied"))}>Copy</button>
          <button className="btn primary" onClick={() => { setCodes(null); void load(); }}>I have saved them</button>
        </div>
      </div>
    );
  }
  if (setup) {
    return (
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api.twoFactorEnable(code.trim()); setSetup(null); setCode(""); setPassword(""); setCodes(r.recoveryCodes); }); }}>
        <h3 style={{ margin: 0 }}>Set up two-factor sign-in</h3>
        <div className="hint">1. In an authenticator app (Google Authenticator, Microsoft Authenticator, Aegis, 1Password, …) add an account by scanning this picture, or type the key.</div>
        {qr && <img src={qr} alt="QR code for your authenticator app" width={180} height={180} style={{ background: "#fff", borderRadius: 6 }} />}
        <code style={{ wordBreak: "break-all" }}>{setup.secret.match(/.{1,4}/g)?.join(" ")}</code>
        <Field label="2. Type the 6-digit code the app shows now"><input className="field" inputMode="numeric" autoComplete="one-time-code" autoFocus value={code} onChange={(e) => setCode(e.target.value)} /></Field>
        <div className="row"><button className="btn primary" disabled={busy || code.trim().length < 6}>Turn on</button><button type="button" className="btn" onClick={() => { setSetup(null); setCode(""); }}>Cancel</button></div>
      </form>
    );
  }
  if (!state.enabled) {
    return (
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(async () => setSetup(await api.twoFactorSetup(password))); }}>
        <h3 style={{ margin: 0 }}>Two-factor sign-in <span className="tag">off</span></h3>
        <div className="hint">Optional. When on, signing in also needs a 6-digit code from an app on your phone, so a stolen password is not enough. Other accounts are not affected.</div>
        <Field label="Your password"><input className="field" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <div><button className="btn" disabled={busy || !password}>Set up…</button></div>
      </form>
    );
  }
  return (
    <form className="stack" onSubmit={(e) => e.preventDefault()}>
      <h3 style={{ margin: 0 }}>Two-factor sign-in <span className="tag">on</span></h3>
      <div className="hint">{state.recoveryLeft} recovery code{state.recoveryLeft === 1 ? "" : "s"} left. To change anything here, enter your password and a current app code (or a recovery code).</div>
      <Field label="Your password"><input className="field" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      <Field label="Code"><input className="field" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} /></Field>
      <div className="row">
        <button className="btn" disabled={busy || !password || !code.trim()} onClick={() => void run(async () => { const r = await api.twoFactorRecovery(password, code.trim()); setCodes(r.recoveryCodes); setPassword(""); setCode(""); })}>New recovery codes</button>
        <button className="btn danger" disabled={busy || !password || !code.trim()} onClick={() => void run(async () => { await api.twoFactorDisable(password, code.trim()); setPassword(""); setCode(""); notify("Two-factor sign-in turned off"); await load(); })}>Turn off</button>
      </div>
    </form>
  );
}

function Account() {
  const { auth, notify, reloadAuth } = useLumina();
  if (!auth?.user) return <div className="hint">Open access is on, so there is no account to manage. Create an admin account under <b>Users</b> — that turns open access off and asks for a sign-in from then on.</div>;
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  async function change(e: FormEvent) {
    e.preventDefault();
    try { await api.changePassword(cur, next); setCur(""); setNext(""); notify("Password changed"); } catch (x) { notify(err(x), true); }
  }
  return (
    <div className="stack" style={{ maxWidth: 420 }}>
      <div>Signed in as <b>{auth?.user?.username}</b> <span className="tag">{auth?.user?.role}</span></div>
      <form data-unsaved="your password" className="stack" onSubmit={change}>
        <h3 style={{ margin: 0 }}>Change password</h3>
        <Field label="Current password"><input className="field" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
        <Field label="New password (at least 8 characters)"><input className="field" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        <div><button className="btn primary" disabled={!cur || next.length < 8}>Change password</button></div>
      </form>
      <TwoFactor />
      <div><button className="btn" onClick={async () => { await api.logout().catch(() => undefined); await reloadAuth(); }}>Sign out</button></div>
    </div>
  );
}

export function SettingsPage() {
  const L = useLumina();
  const sections: [Section, string][] = L.can.admin
    ? [["general", "General"], ["server", "Server & HTTPS"], ["care", "Lumina itself"], ["notifications", "Notifications"], ["users", "Users"], ["tokens", "Access tokens"], ["backup", "Backup & restore"], ["account", "My account"]]
    : [["notifications", "Notifications"], ["account", "My account"]];
  const fromUrl = () => sections.find(([id]) => id === location.hash.split("/")[2])?.[0] ?? sections[0][0];
  const [section, setSectionState] = useState<Section>(fromUrl);
  // the open part is kept in the address, so a reload (or a link) comes back to it
  const setSection = (id: Section) => { setSectionState(id); history.replaceState(null, "", `#/settings/${id}`); };
  useEffect(() => { const on = () => setSectionState(fromUrl()); window.addEventListener("hashchange", on); return () => window.removeEventListener("hashchange", on); });
  return (
    <div className="stack">
      <div className="page-title"><h1>Settings</h1></div>
      <div className="seg" style={{ alignSelf: "start", flexWrap: "wrap", maxWidth: "100%" }}>
        {sections.map(([id, label]) => <button key={id} className={id === section ? "on" : ""} onClick={() => { if (id !== section) void okToLeave().then((ok) => { if (ok) setSection(id); }); }}>{label}</button>)}
      </div>
      <section className="panel">
        {section === "general" && <General />}
        {section === "server" && <Server />}
        {section === "care" && <CarePanel />}
        {section === "notifications" && <div className="stack" style={{ maxWidth: 760, gap: 28 }}><PushDevices />{L.can.admin && <Notifications />}</div>}
        {section === "users" && <Users />}
        {section === "tokens" && <Tokens />}
        {section === "backup" && <Backup />}
        {section === "account" && <Account />}
      </section>
    </div>
  );
}
