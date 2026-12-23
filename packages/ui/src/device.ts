import { api } from "./api";

// Lumina as an app on this phone or computer: the service worker, putting it on the home screen, and notifications.

const REMEMBER = "lumina:push";

/** what stands between this browser and notifications; "ready" when nothing does */
export type Hurdle = "ready" | "insecure" | "certificate" | "iphone" | "blocked" | "unsupported";

const ios = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const installed = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

let worker: Promise<ServiceWorkerRegistration | null> | null = null;
/** Starts the service worker (once). It shows notifications and a proper page when Lumina cannot be reached; it keeps no app files. */
export function startWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator) || !window.isSecureContext || (import.meta as { env?: { DEV?: boolean } }).env?.DEV) return Promise.resolve(null);
  worker ??= navigator.serviceWorker.register("/sw.js").catch(() => null);
  return worker;
}

export async function hurdle(): Promise<Hurdle> {
  if (!window.isSecureContext) return "insecure";
  if (ios() && !installed()) return "iphone";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  // a certificate that was only clicked through is enough for the page, but not for this
  if (!(await startWorker())) return "certificate";
  return Notification.permission === "denied" ? "blocked" : "ready";
}

/** "Chrome on Windows", "Safari on iPhone": a first guess at a name */
export function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? "iPhone" : ios() ? "iPad" : /Android/.test(ua) ? (/Mobile/.test(ua) ? "Android phone" : "Android tablet") : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : /CrOS/.test(ua) ? "Chromebook" : /Linux/.test(ua) ? "Linux" : "this device";
  const app = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox\/|FxiOS/.test(ua) ? "Firefox" : /Chrome\/|CriOS/.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${app} on ${os}`;
}

const bytes = (b64: string) => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const same = (a: ArrayBuffer | null | undefined, b: Uint8Array) => !!a && a.byteLength === b.length && new Uint8Array(a).every((x, i) => x === b[i]);
async function hashOf(endpoint: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

const current = async () => (await (await startWorker())?.pushManager?.getSubscription()) ?? null;
/** how the server knows this browser, or null when it does not get notifications */
export async function thisDevice(): Promise<string | null> {
  const s = await current();
  return s ? hashOf(s.endpoint) : null;
}

/** Asks the browser for permission, signs up with its push service and tells Lumina. */
export async function turnOn(publicKey: string, name: string, minSeverity: string): Promise<void> {
  const reg = await startWorker();
  if (!reg) throw new Error("This browser does not allow it here");
  if ((await Notification.requestPermission()) !== "granted") throw new Error("The browser was not given permission to show notifications");
  const key = bytes(publicKey);
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // signed up with another Lumina key before (a new installation at the same address): that one can never be used again
  if (sub && !same(sub.options.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const j = sub.toJSON();
  await api.addPushDevice({ name, minSeverity, subscription: { endpoint: sub.endpoint, keys: { p256dh: j.keys!.p256dh, auth: j.keys!.auth } } });
  localStorage.setItem(REMEMBER, JSON.stringify({ hash: await hashOf(sub.endpoint), name, minSeverity }));
}

export async function turnOff(): Promise<void> {
  localStorage.removeItem(REMEMBER);
  await (await current())?.unsubscribe();
}

/**
 * Browsers change a subscription now and then without asking. When that happened the new one is passed on, once somebody is signed in;
 * when Lumina no longer knows this browser because it was removed there, it stops here too.
 */
export async function keepUp(): Promise<void> {
  const raw = localStorage.getItem(REMEMBER);
  if (!raw || !("PushManager" in window) || Notification.permission !== "granted") return;
  const was = JSON.parse(raw) as { hash: string; name: string; minSeverity: string };
  const now = await thisDevice();
  const { publicKey, devices } = await api.pushDevices();
  if (now === was.hash) { if (!devices.some((d) => d.hash === now)) await turnOff(); return; }
  await turnOn(publicKey, was.name, was.minSeverity);
}

/** The number of open problems on the app's icon, where the system shows one. */
export function badge(n: number) {
  const nav = navigator as { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  void (n ? nav.setAppBadge?.(n) : nav.clearAppBadge?.())?.catch(() => undefined);
}

// ---- putting it on the home screen -------------------------------------------------------------------------------

interface InstallPrompt extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }
let prompt: InstallPrompt | null = null;
const listeners = new Set<() => void>();
export const canInstall = () => prompt !== null;
export function onInstallChange(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; }
export async function install(): Promise<boolean> {
  if (!prompt) return false;
  const p = prompt;
  await p.prompt();
  const { outcome } = await p.userChoice;
  prompt = null; listeners.forEach((f) => f());
  return outcome === "accepted";
}

/** Called once, before anything is drawn. */
export function startDevice() {
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); prompt = e as InstallPrompt; listeners.forEach((f) => f()); });
  window.addEventListener("appinstalled", () => { prompt = null; listeners.forEach((f) => f()); });
  if (!("serviceWorker" in navigator)) return;
  // a tapped notification opens its page here; going through the address keeps the question about unsaved edits
  navigator.serviceWorker.addEventListener("message", (e: MessageEvent<{ go?: string }>) => { if (typeof e.data?.go === "string" && e.data.go.startsWith("#/")) location.hash = e.data.go; });
  void startWorker();
}
