# Lumina security assessment

Scope: the Lumina server and web UI, its installer and service configuration, and its dependencies. Method: dependency audit, code
review, a scripted attack suite against throw-away HTTPS copies of the server (a permission matrix generated from the real route list,
injection payloads, cross-site posts, and an XSS payload rendered in a real browser; `tests/security.test.mjs` repeats it for every
release), and a review of the installed service. Not covered: Proxmox, iLO and Cloudflare themselves, denial of service, and the Docker
image.

## Fixed during the assessment

| Severity | Finding | Fix |
|---|---|---|
| High | `@fastify/static` 8.3.0 had 4 advisories (one high: route-guard bypass via path traversal) | Upgraded; `pnpm audit` is clean |
| High | On a fresh install the first visitor could claim the admin account | One-time setup code, printed by the installer and required to create the first admin, skip setup, or restore |
| Medium | Anonymous viewers could see logs, serial numbers, MAC addresses, internal URLs and raw error text | Redacted for anonymous HTTP and websocket clients |
| Medium | TLS to self-signed devices (Proxmox, iLO, Kuma) was unverified, allowing LAN impersonation | Optional certificate pinning with a "Detect from the device" button; devices without it are listed under *Worth doing* |
| Medium | Service ran with broad privileges | Dedicated `lumina` user, root-owned code, strict sandbox: `systemd-analyze security` 5.3 MEDIUM to 1.5 OK |
| Medium | Module credentials were stored in plaintext | AES-256-GCM at rest (key file 0600); passwords hashed with scrypt |
| Low | Database and key could be world-readable on non-systemd installs | Server forces umask 077 |
| Low | API responses cacheable; `/health` revealed counts; no server-side cross-site check; sign-in check keyed on raw URL text | `Cache-Control: no-store`; minimal `/health`; cross-origin state changes refused; check also uses the matched route |

## Verified as working

Encoded-path and traversal bypass attempts, SQL injection, prototype pollution, stored XSS (rendered as text, no execution), cross-site
POST and form-style content types, request size limits, error and stack leakage, cookie flags (`HttpOnly`, `SameSite=Lax`, `Secure` over
HTTPS), brute-force lockout, logout, websocket origin checks, TLS 1.2/1.3 only, HTTP-to-HTTPS redirect with hostile `Host` headers, no
passwords or tokens in logs, and the right 401 or 403 on every API route for anonymous and operator users.

## Found later (review of 1.36.0, fixed in 1.37.0)

| Severity | Finding | Fix |
|---|---|---|
| High | **Certificate pinning did not protect.** In all versions before 1.37.0 a device that showed another certificate than the pinned one was still read, and got the password or token. | The certificate is compared before anything is sent, on every connection; a test sends the wrong one to each kind of client. If you relied on pinning in a network you do not trust, change the passwords and tokens Lumina uses. |
| Medium | Visitors could read internal addresses in the details of some alerts (checks, monitors) | Details are shown only for kinds of alerts that are known to hold plain figures, so a new kind is safe without anybody remembering it |
| Low | Behind a tunnel or reverse proxy, ten wrong passwords by a stranger closed the sign-in for everybody for ten minutes | People are kept apart by the address the proxy names, with a limit for all of them together |

## What later features added, and how they are kept safe

| Feature | What could go wrong | What prevents it |
|---|---|---|
| Notifications to a browser or phone | A signed-in user gives an address of their choice, and Lumina sends requests to it | Only the known push services of Google, Mozilla, Apple and Microsoft, over HTTPS |
| | The push service reads the alerts | Encrypted for the one browser (RFC 8291); address, keys and Lumina's signing key are encrypted at rest and never sent out again |
| | *I know* on a notification works without a sign-in | The notification carries a code only this Lumina can make, good for that one alert and that one device, until the device is removed; it can acknowledge and nothing else |
| Nightly copies | A copy leaks secrets | Readable by Lumina's user only; passwords in it stay encrypted with the key that is kept next to the live database |
| | Going back to a file from elsewhere | Only names Lumina made itself, in its own folder |
| Sign of life | The address holds a key | Stored encrypted; the page and the audit log show only the host |
| Looking for new versions | Tells others about the installation | Off by default; two plain downloads without any detail; what comes back is shown as text and never run |
| Time limits for VMs | Lumina suspends or deletes the wrong VM | Deleting needs an admin who types its name, and works only when its time and its grace period are over and it is off. Right before either, Proxmox is asked for its hardware ID, so a number that was given to another VM is left alone |
| | Lumina's token may do more than before | View-only stays the default. The commands add one role for the VM or VMs you choose and keep what is there; deleting is a choice of its own. Whoever gets hold of such a token can stop those VMs, so give it to as few as you need |
| | Lumina does something inside a VM | Only to set its clock after it slept, and only when that is ticked at its time limit or somebody wakes it in Lumina. Proxmox 9.3 and newer do it themselves, without any further right. On older ones it is one fixed command (`date`, or `Set-Date` on Windows) in which only the time changes. That takes a right with which the token could run any command in the VM (`VM.Monitor`, from Proxmox 9.0 `VM.GuestAgent.Unrestricted`), so it is never in the usual commands: it is a choice of its own, off by default, and the dialog says what it allows. Each time is in the audit log |
| | Somebody else uses it | Admins only, never through an access token; *Protect* switches it off for a device; every step is in the audit log |
| | The project or the owner's address is seen by strangers | Signed-in people and the messages only, never visitors |
| | Lumina sends mail to addresses somebody typed | Admins only, five for each VM. An address is checked before it is stored, so nothing else can get into the mail. Every mail is in the audit log |
| `/api/metrics`, `/api/report` | Visitors learn more than before | The same figures as the charts and the alert list they can see; suggestions about weak points are for signed-in users only |

## Worth checking on your own installation

- Turn public viewing off (Settings, General) if Lumina can be reached from the internet, or put a sign-in such as Cloudflare Access in front of it.
- Give Lumina accounts of its own on every device, with no more rights than the README names. *Worth doing* on the Maintenance page points out a Proxmox token that may do too much.
- "Open access" (skipping the setup) lets anyone on the network control everything. Creating an admin account ends it.
- Switch on two-factor sign-in for admins (Settings, My account). It is optional.
- Keep the machine Lumina runs on as you would any server: key-only SSH, a firewall that lets in only what you use, and automatic security updates.
