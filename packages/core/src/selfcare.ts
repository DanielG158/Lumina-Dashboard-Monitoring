import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { httpRequestRaw, type AlertCondition } from "@lumina/sdk";
import { stageRestore } from "./backup.js";
import { dataDir } from "./config.js";
import type { Store } from "./db.js";
import { wallClock } from "./email.js";

// Lumina looking after itself: a copy of its own database every night, room on its disk, a sign of life for something that watches
// Lumina, and (only when asked to) a look at whether there is a newer version.

const pack = promisify(gzip), unpack = promisify(gunzip);

// ---- nightly copies ------------------------------------------------------------------------------------------------

export interface CopySettings { enabled: boolean; keep: number }
export const DEFAULT_COPIES: CopySettings = { enabled: true, keep: 14 };
export interface SafetyCopy { name: string; at: number; bytes: number }

const COPY = /^lumina-(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})(\d{2})Z\.db\.gz$/;
const copiesDir = () => join(dataDir(), "backups", "nightly");
const copyPath = (name: string) => { if (!COPY.test(name)) throw Object.assign(new Error("There is no such copy"), { statusCode: 404 }); return join(copiesDir(), name); };

/** Newest first. */
export function listCopies(): SafetyCopy[] {
  let names: string[];
  try { names = readdirSync(copiesDir()); } catch { return []; }
  const out: SafetyCopy[] = [];
  for (const name of names) {
    const m = COPY.exec(name);
    if (m) out.push({ name, at: Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`), bytes: statSync(join(copiesDir(), name)).size });
  }
  return out.sort((a, b) => b.at - a.at);
}

/**
 * Settings, devices, accounts, alerts and energy, without the minute-by-minute chart history. Passwords in it stay encrypted with the
 * key that is kept next to the live database, so a copy alone gives nothing away (and only works on this machine).
 */
export async function makeCopy(store: Pick<Store, "smallCopy">, keep: number, now = new Date()): Promise<SafetyCopy> {
  mkdirSync(copiesDir(), { recursive: true, mode: 0o700 });
  const tmp = join(copiesDir(), `.making-${randomBytes(4).toString("hex")}`);
  try {
    store.smallCopy(tmp);
    const data = await pack(await readFile(tmp), { level: 6 });
    const name = `lumina-${now.toISOString().slice(0, 19).replace(/:/g, "")}Z.db.gz`;
    writeFileSync(`${tmp}.gz`, data, { mode: 0o600 });
    renameSync(`${tmp}.gz`, join(copiesDir(), name));
    for (const old of listCopies().slice(Math.max(1, keep))) rmSync(join(copiesDir(), old.name), { force: true });
    return { name, at: now.getTime(), bytes: data.length };
  } finally {
    for (const f of [tmp, `${tmp}.gz`, `${tmp}-journal`]) rmSync(f, { force: true });
  }
}

/** Puts a copy back at the next start. The database of now is kept, and the chart history is taken along from it. */
export async function stageCopy(name: string, keyHex: string) {
  const file = copyPath(name);
  if (!existsSync(file)) throw Object.assign(new Error("There is no such copy"), { statusCode: 404 });
  stageRestore(await unpack(readFileSync(file)), keyHex);
  writeFileSync(join(dataDir(), "restore", "keep-history"), "", { mode: 0o600 });
}

/** The night's copy is due from three o'clock on, once a day; after a night that Lumina was off, as soon as it has been up for a while. */
export function copyDue(last: number | null, now: Date, tz: string | null, upMs: number): boolean {
  if (upMs < 10 * 60_000) return false;
  const w = wallClock(now, tz);
  if (last === null) return true;
  if (wallClock(new Date(last), tz).day === w.day) return false;
  return w.minutes >= 180 || now.getTime() - last > 30 * 3600_000;
}

// ---- how it is doing -----------------------------------------------------------------------------------------------

const lag = monitorEventLoopDelay({ resolution: 20 });
lag.enable();
let cpuBefore = process.cpuUsage(), cpuAt = Date.now();

export interface Room { free: number; total: number }
export function room(): Room | null {
  try { const s = statfsSync(dataDir()); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch { return null; }
}
const sizeOf = (f: string) => { try { return statSync(f).size; } catch { return 0; } };

/** Processor use and waiting time since the last time this was asked. */
export function vitals(dbFile: string) {
  const now = Date.now(), cpu = process.cpuUsage(cpuBefore), ms = Math.max(1, now - cpuAt);
  const p99 = lag.percentile(99) / 1e6;
  cpuBefore = process.cpuUsage(); cpuAt = now; lag.reset();
  return {
    memoryBytes: process.memoryUsage.rss(), cpuPct: ((cpu.user + cpu.system) / 1000 / ms) * 100, lagMs: Number.isFinite(p99) ? Math.max(0, p99 - 20) : 0,
    dbBytes: sizeOf(dbFile) + sizeOf(`${dbFile}-wal`), disk: room(),
  };
}

const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);

/** What is wrong with Lumina itself. */
export function selfConditions(o: { disk: Room | null; copies: { settings: CopySettings; last: number | null; error: string | null }; certificate: { validTo: number } | null; undelivered?: { name: string; error: string; since: number; refused: boolean }[]; now?: number }): AlertCondition[] {
  const out: AlertCondition[] = [], now = o.now ?? Date.now();
  if (o.disk && o.disk.total > 0) {
    const { free, total } = o.disk, bad = free < 300e6 || free / total < 0.03;
    if (bad || (free < 1.5e9 && free / total < 0.1)) {
      out.push({ key: "self-disk", severity: bad ? "critical" : "warning", title: "The disk Lumina is on is nearly full", detail: `${mb(free)} of ${mb(total)} left. When it is full, Lumina can no longer save readings, alerts or settings.` });
    }
  }
  if (o.copies.settings.enabled && o.copies.error && (o.copies.last === null || now - o.copies.last > 40 * 3600_000)) {
    out.push({ key: "self-copy", severity: "warning", title: "Lumina could not copy its own database", detail: `${o.copies.error}. Last good copy: ${o.copies.last === null ? "none" : new Date(o.copies.last).toISOString().slice(0, 10)}.` });
  }
  const lost = o.undelivered ?? [];
  if (lost.length) {
    out.push({
      key: "self-undelivered", severity: lost.some((x) => x.refused) ? "critical" : "warning", title: lost.length === 1 ? `Messages to "${lost[0].name}" do not arrive` : `Messages to ${lost.length} places do not arrive`,
      detail: `${lost.slice(0, 4).map((x) => `${lost.length > 1 ? `${x.name}: ` : ""}${x.error.slice(0, 160)}`).join("; ")}. They are kept for three days and sent once it works again. See Settings, Notifications.`,
    });
  }
  if (o.certificate) {
    const days = Math.floor((o.certificate.validTo - now) / 86_400_000);
    if (days < 14) out.push({ key: "self-certificate", severity: days < 3 ? "critical" : "warning", title: days < 0 ? "Lumina's own certificate has expired" : `Lumina's own certificate expires in ${days} day${days === 1 ? "" : "s"}`, detail: "Upload a new one under Settings, Server and HTTPS." });
  }
  return out;
}

// ---- a sign of life ------------------------------------------------------------------------------------------------

export interface Beat { at: number | null; error: string | null }
/**
 * Calls an address every minute for as long as Lumina does its work. The service behind it (Uptime Kuma's push monitor, healthchecks.io)
 * raises the alarm when the calls stop: a Lumina that is off cannot do that itself.
 */
export async function beat(url: string): Promise<Beat> {
  try {
    const r = await httpRequestRaw(url, { timeoutMs: 10_000, headers: { "user-agent": "Lumina" } });
    return { at: Date.now(), error: r.status >= 400 ? `HTTP ${r.status} ${r.statusText}`.trim() : null };
  } catch (err) { return { at: Date.now(), error: err instanceof Error ? err.message : String(err) }; }
}

// ---- a newer version -----------------------------------------------------------------------------------------------

const SOURCE = process.env.LUMINA_UPDATE_URL ?? "https://raw.githubusercontent.com/DanielG158/Lumina-Dashboard-Monitoring/main";
export interface Release { version: string; date: string | null; lines: string[] }
export interface UpdateInfo { checkedAt: number | null; latest: string | null; news: Release[]; error: string | null }

const numbers = (v: string) => v.split(".").map((x) => Number.parseInt(x, 10) || 0);
export function newer(a: string, b: string): boolean {
  const x = numbers(a), y = numbers(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
/** The parts of a changelog that are newer than a version. */
export function newsSince(changelog: string, version: string): Release[] {
  const out: Release[] = [];
  for (const part of changelog.split(/^## /m).slice(1)) {
    const [head, ...rest] = part.split("\n");
    const m = /^v?(\d+\.\d+\.\d+)(?:\D+(\d{4}-\d{2}-\d{2}))?/.exec(head);
    if (m && newer(m[1], version)) out.push({ version: m[1], date: m[2] ?? null, lines: rest.map((l) => l.trim()).filter(Boolean).slice(0, 60) });
  }
  return out.slice(0, 20);
}
/** Reads the version and the changelog from the project's page. Nothing about this installation is sent along. */
export async function lookForUpdate(version: string): Promise<UpdateInfo> {
  const get = async (f: string) => { const r = await httpRequestRaw(`${SOURCE}/${f}`, { timeoutMs: 15_000, headers: { "user-agent": "Lumina", accept: "text/plain" } }); if (r.status !== 200) throw new Error(`${f}: HTTP ${r.status}`); return r.body; };
  try {
    const latest = String((JSON.parse(await get("package.json")) as { version?: unknown }).version ?? "");
    if (!/^\d+\.\d+\.\d+$/.test(latest)) throw new Error("the project page gave no version number");
    return { checkedAt: Date.now(), latest, news: newer(latest, version) ? newsSince(await get("CHANGELOG.md"), version) : [], error: null };
  } catch (err) { return { checkedAt: Date.now(), latest: null, news: [], error: err instanceof Error ? err.message : String(err) }; }
}

// ---- for Prometheus ------------------------------------------------------------------------------------------------

const label = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
export interface Exported { instanceId: string; moduleId: string; up: boolean; tookMs: number | null; readings: Record<string, number> }
/** The latest value of every reading in the text format Prometheus (and with it Grafana) collects. */
export function exposition(version: string, list: Exported[], alerts: { severity: string }[]): string {
  const out = ["# HELP lumina_build_info The running version.", "# TYPE lumina_build_info gauge", `lumina_build_info{version="${label(version)}"} 1`,
    "# HELP lumina_device_up 1 when the device answered its last check.", "# TYPE lumina_device_up gauge"];
  const who = (i: Exported) => `device="${label(i.instanceId)}",module="${label(i.moduleId)}"`;
  for (const i of list) out.push(`lumina_device_up{${who(i)}} ${i.up ? 1 : 0}`);
  out.push("# HELP lumina_poll_seconds How long the last check of the device took.", "# TYPE lumina_poll_seconds gauge");
  for (const i of list) if (i.tookMs !== null) out.push(`lumina_poll_seconds{${who(i)}} ${i.tookMs / 1000}`);
  out.push("# HELP lumina_alerts Open alerts.", "# TYPE lumina_alerts gauge");
  for (const s of ["critical", "warning", "info"]) out.push(`lumina_alerts{severity="${s}"} ${alerts.filter((a) => a.severity === s).length}`);
  out.push("# HELP lumina_reading The latest value of a reading, named as in Lumina's charts.", "# TYPE lumina_reading gauge");
  for (const i of list) for (const [k, v] of Object.entries(i.readings)) if (Number.isFinite(v)) out.push(`lumina_reading{${who(i)},reading="${label(k)}"} ${v}`);
  return `${out.join("\n")}\n`;
}
