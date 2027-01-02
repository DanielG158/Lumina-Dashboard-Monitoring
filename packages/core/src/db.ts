import { statSync, statfsSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { decrypt, encrypt, isEncrypted, loadKey } from "./crypto.js";
import type { Letter } from "./email.js";
import type { Notification } from "./notify.js";

export interface InstanceRow {
  instanceId: string;
  moduleId: string;
  config: Record<string, unknown>;
  pollIntervalMs: number | null;
  enabled: boolean;
  position: number;
}

export interface UserRow {
  id: number;
  username: string;
  role: "admin" | "operator" | "viewer";
  passwordHash: string;
  createdAt: number;
  lastLogin: number | null;
  /** optional second sign-in step (authenticator app) is switched on for this account */
  twoFactor: boolean;
}

export interface MaintenanceRow {
  id: number;
  name: string;
  scope: string[];
  startTs: number;
  durationS: number;
  repeat: "none" | "daily" | "weekly";
  enabled: boolean;
  note: string | null;
  createdBy: string | null;
  endedTs: number | null;
  skipUntil: number | null;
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
  createdBy: string | null;
}

export type SpanUnit = "days" | "months" | "years";

/** The time limit of one VM: when it is suspended, and what became of it. */
export interface LimitRow {
  instanceId: string;
  vmid: number;
  /** which VM it was set for: a number can be given to another one later */
  uid: string | null;
  name: string;
  amount: number;
  unit: SpanUnit;
  graceAmount: number;
  graceUnit: SpanUnit;
  /** the project it is for */
  note: string | null;
  /** who is reminded by mail: addresses, separated by commas */
  owner: string | null;
  createdBy: string | null;
  /** its clock is set right when it is woken */
  clock: boolean;
  /** when it was given its time (0: warn about the end in any case) */
  setAt: number;
  /** when it is suspended */
  endsAt: number;
  /** since when it has been suspended (or off) because its time was over; null while its time runs */
  sleptAt: number | null;
  /** when Lumina asks whether to delete it */
  askAt: number | null;
  /** an admin chose to keep it: it stays suspended, and nobody is asked again */
  kept: boolean;
  /** started again without more time: since when, and whether it only came up with its server */
  wokeAt: number | null;
  wokeWithHost: boolean;
  /** what Proxmox is doing with it right now */
  task: { kind: "suspend" | "delete"; id: string; at: number } | null;
  /** the last try, why it failed, or what it is waiting for */
  triedAt: number | null;
  error: string | null;
  waiting: string | null;
  /** the mails that were written about it since it got its time ("soon14", "suspended", ...) */
  mailed: string[];
  /** why its owner does not get them */
  mailError: string | null;
}

/** A mail that is on its way: it stays here until the mail server has taken it. */
export interface MailRow {
  id: number;
  /** the VM it is about, so that a problem with it can be shown there */
  instanceId: string;
  vmid: number;
  to: string[];
  cc: string[];
  letter: Letter;
  createdAt: number;
  tries: number;
  nextTry: number;
}

export interface EventRow {
  id: number;
  ts: number;
  instanceId: string;
  key: string;
  severity: "info" | "warning" | "critical";
  title: string;
  detail: string | null;
  state: "firing" | "resolved";
  resolvedTs: number | null;
  /** false while the alert was raised during a maintenance window and nobody has been told yet */
  notified: boolean;
}

export interface ChannelRow {
  id: number;
  name: string;
  type: string;
  config: Record<string, string>;
  enabled: boolean;
  minSeverity: "info" | "warning" | "critical";
  /** "normal": ordinary alerts only; "both": ordinary alerts and escalations; "escalation": escalations only */
  route: ChannelRoute;
  lastError: string | null;
  lastSentAt: number | null;
}

export interface DailyRow {
  instanceId: string; key: string; day: string; label: string; kind: string; unit: string;
  min: number; minAt: number; max: number; maxAt: number; sum: number; count: number; firstAt: number; lastAt: number;
}

export interface PushDeviceRow {
  id: number;
  userId: number;
  username: string;
  name: string;
  endpointHash: string;
  minSeverity: "info" | "warning" | "critical";
  createdAt: number;
  lastOk: number | null;
  lastError: string | null;
  keys: { endpoint: string; p256dh: string; auth: string };
}

export type ChannelRoute = "normal" | "both" | "escalation";

export type Store = ReturnType<typeof openDb>;

export function openDb(path: string) {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  const key = loadKey(path);
  const seal = (v: unknown) => encrypt(key, JSON.stringify(v));
  const open = <T>(s: string) => JSON.parse(decrypt(key, s)) as T;

  db.exec(`
    CREATE TABLE IF NOT EXISTS module_instances (
      instance_id TEXT PRIMARY KEY,
      module_id   TEXT NOT NULL,
      config      TEXT NOT NULL,
      created_at  INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS module_memory (instance_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (instance_id, key));
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role          TEXT NOT NULL DEFAULT 'viewer',
      created_at    INTEGER NOT NULL DEFAULT (unixepoch()),
      last_login    INTEGER
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      last_seen  INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      ip         TEXT,
      user_agent TEXT
    );
    -- Browsers and phones that get notifications directly. The address is as good as a password for reaching them, so it is stored
    -- encrypted; its hash only serves to recognise the same browser again.
    CREATE TABLE IF NOT EXISTS push_devices (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name          TEXT NOT NULL,
      endpoint_hash TEXT NOT NULL UNIQUE,
      keys          TEXT NOT NULL,
      min_severity  TEXT NOT NULL DEFAULT 'warning',
      created_at    INTEGER NOT NULL,
      last_ok       INTEGER,
      last_error    TEXT
    );
    -- Messages that could not be delivered yet, per place they go to ("channel:3", "push:1").
    CREATE TABLE IF NOT EXISTS outbox (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      target     TEXT NOT NULL,
      message    TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS outbox_target ON outbox(target, id);
    CREATE TABLE IF NOT EXISTS audit_log (
      id     INTEGER PRIMARY KEY AUTOINCREMENT,
      ts     INTEGER NOT NULL,
      user   TEXT,
      action TEXT NOT NULL,
      target TEXT,
      detail TEXT,
      ip     TEXT
    );
    CREATE INDEX IF NOT EXISTS audit_ts ON audit_log(ts);
    CREATE TABLE IF NOT EXISTS events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      ts          INTEGER NOT NULL,
      instance_id TEXT NOT NULL,
      key         TEXT NOT NULL,
      severity    TEXT NOT NULL,
      title       TEXT NOT NULL,
      detail      TEXT,
      state       TEXT NOT NULL,
      resolved_ts INTEGER
    );
    CREATE INDEX IF NOT EXISTS events_state ON events(state);
    CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
    CREATE INDEX IF NOT EXISTS events_key ON events(instance_id, key, ts);
    CREATE TABLE IF NOT EXISTS channels (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT NOT NULL,
      type         TEXT NOT NULL,
      config       TEXT NOT NULL,
      enabled      INTEGER NOT NULL DEFAULT 1,
      min_severity TEXT NOT NULL DEFAULT 'warning',
      last_error   TEXT,
      last_sent_at INTEGER
    );
    -- Chart history: one row per reading and minute. The names are kept once, in "series"; that makes this a quarter of the size it had
    -- when every row repeated them (table "metrics", moved over by moveHistory below). Finished days are kept much longer, as one row.
    CREATE TABLE IF NOT EXISTS series (id INTEGER PRIMARY KEY, instance_id TEXT NOT NULL, key TEXT NOT NULL, UNIQUE (instance_id, key));
    CREATE TABLE IF NOT EXISTS samples (series INTEGER NOT NULL, ts INTEGER NOT NULL, value REAL NOT NULL, PRIMARY KEY (series, ts)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS sample_days (series INTEGER NOT NULL, day INTEGER NOT NULL, avg REAL NOT NULL, min REAL NOT NULL, max REAL NOT NULL, PRIMARY KEY (series, day)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS daily_stats (
      instance_id TEXT NOT NULL,
      key         TEXT NOT NULL,
      day         TEXT NOT NULL,
      label       TEXT NOT NULL,
      kind        TEXT NOT NULL,
      unit        TEXT NOT NULL,
      min         REAL NOT NULL,
      min_at      INTEGER NOT NULL,
      max         REAL NOT NULL,
      max_at      INTEGER NOT NULL,
      sum         REAL NOT NULL,
      count       INTEGER NOT NULL,
      first_at    INTEGER NOT NULL,
      last_at     INTEGER NOT NULL,
      PRIMARY KEY (instance_id, key, day)
    );
    CREATE INDEX IF NOT EXISTS daily_stats_day ON daily_stats(day);
    CREATE TABLE IF NOT EXISTS maintenance (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      scope       TEXT NOT NULL,
      start_ts    INTEGER NOT NULL,
      duration_s  INTEGER NOT NULL,
      repeat      TEXT NOT NULL DEFAULT 'none',
      enabled     INTEGER NOT NULL DEFAULT 1,
      note        TEXT,
      created_by  TEXT,
      ended_ts    INTEGER,
      skip_until  INTEGER
    );
    CREATE TABLE IF NOT EXISTS schedules (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT NOT NULL,
      instance_id  TEXT NOT NULL,
      action_id    TEXT NOT NULL,
      input        TEXT NOT NULL,
      repeat       TEXT NOT NULL DEFAULT 'once',
      at_ts        INTEGER NOT NULL,
      enabled      INTEGER NOT NULL DEFAULT 1,
      last_run_ts  INTEGER,
      last_status  TEXT,
      last_message TEXT,
      created_by   TEXT
    );
    -- Time limits of VMs: when each is suspended, and what became of it.
    CREATE TABLE IF NOT EXISTS guest_limits (
      instance_id    TEXT NOT NULL,
      vmid           INTEGER NOT NULL,
      uid            TEXT,
      name           TEXT NOT NULL,
      amount         INTEGER NOT NULL,
      unit           TEXT NOT NULL,
      grace_amount   INTEGER NOT NULL,
      grace_unit     TEXT NOT NULL,
      note           TEXT,
      created_by     TEXT,
      set_at         INTEGER NOT NULL,
      ends_at        INTEGER NOT NULL,
      slept_at       INTEGER,
      ask_at         INTEGER,
      kept           INTEGER NOT NULL DEFAULT 0,
      woke_at        INTEGER,
      woke_with_host INTEGER NOT NULL DEFAULT 0,
      task           TEXT,
      tried_at       INTEGER,
      error          TEXT,
      waiting        TEXT,
      owner          TEXT,
      mailed         TEXT NOT NULL DEFAULT '[]',
      mail_error     TEXT,
      clock          INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (instance_id, vmid)
    );
    -- Mails about them that the mail server has not taken yet.
    CREATE TABLE IF NOT EXISTS limit_mails (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      instance_id TEXT NOT NULL,
      vmid        INTEGER NOT NULL,
      send_to     TEXT NOT NULL,
      copy_to     TEXT NOT NULL,
      letter      TEXT NOT NULL,
      created_at  INTEGER NOT NULL,
      tries       INTEGER NOT NULL DEFAULT 0,
      next_try    INTEGER NOT NULL DEFAULT 0
    );
    -- Every internet speed test result (the speed test itself runs in the Network checks module).
    CREATE TABLE IF NOT EXISTS speed_results (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      instance_id TEXT NOT NULL,
      ts          INTEGER NOT NULL,
      down_mbps   REAL,
      up_mbps     REAL,
      latency_ms  REAL,
      error       TEXT,
      UNIQUE (instance_id, ts)
    );
    -- Read-only access tokens for other Lumina servers (only a hash is kept).
    CREATE TABLE IF NOT EXISTS api_tokens (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      last_used  INTEGER,
      created_by TEXT
    );
    -- Average cores in use per guest per 30-minute slot (a row exists only while the guest was running).
    CREATE TABLE IF NOT EXISTS energy_guest_buckets (
      instance_id TEXT NOT NULL,
      vmid        INTEGER NOT NULL,
      ts          INTEGER NOT NULL,
      cores       REAL NOT NULL,
      PRIMARY KEY (instance_id, vmid, ts)
    );
    -- Average power per 30-minute slot, kept long after the minute-by-minute history is purged.
    CREATE TABLE IF NOT EXISTS energy_buckets (
      source_key TEXT NOT NULL,
      ts         INTEGER NOT NULL,
      avg_w      REAL NOT NULL,
      peak_w     REAL NOT NULL,
      min_w      REAL NOT NULL,
      samples    INTEGER NOT NULL,
      PRIMARY KEY (source_key, ts)
    );
  `);

  moveHistory(db, path);
  shrink(db, path);
  const userCols = (db.prepare("PRAGMA table_info(users)").all() as { name: string }[]).map((c) => c.name);
  if (!userCols.includes("totp_secret")) db.exec("ALTER TABLE users ADD COLUMN totp_secret TEXT");
  if (!userCols.includes("totp_pending")) db.exec("ALTER TABLE users ADD COLUMN totp_pending TEXT");
  if (!userCols.includes("totp_step")) db.exec("ALTER TABLE users ADD COLUMN totp_step INTEGER NOT NULL DEFAULT 0");
  if (!userCols.includes("recovery")) db.exec("ALTER TABLE users ADD COLUMN recovery TEXT");

  const tokenCols = (db.prepare("PRAGMA table_info(api_tokens)").all() as { name: string }[]).map((c) => c.name);
  if (!tokenCols.includes("detail")) db.exec("ALTER TABLE api_tokens ADD COLUMN detail INTEGER NOT NULL DEFAULT 0");
  if (!tokenCols.includes("expires_at")) db.exec("ALTER TABLE api_tokens ADD COLUMN expires_at INTEGER");

  const limitCols = (db.prepare("PRAGMA table_info(guest_limits)").all() as { name: string }[]).map((c) => c.name);
  if (!limitCols.includes("clock")) db.exec("ALTER TABLE guest_limits ADD COLUMN clock INTEGER NOT NULL DEFAULT 1");

  const eventCols = (db.prepare("PRAGMA table_info(events)").all() as { name: string }[]).map((c) => c.name);
  if (!eventCols.includes("notified")) db.exec("ALTER TABLE events ADD COLUMN notified INTEGER NOT NULL DEFAULT 1");

  const channelCols = (db.prepare("PRAGMA table_info(channels)").all() as { name: string }[]).map((c) => c.name);
  if (!channelCols.includes("route")) db.exec("ALTER TABLE channels ADD COLUMN route TEXT NOT NULL DEFAULT 'normal'");

  const cols = (db.prepare("PRAGMA table_info(module_instances)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("poll_interval_ms")) db.exec("ALTER TABLE module_instances ADD COLUMN poll_interval_ms INTEGER");
  if (!cols.includes("enabled")) db.exec("ALTER TABLE module_instances ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1");
  if (!cols.includes("position")) {
    db.exec("ALTER TABLE module_instances ADD COLUMN position INTEGER NOT NULL DEFAULT 0");
    db.exec("UPDATE module_instances SET position = rowid");
  }

  // Credentials written by older versions were plaintext JSON; seal them on first start.
  for (const r of db.prepare("SELECT instance_id, config FROM module_instances").all() as { instance_id: string; config: string }[]) {
    if (!isEncrypted(r.config)) {
      db.prepare("UPDATE module_instances SET config = ? WHERE instance_id = ?").run(seal(JSON.parse(r.config)), r.instance_id);
    }
  }

  type RawInstance = { instance_id: string; module_id: string; config: string; poll_interval_ms: number | null; enabled: number; position: number };
  const toInstance = (r: RawInstance): InstanceRow => ({
    instanceId: r.instance_id,
    moduleId: r.module_id,
    config: open(r.config),
    pollIntervalMs: r.poll_interval_ms,
    enabled: r.enabled === 1,
    position: r.position,
  });

  type RawUser = { id: number; username: string; password_hash: string; role: UserRow["role"]; created_at: number; last_login: number | null; totp_secret: string | null; totp_pending: string | null; totp_step: number; recovery: string | null };
  const toUser = (r: RawUser): UserRow => ({
    id: r.id, username: r.username, role: r.role, passwordHash: r.password_hash, createdAt: r.created_at, lastLogin: r.last_login, twoFactor: r.totp_secret !== null,
  });

  type RawEvent = { id: number; ts: number; instance_id: string; key: string; severity: EventRow["severity"]; title: string; detail: string | null; state: EventRow["state"]; resolved_ts: number | null; notified: number };
  const toEvent = (r: RawEvent): EventRow => ({
    id: r.id, ts: r.ts, instanceId: r.instance_id, key: r.key, severity: r.severity, title: r.title, detail: r.detail, state: r.state, resolvedTs: r.resolved_ts, notified: r.notified === 1,
  });

  type RawMaint = { id: number; name: string; scope: string; start_ts: number; duration_s: number; repeat: MaintenanceRow["repeat"]; enabled: number; note: string | null; created_by: string | null; ended_ts: number | null; skip_until: number | null };
  const toMaint = (r: RawMaint): MaintenanceRow => ({
    id: r.id, name: r.name, scope: JSON.parse(r.scope), startTs: r.start_ts, durationS: r.duration_s, repeat: r.repeat, enabled: r.enabled === 1,
    note: r.note, createdBy: r.created_by, endedTs: r.ended_ts, skipUntil: r.skip_until,
  });

  type RawSched = { id: number; name: string; instance_id: string; action_id: string; input: string; repeat: ScheduleRow["repeat"]; at_ts: number; enabled: number; last_run_ts: number | null; last_status: string | null; last_message: string | null; created_by: string | null };
  const toSched = (r: RawSched): ScheduleRow => ({
    id: r.id, name: r.name, instanceId: r.instance_id, actionId: r.action_id, input: JSON.parse(r.input), repeat: r.repeat, atTs: r.at_ts,
    enabled: r.enabled === 1, lastRunTs: r.last_run_ts, lastStatus: r.last_status, lastMessage: r.last_message, createdBy: r.created_by,
  });

  type RawLimit = {
    instance_id: string; vmid: number; uid: string | null; name: string; amount: number; unit: SpanUnit; grace_amount: number; grace_unit: SpanUnit; note: string | null; created_by: string | null;
    set_at: number; ends_at: number; slept_at: number | null; ask_at: number | null; kept: number; woke_at: number | null; woke_with_host: number; task: string | null; tried_at: number | null; error: string | null; waiting: string | null; owner: string | null; mailed: string; mail_error: string | null; clock: number;
  };
  const toLimit = (r: RawLimit): LimitRow => ({
    instanceId: r.instance_id, vmid: r.vmid, uid: r.uid, name: r.name, amount: r.amount, unit: r.unit, graceAmount: r.grace_amount, graceUnit: r.grace_unit, note: r.note, createdBy: r.created_by,
    setAt: r.set_at, endsAt: r.ends_at, sleptAt: r.slept_at, askAt: r.ask_at, kept: r.kept === 1, wokeAt: r.woke_at, wokeWithHost: r.woke_with_host === 1,
    task: r.task ? (JSON.parse(r.task) as LimitRow["task"]) : null, triedAt: r.tried_at, error: r.error, waiting: r.waiting, owner: r.owner, mailed: JSON.parse(r.mailed) as string[], mailError: r.mail_error, clock: r.clock === 1,
  });

  type RawChannel = { id: number; name: string; type: string; config: string; enabled: number; min_severity: ChannelRow["minSeverity"]; route: string | null; last_error: string | null; last_sent_at: number | null };
  const toChannel = (r: RawChannel): ChannelRow => ({
    id: r.id, name: r.name, type: r.type, config: open(r.config), enabled: r.enabled === 1, minSeverity: r.min_severity, route: r.route === "both" || r.route === "escalation" ? r.route : "normal", lastError: r.last_error, lastSentAt: r.last_sent_at,
  });

  const now = () => Math.floor(Date.now() / 1000);

  /** the number a reading's history is kept under */
  const seriesIds = new Map<string, number>();
  const known = (instanceId: string, k: string): number => {
    const name = `${instanceId}\u0000${k}`;
    let id = seriesIds.get(name);
    if (id === undefined) {
      id = (db.prepare("SELECT id FROM series WHERE instance_id = ? AND key = ?").get(instanceId, k) as { id: number } | undefined)?.id;
      if (id === undefined) return -1;
      seriesIds.set(name, id);
    }
    return id;
  };
  const seriesOf = (instanceId: string, k: string): number => {
    const id = known(instanceId, k);
    return id >= 0 ? id : Number(db.prepare("INSERT INTO series (instance_id, key) VALUES (?, ?)").run(instanceId, k).lastInsertRowid);
  };
  const dropSeries = (instanceId: string) => {
    for (const { id } of db.prepare("SELECT id FROM series WHERE instance_id = ?").all(instanceId) as { id: number }[]) {
      db.prepare("DELETE FROM samples WHERE series = ?").run(id);
      db.prepare("DELETE FROM sample_days WHERE series = ?").run(id);
    }
    db.prepare("DELETE FROM series WHERE instance_id = ?").run(instanceId);
    seriesIds.clear();
  };

  return {
    backup: (dest: string) => db.backup(dest),
    /** A copy without the minute-by-minute chart history and without sign-ins: a few MB, made in a moment. */
    smallCopy: (dest: string) => smallCopy(path, dest),
    /** After a small copy was put back: takes the chart history along from the database that was in use until then. */
    adoptHistory(from: string) {
      db.prepare("ATTACH ? AS was").run(from);
      try {
        if (!db.prepare("SELECT 1 FROM was.sqlite_master WHERE name = 'samples'").get()) return;
        db.transaction(() => db.exec(`
          INSERT OR IGNORE INTO main.series (instance_id, key) SELECT instance_id, key FROM was.series;
          INSERT OR IGNORE INTO main.samples (series, ts, value) SELECT s.id, o.ts, o.value FROM was.series w JOIN main.series s ON s.instance_id = w.instance_id AND s.key = w.key JOIN was.samples o ON o.series = w.id ORDER BY s.id, o.ts;
          INSERT OR IGNORE INTO main.sample_days (series, day, avg, min, max) SELECT s.id, o.day, o.avg, o.min, o.max FROM was.series w JOIN main.series s ON s.instance_id = w.instance_id AND s.key = w.key JOIN was.sample_days o ON o.series = w.id;
        `))();
      } finally { db.exec("DETACH was"); }
    },
    keyHex: () => key.toString("hex"),

    instances: {
      save(instanceId: string, moduleId: string, config: unknown, opts: { pollIntervalMs?: number | null; enabled?: boolean } = {}) {
        const exists = db.prepare("SELECT 1 FROM module_instances WHERE instance_id = ?").get(instanceId);
        if (exists) {
          db.prepare("UPDATE module_instances SET module_id = ?, config = ? WHERE instance_id = ?").run(moduleId, seal(config), instanceId);
        } else {
          const pos = (db.prepare("SELECT COALESCE(MAX(position), 0) + 1 AS p FROM module_instances").get() as { p: number }).p;
          db.prepare("INSERT INTO module_instances (instance_id, module_id, config, position) VALUES (?, ?, ?, ?)").run(instanceId, moduleId, seal(config), pos);
        }
        if (opts.pollIntervalMs !== undefined) db.prepare("UPDATE module_instances SET poll_interval_ms = ? WHERE instance_id = ?").run(opts.pollIntervalMs, instanceId);
        if (opts.enabled !== undefined) db.prepare("UPDATE module_instances SET enabled = ? WHERE instance_id = ?").run(opts.enabled ? 1 : 0, instanceId);
      },
      get: (id: string) => {
        const r = db.prepare("SELECT * FROM module_instances WHERE instance_id = ?").get(id) as RawInstance | undefined;
        return r && toInstance(r);
      },
      list: () => (db.prepare("SELECT * FROM module_instances ORDER BY position, instance_id").all() as RawInstance[]).map(toInstance),
      delete: (id: string) => {
        db.prepare("DELETE FROM module_instances WHERE instance_id = ?").run(id);
        dropSeries(id);
        db.prepare("DELETE FROM daily_stats WHERE instance_id = ?").run(id);
        db.prepare("DELETE FROM module_memory WHERE instance_id = ?").run(id);
        db.prepare("DELETE FROM guest_limits WHERE instance_id = ?").run(id);
        db.prepare("DELETE FROM limit_mails WHERE instance_id = ?").run(id);
      },
      /** Everything that refers to an instance by name follows it: history, alerts, schedules, time limits, maintenance windows, energy and speed results. */
      rename: (from: string, to: string) =>
        db.transaction(() => {
          db.prepare("UPDATE module_instances SET instance_id = ? WHERE instance_id = ?").run(to, from);
          dropSeries(to);
          db.prepare("UPDATE series SET instance_id = ? WHERE instance_id = ?").run(to, from);
          seriesIds.clear();
          for (const table of ["daily_stats", "module_memory", "events", "schedules", "guest_limits", "limit_mails", "energy_guest_buckets", "speed_results"]) db.prepare(`UPDATE ${table} SET instance_id = ? WHERE instance_id = ?`).run(to, from);
          for (const metric of ["watts", "power"]) db.prepare("UPDATE energy_buckets SET source_key = ? WHERE source_key = ?").run(`${metric}:${to}`, `${metric}:${from}`);
          for (const m of db.prepare("SELECT id, scope FROM maintenance").all() as { id: number; scope: string }[]) {
            const scope = JSON.parse(m.scope) as string[];
            if (scope.includes(from)) db.prepare("UPDATE maintenance SET scope = ? WHERE id = ?").run(JSON.stringify(scope.map((x) => (x === from ? to : x))), m.id);
          }
          const energy = db.prepare("SELECT value FROM settings WHERE key = 'energy'").get() as { value: string } | undefined;
          if (energy) {
            const v = JSON.parse(energy.value) as { source?: string };
            if (v.source === `watts:${from}` || v.source === `power:${from}`) {
              v.source = `${v.source.split(":")[0]}:${to}`;
              db.prepare("UPDATE settings SET value = ? WHERE key = 'energy'").run(JSON.stringify(v));
            }
          }
        })(),
      setEnabled: (id: string, enabled: boolean) => db.prepare("UPDATE module_instances SET enabled = ? WHERE instance_id = ?").run(enabled ? 1 : 0, id),
      setOrder: (ids: string[]) => {
        const upd = db.prepare("UPDATE module_instances SET position = ? WHERE instance_id = ?");
        db.transaction(() => ids.forEach((id, i) => upd.run(i + 1, id)))();
      },
    },

    settings: {
      get<T>(k: string, fallback: T): T {
        const r = db.prepare("SELECT value FROM settings WHERE key = ?").get(k) as { value: string } | undefined;
        return r ? (JSON.parse(r.value) as T) : fallback;
      },
      set: (k: string, v: unknown) =>
        db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, JSON.stringify(v)),
    },

    /** settings that must not be readable in the file: encrypted with Lumina's key */
    secrets: {
      get<T>(k: string): T | null {
        const r = db.prepare("SELECT value FROM settings WHERE key = ?").get(`secret:${k}`) as { value: string } | undefined;
        return r ? open<T>(JSON.parse(r.value) as string) : null;
      },
      set: (k: string, v: unknown) =>
        db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(`secret:${k}`, JSON.stringify(seal(v))),
    },

    outbox: {
      add(target: string, n: Notification) {
        db.prepare("INSERT INTO outbox (target, message, created_at) VALUES (?, ?, ?)").run(target, JSON.stringify(n), now());
        // a device that comes and goes for days must not fill the disk
        db.prepare("DELETE FROM outbox WHERE target = ? AND id NOT IN (SELECT id FROM outbox WHERE target = ? ORDER BY id DESC LIMIT 300)").run(target, target);
      },
      waiting: (target: string) => (db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE target = ?").get(target) as { n: number }).n,
      list: (target: string) => (db.prepare("SELECT id, message, created_at AS at FROM outbox WHERE target = ? ORDER BY id").all(target) as { id: number; message: string; at: number }[]).map((r) => ({ id: r.id, at: r.at, n: JSON.parse(r.message) as Notification })),
      targets: () => (db.prepare("SELECT DISTINCT target FROM outbox").all() as { target: string }[]).map((r) => r.target),
      remove: (ids: number[]) => { const del = db.prepare("DELETE FROM outbox WHERE id = ?"); db.transaction(() => { for (const id of ids) del.run(id); })(); },
      clear: (target: string) => { db.prepare("DELETE FROM outbox WHERE target = ?").run(target); },
      prune: (keepS: number) => { db.prepare("DELETE FROM outbox WHERE created_at < ?").run(now() - keepS); },
    },

    push: {
      list: (userId?: number): PushDeviceRow[] =>
        (db.prepare(`SELECT p.*, u.username FROM push_devices p JOIN users u ON u.id = p.user_id ${userId === undefined ? "" : "WHERE p.user_id = ?"} ORDER BY p.id`).all(...(userId === undefined ? [] : [userId])) as { id: number; user_id: number; username: string; name: string; endpoint_hash: string; keys: string; min_severity: PushDeviceRow["minSeverity"]; created_at: number; last_ok: number | null; last_error: string | null }[])
          .map((r) => ({ id: r.id, userId: r.user_id, username: r.username, name: r.name, endpointHash: r.endpoint_hash, minSeverity: r.min_severity, createdAt: r.created_at, lastOk: r.last_ok, lastError: r.last_error, keys: open<PushDeviceRow["keys"]>(r.keys) })),
      /** the same browser signing up again replaces its earlier entry, also when somebody else is signed in on it now */
      save: (d: { userId: number; name: string; endpointHash: string; keys: PushDeviceRow["keys"]; minSeverity: string }) => {
        db.prepare(`INSERT INTO push_devices (user_id, name, endpoint_hash, keys, min_severity, created_at) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(endpoint_hash) DO UPDATE SET user_id = excluded.user_id, name = excluded.name, keys = excluded.keys, min_severity = excluded.min_severity, last_error = NULL`).run(d.userId, d.name, d.endpointHash, seal(d.keys), d.minSeverity, now());
        return (db.prepare("SELECT id FROM push_devices WHERE endpoint_hash = ?").get(d.endpointHash) as { id: number }).id;
      },
      setSeverity: (id: number, s: string) => db.prepare("UPDATE push_devices SET min_severity = ? WHERE id = ?").run(s, id),
      result: (id: number, error: string | null) => db.prepare("UPDATE push_devices SET last_error = ?, last_ok = CASE WHEN ? IS NULL THEN ? ELSE last_ok END WHERE id = ?").run(error, error, now(), id),
      delete: (id: number) => { db.prepare("DELETE FROM outbox WHERE target = ?").run(`push:${id}`); return db.prepare("DELETE FROM push_devices WHERE id = ?").run(id).changes; },
    },

    users: {
      count: () => (db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n,
      countAdmins: () => (db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get() as { n: number }).n,
      create: (username: string, passwordHash: string, role: UserRow["role"]) =>
        Number(db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)").run(username, passwordHash, role).lastInsertRowid),
      byName: (username: string) => {
        const r = db.prepare("SELECT * FROM users WHERE username = ?").get(username) as RawUser | undefined;
        return r && toUser(r);
      },
      byId: (id: number) => {
        const r = db.prepare("SELECT * FROM users WHERE id = ?").get(id) as RawUser | undefined;
        return r && toUser(r);
      },
      list: () => (db.prepare("SELECT * FROM users ORDER BY username").all() as RawUser[]).map(toUser),
      setPassword: (id: number, hash: string) => db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, id),
      setRole: (id: number, role: UserRow["role"]) => db.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, id),
      touchLogin: (id: number) => db.prepare("UPDATE users SET last_login = ? WHERE id = ?").run(now(), id),
      delete: (id: number) => db.prepare("DELETE FROM users WHERE id = ?").run(id),

      // Optional two-factor sign-in. The secret is stored encrypted; recovery codes only as hashes.
      totp: (id: number): { secret: string; lastStep: number; recovery: string[] } | null => {
        const r = db.prepare("SELECT totp_secret, totp_step, recovery FROM users WHERE id = ?").get(id) as Pick<RawUser, "totp_secret" | "totp_step" | "recovery"> | undefined;
        return r?.totp_secret ? { secret: decrypt(key, r.totp_secret), lastStep: r.totp_step, recovery: r.recovery ? (JSON.parse(r.recovery) as string[]) : [] } : null;
      },
      setPendingTotp: (id: number, secret: string) => db.prepare("UPDATE users SET totp_pending = ? WHERE id = ?").run(encrypt(key, secret), id),
      pendingTotp: (id: number): string | null => {
        const r = db.prepare("SELECT totp_pending FROM users WHERE id = ?").get(id) as { totp_pending: string | null } | undefined;
        return r?.totp_pending ? decrypt(key, r.totp_pending) : null;
      },
      enableTotp: (id: number, secret: string, recoveryHashes: string[], step: number) =>
        db.prepare("UPDATE users SET totp_secret = ?, totp_pending = NULL, totp_step = ?, recovery = ? WHERE id = ?").run(encrypt(key, secret), step, JSON.stringify(recoveryHashes), id),
      disableTotp: (id: number) => db.prepare("UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_step = 0, recovery = NULL WHERE id = ?").run(id),
      /** Remember the last accepted time step; false when this step (or an older one) was already used. */
      useTotpStep: (id: number, step: number) => db.prepare("UPDATE users SET totp_step = ? WHERE id = ? AND totp_step < ?").run(step, id, step).changes === 1,
      setRecovery: (id: number, hashes: string[]) => db.prepare("UPDATE users SET recovery = ? WHERE id = ?").run(JSON.stringify(hashes), id),
    },

    speed: {
      add: (r: { instanceId: string; ts: number; down: number | null; up: number | null; latency: number | null; error: string | null }) =>
        db.prepare("INSERT OR IGNORE INTO speed_results (instance_id, ts, down_mbps, up_mbps, latency_ms, error) VALUES (?, ?, ?, ?, ?, ?)").run(r.instanceId, r.ts, r.down, r.up, r.latency, r.error).changes,
      list: (f: { instance?: string; since?: number; limit: number }) => {
        const where: string[] = []; const args: (string | number)[] = [];
        if (f.instance) { where.push("instance_id = ?"); args.push(f.instance); }
        if (f.since) { where.push("ts >= ?"); args.push(f.since); }
        return db.prepare(`SELECT id, instance_id AS instanceId, ts, down_mbps AS downMbps, up_mbps AS upMbps, latency_ms AS latencyMs, error FROM speed_results ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ts DESC LIMIT ?`).all(...args, f.limit) as { id: number; instanceId: string; ts: number; downMbps: number | null; upMbps: number | null; latencyMs: number | null; error: string | null }[];
      },
      remove: (instanceId: string) => db.prepare("DELETE FROM speed_results WHERE instance_id = ?").run(instanceId),
      purge: (before: number) => db.prepare("DELETE FROM speed_results WHERE ts < ?").run(before),
    },

    tokens: {
      list: () => (db.prepare("SELECT id, name, created_at AS createdAt, last_used AS lastUsed, created_by AS createdBy, detail, expires_at AS expiresAt FROM api_tokens ORDER BY id").all() as { id: number; name: string; createdAt: number; lastUsed: number | null; createdBy: string | null; detail: number; expiresAt: number | null }[]).map((t) => ({ ...t, detail: t.detail === 1 })),
      create: (name: string, hash: string, by: string | null, detail = false, expiresAt: number | null = null) => Number(db.prepare("INSERT INTO api_tokens (name, token_hash, created_at, created_by, detail, expires_at) VALUES (?, ?, ?, ?, ?, ?)").run(name, hash, now(), by, detail ? 1 : 0, expiresAt).lastInsertRowid),
      find: (hash: string) => {
        const t = db.prepare("SELECT id, name, last_used AS lastUsed, detail, expires_at AS expiresAt FROM api_tokens WHERE token_hash = ?").get(hash) as { id: number; name: string; lastUsed: number | null; detail: number; expiresAt: number | null } | undefined;
        return t && { ...t, detail: t.detail === 1 };
      },
      touch: (id: number) => db.prepare("UPDATE api_tokens SET last_used = ? WHERE id = ?").run(now(), id),
      delete: (id: number) => db.prepare("DELETE FROM api_tokens WHERE id = ?").run(id).changes,
    },

    sessions: {
      create: (tokenHash: string, userId: number, expiresAt: number, ip: string | null, ua: string | null) =>
        db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, last_seen, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(tokenHash, userId, now(), now(), expiresAt, ip, ua),
      get: (tokenHash: string) =>
        db.prepare(
          `SELECT s.token_hash AS tokenHash, s.created_at AS createdAt, s.last_seen AS lastSeen, s.expires_at AS expiresAt,
                  u.id AS userId, u.username AS username, u.role AS role
             FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
        ).get(tokenHash) as
          | { tokenHash: string; createdAt: number; lastSeen: number; expiresAt: number; userId: number; username: string; role: UserRow["role"] }
          | undefined,
      touch: (tokenHash: string, expiresAt: number) => db.prepare("UPDATE sessions SET last_seen = ?, expires_at = ? WHERE token_hash = ?").run(now(), expiresAt, tokenHash),
      delete: (tokenHash: string) => db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash),
      deleteForUser: (userId: number) => db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId),
      purge: () => db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now()),
    },

    audit: {
      add: (user: string | null, action: string, target: string | null, detail: string | null, ip: string | null) =>
        db.prepare("INSERT INTO audit_log (ts, user, action, target, detail, ip) VALUES (?, ?, ?, ?, ?, ?)").run(now(), user, action, target, detail, ip),
      list: (limit: number, offset = 0) =>
        db.prepare("SELECT id, ts, user, action, target, detail, ip FROM audit_log ORDER BY id DESC LIMIT ? OFFSET ?").all(limit, offset) as {
          id: number; ts: number; user: string | null; action: string; target: string | null; detail: string | null; ip: string | null;
        }[],
      /** seconds: when something was last done, or null */
      last: (action: string) => (db.prepare("SELECT MAX(ts) AS ts FROM audit_log WHERE action = ?").get(action) as { ts: number | null }).ts,
      purge: (before: number) => db.prepare("DELETE FROM audit_log WHERE ts < ?").run(before),
    },

    /** what modules remember about their devices across restarts (see ModuleMemory in the SDK) */
    memory: {
      get: <T>(instanceId: string, key: string): T | null => {
        const r = db.prepare("SELECT value FROM module_memory WHERE instance_id = ? AND key = ?").get(instanceId, key) as { value: string } | undefined;
        try { return r ? (JSON.parse(r.value) as T) : null; } catch { return null; }
      },
      set: (instanceId: string, key: string, value: unknown) =>
        db.prepare("INSERT INTO module_memory (instance_id, key, value) VALUES (?, ?, ?) ON CONFLICT (instance_id, key) DO UPDATE SET value = excluded.value").run(instanceId, key, JSON.stringify(value)),
    },

    events: {
      insert: (e: { instanceId: string; key: string; severity: string; title: string; detail: string | null; notified?: boolean }) =>
        Number(db.prepare("INSERT INTO events (ts, instance_id, key, severity, title, detail, state, notified) VALUES (?, ?, ?, ?, ?, ?, 'firing', ?)")
          .run(now(), e.instanceId, e.key, e.severity, e.title, e.detail, e.notified === false ? 0 : 1).lastInsertRowid),
      setNotified: (id: number) => db.prepare("UPDATE events SET notified = 1 WHERE id = ?").run(id),
      /** `at` (seconds) when the problem ended earlier than now */
      resolve: (id: number, at?: number) => db.prepare("UPDATE events SET state = 'resolved', resolved_ts = ? WHERE id = ?").run(Math.round(at ?? now()), id),
      /** when each alert was raised since a time, oldest first (to notice one that keeps coming and going) */
      raisedSince: (since: number) => db.prepare("SELECT instance_id AS instanceId, key, ts FROM events WHERE ts > ? ORDER BY ts").all(since) as { instanceId: string; key: string; ts: number }[],
      /** everything that was open at some moment between two times, oldest first */
      between: (from: number, to: number) => (db.prepare("SELECT * FROM events WHERE ts < ? AND (resolved_ts IS NULL OR resolved_ts > ?) ORDER BY ts, id").all(to, from) as RawEvent[]).map(toEvent),
      /** how often one alert was raised since a time (this time included), and how long it usually lasted in seconds (null: it never ended) */
      habit: (instanceId: string, key: string, since: number): { times: number; typicalSec: number | null } => {
        const rows: { ts: number; end: number | null }[] = [];
        for (const r of db.prepare("SELECT ts, resolved_ts AS end FROM events WHERE instance_id = ? AND key = ? AND ts > ? ORDER BY ts DESC, id DESC LIMIT 500").all(instanceId, key, since) as { ts: number; end: number | null }[]) {
          // closed and raised again in the same moment: it got worse, which is a step in one problem and not another time
          const next = rows[rows.length - 1];
          if (next && r.end !== null && next.ts - r.end <= 1) next.ts = r.ts; else rows.push(r);
        }
        const took = rows.filter((r) => r.end !== null).map((r) => Math.max(0, (r.end as number) - r.ts)).sort((a, b) => a - b);
        return { times: rows.length, typicalSec: took.length ? took[Math.floor((took.length - 1) / 2)] : null };
      },
      /** the alerts raised most often since a time, with how long they usually lasted: the ones worth muting, fixing or loosening */
      noisiest: (since: number, limit: number) => {
        const rows = db.prepare("SELECT instance_id AS instanceId, key, COUNT(*) AS times, MAX(ts) AS last FROM events WHERE ts > ? GROUP BY instance_id, key HAVING COUNT(*) > 2 ORDER BY times DESC, last DESC LIMIT ?").all(since, limit) as { instanceId: string; key: string; times: number; last: number }[];
        const newest = db.prepare("SELECT title, severity FROM events WHERE instance_id = ? AND key = ? ORDER BY id DESC LIMIT 1");
        return rows.map((r) => ({ ...r, ...(newest.get(r.instanceId, r.key) as { title: string; severity: EventRow["severity"] }) }));
      },
      firing: () => (db.prepare("SELECT * FROM events WHERE state = 'firing' ORDER BY ts DESC").all() as RawEvent[]).map(toEvent),
      recent: (limit: number) => (db.prepare("SELECT * FROM events ORDER BY id DESC LIMIT ?").all(limit) as RawEvent[]).map(toEvent),
      purge: (before: number) => db.prepare("DELETE FROM events WHERE state = 'resolved' AND ts < ?").run(before),
      /** History with filters, newest first, in pages (`before` is the id of the last row already shown). */
      search: (f: { limit: number; before?: number; instance?: string; severity?: string; state?: string; q?: string; since?: number; titleOnly?: boolean }) => {
        const where: string[] = [];
        const args: (string | number)[] = [];
        if (f.instance) { where.push("instance_id = ?"); args.push(f.instance); }
        if (f.severity) { where.push("severity = ?"); args.push(f.severity); }
        if (f.state) { where.push("state = ?"); args.push(f.state); }
        if (f.since) { where.push("ts >= ?"); args.push(f.since); }
        if (f.q) {
          const like = `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
          if (f.titleOnly) { where.push("title LIKE ? ESCAPE '\\'"); args.push(like); }
          else { where.push("(title LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\' OR key LIKE ? ESCAPE '\\')"); args.push(like, like, like); }
        }
        const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
        const total = (db.prepare(`SELECT COUNT(*) AS n FROM events ${clause}`).get(...args) as { n: number }).n;
        const page = db.prepare(`SELECT * FROM events ${clause}${f.before ? `${clause ? " AND" : "WHERE"} id < ?` : ""} ORDER BY id DESC LIMIT ?`).all(...args, ...(f.before ? [f.before] : []), f.limit + 1) as RawEvent[];
        return { events: page.slice(0, f.limit).map(toEvent), hasMore: page.length > f.limit, total };
      },
      instances: () => (db.prepare("SELECT DISTINCT instance_id AS id FROM events ORDER BY instance_id").all() as { id: string }[]).map((r) => r.id),
    },

    channels: {
      list: () => (db.prepare("SELECT * FROM channels ORDER BY id").all() as RawChannel[]).map(toChannel),
      get: (id: number) => {
        const r = db.prepare("SELECT * FROM channels WHERE id = ?").get(id) as RawChannel | undefined;
        return r && toChannel(r);
      },
      create: (c: { name: string; type: string; config: unknown; enabled: boolean; minSeverity: string; route?: ChannelRoute }) =>
        Number(db.prepare("INSERT INTO channels (name, type, config, enabled, min_severity, route) VALUES (?, ?, ?, ?, ?, ?)")
          .run(c.name, c.type, seal(c.config), c.enabled ? 1 : 0, c.minSeverity, c.route ?? "normal").lastInsertRowid),
      update: (id: number, c: { name: string; config: unknown; enabled: boolean; minSeverity: string; route?: ChannelRoute }) =>
        db.prepare("UPDATE channels SET name = ?, config = ?, enabled = ?, min_severity = ?, route = COALESCE(?, route) WHERE id = ?").run(c.name, seal(c.config), c.enabled ? 1 : 0, c.minSeverity, c.route ?? null, id),
      delete: (id: number) => { db.prepare("DELETE FROM outbox WHERE target = ?").run(`channel:${id}`); return db.prepare("DELETE FROM channels WHERE id = ?").run(id); },
      recordResult: (id: number, error: string | null) =>
        db.prepare("UPDATE channels SET last_error = ?, last_sent_at = ? WHERE id = ?").run(error, now(), id),
    },

    metrics: {
      insertMany: (rows: { instanceId: string; key: string; ts: number; value: number }[]) => {
        // the same minute twice (Lumina was restarted within it): the two halves are averaged
        const ins = db.prepare("INSERT INTO samples (series, ts, value) VALUES (?, ?, ?) ON CONFLICT (series, ts) DO UPDATE SET value = (value + excluded.value) / 2");
        db.transaction(() => rows.forEach((r) => ins.run(seriesOf(r.instanceId, r.key), r.ts, r.value)))();
      },
      keys: (instanceId: string) => (db.prepare("SELECT key FROM series WHERE instance_id = ? ORDER BY key").all(instanceId) as { key: string }[]).map((r) => r.key),
      query: (instanceId: string, k: string, since: number, bucketSec: number) =>
        db.prepare(
          `SELECT (ts / CAST(? AS INTEGER)) * CAST(? AS INTEGER) AS t, AVG(value) AS v, MIN(value) AS lo, MAX(value) AS hi
             FROM samples WHERE series = ? AND ts >= ? GROUP BY t ORDER BY t`,
        ).all(bucketSec, bucketSec, known(instanceId, k), Math.floor(since)) as { t: number; v: number; lo: number; hi: number }[],
      /** one point per day, for long periods; `t` is noon of that day at the place Lumina watches */
      days: (instanceId: string, k: string, since: number, offsetSec: number) =>
        db.prepare("SELECT day * 86400 + 43200 - ? AS t, avg AS v, min AS lo, max AS hi FROM sample_days WHERE series = ? AND day >= ? ORDER BY day")
          .all(offsetSec, known(instanceId, k), Math.floor((since + offsetSec) / 86400)) as { t: number; v: number; lo: number; hi: number }[],
      /**
       * Folds the samples since a time into one row per day (`offsetSec`: how far the place's clock is ahead of UTC). Safe to repeat.
       * `missingOnly` leaves days alone that have a row: one made from a whole day is better than one from the minutes that are left of it.
       */
      rollDays: (since: number, offsetSec: number, missingOnly = false) => {
        const from = Math.floor((since + offsetSec) / 86400) * 86400 - offsetSec; // whole days only, so a repeated day is not cut short
        const up = db.prepare(`INSERT OR ${missingOnly ? "IGNORE" : "REPLACE"} INTO sample_days (series, day, avg, min, max) SELECT series, (ts + CAST(? AS INTEGER)) / 86400 AS d, AVG(value), MIN(value), MAX(value) FROM samples WHERE series = ? AND ts >= ? GROUP BY d`);
        db.transaction(() => { for (const { id } of db.prepare("SELECT id FROM series").all() as { id: number }[]) up.run(offsetSec, id, from); })();
      },
      aggregate: (instanceId: string, k: string, since: number, bucketSec: number) =>
        db.prepare(
          `SELECT (ts / CAST(? AS INTEGER)) * CAST(? AS INTEGER) AS t, AVG(value) AS avg, MIN(value) AS min, MAX(value) AS max, COUNT(*) AS n
             FROM samples WHERE series = ? AND ts >= ? GROUP BY t ORDER BY t`,
        ).all(bucketSec, bucketSec, known(instanceId, k), Math.floor(since)) as { t: number; avg: number; min: number; max: number; n: number }[],
      instancesWithKeyLike: (pattern: string) => (db.prepare("SELECT DISTINCT instance_id FROM series WHERE key LIKE ?").all(pattern) as { instance_id: string }[]).map((r) => r.instance_id),
      instancesWithKey: (k: string) => (db.prepare("SELECT DISTINCT instance_id FROM series WHERE key = ?").all(k) as { instance_id: string }[]).map((r) => r.instance_id),
      keysLike: (instanceId: string, pattern: string) =>
        (db.prepare("SELECT key FROM series WHERE instance_id = ? AND key LIKE ? ORDER BY key").all(instanceId, pattern) as { key: string }[]).map((r) => r.key),
      /** removes samples from before one time and day rows from before another, and the names of what is gone altogether */
      purge: (before: number, daysBefore = 0) => {
        const old = db.prepare("DELETE FROM samples WHERE series = ? AND ts < ?"), oldDays = db.prepare("DELETE FROM sample_days WHERE series = ? AND day < ?");
        db.transaction(() => {
          for (const { id } of db.prepare("SELECT id FROM series").all() as { id: number }[]) { old.run(id, Math.floor(before)); oldDays.run(id, Math.floor(daysBefore / 86400)); }
          if (db.prepare("DELETE FROM series WHERE NOT EXISTS (SELECT 1 FROM samples WHERE series = series.id) AND NOT EXISTS (SELECT 1 FROM sample_days WHERE series = series.id)").run().changes) seriesIds.clear();
        })();
      },
      /** Every stored minute of one metric since a time, oldest first (to build daily summaries from earlier history). */
      since: (instanceId: string, k: string, since: number) =>
        db.prepare("SELECT ts, value FROM samples WHERE series = ? AND ts >= ? ORDER BY ts").all(known(instanceId, k), Math.floor(since)) as { ts: number; value: number }[],
    },

    /** Lowest, average and highest of each reading per day. Rows are merged, so partial days can be added more than once. */
    daily: {
      merge: (rows: DailyRow[]) => {
        const up = db.prepare(
          `INSERT INTO daily_stats (instance_id, key, day, label, kind, unit, min, min_at, max, max_at, sum, count, first_at, last_at)
           VALUES (@instanceId, @key, @day, @label, @kind, @unit, @min, @minAt, @max, @maxAt, @sum, @count, @firstAt, @lastAt)
           ON CONFLICT (instance_id, key, day) DO UPDATE SET
             label = excluded.label, kind = excluded.kind, unit = excluded.unit,
             min_at = CASE WHEN excluded.min < min THEN excluded.min_at ELSE min_at END,
             min = MIN(min, excluded.min),
             max_at = CASE WHEN excluded.max > max THEN excluded.max_at ELSE max_at END,
             max = MAX(max, excluded.max),
             sum = sum + excluded.sum, count = count + excluded.count,
             first_at = MIN(first_at, excluded.first_at), last_at = MAX(last_at, excluded.last_at)`,
        );
        db.transaction(() => rows.forEach((r) => up.run(r)))();
      },
      range: (from: string, to: string) =>
        (db.prepare("SELECT * FROM daily_stats WHERE day >= ? AND day <= ? ORDER BY instance_id, kind, key, day").all(from, to) as Record<string, unknown>[]).map((r) => ({
          instanceId: r.instance_id as string, key: r.key as string, day: r.day as string, label: r.label as string, kind: r.kind as string, unit: r.unit as string,
          min: r.min as number, minAt: r.min_at as number, max: r.max as number, maxAt: r.max_at as number, sum: r.sum as number, count: r.count as number,
          firstAt: r.first_at as number, lastAt: r.last_at as number,
        })) as DailyRow[],
      pairs: () => db.prepare("SELECT DISTINCT instance_id AS i, key AS k FROM daily_stats").all() as { i: string; k: string }[],
      firstDay: () => (db.prepare("SELECT MIN(day) AS d FROM daily_stats").get() as { d: string | null }).d,
      purge: (beforeDay: string) => db.prepare("DELETE FROM daily_stats WHERE day < ?").run(beforeDay),
      /** Problems raised per instance and severity between two times. */
      eventCounts: (from: number, to: number) =>
        db.prepare("SELECT instance_id AS i, severity AS s, COUNT(*) AS n FROM events WHERE ts >= ? AND ts < ? GROUP BY instance_id, severity").all(from, to) as { i: string; s: string; n: number }[],
    },

    maintenance: {
      list: () => (db.prepare("SELECT * FROM maintenance ORDER BY start_ts DESC").all() as RawMaint[]).map(toMaint),
      get: (id: number) => {
        const r = db.prepare("SELECT * FROM maintenance WHERE id = ?").get(id) as RawMaint | undefined;
        return r && toMaint(r);
      },
      create: (m: { name: string; scope: string[]; startTs: number; durationS: number; repeat: string; note: string | null; createdBy: string | null }) =>
        Number(db.prepare("INSERT INTO maintenance (name, scope, start_ts, duration_s, repeat, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(m.name, JSON.stringify(m.scope), m.startTs, m.durationS, m.repeat, m.note, m.createdBy).lastInsertRowid),
      update: (id: number, m: { name: string; scope: string[]; startTs: number; durationS: number; repeat: string; note: string | null; enabled: boolean }) =>
        db.prepare("UPDATE maintenance SET name = ?, scope = ?, start_ts = ?, duration_s = ?, repeat = ?, note = ?, enabled = ?, ended_ts = NULL, skip_until = NULL WHERE id = ?")
          .run(m.name, JSON.stringify(m.scope), m.startTs, m.durationS, m.repeat, m.note, m.enabled ? 1 : 0, id),
      end: (id: number, endedTs: number | null, skipUntil: number | null) =>
        db.prepare("UPDATE maintenance SET ended_ts = ?, skip_until = ? WHERE id = ?").run(endedTs, skipUntil, id),
      delete: (id: number) => db.prepare("DELETE FROM maintenance WHERE id = ?").run(id),
      purgeOld: (before: number) => db.prepare("DELETE FROM maintenance WHERE repeat = 'none' AND start_ts + duration_s < ?").run(before),
    },

    schedules: {
      list: () => (db.prepare("SELECT * FROM schedules ORDER BY at_ts").all() as RawSched[]).map(toSched),
      get: (id: number) => {
        const r = db.prepare("SELECT * FROM schedules WHERE id = ?").get(id) as RawSched | undefined;
        return r && toSched(r);
      },
      create: (s: { name: string; instanceId: string; actionId: string; input: unknown; repeat: string; atTs: number; createdBy: string | null }) =>
        Number(db.prepare("INSERT INTO schedules (name, instance_id, action_id, input, repeat, at_ts, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(s.name, s.instanceId, s.actionId, JSON.stringify(s.input), s.repeat, s.atTs, s.createdBy).lastInsertRowid),
      update: (id: number, s: { name: string; input: unknown; repeat: string; atTs: number; enabled: boolean }) =>
        db.prepare("UPDATE schedules SET name = ?, input = ?, repeat = ?, at_ts = ?, enabled = ?, last_run_ts = NULL, last_status = NULL, last_message = NULL WHERE id = ?")
          .run(s.name, JSON.stringify(s.input), s.repeat, s.atTs, s.enabled ? 1 : 0, id),
      setEnabled: (id: number, enabled: boolean) => db.prepare("UPDATE schedules SET enabled = ? WHERE id = ?").run(enabled ? 1 : 0, id),
      recordRun: (id: number, ts: number, status: string, message: string | null) =>
        db.prepare("UPDATE schedules SET last_run_ts = ?, last_status = ?, last_message = ? WHERE id = ?").run(ts, status, message, id),
      delete: (id: number) => db.prepare("DELETE FROM schedules WHERE id = ?").run(id),
    },

    limits: {
      list: () => (db.prepare("SELECT * FROM guest_limits ORDER BY ends_at, vmid").all() as RawLimit[]).map(toLimit),
      of: (instanceId: string) => (db.prepare("SELECT * FROM guest_limits WHERE instance_id = ? ORDER BY ends_at, vmid").all(instanceId) as RawLimit[]).map(toLimit),
      get: (instanceId: string, vmid: number) => {
        const r = db.prepare("SELECT * FROM guest_limits WHERE instance_id = ? AND vmid = ?").get(instanceId, vmid) as RawLimit | undefined;
        return r && toLimit(r);
      },
      add: (l: LimitRow) =>
        db.prepare(`INSERT OR REPLACE INTO guest_limits (instance_id, vmid, uid, name, amount, unit, grace_amount, grace_unit, note, created_by, set_at, ends_at, slept_at, ask_at, kept, woke_at, woke_with_host, task, tried_at, error, waiting, owner, mailed, mail_error, clock)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(l.instanceId, l.vmid, l.uid, l.name, l.amount, l.unit, l.graceAmount, l.graceUnit, l.note, l.createdBy, l.setAt, l.endsAt, l.sleptAt, l.askAt, l.kept ? 1 : 0, l.wokeAt, l.wokeWithHost ? 1 : 0, l.task ? JSON.stringify(l.task) : null, l.triedAt, l.error, l.waiting, l.owner, JSON.stringify(l.mailed), l.mailError, l.clock ? 1 : 0),
      /** Only an entry that is still there: its device may have been removed or renamed while Proxmox was working. */
      save: (l: LimitRow) =>
        db.prepare(`UPDATE guest_limits SET name = ?, set_at = ?, ends_at = ?, slept_at = ?, ask_at = ?, kept = ?, woke_at = ?, woke_with_host = ?, task = ?, tried_at = ?, error = ?, waiting = ?, mailed = ? WHERE instance_id = ? AND vmid = ?`)
          .run(l.name, l.setAt, l.endsAt, l.sleptAt, l.askAt, l.kept ? 1 : 0, l.wokeAt, l.wokeWithHost ? 1 : 0, l.task ? JSON.stringify(l.task) : null, l.triedAt, l.error, l.waiting, JSON.stringify(l.mailed), l.instanceId, l.vmid),
      /** what became of the last mail to its owner (null: it arrived) */
      mailResult: (instanceId: string, vmid: number, error: string | null) => db.prepare("UPDATE guest_limits SET mail_error = ? WHERE instance_id = ? AND vmid = ?").run(error, instanceId, vmid),
      delete: (instanceId: string, vmid: number) => db.prepare("DELETE FROM guest_limits WHERE instance_id = ? AND vmid = ?").run(instanceId, vmid),
    },

    limitMails: {
      add: (m: Pick<MailRow, "instanceId" | "vmid" | "to" | "cc" | "letter">) =>
        db.prepare("INSERT INTO limit_mails (instance_id, vmid, send_to, copy_to, letter, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(m.instanceId, m.vmid, JSON.stringify(m.to), JSON.stringify(m.cc), JSON.stringify(m.letter), now()),
      list: (): MailRow[] => (db.prepare("SELECT * FROM limit_mails ORDER BY id").all() as { id: number; instance_id: string; vmid: number; send_to: string; copy_to: string; letter: string; created_at: number; tries: number; next_try: number }[])
        .map((r) => ({ id: r.id, instanceId: r.instance_id, vmid: r.vmid, to: JSON.parse(r.send_to) as string[], cc: JSON.parse(r.copy_to) as string[], letter: JSON.parse(r.letter) as Letter, createdAt: r.created_at, tries: r.tries, nextTry: r.next_try })),
      /** what is still waiting about one VM and no longer true */
      drop: (instanceId: string, vmid: number, reminders: boolean) => { for (const m of db.prepare("SELECT id, letter FROM limit_mails WHERE instance_id = ? AND vmid = ?").all(instanceId, vmid) as { id: number; letter: string }[]) if (!reminders || (JSON.parse(m.letter) as Letter).reminder) db.prepare("DELETE FROM limit_mails WHERE id = ?").run(m.id); },
      later: (id: number, tries: number, nextTry: number) => db.prepare("UPDATE limit_mails SET tries = ?, next_try = ? WHERE id = ?").run(tries, nextTry, id),
      remove: (id: number) => db.prepare("DELETE FROM limit_mails WHERE id = ?").run(id),
    },

    energy: {
      upsert: (rows: { sourceKey: string; ts: number; avg: number; peak: number; min: number; samples: number }[]) => {
        const stmt = db.prepare(
          `INSERT INTO energy_buckets (source_key, ts, avg_w, peak_w, min_w, samples) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(source_key, ts) DO UPDATE SET avg_w = excluded.avg_w, peak_w = excluded.peak_w, min_w = excluded.min_w, samples = excluded.samples`,
        );
        db.transaction(() => rows.forEach((r) => stmt.run(r.sourceKey, r.ts, r.avg, r.peak, r.min, r.samples)))();
      },
      buckets: (sourceKey: string, from: number, to: number) =>
        db.prepare("SELECT ts, avg_w AS avg, peak_w AS peak, min_w AS min, samples FROM energy_buckets WHERE source_key = ? AND ts >= ? AND ts < ? ORDER BY ts")
          .all(sourceKey, from, to) as { ts: number; avg: number; peak: number; min: number; samples: number }[],
      sources: () => (db.prepare("SELECT source_key, MIN(ts) AS first, MAX(ts) AS last FROM energy_buckets GROUP BY source_key ORDER BY source_key").all() as { source_key: string; first: number; last: number }[]),
      purge: (before: number) => {
        db.prepare("DELETE FROM energy_buckets WHERE ts < ?").run(before);
        db.prepare("DELETE FROM energy_guest_buckets WHERE ts < ?").run(before);
      },
      upsertGuests: (rows: { instanceId: string; vmid: number; ts: number; cores: number }[]) => {
        const stmt = db.prepare("INSERT INTO energy_guest_buckets (instance_id, vmid, ts, cores) VALUES (?, ?, ?, ?) ON CONFLICT(instance_id, vmid, ts) DO UPDATE SET cores = excluded.cores");
        db.transaction(() => rows.forEach((r) => stmt.run(r.instanceId, r.vmid, r.ts, r.cores)))();
      },
      guestBuckets: (from: number, to: number) =>
        db.prepare("SELECT instance_id AS instanceId, vmid, ts, cores FROM energy_guest_buckets WHERE ts >= ? AND ts < ? ORDER BY ts").all(from, to) as { instanceId: string; vmid: number; ts: number; cores: number }[],
    },
  };
}

/**
 * Up to 1.33 every sample repeated the names of its device and reading. Moves those rows to the compact tables, once; for a year of
 * samples that takes some seconds. What was summarised per day before is taken over for the long charts.
 */
function moveHistory(db: Database.Database, path: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'metrics'").get()) return;
  // Moving needs room for the new tables next to the old one. Without it only the last days are taken along: a shorter chart is better
  // than a Lumina that does not start.
  try {
    const fs = statfsSync(dirname(path));
    if (fs.bavail * fs.bsize < statSync(path).size) db.prepare("DELETE FROM metrics WHERE ts < ?").run(Math.floor(Date.now() / 1000) - 2 * 86400);
  } catch { /* in memory, or the system does not say */ }
  db.transaction(() => {
    db.exec(`
      INSERT OR IGNORE INTO series (instance_id, key) SELECT DISTINCT instance_id, key FROM metrics;
      INSERT OR IGNORE INTO samples (series, ts, value) SELECT s.id, CAST(m.ts AS INTEGER), m.value FROM series s JOIN metrics m ON m.instance_id = s.instance_id AND m.key = s.key ORDER BY s.id, m.ts;
      INSERT OR IGNORE INTO sample_days (series, day, avg, min, max)
        SELECT s.id, CAST(julianday(d.day) - julianday('1970-01-01') AS INTEGER), d.sum / d.count, d.min, d.max FROM daily_stats d JOIN series s ON s.instance_id = d.instance_id AND s.key = d.key WHERE d.count > 0;
      DROP TABLE metrics;
    `);
  })();
}

/** SQLite keeps the room of deleted rows for itself. When most of a large file is such room (after a move or a shorter history), it is given back. */
function shrink(db: Database.Database, path: string) {
  const page = db.pragma("page_size", { simple: true }) as number, all = (db.pragma("page_count", { simple: true }) as number) * page, unused = (db.pragma("freelist_count", { simple: true }) as number) * page;
  if (unused < 10e6 || unused < all / 2) return;
  try {
    const fs = statfsSync(dirname(path));
    if (fs.bavail * fs.bsize < (all - unused) * 3) return;
    db.exec("VACUUM");
    db.pragma("wal_checkpoint(TRUNCATE)");
  } catch { /* it works as it is, only larger */ }
}

/** Everything except these: they are large, or of no use in a copy. */
const NOT_COPIED = new Set(["samples", "metrics", "sessions", "limit_mails" /* a copy that is put back must not send old mails again */]);
function smallCopy(from: string, to: string) {
  const out = new Database(to);
  try {
    out.pragma("journal_mode = DELETE");
    out.prepare("ATTACH ? AS src").run(from);
    const parts = out.prepare("SELECT type, name, sql FROM src.sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'index'").all() as { type: string; name: string; sql: string }[];
    out.transaction(() => {
      for (const p of parts) {
        out.exec(p.sql);
        if (p.type === "table" && !NOT_COPIED.has(p.name)) out.exec(`INSERT INTO main."${p.name}" SELECT * FROM src."${p.name}"`);
      }
      if (out.prepare("SELECT 1 FROM src.sqlite_master WHERE name = 'sqlite_sequence'").get()) out.exec("DELETE FROM main.sqlite_sequence; INSERT INTO main.sqlite_sequence SELECT * FROM src.sqlite_sequence");
    })();
    out.exec("DETACH src");
    const said = out.pragma("quick_check", { simple: true });
    if (said !== "ok") throw new Error(`the copy is damaged: ${String(said)}`);
  } finally { out.close(); }
}
