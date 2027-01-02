import { Modal } from "./Dialog";

const DOCS = "https://github.com/DanielG158/Lumina-Dashboard-Monitoring/blob/main/docs/DOCUMENTATION.md";

const PAGES: Record<string, [string, string[]]> = {
  overview: ["Overview", [
    "The banner names what is wrong. Red means a device cannot be reached or there is a critical alert; amber means a warning, or a device that missed a check and is being asked again.",
    "What is new leads. After three days a problem stays listed in one line, but no longer sets the headline or a colour, so the next one is seen. A power cut goes before everything else.",
    "Numbers from a device that cannot be reached are left out of the totals and marked “last seen”.",
    "Click a guest, monitor, device or alert to open it. Paused devices are not counted. TV mode shows the same in large text, for a screen on the wall.",
  ]],
  instances: ["Devices", [
    "Each card is one thing Lumina watches. Open a card for the details.",
    "Pause stops checking a device and takes it out of the health status. Protect switches off every stop, restart and delete action for it.",
    "A VM can have a time limit: open it on its Proxmox card. When its time is over it is suspended with everything in it kept, and after a grace period Lumina asks whether to delete it. When it wakes up, its clock is set right.",
  ]],
  alerts: ["Alerts", [
    "Acknowledge says you know about a problem: daily reminders skip it and it stays listed.",
    "Get them on your phone: Settings, Notifications has one button for this phone or browser, and channels such as email or Telegram.",
    "Mute stops raising a problem at all, for the time you choose. Tick several rows to handle them together.",
    "Held back means the device sits behind another one that is down (see Depends on when editing a device). Nobody is told unless it is still broken once that one is back.",
  ]],
  summary: ["Summary", ["First the period in plain words: what is still open, what came up and was fixed, electricity, backups and room on the disks. The same text can be sent every week or month (Settings, Notifications).", "For every reading of every device (each temperature sensor, fan, power supply, voltage, link and response time): its lowest and highest with the time, and its average, for today, yesterday, 7 or 30 days, or any day. Also how many problems each device raised and how many checks failed."]],
  energy: ["Energy", ["Usage is measured from the UPS or the server's power readings. Prices and settings (admins) sets the tariff and calibrates against your meter."]],
  network: ["Network", ["Checks ping, ports, DNS, web pages and internet speed. SNMP devices add traffic per link."]],
  maintenance: ["Maintenance", ["Worth doing lists things that are not wrong now but will cost something one day, with the reason and what to do. Hide what does not apply; only signed-in people see it.", "While maintenance is on, alerts are recorded but nobody is notified. Scheduled actions run a snapshot, backup or power action at a set time.", "Time limits for VMs suspend a server when its project is over. Its owner and the admins are reminded by mail before, more time wakes it up, and nothing is deleted unless an admin types its name."]],
  settings: ["Settings", ["Accounts, notifications (with quiet hours, escalation and the report), HTTPS, access tokens and backups. Lumina itself shows how Lumina is doing, and can call a service that notices when it is off. Two-step sign-in is optional and is switched on under My account."]],
  audit: ["Audit log", ["Who did what, and from which address."]],
};

export function HelpDialog({ page, onClose }: { page: string; onClose: () => void }) {
  const [title, lines] = PAGES[page] ?? PAGES.overview;
  return (
    <Modal label={`Help: ${title}`} onClose={onClose}>
      <div className="dialog stack">
        <h2>{title}</h2>
        {lines.map((l) => <div key={l}>{l}</div>)}
        <div className="sub">Keys: Ctrl K (⌘K) finds anything · 1–8 switch pages · / searches this page · T TV mode · ? this help · Esc closes.</div>
        <div className="sub">Lumina version {__LUMINA_VERSION__}</div>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <a href={DOCS} target="_blank" rel="noopener noreferrer">Full documentation</a>
          <button className="btn primary" autoFocus onClick={onClose}>Close</button>
        </div>
      </div>
    </Modal>
  );
}
