# Changelog

Lumina uses version numbers like `1.23.0`: the middle number goes up when a release adds something new, the last number when it only fixes things. The versions before 1.23.0 were numbered afterwards from the release history.

## 1.40.0 — 2027-01-02

**The right date and time when a VM wakes up**
- A suspended VM used to go on with the date and time it was suspended at. Now its clock is set right when it wakes up. This also happens when somebody starts it in Proxmox, or when it comes up with its server.
- It takes the QEMU guest agent in the VM. The dialog of the time limit says whether it works for this VM, and if not, what to do about it.
- Proxmox 9.3 and newer do it themselves, and Lumina asks for it. On older versions Lumina does it with one command in the VM. That takes one more right for its token, which the dialog offers as a choice of its own, with what else that right allows.
- The VM's details show what came of it, and the audit log has an entry each time Lumina set a clock. When it could not be set, an alert says how far the clock is behind and why. Without a guest agent, a note asks you to check the clock.
- It can be switched off for each VM, for example for one that is meant to have another date.

**Also**
- "Wake up" on the Proxmox card sets the clock too, also for a VM that was suspended by hand.
- Fixed: in the first half minute after a suspended VM was started again, its alert said that it "is off".
- Fixed: a VM that somebody paused in Proxmox was reported as one that stopped by itself.

## 1.39.0 — 2026-12-31

**Time limits for VMs**
- An admin can give a VM a time limit in days, months or years, for example six months for the development server of a project. "Permanent" means never suspended, and that is how every VM starts. Open the VM on its Proxmox card, or use *Time limits for VMs* on the Maintenance page.
- When its time is over, the VM is suspended in the evening: its memory is written to disk and it is switched off. Everything in it carries on where it was when it is started again. When Proxmox cannot suspend it, it keeps running and you are told why; it is never switched off instead.
- Reminders come 14, 3 and 1 days before, on every channel that takes warnings. The dialog says so when nobody would get them.
- **By mail to the owner, with a copy to the admins.** Enter the owner's address with the time limit. The owner gets a mail when it is set, before the VM is suspended, when it is, and before it can be deleted. Answering is enough to ask an admin for more time. The mails go through an e-mail channel, also one that is set to critical alerts only. Who the admins are, and an example to look at, is under the list on the Maintenance page.
- After a grace period (30 days unless you choose another) Lumina asks whether to keep or delete the VM. Nothing is deleted without an admin typing its name.
- A VM that is started again without more time gets seven days. One that only came up with its server goes back to sleep the same evening.
- Lumina's token in Proxmox needs a higher role than view-only for this. Lumina shows what is missing, and the commands that add it: for one VM or for all of them, with or without deleting.

**Proxmox**
- A suspended VM is shown as suspended, and its button says "Wake up".
- A backup job that failed only because some of its VMs are suspended no longer raises an alert. Proxmox does not back up a suspended VM and calls the whole job failed.

**Also**
- A tall dialog no longer disappears under the bar at the top, or at the bottom of a phone.
- A click on an alert about a guest's disk or its backup leads to that guest.

## 1.38.0 — 2026-12-28

**Everything of another Lumina, here**
- With a *Full detail* token, the devices of another Lumina are shown here with their history graphs too. The history stays over there; this Lumina asks for it when a graph is opened.
- New choice when you add or edit *Another Lumina*: **Show its devices to visitors too**. Without it only people who are signed in see each device. Visitors see them without serial numbers, addresses and logs.
- Visitors who see only the summary are told that there is more after signing in. The hint about the token was shown to them instead, which did not help.
- Fixed: with a Full detail token, visitors could read why a device of the other Lumina did not answer, and that text can name its address.
- Live updates are sent packed. They take about a sixth of the data, which matters on a phone.

## 1.37.1 — 2026-12-28

**Uptime Kuma push monitors**
- "Disk SMART is down" did not say what was wrong. When the script behind a push monitor reports a problem itself, the alert is now called "Disk SMART reports a problem" and gives the number the script sent. When nothing comes in any more, it says that.
- The card said "no push received" also when the script had reported a problem.
- The graph of the number a push monitor sends had stopped with 1.32.0. It is back, and needs no status page.
- The hint to add a status page "to see the message" was wrong: Uptime Kuma leaves the message out there. A status page shows when each push monitor last reported.

**HPE iLO**
- When fans were taken out or lost, Lumina closed the server's own warning ("System Fans Not Redundant") after a few minutes, because the fans that were left were fine. It stays open now and names the ones that are gone. The same goes for power supplies and memory modules.
- A warning from the server's log that is older than three days is closed without calling it fixed.

## 1.37.0 — 2026-12-24
This release comes from a critical review of 1.36.0. Most of it is about one question: do the messages arrive, and are they true?

**Security**
- **A pinned certificate was not checked.** Lumina compared the fingerprint, but went on when it was wrong. It is compared now before anything is sent, so a stranger on the network gets neither the password nor the data. *A device that got a new certificate after it was pinned is shown as not reachable after this update: edit it and press Detect.* More in the [security notes](docs/security-assessment.md).
- Visitors see the details of an alert only for kinds that are known to hold plain figures. Error texts of checks and monitors named internal addresses.
- Behind a tunnel or a reverse proxy, a stranger who guessed passwords locked everybody out. People are kept apart now.

**Messages that were missing**
- A device that was still off when its maintenance ended was never announced.
- A full disk inside a VM or a container, and a full root disk of a Proxmox host, raise an alert: at 90%, and critical at 97%.
- When a channel stops working for good (a deleted webhook, a changed password), its messages were thrown away and nothing said so. They are kept, and Lumina raises an alert about it that goes to the other channels.
- On a phone, a second message about a device took the place of the first one. Every problem has its own notification now.
- *I know* on a notification did nothing once the sign-in on that phone had ended. It works without a sign-in now, for that alert and that phone only.
- A channel for critical problems only was not told about the end of a problem that had become milder first.
- A power cut that lasts a minute is critical, so quiet hours no longer hold it back until the morning. A UPS battery that is nearly empty is told at first sight. Going over the electricity budget is only a warning.

**Messages that were wrong or too many**
- A website that does not know the request *HEAD*, such as the page of a Proxmox server, was reported as broken (HTTP 501).
- A problem has to last 20 seconds, and be gone for 30, before there is a message. Two polls in a row can be four seconds for a device that is asked often.
- Something that comes back all day is a few messages instead of a hundred.
- When a Proxmox host starts, its guests get ten minutes to come back. Only the ones that did not are named. A restart of a server with 13 guests is two messages now; it was 16.
- Problems that were told in one message are over in one message too.
- After a restart of Lumina, a disk that both the iLO and Proxmox report is not announced again under its other name. A website that both Cloudflare and Uptime Kuma watch is one alert, and so are a pool and the folder on it.
- An alert that is in maintenance, or muted, on another Lumina is not reported here as fixed (for the muted ones, that Lumina needs this version too).
- One large copy is no longer taken for growth that fills the disk in ten days.

**Figures that were wrong**
- The report said "all fixed" while a problem that somebody had acknowledged was still open. Such problems have their own part now. For a period in the past it says what was not fixed by the end of it, and leaves out what is only true today.
- A server whose iLO is read in both ways counted twice in the electricity.
- A sign-in ended eight hours after it began, also when Lumina was in use all the time.

**The wall can be read from across the room**
- TV mode has a layout of its own: the headline, five figures, what needs attention, and every device with its state in words. Nothing on it is smaller than 24 pixels at 1920 × 1080 (it was 14). It also works on a screen that stands upright.
- What is new leads. After three days a problem stays listed in one line, but no longer sets the headline and the colour: a wall that is red for weeks shows nothing when the next thing breaks. A power cut goes before everything, with the minutes left on the battery.
- When something worse is in the headline, the line under it says what else is new.
- The Overview on a laptop leaves out less: older problems step back before devices do, and a pool and the folder on it are one line.
- A device has the same mark on every page. On the Devices page broken ones had a green dot.

**Easier to find and to read**
- Find ends at the thing itself: the row of a disk, volume, drive bay, link or alert is brought into view and marked. It also finds problems somebody acknowledged, and what is behind another Lumina.
- Devices: a long name no longer runs over the next tile, seven devices fit on a laptop, and there are no filters any more for kinds with a single device.
- An open Proxmox card is shorter: healthy pools and disks start closed. On a phone a guest is two lines, and its buttons appear when you tap it; an alert reads like a note.
- The small grey text is larger everywhere, and long tables on the Summary page start closed.
- *Worth doing* says when Lumina runs on the very server it watches and nothing outside would notice that it is off.

**Smaller things that did not add up**
- A bar turns red at 97% on every page. The electricity page shows its times in the time zone it names. The projected bill on the first day of a cycle uses the days before it, not the first few hours. Ages in days are counted the same everywhere. The Network page says that its peaks lasted a moment.

**The installer**
- The history of this project on GitHub was rewritten once, on 24 December 2026, to correct the author of its early commits; the program itself is the same. The installer copes with that. An older copy that stops with *Not possible to fast-forward* needs the one-line installer from the README once.

## 1.36.0 — 2026-12-23
**A phone layout of its own**
- The pages are in a bar at the bottom, where the thumb is: Overview, Devices, Alerts, Summary, and More for the rest. The top is one slim row instead of four, so the page itself starts at once.
- On the Devices page the filters are one row to swipe through, with *Needs attention* right after *All*. The figures of the Energy page are two to a row.
- Fixed: the Display menu ran off the left edge of a phone.

**A homelab to look around in**
- `pnpm demo` starts Lumina with made-up devices and a year of history, without connecting anything. The README has pictures now, all from that demo.

**Fixed**
- The 90 days and year charts missed some days for readings that had no daily summary before 1.34, such as the processor use of each guest. They are filled in at the next start.

**Clearer**
- A volume that is 90% full is amber, like its alert, and red only from 97% on. It used to turn amber at 80% and red at 90%.
- The headline no longer names the place twice ("Storage backup on atlas is nearly full on Homelab").
- "Could not read iel from the iLO" is now one note in plain words for everything an iLO does not give, and one slow answer is no longer mentioned at all.
- Electricity and the report are worked out at most twice a minute, however many pages are open.
- The Overview says "all within a day" instead of "oldest 0 d" for fresh backups, and the Energy page shows what a kWh cost on average.

## 1.35.0 — 2026-12-23
**In plain words**
- The Summary page starts with the period in a few lines: what is still open, what came up and was fixed and how long it lasted, what was out of reach, electricity compared with the time before, backups, and room on the disks.
- The same text can be sent every week or month, by email, to a chat channel or to your phones (Settings → Notifications → Report). Off until you switch it on.

**Worth doing**
- The Maintenance page lists things that are not wrong now but will cost something one day, each with the reason and what to do: guests that run all the time but would stay off after a power cut, backups that are only on the server they are made for, forgotten snapshots, more memory promised than there is, VMs without the guest agent, disks nobody uses, an old UPS battery, a token that may do too much, and more. Hide what does not apply to you. Visitors do not see the list.

## 1.34.0 — 2026-12-23
**Lumina looks after itself**
- **Nightly copies.** Lumina copies its own database every night (settings, devices, accounts, alerts, energy; a few MB) and keeps the last 14. Settings → Backup and restore has *Go back to this* for when something was changed or deleted by mistake; the charts keep their history.
- **Sign of life.** When the machine Lumina runs on is off, Lumina cannot say so. Under Settings → Lumina itself it can call an address every minute, and a push monitor of Uptime Kuma or healthchecks.io tells you when the calls stop.
- **How it is doing.** The same page shows memory, processor, database and disk, and how long each device takes to answer. Lumina warns when its disk fills up, when its copies fail, and before its own certificate expires.
- **New versions.** Optional and off by default: a look once a day at the project page, with what is new and the command to update.

**A year of charts**
- History can be shown for 30 days, 90 days and a year. The minutes are kept for 31 days instead of 14, one point per day for three years.
- The database is about a quarter of its former size, and charts load up to five times faster. The history is converted once at the first start, which takes a few seconds.

**For Prometheus and Grafana**
- `/api/metrics` gives the latest value of every reading, with an access token when public viewing is off.

**Fixed**
- Between about 1320 and 1650 pixels wide, the menu of a signed-in admin hid its last pages without a sign. It gets a row of its own now whenever it does not fit.
- Settings → Server and HTTPS always said version 0.1.0.
- Making a backup without chart history no longer holds up Lumina for some seconds.

## 1.33.0 — 2026-12-23
**Alerts on your phone, without another app**
- Settings → Notifications has *On this phone or browser*: one button, and alerts arrive on that device like those of any other app, also when Lumina is closed. *I know* on the notification acknowledges the problem. Everyone with an account can do it for their own devices and choose what they get.
- The text is encrypted for that one browser. When something is missing (HTTPS with a trusted certificate, or on an iPhone Lumina on the home screen), the page says what and how.
- Lumina can be installed as an app, with its own icon, the number of open problems on it where the system shows one, and a plain page instead of the browser's error when Lumina cannot be reached.

**Messages that arrive**
- Fixed: a warning that turned critical was not announced (a volume going from 92% to 98% full stayed silent). It is told again now, and an earlier *Acknowledge* does not cover it.
- Messages are no longer lost when the internet or the mail server is down. They wait, also across a restart, and go out when it works again: one as it was, several as one summary of what is still broken and what was fixed in the meantime.
- A device that closes an idle connection at the wrong moment is asked again at once, instead of counting as a failed check.
- Fixed: when a name had several addresses and none answered, the alert said "unreachable" without a reason.

## 1.32.0 — 2026-12-23
**Find anything**
- Press Ctrl K (⌘K on a Mac), or *Find* in the top bar, and type part of a name: devices, VMs and containers (also by number or address), storage, disks and drive bays (also by serial number), monitors, links, hostnames, pages, settings, themes. Signed-in operators can also type "start" and a name, or "console". Stopping something is not offered there: that still asks for the name on its own card.

**Network**
- Every check has a strip that shows when it answered over the last 24 hours, 7 or 14 days, how much of that it answered in percent, how long it was gone, and the same for 30 days. Click a check for its latency over time, with your limit drawn in.
- New: traffic over time for each link, in and out in one chart, with how much was moved and the peaks.
- Tiles and panels that have nothing to show are left out. The speed test takes one line while it is switched off.

**Energy: several servers**
- Fixed: with two servers and no UPS reading, only the first server's electricity was counted. All servers together is a source of its own now, and the automatic choice.
- Fixed: a server's electricity was divided among the guests of every Proxmox, also ones running on other servers. Each server's power now goes to the guests it runs. Hosts whose power nobody measures are named instead of getting a share.
- Fixed: the chart always had one empty bar for an hour or day that had not begun.
- The billing cycle is drawn in full length: what is still to come is outlined at the average of the last days. Each period says how it compares with the one before.

**Charts**
- Charts are drawn in real pixels, so text and lines have the same size on a phone and on a wide screen; on a large monitor the numbers used to grow with the window. Axes have round numbers and times, a line stops where readings are missing, and the arrow keys read out values.
- Small lines on tiles no longer blow up tiny movements: a room between 24 and 25 °C looks steady.
- History choices are grouped, in and out of a link are one chart, and guests are listed by name. 14 days can be shown.

**Device cards**
- Proxmox: guests that have been off for more than two days are folded away behind one button. Storage rows no longer change places at every refresh.
- Uptime Kuma: the number a push monitor sends is no longer shown as milliseconds, nor listed among the slowest monitors.
- iLO: in HBA mode the two columns that only say "OK" and "Unassigned" are gone. Memory modules show their part number.
- Changing a DNS record, a tunnel address or someone's password now happens in Lumina's own dialog. The password used to be typed in plain sight in a browser box.

## 1.31.0 — 2026-12-23
**Fewer, better alerts**
- Packet loss is judged over five minutes instead of one check of four pings, where a single lost ping already counted as 25%. Replayed on two weeks of real measurements, 155 alerts become 13. Web, port and DNS checks that fail now and then are now reported as that.
- An alert that keeps coming and going is announced once. From the fourth time within an hour it stays open until it has been quiet for 15 minutes, instead of sending a message each time.
- A device is called unreachable after three failed polls that also span a minute. A UPS asked every 2 seconds used to be "unreachable" after 6.
- One cause is one alert. An iLO with a bad memory module raised three: the module, "Memory health problem" and "Server health is Warning". A disk that both the iLO and Proxmox read is now told once, by the iLO, with the bay and the device name.
- Lumina follows the iLO's own grading: a memory module, fan or power supply it calls "Warning" is a warning, not critical. A degraded memory module names its size and part number and says what it means.
- Messages say how often it happened, for example "4th time in 30 days, usually over after 2 min".

**The Overview calls for you only when it should**
- An acknowledged problem no longer turns the headline, the badge, the browser tab and its tile red or amber. It stays listed in one quiet line. When everything open is known, the headline says "Nothing new".
- Notes (info) are counted apart and no longer add to the number of problems.
- Guests that have been off for days are one line ("19 are off, as usual"). The list names only what stopped in the last two days, and the room goes to the busiest guests with their processor and memory use.
- Each column decides by itself how much to show. A long list on the left used to hide the devices on the right, next to empty space. Text shrinks less, and rows give way first.
- "10 more devices are fine" now means it: a device with an open problem is listed.

**Alerts page**
- Open problems first and worst first, then *Known*, *Notes*, and a new list of what comes up most often. Alerts from another Lumina name the device they are about, not only the site.

**Fixed**
- "VM stopped" alerts were forgotten when Lumina restarted, and closed as "fixed" while the VM was still off. Lumina now remembers since when each guest is off. When Proxmox's task list shows who stopped it, it is a note instead of a warning.
- When Proxmox did not give its guest or disk list for a moment, open alerts about them could be closed as fixed.
- A guest that is off no longer warns about an old backup; it is a note, and nothing at all when the backup was made after it was switched off.
- Proxmox added a SATA disk's waiting and unreadable sectors to its bad ones, which could count the same sector twice. Each count is judged by itself now, in the same words as for drives behind an iLO.
- The card of another Lumina counted notes as warnings.

## 1.30.2 — 2026-12-22
- Fixed: drives that report two numbers as their serial (Sun/Oracle-branded ones) were left out of Drive health, because the iLO shows only the first number. They are matched now.
- The Drive health section names any drive the server gave no reading for, instead of leaving it out silently.

## 1.30.1 — 2026-12-22
- Fixed: in an iLO's settings, **Show the server setup** stayed hidden until an address was typed, while the help text already pointed at it. It is now always there and says what is missing.
- Fixed: the iLO card said nothing about the drive health setup on a server without RAID volumes. It now has a "not set up" section for admins, which says where to find it.
- Problems with the setup are shown next to the button instead of at the bottom of the form, and the example in the address field no longer looks like a filled-in address.
- Fixed: warnings in the device form, such as the one about certificate checking being off, were shown in the same grey as the help text.

## 1.30.0 — 2026-12-22
**Drive errors straight from an iLO 5**
- New: an iLO 5 counts the reads and writes each drive could not recover, and keeps calling the drive "OK" while it does. Lumina now shows that count, warns from 10, and alerts when it goes up. No SSH setup is needed for this. Bad sectors, age and data volume still need it, and so do all counts on an iLO 4.
- The Drive health section no longer says that the controller keeps these errors from the iLO; it says what each iLO reports.

**What is wrong with a drive**
- Fixed: when the iLO's own web pages could not be read, a drive that was only predicted to fail was reported as "has failed". Lumina now uses the reason the iLO gives (predicted to fail, failed, rebuilding, not responding, not a genuine drive and others). A "Warning" without a reason is reported as "needs a look".
- A drive that is failed or predicted to fail is marked red in Drive health, whatever its error counts are.
- Fixed: a healthy RAID volume on an iLO 5 showed the reason "Ok" as if it were a warning.

## 1.29.0 — 2026-12-22
**Backup warnings you can trust**
- Fixed: with a view-only Proxmox token, every guest in a backup job was reported as having no backup. Proxmox leaves out backup files the token may not read, without an error. Lumina now notices this and reads Proxmox's job history instead, which a view-only token may see. When neither can be read, the guest shows "not known" and raises no alert.
- New: one alert per Proxmox lists the guests in use that are in no backup job. Stopped guests are left out, and it is announced again only when a new guest joins the list.
- New: admins can open a guest and press "Doesn't need backups" to leave it out of these warnings, or bring it back.
- Fixed: a backup job limited to one node no longer counts for guests on other nodes.

**Drives that are getting worse**
- New: Lumina remembers each drive's error counts and raises an alert when one goes up, for example "19 → 24 reads or writes it could not recover". This covers drives read over SSH and disks Proxmox reads itself. The count is compared with the last 7 days, survives restarts, and is announced at most once a day per drive.
- The drive tables show the growth, such as "+5 this week", under the count.
- Fixed: drive health alerts could be closed and raised again when Lumina restarted.

**Watching another Lumina**
- Fixed: notes (info) from the other Lumina were shown as warnings. They now keep their own level.

**Privacy**
- Fixed: visitors who are not signed in could see drive serial numbers in the drive health data, in the names of its alerts, and on the card of another Lumina. This was the case since 1.28.0.

## 1.28.3 — 2026-12-18
- Pages load faster over slow links such as a VPN. The app is now sent compressed, 161 KB instead of 651 KB, and the browser keeps it for a year instead of checking it again on every load. A new version has new file names, so an update is still picked up straight away.

## 1.28.2 — 2026-12-18
- When drive health cannot be read, visitors who are not signed in now see why, for example that the server does not accept Lumina's key yet, without the server's address. It used to say "Could not read the drives: Could not read the drives".

## 1.28.1 — 2026-12-17
**Devices page on a wide screen**
- Closed devices are now tiles side by side: three across on a laptop, four on a large screen, one column on a phone. Each tile has the name, the status line with how fresh it is, and the device's alerts as a short list. Seven devices fit on one 1920 × 1080 screen, where they used to be full-width bars that were mostly empty.
- An opened device takes the whole row, as before.
- Signed in as an admin, a closed tile shows only Refresh and Edit. Pause, Protect, Move and Remove appear when you open the device.

**README**
- The feature list and status are up to date: iLO 5, drive health behind RAID, the Proxmox host panel and guest details, and which modules run against real hardware. Email notifications and two-factor sign-in are no longer listed as "not built yet".

## 1.28.0 — 2026-12-17
**Drive health behind a hardware RAID controller**
- A RAID controller keeps each drive's own health counters to itself: the iLO only says OK or failed, and Proxmox only sees the RAID volume. Lumina can now read them from the server over SSH. Give the iLO device the server's address and paste the setup it shows on the server once.
- The setup installs a small read-only script and adds Lumina's own key so that it can only run that script (a forced command with `restrict`), only from Lumina's address. Lumina makes the key itself on first use.
- The iLO card gets a Drive health section: for each bay, hours powered on, temperature, bad sectors, reads and writes the drive could not recover, and data read and written. It is read every 30 minutes and with Read now. When a reading fails, the card says why and keeps the last good numbers.
- A drive with ten or more bad sectors or unrecoverable errors raises a warning, even while the controller still calls it OK. A drive with a few raises an info alert, and a drive whose own health check fails is critical.
- On the Proxmox card, a hardware RAID volume points to the iLO card for its drives' health.
- The installer adds `openssh-client`.

## 1.27.0 — 2026-12-17
**Proxmox**
- Each host has a full-width panel with four parts: processor, memory, disks and software. Memory splits what programs use from the ZFS cache, which Proxmox counts as used but hands back when needed. On a ZFS host the RAM figure was too high, and now it isn't: on the Overview, in the device summary, in the memory history and for the "almost out of memory" alert.
- The memory part also shows swap (in amber once half is used) and how much KSM saves by sharing identical pages. The disks part shows IO delay, and the processor and disks parts show how often something had to wait for them.
- The software part shows the running kernel and how many updates are waiting. When a newer kernel is installed it says a restart is needed and raises an info alert. It also shows when the web certificate runs out (a warning two weeks before) and whether there is a subscription. A new Updates section lists the waiting packages, marking kernels.
- Each guest row shows its address, how full its disk is and its disk and network traffic over the last minute. A container reports its own disk use; a VM's comes from the QEMU guest agent and includes all its filesystems. A VM's row also shows how much host memory it really takes. Guests with snapshots get a tag, in amber when the oldest is over 30 days.
- Click a guest's name to open its details: every address, each filesystem with a bar, its snapshots with dates and notes, and its traffic. The Virtual machines heading counts guests that are in no backup job. The Node column is left out when there is only one host.
- Disks (SMART) has new columns: time powered on, temperature, bad sectors and data written. A disk with bad sectors raises an info alert, or a warning from ten.

**iLO**
- Lumina now signs in to the iLO once and keeps that session. Before, every request carried the password, so the iLO logged a login and a logout every minute and lost its real events within hours.
- The iLO event log shows the newest entries. iLO 4 keeps the oldest first, 30 to a page, and Lumina used to read only the first page, so the list stopped at old entries.
- Times in the iLO's logs are corrected when its clock is wrong. An info alert says by how much, and spots a clock set to local time while its time zone is UTC. The "recent hardware log entry" alert uses the corrected time too.
- Processors show their real speed (2.0 GHz rather than the socket's 4.0 GHz limit) and their cache size. Memory shows the speed the modules run at when they are rated differently, and the memory mode. The table column is now called "Rated speed".
- Firmware lists every part the iLO knows, with where it sits: System ROM and its backup, iLO, Smart Array, network card, both power supplies, the storage battery and more.
- Power supplies: redundancy is noted, and a supply idling at a few watts is marked as standby. Mismatched supplies are flagged. The server panel also says what the server does when power comes back after a cut.
- A controller in HBA mode is explained: the drives go straight to the operating system, so no RAID volumes are listed. Fans are shown as a compact strip.
- A new iLO settings section, for signed-in users only, lists what is worth changing: no time server, the iLO's own self-signed certificate, IPMI over the network turned on, the SNMP community "public", and any mounted image.
- Anonymous viewers are not shown guest addresses, snapshot names and notes, kernel and package versions, or the iLO's settings.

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
