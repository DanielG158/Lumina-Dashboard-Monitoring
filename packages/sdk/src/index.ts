import type { z } from "zod";

export type ModuleStatus = "connected" | "degraded" | "disconnected" | "disabled";

export interface ModuleContext {
  instanceId: string;
  log: {
    info: (msg: string, meta?: unknown) => void;
    warn: (msg: string, meta?: unknown) => void;
    error: (msg: string, meta?: unknown) => void;
  };
  emit: (event: string, payload: unknown) => void;
  /** Small notes this instance keeps across restarts (they follow a rename and go when the instance is removed). */
  memory?: ModuleMemory;
  /** For the history of changes: something was done to a part of this device without anybody pressing a button for it. */
  note?: (action: string, about: string, detail: string) => void;
}

export interface ModuleMemory {
  get: <T>(key: string) => T | null;
  set: (key: string, value: unknown) => void;
}

export interface ModuleAction<TInput = any> {
  id: string;
  label: string;
  dangerous?: boolean;
  /** Lowest role allowed to run this action. Defaults to "operator"; use "admin" for configuration changes. */
  minRole?: "operator" | "admin";
  /** May be run by a schedule (the core still checks the input and the instance). Leave off for anything that should stay manual. */
  schedulable?: boolean;
  /** Running this action takes things down on purpose: the core opens a maintenance window (all instances) for this many minutes. */
  plannedDowntimeMinutes?: number;
  input?: z.ZodType<TInput, any, any>;
  run: (input: TInput, ctx: ModuleContext) => Promise<unknown>;
}

export type AlertSeverity = "info" | "warning" | "critical";

/** Alerts whose key starts with one of the `unknown` prefixes are left untouched when a module cannot judge them yet (e.g. data still loading). */
/** A problem that is currently true. The core tracks when each key appears and disappears. */
export interface AlertCondition {
  key: string;
  severity: AlertSeverity;
  title: string;
  detail?: string;
  /** When this changes while the alert is open, the problem got worse: it is announced again as a new alert. */
  rev?: string;
  /** There is no time to look twice (the battery of a UPS is nearly empty): told at the first sight of it, and at once. */
  urgent?: boolean;
  /**
   * Two devices can report the same finding: a disk's bad sectors are seen by the server's iLO and by Proxmox. Findings that share
   * one of these ids are one problem. Only the one with the highest weight is raised, unless the other one is more serious.
   */
  same?: { ids: string[]; weight: number };
  /** Set by a device that passes on the alerts of others (another Lumina): the device there, and the problem in its own words. */
  origin?: AlertOrigin;
  /**
   * A planned step that nobody should miss (a VM that is about to be suspended): shown as what it is, usually a note, but sent to
   * everyone who gets messages of this severity.
   */
  tell?: AlertSeverity;
}

export interface AlertOrigin {
  /** the other Lumina's name for its alerts, such as "Office" */
  site: string;
  device: string;
  title: string;
  /** someone there has said "I know, I'm on it" */
  acknowledged?: boolean;
  /** it keeps coming and going there, and has been quiet since this time (seconds) */
  goneAt?: number;
}

/** What a reading measures; the Summary page groups readings by it. */
export type ReadingKind = "power" | "temperature" | "voltage" | "current" | "fan" | "battery" | "runtime" | "cpu" | "memory" | "storage" | "traffic" | "latency" | "loss" | "speed" | "response" | "clients" | "other";

/** One named measurement (a sensor, a supply, a link) whose lowest, average and highest value is kept for each day. */
export interface Reading {
  /** Stable name, unique within the instance. Using the same key as metrics() lets earlier history count. */
  key: string;
  label: string;
  kind: ReadingKind;
  unit: string;
  value: number;
}

export interface DeviceHistory {
  /** the names of the readings that are kept for a device */
  keys: (device: string) => Promise<string[]>;
  /** per reading: time (seconds), average, lowest and highest */
  series: (device: string, keys: string[], range: string) => Promise<{ range: string; since: number; series: Record<string, [number, number, number, number][]> }>;
}

/** What it takes to suspend, wake or delete one guest, and what is in the way. */
export interface GuestCheck {
  vmid: number;
  name: string;
  node: string;
  /** the same for as long as it is the same guest: its number can be given to another one later (null: not known) */
  uid: string | null;
  running: boolean;
  /** its memory is on disk and it is switched off; it carries on where it was when it is started */
  suspended: boolean;
  /** why it cannot be suspended the way it is set up now, in words */
  blockers: string[];
  /** what Lumina may do with it: suspend and wake it, write its memory to that storage, delete it */
  rights: { suspend: boolean; store: boolean; remove: boolean };
  /** where its memory is written: the room that is set aside there, and what is free (bytes) */
  room: { storage: string; need: number; free: number | null };
  /** it comes back by itself when its server restarts */
  startsWithHost: boolean;
  /** the hardware addresses of its network cards: so Lumina can tell the VM it runs in itself */
  macs: string[];
  /** the account Lumina uses there */
  account: string;
  /**
   * Its clock. One that slept goes on from the time it was suspended until somebody sets it: the server while it wakes the guest, or
   * Lumina with a command in it (`by`). Both take the guest agent: it answers, it is switched off for this guest, it is switched on but
   * does not answer, it takes no commands, or it cannot be asked now. `right`: what Lumina's account lacks for it (null: nothing).
   */
  clock: { by: "server" | "lumina"; agent: "ready" | "off" | "silent" | "refuses" | "unknown"; right: string | null };
  /**
   * What to run on the server to give it the missing rights, for this guest or for all of them, without or with the optional ones (empty:
   * it cannot be worked out). `owner`: the user the token belongs to, when nobody could say what that one may do. Null: nothing is missing.
   */
  setup: { owner: string | null; one: GuestSetupText; all: GuestSetupText } | null;
}
/** The optional rights are for deleting it and for setting its clock; `both` is with the two of them. */
export interface GuestSetupText { plain: string; remove: string; clock: string; both: string }

/** Guests that Lumina can put to sleep when their time is over. Whether it should is decided by the core (time limits, Protect, maintenance). */
export interface GuestControl {
  check: (vmid: number) => Promise<GuestCheck>;
  /** These start something and answer with the number of the task. `uid` is the guest that is meant: another one with its number is left alone. */
  suspend: (vmid: number, uid: string | null) => Promise<string>;
  /** `clock`: its clock is set right too. What comes of that is in the device's data and alerts. */
  wake: (vmid: number, uid: string | null, clock: boolean) => Promise<string>;
  remove: (vmid: number, uid: string | null) => Promise<string>;
  /** how a task ended; null while it is still running */
  outcome: (task: string) => Promise<{ ok: boolean; said: string } | null>;
  /** It carried on from its saved memory without Lumina having woken it: its clock is looked after from now on, or (`want` false) not any more. */
  clock: (vmid: number, uid: string | null, want: boolean) => void;
}

/** It cannot be done right now, but later: a backup of the guest is running, or it was switched off a moment ago. */
export class GuestBusy extends Error {}
/** The number belongs to another guest than the one that was meant. */
export class OtherGuest extends Error {}

export interface ModuleInstance {
  poll: () => Promise<unknown>;
  status: () => Promise<ModuleStatus>;
  actions: ModuleAction[];
  /**
   * Conditions that are firing for the data returned by the latest poll(). `covered` lists keys that are only another way of saying
   * something already in the list: an open alert with such a key is closed without announcing that it was fixed.
   */
  alerts?: (data: any) => AlertCondition[] | { conditions: AlertCondition[]; unknown: string[]; covered?: string[] };
  /** Numeric samples to keep as history (sparklines). Keys are stable names, values are numbers. */
  metrics?: (data: any) => Record<string, number>;
  /** Every measurement worth a daily lowest, average and highest (for the Summary page). Metrics not listed here are described by the core when it knows them. */
  readings?: (data: any) => Reading[];
  /** Devices behind this one that keep their own history (another Lumina): asks for it there. Read-only. */
  history?: DeviceHistory;
  /** Guests that can be suspended when their time limit is over. */
  guests?: GuestControl;
  dispose?: () => Promise<void>;
}

export interface ConfigField {
  key: string;
  label: string;
  type: "text" | "textarea" | "password" | "number" | "boolean";
  required?: boolean;
  placeholder?: string;
  help?: string;
  default?: string | number | boolean;
}

export interface ModuleDefinition<TConfig = unknown> {
  id: string;
  name: string;
  description: string;
  fields: ConfigField[];
  configSchema: z.ZodType<TConfig, any, any>;
  pollIntervalMs: number;
  /** Lowest refresh interval a user may choose (default 5000). */
  minPollIntervalMs?: number;
  multiInstance: boolean;
  create: (config: TConfig, ctx: ModuleContext) => Promise<ModuleInstance>;
}

export * from "./http.js";
export * from "./smart.js";
export * from "./ssh.js";
export * from "./trend.js";
export * from "./volumes.js";

export function defineModule<TConfig>(def: ModuleDefinition<TConfig>): ModuleDefinition<TConfig> {
  return def;
}
