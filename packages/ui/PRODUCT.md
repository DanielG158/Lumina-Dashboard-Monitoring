# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **The owner, at a desk.** Runs a homelab and a small office setup. Checks Lumina on a monitor or laptop and acts: starts and stops VMs, deals with alerts, changes settings, adds devices.
- **A wall or TV screen.** Lumina is left on all day. People glance at it from across the room and need to know within a second or two whether anything is wrong.
- **Office colleagues.** Non-technical people who view it without logging in. They need plain language, not error codes.
- **The owner on a phone.** Checks alerts and status away from home.

## Product Purpose

One place that shows whether a homelab's servers, network and power are healthy, raises alerts when they are not, and lets signed-in users do everyday actions (start a VM, power a server on, take a snapshot) without opening five different tools. Success means problems are seen early, understood by anyone who looks, and fixed from one screen.

## Positioning

A self-hosted, open-source dashboard built to stay on a screen all day: the Overview fits one screen with no scrolling at any size, scales its text for a wall display, protects against burn-in, and greys out with an explicit message when its data goes stale instead of showing old numbers. It combines monitoring with safe actions (typed-name confirmation, per-instance Protect) across Proxmox, HP iLO, UPS, Uptime Kuma, Cloudflare, network checks and other Lumina sites.

## Operating Context

- Runs on a Debian/Ubuntu VM or LXC on the user's own network, served over HTTPS with a self-signed certificate by default.
- Viewed from desk browsers, an always-on TV in TV mode, and phones.
- Anonymous viewing on the local network is allowed and must stay; operators and admins sign in for actions. Two-factor sign-in is optional, never forced.
- A home instance and an office instance; each can show the other through "Another Lumina".

## Capabilities and Constraints

- Pages: Overview, Devices, Alerts, Maintenance, Energy, Network, Settings, plus setup and sign-in screens.
- Integrations: Proxmox VE (nodes, guests, storage, ZFS, backups, forecasts), HP iLO 4, apcupsd UPS, Uptime Kuma, Cloudflare tunnels/DNS, ping/TCP/DNS/web checks, SNMP, speed tests, other Lumina sites.
- Alerts with acknowledge, maintenance windows, scheduled actions, time limits for VMs, notifications (email, Discord, Slack, Telegram, ntfy, webhook), energy cost with tariffs.
- Hard constraints: the Overview fits one screen without scrolling at every size; no-login viewing stays; dark and light themes must both work; a strict Content Security Policy (no external fonts or scripts at runtime unless bundled); React 19 + Vite, plain CSS in `src/styles.css`.
- Terminology: say "device", not "instance", in user-facing text.

## Brand Commitments

- The name **Lumina** and the logo in `docs/brand/` (repository root) are kept.
- Everything else visual (colours, typefaces, layout style, components) is open to replacement. The user explicitly asked that the UI must not look generic or AI-made.

## Evidence on Hand

- Real device data on the home instance (7 devices); the test suite's fake APIs for screenshots.
- No testimonials, customers or benchmarks exist; do not invent any.

## Product Principles

1. Readable from across the room: status first, detail on demand.
2. Plain language for anyone who looks; raw technical detail stays one hover or click away.
3. Never show stale data as if it were live.
4. Dangerous actions are deliberate; viewing is effortless.
5. One screen, no scrolling, on the Overview.

## Accessibility & Inclusion

Status must never rely on colour alone (wall viewers at a distance, colour-blind users). Text must stay legible at TV distance and on phones.
