export interface ConfigField {
  key: string;
  label: string;
  type: "text" | "textarea" | "password" | "number" | "boolean";
  required?: boolean;
  placeholder?: string;
  help?: string;
  default?: string | number | boolean;
}

export interface ModuleInfo {
  id: string;
  name: string;
  description: string;
  multiInstance: boolean;
  fields: ConfigField[];
  pollIntervalMs: number;
  minPollIntervalMs: number;
}

export type InstanceStatus = "connected" | "degraded" | "disconnected" | "disabled";
export type Severity = "info" | "warning" | "critical";
export type Role = "viewer" | "operator" | "admin";

export interface InstanceUpdate {
  instanceId: string;
  moduleId: string;
  status: InstanceStatus;
  enabled: boolean;
  data: unknown;
  error: string | null;
  at: number | null;
  /** when data was last read successfully */
  okAt?: number | null;
  intervalMs: number;
  defaultIntervalMs: number;
  minIntervalMs: number;
  customInterval: boolean;
  position: number;
  /** an admin locked it: no stop, restart or delete actions */
  protected?: boolean;
  /** the device this one sits behind (its alerts are held back while that one is down) */
  dependsOn?: string | null;
  /** when the current run of failed polls began (ms); null while it answers */
  failingSince?: number | null;
  /** set on the cards a linked Lumina draws for its devices */
  /** `name`: what it is called on the other Lumina (the instanceId here has that Lumina's name in front) */
  remote?: { label: string; name: string; alerts: { severity: string; title: string; detail: string | null; acknowledged?: boolean }[] };
}

export interface ActiveAlert {
  id: number;
  instanceId: string;
  key: string;
  severity: Severity;
  title: string;
  detail: string | null;
  since: number;
  /** a maintenance window is muting this alert's instance */
  suppressed: boolean;
  maintenance: string | null;
  /** someone said "I know, I'm on it": daily reminder emails skip it until `until` (null: until fixed) */
  acknowledged: { by: string; at: number; until: number | null } | null;
  /** when people were told (seconds); null while it is held back */
  notifiedAt?: number | null;
  /** held back: the device it depends on (this name) is down */
  heldBy?: string | null;
  /** waiting a moment to see whether the device it depends on (this name) is down */
  waitingFor?: string | null;
  /** it keeps coming and going: how often within the last hour (0: it does not) */
  flaps?: number;
  /** `flaps` counts a day instead of an hour */
  flapDay?: boolean;
  /** (one that keeps coming and going) not there at the moment, since this time in seconds */
  goneAt?: number | null;
  /** a planned step (a VM that will be suspended): a note here, but sent to everyone who gets messages of this severity */
  tell?: Severity;
  /** passed on by another Lumina: the device there, and the problem in its own words */
  origin?: { site: string; device: string; title: string; acknowledged?: boolean; goneAt?: number };
  /** how often it came up lately, and how long it usually lasted */
  habit?: { times: number; typicalSec: number | null; days: number };
}

/** One of the alerts that come up most often. */
export interface NoisyAlert { instanceId: string; key: string; title: string; severity: Severity; times: number; last: number; typicalSec: number | null }

/** How often a network check was answered, in percent. */
export interface UptimeRow { instanceId: string; name: string; pct: number; days: { day: string; pct: number }[] }

export interface SpeedResult { id: number; instanceId: string; ts: number; downMbps: number | null; upMbps: number | null; latencyMs: number | null; error: string | null }

export interface EventRow {
  id: number;
  ts: number;
  instanceId: string;
  key: string;
  severity: Severity;
  title: string;
  detail: string | null;
  state: "firing" | "resolved";
  resolvedTs: number | null;
}

export interface AlertsPayload {
  active: ActiveAlert[];
  recent: EventRow[];
  muted: string[];
  /** mutes that end by themselves: entry -> time in seconds */
  muteUntil?: Record<string, number>;
}

export interface AuthStatus {
  setupRequired: boolean;
  setupCodeRequired: boolean;
  openAccess: boolean;
  publicView: boolean;
  siteName?: string;
  user: { id: number; username: string; role: "operator" | "admin" } | null;
}

export interface UserInfo {
  id: number;
  username: string;
  role: "operator" | "admin";
  createdAt: number;
  lastLogin: number | null;
  twoFactor: boolean;
}

export type ChannelRoute = "normal" | "both" | "escalation";

export interface QuietHours { enabled: boolean; from: string; to: string; timezone: string | null; letThrough: "critical" | "none" }
export interface EscalationRule { enabled: boolean; afterMinutes: number; minSeverity: "warning" | "critical" }
export interface AlertRules { quietHours: QuietHours; escalation: EscalationRule; quietNow: boolean; siteTimezone: string | null }

export interface Channel {
  id: number;
  name: string;
  type: string;
  enabled: boolean;
  minSeverity: Severity;
  /** normal: ordinary alerts; both: ordinary alerts and escalations; escalation: escalations only */
  route?: ChannelRoute;
  lastError: string | null;
  lastSentAt: number | null;
  /** messages that could not be delivered yet and go out when it works again */
  waiting?: number;
  config: Record<string, string>;
  secretsSet: string[];
}

export interface ReportLine { text: string; value?: string; note?: string; tone?: "good" | "warn" | "bad" }
export interface Report { site: string; from: string; to: string; headline: string; tone: "good" | "warn" | "bad"; sections: { id: string; title: string; lines: ReportLine[] }[] }
export interface ReportSettings { every: "never" | "week" | "month"; day: number; time: string; channels: number[]; devices: boolean }
export interface Advice { id: string; weight: 1 | 2 | 3; title: string; why: string; how: string; instanceId: string | null; items: { id: string; label: string; detail?: string; row?: string }[]; page?: string }
export interface Release { version: string; date: string | null; lines: string[] }
export interface UpdateNews { enabled: boolean; checkedAt: number | null; error: string | null; latest: string | null; news: Release[] }
/** how Lumina itself is doing */
export interface Care {
  version: string; startedAt: number; memoryBytes: number; cpuPct: number; lagMs: number; dbBytes: number; disk: { free: number; total: number } | null;
  copies: { enabled: boolean; keep: number; list: { name: string; at: number; bytes: number }[]; error: string | null };
  devices: { instanceId: string; moduleId: string; up: boolean; tookMs: number | null; usualMs: number | null; intervalMs: number; readings: number }[];
  heartbeat: { host: string | null; at: number | null; error: string | null }; update: UpdateNews; waiting: number;
}

/** a phone or browser that gets notifications directly */
export interface PushDevice { id: number; name: string; username: string; minSeverity: Severity; createdAt: number; lastOk: number | null; lastError: string | null; waiting: number; hash: string }

export interface ChannelType {
  id: string;
  name: string;
  fields: { key: string; label: string; type: "text" | "password"; required?: boolean; placeholder?: string; help?: string }[];
}

export interface AppSettings {
  forecastWarnDays: number;
  eventRetentionDays: number;
  siteName: string;
  sessionIdleMinutes: number;
  alertConfirmPolls: number;
  metricsRetentionDays: number;
  muted: string[];
  publicView: boolean;
}

export interface AuditEntry {
  id: number;
  ts: number;
  user: string | null;
  action: string;
  target: string | null;
  detail: string | null;
  ip: string | null;
}

export interface MetricSeries {
  range: string;
  since: number;
  series: Record<string, [number, number, number, number][]>;
}

export interface ServerInfo {
  version: string;
  dataDir: string;
  running: { port: number; https: boolean; redirectPort: number; selfSigned: boolean };
  config: { port: number; tls: "off" | "auto" | "custom"; httpRedirectPort: number; names: string[]; hsts: boolean };
  overridden: string[];
  certificate: { subject: string; validTo: string; validFrom: string; altNames: string } | null;
  restartSupported: boolean;
  restoredFrom: string | null;
}

export interface MaintenanceWindow {
  id: number;
  name: string;
  scope: string[];
  startTs: number;
  durationS: number;
  repeat: "none" | "daily" | "weekly";
  enabled: boolean;
  note: string | null;
  createdBy: string | null;
}
export interface ActiveMaintenance { id: number; name: string; scope: string[]; endsAt: number; note: string | null; recurring: boolean }
export interface UpcomingMaintenance { id: number; name: string; scope: string[]; start: number; end: number; recurring: boolean }
export interface MaintenanceStatus { now: number; active: ActiveMaintenance[]; upcoming: UpcomingMaintenance[]; windows: MaintenanceWindow[] }

export type SpanUnit = "days" | "months" | "years";
export interface TimeSpan { amount: number; unit: SpanUnit; graceAmount: number; graceUnit: SpanUnit }
/** The time limit of one VM, next to it in its device's data. */
export interface LimitView extends TimeSpan {
  /** ask: the grace period is over, and nobody has said yet whether it is deleted or kept */
  state: "running" | "suspending" | "suspended" | "ask" | "kept" | "deleting";
  endsAt: number;
  sleptAt: number | null;
  askAt: number | null;
  /** started again after its time was over, without more of it */
  woke: boolean;
  /** signed-in people only: the project it is for, and who is reminded by mail */
  note: string | null;
  owner: string | null;
  by: string | null;
  /** why the last try did not work, or what it waits for */
  problem: string | null;
  /** why its owner does not get the mails */
  mailProblem: string | null;
  /** its clock is set right when it is woken (always so before 1.40) */
  clock?: boolean;
}
/** What came of the clock of a VM that was woken (see the Proxmox module's GuestClock). */
export interface GuestClock { state: "setting" | "right" | "wrong" | "unseen" | "held"; behind: number | null; slept: number | null; why: string | null }
/** What to run on the server: without or with the optional rights, for deleting it and for setting its clock. */
export interface SetupText { plain: string; remove: string; clock: string; both: string }
/** The mails about time limits: through which e-mail channel, and which admins get a copy. */
export interface LimitMail { channels: { id: number; name: string }[]; channel: number | null; admins: string[]; /** entered here, instead of whoever the channel writes to */ own: boolean; waiting: number; error: string | null; /** an admin's address that the mail server does not take */ refused: string | null }
/** What a VM needs before it can have a time limit (see the server's GuestCheck). */
export interface LimitCheck {
  check: {
    vmid: number; name: string; node: string; running: boolean; suspended: boolean; blockers: string[]; rights: { suspend: boolean; store: boolean; remove: boolean };
    room: { storage: string; need: number; free: number | null }; startsWithHost: boolean; account: string;
    /** who sets its clock when it wakes up, the guest agent that takes, and the right that is missing for it */
    clock: { by: "server" | "lumina"; agent: "ready" | "off" | "silent" | "refuses" | "unknown"; right: string | null };
    setup: { owner: string | null; one: SetupText; all: SetupText } | null;
  };
  obstacle: string | null;
  protected: boolean;
  /** some channel or phone takes warnings; otherwise they are only shown here */
  told: boolean;
  mail: { ready: boolean; admins: string[] };
  limit: LimitView | null;
}

export interface ScheduleRow {
  id: number;
  name: string;
  instanceId: string;
  actionId: string;
  input: Record<string, unknown>;
  repeat: "once" | "daily" | "weekly";
  atTs: number;
  enabled: boolean;
  lastRunTs: number | null;
  lastStatus: string | null;
  lastMessage: string | null;
  nextRun: number | null;
}
export interface ScheduleTarget { instanceId: string; moduleId: string; actions: { id: string; label: string; dangerous: boolean }[] }

export interface Forecast {
  instanceId: string;
  key: string;
  name: string;
  node: string;
  currentPct: number;
  slopePerDay: number | null;
  daysToFull: number | null;
  r2: number | null;
  spanDays: number;
  status: "growing" | "stable" | "shrinking" | "unclear" | "collecting";
}

export interface Currency { symbol: string; code: string; locale: string; decimals: number; position: "before" | "after" }
export interface TouRule { name: string; days: number[]; start: string; end: string; price: number }
export interface EnergySettings {
  source: string;
  calibration: number;
  extraWatts: number;
  gapFill: "estimate" | "off";
  gapFillMaxHours: number;
  timezone: string | null;
  billingDay: number;
  guestSplit: { baselinePct: number; hostPct: number };
  fixedMonthly: number;
  taxPercent: number;
  budgetMonthly: number | null;
  currency: Currency;
  tariff: {
    type: "flat" | "tou" | "tiered";
    flat: { price: number };
    tou: { defaultPrice: number; rules: TouRule[] };
    tiers: { upToKwh: number | null; price: number }[];
  };
}
export interface EnergySource { key: string; kind: "ups" | "server"; instanceId: string; label: string; first: number; last: number }
/** A custom period: two YYYY-MM-DD dates, both days included. */
export interface Period { from: string; to: string }
export interface Money { energy: number; fixed: number; tax: number; total: number }
export interface GuestShare { instanceId: string; vmid: number; kwh: number; cost: number; avgCores: number; hoursRunning: number }
export interface GuestEnergy { serverKwh: number; serverCost: number; hostKwh: number; unattributedKwh: number; coverage: number; list: GuestShare[]; unmeasured?: string[] }
export interface EnergyResult {
  guests: GuestEnergy | null;
  guestNames: Record<string, { name: string; type: string; node: string }>;
  range: string;
  from: number;
  to: number;
  timezone: string;
  source: EnergySource | null;
  sources: EnergySource[];
  currency: Currency;
  tariffType: "flat" | "tou" | "tiered";
  kwh: number;
  estimatedKwh: number;
  cost: Money;
  avgW: number | null;
  peakW: number | null;
  minW: number | null;
  coverage: number;
  adjustments: { calibration: number; extraWatts: number; gapFill: string };
  granularity: "hour" | "day";
  series: { t: number; label: string; kwh: number; cost: number; avgW: number | null }[];
  byHour: { hour: number; avgW: number }[];
  breakdown: { serverKwh: number; otherKwh: number; serverLabel: string; otherLabel: string; serverShare: number } | null;
  projection: { kwh: number; cost: Money; avgDailyKwh: number; daysLeft: number } | null;
  budget: { amount: number; used: number; projected: number | null; usedPct: number; projectedPct: number | null } | null;
  /** the same length of time before it, when enough of it was measured */
  previous?: { from: number; to: number; kwh: number; cost: number } | null;
  settingsNote: string | null;
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public needsCode = false) {
    super(message);
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: "same-origin",
    ...init,
    headers: { ...(init?.body ? { "content-type": "application/json" } : {}), ...init?.headers },
  });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    let needsCode = false;
    try {
      const j = await res.json();
      if (j?.error) message = String(j.error);
      needsCode = j?.needsCode === true;
    } catch { /* not JSON */ }
    if (res.status === 401 && !path.startsWith("/auth/login") && !path.startsWith("/auth/setup")) {
      window.dispatchEvent(new CustomEvent("lumina:unauthorized"));
    }
    throw new ApiError(res.status, message, needsCode);
  }
  return res.json() as Promise<T>;
}

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
const enc = encodeURIComponent;
const historyAt = (id: string, far?: { via: string; device: string } | null) => (far ? `/instances/${enc(far.via)}/devices/${enc(far.device)}` : `/instances/${enc(id)}`);

export interface SummaryReading {
  key: string; label: string; kind: string; unit: string;
  min: number; minAt: number; max: number; maxAt: number; mean: number;
  firstAt: number; lastAt: number; kwh?: number;
  days: { day: string; min: number; mean: number; max: number }[];
}
export interface SummaryDevice {
  instanceId: string; moduleId: string | null; readings: SummaryReading[];
  checks: { total: number; failed: number };
  problems: { critical: number; warning: number; info: number };
  activeNow: { critical: number; warning: number; info: number };
}
export interface SummaryResult { from: string; to: string; today: string; tz: string | null; firstDay: string | null; generatedAt: number; devices: SummaryDevice[] }

export const api = {
  authStatus: () => req<AuthStatus>("/auth/status"),
  skipSetup: (setupCode?: string) => req("/auth/skip-setup", json("POST", { setupCode })),
  setup: (username: string, password: string, setupCode?: string) => req("/auth/setup", json("POST", { username, password, setupCode })),
  probeFingerprint: (url: string) => req<{ fingerprint: string }>("/probe-fingerprint", json("POST", { url })),
  sshSetup: (host: string) => req<{ publicKey: string; from: string | null; line: string; install: string }>("/ssh/setup", json("POST", { host })),
  login: (username: string, password: string, code?: string) => req("/auth/login", json("POST", { username, password, code })),
  twoFactor: () => req<{ enabled: boolean; recoveryLeft: number }>("/auth/2fa"),
  twoFactorSetup: (password: string) => req<{ secret: string; uri: string }>("/auth/2fa/setup", json("POST", { password })),
  twoFactorEnable: (code: string) => req<{ recoveryCodes: string[] }>("/auth/2fa/enable", json("POST", { code })),
  twoFactorDisable: (password: string, code: string) => req("/auth/2fa/disable", json("POST", { password, code })),
  twoFactorRecovery: (password: string, code: string) => req<{ recoveryCodes: string[] }>("/auth/2fa/recovery", json("POST", { password, code })),
  logout: () => req("/auth/logout", { method: "POST" }),
  changePassword: (current: string, next: string) => req("/auth/password", json("POST", { current, next })),

  modules: () => req<ModuleInfo[]>("/modules"),
  instances: () => req<InstanceUpdate[]>("/instances"),
  addInstance: (moduleId: string, instanceId: string, config: unknown, pollIntervalSec?: number | null, dependsOn?: string | null) =>
    req("/instances", json("POST", { moduleId, instanceId, config, pollIntervalSec, dependsOn })),
  getConfig: (id: string) => req<{ moduleId: string; config: Record<string, unknown>; pollIntervalSec: number | null; dependsOn?: string | null }>(`/instances/${enc(id)}/config`),
  renameInstance: (id: string, name: string) => req<{ ok: boolean; name: string }>(`/instances/${enc(id)}/name`, json("PUT", { name })),
  setProtected: (id: string, on: boolean) => req(`/instances/${enc(id)}/protected`, json("POST", { on })),
  updateInstance: (id: string, config: unknown, pollIntervalSec?: number | null, dependsOn?: string | null) => req(`/instances/${enc(id)}`, json("PUT", { config, pollIntervalSec, dependsOn })),
  removeInstance: (id: string) => req(`/instances/${enc(id)}`, { method: "DELETE" }),
  setEnabled: (id: string, enabled: boolean) => req(`/instances/${enc(id)}/enabled`, json("POST", { enabled })),
  reorder: (order: string[]) => req("/instances-order", json("PUT", { order })),
  refresh: (id: string) => req(`/instances/${enc(id)}/refresh`, { method: "POST" }),
  action: (id: string, action: string, input: unknown) => req<{ ok: boolean; result: unknown }>(`/instances/${enc(id)}/actions/${action}`, json("POST", input)),
  /** `far`: a device of another Lumina, whose history is kept there and passed on by the device here that stands for that Lumina */
  metrics: (id: string, keys: string[], range: string, far?: { via: string; device: string } | null) => req<MetricSeries>(`${historyAt(id, far)}/metrics?range=${range}&keys=${keys.map(enc).join(",")}`),
  metricKeys: (id: string, far?: { via: string; device: string } | null) => req<string[]>(`${historyAt(id, far)}/metric-keys`),

  alerts: () => req<AlertsPayload>("/alerts"),
  speedTests: (f: { instance?: string; since?: number; limit?: number } = {}) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== "") p.set(k, String(v));
    return req<SpeedResult[]>(`/speedtests?${p}`);
  },
  alertHistory: (f: { before?: number; instance?: string; severity?: string; state?: string; q?: string; since?: number; limit?: number }) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== "") p.set(k, String(v));
    return req<{ events: EventRow[]; hasMore: boolean; total: number; instances: string[] }>(`/alerts/history?${p}`);
  },
  noisyAlerts: (days = 30) => req<{ days: number; total: number; list: NoisyAlert[] }>(`/alerts/noisy?days=${days}`),
  mute: (key: string, instanceId?: string, hours?: number | null) => req("/alerts/mute", json("POST", { key, instanceId, hours })),
  acknowledge: (key: string, instanceId: string, hours: number | null) => req("/alerts/ack", json("POST", { key, instanceId, hours })),
  unacknowledge: (key: string, instanceId: string) => req(`/alerts/ack?key=${enc(key)}&instanceId=${enc(instanceId)}`, { method: "DELETE" }),
  unmute: (key: string, instanceId?: string) => req(`/alerts/mute?key=${enc(key)}${instanceId ? `&instanceId=${enc(instanceId)}` : ""}`, { method: "DELETE" }),

  channelTypes: () => req<ChannelType[]>("/channel-types"),
  channels: () => req<Channel[]>("/channels"),
  addChannel: (c: unknown) => req("/channels", json("POST", c)),
  updateChannel: (id: number, c: unknown) => req(`/channels/${id}`, json("PUT", c)),
  deleteChannel: (id: number) => req(`/channels/${id}`, { method: "DELETE" }),
  testChannel: (id: number) => req<{ ok: boolean; error?: string }>(`/channels/${id}/test`, { method: "POST" }),

  pushDevices: () => req<{ publicKey: string; devices: PushDevice[] }>("/push"),
  addPushDevice: (d: { name: string; minSeverity: string; subscription: { endpoint: string; keys: { p256dh: string; auth: string } } }) => req<{ id: number }>("/push", json("POST", d)),
  updatePushDevice: (id: number, minSeverity: string) => req(`/push/${id}`, json("PUT", { minSeverity })),
  deletePushDevice: (id: number) => req(`/push/${id}`, { method: "DELETE" }),
  testPushDevice: (id: number) => req<{ ok: boolean; error?: string }>(`/push/${id}/test`, { method: "POST" }),

  users: () => req<UserInfo[]>("/users"),
  tokens: () => req<{ id: number; name: string; createdAt: number; lastUsed: number | null; createdBy: string | null; detail: boolean; expiresAt: number | null }[]>("/tokens"),
  createToken: (name: string, detail = false, days: number | null = null) => req<{ id: number; name: string; token: string }>("/tokens", json("POST", { name, detail, days })),
  deleteToken: (id: number) => req(`/tokens/${id}`, { method: "DELETE" }),
  addUser: (username: string, password: string, role: string) => req("/users", json("POST", { username, password, role })),
  updateUser: (id: number, patch: { role?: string; password?: string; resetTwoFactor?: true }) => req(`/users/${id}`, json("PUT", patch)),
  deleteUser: (id: number) => req(`/users/${id}`, { method: "DELETE" }),

  alertRules: () => req<AlertRules>("/alert-rules"),
  saveAlertRules: (r: { quietHours: QuietHours; escalation: EscalationRule }) => req<{ ok: true; quietNow: boolean }>("/alert-rules", json("PUT", r)),
  settings: () => req<AppSettings>("/settings"),
  saveSettings: (s: Omit<AppSettings, "muted">) => req("/settings", json("PUT", s)),
  report: (from: string, to: string) => req<Report>(`/report?from=${from}&to=${to}`),
  reportSettings: () => req<ReportSettings & { timezone: string | null }>("/report/settings"),
  saveReportSettings: (s: ReportSettings) => req("/report/settings", json("PUT", s)),
  sendReport: (s: ReportSettings) => req("/report/send", json("POST", s)),
  checkup: () => req<{ list: Advice[]; hidden: number }>("/checkup"),
  hideAdvice: (id: string) => req("/checkup/hide", json("POST", { id })),
  showAdvice: () => req("/checkup/hide", { method: "DELETE" }),
  care: () => req<Care>("/server/care"),
  update: () => req<UpdateNews>("/server/update"),
  saveCare: (b: { copies?: { enabled: boolean; keep: number }; updateCheck?: boolean; heartbeat?: string | null }) => req<{ ok: true; heartbeat: { at: number | null; error: string | null }; update: UpdateNews }>("/server/care", json("PUT", b)),
  makeCopy: () => req("/server/copies", { method: "POST" }),
  restoreCopy: (name: string) => req(`/server/copies/${enc(name)}/restore`, { method: "POST" }),
  server: () => req<ServerInfo>("/server"),
  saveServer: (c: ServerInfo["config"]) => req<{ restartRequired: boolean; url: string }>("/server", json("PUT", c)),
  uploadCertificate: (cert: string, key: string) => req<{ ok: boolean; certificate: NonNullable<ServerInfo["certificate"]> }>("/server/certificate", json("POST", { cert, key })),
  restart: () => req("/server/restart", { method: "POST" }),
  restore: (bundle: unknown, passphrase: string) => req("/restore", json("POST", { bundle, passphrase })),
  restoreFirstRun: (bundle: unknown, passphrase: string, setupCode?: string) => req<{ ok: boolean; restarting: boolean }>("/auth/restore", json("POST", { bundle, passphrase, setupCode })),
  backup: async (passphrase: string, includeHistory: boolean): Promise<Blob> => {
    const res = await fetch("/api/backup", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ passphrase, includeHistory }) });
    if (!res.ok) {
      let m = `${res.status} ${res.statusText}`;
      try { m = (await res.json()).error ?? m; } catch { /* not JSON */ }
      throw new ApiError(res.status, m);
    }
    return res.blob();
  },
  maintenance: () => req<MaintenanceStatus>("/maintenance"),
  startMaintenance: (b: { scope: string[]; minutes: number; name?: string; note?: string }) => req<{ id: number }>("/maintenance/start", json("POST", b)),
  endMaintenance: (id: number) => req(`/maintenance/${id}/end`, { method: "POST" }),
  createWindow: (b: unknown) => req("/maintenance", json("POST", b)),
  updateWindow: (id: number, b: unknown) => req(`/maintenance/${id}`, json("PUT", b)),
  deleteWindow: (id: number) => req(`/maintenance/${id}`, { method: "DELETE" }),

  limitCheck: (id: string, vmid: number) => req<LimitCheck>(`/instances/${enc(id)}/guests/${vmid}/limit`),
  setLimit: (id: string, vmid: number, b: (TimeSpan & { note: string | null; owner: string | null; clock: boolean }) | { keep: true; graceAmount: number; graceUnit: SpanUnit; note: string | null; owner: string | null; clock: boolean } | { permanent: true }) => req<{ limit: LimitView | null; woken: boolean }>(`/instances/${enc(id)}/guests/${vmid}/limit`, json("PUT", b)),
  suspendGuest: (id: string, vmid: number) => req<{ limit: LimitView }>(`/instances/${enc(id)}/guests/${vmid}/limit/suspend`, { method: "POST" }),
  keepGuest: (id: string, vmid: number) => req<{ limit: LimitView }>(`/instances/${enc(id)}/guests/${vmid}/limit/keep`, { method: "POST" }),
  deleteGuest: (id: string, vmid: number, name: string) => req<{ done: boolean }>(`/instances/${enc(id)}/guests/${vmid}/limit/delete`, json("POST", { name })),
  limitDates: (b: TimeSpan, over?: number) => req<{ endsAt: number; askAt: number; hour: number; tz: string | null }>(`/limit-dates?amount=${b.amount}&unit=${b.unit}&graceAmount=${b.graceAmount}&graceUnit=${b.graceUnit}${over ? `&over=${over}` : ""}`),
  limitMail: () => req<LimitMail>("/limit-mail"),
  saveLimitMail: (b: { channel: number | null; admins: string | null }) => req<LimitMail>("/limit-mail", json("PUT", b)),
  limitMailExample: () => req<{ ok: boolean; error?: string; to?: string[] }>("/limit-mail/test", { method: "POST" }),

  schedules: () => req<ScheduleRow[]>("/schedules"),
  scheduleTargets: () => req<ScheduleTarget[]>("/schedule-targets"),
  createSchedule: (b: unknown) => req("/schedules", json("POST", b)),
  updateSchedule: (id: number, b: unknown) => req(`/schedules/${id}`, json("PUT", b)),
  setScheduleEnabled: (id: number, enabled: boolean) => req(`/schedules/${id}/enabled`, json("POST", { enabled })),
  runScheduleNow: (id: number) => req(`/schedules/${id}/run-now`, { method: "POST" }),
  deleteSchedule: (id: number) => req(`/schedules/${id}`, { method: "DELETE" }),

  uptime: (days = 30) => req<{ from: string; to: string; checks: UptimeRow[] }>(`/uptime?days=${days}`),
  summary: (from?: string, to?: string) => req<SummaryResult>(`/summary${from ? `?from=${from}&to=${to ?? from}` : ""}`),
  energy: (range: string, tz: string, p?: Period) => req<EnergyResult>(`/energy?range=${range}&tz=${enc(tz)}${p && range === "custom" ? `&from=${p.from}&to=${p.to}` : ""}`),
  energySettings: () => req<{ settings: EnergySettings; sources: EnergySource[] }>("/energy/settings"),
  saveEnergySettings: (s: EnergySettings) => req("/energy/settings", json("PUT", s)),
  previewEnergy: (settings: EnergySettings, range: string, tz: string, p?: Period) => req<EnergyResult>("/energy/preview", json("POST", { settings, range, tz, ...(range === "custom" && p ? p : {}) })),
  calibrate: (b: { from: number; to: number; meterKwh: number }) =>
    req<{ source: EnergySource; luminaKwh: number; estimatedKwh: number; coverage: number; meterKwh: number; factor: number }>("/energy/calibrate", json("POST", b)),
  forecast: () => req<Forecast[]>("/forecast"),

  audit: (limit = 150) => req<AuditEntry[]>(`/audit?limit=${limit}`),
};
