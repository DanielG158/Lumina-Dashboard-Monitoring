import { Agent as HttpsAgent, request as httpsRequest, type AgentOptions } from "node:https";
import { connect as tlsConnect, type ConnectionOptions, type TLSSocket } from "node:tls";
import { request as httpRequest } from "node:http";
import type { IncomingMessage } from "node:http";

export interface HttpOptions {
  /** SHA-256 fingerprint of the one certificate the server must present (colons optional). Overrides verifyTls. */
  fingerprint?: string;
  method?: string;
  headers?: Record<string, string>;
  /** a string or a Buffer is sent as it is, anything else as JSON */
  body?: unknown;
  verifyTls?: boolean;
  timeoutMs?: number;
  /** doing it twice does no harm, so it may be sent again when a kept-open connection turns out to be closed (always so for GET and HEAD) */
  repeatable?: boolean;
}

export interface HttpResult {
  status: number;
  statusText: string;
  body: string;
  /** response headers (lower-case names), for the few devices that hand out a session cookie */
  headers: Record<string, string | string[] | undefined>;
}

export class HttpError extends Error {
  constructor(public status: number, public body: string, message: string) {
    super(message);
  }
}

export const normalizeFingerprint = (fp: string) => fp.replace(/[^0-9a-fA-F]/g, "").toUpperCase();

/** A SHA-256 fingerprint has 64 hexadecimal digits; anything else in that field pins nothing. */
export const isFingerprint = (fp: string | null | undefined): boolean => normalizeFingerprint(fp ?? "").length === 64;
export const WRONG_CERTIFICATE = "This is not the certificate that was pinned, so nothing was sent. If the device got a new one, edit it and press Detect next to Certificate fingerprint";

/**
 * Connections to a device whose certificate is pinned. A connection is handed out only after the other side has shown exactly that
 * certificate, so an impostor never gets to see a password. (Node itself cannot do this: with verification off it accepts any
 * certificate, and with it on it refuses the self-signed one that was pinned.)
 */
export function pinnedAgent(fingerprint: string, options: AgentOptions = {}): HttpsAgent {
  const want = normalizeFingerprint(fingerprint);
  const agent = new HttpsAgent({ keepAlive: true, scheduling: "lifo", timeout: 5000, ...options });
  const connect = (opts: ConnectionOptions & { timeout?: number }, done: (err: Error | null, sock?: TLSSocket) => void) => {
    // never a resumed session: it need not show the certificate again
    const sock = tlsConnect({ ...opts, session: undefined, rejectUnauthorized: false });
    let settled = false;
    const settle = (err: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.off("error", settle);
      if (err) { sock.on("error", () => undefined); sock.destroy(); done(err); } else done(null, sock);
    };
    const timer = setTimeout(() => settle(new Error(`${opts.host ?? "the device"} timed out`)), opts.timeout && opts.timeout > 0 ? opts.timeout : 15_000);
    sock.on("error", settle);
    sock.once("secureConnect", () => settle(want.length === 64 && normalizeFingerprint(sock.getPeerCertificate().fingerprint256 ?? "") === want ? null : new Error(WRONG_CERTIFICATE)));
    return undefined;
  };
  (agent as unknown as { createConnection: typeof connect }).createConnection = connect;
  return agent;
}

const pinned = new Map<string, HttpsAgent>();
/** What node:https needs for a device: its pinned certificate, an ordinary check, or none. */
export function tlsOptions(opts: { verifyTls?: boolean; fingerprint?: string }): { agent?: HttpsAgent; rejectUnauthorized?: boolean } {
  if (!opts.fingerprint?.trim()) return { rejectUnauthorized: opts.verifyTls ?? true };
  const want = normalizeFingerprint(opts.fingerprint);
  let agent = pinned.get(want);
  if (!agent) pinned.set(want, (agent = pinnedAgent(want)));
  return { agent };
}

export function basicAuth(user: string, pass: string) {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
}

/** Node reports "no address worked" (IPv4 and IPv6) without any text; the first reason says what is going on. */
function plainError(err: NodeJS.ErrnoException & { errors?: NodeJS.ErrnoException[] }): Error {
  const first = err.errors?.[0];
  return err.message || !first ? err : Object.assign(new Error(first.message || first.code || "could not connect"), { code: err.code ?? first.code });
}

export function httpRequestRaw(url: string, opts: HttpOptions = {}, again = false): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const raw = Buffer.isBuffer(opts.body);
    const payload: string | Buffer | undefined =
      opts.body === undefined ? undefined : typeof opts.body === "string" ? opts.body : Buffer.isBuffer(opts.body) ? opts.body : JSON.stringify(opts.body);
    const headers: Record<string, string> = { accept: "application/json", ...opts.headers };
    if (payload !== undefined) {
      headers["content-length"] = String(Buffer.byteLength(payload));
      if (typeof opts.body !== "string" && !raw) headers["content-type"] ??= "application/json";
    }
    const base = { method: opts.method ?? "GET", headers, timeout: opts.timeoutMs ?? 8000 };
    const onResponse = (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          statusText: res.statusMessage ?? "",
          body: Buffer.concat(chunks).toString("utf8"),
          headers: res.headers,
        }),
      );
    };
    const req =
      u.protocol === "https:"
        ? httpsRequest(u, { ...base, ...tlsOptions(opts) }, onResponse)
        : httpRequest(u, base, onResponse);
    req.on("timeout", () => req.destroy(new Error(`${base.method} ${u.host}${u.pathname} timed out`)));
    req.on("error", (err: NodeJS.ErrnoException) => {
      // Connections are kept open between polls. When the other side has closed one meanwhile, the request never got there: once more, on a new one.
      if (!again && req.reusedSocket && (err.code === "ECONNRESET" || err.code === "EPIPE") && (opts.repeatable ?? (base.method === "GET" || base.method === "HEAD"))) resolve(httpRequestRaw(url, opts, true));
      else reject(plainError(err));
    });
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

export async function httpText(url: string, opts: HttpOptions = {}): Promise<string> {
  const res = await httpRequestRaw(url, opts);
  if (res.status >= 400) {
    const u = new URL(url);
    throw new HttpError(res.status, res.body, `${opts.method ?? "GET"} ${u.pathname} -> ${res.status} ${res.statusText}`.trim());
  }
  return res.body;
}

export async function httpJson<T>(url: string, opts: HttpOptions = {}): Promise<T> {
  return JSON.parse(await httpText(url, opts)) as T;
}
