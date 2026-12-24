import type { KeyboardEvent } from "react";
import type { InstanceUpdate } from "./api";

export type Level = "ok" | "warning" | "critical" | "neutral";

/** One place decides how serious a hardware health word is, so every tile, row and dot agrees. */
export function healthLevel(h: string | null | undefined): Level {
  if (!h || /^unknown$/i.test(h)) return "neutral";
  if (/^(ok|enabled|passed|good)$/i.test(h)) return "ok";
  return /warn|degrad|rebuild|predict/i.test(h) ? "warning" : "critical";
}
export const levelDot = (l: Level) => (l === "ok" ? "up" : l === "warning" ? "warning" : l === "critical" ? "critical" : "unknown");
export const healthDot = (h: string | null | undefined) => levelDot(healthLevel(h));

/** The last numbers are too old to be shown as current: the device cannot be reached, or nothing new has arrived for a long time. */
export function isStale(i: InstanceUpdate, now = Date.now()): boolean {
  if (!i.enabled || i.data === null || i.data === undefined) return false;
  if (i.status === "disconnected" && i.error) return true;
  return i.at !== null && now - i.at > Math.max(5 * 60_000, i.intervalMs * 6);
}
/** A poll or two failed: not yet counted as down, and Lumina is trying again. */
export const isRetrying = (i: InstanceUpdate) => i.enabled && i.status === "degraded" && !!i.error;
export const isDown = (i: InstanceUpdate, now = Date.now()) => i.enabled && ((i.status === "disconnected" && (i.error !== null || i.at !== null)) || isStale(i, now));
export const isWaiting = (i: InstanceUpdate) => i.enabled && i.at === null && !i.error;

/** The dot for a device, which must not stay green on numbers that stopped arriving. */
export const instanceDot = (i: InstanceUpdate) => (!i.enabled ? "disabled" : isDown(i) ? "disconnected" : isWaiting(i) ? "unknown" : i.status);

const CAUSES: [RegExp, string, string][] = [
  [/ECONNREFUSED/i, "The connection was refused", "Check that the service is running and that the address and port are right."],
  [/ENOTFOUND|EAI_AGAIN|getaddrinfo/i, "The host name could not be found", "Check the address, or use the IP address instead."],
  [/EHOSTUNREACH|ENETUNREACH|EHOSTDOWN/i, "There is no network route to it", "Check that it is powered on, and any VPN or firewall in between."],
  [/ETIMEDOUT|timed? ?out|aborted|AbortError/i, "It did not answer in time", "Check that it is powered on and reachable from the Lumina server."],
  [/\b401\b|\b403\b|unauthori[sz]ed|forbidden|authentication|login failed|wrong password/i, "The sign-in or access token was refused", "Edit the device and check the user name, password or token."],
  [/not the certificate that was pinned/i, "It shows another certificate than the pinned one", "If it got a new certificate, edit the device and press Detect. If it did not, something else is answering at its address."],
  [/certificate|self.signed|CERT_/i, "Its security certificate was not accepted", "Edit the device and check the certificate setting."],
  [/ECONNRESET|EPIPE|socket hang ?up|other side closed/i, "The connection was cut off", "It may be restarting. If this goes on, check it."],
];

/** What went wrong in words, with what to do about it. The original text is kept for whoever wants it. */
export function plainError(raw: string | null | undefined): { cause: string; next: string } {
  const hit = raw ? CAUSES.find(([re]) => re.test(raw)) : undefined;
  if (hit) return { cause: hit[1], next: hit[2] };
  const code = raw ? /(?:->|\bHTTP\b|\bstatus\b)\s*:?\s*([45]\d\d)\b/i.exec(raw)?.[1] : undefined;
  if (code?.startsWith("5")) return { cause: `It answered, but with a server error (HTTP ${code})`, next: "Its web or API service may be overloaded or need a restart. Check it on the device itself." };
  if (code === "404") return { cause: "It answered, but the page or API was not found (HTTP 404)", next: "Edit the device and check the address and port." };
  if (!raw || raw === "unreachable") return { cause: "It cannot be reached", next: "Sign in to see the details." };
  return { cause: raw, next: "Check the device and its settings." };
}

/** Alert details in words: a raw connection error becomes its cause; anything else is already written for people. */
const TRANSPORT = /ECONN|ENOTFOUND|EAI_AGAIN|EHOST|ENETUNREACH|ETIMEDOUT|timed? ?out|AbortError|socket hang|EPIPE|other side closed|certificate|CERT_|->\s*\d{3}\b|\bHTTP\s*\d{3}\b|unauthori[sz]ed|forbidden/i;
export const plainDetail = (detail: string | null | undefined): string => (!detail ? "" : TRANSPORT.test(detail) ? plainError(detail).cause : detail);

/** Makes a row or chip work from the keyboard the same way it works with a click. */
export const press = (fn: () => void) => ({
  role: "button" as const,
  tabIndex: 0,
  onClick: fn,
  onKeyDown: (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn(); } },
});

/** "guest-stopped:102" -> "Guest stopped (102)": for places where only the internal name of something is known. */
export function humanKey(key: string): string {
  const i = key.indexOf(":");
  const head = (i > 0 ? key.slice(0, i) : key).replace(/[-_]+/g, " ");
  const rest = i > 0 ? key.slice(i + 1) : "";
  return `${head.charAt(0).toUpperCase()}${head.slice(1)}${rest ? ` (${rest})` : ""}`;
}
