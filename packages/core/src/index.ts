import { hostname, networkInterfaces, uptime as osUptime } from "node:os";
import Fastify from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { Server as SocketServer } from "socket.io";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { X509Certificate, createPrivateKey, randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { z } from "zod";
import proxmox from "@lumina/module-proxmox";
import apcupsd from "@lumina/module-apcupsd";
import ilo4 from "@lumina/module-ilo4";
import iloSnmp from "@lumina/module-ilo-snmp";
import luminaRemote from "@lumina/module-lumina-remote";
import netcheck from "@lumina/module-netcheck";
import omada from "@lumina/module-omada";
import tplinkRouter from "@lumina/module-tplink-router";
import snmpModule from "@lumina/module-snmp";
import cloudflare from "@lumina/module-cloudflare";
import uptimeKuma from "@lumina/module-uptime-kuma";
import { openDb } from "./db.js";
import { ModuleRegistry } from "./registry.js";
import { checkup, withoutHidden } from "./checkup.js";
import { DEFAULT_REPORT, buildReport, periodText, reportDue, reportPeriod, reportText, type Report, type ReportSettings } from "./report.js";
import { AlertEngine, HABIT_DAYS, muteEntry, needsSomeone } from "./alerts.js";
import { MetricsRecorder, RANGES, clockOffset } from "./metrics.js";
import { DailyStats, addDays, buildSummary, buildUptime, dayOf, dayStart } from "./daily.js";
import { CHANNEL_TYPES, deliver } from "./notify.js";
import { createNotifier } from "./notifier.js";
import { createReminders, parseAddresses } from "./email.js";
import { PushGone, ackCode, allowedEndpoint, sendPush, vapidKeys } from "./push.js";
import { loadTls, startHttpRedirect } from "./tls.js";
import { redactState, forViewer } from "./redact.js";
import { sha256 } from "./crypto.js";
import { Maintenance } from "./maintenance.js";
import { Scheduler, nextRun } from "./scheduler.js";
import { EVENING, LimitBody, Limits, SpanQuery, limitDates, type SeenGuest } from "./limits.js";
import { createLetters } from "./letters.js";
import { findDoubles, EnergySettingsSchema, MAX_CUSTOM_DAYS, RANGE_NAMES, computeEnergy, formatMoney, linkServers, listSources, loadEnergySettings, rawKwhBetween, rollupEnergy } from "./energy.js";
import { forecastConditions, forecastStorage, type StorageForecast } from "./forecast.js";
import { checkSetupCode, clearSetupCode, ensureSetupCode, setupCodeRequired } from "./setup-code.js";
import { connect as tlsConnect } from "node:tls";
import { ensureSshKey, parseSshTarget, isFingerprint, smartSetup, sourceAddressFor, twinVolumes, type AlertCondition, type DeviceHistory } from "@lumina/sdk";
import { DEFAULT_CONFIG, applyPendingRestore, dataDir, dbPath, ensureDataDir, envOverrides, loadServerConfig, quarantineConfig, readFileConfig, restartSupported, saveFileConfig } from "./config.js";
import { createBackup, openBackup, stageRestore, type BackupBundle } from "./backup.js";
import { DEFAULT_COPIES, beat, copyDue, exposition, listCopies, lookForUpdate, makeCopy, newer, room, selfConditions, stageCopy, vitals, type Beat, type CopySettings, type UpdateInfo } from "./selfcare.js";
import { EscalationBody, QuietHoursBody, createEscalation, createQuietGate, escalation, quietHours } from "./rules.js";
import { PUBLIC_PATHS, clientIp, createAuth, parseCookies, registerAuthRoutes, requireRole, sessionCookie } from "./auth.js";

process.umask(0o077); // everything Lumina writes (database, key, certificates, config) is private to its own user
ensureDataDir();
const restoredFrom = applyPendingRestore();
const DB_PATH = dbPath();
const serverConfig = loadServerConfig();
const PORT = serverConfig.port;
const VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
const UI_DIR = resolve(process.env.LUMINA_UI_DIR ?? fileURLToPath(new URL("../../ui/dist", import.meta.url)));

let tls: ReturnType<typeof loadTls> = null;
try {
  tls = loadTls(serverConfig, dataDir(), { info: (o, m) => console.log(m, JSON.stringify(o)) });
} catch (err) {
  console.error("Could not set up HTTPS:", err instanceof Error ? err.message : err);
  if (quarantineConfig()) console.error("The saved server settings were set aside; Lumina will start with defaults.");
  process.exit(1);
}
// With TLS on, Fastify serves HTTPS directly; the cast keeps the rest of the code on the common FastifyInstance type.
const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" }, forceCloseConnections: true, ...(tls ? { https: { key: tls.key, cert: tls.cert } } : {}) }) as unknown as FastifyInstance;
await app.register(rateLimit, { max: 600, timeWindow: "1 minute" });

const store = openDb(DB_PATH);
{
  // a nightly copy has no chart history; it is taken along from the database that was in use before
  const mark = join(dataDir(), "restore", "keep-history");
  if (existsSync(mark)) {
    try { if (restoredFrom) store.adoptHistory(join(restoredFrom, "lumina.db")); } catch (err) { console.error("The chart history could not be taken along:", err instanceof Error ? err.message : err); }
    rmSync(mark, { force: true });
  }
}

const muteUntil = () => store.settings.get<Record<string, number>>("muteUntil", {});
/** `until` is in seconds; null means until someone unmutes it. */
function setMuteUntil(entry: string, until: number | null) {
  const all = { ...muteUntil() };
  if (until === null) delete all[entry]; else all[entry] = until;
  store.settings.set("muteUntil", all);
}
const settings = () => ({
  sessionIdleMinutes: store.settings.get("sessionIdleMinutes", 480),
  alertConfirmPolls: store.settings.get("alertConfirmPolls", 2),
  metricsRetentionDays: store.settings.get("metricsRetentionDays", 31),
  forecastWarnDays: store.settings.get("forecastWarnDays", 14),
  eventRetentionDays: store.settings.get("eventRetentionDays", 365),
  siteName: store.settings.get<string>("siteName", ""),
  // a mute with an end time stops counting once that time has passed
  muted: store.settings.get<string[]>("muted", []).filter((m) => !((muteUntil()[m] ?? Infinity) <= Date.now() / 1000)),
  publicView: store.settings.get("publicView", true),
});
// "Skip setup": until the first account exists, everyone is treated as an admin. Creating any account ends it.
const openAccess = () => store.settings.get("openAccess", false) && store.users.count() === 0;
const OPEN_USER = { id: 0, username: "open-access", role: "admin" as const };
const auth = createAuth(store, () => settings().sessionIdleMinutes);

const io = new SocketServer(app.server, {
  allowRequest: (req, cb) => {
    const origin = req.headers.origin;
    let same = !origin;
    if (origin) {
      try { same = new URL(origin).host === req.headers.host; } catch { same = false; }
    }
    cb(null, same);
  },
  // The state of a device is text that repeats itself: packed, it is a sixth. (Nothing is kept between messages, which costs the most memory.)
  perMessageDeflate: { threshold: 4096, zlibDeflateOptions: { level: 4 }, serverNoContextTakeover: true, clientNoContextTakeover: true, concurrencyLimit: 4 },
});
io.use((socket, next) => {
  try {
    const session = auth.authenticate(socket.request.headers.cookie);
    if (session) { socket.data.user = session.user; socket.data.cookie = socket.request.headers.cookie; }
    else if (!settings().publicView && !openAccess()) return next(new Error("unauthorized"));
    void socket.join((session || openAccess()) ? "auth" : "anon");
    next();
  } catch {
    next(new Error("unauthorized"));
  }
});
// A live connection outlives the sign-in that opened it. Once a minute, connections whose session has ended (sign-out, expiry,
// password change, deleted account) are closed; the page reconnects by itself and then gets only what an anonymous viewer may see.
const socketCheck = setInterval(() => {
  for (const socket of io.of("/").sockets.values()) {
    if (!socket.rooms.has("auth")) continue;
    const ok = socket.data.cookie ? auth.stillValid(socket.data.cookie as string) : openAccess();
    if (!ok) socket.disconnect(true);
  }
}, 60_000);
app.addHook("onClose", (_, done) => void io.close(() => done()));

const audit = (req: FastifyRequest, action: string, target: string | null = null, detail: string | null = null, user: string | null = null) =>
  store.audit.add(user ?? req.user?.username ?? null, action, target, detail, clientIp(req));

const registry = new ModuleRegistry(io, app.log);
registry.memoryOf = (id) => ({ get: (key) => store.memory.get(id, key), set: (key, value) => { store.memory.set(id, key, value); } });
registry.noteOf = (id) => (action, about, detail) => { store.audit.add("Lumina", action, `${id}/${about}`, detail.slice(0, 300), null); };
for (const mod of [proxmox, apcupsd, ilo4, cloudflare, uptimeKuma, luminaRemote, netcheck, snmpModule, omada, tplinkRouter, iloSnmp]) registry.register(mod);
registry.redact = redactState;

const notifier = createNotifier(store, app.log, { active: () => engine.active(), blocks: (s) => gate.blocks(s), timezone: () => siteTz(), told: (ch, n) => letters.told(ch, n) });
/** Mails to the owners of VMs with a time limit, with a copy to the admins. */
const letters = createLetters(store, app.log, (id) => registry.resend(id), (s) => new Intl.DateTimeFormat("en-GB", { timeZone: siteTz() ?? undefined, day: "numeric", month: "long", year: "numeric" }).format(s * 1000));
const maintenance = new Maintenance(store, io);
/** The time zone people mean when they type a time (reminders, quiet hours) without naming one: the Energy page's, else the server's. */
const siteTz = () => store.settings.get<{ timezone?: string | null } | null>("energy", null)?.timezone || null;
// Quiet hours sit in front of every ordinary message (alerts and scheduled actions); escalations go to their own channels.
const gate = createQuietGate(store, (n) => notifier.send(n), () => engine.active(), siteTz);

// Alert dependencies: "this device sits behind that one" (stored as device -> the one it depends on).
const dependsOn = () => store.settings.get<Record<string, string>>("dependsOn", {});
const setDependsOn = (map: Record<string, string>) => { store.settings.set("dependsOn", map); io.emit("instances:reordered"); };
/** Why this choice of parent can't be saved (null: it can). */
function dependencyProblem(id: string, parent: string): string | null {
  if (parent === id) return "A device can't depend on itself";
  if (!store.instances.get(parent)) return `There is no device called "${parent}"`;
  const map = dependsOn();
  for (let cur: string | undefined = parent, n = 0; cur && n < 64; cur = map[cur], n++) if (cur === id) return `${parent} already depends on ${id}, so ${id} can't depend on it`;
  return null;
}
/** A device that is asked every two seconds must not turn a flicker into two messages: how long a problem has to last, and to be gone. */
const CONFIRM_S = Number(process.env.LUMINA_CONFIRM_SECONDS ?? 20), CLEAR_S = Number(process.env.LUMINA_CLEAR_SECONDS ?? 30);
const engine = new AlertEngine(store, io, (n) => gate.send(n), () => ({ confirmPolls: settings().alertConfirmPolls, muted: settings().muted, confirmSeconds: CONFIRM_S, clearSeconds: CLEAR_S }), (id) => maintenance.activeFor(id), {
  parentOf: (id) => dependsOn()[id] ?? null,
  childrenOf: (id) => Object.entries(dependsOn()).filter(([, p]) => p === id).map(([c]) => c),
  failing: (id) => registry.health(id)?.failing ?? false,
  // long enough for the device it depends on to fail a poll too: two of its intervals, between 30 s and 5 min
  graceSec: (id) => {
    const parent = dependsOn()[id];
    const ms = (parent && registry.health(parent)?.intervalMs) || 30_000;
    return Math.min(300, Math.max(30, Math.round((2 * ms) / 1000)));
  },
});
const escalate = createEscalation(store, () => engine.active(), (n) => notifier.escalate(n), gate);

// Storage forecasts are derived from history, so the core (not a module) adds the matching alerts.
let forecastCache: { at: number; list: StorageForecast[] } = { at: 0, list: [] };
const forecasts = () => {
  if (Date.now() - forecastCache.at > 600_000) forecastCache = { at: Date.now(), list: forecastStorage(store) };
  return forecastCache.list;
};
const metrics = new MetricsRecorder(store);
const daily = new DailyStats(store, siteTz);

const protectedSet = () => new Set(store.settings.get<string[]>("protected", []));
registry.isProtected = (id) => protectedSet().has(id);

// Time limits of VMs: suspended when their time is over, and never deleted unless an admin says so (see limits.ts).
type SeenProxmox = { listed?: boolean; nodes?: { node: string; uptime?: number }[]; guests?: (SeenGuest & { type?: string; template?: boolean; node?: string })[] } | null;
const limits = new Limits({
  store,
  guests: (id) => {
    const s = registry.state(id), d = s?.data as SeenProxmox;
    if (!s?.enabled || s.status !== "connected" || !d || d.listed === false) return null;
    return { at: Math.floor((s.okAt ?? 0) / 1000), list: (d.guests ?? []).filter((g) => g.type === "qemu" && !g.template).map((g) => ({ ...g, hostUp: d.nodes?.find((n) => n.node === g.node)?.uptime ?? null })) };
  },
  control: (id) => registry.guestsOf(id),
  locked: (id) => registry.isProtected(id),
  inMaintenance: (id) => maintenance.activeFor(id) !== null,
  tz: () => siteTz(),
  ownMacs: () => Object.values(networkInterfaces()).flatMap((l) => (l ?? []).filter((a) => !a.internal).map((a) => a.mac)),
  tell: (n) => gate.send(n),
  mail: { admins: () => letters.admins(), queue: (m) => { letters.queue(m); void letters.flush(); }, drop: (id, vmid) => letters.drop(id, vmid) },
  refresh: (id) => registry.refresh(id),
  changed: (id) => { registry.resend(id); io.emit("alerts:changed"); },
  close: (id, prefix) => engine.closeQuietly(id, [prefix]),
  log: app.log,
});
registry.enrich = (id, moduleId, data) => (moduleId === "proxmox" ? limits.enrich(id, data) : data);

// When most devices stop answering in the same moment, the likely cause is this Lumina's own network (a router restart, a
// cable), not every device at once. Then one alert says so, and no new "unreachable" alert is raised per device until it is over.
const SITE = "This Lumina";
/** Names Lumina uses for its own alerts (electricity budget, its own network); no device may be called that. */
const RESERVED_NAMES = new Set(["lumina", "this lumina"]);
const unreachableNow = new Set<string>();
let outage = false;
/** what is wrong with Lumina itself: its disk, its nightly copy, its certificate (looked at once a minute, see careFor) */
let aboutLumina: AlertCondition[] = [];
function massOutage(down: number, total: number): boolean {
  return total >= 3 && down >= 3 && down * 2 >= total;
}

registry.onPoll = (info) => {
  if (info.status === "disconnected") unreachableNow.add(info.instanceId); else unreachableNow.delete(info.instanceId);
  const enabledIds = registry.snapshot().filter((i) => i.enabled).map((i) => i.instanceId);
  for (const id of [...unreachableNow]) if (!enabledIds.includes(id)) unreachableNow.delete(id);
  outage = Date.now() - startedAt >= startupGraceMs && massOutage(unreachableNow.size, enabledIds.length);
  if (outage || engine.forInstance(SITE).length > 0) {
    void engine.evaluate(SITE, {
      conditions: outage ? [...aboutLumina, { key: "network-down", severity: "critical", title: `${unreachableNow.size} of ${enabledIds.length} devices stopped answering at once`, detail: "This Lumina's own network connection is the likely cause (router, switch, cable or VPN). Devices are reported one by one again when it is back." }] : aboutLumina,
      down: false, error: null,
    });
  }
  const ok = info.conditions !== null;
  if (ok) metrics.record(info.instanceId, info.metrics);
  try {
    if (ok) daily.record(info.instanceId, info.moduleId, info.readings ?? [], info.metrics);
    daily.recordPoll(info.instanceId, ok);
  } catch (err) { app.log.warn({ err, instance: info.instanceId }, "daily summary failed"); }
  if (info.moduleId === "netcheck") {
    const sp = (info.data as { speed?: { at: number; downMbps: number | null; upMbps: number | null; latencyMs: number | null; error: string | null } | null } | null)?.speed;
    if (sp?.at) store.speed.add({ instanceId: info.instanceId, ts: Math.floor(sp.at / 1000), down: sp.downMbps, up: sp.upMbps, latency: sp.latencyMs, error: sp.error });
  }
  const twins = ok && info.moduleId === "proxmox" ? twinVolumes(((info.data as { storage?: { name: string; node: string; kind: string; used: number; total: number; shared: boolean }[] } | null)?.storage) ?? []) : new Map<string, string>();
  const derived = ok && info.moduleId === "proxmox" ? forecastConditions(forecasts(), info.instanceId, settings().forecastWarnDays, twins) : [];
  const planned = ok && info.moduleId === "proxmox" ? limits.conditions(info.instanceId, (info.data as SeenProxmox)?.guests) : { conditions: [], covered: [] };
  void engine.evaluate(info.instanceId, { conditions: info.conditions ? [...info.conditions, ...derived, ...planned.conditions] : null, down: info.status === "disconnected" && !outage && Date.now() - startedAt >= startupGraceMs, error: info.error, unknown: info.unknown, covered: [...info.covered, ...planned.covered] });
};
registry.onRemoved = (id) => {
  unreachableNow.delete(id);
  engine.clearInstance(id);
  metrics.forget(id);
  daily.forget(id);
  store.speed.remove(id);
};

app.setErrorHandler((err: Error & { statusCode?: number; issues?: { path: (string | number)[]; message: string }[] }, req, reply) => {
  if (err.name === "ZodError" && err.issues) {
    return reply.code(400).send({ error: err.issues.map((i) => `${i.path.join(".") || "value"}: ${i.message}`).join("; ") });
  }
  const status = err.statusCode ?? 500;
  if (status >= 500) req.log.error({ err }, "request failed");
  return reply.code(status).send({ error: err.message });
});

// Read-only data that anonymous visitors may fetch while public viewing is on. Everything else needs a signed-in account.
/** requests made with an access token that was created with "full detail" */
const fullDetail = new WeakSet<FastifyRequest>();
const ANONYMOUS_READS = [/^\/api\/modules$/, /^\/api\/instances$/, /^\/api\/metrics$/, /^\/api\/report$/, /^\/api\/token-info$/, /^\/api\/instances\/[^/]+\/metrics$/, /^\/api\/instances\/[^/]+\/metric-keys$/, /^\/api\/instances\/[^/]+\/devices\/[^/]+\/metric(s|-keys)$/, /^\/api\/alerts$/, /^\/api\/alerts\/history$/, /^\/api\/alerts\/noisy$/, /^\/api\/speedtests$/, /^\/api\/maintenance$/, /^\/api\/energy$/, /^\/api\/forecast$/, /^\/api\/summary$/, /^\/api\/uptime$/];

app.addHook("onRequest", async (req, reply) => {
  if (req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("X-Frame-Options", "DENY");
  reply.header("Referrer-Policy", "same-origin");
  if (tls && serverConfig.hsts) reply.header("Strict-Transport-Security", "max-age=31536000");
  reply.header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; frame-ancestors 'none'");
  const path = req.url.split("?")[0];
  // Decide from the matched route as well as the raw URL, so odd encodings can never slip past the sign-in check.
  const route = req.routeOptions?.url ?? "";
  if (!(path.startsWith("/api/") || route.startsWith("/api/"))) return;
  if (req.method !== "GET" && req.method !== "HEAD" && req.headers.origin) {
    let sameSite = false;
    try { sameSite = new URL(req.headers.origin).host === req.headers.host; } catch { /* malformed origin */ }
    if (!sameSite) return reply.code(403).send({ error: "Cross-site request refused" });
  }
  if (PUBLIC_PATHS.has(path) || PUBLIC_PATHS.has(route)) return;
  const session = auth.authenticate(req.headers.cookie);
  if (session) {
    req.user = session.user;
    req.sessionHash = session.hash;
    // "signed out after eight hours without activity" also has to hold for the cookie, not only for the list of sessions here
    if (session.renew && path !== "/api/auth/logout") reply.header("set-cookie", sessionCookie(req, session.renew.token, session.renew.maxAge));
    return;
  }
  if (openAccess()) {
    req.user = OPEN_USER;
    return;
  }
  // Another Lumina reading this one: a token allows what anonymous viewing allows (or, made with "full detail", what a signed-in user sees),
  // even when public viewing is off. It is looked at first, so a valid token is recognised when public viewing is on as well.
  const bearer = /^Bearer (lum_[A-Za-z0-9_-]{20,100})$/.exec(String(req.headers.authorization ?? ""))?.[1];
  if (bearer && req.method === "GET" && ANONYMOUS_READS.some((re) => re.test(path))) {
    const t = store.tokens.find(sha256(bearer));
    if (t && t.expiresAt !== null && t.expiresAt <= Date.now() / 1000) return reply.code(401).send({ error: "This access token has expired. Create a new one on this Lumina under Settings, Access tokens." });
    if (t) {
      if (t.detail) fullDetail.add(req);
      if (!t.lastUsed || Date.now() / 1000 - t.lastUsed > 60) store.tokens.touch(t.id);
      return;
    }
  }
  if (req.method === "GET" && settings().publicView && ANONYMOUS_READS.some((re) => re.test(path))) return;
  return reply.code(401).send({ error: "Sign in to do this" });
});

const operator = requireRole("operator");
const admin = requireRole("admin");

// Right after the machine boots, the network and the DNS server may not be up yet; nothing is called unreachable until it had a chance.
// The first minutes after a boot are given 120 s of grace. LUMINA_STARTUP_GRACE_SECONDS overrides it (0 switches it off).
const startedAt = Date.now();
const startupGraceMs = Math.max(0, Number(process.env.LUMINA_STARTUP_GRACE_SECONDS ?? (osUptime() < 600 ? 120 : 0))) * 1000;
app.get("/health", async () => ({ ok: true, uptime: Math.round(process.uptime()) }));

registerAuthRoutes(app, store, auth, audit, () => settings().publicView, openAccess, { check: checkSetupCode, clear: clearSetupCode, required: () => store.users.count() === 0 && setupCodeRequired() });
if (store.users.count() === 0 && !openAccess()) ensureSetupCode((code) => console.log(`First-run setup code: ${code}`));
if (store.users.count() > 0) clearSetupCode();

app.post("/api/auth/skip-setup", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
  if (store.users.count() > 0) return reply.code(409).send({ error: "This Lumina already has accounts" });
  if (!checkSetupCode((req.body as { setupCode?: unknown } | null)?.setupCode)) return reply.code(403).send({ error: "Wrong setup code" });
  store.settings.set("openAccess", true);
  audit(req, "open-access-enabled", null, "setup skipped; everyone is an admin until an account is created", "open-access");
  return { ok: true };
});

// ---- modules & instances ---------------------------------------------------------------------------------------

app.get("/api/modules", async () => registry.list());
// A token made with "full detail" reads the same data a signed-in user sees (still read-only), so another Lumina can show it like its own.
app.get("/api/token-info", async (req) => ({ detail: fullDetail.has(req) }));
app.get("/api/instances", async (req) => {
  const deps = dependsOn();
  return registry.snapshot(!req.user && !fullDetail.has(req)).map((i) => ({ ...i, dependsOn: deps[i.instanceId] ?? null }));
});
const DependsOn = z.string().trim().min(1).max(64).nullable().optional();

const InstanceName = z.string().trim().min(1).max(64).regex(/^[^\u0000-\u001f/\\]+$/, "Name can't contain slashes or control characters").refine((n) => !RESERVED_NAMES.has(n.toLowerCase()), "That name is used by Lumina itself; pick another");
const PollSeconds = z.number().min(1).max(3600).nullable().optional();

app.post("/api/instances", { preHandler: admin }, async (req, reply) => {
  const body = z.object({ moduleId: z.string(), instanceId: InstanceName, config: z.record(z.string(), z.unknown()), pollIntervalSec: PollSeconds, dependsOn: DependsOn }).parse(req.body);
  if (store.instances.get(body.instanceId)) return reply.code(409).send({ error: `An instance named "${body.instanceId}" already exists` });
  if (body.dependsOn && body.dependsOn === body.instanceId) return reply.code(400).send({ error: "A device can't depend on itself" });
  if (body.dependsOn && !store.instances.get(body.dependsOn)) return reply.code(400).send({ error: `There is no device called "${body.dependsOn}"` });
  const intervalMs = body.pollIntervalSec ? registry.clampInterval(body.moduleId, body.pollIntervalSec * 1000) : null;
  await registry.start(body.moduleId, body.instanceId, body.config, { intervalMs });
  store.instances.save(body.instanceId, body.moduleId, body.config, { pollIntervalMs: intervalMs, enabled: true });
  if (body.dependsOn) setDependsOn({ ...dependsOn(), [body.instanceId]: body.dependsOn });
  audit(req, "instance-added", body.instanceId, body.moduleId);
  io.emit("instances:reordered");
  return reply.code(201).send({ ok: true });
});

// Secret fields are never sent back to the browser; a blank value on update keeps the stored one.
app.get("/api/instances/:id/config", { preHandler: admin }, async (req, reply) => {
  const { id } = req.params as { id: string };
  const row = store.instances.get(id);
  if (!row) return reply.code(404).send({ error: "instance not found" });
  const secrets = new Set(registry.fieldsOf(row.moduleId).filter((f) => f.type === "password").map((f) => f.key));
  const config = Object.fromEntries(Object.entries(row.config).filter(([k]) => !secrets.has(k)));
  return { moduleId: row.moduleId, config, pollIntervalSec: row.pollIntervalMs ? row.pollIntervalMs / 1000 : null, dependsOn: dependsOn()[id] ?? null };
});

app.put("/api/instances/:id", { preHandler: admin }, async (req, reply) => {
  const { id } = req.params as { id: string };
  const row = store.instances.get(id);
  if (!row) return reply.code(404).send({ error: "instance not found" });
  const body = z.object({ config: z.record(z.string(), z.unknown()), pollIntervalSec: PollSeconds, dependsOn: DependsOn }).parse(req.body);
  const problem = body.dependsOn ? dependencyProblem(id, body.dependsOn) : null;
  if (problem) return reply.code(400).send({ error: problem });
  const merged = { ...body.config };
  for (const f of registry.fieldsOf(row.moduleId)) {
    if (f.type === "password" && (merged[f.key] === undefined || merged[f.key] === "")) merged[f.key] = row.config[f.key];
  }
  const intervalMs = body.pollIntervalSec === undefined ? row.pollIntervalMs : body.pollIntervalSec ? registry.clampInterval(row.moduleId, body.pollIntervalSec * 1000) : null;
  // Switching the backup-age check off removes its alerts for good; they are closed without a "fixed" message for each.
  if (row.moduleId === "proxmox" && Number(merged.backupMaxAgeDays ?? 8) === 0 && Number(row.config.backupMaxAgeDays ?? 8) !== 0) engine.closeQuietly(id, ["backup-stale:", "backup-missing:", "backup-nojob"]);
  await registry.start(row.moduleId, id, merged, { intervalMs, enabled: row.enabled });
  store.instances.save(id, row.moduleId, merged, { pollIntervalMs: intervalMs });
  if (body.dependsOn !== undefined && (dependsOn()[id] ?? null) !== body.dependsOn) {
    const { [id]: _old, ...rest } = dependsOn();
    setDependsOn(body.dependsOn ? { ...rest, [id]: body.dependsOn } : rest);
    audit(req, "dependency-changed", id, body.dependsOn ? `depends on ${body.dependsOn}` : "depends on nothing");
  }
  audit(req, "instance-edited", id, intervalMs ? `refresh ${intervalMs / 1000}s` : null);
  io.emit("instances:reordered");
  return { ok: true };
});

// Rename: the name is how history, alerts, schedules and maintenance windows refer to an instance, so all of them are moved too.
app.put("/api/instances/:id/name", { preHandler: admin }, async (req, reply) => {
  const { id } = req.params as { id: string };
  const { name } = z.object({ name: InstanceName }).parse(req.body);
  const row = store.instances.get(id);
  if (!row) return reply.code(404).send({ error: "instance not found" });
  if (name === id) return { ok: true, name };
  if (store.instances.list().some((i) => i.instanceId.toLowerCase() === name.toLowerCase() && i.instanceId !== id)) return reply.code(409).send({ error: `An instance named "${name}" already exists` });
  metrics.flush(); // minute-by-minute history still in memory is saved under the old name first, so it moves too
  await registry.drop(id);
  daily.flush();
  store.instances.rename(id, name);
  daily.reload();
  if (protectedSet().has(id)) store.settings.set("protected", [...protectedSet()].map((x) => (x === id ? name : x)));
  const moved = (m: string) => (m.startsWith(`${id}\t`) ? `${name}\t${m.slice(id.length + 1)}` : m);
  store.settings.set("muted", settings().muted.map(moved));
  store.settings.set("muteUntil", Object.fromEntries(Object.entries(muteUntil()).map(([m, t]) => [moved(m), t])));
  setDependsOn(Object.fromEntries(Object.entries(dependsOn()).map(([c, p]) => [c === id ? name : c, p === id ? name : p])));
  engine.rename(id, name);
  await registry.start(row.moduleId, name, row.config, { intervalMs: row.pollIntervalMs, enabled: row.enabled, position: row.position });
  audit(req, "instance-renamed", id, `${id} -> ${name}`);
  io.emit("instances:reordered");
  io.emit("alerts:changed");
  io.emit("maintenance:changed");
  return { ok: true, name };
});

app.delete("/api/instances/:id", { preHandler: admin }, async (req) => {
  const { id } = req.params as { id: string };
  await registry.remove(id);
  store.instances.delete(id);
  store.settings.set("protected", [...protectedSet()].filter((x) => x !== id));
  store.settings.set("muted", settings().muted.filter((m) => !m.startsWith(`${id}\t`)));
  // what depended on it now depends on nothing (rather than on a name that might be reused later)
  setDependsOn(Object.fromEntries(Object.entries(dependsOn()).filter(([c, p]) => c !== id && p !== id)));
  audit(req, "instance-removed", id);
  io.emit("instances:reordered");
  return { ok: true };
});

// Protect: no stop, restart, shutdown or delete action can be run on this instance from Lumina (buttons, API and schedules) until an admin unlocks it.
app.post("/api/instances/:id/protected", { preHandler: admin }, async (req, reply) => {
  const { id } = req.params as { id: string };
  const { on } = z.object({ on: z.boolean() }).parse(req.body);
  if (!store.instances.get(id)) return reply.code(404).send({ error: "instance not found" });
  const set = protectedSet();
  if (on) set.add(id); else set.delete(id);
  store.settings.set("protected", [...set]);
  audit(req, on ? "instance-protected" : "instance-unprotected", id);
  io.emit("instances:reordered");
  return { ok: true, protected: on };
});

app.post("/api/instances/:id/enabled", { preHandler: admin }, async (req, reply) => {
  const { id } = req.params as { id: string };
  const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
  const row = store.instances.get(id);
  if (!row) return reply.code(404).send({ error: "instance not found" });
  await registry.start(row.moduleId, id, row.config, { enabled, intervalMs: row.pollIntervalMs });
  store.instances.setEnabled(id, enabled);
  if (!enabled) engine.clearInstance(id);
  audit(req, enabled ? "instance-enabled" : "instance-disabled", id);
  io.emit("instances:reordered");
  return { ok: true };
});

app.put("/api/instances-order", { preHandler: admin }, async (req) => {
  const { order } = z.object({ order: z.array(z.string()) }).parse(req.body);
  store.instances.setOrder(order);
  registry.setOrder(order);
  io.emit("instances:reordered", order);
  return { ok: true };
});

app.post("/api/instances/:id/refresh", { preHandler: operator }, async (req, reply) => {
  const { id } = req.params as { id: string };
  if (!registry.state(id)) return reply.code(404).send({ error: "instance not found" });
  await registry.refresh(id);
  return { ok: true };
});

app.post("/api/instances/:id/actions/:action", { preHandler: operator }, async (req, reply) => {
  const { id, action } = req.params as { id: string; action: string };
  const info = registry.actionInfo(id, action);
  if (!info) return reply.code(404).send({ error: registry.state(id) ? `"${action}" is not available on ${id} (is it paused?)` : "instance not found" });
  if (info.minRole === "admin" && req.user!.role !== "admin") return reply.code(403).send({ error: "This action needs the admin role" });
  const result = await registry.runAction(id, action, req.body ?? {});
  audit(req, info.dangerous ? "action-dangerous" : "action", `${id}/${action}`, JSON.stringify(req.body ?? {}).slice(0, 300));
  if (info.plannedDowntimeMinutes) {
    // Taking something down on purpose should not page anyone: its own alerts are muted for a while (it can be ended early).
    // Only that device: a real failure somewhere else must still be reported.
    maintenance.startNow({ scope: [id], minutes: info.plannedDowntimeMinutes, name: `Planned: ${info.label}`, note: `Opened automatically by ${id}/${action}`, createdBy: req.user!.username });
    audit(req, "maintenance-auto", id, `${info.plannedDowntimeMinutes} min after ${action}`);
  }
  return { ok: true, result };
});

let rolledAt = 0;
app.get("/api/instances/:id/metrics", async (req, reply) => {
  const { id } = req.params as { id: string };
  const q = req.query as { keys?: string; range?: string };
  const range = RANGES[q.range ?? "1h"];
  if (!range) return reply.code(400).send({ error: "range must be one of " + Object.keys(RANGES).join(", ") });
  const keys = q.keys ? q.keys.split(",").filter(Boolean).slice(0, 40) : store.metrics.keys(id);
  const since = Math.floor(Date.now() / 1000) - range.seconds;
  const series: Record<string, [number, number, number, number][]> = {};
  const perDay = range.bucket === 86_400;
  if (perDay && Date.now() - rolledAt > 10 * 60_000) { rolledAt = Date.now(); store.metrics.rollDays(Math.floor(rolledAt / 1000), clockOffset(siteTz())); } // today so far
  for (const k of keys) series[k] = (perDay ? store.metrics.days(id, k, since, clockOffset(siteTz())) : store.metrics.query(id, k, since, range.bucket)).map((r) => [r.t, r.v, r.lo, r.hi]);
  return { range: q.range ?? "1h", since, series };
});

// The Summary page: lowest, average and highest of every reading per day, with problems and failed checks per device.
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");
app.get("/api/summary", async (req, reply) => {
  const q = z.object({ from: Day.optional(), to: Day.optional() }).safeParse(req.query);
  if (!q.success) return reply.code(400).send({ error: q.error.issues.map((i) => i.message).join("; ") });
  const tz = siteTz();
  const today = dayOf(Date.now(), tz);
  const to = q.data.to ?? q.data.from ?? today;
  const from = q.data.from ?? to;
  if (from > to) return reply.code(400).send({ error: "from must not be after to" });
  if (from < addDays(to, -366)) return reply.code(400).send({ error: "at most a year at a time" });
  daily.flush();
  const instances = store.instances.list().map((i) => ({ instanceId: i.instanceId, moduleId: i.moduleId }));
  return { ...buildSummary({ store, from, to, tz, instances, active: engine.active() }), today, generatedAt: Date.now() };
});

// How often the network checks were answered, day by day.
app.get("/api/uptime", async (req) => {
  const { days } = z.object({ days: z.coerce.number().int().min(1).max(366).default(30) }).parse(req.query);
  daily.flush();
  const to = dayOf(Date.now(), siteTz()), from = addDays(to, 1 - days);
  return { from, to, checks: buildUptime(store, from, to, new Set(store.instances.list().filter((i) => i.moduleId === "netcheck").map((i) => i.instanceId))) };
});

app.get("/api/instances/:id/metric-keys", async (req) => store.metrics.keys((req.params as { id: string }).id));

// A device of another Lumina keeps its history there; what a chart here asks for is passed on, read-only. Only for devices that are shown
// to whoever asks: everything for signed-in users, and for visitors where an admin switched that on.
async function farHistory<T>(req: FastifyRequest, reply: FastifyReply, ask: (h: DeviceHistory, device: string) => Promise<T>) {
  const { id, device } = req.params as { id: string; device: string };
  const d = registry.state(id)?.data as { remote?: { instanceId: string }[]; visitors?: boolean } | null | undefined;
  const history = registry.historyOf(id);
  if (!history || !(req.user || d?.visitors === true) || !d?.remote?.some((x) => x.instanceId === device)) return reply.code(404).send({ error: "No such device" });
  try {
    return await ask(history, device);
  } catch (err) {
    req.log.warn({ err }, "history of a device of another Lumina");
    return reply.code(502).send({ error: "The other Lumina did not answer" });
  }
}
app.get("/api/instances/:id/devices/:device/metric-keys", async (req, reply) => farHistory(req, reply, (h, device) => h.keys(device)));
app.get("/api/instances/:id/devices/:device/metrics", async (req, reply) => {
  const q = req.query as { keys?: string; range?: string };
  const range = q.range ?? "1h";
  if (!Object.hasOwn(RANGES, range)) return reply.code(400).send({ error: "range must be one of " + Object.keys(RANGES).join(", ") });
  const keys = String(q.keys ?? "").split(",").filter((k) => k && k.length <= 200).slice(0, 40);
  if (!keys.length) return reply.code(400).send({ error: "keys is missing" });
  return farHistory(req, reply, (h, device) => h.series(device, keys, range));
});

// ---- alerts & notifications ------------------------------------------------------------------------------------

// Access tokens: let another Lumina (or a script) read what an anonymous visitor can see (or, with "full detail", what a signed-in user sees), without public viewing being on.
app.get("/api/tokens", { preHandler: admin }, async () => store.tokens.list());
app.post("/api/tokens", { preHandler: admin }, async (req) => {
  const { name, detail, days } = z.object({ name: z.string().trim().min(1).max(60), detail: z.boolean().default(false), days: z.number().int().min(1).max(3650).nullable().default(null) }).parse(req.body);
  const token = `lum_${randomBytes(24).toString("base64url")}`;
  const expiresAt = days ? Math.floor(Date.now() / 1000) + days * 86400 : null;
  const id = store.tokens.create(name, sha256(token), req.user?.username ?? null, detail, expiresAt);
  audit(req, "token-created", name, [detail ? "full detail" : "", days ? `expires in ${days} days` : "never expires"].filter(Boolean).join(", "));
  return { id, name, token, detail, expiresAt };
});
app.delete("/api/tokens/:id", { preHandler: admin }, async (req, reply) => {
  const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
  if (!store.tokens.delete(id)) return reply.code(404).send({ error: "No such token" });
  audit(req, "token-revoked", String(id));
  return { ok: true };
});

// Anonymous viewers (and normal access tokens) see that something is wrong and where, but not raw error text (it names internal
// addresses) and not keys built from serial numbers. Full-detail tokens and signed-in users see everything.
const seesAll = (req: FastifyRequest) => Boolean(req.user) || fullDetail.has(req);

app.get("/api/alerts", async (req) => {
  // how often each one came up lately and how long it usually lasted: the difference between "again" and "never seen before"
  const since = Math.floor(Date.now() / 1000) - HABIT_DAYS * 86400;
  const active = engine.active().map((a) => ({ ...a, habit: { ...store.events.habit(a.instanceId, a.key, since), days: HABIT_DAYS } }));
  const recent = store.events.recent(100);
  const covered = engine.coveredNow();
  return seesAll(req)
    ? { active, recent, covered, muted: settings().muted, muteUntil: muteUntil() }
    : {
        active: active.map((a) => forViewer({ ...a, acknowledged: a.acknowledged && { ...a.acknowledged, by: "" } })), recent: recent.map(forViewer),
        covered: covered.map((c) => ({ instanceId: c.instanceId, key: forViewer({ key: c.key, detail: null }).key })), muted: [], muteUntil: {},
      };
});

// What comes up most often: usually a limit that is too tight, or something nobody ever fixed.
app.get("/api/alerts/noisy", async (req) => {
  const { days } = z.object({ days: z.coerce.number().int().min(1).max(365).default(HABIT_DAYS) }).parse(req.query);
  const since = Math.floor(Date.now() / 1000) - days * 86400;
  const list = store.events.noisiest(since, 12).map((n) => ({ ...n, typicalSec: store.events.habit(n.instanceId, n.key, since).typicalSec, detail: null }));
  return { days, total: store.events.search({ limit: 1, since }).total, list: seesAll(req) ? list : list.map(forViewer) };
});

// The full alert history, with filters and paging. Anonymous visitors may read it, exactly like the recent list.
app.get("/api/alerts/history", async (req) => {
  const q = z.object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before: z.coerce.number().int().min(1).optional(),
    instance: z.string().max(100).optional(),
    severity: z.enum(["critical", "warning", "info"]).optional(),
    state: z.enum(["firing", "resolved"]).optional(),
    q: z.string().trim().max(100).optional(),
    since: z.coerce.number().int().min(0).optional(),
  }).parse(req.query);
  if (seesAll(req)) return { ...store.events.search({ ...q, q: q.q || undefined }), instances: store.events.instances() };
  // Searching would let a viewer test what the hidden text contains, so anonymous searches look at titles only.
  const r = store.events.search({ ...q, q: q.q || undefined, titleOnly: true });
  return { ...r, events: r.events.map(forViewer), instances: store.events.instances() };
});

// Internet speed test results, newest first. Readable like the other history.
app.get("/api/speedtests", async (req) => {
  const q = z.object({ instance: z.string().max(100).optional(), since: z.coerce.number().int().min(0).optional(), limit: z.coerce.number().int().min(1).max(1000).default(200) }).parse(req.query);
  return store.speed.list(q);
});

app.post("/api/alerts/mute", { preHandler: operator }, async (req) => {
  // With an instance the mute applies to that device only; without one (older clients) to that alert everywhere.
  const { key, instanceId, hours } = z.object({ key: z.string().min(1).max(200), instanceId: z.string().min(1).max(64).optional(), hours: z.number().min(1).max(24 * 90).nullish() }).parse(req.body);
  const entry = instanceId ? muteEntry(instanceId, key) : key;
  const muted = new Set(settings().muted);
  muted.add(entry);
  store.settings.set("muted", [...muted]);
  setMuteUntil(entry, hours ? Math.floor(Date.now() / 1000 + hours * 3600) : null);
  audit(req, "alert-muted", instanceId ? `${instanceId}: ${key}` : key, hours ? `${hours} h` : "until unmuted");
  io.emit("alerts:changed");
  return { ok: true };
});

// "I know, I'm on it": the daily reminder emails skip this alert for a while (or until it is fixed). The alert stays visible and unchanged.
app.post("/api/alerts/ack", { preHandler: operator }, async (req, reply) => {
  const { key, instanceId, hours } = z.object({ key: z.string().min(1).max(200), instanceId: z.string().min(1).max(64), hours: z.number().min(1).max(24 * 30).nullable() }).parse(req.body);
  if (!engine.acknowledge(instanceId, key, req.user!.username, hours === null ? null : Math.round(hours * 3600))) return reply.code(404).send({ error: "That alert is not active any more" });
  audit(req, "alert-acknowledged", `${instanceId}: ${key}`, hours === null ? "until fixed" : `${hours} h`);
  return { ok: true };
});

// "I know" on a phone: the notification itself carries the proof, so it also counts when nobody is signed in on that phone any more.
app.post("/api/alerts/ack-code", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
  const b = z.object({ key: z.string().min(1).max(200), instanceId: z.string().min(1).max(64), ack: z.object({ device: z.number().int(), code: z.string().min(20).max(100) }) }).parse(req.body);
  const device = store.push.list().find((d) => d.id === b.ack.device), user = device && store.users.byId(device.userId);
  const want = Buffer.from(ackCode(store, b.ack.device, b.instanceId, b.key)), got = Buffer.from(b.ack.code);
  if (!device || !user || want.length !== got.length || !timingSafeEqual(want, got)) return reply.code(403).send({ error: "This notification can no longer be answered. Open Lumina instead." });
  if (!engine.acknowledge(b.instanceId, b.key, user.username, null)) return reply.code(404).send({ error: "That alert is not active any more" });
  store.audit.add(user.username, "alert-acknowledged", `${b.instanceId}: ${b.key}`, `from the notification on ${device.name}`, clientIp(req));
  return { ok: true };
});

app.delete("/api/alerts/ack", { preHandler: operator }, async (req, reply) => {
  const { key, instanceId } = z.object({ key: z.string().min(1), instanceId: z.string().min(1).max(64) }).parse(req.query);
  if (!engine.unacknowledge(instanceId, key)) return reply.code(404).send({ error: "That alert is not active any more" });
  audit(req, "alert-unacknowledged", `${instanceId}: ${key}`);
  return { ok: true };
});

app.delete("/api/alerts/mute", { preHandler: operator }, async (req) => {
  const { key, instanceId } = z.object({ key: z.string().min(1), instanceId: z.string().min(1).max(64).optional() }).parse(req.query);
  const entry = instanceId ? muteEntry(instanceId, key) : key;
  store.settings.set("muted", settings().muted.filter((k) => k !== entry));
  setMuteUntil(entry, null);
  audit(req, "alert-unmuted", instanceId ? `${instanceId}: ${key}` : key);
  io.emit("alerts:changed");
  return { ok: true };
});

app.get("/api/channel-types", { preHandler: admin }, async () => CHANNEL_TYPES);

const secretKeys = (type: string) => new Set((CHANNEL_TYPES.find((t) => t.id === type)?.fields ?? []).filter((f) => f.type === "password").map((f) => f.key));
const ChannelBody = z.object({
  name: z.string().trim().min(1).max(64),
  type: z.string(),
  config: z.record(z.string(), z.string()),
  enabled: z.boolean().default(true),
  minSeverity: z.enum(["info", "warning", "critical"]).default("warning"),
  route: z.enum(["normal", "both", "escalation"]).optional(),
});

app.get("/api/channels", { preHandler: admin }, async () =>
  store.channels.list().map((c) => {
    const secrets = secretKeys(c.type);
    return {
      id: c.id, name: c.name, type: c.type, enabled: c.enabled, minSeverity: c.minSeverity, route: c.route, lastError: c.lastError, lastSentAt: c.lastSentAt, waiting: store.outbox.waiting(`channel:${c.id}`),
      config: Object.fromEntries(Object.entries(c.config).filter(([k]) => !secrets.has(k))),
      secretsSet: Object.keys(c.config).filter((k) => secrets.has(k) && c.config[k]),
    };
  }),
);

function checkChannel(type: string, config: Record<string, string>) {
  const def = CHANNEL_TYPES.find((t) => t.id === type);
  if (!def) throw Object.assign(new Error(`Unknown channel type: ${type}`), { statusCode: 400 });
  for (const f of def.fields) {
    if (f.required && !config[f.key]) throw Object.assign(new Error(`${f.label} is required`), { statusCode: 400 });
  }
}

app.post("/api/channels", { preHandler: admin }, async (req, reply) => {
  const body = ChannelBody.parse(req.body);
  checkChannel(body.type, body.config);
  const id = store.channels.create(body);
  audit(req, "channel-added", body.name, body.type);
  return reply.code(201).send({ id });
});

app.put("/api/channels/:id", { preHandler: admin }, async (req, reply) => {
  const id = Number((req.params as { id: string }).id);
  const row = store.channels.get(id);
  if (!row) return reply.code(404).send({ error: "channel not found" });
  const body = ChannelBody.parse(req.body);
  const config = { ...body.config };
  for (const k of secretKeys(row.type)) if (!config[k]) config[k] = row.config[k];
  checkChannel(row.type, config);
  store.channels.update(id, { name: body.name, config, enabled: body.enabled, minSeverity: body.minSeverity, route: body.route });
  notifier.works(`channel:${id}`); // until the next message says otherwise
  letters.retryNow();
  audit(req, "channel-edited", body.name);
  return { ok: true };
});

app.delete("/api/channels/:id", { preHandler: admin }, async (req) => {
  const id = Number((req.params as { id: string }).id);
  store.channels.delete(id);
  audit(req, "channel-removed", String(id));
  return { ok: true };
});

app.post("/api/channels/:id/test", { preHandler: admin }, async (req, reply) => {
  const id = Number((req.params as { id: string }).id);
  const ch = store.channels.get(id);
  if (!ch) return reply.code(404).send({ error: "channel not found" });
  try {
    await deliver(ch, { severity: "warning", resolved: false, instanceId: "lumina", title: "Test notification from Lumina", lines: [`Sent by ${req.user!.username}. If you can read this, the channel works.`] });
    store.channels.recordResult(id, null);
    notifier.works(`channel:${id}`);
    letters.retryNow();
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    store.channels.recordResult(id, message);
    return { ok: false, error: message };
  }
});

// ---- notifications straight to a phone or browser ---------------------------------------------------------------

// Anyone with an account can have them on their own devices; an admin sees and can remove everyone's.
const pushRow = (d: ReturnType<typeof store.push.list>[number]) => ({ id: d.id, name: d.name, username: d.username, minSeverity: d.minSeverity, createdAt: d.createdAt, lastOk: d.lastOk, lastError: d.lastError, waiting: store.outbox.waiting(`push:${d.id}`), hash: d.endpointHash });
const MinSeverity = z.enum(["info", "warning", "critical"]);
/** the device with this id, when this person may change it */
const myPush = (req: FastifyRequest) => {
  const id = z.object({ id: z.coerce.number().int() }).parse(req.params).id;
  const d = store.push.list().find((x) => x.id === id);
  return d && (d.userId === req.user!.id || req.user!.role === "admin") ? d : null;
};
app.get("/api/push", { preHandler: operator }, async (req) => ({ publicKey: vapidKeys(store).publicKey, devices: store.push.list(req.user!.role === "admin" ? undefined : req.user!.id).map(pushRow) }));
app.post("/api/push", { preHandler: operator }, async (req, reply) => {
  const b = z.object({
    name: z.string().trim().min(1).max(60), minSeverity: MinSeverity.default("warning"),
    subscription: z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().regex(/^[A-Za-z0-9_-]{80,100}$/), auth: z.string().regex(/^[A-Za-z0-9_-]{20,30}$/) }) }),
  }).parse(req.body);
  if (!req.user!.id) return reply.code(400).send({ error: "Create an account first: notifications belong to one" });
  if (!allowedEndpoint(b.subscription.endpoint)) return reply.code(400).send({ error: "This browser uses a push service Lumina does not know" });
  if (store.push.list(req.user!.id).length >= 20) return reply.code(400).send({ error: "That is a lot of devices. Remove one you no longer use first" });
  const id = store.push.save({ userId: req.user!.id, name: b.name, endpointHash: sha256(b.subscription.endpoint), keys: { endpoint: b.subscription.endpoint, ...b.subscription.keys }, minSeverity: b.minSeverity });
  audit(req, "push-device-added", b.name);
  return reply.code(201).send({ id });
});
app.put("/api/push/:id", { preHandler: operator }, async (req, reply) => {
  const d = myPush(req);
  if (!d) return reply.code(404).send({ error: "No such device" });
  store.push.setSeverity(d.id, z.object({ minSeverity: MinSeverity }).parse(req.body).minSeverity);
  return { ok: true };
});
app.delete("/api/push/:id", { preHandler: operator }, async (req, reply) => {
  const d = myPush(req);
  if (!d) return reply.code(404).send({ error: "No such device" });
  store.push.delete(d.id);
  audit(req, "push-device-removed", d.name);
  return { ok: true };
});
app.post("/api/push/:id/test", { preHandler: operator }, async (req, reply) => {
  const d = myPush(req);
  if (!d) return reply.code(404).send({ error: "No such device" });
  try {
    await sendPush(store, d.keys, { title: "Lumina can reach this device", body: "Alerts will look like this.", severity: "warning", resolved: false, tag: "test", url: "/#/alerts" });
    store.push.result(d.id, null);
    notifier.works(`push:${d.id}`);
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof PushGone) store.push.delete(d.id); else store.push.result(d.id, message);
    return { ok: false, error: message };
  }
});

// Reads the certificate a device presents, so the UI can offer to pin it (trust on first use).
app.post("/api/probe-fingerprint", { preHandler: admin }, async (req, reply) => {
  const { url } = z.object({ url: z.string().url() }).parse(req.body);
  const u = new URL(url);
  if (u.protocol !== "https:") return reply.code(400).send({ error: "That address is not HTTPS, so there is no certificate to pin" });
  try {
    const fp = await new Promise<string>((resolve, reject) => {
      const sock = tlsConnect({ host: u.hostname, port: Number(u.port || 443), rejectUnauthorized: false, servername: /^[\d.]+$/.test(u.hostname) ? undefined : u.hostname, timeout: 6000 }, () => {
        const c = sock.getPeerCertificate();
        sock.end();
        c?.fingerprint256 ? resolve(c.fingerprint256) : reject(new Error("The device did not present a certificate"));
      });
      sock.on("error", reject);
      sock.on("timeout", () => { sock.destroy(); reject(new Error("Timed out connecting")); });
    });
    return { fingerprint: fp };
  } catch (err) {
    return reply.code(502).send({ error: `Could not read the certificate: ${err instanceof Error ? err.message : err}` });
  }
});

// What to paste on a server once so Lumina may read its drive health over SSH: the read-only script, and Lumina's key limited
// (forced command, `restrict`, and the address Lumina connects from) to running that script. Makes Lumina's key on first use.
app.post("/api/ssh/setup", { preHandler: admin }, async (req, reply) => {
  const { host } = z.object({ host: z.string().trim().min(1).max(270) }).parse(req.body);
  let target;
  try { target = parseSshTarget(host); } catch (err) { return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) }); }
  try {
    const publicKey = await ensureSshKey();
    const from = await sourceAddressFor(target.host);
    return { publicKey, from, ...smartSetup(publicKey, from) };
  } catch (err) {
    return reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ---- settings & audit ------------------------------------------------------------------------------------------

app.get("/api/settings", { preHandler: admin }, async () => settings());

app.put("/api/settings", { preHandler: admin }, async (req) => {
  const body = z.object({
    sessionIdleMinutes: z.number().int().min(5).max(7 * 24 * 60),
    alertConfirmPolls: z.number().int().min(1).max(10),
    metricsRetentionDays: z.number().int().min(1).max(365),
    forecastWarnDays: z.number().int().min(1).max(365).default(14),
    eventRetentionDays: z.number().int().min(7).max(3650).default(365),
    siteName: z.string().trim().max(40).default(""),
    publicView: z.boolean(),
  }).parse(req.body);
  for (const [k, v] of Object.entries(body)) store.settings.set(k, v);
  audit(req, "settings-changed", null, JSON.stringify(body));
  return { ok: true };
});

// Quiet hours and escalation (Settings > Notifications).
app.get("/api/alert-rules", { preHandler: admin }, async () => ({ quietHours: quietHours(store), escalation: escalation(store), quietNow: gate.quietNow(), siteTimezone: siteTz() }));
app.put("/api/alert-rules", { preHandler: admin }, async (req) => {
  const body = z.object({ quietHours: QuietHoursBody, escalation: EscalationBody }).parse(req.body);
  store.settings.set("quietHours", { ...body.quietHours, timezone: body.quietHours.timezone || null });
  store.settings.set("escalation", body.escalation);
  audit(req, "alert-rules-changed", null, JSON.stringify(body));
  return { ok: true, quietNow: gate.quietNow() };
});

app.get("/api/audit", { preHandler: admin }, async (req) => {
  const q = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0) }).parse(req.query);
  return store.audit.list(q.limit, q.offset);
});

// ---- server settings, backup & restore ------------------------------------------------------------------------

const certInfo = (pem: Buffer | string) => {
  const x = new X509Certificate(pem);
  return { subject: x.subject.replace(/\n/g, ", "), validTo: x.validTo, validFrom: x.validFrom, altNames: x.subjectAltName ?? "" };
};

app.get("/api/server", { preHandler: admin }, async () => ({
  version: VERSION,
  dataDir: dataDir(),
  running: { port: PORT, https: !!tls, redirectPort: tls ? serverConfig.httpRedirectPort : 0, selfSigned: tls?.generated ?? false },
  config: { ...DEFAULT_CONFIG, ...readFileConfig() },
  overridden: envOverrides(),
  certificate: tls ? certInfo(tls.cert) : null,
  restartSupported: restartSupported(),
  restoredFrom,
}));

const Names = z.array(z.string().trim().min(1).max(253).regex(/^[A-Za-z0-9.\-:]+$/, "Names can only contain letters, numbers, dots, dashes and colons")).max(20);
const ServerBody = z.object({
  port: z.number().int().min(1).max(65535),
  tls: z.enum(["off", "auto", "custom"]),
  httpRedirectPort: z.number().int().min(0).max(65535),
  names: Names,
  hsts: z.boolean(),
});

app.put("/api/server", { preHandler: admin }, async (req, reply) => {
  const body = ServerBody.parse(req.body);
  if (body.httpRedirectPort && body.httpRedirectPort === body.port) return reply.code(400).send({ error: "The redirect port must differ from the main port" });
  if (body.tls === "custom" && !existsSync(`${dataDir()}/tls/custom.crt`)) return reply.code(400).send({ error: "Upload a certificate first, or choose another HTTPS mode" });
  saveFileConfig(body);
  audit(req, "server-settings-changed", null, JSON.stringify({ ...body, names: body.names.length }));
  const host = (req.headers.host ?? "localhost").replace(/:\d+$/, "");
  const https = body.tls !== "off";
  return { restartRequired: true, url: `${https ? "https" : "http"}://${host}${(https ? body.port === 443 : body.port === 80) ? "" : `:${body.port}`}/` };
});

app.post("/api/server/certificate", { preHandler: admin }, async (req, reply) => {
  const body = z.object({ cert: z.string().min(50).max(100_000), key: z.string().min(50).max(100_000) }).parse(req.body);
  let info;
  try {
    const x = new X509Certificate(body.cert);
    if (!x.checkPrivateKey(createPrivateKey(body.key))) return reply.code(400).send({ error: "That private key does not belong to that certificate" });
    info = certInfo(body.cert);
  } catch {
    return reply.code(400).send({ error: "Could not read the certificate or key. Paste PEM text (-----BEGIN CERTIFICATE----- ...) and an unencrypted private key." });
  }
  const dir = `${dataDir()}/tls`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(`${dir}/custom.crt`, body.cert, { mode: 0o600 });
  writeFileSync(`${dir}/custom.key`, body.key, { mode: 0o600 });
  chmodSync(`${dir}/custom.key`, 0o600);
  saveFileConfig({ ...DEFAULT_CONFIG, ...readFileConfig(), tls: "custom" });
  audit(req, "certificate-uploaded", info.subject, `valid until ${info.validTo}`);
  return { ok: true, certificate: info, restartRequired: true };
});

function scheduleRestart() {
  setTimeout(() => process.exit(0), 700);
}

app.post("/api/server/restart", { preHandler: admin }, async (req, reply) => {
  if (!restartSupported()) return reply.code(409).send({ error: "Lumina can't restart itself here because no service manager was detected. Restart it from the host." });
  audit(req, "restart");
  scheduleRestart();
  return { ok: true };
});

const BackupBody = z.object({ passphrase: z.string().min(8).max(200), includeHistory: z.boolean().default(false) });

// ---- Lumina looking after itself -------------------------------------------------------------------------------

const copySettings = (): CopySettings => ({ ...DEFAULT_COPIES, ...store.settings.get<Partial<CopySettings>>("copies", {}) });
let copyError: string | null = null, copying = false, copyTriedAt = 0;
let lastBeat: Beat = { at: null, error: null };
const updateInfo = () => store.settings.get<UpdateInfo>("updateInfo", { checkedAt: null, latest: null, news: [], error: null });

async function copyNow() {
  if (copying) return null;
  copying = true;
  try { const c = await makeCopy(store, copySettings().keep); copyError = null; return c; }
  catch (err) { copyError = err instanceof Error ? err.message : String(err); app.log.error({ err }, "copying the database failed"); throw err; }
  finally { copying = false; }
}
async function checkUpdate() { const u = await lookForUpdate(VERSION); store.settings.set("updateInfo", u.error ? { ...updateInfo(), checkedAt: u.checkedAt, error: u.error } : u); return updateInfo(); }

async function careFor() {
  const s = copySettings(), last = listCopies()[0]?.at ?? null;
  // one that fails (no room, a disk that is read-only) is tried again after an hour, not every minute
  if (s.enabled && Date.now() - copyTriedAt > 3600_000 && copyDue(last, new Date(), siteTz(), Date.now() - startedAt)) { copyTriedAt = Date.now(); await copyNow().catch(() => undefined); }
  const cert = tls && !tls.generated ? { validTo: Date.parse(new X509Certificate(tls.cert).validTo) } : null;
  aboutLumina = selfConditions({ disk: room(), copies: { settings: s, last: listCopies()[0]?.at ?? null, error: copyError }, certificate: cert, undelivered: [...notifier.broken(), ...letters.broken()] });
  if (!outage && (aboutLumina.length || engine.forInstance(SITE).length)) await engine.evaluate(SITE, { conditions: aboutLumina, down: false, error: null });
  // only while the work gets done: devices are being asked, whatever they answer
  const polled = registry.polled(), working = !polled.length || registry.snapshot().some((i) => i.enabled && i.at !== null && Date.now() - i.at < 15 * 60_000);
  const url = store.secrets.get<string>("heartbeat");
  if (url && working) lastBeat = await beat(url);
  if (store.settings.get("updateCheck", false) && Date.now() - (updateInfo().checkedAt ?? 0) > 86_400_000) await checkUpdate();
}
let caring = false;
const careTimer = setInterval(() => {
  if (caring) return;
  caring = true;
  careFor().catch((err) => app.log.error({ err }, "looking after Lumina itself failed")).finally(() => { caring = false; });
}, 60_000);

const updateNews = () => { const u = updateInfo(), on = store.settings.get("updateCheck", false); return { enabled: on, checkedAt: u.checkedAt, error: u.error, latest: on && u.latest && newer(u.latest, VERSION) ? u.latest : null, news: on && u.latest && newer(u.latest, VERSION) ? u.news : [] }; };
app.get("/api/server/care", { preHandler: admin }, async () => {
  const url = store.secrets.get<string>("heartbeat");
  return {
    version: VERSION, startedAt, ...vitals(DB_PATH), copies: { ...copySettings(), list: listCopies(), error: copyError },
    devices: registry.polled().map(({ readings, ...d }) => ({ ...d, readings: Object.keys(readings).length })),
    // the address holds a key, so only where it goes is shown
    heartbeat: { host: url ? new URL(url).host : null, ...lastBeat }, update: updateNews(), waiting: store.outbox.targets().reduce((n, t) => n + store.outbox.waiting(t), 0),
  };
});
app.get("/api/server/update", { preHandler: admin }, async () => updateNews());
app.put("/api/server/care", { preHandler: admin }, async (req) => {
  const b = z.object({
    copies: z.object({ enabled: z.boolean(), keep: z.number().int().min(1).max(60) }).optional(),
    updateCheck: z.boolean().optional(),
    /** null: switched off */
    heartbeat: z.string().trim().url().max(500).regex(/^https?:\/\//, "The address starts with http:// or https://").nullable().optional(),
  }).parse(req.body);
  if (b.copies) store.settings.set("copies", b.copies);
  if (b.updateCheck !== undefined) store.settings.set("updateCheck", b.updateCheck);
  if (b.heartbeat !== undefined) { store.secrets.set("heartbeat", b.heartbeat); lastBeat = b.heartbeat ? await beat(b.heartbeat) : { at: null, error: null }; }
  if (b.updateCheck) await checkUpdate();
  audit(req, "self-care-changed", null, JSON.stringify({ ...b, ...(b.heartbeat ? { heartbeat: new URL(b.heartbeat).host } : {}) }));
  return { ok: true, heartbeat: lastBeat, update: updateNews() };
});
app.post("/api/server/copies", { preHandler: admin }, async (req, reply) => {
  const c = await copyNow();
  if (!c) return reply.code(409).send({ error: "A copy is being made already" });
  audit(req, "safety-copy-made", c.name);
  return c;
});
app.post("/api/server/copies/:name/restore", { preHandler: admin }, async (req) => {
  const { name } = req.params as { name: string };
  await stageCopy(name, store.keyHex());
  audit(req, "restore-staged", name, "a nightly copy; takes effect on restart");
  return { ok: true, restartRequired: true };
});

// For Prometheus and Grafana: the latest value of every reading. The same figures as in the charts, so the same people may see it.
app.get("/api/metrics", async (_req, reply) => reply.type("text/plain; version=0.0.4; charset=utf-8").send(exposition(VERSION, registry.polled(), engine.active())));

app.post("/api/backup", { preHandler: admin }, async (req, reply) => {
  const body = BackupBody.parse(req.body);
  const bundle = await createBackup(store, body.passphrase, body.includeHistory);
  audit(req, "backup-created", null, body.includeHistory ? "with history" : "settings only");
  return reply
    .header("Content-Disposition", `attachment; filename="lumina-backup-${new Date().toISOString().slice(0, 10)}.json"`)
    .type("application/json")
    .send(bundle);
});

const RestoreBody = z.object({ passphrase: z.string().min(1).max(200), bundle: z.record(z.string(), z.unknown()), setupCode: z.string().optional() });

async function stageFromBundle(raw: unknown) {
  const body = RestoreBody.parse(raw);
  const { db, key } = await openBackup(body.bundle as unknown as BackupBundle, body.passphrase);
  stageRestore(db, key);
}

app.post("/api/restore", { preHandler: admin, bodyLimit: 100 * 1024 * 1024 }, async (req) => {
  await stageFromBundle(req.body);
  audit(req, "restore-staged", null, "takes effect on restart");
  return { ok: true, restartRequired: true };
});

// Before any account exists a brand-new install may restore a backup from another Lumina.
app.post("/api/auth/restore", { bodyLimit: 100 * 1024 * 1024, config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req, reply) => {
  if (store.users.count() > 0) return reply.code(409).send({ error: "This Lumina is already set up. Sign in as an admin and restore from Settings." });
  if (!checkSetupCode((req.body as { setupCode?: unknown } | null)?.setupCode)) return reply.code(403).send({ error: "Wrong setup code" });
  await stageFromBundle(req.body);
  audit(req, "restore-staged", null, "first-run restore");
  if (restartSupported()) scheduleRestart();
  return { ok: true, restarting: restartSupported() };
});

// ---- maintenance windows ---------------------------------------------------------------------------------------

const Scope = z.array(z.string().min(1).max(64)).min(1).max(50);
const cleanScope = (scope: string[]) => {
  if (scope.includes("*")) return ["*"];
  const unknown = scope.filter((id) => !registry.state(id));
  if (unknown.length) throw Object.assign(new Error(`Unknown instance: ${unknown.join(", ")}`), { statusCode: 400 });
  return scope;
};
const WindowBody = z.object({
  name: z.string().trim().min(1).max(80),
  scope: Scope,
  startTs: z.number().int().min(0),
  durationMinutes: z.number().min(1).max(7 * 24 * 60),
  repeat: z.enum(["none", "daily", "weekly"]).default("none"),
  note: z.string().max(300).nullable().optional(),
});
const checkWindow = (b: z.infer<typeof WindowBody>) => {
  const period = b.repeat === "daily" ? 86400 : b.repeat === "weekly" ? 604800 : Infinity;
  if (b.durationMinutes * 60 >= period) throw Object.assign(new Error("A repeating window must be shorter than its repeat interval"), { statusCode: 400 });
};

app.get("/api/maintenance", async (req) => {
  const st = maintenance.status();
  if (req.user) return st;
  return { now: st.now, active: st.active.map((a) => ({ ...a, note: null })), upcoming: st.upcoming, windows: [] };
});

app.post("/api/maintenance/start", { preHandler: operator }, async (req) => {
  const b = z.object({ scope: Scope, minutes: z.number().min(1).max(7 * 24 * 60), name: z.string().trim().max(80).optional(), note: z.string().max(300).optional() }).parse(req.body);
  const scope = cleanScope(b.scope);
  const id = maintenance.startNow({ scope, minutes: b.minutes, name: b.name || "Maintenance", note: b.note ?? null, createdBy: req.user!.username });
  audit(req, "maintenance-started", scope.join(", "), `${b.minutes} min${b.name ? `: ${b.name}` : ""}`);
  return { id };
});

app.post("/api/maintenance/:id/end", { preHandler: operator }, async (req, reply) => {
  const id = Number((req.params as { id: string }).id);
  if (!maintenance.endNow(id)) return reply.code(404).send({ error: "That maintenance window is not running" });
  audit(req, "maintenance-ended", String(id));
  return { ok: true };
});

app.post("/api/maintenance", { preHandler: admin }, async (req, reply) => {
  const b = WindowBody.parse(req.body);
  checkWindow(b);
  const id = maintenance.create({ name: b.name, scope: cleanScope(b.scope), startTs: b.startTs, durationS: Math.round(b.durationMinutes * 60), repeat: b.repeat, note: b.note ?? null, createdBy: req.user!.username });
  audit(req, "maintenance-scheduled", b.name, b.repeat);
  return reply.code(201).send({ id });
});

app.put("/api/maintenance/:id", { preHandler: admin }, async (req, reply) => {
  const id = Number((req.params as { id: string }).id);
  if (!store.maintenance.get(id)) return reply.code(404).send({ error: "Not found" });
  const b = WindowBody.extend({ enabled: z.boolean().default(true) }).parse(req.body);
  checkWindow(b);
  maintenance.update(id, { name: b.name, scope: cleanScope(b.scope), startTs: b.startTs, durationS: Math.round(b.durationMinutes * 60), repeat: b.repeat, note: b.note ?? null, enabled: b.enabled });
  audit(req, "maintenance-edited", b.name);
  return { ok: true };
});

app.delete("/api/maintenance/:id", { preHandler: admin }, async (req) => {
  const id = Number((req.params as { id: string }).id);
  maintenance.delete(id);
  audit(req, "maintenance-deleted", String(id));
  return { ok: true };
});

// ---- time limits of VMs ------------------------------------------------------------------------------------------

const Vm = z.object({ id: z.string().min(1).max(64), vmid: z.coerce.number().int().min(1) });
/** Does anybody get a message about it, or are the warnings only shown here? */
const takesWarnings = () => (letters.admins()?.length ?? 0) > 0 || store.channels.list().some((c) => c.enabled && c.route !== "escalation" && c.minSeverity !== "critical") || store.push.list().some((d) => d.minSeverity !== "critical");
const byWhom = (req: FastifyRequest) => ({ user: req.user!.username, ip: clientIp(req) });
/** What a VM needs before it can have a time limit: the rights of Lumina's account there, room for its memory, and nothing in it that Proxmox cannot suspend. */
app.get("/api/instances/:id/guests/:vmid/limit", { preHandler: admin }, async (req) => {
  const { id, vmid } = Vm.parse(req.params);
  const check = await limits.check(id, vmid), row = store.limits.get(id, vmid);
  return { check, obstacle: limits.obstacle(check), protected: registry.isProtected(id), told: takesWarnings(), mail: { ready: letters.admins() !== null, admins: letters.admins() ?? [] }, limit: row ? limits.view(row) : null };
});
app.put("/api/instances/:id/guests/:vmid/limit", { preHandler: admin }, async (req) => {
  const { id, vmid } = Vm.parse(req.params);
  return limits.set(id, vmid, LimitBody.parse(req.body), byWhom(req));
});
app.post("/api/instances/:id/guests/:vmid/limit/suspend", { preHandler: admin }, async (req) => {
  const { id, vmid } = Vm.parse(req.params);
  return { limit: await limits.suspendNow(id, vmid, byWhom(req)) };
});
app.post("/api/instances/:id/guests/:vmid/limit/keep", { preHandler: admin }, async (req) => {
  const { id, vmid } = Vm.parse(req.params);
  return { limit: await limits.keep(id, vmid, byWhom(req)) };
});
app.post("/api/instances/:id/guests/:vmid/limit/delete", { preHandler: admin }, async (req) => {
  const { id, vmid } = Vm.parse(req.params);
  const { name } = z.object({ name: z.string().max(200) }).parse(req.body);
  return limits.remove(id, vmid, name, byWhom(req));
});
// The mails about time limits: which e-mail channel they go through, and which admins get a copy.
const mailState = () => { const u = letters.setup(); return { channels: letters.channels().map((c) => ({ id: c.id, name: c.name })), channel: u.channel?.id ?? null, admins: u.admins, own: letters.settings().admins !== null, ...letters.status() }; };
app.get("/api/limit-mail", { preHandler: admin }, async () => mailState());
app.put("/api/limit-mail", { preHandler: admin }, async (req) => {
  const b = z.object({ channel: z.number().int().nullable(), admins: z.string().max(2000).nullable() }).parse(req.body);
  if (b.channel !== null && !letters.channels().some((c) => c.id === b.channel)) throw Object.assign(new Error("There is no such e-mail channel"), { statusCode: 400 });
  const admins = b.admins === null ? null : parseAddresses(b.admins, 20);
  letters.save({ channel: b.channel, admins });
  audit(req, "limit-mail-settings", b.channel === null ? null : String(b.channel), admins === null ? "admins: whoever the channel writes to" : `admins: ${admins.join(", ") || "nobody"}`);
  void letters.flush();
  return mailState();
});
app.post("/api/limit-mail/test", { preHandler: admin, config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
  try { const to = await letters.example(limits.example()); audit(req, "limit-mail-example", null, `to ${to.join(", ")}`); return { ok: true, to }; }
  catch (err) { if ((err as { statusCode?: number }).statusCode) throw err; return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
});
/** The dates that go with "6 months, and then 30 days": worked out here, so that the page shows exactly what will happen. */
app.get("/api/limit-dates", { preHandler: admin }, async (req) => ({ ...limitDates(Date.now(), SpanQuery.parse(req.query), siteTz()), hour: EVENING, tz: siteTz() }));

// ---- scheduled actions -----------------------------------------------------------------------------------------

const scheduler = new Scheduler(store, registry, (n) => gate.send(n), app.log, (instanceId, label, minutes) => {
  maintenance.startNow({ scope: [instanceId], minutes, name: `Planned: ${label}`, note: "Opened automatically by a scheduled action", createdBy: "scheduler" });
});
const SchedBody = z.object({
  name: z.string().trim().min(1).max(80),
  instanceId: z.string().min(1).max(64),
  actionId: z.string().min(1).max(64),
  input: z.record(z.string(), z.unknown()).default({}),
  repeat: z.enum(["once", "daily", "weekly"]),
  atTs: z.number().int().min(0),
});
function checkSchedule(b: z.infer<typeof SchedBody>) {
  const info = registry.actionInfo(b.instanceId, b.actionId);
  if (!info) throw Object.assign(new Error(`"${b.actionId}" is not available on ${b.instanceId} (is it paused?)`), { statusCode: 400 });
  if (!info.schedulable) throw Object.assign(new Error("That action can only be run by hand"), { statusCode: 400 });
  if (b.repeat === "once" && b.atTs < Math.floor(Date.now() / 1000) - 60) throw Object.assign(new Error("That time is in the past"), { statusCode: 400 });
  return info.input ? (info.input.parse(b.input) as Record<string, unknown>) : b.input;
}

app.get("/api/schedules", { preHandler: operator }, async () => {
  const now = Math.floor(Date.now() / 1000);
  return store.schedules.list().map((s) => ({ ...s, nextRun: nextRun(s, now) }));
});
app.get("/api/schedule-targets", { preHandler: admin }, async () =>
  registry.snapshot().filter((i) => i.enabled).map((i) => ({ instanceId: i.instanceId, moduleId: i.moduleId, actions: registry.schedulableActions(i.instanceId) })),
);
app.post("/api/schedules", { preHandler: admin }, async (req, reply) => {
  const b = SchedBody.parse(req.body);
  const input = checkSchedule(b);
  const id = store.schedules.create({ name: b.name, instanceId: b.instanceId, actionId: b.actionId, input, repeat: b.repeat, atTs: b.atTs, createdBy: req.user!.username });
  audit(req, "schedule-created", `${b.instanceId}/${b.actionId}`, `${b.name} (${b.repeat})`);
  return reply.code(201).send({ id });
});
app.put("/api/schedules/:id", { preHandler: admin }, async (req, reply) => {
  const id = Number((req.params as { id: string }).id);
  const row = store.schedules.get(id);
  if (!row) return reply.code(404).send({ error: "Not found" });
  const b = SchedBody.extend({ enabled: z.boolean().default(true) }).parse({ ...(req.body as object), instanceId: row.instanceId, actionId: row.actionId });
  const input = checkSchedule(b);
  store.schedules.update(id, { name: b.name, input, repeat: b.repeat, atTs: b.atTs, enabled: b.enabled });
  audit(req, "schedule-edited", `${row.instanceId}/${row.actionId}`, b.name);
  return { ok: true };
});
app.post("/api/schedules/:id/enabled", { preHandler: admin }, async (req, reply) => {
  const id = Number((req.params as { id: string }).id);
  if (!store.schedules.get(id)) return reply.code(404).send({ error: "Not found" });
  const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
  store.schedules.setEnabled(id, enabled);
  audit(req, enabled ? "schedule-enabled" : "schedule-disabled", String(id));
  return { ok: true };
});
app.post("/api/schedules/:id/run-now", { preHandler: admin }, async (req, reply) => {
  const id = Number((req.params as { id: string }).id);
  const row = store.schedules.get(id);
  if (!row) return reply.code(404).send({ error: "Not found" });
  await scheduler.run(row, Math.floor(Date.now() / 1000));
  audit(req, "schedule-run-now", `${row.instanceId}/${row.actionId}`, row.name);
  return { ok: true, result: store.schedules.get(id) };
});
app.delete("/api/schedules/:id", { preHandler: admin }, async (req) => {
  const id = Number((req.params as { id: string }).id);
  store.schedules.delete(id);
  audit(req, "schedule-deleted", String(id));
  return { ok: true };
});

// ---- energy and cost -------------------------------------------------------------------------------------------

const validTz = (tz: string | undefined) => {
  if (!tz) return null;
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return tz; } catch { return null; }
};

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), "not a real date");
const periodQuery = z.object({
  range: z.enum(RANGE_NAMES).default("cycle"), tz: z.string().max(60).optional(),
  from: dateStr.optional(), to: dateStr.optional(),
});
/** Checks the dates of a custom period (start before end, not too long) and returns them. */
function customPeriod(q: { range: string; from?: string; to?: string }): { custom?: { from: string; to: string }; error?: string } {
  if (q.range !== "custom") return {};
  if (!q.from || !q.to) return { error: "Pick a start and an end date" };
  if (q.to < q.from) return { error: "The end date is before the start date" };
  if ((Date.parse(q.to) - Date.parse(q.from)) / 86400000 + 1 > MAX_CUSTOM_DAYS) return { error: `Pick at most ${MAX_CUSTOM_DAYS} days at a time` };
  return { custom: { from: q.from, to: q.to } };
}

/** Adds the guests' current names, which the history does not keep. */
function withGuestNames<T extends { guests: { list: { instanceId: string; vmid: number }[] } | null }>(r: T): T & { guestNames: Record<string, { name: string; type: string; node: string }> } {
  const names: Record<string, { name: string; type: string; node: string }> = {};
  for (const inst of registry.snapshot()) {
    if (inst.moduleId !== "proxmox") continue;
    for (const g of ((inst.data as { guests?: { vmid: number; name: string; type: string; node: string }[] } | null)?.guests ?? [])) names[`${inst.instanceId}:${g.vmid}`] = { name: g.name, type: g.type, node: g.node };
  }
  return { ...r, guestNames: names };
}

/** Which server's power reading belongs to which Proxmox, from what both say about themselves right now. */
function serverLinks() {
  const all = registry.snapshot().filter((i) => i.data);
  const ilos = all.filter((i) => i.moduleId === "ilo4" || i.moduleId === "ilo-snmp").sort((a, b) => Number(a.moduleId !== "ilo4") - Number(b.moduleId !== "ilo4"));
  const servers = ilos.map((i) => ({ instanceId: i.instanceId, hostName: (i.data as { hostName?: string | null }).hostName ?? null }));
  // the same server read over its web page and over SNMP: by serial number, else by the name of the machine
  const twice = findDoubles(ilos.map((i) => ({ instanceId: i.instanceId, ...(i.data as { serial?: string | null; hostName?: string | null }) })), store.settings.get<Record<string, string>>("sameServer", {}));
  if (JSON.stringify(twice) !== JSON.stringify(store.settings.get("sameServer", {}))) store.settings.set("sameServer", twice);
  const proxmox = all.filter((i) => i.moduleId === "proxmox").map((i) => ({ instanceId: i.instanceId, nodes: ((i.data as { nodes?: { node: string }[] }).nodes ?? []).map((n) => n.node) }));
  return linkServers(servers, proxmox);
}

// Working out a month of electricity or a report reads tens of thousands of rows. Several open pages, or somebody who keeps reloading,
// get the same answer for half a minute instead of keeping Lumina busy.
const answers = new Map<string, { until: number; value: unknown }>();
function briefly<T>(key: string, make: () => T, ms = 30_000): T {
  const now = Date.now(), have = answers.get(key);
  if (have && have.until > now) return have.value as T;
  const value = make();
  for (const [k, a] of answers) if (a.until <= now) answers.delete(k);
  if (answers.size > 60) answers.clear();
  answers.set(key, { until: now + ms, value });
  return value;
}

app.get("/api/energy", async (req, reply) => {
  const q = periodQuery.parse(req.query);
  const p = customPeriod(q);
  if (p.error) return reply.code(400).send({ error: p.error });
  const tz = validTz(q.tz);
  return briefly(`energy|${q.range}|${tz}|${p.custom?.from}|${p.custom?.to}`, () => withGuestNames(computeEnergy(store, loadEnergySettings(store), q.range, tz, undefined, p.custom, serverLinks())));
});
app.get("/api/energy/settings", { preHandler: admin }, async () => ({ settings: loadEnergySettings(store), sources: listSources(store) }));
app.put("/api/energy/settings", { preHandler: admin }, async (req) => {
  const parsed = EnergySettingsSchema.parse(req.body);
  store.settings.set("energy", parsed);
  answers.clear();
  audit(req, "energy-settings-changed", null, `${parsed.tariff.type} tariff, source ${parsed.source}`);
  evaluateBudget();
  return { ok: true };
});
// "What would this have cost?" without saving anything.
app.post("/api/energy/preview", { preHandler: admin }, async (req, reply) => {
  const b = periodQuery.extend({ settings: z.unknown() }).parse(req.body);
  const p = customPeriod(b);
  if (p.error) return reply.code(400).send({ error: p.error });
  return withGuestNames(computeEnergy(store, EnergySettingsSchema.parse(b.settings), b.range, validTz(b.tz), undefined, p.custom, serverLinks()));
});
// Compare Lumina's reading with your electricity meter and suggest the correction factor.
app.post("/api/energy/calibrate", { preHandler: admin }, async (req, reply) => {
  const b = z.object({ from: z.number().int(), to: z.number().int(), meterKwh: z.number().positive().max(1e6) }).parse(req.body);
  if (b.to <= b.from) return reply.code(400).send({ error: "The end must be after the start" });
  const raw = rawKwhBetween(store, loadEnergySettings(store), b.from, b.to);
  if (!raw.source || raw.kwh <= 0) return reply.code(400).send({ error: "Lumina has no power readings for that period" });
  return { source: raw.source, luminaKwh: raw.kwh, estimatedKwh: raw.estimatedKwh, coverage: raw.coverage, meterKwh: b.meterKwh, factor: b.meterKwh / raw.kwh };
});
app.get("/api/forecast", async () => forecasts());

// ---- worth doing, and the report ---------------------------------------------------------------------------------

function advice() {
  const unverified = store.instances.list().filter((r) => {
    const c = r.config as { host?: string; url?: string; verifyTls?: boolean; fingerprint?: string };
    return r.enabled && c.verifyTls === false && !isFingerprint(c.fingerprint) && !/^http:\/\//i.test(String(c.host ?? c.url ?? ""));
  }).map((r) => r.instanceId);
  const downloaded = store.audit.last("backup-created");
  const all = checkup({
    instances: registry.snapshot(), store, unverified, told: store.channels.list().some((c) => c.enabled && c.route !== "escalation") || store.push.list().length > 0,
    self: { name: hostname(), ips: Object.values(networkInterfaces()).flat().filter((x) => x && !x.internal && !x.address.startsWith("fe80")).map((x) => x!.address) },
    watched: store.tokens.list().some((t) => t.lastUsed !== null && Date.now() / 1000 - t.lastUsed < 86_400),
    signOfLife: store.secrets.get<string>("heartbeat") !== null, lastDownload: downloaded === null ? null : downloaded * 1000,
  });
  return withoutHidden(all, new Set(store.settings.get<string[]>("checkupHidden", [])));
}
app.get("/api/checkup", { preHandler: operator }, async () => advice());
app.post("/api/checkup/hide", { preHandler: operator }, async (req) => {
  const { id } = z.object({ id: z.string().min(1).max(300) }).parse(req.body);
  store.settings.set("checkupHidden", [...new Set([...store.settings.get<string[]>("checkupHidden", []), id])].slice(-500));
  audit(req, "suggestion-hidden", id);
  return { ok: true };
});
app.delete("/api/checkup/hide", { preHandler: operator }, async (req) => { store.settings.set("checkupHidden", []); audit(req, "suggestions-shown-again"); return { ok: true }; });

/** `viewer`: for somebody who is not signed in, without the suggestions (they say where things are weak) */
function report(from: string, to: string, withOpen: boolean, viewer = false): Report {
  const tz = siteTz(), es = loadEnergySettings(store), instances = registry.snapshot(viewer);
  let energy = null;
  try { energy = computeEnergy(store, es, "custom", tz, undefined, { from, to }, serverLinks()); } catch (err) { app.log.warn({ err }, "no electricity in the report"); }
  daily.flush();
  return buildReport({
    store, site: settings().siteName || "Lumina", from, to, startS: Math.floor(dayStart(from, tz) / 1000), endS: Math.floor(dayStart(addDays(to, 1), tz) / 1000), instances,
    // everything that is wrong right now, also what somebody has said "I know" to: known is not fixed
    open: engine.active().filter((a) => a.severity !== "info" && !a.heldBy && !a.goneAt && !a.origin?.goneAt).map((a) => ({
      instanceId: a.instanceId, key: a.key, severity: a.severity, title: a.origin?.title ?? a.title, since: a.since, place: a.origin ? `${a.origin.device}, ${a.origin.site}` : undefined, known: !needsSomeone(a),
    })),
    withOpen, energy, money: (n) => formatMoney(es.currency, n), forecasts: forecasts(), offsetSec: clockOffset(tz), advice: viewer ? null : advice().list,
  });
}
app.get("/api/report", async (req, reply) => {
  const q = z.object({ from: Day, to: Day }).parse(req.query);
  if (q.from > q.to || q.from < addDays(q.to, -366)) return reply.code(400).send({ error: "Pick at most a year, first day first" });
  const viewer = !req.user && !fullDetail.has(req);
  return briefly(`report|${q.from}|${q.to}|${viewer}`, () => report(q.from, q.to, q.to >= dayOf(Date.now(), siteTz()), viewer));
});

const reportSettings = (): ReportSettings => ({ ...DEFAULT_REPORT, ...store.settings.get<Partial<ReportSettings>>("report", {}) });
const ReportBody = z.object({ every: z.enum(["never", "week", "month"]), day: z.number().int().min(1).max(7), time: z.string().trim().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, "Use a 24-hour time like 08:00"), channels: z.array(z.number().int()).max(50), devices: z.boolean() });
async function sendReport(s: ReportSettings) {
  const { from, to } = reportPeriod(s.every === "month" ? "month" : "week", dayOf(Date.now(), siteTz())), r = report(from, to, true);
  await notifier.report({ kind: "report", severity: "info", resolved: false, instanceId: r.site, title: `${r.site}, ${periodText(r)}: ${r.headline}`, lines: reportText(r), report: r }, s.channels, s.devices);
}
app.get("/api/report/settings", { preHandler: admin }, async () => ({ ...reportSettings(), timezone: siteTz() }));
app.put("/api/report/settings", { preHandler: admin }, async (req) => {
  const b = ReportBody.parse(req.body);
  store.settings.set("report", b);
  audit(req, "report-settings-changed", null, JSON.stringify(b));
  return { ok: true };
});
app.post("/api/report/send", { preHandler: admin }, async (req, reply) => {
  const s = { ...reportSettings(), ...ReportBody.parse(req.body) };
  if (!s.channels.length && !s.devices) return reply.code(400).send({ error: "Choose where it goes first" });
  await sendReport(s);
  audit(req, "report-sent");
  return { ok: true };
});
/** once a minute */
async function reportWhenDue() {
  const s = reportSettings();
  if (!reportDue(s, new Date(), siteTz(), store.settings.get<string | null>("reportSent", null))) return;
  store.settings.set("reportSent", dayOf(Date.now(), siteTz()));
  await sendReport(s);
}

function evaluateBudget() {
  const es = loadEnergySettings(store);
  const conditions: { key: string; severity: "warning" | "info"; title: string; detail: string }[] = [];
  if (es.budgetMonthly && es.budgetMonthly > 0) {
    serverLinks(); // also finds out which servers are read twice, before anything is added up
    const r = computeEnergy(store, es, "cycle", null);
    const used = r.cost.total;
    const projected = r.projection?.cost.total ?? used;
    const money = (n: number) => formatMoney(es.currency, n);
    if (used >= es.budgetMonthly) conditions.push({ key: "energy-budget-exceeded", severity: "warning", title: "Electricity budget exceeded", detail: `${money(used)} spent of ${money(es.budgetMonthly)} this billing cycle` });
    else if (projected > es.budgetMonthly) conditions.push({ key: "energy-budget-projected", severity: "info", title: "Electricity bill is on course to exceed the budget", detail: `Projected ${money(projected)} against a budget of ${money(es.budgetMonthly)}` });
  }
  void engine.evaluate("Lumina", { conditions, down: false, error: null });
}

// ---- realtime --------------------------------------------------------------------------------------------------

io.on("connection", (socket) => {
  socket.emit("snapshot", registry.snapshot(!socket.rooms.has("auth")));
});

// ---- web UI ----------------------------------------------------------------------------------------------------

if (existsSync(UI_DIR)) {
  // compressed copies made at build time; the hashed files in /assets never change, so browsers keep them for a year
  await app.register(fastifyStatic, {
    root: UI_DIR, wildcard: false, index: false, preCompressed: true,
    setHeaders: (res, path) => { if (/[\\/]assets[\\/]/.test(path)) res.header("cache-control", "public, max-age=31536000, immutable"); },
  });
  const indexHtml = readFileSync(resolve(UI_DIR, "index.html"), "utf8");
  app.get("/", async (_req, reply) => reply.type("text/html").send(indexHtml));
  app.setNotFoundHandler(async (req, reply) => {
    const path = req.url.split("?")[0];
    if (req.method === "GET" && !path.startsWith("/api/") && !path.startsWith("/socket.io/")) {
      try {
        return await reply.sendFile(path.slice(1));
      } catch {
        return reply.type("text/html").send(indexHtml);
      }
    }
    return reply.code(404).send({ error: "Not found" });
  });
} else {
  app.log.warn({ dir: UI_DIR }, "UI build not found; serving the API only (run `pnpm build`, or use the Vite dev server)");
}

// ---- housekeeping ----------------------------------------------------------------------------------------------

const day = 86400;
// Once a day each email channel mails whatever is still not fixed (see email.ts).
const reminders = createReminders(store, () => engine.active(), (ch, n) => notifier.sendTo(ch, n));
const reminderTimer = setInterval(() => { void reminders(); reportWhenDue().catch((err) => app.log.error({ err }, "sending the report failed")); }, 60_000);
// Held-back alerts, the quiet-hours summary and escalations are looked at every 10 seconds.
let ruling = false;
const rulesTimer = setInterval(() => {
  if (ruling) return;
  ruling = true;
  void (async () => {
    try { await engine.tick(); await gate.flush(); await escalate(); await notifier.flush(); }
    catch (err) { app.log.error({ err }, "alert rules failed"); }
    finally { ruling = false; }
  })();
}, 10_000);
const limitTimer = setInterval(() => void limits.tick().then(() => letters.flush()).catch((err) => app.log.error({ err }, "looking after the time limits failed")), Math.max(1, Number(process.env.LUMINA_LIMIT_SECONDS) || 20) * 1000);
const dailyTimer = setInterval(() => {
  try { daily.flush(); } catch (err) { app.log.error({ err }, "saving the daily summary failed"); }
}, 60_000);
const housekeeping = setInterval(() => {
  const now = Math.floor(Date.now() / 1000);
  store.daily.purge(addDays(dayOf(Date.now(), siteTz()), -400));
  store.sessions.purge();
  store.metrics.rollDays(now - 2 * day, clockOffset(siteTz()));
  store.metrics.purge(now - settings().metricsRetentionDays * day, now - 3 * 365 * day);
  store.audit.purge(now - 365 * day);
  store.events.purge(now - settings().eventRetentionDays * day);
  store.maintenance.purgeOld(now - 30 * day);
  store.energy.purge(now - 3 * 365 * day);
  store.speed.purge(now - 2 * 365 * day);
}, 3_600_000);
let energyTimer: NodeJS.Timeout | undefined;

// Open dashboards hold live connections and kept-alive requests; without closing them the server waits for every browser to
// leave, and a restart hung until the service manager killed it 90 s later. They are closed at once (the pages reconnect by
// themselves), and if anything still holds the exit up after 5 s, Lumina leaves anyway.
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => { app.log.warn("shutdown took longer than 5 s; exiting anyway"); process.exit(0); }, 5000).unref();
  io.disconnectSockets(true);
  clearInterval(housekeeping);
  clearInterval(socketCheck);
  clearInterval(reminderTimer);
  clearInterval(rulesTimer);
  clearInterval(dailyTimer);
  clearInterval(limitTimer);
  clearInterval(careTimer);
  if (energyTimer) clearInterval(energyTimer);
  scheduler.stop();
  metrics.flush();
  try { daily.flush(); } catch { /* nothing more to do while stopping */ }
  await Promise.race([engine.letGo().catch(() => undefined), new Promise((r) => setTimeout(r, 2500))]);
  await app.close();
  process.exit(0);
}
// One request that trips a bug must not take monitoring down for everyone. The error is logged and Lumina carries on; if errors
// keep coming (five within a minute) something is really broken, and it exits so the service manager starts it afresh.
const strayErrors: number[] = [];
function stray(kind: string, err: unknown) {
  app.log.error({ err }, `${kind}; carrying on`);
  const now = Date.now();
  strayErrors.push(now);
  while (strayErrors.length && now - strayErrors[0] > 60_000) strayErrors.shift();
  if (strayErrors.length >= 5) { app.log.error("too many unexpected errors in a minute; restarting"); process.exit(1); }
}
process.on("unhandledRejection", (err) => stray("unhandled rejection", err));
process.on("uncaughtException", (err) => stray("uncaught exception", err));
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());

try {
  await app.listen({ port: PORT, host: "0.0.0.0" });
} catch (err) {
  app.log.error({ err, port: PORT }, "could not listen");
  if (quarantineConfig()) app.log.error("The saved server settings were set aside; restarting with defaults.");
  process.exit(1);
}
if (restoredFrom) app.log.info({ previousData: restoredFrom }, "restored from backup; previous data kept");
if (tls) {
  const redirectPort = serverConfig.httpRedirectPort;
  if (redirectPort) startHttpRedirect(redirectPort, PORT, app.log);
  app.log.info({ port: PORT, selfSigned: tls.generated }, "serving HTTPS");
}

// The same for the long charts: days that have not been summarised yet, however long Lumina was off.
store.metrics.rollDays(Math.floor(Date.now() / 1000) - 7 * day, clockOffset(siteTz()));
// Once, after the history was moved to the compact tables: every day there are still minutes of, for every reading.
if (!store.settings.get("daysComplete", false)) { store.metrics.rollDays(0, clockOffset(siteTz()), true); store.settings.set("daysComplete", true); }
// Fold the stored power readings into 30-minute slots now (this also backfills history), then keep doing it.
rollupEnergy(store, 0);
energyTimer = setInterval(() => {
  rollupEnergy(store, Math.floor(Date.now() / 1000) - 6 * 3600);
  evaluateBudget();
}, 10 * 60_000);
setTimeout(evaluateBudget, 90_000);
scheduler.start();

await Promise.allSettled(
  store.instances.list().map((row) =>
    registry.start(row.moduleId, row.instanceId, row.config, { intervalMs: row.pollIntervalMs, enabled: row.enabled, position: row.position }).catch((err) => {
      app.log.error({ err, instance: row.instanceId }, "failed to restore instance");
    }),
  ),
);
