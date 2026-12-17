/**
 * Lumina's own SSH key, and the one thing it is used for: running lumina-smart on a server (see smart.ts). The key lives in
 * the data folder; on each server it is added with a forced command, so it can run that script and nothing else.
 * The system `ssh` client does the work (no SSH code of our own); the server's identity is remembered on first contact.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { hostname } from "node:os";
import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { parseSmartReport, type SmartReport } from "./smart.js";

/** The same folder the core keeps its database in. */
export const luminaDataDir = () => resolve(process.env.LUMINA_DATA ?? (process.env.LUMINA_DB ? dirname(process.env.LUMINA_DB) : "./data"));

export function sshFiles() {
  const dir = join(luminaDataDir(), "ssh");
  return { dir, key: join(dir, "id_ed25519"), pub: join(dir, "id_ed25519.pub"), knownHosts: join(dir, "known_hosts") };
}

export interface SshTarget { host: string; port: number }

/** "192.168.1.10", "prox1.lan:2222", "[fd00::5]:22". Anything else (a user name, options, spaces) is refused. */
export function parseSshTarget(text: string): SshTarget {
  const s = String(text ?? "").trim();
  const v6 = /^\[([0-9a-fA-F:]+)\](?::(\d{1,5}))?$/.exec(s);
  const m = v6 ?? /^([A-Za-z0-9](?:[A-Za-z0-9.-]{0,252}))(?::(\d{1,5}))?$/.exec(s);
  if (!m) throw new Error(`"${s}" is not a host name or IP address (optionally with :port)`);
  const port = m[2] ? Number(m[2]) : 22;
  if (port < 1 || port > 65535) throw new Error(`Port ${port} is out of range`);
  return { host: m[1], port };
}

const run = (cmd: string, args: string[], timeoutMs = 20_000) =>
  new Promise<{ code: number | null; stdout: string; stderr: string }>((res, rej) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", (e) => { clearTimeout(t); rej(e); });
    p.on("close", (code) => { clearTimeout(t); res({ code, stdout, stderr }); });
  });

let making: Promise<string> | null = null;
/** Lumina's public key, made on first use (ed25519, no passphrase, readable only by Lumina). */
export function ensureSshKey(): Promise<string> {
  const f = sshFiles();
  if (existsSync(f.key) && existsSync(f.pub)) return Promise.resolve(readFileSync(f.pub, "utf8").trim());
  making ??= (async () => {
    try {
      mkdirSync(f.dir, { recursive: true, mode: 0o700 });
      const r = await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", `lumina@${hostname()}`, "-f", f.key]).catch((e: NodeJS.ErrnoException) => {
        throw new Error(e.code === "ENOENT" ? "ssh-keygen is not installed on the Lumina machine (apt install openssh-client)" : e.message);
      });
      if (r.code !== 0) throw new Error(`Could not make Lumina's SSH key: ${r.stderr.trim() || `exit ${r.code}`}`);
      return readFileSync(f.pub, "utf8").trim();
    } finally {
      making = null;
    }
  })();
  return making;
}

/** The address this machine would use to reach `host`, which is what the server sees (unless NAT is in between). */
export async function sourceAddressFor(host: string): Promise<string | null> {
  try {
    const ip = isIP(host) ? host : (await lookup(host)).address;
    return await new Promise<string | null>((res) => {
      const s = createSocket(isIP(ip) === 6 ? "udp6" : "udp4");
      s.on("error", () => { s.close(); res(null); });
      s.connect(22, ip, () => { const a = s.address().address; s.close(); res(a || null); });
    });
  } catch {
    return null;
  }
}

/** ssh's terse errors in words that say what to do. */
export function explainSshError(stderr: string, code: number | null, t: SshTarget): string {
  const e = stderr.trim();
  const where = `${t.host}${t.port === 22 ? "" : `:${t.port}`}`;
  if (/Permission denied/i.test(e)) return `${where} does not accept Lumina's key yet. Open this device's settings, use "Show the server setup" and paste it on the server as root.`;
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(e)) return `${where} now presents a different SSH identity than when Lumina first connected. If the server was reinstalled, use "Forget the server's SSH identity" on this device; otherwise find out why first.`;
  if (/Connection refused/i.test(e)) return `Nothing answers SSH on ${where} (connection refused).`;
  if (/timed out|No route to host|Network is unreachable/i.test(e)) return `Could not reach ${where} over SSH.`;
  if (/Could not resolve hostname|Name or service not known/i.test(e)) return `The name ${t.host} could not be resolved.`;
  if (/not found|No such file/i.test(e) && /lumina-smart/.test(e)) return `lumina-smart is not installed on ${where}. Paste the server setup again.`;
  return e.split("\n").filter(Boolean).pop() ?? `ssh stopped with exit ${code}`;
}

/** Runs lumina-smart on the server and returns its drives. Throws an Error whose message is meant for people. */
export async function readSmartOverSsh(target: SshTarget, opts: { timeoutMs?: number; maxBytes?: number } = {}): Promise<SmartReport> {
  const f = sshFiles();
  if (!existsSync(f.key)) throw new Error(`Lumina has no SSH key yet. Open this device's settings and use "Show the server setup".`);
  const maxBytes = opts.maxBytes ?? 8 * 1024 * 1024;
  const args = [
    "-F", "none", "-i", f.key, "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "PasswordAuthentication=no",
    "-o", "StrictHostKeyChecking=accept-new", "-o", `UserKnownHostsFile=${f.knownHosts}`, "-o", "GlobalKnownHostsFile=/dev/null",
    "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=2", "-o", "LogLevel=ERROR",
    "-p", String(target.port), "-l", "root", "--", target.host, "lumina-smart",
  ];
  const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((res, rej) => {
    const p = spawn("ssh", args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let size = 0, stderr = "", tooBig = false;
    const t = setTimeout(() => p.kill("SIGKILL"), opts.timeoutMs ?? 120_000);
    p.stdout.on("data", (d: Buffer) => { size += d.length; if (size > maxBytes) { tooBig = true; p.kill("SIGKILL"); } else chunks.push(d); });
    p.stderr.on("data", (d) => { if (stderr.length < 8000) stderr += d; });
    p.on("error", (e: NodeJS.ErrnoException) => { clearTimeout(t); rej(new Error(e.code === "ENOENT" ? "ssh is not installed on the Lumina machine (apt install openssh-client)" : e.message)); });
    p.on("close", (code, signal) => {
      clearTimeout(t);
      if (tooBig) rej(new Error("The server's drive report was larger than 8 MB; stopped reading it"));
      else if (signal === "SIGKILL") rej(new Error(`The server took too long to report its drives`));
      else res({ code, stdout: Buffer.concat(chunks).toString("utf8"), stderr });
    });
  });
  if (out.code !== 0 && !out.stdout.trim()) throw new Error(explainSshError(out.stderr, out.code, target));
  return parseSmartReport(out.stdout);
}

/** After a server was reinstalled: drop the identity Lumina remembered for it, so the next contact remembers the new one. */
export async function forgetSshHost(target: SshTarget): Promise<boolean> {
  const f = sshFiles();
  if (!existsSync(f.knownHosts)) return false;
  const name = target.port === 22 ? target.host : `[${target.host}]:${target.port}`;
  const r = await run("ssh-keygen", ["-R", name, "-f", f.knownHosts]);
  return r.code === 0 && /updated|removed/i.test(r.stdout + r.stderr);
}
