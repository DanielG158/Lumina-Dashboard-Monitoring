import type { AdviceItem, Advice } from "./checkup.js";
import { addDays, buildUptime } from "./daily.js";
import type { Store } from "./db.js";
import { parseRemindAt, wallClock } from "./email.js";
import type { EnergyResult } from "./energy.js";
import type { StorageForecast } from "./forecast.js";
import type { InstanceState } from "./registry.js";
import { twinVolumes } from "@lumina/sdk";

// A period in plain words: what is still open, what came up and was fixed, what was out of reach, electricity, backups, room. It is the
// first thing on the Summary page, and it can be sent every week or month to whoever does not look at Lumina every day.

export interface ReportLine { text: string; value?: string; note?: string; tone?: "good" | "warn" | "bad" }
export interface ReportSection { id: string; title: string; lines: ReportLine[] }
export interface Report { site: string; from: string; to: string; headline: string; tone: "good" | "warn" | "bad"; sections: ReportSection[] }

type Obj = Record<string, any>;
export interface ReportInput {
  store: Store;
  site: string;
  /** days, both included, and the moments they begin and end (seconds) */
  from: string; to: string; startS: number; endS: number;
  instances: InstanceState[];
  /** say what is open now: for a period that runs until today, and for a report that is sent */
  withOpen: boolean;
  /** what is wrong now; `known`: somebody has said "I know", or it is in maintenance */
  open: { known?: boolean; instanceId: string; key: string; severity: "info" | "warning" | "critical"; title: string; since: number; place?: string }[];
  energy: EnergyResult | null;
  money: (amount: number) => string;
  forecasts: StorageForecast[];
  offsetSec: number;
  advice: Advice[] | null;
  now?: number;
}

const s1 = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pct = (v: number) => (v >= 99.995 ? "100%" : v >= 99 ? `${v.toFixed(2)}%` : `${v.toFixed(1)}%`);
/** how long, as people say it: "12 min", "5 h", "3 days" */
/** "4 min", "3 h", "12 days": whole days, counted the way every other page counts them */
const about = (seconds: number) => { const m = Math.max(1, Math.round(seconds / 60)), h = Math.round(m / 60), d = Math.floor(seconds / 86_400); return d >= 1 ? s1(d, "day") : m < 60 ? `${m} min` : `${Math.min(23, h)} h`; };
const kwh = (v: number) => `${v >= 100 ? Math.round(v) : v.toFixed(1)} kWh`;

export function buildReport(o: ReportInput): Report {
  const nowS = Math.floor((o.now ?? Date.now()) / 1000), endS = Math.min(o.endS, nowS), length = Math.max(1, endS - o.startS);
  const sections: ReportSection[] = [];
  const add = (id: string, title: string, lines: ReportLine[]) => { if (lines.length) sections.push({ id, title, lines }); };

  // ---- problems ----------------------------------------------------------------------------------------------------
  // one that came and went, or got worse step by step, is one line with the time it was there altogether
  const seen = new Map<string, { title: string; place: string; severity: string; times: number; seconds: number; lastEnd: number; key: string; instanceId: string; ended: boolean }>();
  for (const e of o.store.events.between(o.startS, endS)) {
    // "keep or delete it?" was answered: a decision, not a problem that was fixed
    if (e.severity === "info" || /(^|:)limit:\d+:ask$/.test(e.key)) continue;
    const k = `${e.instanceId}\u0000${e.key}`, a = Math.max(e.ts, o.startS), b = Math.min(e.resolvedTs ?? nowS, endS);
    const p = seen.get(k) ?? { title: e.title, place: e.instanceId, severity: e.severity, times: 0, seconds: 0, lastEnd: 0, key: e.key, instanceId: e.instanceId, ended: true };
    if (a - p.lastEnd > 1 || !p.times) p.times++;
    p.seconds += Math.max(0, b - a); p.lastEnd = Math.max(p.lastEnd, e.resolvedTs ?? nowS); p.title = e.title;
    // over by the end of the period: for a day in the past, what was fixed later was still a problem then
    p.ended = e.resolvedTs !== null && (o.withOpen || e.resolvedTs <= endS);
    if (e.severity === "critical") p.severity = "critical";
    seen.set(k, p);
  }
  const current = o.withOpen;
  const openKeys = new Set(o.open.map((a) => `${a.instanceId}\u0000${a.key}`));
  const bySeverity = <T extends { severity: string; since: number }>(l: T[]) => [...l].sort((a, b) => Number(b.severity === "critical") - Number(a.severity === "critical") || a.since - b.since);
  const fresh = o.open.filter((a) => !a.known), known = o.open.filter((a) => a.known);
  const left = [...seen.values()].filter((p) => !p.ended);
  if (current) {
    const lines = (list: typeof o.open, most: number): ReportLine[] => [
      ...bySeverity(list).slice(0, most).map((a): ReportLine => ({ text: a.title, value: about(nowS - a.since), note: a.title.includes(a.place ?? a.instanceId) ? undefined : (a.place ?? a.instanceId), tone: a.severity === "critical" ? "bad" : "warn" })),
      ...(list.length > most ? [{ text: `and ${list.length - most} more` }] : []),
    ];
    add("open", "Still open", lines(fresh, 8));
    add("known", "Known, but not fixed", lines(known, 6));
  } else {
    add("open", "Not fixed by the end of it", [
      ...left.sort((a, b) => Number(b.severity === "critical") - Number(a.severity === "critical")).slice(0, 8).map((p): ReportLine => ({ text: p.title, note: p.title.includes(p.place) ? undefined : p.place, tone: p.severity === "critical" ? "bad" : "warn" })),
      ...(left.length > 8 ? [{ text: `and ${left.length - 8} more` }] : []),
    ]);
  }
  const fixed = [...seen.values()].filter((p) => p.ended && !(current && openKeys.has(`${p.instanceId}\u0000${p.key}`)) && p.key !== "unreachable" && !p.key.startsWith("check-down:"));
  const away = [...seen.values()].filter((p) => p.key === "unreachable");
  fixed.sort((a, b) => Number(b.severity === "critical") - Number(a.severity === "critical") || b.seconds - a.seconds);
  add("fixed", "Came up and fixed", [
    ...fixed.slice(0, 6).map((p): ReportLine => ({ text: p.title, value: about(p.seconds), note: [p.title.includes(p.place) ? "" : p.place, p.times > 1 ? `${p.times} times` : ""].filter(Boolean).join(", ") || undefined })),
    ...(fixed.length > 6 ? [{ text: `and ${s1(fixed.length - 6, "more, shorter or less serious one", "more, shorter or less serious ones")}` }] : []),
  ]);

  // ---- out of reach ------------------------------------------------------------------------------------------------
  const ids = new Set(o.instances.map((i) => i.instanceId));
  const checks = buildUptime(o.store, o.from, o.to, ids).filter((u) => u.pct < 99.9).sort((a, b) => a.pct - b.pct);
  const gone = away.filter((p) => ids.has(p.instanceId) && p.seconds >= 120).sort((a, b) => b.seconds - a.seconds);
  add("reach", "Out of reach", [
    ...gone.slice(0, 6).map((p): ReportLine => ({ text: p.instanceId, value: about(p.seconds), note: `reached ${pct(100 - (p.seconds / length) * 100)} of the time${p.times > 1 ? `, ${p.times} times away` : ""}` })),
    ...checks.slice(0, 5).map((u): ReportLine => ({ text: u.name, value: pct(u.pct), note: `of the checks answered (${u.instanceId})`, tone: u.pct < 95 ? "warn" : undefined })),
  ]);

  // ---- electricity -------------------------------------------------------------------------------------------------
  const e = o.energy;
  if (e && e.kwh > 0.05) {
    const diff = e.previous && e.previous.kwh > 0 ? Math.round((e.kwh / e.previous.kwh - 1) * 100) : null;
    add("energy", "Electricity", [
      { text: "Used", value: kwh(e.kwh), note: diff === null ? undefined : diff === 0 ? "the same as the time before" : `${Math.abs(diff)}% ${diff > 0 ? "more" : "less"} than the time before` },
      { text: "Cost", value: o.money(e.cost.total) },
    ]);
  }

  // ---- backups, room, temperatures ---------------------------------------------------------------------------------
  const backups: ReportLine[] = [], room: (ReportLine & { sort: number })[] = [], warm: ReportLine[] = [];
  for (const i of o.instances) {
    if (!i.enabled || !i.data) continue;
    const d = i.data as Obj;
    if (i.moduleId === "proxmox") {
      const max = (d.backupPolicy?.maxAgeDays ?? 0) * 86_400;
      const mine = ((d.guests ?? []) as Obj[]).filter((g) => !g.template && !g.backupExcluded && (g.backupCovered || g.lastBackup));
      if (current && max && mine.length) {
        const stale = mine.filter((g) => !g.lastBackup || nowS - g.lastBackup > max);
        backups.push({ text: i.instanceId, value: `${mine.length - stale.length} of ${mine.length} fresh`, tone: stale.length ? "warn" : "good", note: stale.length ? `${stale.slice(0, 4).map((g) => `${g.name} ${g.lastBackup ? `(${about(nowS - g.lastBackup)} old)` : "(none)"}`).join(", ")}${stale.length > 4 ? ` and ${stale.length - 4} more` : ""}` : undefined });
      }
      // a folder on a pool is listed by Proxmox next to the pool itself: one disk, one line
      const list = (d.storage ?? []) as { name: string; node: string; kind?: string; used: number; total: number; shared?: boolean; status: string }[], twins = twinVolumes(list), told = new Set<string>();
      for (const s of list) {
        const me = `${s.name}@${s.node}`;
        if (!s.total || s.status !== "available" || twins.has(me) || (s.shared && told.has(s.name))) continue;
        told.add(s.name);
        const days = o.store.metrics.days(i.instanceId, `storage:${me}`, o.startS, o.offsetSec).filter((x) => x.t < o.endS);
        // for a past period: how full it was then, not how full it is today
        const now = current ? (s.used / s.total) * 100 : days[days.length - 1]?.v;
        if (now === undefined) continue;
        const grew = days.length >= 2 ? now - days[0].v : 0, f = current ? o.forecasts.find((x) => x.instanceId === i.instanceId && x.name === s.name && x.node === s.node) : undefined;
        const left = f?.status === "growing" ? f.daysToFull : null;
        if (now < 80 && Math.abs(grew) < 1 && !(left !== null && left < 60)) continue;
        const names = [s.name, ...list.filter((x) => twins.get(`${x.name}@${x.node}`) === me).map((x) => x.name)];
        room.push({
          sort: -(left ?? 9999), text: `${names.join(", ")}${(d.nodes ?? []).length > 1 ? ` on ${s.node}` : ""}`, value: `${Math.round(now)}%`, tone: now >= 90 || (left !== null && left < 14) ? "warn" : undefined,
          note: [Math.abs(grew) >= 1 ? `${grew > 0 ? "+" : "−"}${Math.abs(grew).toFixed(0)} points` : "", left !== null && left < 365 ? `full in about ${Math.max(1, Math.round(left))} days` : "", o.instances.filter((x) => x.moduleId === "proxmox").length > 1 ? i.instanceId : ""].filter(Boolean).join(", ") || undefined,
        });
      }
    }
  }
  for (const r of o.store.daily.range(o.from, o.to)) {
    if (r.key !== "temp:inlet" || !ids.has(r.instanceId)) continue;
    const have = warm.find((w) => w.text === r.instanceId) as (ReportLine & { lo?: number; hi?: number }) | undefined;
    const lo = Math.min(have?.lo ?? Infinity, r.min), hi = Math.max(have?.hi ?? -Infinity, r.max);
    const line = { text: r.instanceId, lo, hi, value: Math.round(lo) === Math.round(hi) ? `${Math.round(hi)} °C` : `${Math.round(lo)} to ${Math.round(hi)} °C` };
    if (have) Object.assign(have, line); else warm.push(line);
  }
  add("backups", "Backups", backups);
  add("room", "Room on disks", room.sort((a, b) => b.sort - a.sort).slice(0, 6).map(({ sort: _, ...l }) => l));
  add("warm", "Air going into the servers", warm.slice(0, 6).map(({ text, value }) => ({ text, value })));
  // suggestions are about today
  if (current && o.advice?.length) {
    const what = (a: Advice) => a.title, list = o.advice;
    add("advice", "Worth doing", [...list.slice(0, 3).map((a): ReportLine => ({ text: what(a), note: names(a.items) })), ...(list.length > 3 ? [{ text: `and ${list.length - 3} more, on the Maintenance page` }] : [])]);
  }

  const up = fixed.length + gone.length, n = fresh.length, k = known.length, worst = (l: { severity: string }[]) => (l.some((a) => a.severity === "critical") ? "bad" : "warn");
  const site = { site: o.site, from: o.from, to: o.to, sections };
  if (current && n) return { ...site, headline: `${s1(n, "problem is", "problems are")} still open`, tone: worst(fresh) };
  if (current && k) return { ...site, headline: `Nothing new, but ${s1(k, "known problem is", "known problems are")} not fixed`, tone: "warn" };
  if (!current && left.length) return { ...site, headline: `${s1(left.length, "problem was", "problems were")} not fixed by the end of it`, tone: worst(left) };
  return { ...site, headline: up ? `${s1(up, "problem")} came up, ${up === 1 ? "and it was" : "all"} fixed` : "Nothing went wrong", tone: "good" };
}
const names = (items: AdviceItem[]) => { const l = [...new Set(items.map((x) => x.label))]; return l.length ? `${l.slice(0, 4).join(", ")}${l.length > 4 ? ` and ${l.length - 4} more` : ""}` : undefined; };

// ---- sending it ------------------------------------------------------------------------------------------------------

export interface ReportSettings { every: "never" | "week" | "month"; /** 1 is Monday */ day: number; time: string; channels: number[]; devices: boolean }
export const DEFAULT_REPORT: ReportSettings = { every: "never", day: 1, time: "08:00", channels: [], devices: false };

const weekday = (day: string) => ((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
/** The days a report covers when it is sent on this day: the seven days, or the calendar month, before it. */
export function reportPeriod(every: "week" | "month", today: string): { from: string; to: string } {
  const to = addDays(today, -1);
  return every === "week" ? { from: addDays(today, -7), to } : { from: `${to.slice(0, 7)}-01`, to };
}
/** Is it time? Once, on the chosen weekday (or the first of the month), from the chosen time on. */
export function reportDue(s: ReportSettings, now: Date, tz: string | null, lastDay: string | null): boolean {
  const at = parseRemindAt(s.time);
  if (s.every === "never" || at === null) return false;
  const w = wallClock(now, tz);
  if (w.day === lastDay || w.minutes < at) return false;
  return s.every === "week" ? weekday(w.day) === s.day : w.day.endsWith("-01");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const plainDay = (d: string) => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
export const periodText = (r: Pick<Report, "from" | "to">) => (r.from === r.to ? `${plainDay(r.to)} ${r.to.slice(0, 4)}` : `${plainDay(r.from)} to ${plainDay(r.to)} ${r.to.slice(0, 4)}`);

/** For chat channels: short lines, a heading per section. */
export function reportText(r: Report): string[] {
  const out: string[] = [];
  for (const s of r.sections) {
    out.push("", s.title.toUpperCase(), ...s.lines.map((l) => `- ${l.text}${l.value ? `: ${l.value}` : ""}${l.note ? ` (${l.note})` : ""}`));
  }
  return out.slice(1);
}
/** For a lock screen: the few figures people look at first. */
export function reportShort(r: Report): string {
  const get = (id: string, n = 0) => r.sections.find((s) => s.id === id)?.lines[n];
  return [get("energy") && `${get("energy")!.value}, ${get("energy", 1)?.value ?? ""}`, get("backups") && `backups ${get("backups")!.value}`, get("room") && `${get("room")!.text} ${get("room")!.value} full`].filter(Boolean).join(" · ") || periodText(r);
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ESC[c]);
const TONE = { good: "#2a7a45", warn: "#8a5a00", bad: "#b8301c" };
export function reportMail(r: Report, link?: string): { subject: string; text: string; html: string } {
  const title = `${r.site}, ${periodText(r)}`;
  const cell = "padding:7px 0;border-top:1px solid #dcdbe0;vertical-align:top";
  const html = `<!doctype html><html><body style="margin:0;background:#f5f4f6;font-family:'Helvetica Neue',Arial,sans-serif;color:#16181a">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px"><table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%">`
    + `<tr><td style="font-size:13px;color:#5b5d61;padding-bottom:6px">${esc(title)}</td></tr>`
    + `<tr><td style="font-size:28px;line-height:1.15;letter-spacing:-0.02em;color:${TONE[r.tone]};padding-bottom:16px;border-bottom:3px solid ${TONE[r.tone]}">${esc(r.headline)}</td></tr>`
    + r.sections.map((s) => `<tr><td style="padding-top:22px"><div style="font-size:15px;font-weight:600;padding-bottom:6px">${esc(s.title)}</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0">`
      + s.lines.map((l) => `<tr><td style="${cell}"><div style="font-size:14px">${esc(l.text)}</div>${l.note ? `<div style="font-size:12.5px;color:#5b5d61">${esc(l.note)}</div>` : ""}</td><td align="right" style="${cell};font-size:14px;white-space:nowrap;padding-left:16px;${l.tone ? `color:${TONE[l.tone]}` : ""}">${esc(l.value ?? "")}</td></tr>`).join("")
      + `</table></td></tr>`).join("")
    + `<tr><td style="padding-top:26px;font-size:12.5px;color:#5b5d61">${link ? `<a href="${esc(link)}" style="color:#4a4fb8">Open Lumina</a> &middot; ` : ""}Sent by Lumina. When and where to: Settings, Notifications.</td></tr></table></td></tr></table></body></html>`;
  return { subject: `[Lumina] ${title}: ${r.headline.charAt(0).toLowerCase()}${r.headline.slice(1)}`, text: [title, r.headline, "", ...reportText(r), ...(link ? ["", `Open Lumina: ${link}`] : [])].join("\n"), html };
}
