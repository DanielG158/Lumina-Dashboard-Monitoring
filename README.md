<p align="center"><img src="docs/brand/lumina-logo.svg" alt="Lumina" width="360"></p>

# Lumina

**A modular dashboard for your homelab, made to stay on a screen all day.** One page shows whether Proxmox, your server's iLO, your UPS, Uptime Kuma and Cloudflare are healthy, raises alerts when they are not, and lets signed-in users do the everyday things (start a VM, power a server on, take a snapshot) without opening five different tools.

[![CI](https://github.com/DanielG158/Lumina-Dashboard-Monitoring/actions/workflows/ci.yml/badge.svg)](https://github.com/DanielG158/Lumina-Dashboard-Monitoring/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![The Overview: one line says what is wrong, below it the figures, guests, monitors, storage and devices](docs/screenshots/overview.png)

<table>
  <tr>
    <td width="33%"><img src="docs/screenshots/phone-overview.png" alt="The Overview on a phone, with the pages in a bar at the bottom"></td>
    <td width="33%"><img src="docs/screenshots/phone-devices.png" alt="The devices on a phone"></td>
    <td width="33%"><img src="docs/screenshots/phone-find.png" alt="Finding anything by a few letters, in the dark theme"></td>
  </tr>
</table>

<details>
<summary><b>More pictures</b>: the wall display, energy, network and a week in plain words</summary>

![TV mode in the dark theme](docs/screenshots/overview-dark.png)
![Energy: usage and cost per day, with the rest of the billing cycle outlined](docs/screenshots/energy.png)
![Network: when each check answered in the last seven days, and its latency](docs/screenshots/network.png)
![Summary: the last seven days in plain words](docs/screenshots/summary.png)

</details>

The homelab in the pictures does not exist. To look around in it yourself: clone the repository, then `pnpm install && pnpm build && pnpm demo`.

## What it does

- **Wall display.** The Overview fits one screen with no scrolling at any size. **TV mode** has a layout of its own that can be read from across the room: a headline, five figures, what needs attention, and every device with its state in words. What is new leads; a problem that has been open for days stays in one line, so it does not hide the next one. The screen stays awake, and things move every 15 seconds to prevent burn-in. If the connection to Lumina drops, the screen greys out and says so instead of showing old numbers.
- **More than one server.** Two or more Proxmox hosts or iLOs each get their own row on the Overview (load per node, power per server, the node named on every stopped guest and storage volume). On the Devices page, closed devices sit side by side as tiles (name, status line and alerts) and an opened one takes the full width; a search box, filter chips and Collapse/Expand all appear once you have four or more.
- **Proxmox.** Nodes, VMs and containers, storage, disks, backup jobs, tasks. Start, stop, reboot, **Snapshot**, **Back up now** and a **Console** link for each guest. A panel per host shows processor, memory (what programs use apart from the ZFS cache), swap, disks with their SMART health, the running kernel, waiting updates, a restart needed for a new kernel and when the web certificate runs out. Click a guest for its addresses, filesystems, snapshots and traffic. Warns when a guest has no recent backup, and forecasts when a storage volume will fill up. Shows **ZFS pools** like `zpool status` (health, disks with error counts, scrub and resilver progress) and alerts when a pool is degraded, faulted or resilvering.
- **Time limits for VMs.** Give the server of a project six months: it is suspended when they are over, with everything in it kept, and after a grace period you are asked whether to delete it. The owner and the admins are reminded by mail before that, and nothing is deleted by itself. A VM that wakes up after months gets the right date and time.
- **HPE iLO 4 and iLO 5.** Power, temperatures, fans (with 24-hour charts), power supplies, RAID volumes and drives (including "rebuilding"), memory, logs, and power on/off buttons. **Drive health behind a hardware RAID controller**: hours powered on, bad sectors and unrecoverable errors of every drive. An iLO 5 reports the unrecoverable errors itself; the rest is read over SSH with a key that can only run one read-only script. Older ProLiants can be read over SNMP instead.
- **Network monitoring.** Ping, TCP, DNS and web checks with a history strip that shows when each one was down and how often it answered (24 hours to 30 days), latency charts, traffic over time for every link of pfSense, OPNsense, OpenWrt and managed switches (SNMP), and an optional internet speed test.
- **An app on your phone.** A layout of its own with the pages at the bottom. Add Lumina to the home screen and get alerts straight from it, without another app or account.
- **Find anything.** Ctrl K, then part of a name: a device, a VM by name, number or address, a drive bay, a monitor, a page or a setting.
- **Safe by default.** Stopping or restarting anything needs the machine's name typed; **Protect** switches those actions off for an instance entirely; when most devices go quiet at once you get one "network is down" alert, not one per device.
- **Several sites.** Add **Another Lumina** to see a second site's devices and alerts here, using a read-only access token, with no VPN session needed.
- **UPS (apcupsd), Uptime Kuma, Cloudflare tunnels.** Status, history, alerts. Cloudflare: hostname health and certificate dates, DNS records, traffic, dynamic DNS and Access logins.
- **A report in plain words.** What is still open, what came up and was fixed, electricity, backups, room on the disks. On the Summary page for any period, and by email, chat or phone every week or month.
- **Worth doing.** Suggestions with the reason and what to do: guests that would stay off after a power cut, backups that are only on the server they are for, forgotten snapshots, an old UPS battery, a token that may do too much. Hide what does not apply.
- **Summary.** One page with everything Lumina has measured over a day or a stretch of days: for each temperature sensor, fan, power supply, voltage, network link, response time and storage volume, its lowest and highest (with the time) and its average; the hottest and coldest reading, the server's average, highest and lowest power, the mains voltage range, and the problems and failed checks per device.
- **Energy and cost.** Turns the UPS or iLO power reading into kWh and money for any day, range or billing cycle. Fully adjustable tariff (flat, time-of-day, progressive blocks), currency, tax, billing day and budget. With several servers, all of them are added up and each one's electricity is divided among the VMs and containers it runs. Projects the month, compares with the one before, and has a helper to calibrate against your electricity meter.
- **Alerts.** Every module reports warnings on its own card. Notifications to email, Discord, Slack, Telegram, ntfy or any webhook. Each problem is one message: something that keeps coming and going is announced once, a cause and its symptoms are one alert, and each alert says how often it happened lately. When messages themselves cannot be delivered, Lumina says so. Maintenance windows and scheduled actions (snapshot at 2 a.m., power on at 7 a.m.) keep planned work from raising false alarms. **Acknowledge** a problem you are already working on and the wall stops shouting about it.
- **Access levels.** Anyone on your network can *view* without logging in. **Operators** sign in to start and stop things. **Admins** add, edit and remove everything else. Sensitive details are hidden from anonymous viewers.
- **Secure by default.** HTTPS with an automatic certificate, credentials encrypted at rest, hashed passwords, lockout, optional two-factor sign-in (authenticator app, never forced), audit log, sandboxed service. See [docs/security-assessment.md](docs/security-assessment.md).
- **Easy to move.** Everything is configured in the web UI. Back up to a passphrase-protected file and restore it on a new machine.

## Install

Debian or Ubuntu (a VM or an LXC container is fine). You need root and an internet connection:

```bash
curl -fsSL https://raw.githubusercontent.com/DanielG158/Lumina-Dashboard-Monitoring/main/install.sh | sudo bash
```

It installs Node.js, builds Lumina, creates an unprivileged `lumina` user and a sandboxed systemd service, and serves **HTTPS on port 443** (port 80 redirects) with a self-signed certificate. When it finishes it prints a **one-time setup code**.

Open `https://<your-server>/`, enter the setup code and create the admin account (or choose **Restore from backup** to move from another Lumina). Then add your devices under **Devices**.

Other ways: `sudo ./install.sh --http` (plain HTTP on 8080), `sudo ./install.sh --import-db old.db`, or `docker compose up -d`. Upgrade by running the installer again; your data is kept in `/var/lib/lumina`. (The history of this project was rewritten once, on 24 December 2026. If an update of an older copy stops with *Not possible to fast-forward*, run the one-line installer above once; it takes care of that.)

> **Your browser will warn about the certificate** the first time, because Lumina makes its own. You can install your own certificate in Settings.

## First steps after installing

1. Open `https://<your-server>/` (accept the certificate warning once, see below).
2. Enter the **setup code** the installer printed (it is also in `/var/lib/lumina/setup-code` until you finish). Choose a username and a password of at least 8 characters. This is your **admin** account. To move from another Lumina instead, choose **Restore from backup**.
3. Go to **Devices → Add device**, pick a type and fill in the form (each section below tells you what to enter).
4. Optional but recommended: **Settings → General → Name shown next to the logo** (for example "Office"), the **Display** menu (colours, burn-in protection, network speed units, and **Overview detail**: *Easy to read* shows big counts and only the VMs and monitors that need a look, *Everything* lists every one by name), **Settings → Notifications** (so problems reach your phone), **Settings → Users** (an operator account for day-to-day use), and press **TV mode** on the screen you want to leave on.

Every instance has its own **refresh rate** and name (Devices → **Edit**, which opens as a popup so the page does not jump; renaming keeps its history, alerts, schedules and maintenance windows) and shows its warnings on its own card. You can add more than one of most types (two Proxmox servers, several iLOs, and so on).

## Connecting your devices

Use a dedicated, least-privilege account or token for Lumina on every device, never your own admin login.

### Proxmox VE

1. In Proxmox, go to **Datacenter → Permissions → Users → Add**. Create a user such as `lumina` in the `pve` realm (no password needed, it is only for the token).
2. **Datacenter → Permissions → API Tokens → Add**. Pick that user, name it `lumina`, and decide about **Privilege Separation**:
   - Leave it **ticked** (safer) and give the *token* its own permissions in step 3; or
   - **Untick** it, and the token has exactly the user's permissions.
   Copy the **Token ID** (`lumina@pve!lumina`) and the **Secret**. The secret is shown only once.
3. **Datacenter → Permissions → Add → User Permission** (or *API Token Permission* if privilege separation is on). Path `/`, tick **Propagate**, and choose:
   - **View only:** role `PVEAuditor`. Proxmox does not show backup files to this role, so Lumina reads the age of each guest's backup from the job history instead.
   - **View and start/stop/reboot/snapshot:** `PVEAuditor` plus `PVEVMAdmin`.
   - **Also "Back up now":** the role also needs `Datastore.AllocateSpace` and `VM.Backup` (the built-in `PVEVMAdmin` and `PVEDatastoreUser` roles together cover it).
   - **Time limits for VMs:** nothing to prepare. When you give a VM a time limit, Lumina shows which rights are missing and the commands that add them, for that VM or for all of them. To have the clock of a VM set right when it wakes up, install the QEMU guest agent in it.
   - Guest addresses and filesystems come from the QEMU guest agent, which needs `VM.GuestAgent.Audit` (Proxmox 9) or `VM.Monitor` (older versions); `PVEVMAdmin` covers both. Without it, a guest's addresses and filesystems are simply not shown.
4. In Lumina: **Add → Proxmox VE**. Host URL `https://<proxmox-ip>:8006`, the Token ID and the Secret.
5. Proxmox uses a self-signed certificate by default. Leave **Verify TLS certificate** off and press **Detect** next to *Certificate fingerprint* to pin it. Lumina then talks only to that exact certificate, and says so when it changes.

Optional: *Warn when a guest's last backup is older than* (default 8 days; set 0 to turn off) and *Guests that don't need backups* (IDs to skip). Guests in use that no backup job includes are listed in one alert; open a guest and press **Doesn't need backups** to leave it out. Admins can also turn the backup warnings off or on for a whole Proxmox with the button above the guest list, for example for a test server; the open "no recent backup" alerts are then closed quietly.
If the card shows blanks or "no permissions", the token is missing the permission at `/` with Propagate (and the token itself needs it when privilege separation is on).

### HPE iLO (iLO 4 and iLO 5)

Works with ProLiant Gen8/Gen9 (iLO 4, firmware 2.30 or newer) and Gen10 (iLO 5). iLO 4 is used daily by the author and iLO 5 runs on a DL380 Gen10, but **iLO 5 has had less time against real hardware**, so please report anything that looks wrong.

1. In the iLO web page: **Administration → User Administration → New**. Create a user such as `lumina`.
2. Privileges: **Login** is enough to look. Add **Virtual Power and Reset** if you want the power buttons (power on, shut down, hard reset, force off).
3. In Lumina: **Add → HPE iLO**. URL `https://<ilo-ip>`, the user and the password.
4. As with Proxmox, leave **Verify TLS** off and use **Detect** to pin the certificate.

The first load of drives, memory and logs takes about 30 seconds. Parts the iLO will not give are listed on the card and appear in the Alerts page as low-priority "Could not read ..." entries. Fan speed cannot be changed (iLO does not allow it), so the cooling view is read-only. The iLO also does not like many simultaneous connections, so use a refresh rate of 15 seconds or slower.

#### Drive health behind a hardware RAID controller

With a Smart Array in RAID mode, a drive's own health counters are mostly hidden: Proxmox sees one "LOGICAL VOLUME", and the iLO only says OK or failed. A drive can have dozens of bad sectors and unreadable spots while both still say OK. An iLO 5 does count the reads and writes a drive could not recover, and Lumina shows those without any setup. For bad sectors, age and data volume, and for everything on an iLO 4, Lumina can read the counters from the server itself, over SSH:

1. In the iLO's settings in Lumina (Devices → **Edit**), fill in **Server address, for drive health** with the address of the server's operating system (for example the Proxmox host), not the iLO. Add `:port` if SSH is not on 22.
2. Press **Show the server setup**, right under that field, and paste what it shows once on that server as root (for Proxmox: the node's **Shell** in its web page). It installs a small read-only script, `/usr/local/bin/lumina-smart`, and adds Lumina's own SSH key to `/root/.ssh/authorized_keys` with `restrict` and a forced command: the key can run that script and nothing else (no shell, no file access, no tunnels), and only from Lumina's address.
3. Save. The card gets a **Drive health** section: per bay, hours powered on, temperature, bad sectors (replaced with spares), reads and writes the drive could not recover, and data read and written. It is read every 30 minutes (every 5 while it fails) and with **Read now**. Lumina remembers the counts and raises an alert when one goes up. Many bad sectors or unrecoverable errors (ten or more) raise a warning, a few raise an info alert, and a drive whose own health check fails is critical.

The script uses `smartctl` (smartmontools 7.0 or newer; Proxmox has it) and asks the controller about each drive with `-d cciss,N`, which works for HPE Smart Array controllers (tested on a P440ar and a P408i-a). Drives the operating system sees directly (HBA mode, NVMe) are read too; card readers and sleeping disks are skipped. Dell PERC and LSI MegaRAID controllers are tried with `-d megaraid,N` but have **not been tested on real hardware yet**. Lumina's key is made on first use and kept in its data folder (`ssh/id_ed25519`); the server's SSH identity is remembered on first contact, and if you reinstall the server, use **Forget the server's SSH identity** (an action on the device). To stop it, delete the line ending in `lumina@…` from the server's `/root/.ssh/authorized_keys`. Lumina needs `ssh` on its own machine (`openssh-client`, which the installer adds).

### HPE iLO over SNMP (the other way to read a ProLiant)

If a server has no Redfish interface (ProLiant Gen7 and older, iLO 2 and iLO 3), or its iLO struggles with the many requests the Redfish module makes, read it over SNMP instead: **Add → HPE iLO (SNMP)**.

1. In the iLO web page: first **Security → Access Settings** and set **SNMP Access** to *Enabled* (port 161); without that the iLO does not listen at all. Then **Management → SNMP Settings**. Turn on **Agentless Management** (iLO 4 and 5), set a read-only **community** (or an SNMPv3 user), and allow your Lumina's address. Use v3 where possible; the iLO uses md5 or sha.
2. In Lumina, enter the iLO's address and the community (or the v3 user and keys). If it will not connect, press **Test the SNMP settings** on the card.
3. It shows the overall server health and which parts are not OK, power draw (from the iLO's power meter), temperatures, fans, power supplies, processors, memory modules, and the Smart Array controller, logical drives and physical drives with their temperatures. Each RAID volume is shown with its level, size, drives and status, including "Degraded (rebuilding)" and which drive it is rebuilding onto; each drive shows its own state (OK, Rebuilding, Failed, Predicted to fail) and whether it is in a volume, a spare or unassigned. A failed drive's alert names the bay, model, size, serial and the volume it belongs to. Alerts are raised for a failed or degraded part, a sensor near or over its limit, a failed fan or power supply, a failed or hot drive and a memory module with too many corrected errors. Tables the iLO does not offer are listed as "could not be read" instead of failing the card.

It reads HPE's published health tables (the `CPQ` MIBs) and never changes anything. It cannot power the server on or off; use the **HPE iLO** module for that. You can have both for the same server. History uses the same names as the Redfish module (power, hottest temperature), so energy tracking works with either; a server that is read both ways is counted once. It has been tested against a fake iLO built from HPE's MIB definitions, **not yet against a real iLO**.

### UPS (apcupsd)

Lumina reads the UPS from the machine it is plugged into (a Raspberry Pi, a server) through apcupsd's network port. This is read-only: Lumina cannot start a self-test or switch the UPS off.

1. Install and configure `apcupsd` on that machine so that `apcaccess status` works.
2. In `/etc/apcupsd/apcupsd.conf` set:
   ```
   NETSERVER on
   NISIP 0.0.0.0
   NISPORT 3551
   ```
   `0.0.0.0` listens on every address. A more careful choice is the machine's own LAN address. Restart: `sudo systemctl restart apcupsd`.
3. Allow TCP 3551 from the Lumina machine (firewall, and any router between subnets).
4. Check from the Lumina machine: `nc -vz <ups-host> 3551`.
5. In Lumina: **Add → UPS (apcupsd)**, the host and port 3551.

To let the energy page use the UPS as a power meter, nothing more is needed: the load percentage and the UPS's rated power are read automatically.

### Uptime Kuma

1. In Uptime Kuma: **Settings → API Keys → Add API Key**. Copy the key.
2. In Lumina: **Add → Uptime Kuma**. URL `http://<kuma-ip>:3001` (use `https://` only if Kuma itself is on HTTPS) and the key.
3. **Push monitors** can send a number, such as a temperature: add `&ping=38` to the push address. Lumina shows it with a graph, and names it in the alert when the script itself reports a problem (`status=down`). When nothing comes in any more, the alert says that instead. Uptime Kuma does not pass on the message of a push (`msg=`).
4. Optional: to see when each push monitor last reported, create a **Status Page** in Kuma, add the push monitors to it, and put its name (the last part of `/status/<name>`) in Lumina's *Status page name* field.

### Cloudflare tunnels

1. In Cloudflare: **My Profile → API Tokens → Create Token → Custom**. Permissions: **Account → Cloudflare Tunnel → Edit**. To let Lumina also create DNS records for hostnames, add **Zone → DNS → Edit**.
2. Copy the **Account ID** (on the account's overview page) and, optionally, the **Zone ID** of your domain.
3. In Lumina: **Add → Cloudflare**, the token and IDs. Only admins can change hostnames. Cloudflare's own error "Authentication error" means the token lacks a permission, or the Account ID belongs to another account.

What you get, and the extra token permission each part needs (every part works on its own; one that is missing is explained on the card and the rest keeps working):

| Feature | Token permission | Also needs |
|---|---|---|
| Tunnel status, alerts, "keeps reconnecting" warning | Account, Cloudflare Tunnel, Edit (Read is enough to look) | |
| Public hostname checks: DNS, HTTPS answer, speed, certificate days left | none | Zone ID, or type the hostnames in *Other hostnames to check* |
| DNS records: list, add, edit, proxy on/off, delete | Zone, DNS, Edit (Read to only look) | Zone ID |
| Traffic: requests, data, cached share, threats for 7 days | Zone, Analytics, Read | Zone ID |
| Dynamic DNS | Zone, DNS, Edit | Zone ID, an existing A or AAAA record |
| Access logins and refused-login alert | Account, Access: Audit Logs, Read | Zero Trust switched on |

- **Hostname checks** run every 5 minutes against the hostnames of your tunnels, the tunnel and proxied records of the zone, and the ones you type. Lumina warns 14 days before a certificate expires (critical at 3 days), warns when a name does not resolve or answers with an HTTP 5xx error, and is critical when nothing answers.
- **Dynamic DNS is off unless you type hostnames** under *Keep these pointed at this network's public IP*. Lumina asks Cloudflare's trace page for this network's public IP and rewrites those A (or AAAA) records when it changes. It never creates a record, and it only works if Lumina's internet traffic leaves through your home connection (a VPN or proxy would give the wrong address).
- **Reconnect warning:** a restart of `cloudflared` is normal and raises nothing. A warning appears when new connections keep appearing over three or more separate stretches of the last 15 minutes.
- Anonymous viewers see hostnames, states and traffic, but not record contents, addresses, e-mails or IPs.

### Network checks (ping, ports, DNS, web)

No device setup is needed. **Add → Network checks**, then build the list in the form (nothing to type in a special format):

1. Press **+ Add a check**, or pick one from **+ Add a common check…** (internet ping, public DNS, a web page, a port on the internet).
2. Give it a **name**, choose the **type**, and fill in the address:
   - **Ping**: a host name or IP address, for example your router `192.168.1.1`.
   - **TCP port**: a host and a port, for example `192.168.1.10` and `8006`.
   - **DNS lookup**: a name such as `example.com` and, optionally, the DNS server to ask.
   - **Web page**: a full address such as `https://example.com`.
3. Mistakes are shown in red under the row, and Save stays off until they are fixed.

You can change the list at any time on the **Network** tab: **Edit checks** (admins) shows every check with a dot for whether it answers right now, lets you add, remove and re-order them, and set how often to check, how many pings to send, and when to warn.

Lumina records latency, jitter and packet loss, charts them, and raises alerts when a check stops answering, loses 20% of its packets over five minutes or is slower than 150 ms (both limits are adjustable). A web, port or DNS check that fails now and then is reported as that.

- **Pings need permission.** The installer allows it. If a check says "not allowed to send pings" (some containers refuse), run the command shown on the card once, as root: `echo "net.ipv4.ping_group_range = 0 2147483647" > /etc/sysctl.d/90-lumina-ping.conf && sysctl --system`. TCP, DNS and web checks work without it.
- **Internet speed test (off by default).** Open the **Network** tab. Under *Internet speed* press **Speed test settings** (admins), tick *Run internet speed tests automatically*, and set how often (default every 6 hours), the test size and an optional minimum download speed. It downloads and uploads test data (Cloudflare's public test by default), so it uses your connection and tells that service your address. Operators can press **Run speed test now** at any time. The page keeps every result for two years, draws download and upload over time (24 hours, 7 days, 30 days or everything), lists them in a table and exports them as CSV.
- **Mbit/s or MB/s.** Every network speed can be shown as megabits per second (how links and internet plans are sold) or megabytes per second (how downloads show): use the switch on the Network page, on the SNMP card, or in the Display menu. It is remembered per browser.

### Router or switch (SNMP)

Works with anything that speaks SNMP: pfSense, OPNsense, OpenWrt, managed switches, firewalls, many NAS boxes. Unmanaged switches have no SNMP; ping them instead.

1. Switch SNMP on at the device (menu names vary by version):
   - **pfSense:** Services → SNMP. Enable it, set a community, bind it to the LAN interface and keep the *MibII* module on.
   - **OPNsense:** System → Firmware → Plugins, install `os-net-snmp`; then Services → Net-SNMP, enable it, set the community, listen on LAN.
   - **OpenWrt:** `opkg update && opkg install snmpd`, set the community in `/etc/config/snmpd` (or the LuCI page), then `/etc/init.d/snmpd restart`.
   Allow only the Lumina machine's address to ask. Use **SNMP v3** (user, authentication and encryption keys) where the device offers it, because v2c sends its community in clear text.
2. In Lumina: **Add → Router / switch (SNMP)**. Address, version, and the community (v2c) or the v3 user and keys.
3. **If it will not connect, press "Test the SNMP settings"** on the instance's card (admins). Lumina tries the usual authentication and encryption combinations with the user and keys you entered, and tells you which one the device accepts, so you can set the instance to exactly that. A device that ignores wrong keys silently shows as "no answer"; one that answers with *authorizationError* accepted the login but hides data from that user.
4. Under *Interfaces to alert on*, list the links that matter, such as `igb0, wan`. They raise a critical alert when the link goes down. Unused down ports are hidden.

### TP-Link Omada (routers, switches and access points)

Lumina reads an **Omada controller**: the software controller or the OC200 / OC300 hardware controllers, version 5.1 or newer. It shows every site's routers (gateways), switches and access points with online status, Wi-Fi clients per access point, CPU and memory, uptime and firmware updates. It is read-only.

1. In the Omada controller, create a **separate account for Lumina with the Viewer role** (Settings, Admin; the menu names differ between versions), limited to the sites you want shown.
2. In Lumina: **Add → TP-Link Omada Controller**. Address is what you open in the browser (for example `https://192.168.1.2:8043`; hardware controllers use 443), then the username and password. *Site name* is optional (empty shows every site the account can see).
3. The controller's certificate is usually self-signed: leave **Verify TLS** off and press **Detect** to pin it.

Lumina raises a critical alert when a device goes offline, a warning when one stops answering the controller or is isolated, and informational notes for a device waiting to be adopted or a firmware update. Devices that are not managed by a controller are covered below.

**TP-Link Archer routers without a controller (AX12, AX10, AX20, AX23, AX50, C6U and similar).** Add **TP-Link Archer router**. Lumina signs in to the router's admin page the same way a browser does, reads its status page and signs out again. It shows whether the router has an internet connection and its internet address and uptime, CPU and memory use, the number of wired, Wi-Fi and guest clients (signed-in operators also see the list of devices), and the router's model and firmware. It only reads and changes nothing.

1. Use the router's **local password** (the one you type on the admin page at `tplinkwifi.net` or `192.168.0.1`), not your TP-Link ID. If your router signs in with a TP-Link ID, switch it to a local password in the router's settings first.
2. Add the instance with the router's address (for example `http://192.168.0.1`) and the password. The username is normally `admin`.
3. Readings are taken once a minute by default and never faster than every 30 seconds. These routers allow only one admin session, so while Lumina is signed in (a second or two) the admin page is busy. Lumina signs out straight afterwards, and if you are using the admin page when a reading is due it skips that reading and keeps the last one. If the password is wrong, Lumina tries once and then waits 10 minutes, so it can never lock the router's login.
4. Lumina raises a critical alert when the router has no internet address, and warnings for a very busy CPU or memory.

It follows the protocol that the open-source project [TP-Link-Archer-C6U](https://github.com/AlexandrErohin/TP-Link-Archer-C6U) documents for these routers, and its supported list includes the Archer AX12. It has been tested against a fake router that behaves that way, **not yet against a real AX12**. If it cannot sign in, the card shows what the router answered; please open an issue with that text.

**Other TP-Link devices.** Deco mesh systems and some other models use a different admin interface and are not supported; watch them with **Network checks** (a *Ping* check and a *TCP port* check on the web port, 80 or 443). Business models in standalone mode (Omada gateways and access points, JetStream switches) often support **SNMP**; if yours does, add it as **Router / switch (SNMP)** for link status and traffic.

### Another Lumina (a second site)

To see an office or a second home from this one without a VPN session:

1. On the **other** Lumina: **Settings → Access tokens → New token**. Tick **Full detail** if you want to see each of its devices here like on that Lumina (otherwise you get a summary). Copy the token; it is shown once.
2. On **this** Lumina: **Add → Another Lumina**. Its address, a name for its alerts (for example "Office"), and the token.

You see its devices and alerts here, and its alerts are raised here too, so your notifications cover both. A normal token is read-only and sees only what an anonymous viewer sees. A **Full detail** token is still read-only but sees what a signed-in user sees (drives, guests, addresses, serial numbers, logs), so each device is drawn here with its own card and its history graphs; only create one for a Lumina you trust.

Each device is shown to people who are signed in here. If you look at this Lumina without signing in, tick **Show its devices to visitors too** when you add or edit it: visitors then see them as well, without serial numbers, addresses and logs. The names of servers and guests are part of what they see, so think of who can open this Lumina, for example over the internet.

This Lumina fetches everything itself, so nothing has to be opened or sent on the other side; it only must be able to reach the other one: over a VPN, a Cloudflare Tunnel, or a reverse proxy with HTTPS. Do not forward a plain HTTP port to the internet; if you expose it, switch off public viewing on that Lumina and rely on the token.

## Notifications

**On your phone or computer, without another app.** Open Lumina on the device, go to **Settings → Notifications** and press **Turn on notifications here**. Alerts then arrive like those of any other app, also when Lumina is closed, and *I know* on the notification acknowledges the problem. Everyone with an account can do this for their own devices and choose how serious a problem has to be. It needs an address with a certificate the device trusts (for example your own domain through a tunnel or a reverse proxy). On an iPhone or iPad, first add Lumina to the home screen (Share → Add to Home Screen) and open it from there. The text is encrypted for that one browser, so Google, Apple, Mozilla or Microsoft, whose service passes it on, cannot read it.

**To a channel.** **Settings → Notifications → Add channel**, then **Send test** to check it works. Each channel has a minimum severity so you can send only critical problems to one of them.

| Channel | What to do |
|---|---|
| Discord | Channel settings → Integrations → Webhooks → New Webhook → Copy URL |
| Slack | Create an *Incoming Webhook* for the workspace and copy its URL |
| Telegram | Talk to `@BotFather`, send `/newbot`, copy the bot token. Send your bot a message, then open `https://api.telegram.org/bot<token>/getUpdates` to find your chat ID |
| ntfy (phone push) | Install the ntfy app, subscribe to a hard-to-guess topic, enter the same topic in Lumina (leave the server empty to use ntfy.sh, or enter your own) |
| Email | Your SMTP server, a from address and one or more recipients. A new problem is mailed at once; if it is still there a day later it is mailed again every day at the time you set (default 08:00, type `off` to stop) until it is fixed, and you get a "Fixed" email when it is. Set the channel to *Critical only* to hear only about failed disks, memory, power supplies and the like |
| Webhook | Any URL; Lumina posts JSON, with an optional Authorization header |

Lumina tries to tell you about each problem once, and only when it is one:

- **It has to last.** A problem is raised when it is seen on a couple of polls in a row (adjustable under Settings → General). A device counts as unreachable after three failed polls that also span a minute. Packet loss is judged over five minutes, so one lost ping is not an alert.
- **Gets worse.** A warning that turns critical is told again, and says that it was a warning before. An earlier *Acknowledge* does not cover it.
- **Nothing gets lost.** When the internet, the mail server or a chat service is down, messages wait (up to three days, also across a restart). One goes out as it was, several become one summary of what is still broken and what was fixed in the meantime.
- **Comes and goes.** The fourth time the same alert comes up within an hour, or the sixth within a day, you are told that it keeps coming and going. After that there are no more messages until it has been quiet for a while (15 minutes, and up to three hours for something that comes back all day). A flicker of a few seconds is no message at all.
- **One cause, one alert.** When an iLO reports a bad memory module, its "memory" and "server health" summaries are not raised as well. When both the iLO and Proxmox see the same bad disk, the iLO tells it, because it knows the bay.
- **How often.** An alert says when it is, for example, the 7th time in 30 days and how long it usually lasts. The Alerts page lists what comes up most often, which is the first place to look for quiet.
- **A power cut** is a note for the first minute and critical after that, so it also comes through at night when quiet hours are on.
- **When messages do not arrive.** If a channel refuses them (a deleted webhook, a changed password), Lumina keeps them for three days, says so on the Overview, and tells you through the other channels.
- **New before old.** After three days a problem stays listed in one line, but no longer sets the headline, so the next one is seen.
- **Known problems.** *Acknowledge* what you know about. It stays listed under *Known* and you are still told when it is fixed, but it no longer turns the Overview red, and reminders skip it.
- **Notes** (blue) are worth knowing but nobody has to act on them. They are not counted in the badge or the headline.

**Alert dependencies.** When you add or edit a device, *Depends on* names the device it is reached through: a router, a switch or a VPN. While that one is down, the alerts of everything behind it are recorded but not sent, so a router failure is one message that lists what sits behind it, instead of one per device. Whatever is still broken a moment after the router is back is reported then; what recovered with it is never mentioned.

**Report** (Settings → Notifications). Every week on the day you choose, or every month, to the channels you tick and optionally to the phones. *Send one now* shows what it looks like.

**Quiet hours** (Settings → Notifications). Between the times you set, messages wait. Critical alerts can still go out at once, or you can let everything wait. When the quiet hours end, you get one summary: what is still broken, and what came and went in the night.

**Escalation** (Settings → Notifications). When nobody acknowledges a problem within the time you set (default 15 minutes, critical problems), it is sent once to the channels marked *Alerts and escalations* or *Escalations only*, for example a colleague's Telegram. Acknowledging the problem on the Alerts page stops it.

## Who can do what

- **Anyone** who can reach the page can view it, with sensitive details (serial numbers, addresses, logs) hidden. You can turn this off under Settings → General, and everyone then has to sign in.
- **Operators** sign in to start, stop, reboot, snapshot and back up guests, use the iLO power buttons, refresh, mute alerts and start maintenance. Make one under Settings → Users.
- **Admins** also give VMs a time limit and decide whether to delete them afterwards, add, edit and remove instances, manage users, notifications, settings, tokens, backups, and see the audit log.

If you lose the admin password, run `sudo -u lumina LUMINA_DATA=/var/lib/lumina node /opt/lumina/scripts/reset-password.mjs admin`.

## Planned work and maintenance

- **Maintenance windows** (Maintenance tab): during a window alerts for the chosen instances are recorded but not sent, and anything still broken afterwards is reported then. Shutting down an iLO server from Lumina opens a 30-minute window automatically.
- **Scheduled actions**: snapshot, backup, start, stop or reboot a guest, or power on/shut down an iLO server, once or on a repeat. Hard resets cannot be scheduled.
- **Time limits for VMs** (admins; in a VM's details on its Proxmox card, or on the Maintenance tab): so many days, months or years, or permanent. Enter the owner's e-mail address, and the owner and the admins are reminded 14, 3 and 1 days before; answering the mail is enough to ask for more time. Then the VM is suspended to disk at 20:00, like a PC that hibernates: it is switched off, and carries on where it was when it is started again. After the grace period Lumina asks whether to keep or delete it. More time wakes it up, and its clock is set right (that takes the QEMU guest agent in the VM). Lumina's token needs a higher role in Proxmox for this; the dialog shows the commands. More in the [documentation](docs/DOCUMENTATION.md#time-limits-for-vms).

## Electricity cost

**Energy → Prices and settings.** Enter your tariff (one flat price, time-of-day prices, or progressive blocks), currency, tax, the day your billing cycle starts and an optional monthly budget. Lumina uses the UPS load when there is a UPS, because it covers everything behind it, and otherwise the power reading of the iLO (of all servers together when there are several); you can choose another one. A UPS reading is an estimate (about plus or minus 10%): use *Calibrate against your meter* with two readings from your electricity meter to correct it, or add *Extra watts* for equipment Lumina cannot see.

## Backups and moving to another machine

**Settings → Backup and restore**: choose a passphrase and download the file. It holds your instances, credentials, users, notification channels, settings and the encryption key, encrypted with that passphrase. On a new installation choose **Restore from backup** on the first screen. Everything lives in `/var/lib/lumina`; the only thing you need to keep safe besides the backup file is the passphrase.

**Nightly copies.** Lumina also copies its own database every night (without the minute-by-minute chart history) and keeps the last 14 on the same machine. *Go back to this* puts one back, for when something was changed or deleted by mistake; the charts keep their history. This does not replace a backup file somewhere else.

## Who watches Lumina?

**Settings → Lumina itself** shows how Lumina is doing (memory, database, disk, how long each device takes to answer). It cannot tell you that its own machine is off, so give it an address to call every minute under *Sign of life*: a **push monitor** in Uptime Kuma, best on another machine, or a free check at healthchecks.io. That service tells you when the calls stop; give it a limit of about 5 minutes, so that a restart does not set it off. Two Luminas that watch each other do the same.

**Grafana and Prometheus.** `https://<lumina>/api/metrics` gives the latest value of every reading. With public viewing off, make an access token (Settings → Access tokens) and use it as the bearer token:

```yaml
scrape_configs:
  - job_name: lumina
    metrics_path: /api/metrics
    scheme: https
    authorization: { credentials: lum_... }
    static_configs: [{ targets: ["lumina.example.com"] }]
```

## HTTPS and certificates

The installer creates a self-signed certificate, so the browser warns on the first visit. Under **Settings → Server and HTTPS** you can paste your own certificate and key, change the ports, or switch to plain HTTP. If you use Cloudflare Tunnel or a reverse proxy, point it at Lumina and let it provide the trusted certificate. When only the proxy can reach Lumina, also set `LUMINA_TRUST_PROXY=1` (for a systemd install: `systemctl edit lumina`, then `[Service]` and `Environment=LUMINA_TRUST_PROXY=1`), so that the audit log shows who really signed in.

## Updating

Run the install command again. Your data stays. Settings → Lumina itself can look once a day whether there is a newer version (off by default) and shows what is new. To update from a copy of the repository: `sudo ./install.sh`.

## If something does not work

| Symptom | Try |
|---|---|
| Card says "Can't reach this service" | The message under the title is the real error. Check the address, the credentials, and that Lumina's machine can reach the device (firewall, subnet) |
| Proxmox card is empty or shows NaN | Token permissions: see the Proxmox section |
| iLO card shows "Some data could not be read" | Each line says which part and why. Often a missing iLO privilege or a very slow iLO; try a slower refresh rate |
| UPS "connection refused" | `NETSERVER on` and `NISIP` in `apcupsd.conf`, and a firewall rule for TCP 3551 |
| Ping checks say "not allowed" | The `ping_group_range` command in the Network checks section |
| Page is blank after an update | Hard-refresh the browser (Ctrl+Shift+R) |
| Logs | `journalctl -u lumina -n 100` |

Still stuck? Open an issue with the card's error text (remove passwords and addresses you do not want public).

## Develop

```bash
pnpm install
pnpm build
pnpm test:fast     # backend tests, no browser needed
pnpm test          # everything (needs Chromium: npx playwright-core install chromium)
```

Lumina is a TypeScript monorepo: `packages/core` (Fastify, Socket.io, SQLite), `packages/ui` (React, Vite), `packages/sdk` (the module contract) and `packages/modules/*` (one folder per device type). Adding a new device type means writing one module file; see [CONTRIBUTING.md](CONTRIBUTING.md).

## Status

Lumina is young, and was written for and tested on a homelab and a small office. Proxmox, iLO 4 and iLO 5, apcupsd, Uptime Kuma, an OpenWrt router over SNMP and watching another Lumina run daily against real hardware, and drive health behind RAID has been read from real HPE Smart Array P440ar and P408i-a controllers. These have only been tested against automated fakes or briefly: **the Network checks, other SNMP routers and switches, HPE iLO (SNMP), TP-Link Omada and TP-Link Archer modules, drive health behind Dell PERC or LSI MegaRAID controllers, the Cloudflare module (only its tunnel part has run against a real account) and the Docker image**, and the scheduled actions and power buttons have never been run against real devices. Please read [the security notes](docs/security-assessment.md) before exposing it beyond your home network, and open an issue if something does not work.

Not built yet: NUT support, LDAP sign-in, automatic updates, device discovery.

## License

[MIT](LICENSE) © DanielG158
