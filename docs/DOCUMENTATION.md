# Lumina documentation

Lumina is a homelab dashboard: one screen that shows whether everything is up, with alerts, history charts and a few safe controls.
This document describes what has been built, how it works, how to run and troubleshoot it, and what is still missing.
The original plan is in [design.md](design.md); the security review is in [security-assessment.md](security-assessment.md).

Contents: [1 Status](#1-status-against-the-original-plan) · [2 Architecture](#2-architecture) · [3 Modules](#3-modules) · [4 Alerts and notifications](#4-alerts-and-notifications) · [4b Maintenance, schedules, backups, forecast](#4b-maintenance-scheduled-actions-backup-age-and-storage-forecast) · [4c Energy and cost](#4c-energy-and-cost) · [4e Network](#4e-network-monitoring) · [5 History](#5-history-charts) · [6 Access and security](#6-access-and-security-model) · [7 Using the UI](#7-using-the-web-ui) · [8 Install and operate](#8-install-and-operate) · [9 Configuration](#9-configuration-reference) · [10 API](#10-api-reference) · [11 Troubleshooting](#11-troubleshooting) · [12 Testing](#12-what-was-tested) · [13 Not done](#13-not-done-yet)

---

## 1. Status against the original plan

| Area | Plan | Built |
|---|---|---|
| Proxmox | VM/CT status, CPU/RAM/storage, multi-node, start/stop/reboot | Done, plus node details, storage, disks (SMART health), network, backup jobs, tasks, cluster log, HA, pools, and per-guest **Snapshot** and **Back up now** buttons |
| UPS | apcupsd, NUT, manual | apcupsd done (read-only). NUT and manual are not built, so UPS self-test and calibration are not possible |
| iLO 4 | Power, fans, temperatures, fan control | Done via the Redfish API (no Python bridge needed): power, temperatures, fans, PSUs, RAID drives, CPUs, DIMMs, NICs, firmware, logs. Added power on/off/reset buttons. Fan control is not possible (iLO 4 has no supported API) |
| Uptime Kuma | Monitor status and response time | Done through Kuma's `/metrics` endpoint with an API key |
| Cloudflare | Tunnel status, add/remove/edit hostnames | Done: tunnels, hostname and certificate checks, DNS records, traffic, dynamic DNS, Access logins (section 4h). Only the tunnel part has run against a real account |
| SSH/RDP broker (JumpServer/Guacamole) | Planned | Not started |
| Notifications | Email, FCM/APNs push, Telegram/Discord/Slack | Email (SMTP), Discord, Slack, Telegram, ntfy and generic webhook, and Web Push straight to phones and browsers (which reaches Android through FCM and iPhones through APNs without an app of our own) |
| Authentication | LDAP, email, local, rate limiting, timeout | Local accounts with roles, lockout, idle timeout. No LDAP |
| Theming | 4 themes, accent, wallpaper, community themes | 4 themes and accent colour. No wallpaper or theme import |
| Security | Encrypted credentials, audit log, rate limits | All done (see section 6) |
| Observability | Health endpoint, per-module errors, status indicator | Done |
| Mobile app | React Native | Not started; the web UI is responsive instead |
| Deployment | LXC, Docker, installer, setup wizard, auto-update | Installer, systemd service, first-run wizard and Docker files done. No auto-update (re-run the installer) |

Added beyond the plan: a wall-display Overview with auto-fit text and TV mode, alert engine with history, metric history charts, per-instance refresh rate, pause/resume, three access levels with public viewing, HTTPS management in the UI, certificate pinning, passphrase-protected backup and restore, a one-time setup code, and redaction of sensitive details for anonymous viewers.

## 2. Architecture

```
Browser (React UI) ── HTTPS + WebSocket ──▶ Lumina core (Node.js, Fastify, Socket.io, SQLite)
                                                │
                       module registry ─────────┼──▶ Proxmox  (REST API :8006)
                       one poll loop per        ├──▶ iLO 4    (Redfish HTTPS)
                       instance                 ├──▶ apcupsd  (NIS TCP :3551)
                                                ├──▶ Uptime Kuma (/metrics)
                                                └──▶ Cloudflare (REST API)
```

**Flow.** Each configured instance of a module is polled on its own timer. Every poll returns data, the module's current alert conditions
and a few numbers for charts. The core stores the numbers, runs the alert engine, and pushes the update to every open browser over a
WebSocket. Signed-in browsers get full data; anonymous viewers get a redacted copy.

**Repository layout** (pnpm monorepo, TypeScript throughout)

| Path | Purpose |
|---|---|
| `packages/sdk` | The contract every module implements (`defineModule`), plus an HTTP helper with certificate pinning |
| `packages/core` | The server: `index.ts` (routes, hooks), `registry.ts` (poll loops), `alerts.ts`, `notify.ts`, `metrics.ts`, `auth.ts`, `db.ts` (SQLite), `crypto.ts`, `redact.ts`, `config.ts`, `tls.ts`, `backup.ts`, `setup-code.ts` |
| `packages/modules/*` | `proxmox`, `apcupsd`, `ilo4`, `cloudflare`, `uptime-kuma` |
| `packages/ui` | The React web UI (Vite). `pages/` (Overview, Instances, Alerts, Settings, Audit) and `components/` |
| `install.sh` | Installer and upgrader for Debian/Ubuntu |
| `scripts/` | `deploy-local.sh` (developer deploy), `reset-password.mjs` |
| `Dockerfile`, `docker-compose.yml` | Container deployment (not tested here) |

**Writing a module.** Export `defineModule({ id, name, fields, configSchema, pollIntervalMs, create })`. `create()` returns `poll()`,
`status()`, `actions[]` and optionally `alerts(data)` and `metrics(data)`. `fields` describes the add/edit form, so the UI builds it
automatically. An action can set `minRole: "admin"`. `alerts()` may return `{ conditions, unknown }` to say which alert keys it cannot
judge yet (for example data still loading), so those are left alone instead of being resolved.

## 3. Modules

Refresh rates: default and the lowest an admin may choose. Each instance can override its rate (Devices, Edit).

| Module | Default / minimum | Needs |
|---|---|---|
| Proxmox VE | 10 s / 5 s | Host URL, API token ID and secret, optional certificate fingerprint |
| apcupsd | 10 s / 2 s | Host and port 3551; `NETSERVER on` and a suitable `NISIP` in `apcupsd.conf` |
| HP iLO 4 | 15 s / 10 s | iLO URL, username, password (firmware 2.30 or newer for Redfish) |
| Uptime Kuma | 15 s / 5 s | URL and an API key (Settings, API Keys) |
| Cloudflare | 30 s / 10 s | API token (Account, Cloudflare Tunnel, Edit; more permissions for the optional parts, see 4h), account ID, optional zone ID |

**Proxmox.** Reads nodes, guests, storage, disks with SMART health, network, backup jobs, recent tasks, cluster log, HA and pools; each
endpoint is read separately so a missing permission only hides that section. Actions: start, stop, reboot, **snapshot** and **back up now** for each VM and container (not templates). Snapshot asks for an optional name (otherwise `lumina-<date>-<time>`) and description; for VMs the running memory is not included. Back up now asks for a backup-capable storage (shown with its usage and free space, with a warning at 90% full) and a mode: snapshot (no downtime, the default), suspend or stop. Backups use zstd compression. Progress and results appear under Recent tasks, and a failed backup raises an alert. Proxmox's own error text is shown when something is refused (for example a duplicate snapshot name). The token needs a
role on `/` for the user and, if privilege separation is on, for the token too. A VM can also be given a time limit, see [Time limits for VMs](#time-limits-for-vms).

**iLO 4.** The iLO web server drops overlapping connections, so all requests go through one queue with retries. Slow data (drives,
CPUs, DIMMs, NICs, firmware, logs) loads in the background and is cached, so the live poll stays quick. Actions: Power on, Shut down
(a power-button press, so the OS shuts itself down), Hard reset, Force off. Each action checks the current power state first, and
commands are never retried.

**apcupsd.** Speaks the NIS protocol directly. Reports status, battery, load, runtime, voltages and last self-test result.

**Uptime Kuma.** Parses the Prometheus metrics (status, response time, certificate days). For a push monitor the "response time" is the number its script sends (`ping=`). While such a monitor is down, Kuma puts entries of its own without a number between the reports of the script, so the module keeps the last report: a script that says there is a problem and a script that went silent are two different alerts. The message of a push is not in the metrics, and Kuma leaves it out of status pages.

**Cloudflare.** Lists tunnels and their public hostnames; admins can add, edit and remove hostnames (and the matching DNS record when a zone ID is set). See section 4h for hostname checks, DNS records, traffic, dynamic DNS and Access logins.

### Alert conditions and chart metrics per module

| Module | Alerts | Chart metrics |
|---|---|---|
| Proxmox | node offline, node memory over 95%, quorum lost, storage over 90% / 97% or unavailable, the root disk of a host over 90% / 97%, a disk inside a VM (read by the guest agent) or a container over 90% / 97%, disk SMART failing, a disk that is wearing out (10 or more bad, waiting or unreadable sectors; fewer is a note) or getting worse, SSD worn out, a guest that stops by itself (a note when Proxmox's task list says who stopped it), the clock of a VM that woke up and could not be set or seen, backup failed or warned in the last day | CPU, memory and root disk per node, running/total guests, storage use |
| iLO | server health not OK, powered off, CPU/memory health, temperature at 90% / 100% of its limit, fan or PSU fault, RAID controller or drive fault or over 55 degrees, a RAID volume that is degraded, failed or rebuilding, DIMM fault, iLO self-test failed, warning/critical hardware log entries in the last 3 days | power draw, hottest and inlet temperature, average fan speed, hottest drive |
| apcupsd | communication lost, on battery (a note at first, critical after a minute), battery low, replace battery, load 85% or more, self-test failed | load, battery, runtime, input voltage, estimated watts |
| Uptime Kuma | monitor down (for a push monitor: its script reports a problem, or stopped reporting), certificate expiring or expired | monitors up/down, average and per-monitor response time, numbers sent by push monitors |
| Cloudflare | tunnel down, degraded or reconnecting again and again; a hostname not resolving, answering with HTTP 5xx or not answering (asked with HEAD, and again with GET when a server does not take that); a certificate expiring (14 and 3 days); dynamic DNS failing; 10 or more refused Access logins in an hour | healthy/total tunnels, connections per tunnel, hostnames up, days until the soonest certificate expires, refused Access logins |

Every instance also gets an **unreachable** alert after 3 failed polls in a row that together span at least 60 seconds (`LUMINA_DOWN_AFTER_SECONDS` changes that). Until then the device is shown as "retrying". A stop you trigger from Lumina is not "unexpected".

**Guests that are off.** Lumina remembers since when each guest is off, also across its own restarts. A guest that stops by itself is a warning for up to a week. One that somebody stopped (Proxmox's task list has a stop or shutdown task for it) is a note for a day, with who did it for signed-in users. After that it is simply off, and the alert ends without a "fixed" message. A guest that is switched off for its own backup is not reported, and neither is a VM that somebody paused. When a host starts, its guests get ten minutes to come back; the ones that do not are then named ("did not start again"), with a word when they are not set to start with the server. The Overview names only guests that stopped in the last two days; the others are one line ("19 are off, as usual").

## 4. Alerts and notifications

- An alert is raised when a condition is seen on **2 polls in a row** (adjustable, Settings, General) that together span at least 20 seconds, and resolved when it has gone for 2 polls and 30 seconds. The seconds matter for devices that are asked every few seconds; `LUMINA_CONFIRM_SECONDS` and `LUMINA_CLEAR_SECONDS` change them.
- **Comes and goes.** The 4th time the same alert is raised within an hour, or the 6th within a day, the message says so, and the alert then stays open until it has been away for a while: 15 minutes, 90 minutes from the 6th time a day, 3 hours from the 12th. While it is away it is marked "quiet since …" and does not set the headline. The history keeps the time it really ended.
- **Told once.** Conditions can be marked as the same finding (`same` in the SDK). The iLO's and Proxmox's view of one disk share its world-wide name or serial number; the iLO's is raised because it knows the bay, unless Proxmox's is more serious. A summary whose cause is already listed is left out (`covered`), and an open alert that turns out to be one is closed without a "fixed" message. A website that both Cloudflare and Uptime Kuma watch is one alert, and so is a pool and the folder on it. When the one that raised an alert stops, or cannot see it for a moment after a restart, the other does not announce it again. Another Lumina is told about these too, so it does not call them fixed either.
- **Habit.** `GET /api/alerts` gives each active alert `habit`: how often it was raised in the last 30 days and how long it usually lasted. Messages mention it from the third time on. `GET /api/alerts/noisy` lists the alerts that come up most often.
- **Problems, known problems and notes.** The headline, the badge on *Alerts*, the browser tab and the colour of a tile follow only critical and warning alerts that nobody has acknowledged and that are there right now. Acknowledged ones are listed as *Known*, info alerts as *Notes*.
- **New things lead.** After three days a problem no longer sets the headline or a colour: it stays listed in one line with how long it has been open, and the sign in front of the headline keeps the colour and shape of the worst of them. So a wall that has been red for weeks does not hide the next problem. With nothing new the headline says "2 problems still open". A power cut goes before everything else, with the minutes left on the battery.
- **It is fixed.** The message goes to every channel that heard the worst of it: a channel for critical problems only is also told about the end of one that had become milder first.
- Alerts that were active survive a restart without re-notifying. Disabling or removing an instance closes its alerts quietly.
- **Gets worse.** When an alert people were told about becomes more serious for as many polls as a new alert needs, the open entry is closed and raised again at the new level: a new message ("It was a warning before."), a new line in the history, and no acknowledgement. Going up and down around the line is not announced again within an hour.
- Several alerts from one poll go out as one message, and when they end one after the other, their "fixed" is one message too: the first waits up to two minutes for the others. **Mute** (operator or admin) stops raising and notifying a given alert; unmute in the Alerts tab.
- Active alerts show on the instance card (worst first), the Overview ("Needs attention"), the Alerts tab (with history) and in the browser tab title, e.g. `(2) Lumina`.

Notification channels (Settings, Notifications, admin only): **Email (SMTP)**, **Discord**, **Slack**, **Telegram**, **ntfy** (push to the ntfy phone app,
iOS and Android), and a **generic webhook** (JSON). Each channel has a minimum severity (everything, warnings and up, critical only),
a "Send test" button, and shows its last error. Webhook URLs and tokens are stored encrypted and never sent back to the browser.

**Phones and browsers (Web Push).** Settings, Notifications, *On this phone or browser*, for every account. The browser signs up with its own push service and gives Lumina an address and two keys; Lumina encrypts each message for that browser (RFC 8291) and signs the request with a key of its own (RFC 8292, made on first use). Address, keys and signing key are stored encrypted. Messages go only to the known push services (Google, Mozilla, Apple, Microsoft); `LUMINA_PUSH_HOSTS` adds host names, separated by commas, for a browser with another one. Lumina needs to reach these services over HTTPS (port 443), the phone does not need to reach Lumina to get a message. Up to four problems that come up together are one notification each, more are one list. A "fixed" message takes the place of the problem it belongs to and makes no sound; a new problem never takes the place of another one. *I know* on a notification works without a sign-in on that phone: the notification carries a code that is good for that one alert and that one device, for as long as the device is signed up. A browser that has signed off is removed by itself; removing an account removes its devices. Notifications keep coming when the session has ended.

What a browser asks for: HTTPS with a certificate it trusts (clicking past a warning is not enough), and on iPhone and iPad (iOS 16.4 or later) Lumina opened from the home screen. The page says which of these is missing.

**The app.** `manifest.webmanifest`, the icons (`scripts/make-icons.mjs` draws them from the mark) and `sw.js`, a service worker that shows notifications and a plain page when Lumina cannot be reached. It keeps no app files and no data, so an update is seen at once.

**Messages that cannot be delivered.** No connection, no answer, HTTP 429 or 5xx, or a mail server that says "later": the message is kept in the table `outbox` and tried again after 30 s, 1, 2, 5 and then every 10 minutes (`LUMINA_RETRY_SECONDS` is the first wait), for at most three days. A new message for the same place is sent together with the waiting ones at once. One waiting message goes out as it was, with a line that it is late; several become one summary with the state of each problem at that moment. During quiet hours the usual rule applies. Escalations and reminders about something that is fixed by then are dropped.

A place that refuses (wrong address, wrong password, a webhook that was deleted) keeps its messages too, and is asked again every six hours, or at once after *Send test* or a change. Lumina then raises an alert of its own, *Messages to … do not arrive*: at once and critical for a refusal, after an hour as a warning when a place cannot be reached. It goes to the other channels and phones and is on the Overview. Only a message that is refused for what is in it (HTTP 400, 413 or 422) is dropped, so it does not block the ones after it.

**Drives and RAID on iLO 4.** Redfish gives each drive's model, size, temperature and a health word, and only says "Warning" for a volume that is rebuilding. Every two minutes Lumina also reads the iLO's own web page data (`/json/health_drives` and `/json/health_phy_drives`) with one login session that is reused and closed when the instance stops. From it come: each drive's state (OK, Rebuilding, Failed, Predicted to fail), what it is used as (a named RAID volume, Unassigned, Spare), the drives of each volume, the drive a rebuild is writing onto, and drives Redfish did not list. Alerts name the bay, model, size and serial, the volume a failed drive belongs to and what to do; a drive being rebuilt onto is not reported as broken; a drive that appears while Lumina is running is marked "new" for a day (an info alert). If the pages cannot be read (iLO 5, or the web login is refused) the Redfish view is shown as before and the pages are not tried again for an hour. The web data has no rebuild percentage; the **iLO (SNMP)** module shows one ("recovering, 37% done") when SNMP is enabled on the iLO.

**Safety around stopping things.** Lumina never stops, restarts or powers off anything by itself; only a signed-in operator or admin pressing a button, a schedule an admin created, or the time limit an admin gave a VM, can. (A VM that was just woken may be paused for a fraction of a second to set its clock.) It never deletes a guest unless an admin types its name. Three guards sit on top of that:
- *Type the name.* Stop and reboot of a guest, and shutdown, hard reset and force-off of a server, ask you to type the machine's name first.
- *Protect.* An admin can press **Protect** on any card. Every action marked dangerous (stop, reboot, shutdown, hard reset, force-off, suspending or deleting a VM whose time is over, deleting Cloudflare records) is then refused for that instance: the buttons disappear, the API answers 403, and a schedule fails with the reason. It follows a rename and is written to the audit log.
- *No late runs.* A scheduled stop, reboot or shutdown that is more than 2 minutes late is skipped (see Scheduled actions).

**One alert when the network goes.** When at least three devices and at least half of all enabled ones stop answering at the same time, Lumina raises a single critical alert ("N of M devices stopped answering at once") on the pseudo-instance "Lumina" and raises no further per-device "unreachable" alerts until it is over; devices that are still down afterwards are then reported by name. The one or two devices that failed before the pattern was clear keep their own alert.

**Proxmox under load.** Requests to Proxmox wait up to 15 seconds and the first request of each poll is tried twice, so a host that answers slowly while it stops or starts a guest is not shown as unreachable.

**Access token expiry.** A new access token expires after 30 days, 90 days (default), a year, or never. An expired token is refused with a message saying so; tokens created before this existed never expire.

**What anonymous viewers see of alerts.** With public viewing on (or a normal access token), alerts are listed with their title, device and age, and with their details only for alerts whose details are plain figures, dates and names that a visitor sees anyway (how full, how hot, how old). Everything else, such as error texts, failed checks and monitors, a linked Lumina's alerts and any kind of alert that is added later, has no detail for visitors, because it can name internal addresses; alert keys built from serial numbers are replaced by a short fingerprint, the mute list is empty, and the history search looks at titles only. Signed-in users and full-detail tokens see everything.

**Mutes are per device.** Muting an alert on the Alerts page silences that alert on that device only, follows a rename and is removed with the device. Mutes made before this existed still apply to every device and are shown as "on every device".

**Planned downtime.** Shutting down or resetting a server from its card, or by a schedule, opens a maintenance window for that server only (30 minutes, can be ended early), so a failure elsewhere is still reported.

**Reminder time zone.** The daily email reminder time is read in the channel's own time zone if one is entered, otherwise in the time zone chosen on the Energy page, otherwise in the server's.

**Staying up.** A malformed cookie or Origin header is treated as "not signed in". An unexpected error in one request is logged and Lumina carries on; five within a minute make it exit so the service manager restarts it. Live connections whose sign-in has ended (sign-out, expiry, password change, deleted account) are closed within a minute.

**ZFS pools (Proxmox).** For every online node Lumina reads the pools from Proxmox (`/nodes/<node>/disks/zfs` and each pool's detail, refreshed every minute), the same information as `zpool status`. The Proxmox card gets a "ZFS pools" section: health, how full the pool is and how fragmented, the last scrub, a progress bar with percentage and time left while a scrub or resilver runs, what ZFS says is wrong and what to do, and the device tree (mirrors, raidz groups, cache, spares) with each disk's state and its read, write and checksum error counts. Alerts: FAULTED, UNAVAIL, SUSPENDED or REMOVED is critical; DEGRADED is critical, or a warning with the progress in the title while it is resilvering; an ONLINE pool with disk errors is a warning; data errors are critical. A waiting spare and a cache device are not problems. It needs no setup: the token's existing audit permission is enough, a host without ZFS just has no section, and if a node cannot be asked for a moment its ZFS alerts are left as they are. Anonymous viewers see the layout and the progress but not the disk ids (they contain serial numbers).

**Email.** Fields: SMTP server, port, security (`starttls` default, `tls` or `none`), optional username and password, from address, one or more
recipients, the daily reminder time, an optional link to Lumina and whether to check the server certificate. A new problem is mailed as soon as
it is confirmed (after the usual number of polls); a message groups the problems of one device. A problem that is still there at least 20 hours
later is mailed again once a day at the reminder time, as one email listing everything still not fixed with how long each has lasted, and
nothing is sent on days when nothing is outstanding. When a problem is fixed a "Fixed" email says how long it took. The reminder day is stored,
so a restart never repeats the email. The minimum severity of the channel decides what is mailed (choose *Critical only* to hear only about
failed parts). Problems inside a maintenance window are left out of the reminder. The SMTP password is stored encrypted.

**Acknowledge.** On the Alerts page an operator or admin can pick *Acknowledge…* on an active problem (for 4 hours, 24 hours, 7 days, or until it is fixed). It
means "I know, I'm on it": the problem moves to *Known*, it no longer sets the headline, the badge or the colour of its tile, and the daily reminder emails
skip it until the time is up. A linked Lumina sees that it is acknowledged and stays calm about it as well. The alert is still raised on other channels as before, and when it is fixed the "Fixed" message is still sent. *Undo acknowledge* brings
the reminders back. An acknowledgement ends by itself when the problem is fixed. Anonymous viewers see that an alert is acknowledged but not by whom.

## 4b. Maintenance, scheduled actions, backup age and storage forecast

**Maintenance windows** (Maintenance tab). While a window covers an instance (or everything), its alerts are still recorded and shown, marked "in maintenance", but **nobody is notified**. When a window ends, anything still wrong is reported a few minutes later ("still active after maintenance"), also a device that is still off, so nothing is lost; a problem that comes and goes entirely inside a window sends nothing. Operators can start a window now (15 min to a custom length) and end it early. Admins can schedule one-off or repeating (daily or weekly) windows. Ending a repeating window early skips only that occurrence. Repeating windows repeat every 24 hours or 7 days from their first start, so a daylight-saving change would shift them by an hour. Shutting down, or hard-resetting, a server from its iLO card opens a 30-minute window for that device by itself.

**Scheduled actions** (Maintenance tab, admins). Run an action at a time or on a repeat: snapshot, backup, start, stop or reboot a VM or container, or iLO power on or a graceful shutdown. Hard resets cannot be scheduled. Each run is recorded (result, or Proxmox's reason for failing), written to the audit log as "scheduler", and a failure sends a notification. A harmless run (snapshot, backup, start, power on) that is more than 30 minutes late (1 hour for one-offs), for example because Lumina was restarting, is skipped, not made up later. An action that stops or restarts something (stop, reboot, shutdown) gets only 2 minutes: if Lumina was restarting at that moment it is skipped, written to the audit log as "scheduled-action-skipped" and a warning is sent, so a shutdown can never happen unexpectedly after a restart or an update. Every scheduled stop, reboot or shutdown also sends a warning notification as it starts.

### Time limits for VMs

For servers that are only needed for a while, such as the development server of a project (admins; in a VM's details on its Proxmox card, or under *Time limits for VMs* on the Maintenance tab).

1. **Its time.** So many days, months or years, or *permanent* (never suspended, which is how every VM starts). Reminders come 14, 3 and 1 days before the end, at 09:00: a note on the Alerts page that is also sent to every channel and phone that takes warnings, and a mail to the VM's owner and the admins (see *Mails* below). When nobody would get them, the dialog says so. The project and the owner's address are optional; visitors see neither. When you open the dialog again, the time stays as it is unless you choose another.
2. **Suspended.** At 20:00 on its last day (in the time zone chosen on the Energy page, otherwise the server's) the VM is suspended to disk, which Proxmox calls *Hibernate*: its memory is written to a storage and it is switched off. When it is started again, in Lumina or in Proxmox, it carries on where it was. Several VMs on one evening are done one after the other.
3. **Grace period.** 30 days unless you choose another. On the morning after it ends Lumina asks: *Keep* (it stays suspended and nobody is asked again), *Give it more time*, or *Delete…*. Until somebody answers, nothing happens.
4. **Deleted.** Only by an admin who types the VM's name, only after its time and its grace period are over, and only while it is off. Its disks, snapshots and saved memory go, and Proxmox takes it out of backup jobs. Backup files stay, and so do disks that Proxmox no longer lists for it.

*Give it more time* wakes a sleeping VM. *Suspend now* ends its time early.

**Its clock.** Suspending writes the memory of a VM to disk, clock and all, so it wakes up with the date and time it was suspended at. A time service in it may notice, but some never correct so much: chrony, the way most systems set it up, only does so right after it was started. So its clock is set when it wakes up, unless you untick *Set its clock right when it wakes up* (for a VM that is meant to have another date). This also happens when somebody starts the VM in Proxmox, or when it comes up with its server; Lumina usually notices within a minute.

- It takes the QEMU guest agent: installed in the VM (`apt install qemu-guest-agent`, `dnf install qemu-guest-agent`, or the virtio-win disc on Windows) and switched on in Proxmox (the VM, *Options*, *QEMU Guest Agent*; then shut the VM down and start it once).
- **Proxmox 9.3 and newer** (its package `qemu-server` from 9.2.19 on) sets the clock itself while Lumina wakes the VM. When somebody else woke it, Lumina pauses it and lets it go on at once with the right time. That took 0.3 seconds when it was tried, and needs no further right. Proxmox can also do it without Lumina: tick *Synchronize guest clock after resume, snapshot, rollback or migration* in the same *QEMU Guest Agent* option.
- **On older versions** Lumina sets it with one command in the VM (`date`, or `Set-Date` on Windows), through the guest agent. Its token needs one more right for that, see below.
- On Red Hat, Rocky and Alma Linux the guest agent takes no commands. Proxmox 9.3 can still set the clock there; for older versions let the time service do it: change the line `makestep` in `/etc/chrony.conf` to `makestep 1 -1` and run `systemctl restart chronyd`.
- What came of it is shown in the VM's details for a day, and each time Lumina set a clock is in the audit log. When it could not be set, an alert says how far it is behind and why. Lumina looks again every ten minutes, and the alert ends once the clock is right. When nobody can see the clock, because there is no guest agent or no right to ask it, a note asks you to check it.

**Mails.** With the address of its owner (up to five) next to the time limit, the owner gets a mail when the limit is set or changed, 14, 3 and 1 days before the end, when the VM is suspended, when it was started again without more time, three days before the grace period ends, when it may be deleted, and when it was kept or deleted. The admins get a copy of all of these except what an admin has just done. For a VM without an owner they get the reminders themselves, and they alone are told when a VM could not be suspended. Answers go to the admins, so an owner only has to answer to ask for more time.

The mails go out through an e-mail channel (Settings, Notifications), whatever its lowest severity is, and also during quiet hours. The admins are the people that channel writes to, unless others are entered under the list on the Maintenance page; *Send an example* there shows them what an owner gets. Somebody who would get the same alert by mail gets one mail about it, not two. A mail the mail server does not take waits for up to three days, and is thrown away when it is no longer true. When it refuses an owner's address, an alert says so. Each mail is in the audit log.

**When it is started again without more time**, it gets seven days, people are told, and then it is suspended again. When it only came up because its server was restarted (*Start at boot*), it goes back to sleep the same evening, and the grace period goes on as before.

**When it cannot be suspended**, it keeps running and an alert says why. It is never switched off instead. While a backup of it runs, or during a maintenance window, Lumina tries again every ten minutes until midnight and then on the next evening; what Proxmox refused is tried again on the next evening. A failed attempt can leave the VM locked in Proxmox; then the alert gives the command that unlocks it (`qm unlock <number>`). If Lumina was not running when the time ended, the VM gets one more day, with a warning, so nothing happens that nobody expected.

**What cannot have a time limit:** VMs with a passed-through PCI card or a shared folder (virtiofs), with encrypted memory (SEV, TDX) or under high availability, because Proxmox cannot suspend them; containers, because Proxmox calls suspending those experimental; and the VM that Lumina itself runs in, because nothing would be left to wake it up.

**Room.** Proxmox sets aside twice the VM's memory and 500 MB, on the storage named in the VM's settings (*VM State storage*), else on a shared storage that holds one of its disks, else on a local one. With less room than that Lumina does not try: a storage that runs full stops every other VM on it.

**Good to know.** Proxmox does not back up, snapshot or move a suspended VM. A backup job that includes one ends with an error for it; Lumina raises no alert when that is the only reason. Wake it up before you move it to another server. When a VM has slept for months, its network connections are gone and its clock jumps forward; most programs cope, some clusters and licences do not.

**What Lumina's token needs.** View-only is not enough. The dialog shows what is missing and the commands for the Proxmox server, for this VM only or for every VM, with or without deleting and setting the clock:

| For | Privileges | On |
|---|---|---|
| Suspending and waking | `VM.PowerMgmt`, `VM.Config.Disk` | `/vms/<number>` or `/vms` |
| Its memory | `Datastore.AllocateSpace` | `/storage/<name>` or `/storage` |
| Deleting, optional | `VM.Allocate` | `/vms/<number>` or `/vms` |
| Setting its clock, optional, only before Proxmox 9.3 | `VM.Monitor`, from Proxmox 9.0 on `VM.GuestAgent.Unrestricted` | `/vms/<number>` or `/vms` |

**Think twice about the last one.** With it, whoever has Lumina's token can run any command in those VMs through their guest agent. Lumina only sets the clock with it. Without it everything else works, and you are asked to check the clock when a VM wakes up.

The commands add a role of their own (`LuminaTimeLimit`, with `Delete` and `Clock` at the end for the optional rights; a few characters are added when the token may do other things there already). In Proxmox a role on a deeper path takes the place of what comes from above, so the role also holds what the token may do there already: nothing is lost. A token never has more rights than its user, so the user gets the role too when it lacks them. `VM.PowerMgmt` also allows starting and stopping. To take it back: `pveum acl delete /vms/104 --roles LuminaTimeLimit --tokens 'user@pam!name' --users 'user@pam'`, and the same for the storage.

A VM is recognised by its hardware ID (SMBIOS UUID). When its number is given to another VM, that one is left alone: the limit is dropped and people are told. The same happens an hour after a VM disappeared from Proxmox. Every step is in the audit log; those Lumina does by itself are under *time limit*, and the clocks it set under *Lumina*.

**Backup age.** The Proxmox card has a "Last backup" column read from your backup storages (cached 10 minutes). The Overview shows a "Backups fresh" tile. Two settings per Proxmox instance: the age that counts as stale (default 8 days, 0 turns it off) and guest IDs that need no backups. A warning is raised for a guest whose newest backup is older than the limit, or that is in a backup job but has no backup file. Guests not in any job are shown as "not in a job" and do not raise alerts. Admins can switch the whole check off or on with the button above the guest list (it sets the age to 0 or back to 8); the open stale/missing-backup alerts of that server are closed without a "fixed" message for each, and failed backup jobs are still reported.

**Storage forecast.** From each volume's history (last 14 days, hourly averages) Lumina fits a straight line and estimates when it will be full. It is shown on the Overview ("full in ~N days") and in the Proxmox storage table, and raises a warning when it is within 14 days (adjustable in Settings, General), critical within 3. The growth must also show in the last three days, so one large copy is not taken for a trend. It needs about two days of history, and it says "no clear trend" when usage goes up and down (a weekly backup volume that fills and is pruned fits a line poorly).

**Worth doing** (Maintenance tab, signed-in users). A list worked out from what Lumina reads anyway; nothing is changed on any device. Checked are: guests that have run for three days or more and do not start at boot (left out: guests under HA), backups that are only on storage of the same server, more memory promised to running guests than the server has, guests with four or more cores that never used a third of them in 14 days or more (only on a host whose running guests have more cores together than it has threads), updates and a pending restart of the host, snapshots older than 30 days, VMs without the guest agent, disks that are not attached, guests that are off for 90 days, a Proxmox token that may change permissions, a UPS battery of four years or older or less than 6 minutes of runtime, IPMI, the SNMP name "public" and a missing time server on an iLO, and for Lumina itself: no channel and no phone, no sign of life, no downloaded backup for half a year, certificates that are neither checked nor pinned, and alerts that came up twenty times in a month. A guest's settings are read once an hour with `GET .../config`, which `PVEAuditor` allows. *Not for me* hides a suggestion, the × one line of it; *Show everything again* brings all back.

**Report.** `GET /api/report?from=&to=` puts a period into words: problems still open and the ones somebody acknowledged but nobody fixed (when the period runs until today; for a period in the past, what was not fixed by the end of it), what came up and was fixed with the time it lasted (one alert that came several times is one line), devices and network checks that were out of reach, electricity against the same time before, age of backups, volumes that are filling up, air intake temperatures, and the first suggestions. It is on top of the Summary page; visitors get it without the suggestions. It can be sent every week (the seven days before) or on the first of the month (the month before) at a time in the site's time zone. A report that cannot be delivered waits in the outbox like any message; when Lumina was off at that time it is sent later the same day.

## 4c. Energy and cost

The Energy tab turns the power readings Lumina already records into kWh and money.

**Sources.** The UPS reports its load as a percentage; Lumina multiplies it by the rated power to get watts. It covers everything plugged into the UPS, but it is an estimate (typically ±10%) and leaves out the UPS's own losses. The iLO reads the server's power supplies directly (accurate to a few percent) but covers only the server. "Automatic" prefers the UPS; you can pick either. When both exist, the page shows how much of the total is the server and how much is everything else on the UPS.

**Accuracy.** Readings are taken every few seconds, averaged per minute and kept as 30-minute averages for years (long after the minute-by-minute history is purged). That is accurate for energy. The largest error is missing data (Lumina or the device offline), so the page shows how much was actually measured. Gaps shorter than a limit (48 hours by default) are estimated from the typical power for that hour of day and labelled as estimated; you can turn that off. Two adjustments fix the rest: a **calibration factor** and **extra watts** for equipment Lumina cannot see. The **Calibrate against your meter** helper compares Lumina's measurement over a few days with two readings of your electricity meter and suggests the factor.

**Prices** (Energy, Prices and settings, admins). Everything is adjustable and nothing is hard-coded:
- **Tariff:** one flat price per kWh (default Rp 1,661); **time-of-day** rules (days, start and end time, price, overnight rules supported, first match wins, plus a default price); or **progressive blocks** per billing cycle (for example the first 900 kWh at one price, the rest at another).
- **Fixed monthly charge**, **tax or levy %** (applied to energy plus the fixed charge), **billing cycle start day** (1 to 28) and an optional **monthly budget** that raises an alert when exceeded or on course to be.
- **Currency:** symbol, code, number format (for example id-ID or en-US), decimals and symbol position.
- **Time zone** (decides when a day starts and which hours are night). Until one is chosen, the page offers your browser's time zone with a **Use** button; opening the page never changes it by itself.
- **Preview** shows what the usage would have cost with unsaved settings, next to the saved settings, without saving.

Periods: today, yesterday, 7 days, 30 days, this billing cycle (with a month-end projection) and last cycle. The monthly fee and tax appear only in billing-cycle views.

**Several servers.** When two or more servers report their power and there is no UPS reading, the automatic source is all of them together ("All servers together" can also be chosen). Each server's electricity is divided among the guests of the Proxmox that runs on it. Which one that is follows from the host name the iLO knows, or else from the names in Lumina: an iLO called "Prox-4" belongs to the node `prox4`. With one server and one Proxmox no names are needed. Guests on a host whose power nobody measures are left out, and the page names that host.

**Comparison.** Each period is compared with the same length of time before it: today with yesterday up to the same hour, a billing cycle with the last one up to the same day. When less than 60% of that earlier time was measured, no comparison is shown.

## 4d. Watching another Lumina (two sites)

If you run Lumina in more than one place (say, home and an office), one of them can show the other, so you do not need a VPN session just to see whether things are healthy.

1. On the **remote** Lumina (the office), open **Settings → Access tokens → New token**, name it (for example "Home Lumina") and copy the token. It is shown once.
2. On **this** Lumina (home), **Devices → Add device → Another Lumina**. Enter the office address (for example `https://192.168.2.20`), a name for its alerts (for example "Office"), and the token. Use **Detect** to pin its certificate if it uses a self-signed one.
   Tokens come in two kinds. A normal token sees what an anonymous visitor sees (counts and status, no logs, serials or addresses) and the card shows a table of devices. A token made with **Full detail** can read the same data as a signed-in user (still read-only: it cannot read users, settings or the audit log and cannot change anything), and the card then draws every device of the other Lumina with its own card (drives, guests, ports and so on). Its history stays on the other Lumina: when a chart is opened here, this Lumina asks for it there and passes it on (`GET /api/instances/:id/devices/:device/metrics` and `/metric-keys`; an answer is shared for 30 seconds). The devices are left out for anonymous viewers of this Lumina, and so are a linked Lumina's own devices that are themselves linked Luminas (no echo loops).
   **Show its devices to visitors too** (off by default) changes that for this one link: anonymous viewers see the devices and their history as well, cleaned the same way as the devices of this Lumina (no serial numbers, addresses, logs or error texts). A kind of device this version does not know is shown to them without its data.
3. The card lists the office's devices with their status and the office's active alerts. Those alerts are also raised here, with the name in front ("Office: Drive 1I:3:4 is Critical"), so your notification channels cover both sites. If the office cannot be reached, you get an "unreachable" alert.

**What a token allows:** reading what an anonymous visitor could see (device status and numbers, alerts, history), even when public viewing is off. It cannot change anything and cannot read users, logs, settings, serial numbers or addresses. Revoke it at any time; the other Lumina stops working immediately. Tokens are stored only as a hash.

**Network:** this Lumina must be able to reach the other one. A site-to-site VPN, a Cloudflare Tunnel (put the tunnel's address in step 2), or a reverse proxy with HTTPS all work. If you expose it to the internet, turn off public viewing on that Lumina and rely on the token. Do not forward a plain-HTTP port to the internet.

Two Luminas can watch each other: devices and alerts that came from another Lumina are never passed on again, so alerts do not bounce back and forth.

## 4e. Network monitoring

Two modules, both added under **Devices → Add device**:

**Network checks** (`netcheck`). Build the list in a form (name, type, address, and a port or DNS server where needed), on the Add dialog or later under **Network → Edit checks**. Underneath it is stored as one line per check, `Name | type | address`, which is what the examples below show:

```
Gateway      | ping | 192.168.1.1
Internet     | ping | 1.1.1.1
DNS          | dns  | example.com @192.168.1.1
Proxmox web  | tcp  | 192.168.1.10:8006
Website      | http | https://example.com
```

Each poll sends a few pings (default 4) and records the average latency, jitter and **packet loss**; TCP, DNS and web checks record how long they took. History charts, a "recent loss" figure over the last 20 polls, and alerts for a target that stops answering, loses packets (default 20% or more) or is slow (default 150 ms or more) come with it. Pick a check interval per instance (10 seconds up to minutes).

*Internet speed test (optional, off by default).* Tick it and Lumina downloads and uploads test data every few hours (default 6) to the addresses you set (the defaults use Cloudflare's public speed test), keeps a history, and can warn when the download falls below a limit you choose. It uses your internet connection and tells that service your address, which is why it is opt-in. Operators get a **Run speed test now** button.

*The Network tab.* One page for everything network: a summary (checks up, average latency and loss, last speed test, links up), the **Internet speed** panel with its settings, chart, results table and a *Run speed test now* button, the latency and packet-loss table with trends, and the SNMP links. Speeds can be shown in Mbit/s or MB/s with the switch at the top.

*Pings and permissions.* Lumina sends pings as an unprivileged user. The installer allows that (`net.ipv4.ping_group_range`). If the card says pings are not allowed (some containers refuse the setting), it shows the one command to run; TCP, DNS and web checks work regardless.

**Router / switch (SNMP)** (`snmp`). Reads any device that speaks SNMP: per-interface status, speed, traffic in and out (from the 64-bit counters, so fast links are accurate), errors, plus uptime and, where the device offers it, load and memory. Name the links that matter under *Interfaces to alert on* (for example `igb0, wan`): those raise a critical alert when the link goes down, and unused down ports are hidden. A link above 90% of its speed raises a warning. SNMP version 3 (authenticated and encrypted) is supported and preferred; version 2c sends its community in clear text, so allow only this Lumina's address on the device.

Switching SNMP on (menu names vary by version):

- **pfSense:** Services → SNMP. Enable, set a community, bind to the LAN interface, keep "MibII" on.
- **OPNsense:** System → Firmware → Plugins, install `os-net-snmp`; then Services → Net-SNMP: enable, set the community, listen on LAN.
- **OpenWrt:** `opkg update && opkg install snmpd`, then set the community in `/etc/config/snmpd` (or the LuCI SNMP page) and restart `snmpd`.
- **Unmanaged switches** have no SNMP. Use ping checks for them, and read the router port they connect to.

**History strip.** The Network page draws each check as a row of ticks, one per 10 minutes (24 hours), hour (7 days) or 4 hours (30 days): short and grey is answered, amber and taller is partly lost, red and full height is mostly lost. *Answered* is 100% minus the average loss; for web, port and DNS checks that is the share of checks that worked, and the time without an answer is written under it. The *30 days* column comes from the daily averages (`GET /api/uptime?days=30`), which are kept for 400 days.

## 4f. TP-Link Omada

The `omada` module logs in to an Omada controller's web interface (the same login the browser uses: a session cookie plus a CSRF token) with a Viewer account and reads the sites the account can see, and each site's device list. It was written against the behaviour of controller versions 5.1 to 6.x as documented by the open-source `tplink-omada-client` project, and tested here against a fake controller that behaves that way, not yet against a real one. It re-logs in by itself when the controller drops the session. Not covered yet: gateway WAN throughput, per-port switch status and the controller's own alert list; the Omada OpenAPI (client-credentials) login is not used yet.

## 4g. TP-Link Archer routers

The `tplink-router` module signs in to the admin page of a TP-Link Archer router (AX and C series with the "luci" interface), reads `admin/status?form=all` (internet address, CPU and memory, connected devices) and the firmware page, then signs out. Two firmware generations are handled and chosen automatically: an RSA-encrypted password with an AES-encrypted, signed conversation, and the newer RSA-only variant with JSON bodies. Safety rules: it never tries a wrong password more than once per 10 minutes; it signs out after every reading so the router's single admin session is free; if someone else is signed in it keeps the last reading. Not read: per-client traffic, Wi-Fi settings, anything that changes the router.

## 4h. Cloudflare

The `cloudflare` module talks to the Cloudflare API with one API token. Each part below needs its own token permission and has its own cache, so a missing permission is shown on the card as a one-line note and never stops the rest.

| Part | Token permission | Needs | Cache |
|---|---|---|---|
| Tunnels, hostname editing | Account, Cloudflare Tunnel, Edit | account ID | every poll |
| DNS records (list, add, edit, proxy on/off, delete) | Zone, DNS, Edit (Read to only look) | zone ID | 60 s |
| Traffic for 7 days (GraphQL analytics) | Zone, Analytics, Read | zone ID | 5 min |
| Access logins | Account, Access: Audit Logs, Read | Zero Trust switched on | 2 min |
| Dynamic DNS | Zone, DNS, Edit | zone ID, existing A/AAAA record | public IP read every 2 min |

**Hostname checks.** Every 5 minutes Lumina checks up to 40 hostnames: those in the ingress rules of dashboard-managed tunnels, DNS records that point at a tunnel (this is how a locally managed tunnel's hostnames are found), other proxied A/AAAA/CNAME records, and the names typed into *Other hostnames to check*. Each check does a DNS lookup, one HTTPS `HEAD /` request (no redirects followed) and reads the certificate's end date. The certificate is not rejected when untrusted, so its dates can always be read; whether a trusted authority signed it is recorded separately. Checks run in the background: a poll waits at most 2.5 seconds for them.

**Alerts.** `tunnel:` down (critical) or degraded (warning); `flap:` a tunnel whose connection list gained new connections in three or more separate 2-minute stretches within 15 minutes (one `cloudflared` restart is one stretch); `host-dns:` name does not resolve (warning); `host-down:` no HTTPS answer (critical) or HTTP 5xx (warning); `cert:` 14 days or fewer left (warning), 3 or fewer or expired (critical); `ddns:` dynamic DNS could not update, or the record is missing (warning); `access-denied:` 10 or more refused Access logins in the last hour (warning).

**Dynamic DNS.** Off unless hostnames are typed into the second text field. The public IP comes from Cloudflare's own trace page (`/cdn-cgi/trace`). A record is rewritten only if it already exists, is of type A (or AAAA for an IPv6 address) and has a different address; Lumina never creates records this way. Behind a VPN or proxy the address found is not your home address, so leave this off there.

**Actions (admin only):** `add-endpoint`, `edit-endpoint`, `remove-endpoint` (tunnel hostnames), `dns-add`, `dns-edit` (content and/or proxy), `dns-remove` (marked dangerous). DNS content is checked before sending: an A record needs an IPv4 address, an AAAA an IPv6 one.

**Anonymous viewers** see tunnels, hostname results, traffic and the refused-login count. Record contents, resolved addresses, the public IP and Access log rows (e-mails, IPs) are removed.

**Chart metrics:** `tunnels:healthy`, `tunnels:total`, `connections:<tunnel>`, `hostnames:up`, `hostnames:total`, `cert:min-days`, `access:denied1h`.

**For the tests only:** the environment variables `LUMINA_CLOUDFLARE_API` and `LUMINA_CLOUDFLARE_CHECK_PORT` point the module at a fake API and a local HTTPS port. They are not meant for normal use.

## 5. History (charts)

One averaged sample per minute per metric is stored in SQLite and kept for 31 days (adjustable). Every hour the days are also folded into one row each (average, lowest, highest, by the clock of the time zone on the Energy page), and these are kept for three years. Overview tiles show a trend line;
each instance card has a **History** section with a metric picker and 1 h / 6 h / 24 h / 7 d / 30 d / 90 d / 1 y ranges (the last two draw one point per day), a hover read-out, and min / average / max.

Storage: the table `series` has one row per reading with its device and name, `samples` holds series, minute and value, `sample_days` the days. Versions up to 1.33 repeated the names in every row (`metrics`); the first start of 1.34 converts that once (about 6 seconds for 1.8 million samples, 161 MB to 37 MB). If the disk has no room for the conversion, only the last two days are taken along.

## 6. Access and security model

| Who | Can |
|---|---|
| **Anyone** (no login) | View the dashboard, history and alerts, with sensitive details removed |
| **Operator** | Start, stop, reboot, snapshot and back up guests; iLO power buttons; refresh now; mute alerts; start and end maintenance; view scheduled actions; change own password |
| **Admin** | Everything: time limits for VMs, and deleting them afterwards; add, edit, pause, reorder and remove instances; Cloudflare hostnames; users; notification channels; settings; electricity prices; maintenance schedules and scheduled actions; HTTPS and certificates; backup and restore; audit log |

- **Guessing passwords.** Ten wrong ones from one address, or for one name from one address, close the sign-in for that address for ten minutes. Behind a tunnel or a reverse proxy everybody arrives from the proxy's address; Lumina then keeps people apart by the address the proxy names (`CF-Connecting-IP`, `X-Forwarded-For`), with a limit for all of them together. Set `LUMINA_TRUST_PROXY=1` when only your proxy can reach Lumina: the audit log then shows the real addresses.
- **Public viewing** can be switched off (Settings, General); then every page needs a sign-in. Recommended if Lumina is reachable from the internet.
- Anonymous viewers do not see logs, tasks, serial numbers, MAC addresses, internal URLs or raw error text.
- **Open access** ("Skip" on the first-run screen) makes everyone an admin until the first account is created. A warning banner shows meanwhile.
- **First run:** a one-time setup code (printed by the installer, also in `/var/lib/lumina/setup-code` and the service log) is needed to create the first admin, skip setup, or restore. It is deleted once an account exists.
- **Passwords** are hashed with scrypt. Sign-in is limited (20/min per address; 5 failures per user or 10 per address locks for 10 minutes). Sessions are random tokens stored hashed, in an HttpOnly, SameSite cookie (Secure over HTTPS), with an idle timeout (default 8 h) and a 7-day maximum.
- **Two-factor sign-in (optional).** Each person can switch it on for their own account under Settings, My account: scan a QR code (or type the key) into an authenticator app, confirm one code, and save the 10 one-time recovery codes. From then on signing in needs the password and a 6-digit code. A code works once; a recovery code works once and is then gone. It is never required: accounts that do not turn it on sign in with the password only, and no setting forces it. Turning it off or making new recovery codes needs the password and a current code; 5 wrong tries on the account pages (password change and two-factor) pause those checks for that account for 10 minutes, without affecting sign-in. An admin who must help someone who lost their phone and recovery codes can press *Reset 2-step* in Users, which turns it off for that account and signs it out everywhere. The secret is stored encrypted; recovery codes only as hashes.
- **Credentials** for Proxmox, iLO and the rest are encrypted at rest (AES-256-GCM). The key is `lumina.key` in the data folder (mode 0600) or `LUMINA_SECRET_KEY`.
- **Certificate pinning:** for devices with self-signed certificates, paste (or "Detect") the certificate fingerprint and Lumina only talks to a device presenting exactly that certificate. It is compared before anything is sent, so a stranger in between gets neither the password nor the token. When a device gets a new certificate it is shown as not reachable, with the reason, until you press "Detect" again.
- **Audit log** (admin): sign-ins, failures, lockouts, every action, and every configuration change, with who and from where.
- Cross-site requests are refused, API responses are not cached, and a strict content-security policy is sent. See [security-assessment.md](security-assessment.md).

## 7. Using the web UI

| Tab | What it is |
|---|---|
| **Overview** | The wall display. A status banner, up to six key tiles, the VMs and containers (counts, what stopped lately, the busiest ones), monitors, storage bars, alerts, devices, recent activity. It fits one screen and picks the largest text size that fits, for each column by itself |
| **Devices** | One card per module instance, collapsed to a single summary line. Open a card for full detail and history. Buttons (by role): refresh, pause/resume, move, edit, remove. Admins add devices here |
| **Alerts** | Open problems (worst first), known ones, notes, what comes up most often, muted alerts, history |
| **Energy** | kWh and cost for today, yesterday, 7 and 30 days and the billing cycle, a bar chart, where the power goes, a typical day, and (admins) all the price settings |
| **Maintenance** | Start or schedule maintenance windows; time limits for VMs; scheduled actions |
| **Settings** | General (public viewing, timeout, alert confirmation, history length), Server and HTTPS, Notifications, Users, Backup and restore, My account |
| **Audit log** | Admin only |

- **TV mode** (header button, or open `#/tv`): fullscreen, no menus, keeps the screen awake. It has a layout of its own for whoever stands a few metres away: the headline, five key figures, what needs attention, and every device with its state in words. No text is smaller than 24 pixels at 1920 × 1080 (it grows with the screen); what does not fit at that size is said in fewer words, not in smaller ones. With many devices the ones that are fine are listed by name. It also works on a screen that stands upright. Press **Esc**, or hover the bottom-right corner and click "Exit TV mode", to leave.
- **Burn-in protection** (Display menu, per browser): every 15 seconds (10, 15, 30 or 60) the Overview fades, rearranges the status tiles and the lower panels, and nudges everything a few pixels; in TV mode the list of devices begins at another line instead. The banner, the tile row and *Needs attention* never trade places, and problem tiles stay first. Modes: TV mode only (default), Overview and TV mode, or Off.
- **Display** (header): Dark, Light, Catppuccin, Nord, plus an accent colour. Saved in that browser.
- **What the colours mean:** red is a device that cannot be reached or a critical alert; amber is a warning, or a device that missed a check and is being asked again. A diamond marks a warning and a square marks something broken, so colour is not the only sign. Numbers from a device that cannot be reached are left out of the totals and marked *last seen*; paused devices are counted separately.
- **The Overview** shows at most six tiles (more only if more have a problem). Click a guest, monitor, device or alert to open it. Columns size their text separately, and show "+N more" rather than shrinking below a readable size.
- **Alerts** can be acknowledged or muted (1 hour, 24 hours, 7 days, or until unmuted), also several at once.
- **Safety:** stopping a guest, powering a server off and removing a device ask in a dialog that wants the name typed, and the result is followed until the device confirms it. Pausing can be undone from the message it shows.
- **On a phone** (up to 700 pixels wide) the pages are in a bar at the bottom: Overview, Devices, Alerts, Summary and *More* for the rest and Help. When one of the other pages is open, the last tab carries its name.
- **The demo.** `pnpm demo` starts a second Lumina on port 4000 with made-up devices and a year of history, in a temporary folder that is removed when you stop it. `node scripts/demo.mjs --shots` also draws the pictures in `docs/screenshots`.
- **Find anything** (Ctrl K or ⌘K, or *Find* in the top bar): devices, guests by name, number, address or tag, storage, disks and drive bays by serial number, memory modules, monitors, checks, links, hostnames, open problems, pages, parts of Settings and themes. Actions appear only when you type their name: `start <guest>` and `console <guest>` for operators. What a visitor cannot see is not found either. It ends at the thing itself: the row of a volume, disk, drive bay, memory module, link or alert is brought into view and marked, also when its section was closed. Acknowledged problems are found too, and with a full-detail token so are the guests, disks and monitors of another Lumina.
- **Keys:** Ctrl K finds anything, 1-8 switch pages, `/` searches the page, `T` TV mode, `?` help, Esc closes. In TV mode the Exit button appears when the mouse or screen is touched.
- Works on phones: the layout stacks and scrolls normally on narrow screens.

### Several hosts and servers

Nothing is limited to one Proxmox node or one iLO.

- **Overview, Proxmox:** with two or more nodes the *Host load* tile shows the average and names the busiest node, and its colour follows the worst node, not the average. A **Hosts** panel lists each node with CPU, RAM and guests running. Stopped guests, and storage rows, name the node they belong to. A stopped guest only shows as a crash if its own host raised the alert, so two hosts that both have a VM 101 are not confused.
- **Overview, iLO:** with two or more servers the *Server power* tile adds up the draw and names any server that is unhealthy or off. A **Servers** panel lists each one (power, inlet temperature, health). Both iLO modules (Redfish and SNMP) count. With one server nothing changes.
- **One mark for a device.** The sign in front of a device is the same on every page: what Lumina can reach, and the worst problem that is open on it (faint when somebody acknowledged it).
- **Devices:** with four or more devices a bar appears with a search box, one chip per kind of module with its count, a *Needs attention* chip (an instance that is unreachable or has a problem nobody has acknowledged), and *Collapse all* / *Expand all*. Moving a card up or down moves it in the full list even while a filter is on.
- **Adding:** a new instance starts with a free name ("HPE iLO (4 and 5)", then "... 2") so a second server is one click.

## 8. Install and operate

### Install

```bash
sudo ./install.sh                        # from a local copy of the repo
sudo LUMINA_SRC=/path/to/lumina ./install.sh
sudo ./install.sh --import-db old.db     # bring an existing database along
sudo ./install.sh --http                 # plain HTTP on 8080 instead of HTTPS on 443
```

The installer installs Node 22, builds Lumina in `/opt/lumina` (root-owned), creates the `lumina` system user, prepares
`/var/lib/lumina`, writes a sandboxed systemd service, and waits for it to answer. By default it serves **HTTPS on 443** with an
automatic self-signed certificate (covering the hostname and IP addresses) and redirects port 80. It prints the setup code.
Open the address, create the admin account (or choose **Restore from backup**), then add modules in the UI.

**Upgrade:** run the installer again; data is kept. **Developer shortcut:** `scripts/deploy-local.sh` builds and copies only the compiled output, then restarts.

### Where things are

| Item | Location |
|---|---|
| Code | `/opt/lumina` |
| Data folder | `/var/lib/lumina` (private to the `lumina` user) |
| Service | `lumina.service` (`systemctl status lumina`, `journalctl -u lumina -f`) |
| Database and key | `lumina.db`, `lumina.key` |
| Server settings | `config.json` (written by the UI) |
| Certificates | `tls/` (`lumina.crt`/`.key` automatic; `custom.crt`/`.key` uploaded) |
| Setup code | `setup-code` (only until the first account exists) |
| Restore staging and old data | `restore/`, `backups/before-restore-*` |

### Backup, restore and moving to another machine

- **Backup:** Settings, Backup and restore, choose a passphrase, download. The file holds modules, credentials, users, channels, settings and the encryption key, encrypted with that passphrase. Chart history is optional.
- **Restore:** upload the file and enter the passphrase, then restart. The previous data is kept in `backups/`.
- **New machine:** run the installer there, open the page, choose **Restore from backup** on the first screen (it asks for the setup code). Or copy `lumina.db` and `lumina.key` into the data folder before starting the service.

### HTTPS and ports

Settings, Server and HTTPS: choose Off, Automatic (self-signed) or your own certificate (paste PEM and key), set the port and the HTTP redirect port, then **Restart**. If the new settings stop Lumina from starting, they are moved to `config.json.failed` and it starts with defaults on the next attempt. Browsers warn about the self-signed certificate once; use your own certificate or a Cloudflare tunnel for a trusted address. Ports below 1024 work because the service has permission to bind them.

### Day-to-day

```bash
systemctl status lumina          # is it running
journalctl -u lumina -f          # live log
systemctl restart lumina
sudo -u lumina LUMINA_DATA=/var/lib/lumina node /opt/lumina/scripts/reset-password.mjs admin   # lost password
```

### Lumina itself

Settings, Lumina itself (admins):

- **Vitals.** Memory, processor use since the last look, database size, room on the disk of the data folder, and per device how long the last check took and usually takes.
- **Own alerts**, on the pseudo-device "This Lumina": `self-disk` (less than 10% and 1.5 GB left: warning; less than 3% or 300 MB: critical), `self-copy` (no good nightly copy for 40 hours), `self-certificate` (an uploaded certificate that expires within 14 days; 3 days: critical). They go out like any other alert.
- **Nightly copies.** From 03:00 in the site's time zone, once a day; after a night that Lumina was off, ten minutes after it is back. Files are `<data>/backups/nightly/lumina-<time>.db.gz`, readable by Lumina's user only. Left out are chart samples and sign-ins; passwords and tokens stay encrypted with the key next to the live database, so a copy is of use on this machine only. *Go back to this* stages the copy, restarts, keeps the database of now under `<data>/backups/before-restore-<time>/` and takes the chart history along from it.
- **Sign of life.** A GET to the given address every minute, as long as devices are being asked (whatever they answer). The address is stored encrypted and only its host is shown.
- **New versions.** Off by default. Once a day Lumina reads `package.json` and, when the version there is newer, `CHANGELOG.md` from the project page (`LUMINA_UPDATE_URL` points it elsewhere). Nothing about the installation is sent. Updating stays a command you run.

`GET /api/metrics` is the text format of Prometheus: `lumina_device_up`, `lumina_poll_seconds`, `lumina_alerts{severity}` and `lumina_reading{device,module,reading}`. It shows what the charts show, so the same people may read it.

## 9. Configuration reference

Most settings are in the UI. Environment variables (e.g. in a systemd drop-in) override the file and lock that field in the UI.

| Variable | Meaning | Default |
|---|---|---|
| `LUMINA_DATA` | Data folder | `./data` (service: `/var/lib/lumina`) |
| `LUMINA_DB` | Database path (also sets the data folder if `LUMINA_DATA` is unset) | `<data>/lumina.db` |
| `PORT` | Listening port | 3000 (service: 443) |
| `LUMINA_TLS` | `auto`, `off`, `custom` | `off` (service: `auto`) |
| `LUMINA_TLS_CERT`, `LUMINA_TLS_KEY` | Paths to your own certificate and key | none |
| `LUMINA_TLS_NAMES` | Extra names/IPs for the automatic certificate | none |
| `LUMINA_HTTP_REDIRECT_PORT` | Port that redirects to HTTPS (0 = off) | 0 (service: 80) |
| `LUMINA_HSTS` | `1` to send HSTS (only with a trusted certificate) | off |
| `LUMINA_SECRET_KEY` | Encryption secret instead of the key file | key file |
| `LUMINA_UI_DIR` | Where the built UI is | `packages/ui/dist` |
| `LUMINA_TRUST_PROXY` | `1` to trust forwarded client addresses (behind a reverse proxy or tunnel) | off |
| `LUMINA_RESTART` | `1` if something restarts Lumina when it exits (enables the Restart button) | set by systemd |
| `LUMINA_STARTUP_GRACE_SECONDS` | After a boot, how long nothing is called "unreachable" (the network may not be up yet). 0 switches it off | 120 when the machine booted less than 10 minutes ago, otherwise 0 |
| `LUMINA_DOWN_AFTER_SECONDS` | A device counts as unreachable after 3 failed polls that together span this long | 60 |
| `LUMINA_CONFIRM_SECONDS` | How long a problem must last before it is an alert, however often the device is asked | 20 |
| `LUMINA_CLEAR_SECONDS` | How long it must be gone before it counts as fixed | 30 |
| `LUMINA_RETRY_SECONDS` | First wait before a message that could not be delivered is tried again | 30 |
| `LUMINA_PUSH_HOSTS` | Extra push services for browser notifications, separated by commas | none |
| `LOG_LEVEL` | `info`, `warn`, `debug` | `info` |

Settings stored in the database (Settings, General): public viewing (on), sign-in timeout (480 min), alert confirmation (2 polls), history length (31 days), storage-forecast warning (14 days). Electricity settings are stored separately (Energy, Prices and settings).

## 10. API reference

All paths are under the same address. `anon` = no sign-in needed (only while public viewing is on); `op` = operator or admin; `admin` = admin.
State-changing requests must be same-origin JSON.

| Method and path | Who | Purpose |
|---|---|---|
| `GET /health` | anyone | Liveness (`ok`, `uptime`) |
| `GET /api/auth/status` | anyone | Setup state, current user, public view |
| `POST /api/auth/setup`, `/skip-setup`, `/restore` | anyone, first run only, setup code | Create first admin, skip, restore |
| `POST /api/auth/login`, `/logout`, `/password` | anyone / signed in | Session handling (login takes an optional `code` for accounts with two-factor on) |
| `GET /api/auth/2fa`; `POST /api/auth/2fa/setup`, `/enable`, `/disable`, `/recovery` | signed in | Optional two-factor sign-in for your own account |
| `GET /api/modules` | anon | Module list with form fields |
| `GET /api/instances` | anon (redacted) | All instances with live data |
| `POST /api/instances` | admin | Add an instance |
| `GET`/`PUT`/`DELETE /api/instances/:id` (`/config`) | admin | Read settings (secrets hidden), edit, remove |
| `POST /api/instances/:id/enabled` | admin | Pause or resume |
| `PUT /api/instances-order` | admin | Reorder |
| `POST /api/instances/:id/refresh` | op | Poll now |
| `POST /api/instances/:id/actions/:action` | op (some admin) | Run an action |
| `GET /api/instances/:id/metrics`, `/metric-keys` | anon | History |
| `GET /api/instances/:id/devices/:device/metrics`, `/metric-keys` | user; anon where an admin shows the devices to visitors | History of a device of another Lumina, asked for there |
| `GET /api/alerts`; `POST`/`DELETE /api/alerts/mute` | anon; op | Alerts and muting |
| `POST`/`DELETE /api/alerts/ack` | op | Acknowledge an alert (stops its daily reminder emails) or undo |
| `POST /api/alerts/ack-code` | the code in a notification | *I know* on a phone, for that alert and that device only |
| `GET /api/maintenance` | anon (notes hidden) | Running and upcoming windows |
| `POST /api/maintenance/start`, `/api/maintenance/:id/end` | op | Start now, end early |
| `POST /api/maintenance`, `PUT`/`DELETE /api/maintenance/:id` | admin | Scheduled windows |
| `GET /api/schedules`; `GET /api/schedule-targets`; `POST /api/schedules`, `PUT`/`DELETE /api/schedules/:id`, `POST .../enabled`, `POST .../run-now` | op (read); admin | Scheduled actions |
| `GET`/`PUT /api/instances/:id/guests/:vmid/limit`, `POST .../suspend`, `.../keep`, `.../delete` (with its name); `GET /api/limit-dates` | admin | Time limit of a VM: what it needs, set (`clock`: set its clock when it wakes up), end early, keep, delete |
| `GET`/`PUT /api/limit-mail`, `POST /api/limit-mail/test` | admin | Mails about time limits: the channel, the admins who get a copy, an example |
| `GET /api/energy?range=` | anon | kWh and cost for a period |
| `GET`/`PUT /api/energy/settings`, `POST /api/energy/preview`, `POST /api/energy/calibrate` | admin | Prices, preview, meter calibration |
| `GET /api/forecast` | anon | Storage forecasts |
| `GET`/`POST /api/channels`, `PUT`/`DELETE /api/channels/:id`, `POST .../test`, `GET /api/channel-types` | admin | Notification channels |
| `GET`/`POST /api/push`, `PUT`/`DELETE /api/push/:id`, `POST .../test` | op (own devices), admin (all) | Phones and browsers that get notifications |
| `GET`/`POST /api/users`, `PUT`/`DELETE /api/users/:id` | admin | Accounts |
| `GET`/`PUT /api/settings` | admin | General settings |
| `GET`/`PUT /api/server`, `POST /api/server/certificate`, `/restart` | admin | Ports, HTTPS, certificate, restart |
| `POST /api/backup`, `/api/restore` | admin | Backup and restore |
| `GET`/`PUT /api/server/care`, `POST /api/server/copies`, `POST /api/server/copies/:name/restore`, `GET /api/server/update` | admin | Lumina itself: vitals, nightly copies, sign of life, new versions |
| `GET /api/report?from=&to=` | anon | A period in plain words |
| `GET`/`PUT /api/report/settings`, `POST /api/report/send` | admin | When and where the report is sent; send one now |
| `GET /api/checkup`, `POST`/`DELETE /api/checkup/hide` | op | Suggestions, hiding them and showing all again |
| `GET /api/metrics` | anon | Latest value of every reading, for Prometheus |
| `GET /api/uptime?days=` | anon | How often each network check answered, per day |
| `GET /api/alerts/noisy?days=` | anon | The alerts that come up most often |
| `POST /api/probe-fingerprint` | admin | Read a device's certificate fingerprint |
| `GET /api/audit` | admin | Audit log |

Realtime: Socket.io on the same address sends `snapshot`, `module:update`, `alerts:changed` and `instances:reordered`.

## 11. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Many devices "unreachable" at the same minute, then fine again | Lumina's own network was gone: the router (often also the DNS server) restarted, or the machine Lumina runs on was just booted. Errors like `EAI_AGAIN` (DNS), `EHOSTUNREACH` and `ENETUNREACH` point at this. For two minutes after a boot nothing is called unreachable. For a router restart, check its uptime |
| **SNMP version 3: "outside the time window"** | The device restarted and its clock no longer matches the session's. Lumina starts a fresh session by itself; on an older copy, restart Lumina once |
| Card says "Can't reach this service" | The card shows the real error (admins). Check the address and credentials with Edit |
| **APCUPS: connection refused** on a different subnet | A firewall rejected it; allow Lumina's IP to the UPS host on TCP 3551. On the UPS host set `NETSERVER on` and `NISIP` to an address the dashboard can reach. If `NISIP` is its own IP, give that host a DHCP reservation |
| **Uptime Kuma: "wrong version number"** | The URL says `https://` but the port is plain HTTP; use `http://` |
| **Proxmox card shows "no permissions"** or NaN | Give the token's user a role at `/` with Propagate, and the token too if privilege separation is on |
| **The owner of a VM gets no mails** | There has to be an e-mail channel (Settings, Notifications); *Send an example* on the Maintenance page shows whether it works. An address that was refused is named at the VM and in an alert |
| **A VM was not suspended when its time was over** | Its details and the alert say why: a backup was running, too little room for its memory, a missing right, or the device is protected in Lumina. "Is locked (suspending)" means an earlier attempt failed: `qm unlock <number>` on its server |
| **The date in a VM is wrong after it woke up** | Its details and the alert say why it could not be set: usually there is no QEMU guest agent in it, or Lumina's token may not use it. See *Its clock* in [Time limits for VMs](#time-limits-for-vms). Right away: `systemctl restart chronyd` (or `systemd-timesyncd`) in the VM, or `date -s "2027-01-31 14:00"` |
| **Proxmox: 401** | Token ID must be `user@realm!tokenname` and the secret current |
| **iLO: "socket hang up"** | iLO 4 drops overlapping connections; Lumina queues and retries. If it persists, raise the refresh interval |
| Browser warns about the certificate | Expected with the automatic certificate. Accept once, upload your own, or use a tunnel |
| Locked out or forgot the admin password | `reset-password.mjs` (section 8). Or restore from a backup |
| Wrong port or HTTPS settings, cannot reach the page | The service falls back to defaults after a failed start; otherwise edit or remove `/var/lib/lumina/config.json` and restart |
| Lost the setup code | `cat /var/lib/lumina/setup-code` on the server |
| Restart button missing | Lumina found no service manager; restart it yourself (`systemctl restart lumina`) |
| An alert you do not care about | Mute it in the Alerts tab |

## 12. Tests

The tests live in `tests/` and run with `pnpm test` (everything, needs Chromium) or `pnpm test:fast` (no browser). They start a real Lumina against fake devices and a temporary data folder, so they never touch your own data.

- **api.test.mjs:** sign-in and roles, instance add/edit/remove, poll-rate limits, notifications arriving at a webhook, alerts firing and resolving, unreachable detection, metrics, lockout, public-viewing switch, audit log, encryption at rest.
- **push.test.mjs, push-ui.test.mjs:** encryption against the example in RFC 8291, who may see and change which device, only real push services, and in a real browser: turning it on, a delivered notification, acknowledging from it, the offline page.
- **outbox.test.mjs:** messages during an outage, across a restart and in quiet hours. **http.test.mjs:** kept-open connections that were closed meanwhile.
- **history.test.mjs:** the compact chart storage, converting the old one, days by the local clock. **selfcare.test.mjs, selfcare-ui.test.mjs:** nightly copies and going back to one, own alerts, sign of life, new versions, Prometheus.
- **report.test.mjs, report-ui.test.mjs:** every suggestion with and without its cause, hiding them, the wording and timing of the report, what visitors see.
- **features.test.mjs:** maintenance windows, scheduled actions, backup freshness, storage forecast, and the energy engine (tariffs, gap filling, billing cycles, calibration, custom date ranges).
- **clock.test.mjs:** the clock of a VM that slept, with simulated servers of Proxmox 7.4, 8.4, 9.0 and 9.3, which can do different things: woken by Lumina and by somebody else, Linux, FreeBSD and Windows, a guest agent that is missing, silent or takes no commands, a missing right, and a restart of Lumina or a failure of Proxmox in the moment in which the VM is paused.
- **limits.test.mjs, limits-api.test.mjs, limits-ui.test.mjs:** time limits for VMs. The dates, where Proxmox writes the memory, and the commands for the server, run against Proxmox's own rules for roles and paths; then the whole life of a VM with a clock that is turned by hand (warnings, suspending, waiting, failing, waking, a restarted server, a number that belongs to another VM, asking, deleting); the mails to owners and admins, with a mail server that refuses an address, says "not now" or is down; who may do what, the messages, also through a second Lumina; and the pages in a real browser, on a desktop and a phone.
- **guest-cost.test.mjs:** how the server's electricity is split between guests, with hand-calculated answers.
- **security.test.mjs:** setup code, a permission matrix over every API route, cross-site posts, injection payloads, size limits, error leakage, headers, redaction over HTTP and WebSocket, an XSS payload rendered in a real browser, file permissions, no secrets in logs.
- **cloudflare.test.mjs, cloudflare-ui.test.mjs:** the Cloudflare module against a fake API and local HTTPS servers (certificate dates, HTTP errors, refused connections, reconnect counting, DNS actions, dynamic DNS, missing permissions, redaction), and its card in a real browser as a viewer and as an admin.
- **wall-ui.test.mjs:** open access loads data, a single missed check is amber and a lost device red and named, old numbers are not counted, the guest table's columns, the confirmation dialog, phone widths and TV text sizes.
- **multinode-ui.test.mjs:** two Proxmox hosts that both have a VM 101 and two iLOs: the Overview tiles and panels, the crash marker on the right host only, the TV wall fitting at 1920x1080 and 1366x768, the Instances filter bar and the suggested name.
- **trust.test.mjs:** do messages arrive, and are they true: the end of maintenance, flicker and all-day trouble, one finding with two names, a pinned certificate, a channel that refuses, *I know* without a sign-in, a restarted Proxmox host, full disks inside guests, what visitors read.
- **tv-ui.test.mjs:** the wall display at eight screen sizes with old and new problems, a power cut and forty devices; the same mark for a device on every page; the search that ends at the row itself.
- **features-ui.test.mjs, snapshot-backup-ui.test.mjs:** the Energy, Maintenance, Overview and Proxmox pages in a real browser, including TV mode fitting at 1920x1080 and 1366x768 with nothing cut off.

Modules were exercised against fake devices speaking their real protocols (including every iLO power command and its safety checks), and the Proxmox, apcupsd, iLO and Uptime Kuma modules have run against real hardware. Time limits for VMs (suspending, waking, being started again, deleting) have run on a real Proxmox VE 9.3, with a VM made for it. So has setting the clock, with Ubuntu 26.04 in that VM: by Proxmox itself, and with the command that older versions need. The older versions themselves, and that command on Windows and FreeBSD, were only simulated.

**Not tested:** the commands that give Lumina's token its role on a real Proxmox (they were checked against its source, versions 7 to 9), the Docker image, the Cloudflare module's DNS, traffic, dynamic DNS and Access parts against a real account, iLO power commands and Proxmox start/stop/snapshot/backup buttons against real devices (deliberately), and scheduled actions against real devices.

## 13. Not done yet

UPS self-test (apcupsd cannot start one; needs NUT), iLO fan control (iLO 4 has no supported API), going back to a snapshot, automatic UPS-outage shutdown (apcupsd already handles this on the machine the UPS is attached to), SSH/RDP broker (JumpServer or Guacamole), LDAP, an app from the app stores (Lumina can be installed from the browser), Raspberry Pi metrics, wallpaper and theme import, updating itself (it can tell you about a new version).
