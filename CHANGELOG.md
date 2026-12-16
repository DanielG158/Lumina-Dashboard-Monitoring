# Changelog

Lumina uses version numbers like `1.23.0`: the middle number goes up when a release adds something new, the last number when it only fixes things. The versions before 1.23.0 were numbered afterwards from the release history.

## 1.26.0 — 2026-12-16
- Hold to delete: deleting a maintenance window, scheduled action, notification channel, API token, Cloudflare DNS record or tunnel hostname no longer opens an "Are you sure?" box. Press and hold the button for a second while red fills it from the left; let go early and nothing happens. Hold Enter or Space to do it from the keyboard. Removing a device or a user account still asks you to type its name.
- While the device list loads, the Overview and the Devices page show grey placeholders in the shape of the rows and cards. When the data arrives they fade out as the real ones settle into place.
- Device search on the Devices page and the guest search in Proxmox cards start as a small magnifier and open into a field when clicked or when you press /. Escape clears and closes it.
- Changing pages is animated: the old page fades away, the new one settles in, and the line under the menu slides to the new tab. With "reduce motion" turned on in your system, none of this moves.

## 1.25.0 — 2026-12-11
- New **Summary** page: for every reading of every device, the lowest and highest of the day (with the time) and the average, for today, yesterday, 7 days, 30 days or any day you pick. At the top: problems raised, checks answered, the server's average, highest and lowest power with the energy used, the hottest and coldest reading, the average temperature and the mains voltage range. Below: problems and failed checks per device, then one table per kind of reading (power, temperatures, voltages, fans, battery, CPU, memory, storage, traffic, round trips, response times).
- iLO (Redfish and SNMP) and the UPS now report each temperature sensor, fan, power supply (input voltage and output) and drive temperature for the summary. Readings Lumina already kept as minute history are filled in for earlier days.

## 1.24.1 — 2026-12-10
- Cloudflare: certificate expiry is shown for every public hostname again. Only the first check of a site read it; later checks reused the secure session and got no certificate.
- Proxmox disks: the SMART column is now called "SSD life left", since 100% means new, not worn out. Low values are coloured, and the Serial column is hidden when no disk reports one.
- Uptime Kuma: a Certificate column shows the days left (or how long ago it expired) for each monitor that checks one. The empty Target column is hidden, and the "add a status page" hint appears once instead of on every push monitor.
- UPS: the battery card shows when the battery was fitted and how old it is, in amber after three years.

## 1.24.0 — 2026-12-09
- Alert dependencies: a device can depend on another (a router, switch or VPN). While that one is down, alerts behind it are held back, so one failure is one message.
- Quiet hours: messages below the level you choose wait until morning and arrive as one summary.
- Escalation: a problem nobody acknowledges in time goes to the channels you pick for escalations.

## 1.23.2 — 2026-12-09
- Restarts and updates take a moment instead of hanging for 90 seconds while a dashboard is open.

## 1.23.1 — 2026-12-09
- The Overview shows a plain 24-hour clock with the full date in place of the turning seal.
- Every time in the app (top bar, charts, alerts, logs, tables) is shown in 24-hour form.

## 1.23.0 — 2026-12-08
- New look: every page redesigned as plates on a hairline grid, light paper and dark press themes, a bundled typeface, and a seal on the Overview that turns while the data is live and stops when it is stale.
- The version is shown next to the logo and in Help.

## 1.22.3
- Second UI critique: the headline leads the wall, plain error text, phone tables, in-app prompts.

## 1.22.2
- UI critique fixes: honest status when devices are lost, readable wall, safer actions, phones and keyboard.

## 1.22.1
- Review fixes: ZFS alerts stay open while a node is offline; iLO web pages recover after a hiccup; lockout on account pages.

## 1.22.0
- New look: side rail navigation, flat dense panels, status-coloured tiles.

## 1.21.0
- Acknowledge an alert; optional two-factor sign-in with an authenticator app and recovery codes.

## 1.20.0
- iLO: each drive's state and role, rebuild target, detailed failure alerts, SNMP rebuild percentage; Proxmox: ZFS pool status and alerts.

## 1.19.1
- Audit fixes: malformed cookies, alert details hidden from anonymous viewers, per-device mutes and login locks.

## 1.19.0
- Safety: typed confirmation and a Protect switch for dangerous actions, one alert when the network goes down, token expiry.

## 1.18.1
- Scheduler: a stop, reboot or shutdown is never run late after a restart.

## 1.18.0
- Another Lumina: each device of the other Lumina gets its own card.

## 1.17.2
- iLO 4: RAID rebuild status from the iLO web login, diagnostic action.

## 1.17.1
- iLO 4: a rebuilding RAID volume is shown as rebuilding.

## 1.17.0
- Email notifications with daily reminders; RAID volume names; backup warnings can be switched off per Proxmox.

## 1.16.0
- iLO: RAID volumes, rebuilding or degraded volumes flagged.

## 1.15.2
- Security hardening: malformed Origin, first-run setup race, rate limiter pruning, Docker lockfile.

## 1.15.1
- SNMPv3 recovers after a device restart; no unreachable alerts right after a boot.

## 1.15.0
- Several Proxmox hosts and iLOs: per-node and per-server panels, filter bar.

## 1.14.0
- Cloudflare: hostname health, certificate dates, DNS records, traffic, dynamic DNS, Access logins.

## 1.13.3
- Fastify update; warnings for TLS off and SNMP trap port 162.

## 1.13.2
- SNMP: explains that a router or firewall may reject the port.

## 1.13.1
- iLO SNMP: names the iLO setting to change when nothing listens.

## 1.13.0
- HPE iLO over SNMP module; new Lumina logo.

## 1.12.0
- SNMP: test the settings, DES support, Omada EAP notes.

## 1.11.1
- SNMP copes with devices that hide parts of their data.

## 1.11.0
- TP-Link Archer routers without a controller.

## 1.10.0
- TP-Link Omada controllers: gateways, switches and access points.

## 1.9.0
- Rename devices, edit in a popup, site name next to the logo, easier-to-read Overview.

## 1.8.0
- Network checks are edited as a form.

## 1.7.1
- SNMP says whether it is not running or the request is ignored.

## 1.7.0
- Network tab with an internet speed test menu and readable speed charts.

## 1.6.1
- Ping checks work under the service sandbox.

## 1.6.0
- Network speeds in Mbit/s or MB/s.

## 1.5.1
- Installer fixes.

## 1.5.0
- Searchable alert history.

## 1.4.0
- Network monitoring: network checks, speed test and SNMP.

## 1.3.0
- Another Lumina: read-only access tokens.

## 1.2.0
- HPE iLO 5 (Gen10).

## 1.1.0
- Uptime Kuma push monitor messages and values.

## 1.0.0 — 2026-10-13
- First release.
