import { createCipheriv, createECDH, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from "node:crypto";
import { HttpError, httpRequestRaw } from "@lumina/sdk";
import type { Store } from "./db.js";
import { sha256 } from "./crypto.js";
import type { Notification, Severity } from "./notify.js";
import { reportShort } from "./report.js";

// Notifications to a phone or browser through its own push service (Apple, Google, Mozilla, Microsoft). The message is encrypted for
// that one browser before it leaves Lumina (RFC 8291), so the push service only sees that something was sent, not what.

export interface PushKeys { endpoint: string; p256dh: string; auth: string }

const b64 = (b: Buffer) => b.toString("base64url");
const un64 = (s: string) => Buffer.from(s, "base64url");
const hkdf = (secret: Buffer, salt: Buffer, info: Buffer, len: number) => Buffer.from(hkdfSync("sha256", secret, salt, info, len));

/** One message for one browser, as the "aes128gcm" content encoding wants it. `fixed` is only for checking against the RFC's own example. */
export function encryptPush(to: Pick<PushKeys, "p256dh" | "auth">, message: Buffer, fixed?: { salt: Buffer; privateKey: Buffer }): Buffer {
  const theirs = un64(to.p256dh), auth = un64(to.auth);
  if (theirs.length !== 65 || theirs[0] !== 4 || auth.length !== 16) throw new Error("This browser's push keys are not valid");
  const ecdh = createECDH("prime256v1");
  if (fixed) ecdh.setPrivateKey(fixed.privateKey); else ecdh.generateKeys();
  const ours = ecdh.getPublicKey();
  const salt = fixed?.salt ?? randomBytes(16);
  const ikm = hkdf(ecdh.computeSecret(theirs), auth, Buffer.concat([Buffer.from("WebPush: info\0"), theirs, ours]), 32);
  const key = hkdf(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
  const c = createCipheriv("aes-128-gcm", key, nonce);
  // a single record; the 2 marks it as the last one
  const body = Buffer.concat([c.update(Buffer.concat([message, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = ours.length;
  return Buffer.concat([head, ours, body]);
}

/** Who a push service may complain to. The project's page, never anyone's address. */
const CONTACT = "https://github.com/DanielG158/Lumina-Dashboard-Monitoring";

/** Lumina's own signing key: browsers accept messages only from the server they signed up with. Made on first use, stored encrypted. */
export function vapidKeys(store: Store): { publicKey: string; privatePem: string } {
  const have = store.secrets.get<{ publicKey: string; privatePem: string }>("vapid");
  if (have) return have;
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = createPublicKey(privateKey).export({ format: "jwk" }) as { x: string; y: string };
  const keys = { publicKey: b64(Buffer.concat([Buffer.from([4]), un64(jwk.x), un64(jwk.y)])), privatePem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
  store.secrets.set("vapid", keys);
  return keys;
}

const tokens = new Map<string, { jwt: string; until: number }>();
export function vapidHeader(keys: { publicKey: string; privatePem: string }, endpoint: string, now = Date.now()): string {
  const aud = new URL(endpoint).origin, id = `${aud}|${keys.publicKey}`;
  let t = tokens.get(id);
  if (!t || t.until - now < 3600_000) {
    const part = (o: object) => b64(Buffer.from(JSON.stringify(o)));
    const until = now + 12 * 3600_000;
    const head = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud, exp: Math.floor(until / 1000), sub: CONTACT })}`;
    t = { jwt: `${head}.${b64(sign("sha256", Buffer.from(head), { key: createPrivateKey(keys.privatePem), dsaEncoding: "ieee-p1363" }))}`, until };
    tokens.set(id, t);
  }
  return `vapid t=${t.jwt}, k=${keys.publicKey}`;
}

/**
 * The push services browsers use. The address comes from the browser of whoever signs up, so without this list a signed-in user could
 * make Lumina send requests to any machine it can reach. LUMINA_PUSH_HOSTS adds names (for a browser with a push service of its own).
 */
const HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "push.services.mozilla.com", "web.push.apple.com", "push.apple.com", "notify.windows.com"];
export function allowedEndpoint(endpoint: string): boolean {
  const extra = (process.env.LUMINA_PUSH_HOSTS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  try {
    const u = new URL(endpoint);
    if (extra.includes(u.host)) return true;
    return u.protocol === "https:" && !u.port && !u.username && HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch { return false; }
}

export interface PushMessage {
  title: string; body: string; severity: Severity; resolved: boolean; tag: string; url: string;
  /** the one alert it is about, so it can be acknowledged from the notification */
  key?: string; instanceId?: string;
  /** proves that this notification came from here: it can say "I know" for the person who owns the device, also when nobody is signed in */
  ack?: { device: number; code: string };
  /** how many problems are open now, for the number on the app's icon */
  open?: number;
}

const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

/** More problems at once than this are one notification; up to this many each get their own, which can be answered and is cleared when it is fixed. */
const SEPARATE = 4;
/** The messages for a lock screen: one per problem, so a later one never takes the place of another that is still open. */
export function pushMessages(n: Notification): PushMessage[] {
  if ((n.kind !== "new" && n.kind !== "resolved") || !n.items || n.items.length < 2 || n.items.length > SEPARATE) return [pushMessage(n)];
  return n.items.map((i) => pushMessage({ ...n, severity: i.severity, instanceId: i.instanceId ?? n.instanceId, title: i.title, lines: [i.detail, i.note].filter((x): x is string => !!x), items: [i] }));
}
const alertTag = (instanceId: string, key: string) => sha256(`${instanceId}|${key}`).slice(0, 24);
/** The code in a notification: only this Lumina can make it, and it is good for this device and this alert only. */
export function ackCode(store: Store, device: number, instanceId: string, key: string): string {
  let secret = store.secrets.get<string>("ackSecret");
  if (!secret) { secret = randomBytes(32).toString("hex"); store.secrets.set("ackSecret", secret); }
  return createHmac("sha256", secret).update(`${device}\u0000${instanceId}\u0000${key}`).digest("base64url");
}

/** What appears on the lock screen. A "fixed" message carries the tag of the problem, so it takes its place instead of adding a second one. */
export function pushMessage(n: Notification): PushMessage {
  if (n.report) return { title: cut(n.title, 120), body: cut(reportShort(n.report), 400), severity: "info", resolved: false, tag: "report", url: "/#/summary" };
  const one = n.items?.length === 1 ? n.items[0] : null;
  const words = n.kind === "digest" || n.kind === "escalation" ? "" : n.resolved ? "Fixed: " : n.severity === "critical" ? "Critical: " : "";
  const place = one?.instanceId && one.instanceId !== "lumina" && !n.title.includes(one.instanceId) ? `${one.instanceId}. ` : "";
  return {
    title: cut(`${words}${n.title}`, 120), body: cut([`${place}${n.lines.join("\n")}`.trim(), ...(n.late ? [n.late] : [])].filter(Boolean).join("\n"), 700), severity: n.severity, resolved: n.resolved,
    // a group is known by what is in it: another group from the same device is another message, and "fixed" for all of it takes its place
    tag: one?.key ? alertTag(one.instanceId ?? n.instanceId, one.key) : n.items?.length ? alertTag(n.kind === "new" || n.kind === "resolved" ? "group" : n.kind ?? "message", n.items.map((i) => `${i.instanceId ?? n.instanceId}|${i.key ?? i.title}`).sort().join("\n")) : `${n.kind ?? "message"}-${n.instanceId}`.slice(0, 60),
    url: "/#/alerts", ...(one?.key && !n.resolved ? { key: one.key, instanceId: one.instanceId ?? n.instanceId } : {}),
  };
}

export class PushGone extends Error {}

/** Hands one message to the browser's push service. Throws PushGone when the browser has signed off for good. */
export async function sendPush(store: Store, to: PushKeys, m: PushMessage): Promise<void> {
  if (!allowedEndpoint(to.endpoint)) throw new Error("That is not the address of a known push service");
  const res = await httpRequestRaw(to.endpoint, {
    method: "POST", body: encryptPush(to, Buffer.from(JSON.stringify(m))), timeoutMs: 10_000, repeatable: true,
    headers: {
      // a phone that is off for a day still gets what is critical; a "fixed" from yesterday is of no use to anyone
      TTL: String(m.resolved ? 3600 : m.severity === "critical" ? 86_400 : 6 * 3600), Urgency: m.resolved || m.severity === "info" ? "normal" : "high",
      Topic: sha256(m.tag).slice(0, 32), "content-encoding": "aes128gcm", "content-type": "application/octet-stream", Authorization: vapidHeader(vapidKeys(store), to.endpoint),
    },
  });
  if (res.status === 404 || res.status === 410) throw new PushGone("This browser no longer accepts messages");
  if (res.status >= 300) throw new HttpError(res.status, res.body, `The push service answered HTTP ${res.status} ${res.body.slice(0, 120)}`.trim());
}
