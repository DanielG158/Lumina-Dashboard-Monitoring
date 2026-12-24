import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Store, UserRow } from "./db.js";
import { hashPassword, randomToken, sha256, verifyPassword } from "./crypto.js";
import { matchStep, newRecoveryCode, newSecret, normalizeRecovery, otpauthUri } from "./totp.js";

export type Role = UserRow["role"];
export interface AuthUser {
  id: number;
  username: string;
  role: Role;
}

declare module "fastify" {
  interface FastifyRequest {
    user?: AuthUser;
    sessionHash?: string;
  }
}

export const SESSION_COOKIE = "lumina_session";
const ABSOLUTE_MAX_S = 7 * 86400;
const RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };
export const PUBLIC_PATHS = new Set(["/api/auth/status", "/api/auth/login", "/api/auth/setup", "/api/auth/restore", "/api/auth/skip-setup", "/api/alerts/ack-code"]);

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const raw = part.slice(i + 1).trim();
    // A cookie that is not valid percent-encoding is kept as it is: decoding must never throw on what a client sends.
    try { out[part.slice(0, i).trim()] = decodeURIComponent(raw); } catch { out[part.slice(0, i).trim()] = raw; }
  }
  return out;
}

export function clientIp(req: FastifyRequest): string {
  if (process.env.LUMINA_TRUST_PROXY === "1") {
    const fwd = (req.headers["cf-connecting-ip"] ?? req.headers["x-forwarded-for"]) as string | undefined;
    if (fwd) return fwd.split(",")[0].trim();
  }
  return req.ip;
}

/** The proxy's word is taken only when the operator said there is a proxy in front (LUMINA_TRUST_PROXY=1). */
const secureFlag = (req: FastifyRequest) => (req.protocol === "https" || (process.env.LUMINA_TRUST_PROXY === "1" && req.headers["x-forwarded-proto"] === "https") ? "; Secure" : "");
export const sessionCookie = (req: FastifyRequest, token: string, maxAge: number) => `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secureFlag(req)}`;

/**
 * Who is guessing a password. Behind a tunnel or a proxy everybody arrives from the same address, so a stranger's wrong passwords would
 * lock out the owner as well. The address the proxy names is not believed (anyone could write one), but it does keep people apart; all of
 * them together have a limit of their own.
 */
export function guesser(req: FastifyRequest): { one: string; all: string | null } {
  const fwd = (req.headers["cf-connecting-ip"] ?? req.headers["x-forwarded-for"]) as string | undefined;
  if (process.env.LUMINA_TRUST_PROXY === "1" || !fwd) return { one: clientIp(req), all: null };
  return { one: `${req.ip} via ${String(fwd).split(",")[0].trim().slice(0, 60)}`, all: req.ip };
}

/** Anonymous visitors are read-only viewers; only operator and admin accounts exist. */
export const requireRole = (min: "operator" | "admin") => async (req: FastifyRequest, reply: FastifyReply) => {
  if (!req.user) return reply.code(401).send({ error: "Sign in to do this" });
  if (RANK[req.user.role] < RANK[min]) return reply.code(403).send({ error: `This needs the ${min} role` });
};

class Throttle {
  private hits = new Map<string, { count: number; first: number; lockedUntil: number }>();
  constructor(private max: number, private windowMs: number, private lockMs: number) {}
  private prune(now: number) {
    if (this.hits.size < 1000) return;
    for (const [k, h] of this.hits) if (h.lockedUntil <= now && now - h.first > this.windowMs) this.hits.delete(k);
  }
  locked(key: string): number {
    const h = this.hits.get(key);
    return h && h.lockedUntil > Date.now() ? Math.ceil((h.lockedUntil - Date.now()) / 1000) : 0;
  }
  fail(key: string) {
    const now = Date.now();
    this.prune(now);
    const h = this.hits.get(key);
    if (!h || now - h.first > this.windowMs) return void this.hits.set(key, { count: 1, first: now, lockedUntil: 0 });
    h.count += 1;
    if (h.count >= this.max) h.lockedUntil = now + this.lockMs;
  }
  reset(key: string) {
    this.hits.delete(key);
  }
}

export function createAuth(store: Store, idleMinutes: () => number) {
  const idleSeconds = () => Math.max(5, idleMinutes()) * 60;
  const nowS = () => Math.floor(Date.now() / 1000);

  return {
    createSession(userId: number, ip: string, ua: string | null) {
      const token = randomToken();
      const expires = nowS() + idleSeconds();
      store.sessions.create(sha256(token), userId, expires, ip, ua);
      return { token, maxAge: idleSeconds() };
    },

    /** `renew`: seconds the cookie should live from now on; set about once a minute while the session is used */
    authenticate(cookieHeader: string | undefined): { user: AuthUser; hash: string; renew?: { token: string; maxAge: number } } | null {
      const token = parseCookies(cookieHeader)[SESSION_COOKIE];
      if (!token) return null;
      const hash = sha256(token);
      const s = store.sessions.get(hash);
      const now = nowS();
      if (!s || s.expiresAt < now || s.createdAt + ABSOLUTE_MAX_S < now) {
        if (s) store.sessions.delete(hash);
        return null;
      }
      const user = { id: s.userId, username: s.username, role: s.role };
      if (now - s.lastSeen <= 60) return { user, hash };
      const until = Math.min(now + idleSeconds(), s.createdAt + ABSOLUTE_MAX_S);
      store.sessions.touch(hash, until);
      return { user, hash, renew: { token, maxAge: Math.max(1, until - now) } };
    },

    /** Is this cookie still a valid session? Unlike authenticate() it does not count as activity, so it cannot keep a session alive. */
    stillValid(cookieHeader: string | undefined): boolean {
      const token = parseCookies(cookieHeader)[SESSION_COOKIE];
      if (!token) return false;
      const s = store.sessions.get(sha256(token));
      const now = nowS();
      return Boolean(s && s.expiresAt >= now && s.createdAt + ABSOLUTE_MAX_S >= now);
    },

    destroy: (hash: string) => store.sessions.delete(hash),
    idleSeconds,
  };
}

export type Auth = ReturnType<typeof createAuth>;

const Username = z.string().trim().min(3).max(32).regex(/^[A-Za-z0-9._-]+$/, "Use letters, numbers, dot, dash or underscore");
const Password = z.string().min(8, "Use at least 8 characters").max(200);
const RoleSchema = z.enum(["admin", "operator"]);

export function registerAuthRoutes(
  app: FastifyInstance,
  store: Store,
  auth: Auth,
  audit: (req: FastifyRequest, action: string, target?: string | null, detail?: string | null, user?: string | null) => void,
  publicView: () => boolean,
  openAccess: () => boolean,
  setupCode: { check: (code: unknown) => boolean; clear: () => void; required: () => boolean },
) {
  // A lock belongs to the device that is guessing, never to the account: otherwise anyone who can reach the login page could
  // keep an admin locked out by typing wrong passwords for their name.
  //  - one device, any names: 10 failures in 15 minutes lock that device for 10 minutes
  //  - one device, one name: 5 failures lock that device for that name
  //  - one name, from many devices at once (a botnet): only after 50 failures is the name itself paused, as a last resort
  const ipThrottle = new Throttle(10, 15 * 60_000, 10 * 60_000);
  const pairThrottle = new Throttle(5, 15 * 60_000, 10 * 60_000);
  const nameThrottle = new Throttle(50, 15 * 60_000, 10 * 60_000);
  //  - everybody who arrives through the same tunnel or proxy, together: 40 failures
  const tunnelThrottle = new Throttle(40, 15 * 60_000, 10 * 60_000);
  // Someone already signed in who keeps getting their password or code wrong on the account pages (password change, two-factor):
  // 5 wrong tries lock those checks for that account for 10 minutes. Sign-in itself is not affected.
  const ownThrottle = new Throttle(5, 15 * 60_000, 10 * 60_000);
  const locked = (reply: FastifyReply, userId: number) => {
    const w = ownThrottle.locked(String(userId));
    if (w > 0) void reply.code(429).send({ error: `Too many wrong tries. Try again in ${Math.ceil(w / 60)} minute(s).` });
    return w > 0;
  };
  const verdict = (userId: number, good: boolean) => { if (good) ownThrottle.reset(String(userId)); else ownThrottle.fail(String(userId)); return good; };

  const setCookie = (req: FastifyRequest, reply: FastifyReply, token: string, maxAge: number) => reply.header("set-cookie", sessionCookie(req, token, maxAge));
  const publicUser = (u: { id: number; username: string; role: Role }) => ({ id: u.id, username: u.username, role: u.role });

  async function startSession(req: FastifyRequest, reply: FastifyReply, user: UserRow) {
    const { token, maxAge } = auth.createSession(user.id, clientIp(req), (req.headers["user-agent"] as string | undefined) ?? null);
    setCookie(req, reply, token, maxAge);
    store.users.touchLogin(user.id);
    return publicUser(user);
  }

  const hashRecovery = (code: string) => sha256(`recovery:${normalizeRecovery(code)}`);
  const freshRecovery = () => {
    const codes = Array.from({ length: 10 }, newRecoveryCode);
    return { codes, hashes: codes.map(hashRecovery) };
  };
  /** An authenticator code (each time step works once) or an unused recovery code (works once, then it is gone). */
  async function checkSecondStep(userId: number, typed: string): Promise<boolean> {
    const t = store.users.totp(userId);
    if (!t) return false;
    const step = matchStep(t.secret, typed);
    if (step !== null) return store.users.useTotpStep(userId, step);
    if (normalizeRecovery(typed).length === 12) {
      const h = hashRecovery(typed);
      if (t.recovery.includes(h)) { store.users.setRecovery(userId, t.recovery.filter((x) => x !== h)); return true; }
    }
    return false;
  }

  app.get("/api/auth/status", async (req) => {
    const session = auth.authenticate(req.headers.cookie);
    return { setupRequired: store.users.count() === 0, setupCodeRequired: setupCode.required(), openAccess: openAccess(), publicView: publicView(), siteName: store.settings.get<string>("siteName", ""), user: session ? publicUser(session.user) : null };
  });

  app.post("/api/auth/setup", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (store.users.count() > 0) return reply.code(409).send({ error: "Setup is already complete" });
    const body = z.object({ username: Username, password: Password, setupCode: z.string().optional() }).parse(req.body);
    if (!setupCode.check(body.setupCode)) return reply.code(403).send({ error: "Wrong setup code" });
    const hash = await hashPassword(body.password);
    // Hashing takes a moment; a second request may have created the first admin meanwhile.
    if (store.users.count() > 0) return reply.code(409).send({ error: "Setup is already complete" });
    const id = store.users.create(body.username, hash, "admin");
    const user = store.users.byId(id)!;
    setupCode.clear();
    audit(req, "setup", body.username, "first admin created", body.username);
    return startSession(req, reply, user);
  });

  app.post("/api/auth/login", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = z.object({ username: z.string().max(64), password: z.string().max(200), code: z.string().max(40).optional() }).parse(req.body);
    const { one: ip, all } = guesser(req);
    const name = body.username.toLowerCase();
    const pair = `${ip}\u0000${name}`;
    const wait = Math.max(ipThrottle.locked(ip), pairThrottle.locked(pair), nameThrottle.locked(name), all ? tunnelThrottle.locked(all) : 0);
    if (wait > 0) {
      audit(req, "login-blocked", body.username, `locked for ${wait}s`, body.username);
      return reply.code(429).send({ error: `Too many failed attempts. Try again in ${Math.ceil(wait / 60)} minute(s).` });
    }
    const user = store.users.byName(body.username);
    const ok = await verifyPassword(body.password, user?.passwordHash ?? null);
    if (!user || !ok) {
      ipThrottle.fail(ip);
      pairThrottle.fail(pair);
      nameThrottle.fail(name);
      if (all) tunnelThrottle.fail(all);
      audit(req, "login-failed", body.username, null, body.username);
      return reply.code(401).send({ error: "Wrong username or password" });
    }
    // Optional second step: only for accounts that switched it on. A correct password alone then gets no session.
    if (user.twoFactor) {
      const typed = (body.code ?? "").trim();
      if (!typed) return reply.code(401).send({ error: "Enter the 6-digit code from your authenticator app", needsCode: true });
      if (!(await checkSecondStep(user.id, typed))) {
        ipThrottle.fail(ip);
        pairThrottle.fail(pair);
        nameThrottle.fail(name);
        audit(req, "login-failed", body.username, "wrong second-step code", body.username);
        return reply.code(401).send({ error: "That code is wrong or was already used", needsCode: true });
      }
    }
    ipThrottle.reset(ip);
    pairThrottle.reset(pair);
    audit(req, "login", user.username, user.twoFactor ? "with a second step" : null, user.username);
    return startSession(req, reply, user);
  });

  app.post("/api/auth/logout", async (req, reply) => {
    if (req.sessionHash) auth.destroy(req.sessionHash);
    audit(req, "logout", req.user?.username ?? null);
    reply.header("set-cookie", `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag(req)}`);
    return { ok: true };
  });

  app.post("/api/auth/password", async (req, reply) => {
    const body = z.object({ current: z.string().max(200), next: Password }).parse(req.body);
    const user = store.users.byId(req.user!.id);
    if (!user) return reply.code(400).send({ error: "Open access has no account — create an admin account first" });
    if (locked(reply, user.id)) return;
    if (!verdict(user.id, await verifyPassword(body.current, user.passwordHash))) return reply.code(400).send({ error: "Current password is wrong" });
    store.users.setPassword(user.id, await hashPassword(body.next));
    store.sessions.deleteForUser(user.id);
    const fresh = auth.createSession(user.id, clientIp(req), (req.headers["user-agent"] as string | undefined) ?? null);
    setCookie(req, reply, fresh.token, fresh.maxAge);
    audit(req, "password-changed", user.username);
    return { ok: true };
  });

  // ---- optional two-factor sign-in (never required; each person decides for their own account) ----
  const own = (req: FastifyRequest, reply: FastifyReply) => {
    const u = req.user ? store.users.byId(req.user.id) : null;
    if (!u) void reply.code(req.user ? 400 : 401).send({ error: req.user ? "Open access has no account — create an admin account first" : "Sign in to do this" });
    return u ?? null;
  };
  const sensitive = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };

  app.get("/api/auth/2fa", async (req, reply) => {
    const u = own(req, reply);
    if (!u) return;
    return { enabled: u.twoFactor, recoveryLeft: store.users.totp(u.id)?.recovery.length ?? 0 };
  });

  // Step 1: needs the password; hands out a new secret that does nothing until a first code proves the app has it.
  app.post("/api/auth/2fa/setup", sensitive, async (req, reply) => {
    const u = own(req, reply);
    if (!u) return;
    const body = z.object({ password: z.string().max(200) }).parse(req.body);
    if (u.twoFactor) return reply.code(409).send({ error: "Two-factor sign-in is already on. Turn it off first to set it up again." });
    if (locked(reply, u.id)) return;
    if (!verdict(u.id, await verifyPassword(body.password, u.passwordHash))) return reply.code(400).send({ error: "Password is wrong" });
    const secret = newSecret();
    store.users.setPendingTotp(u.id, secret);
    return { secret, uri: otpauthUri(secret, u.username, store.settings.get<string>("siteName", "") || "Lumina") };
  });

  // Step 2: the first code from the app switches it on and shows the recovery codes once.
  app.post("/api/auth/2fa/enable", sensitive, async (req, reply) => {
    const u = own(req, reply);
    if (!u) return;
    const body = z.object({ code: z.string().max(20) }).parse(req.body);
    const secret = store.users.pendingTotp(u.id);
    if (!secret) return reply.code(400).send({ error: "Start the setup first" });
    if (locked(reply, u.id)) return;
    const step = matchStep(secret, body.code);
    if (!verdict(u.id, step !== null) || step === null) return reply.code(400).send({ error: "That code is not right. Check the clock on your phone and try the next code." });
    const rec = freshRecovery();
    store.users.enableTotp(u.id, secret, rec.hashes, step);
    audit(req, "2fa-enabled", u.username);
    return { ok: true, recoveryCodes: rec.codes };
  });

  const verifyOwn = async (u: UserRow, password: string, code: string) => (await verifyPassword(password, u.passwordHash)) && (await checkSecondStep(u.id, code));

  app.post("/api/auth/2fa/disable", sensitive, async (req, reply) => {
    const u = own(req, reply);
    if (!u) return;
    const body = z.object({ password: z.string().max(200), code: z.string().max(40) }).parse(req.body);
    if (!u.twoFactor) return { ok: true };
    if (locked(reply, u.id)) return;
    if (!verdict(u.id, await verifyOwn(u, body.password, body.code))) return reply.code(400).send({ error: "Password or code is wrong" });
    store.users.disableTotp(u.id);
    audit(req, "2fa-disabled", u.username);
    return { ok: true };
  });

  app.post("/api/auth/2fa/recovery", sensitive, async (req, reply) => {
    const u = own(req, reply);
    if (!u) return;
    const body = z.object({ password: z.string().max(200), code: z.string().max(40) }).parse(req.body);
    if (!u.twoFactor) return reply.code(400).send({ error: "Two-factor sign-in is off" });
    if (locked(reply, u.id)) return;
    if (!verdict(u.id, await verifyOwn(u, body.password, body.code))) return reply.code(400).send({ error: "Password or code is wrong" });
    const rec = freshRecovery();
    store.users.setRecovery(u.id, rec.hashes);
    audit(req, "2fa-recovery-renewed", u.username);
    return { ok: true, recoveryCodes: rec.codes };
  });

  const admin = requireRole("admin");

  app.get("/api/users", { preHandler: admin }, async () =>
    store.users.list().map((u) => ({ id: u.id, username: u.username, role: u.role, createdAt: u.createdAt, lastLogin: u.lastLogin, twoFactor: u.twoFactor })),
  );

  app.post("/api/users", { preHandler: admin }, async (req, reply) => {
    const body = z.object({ username: Username, password: Password, role: RoleSchema }).parse(req.body);
    if (store.users.byName(body.username)) return reply.code(409).send({ error: "That username is taken" });
    store.users.create(body.username, await hashPassword(body.password), body.role);
    setupCode.clear();
    audit(req, "user-created", body.username, `role ${body.role}`);
    return reply.code(201).send({ ok: true });
  });

  app.put("/api/users/:id", { preHandler: admin }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const body = z.object({ role: RoleSchema.optional(), password: Password.optional(), resetTwoFactor: z.literal(true).optional() }).parse(req.body);
    const user = store.users.byId(id);
    if (!user) return reply.code(404).send({ error: "User not found" });
    // For someone who lost their phone and their recovery codes: turns it off for that account and signs it out everywhere.
    if (body.resetTwoFactor) {
      store.users.disableTotp(id);
      store.sessions.deleteForUser(id);
      audit(req, "2fa-reset", user.username);
    }
    if (body.role && body.role !== user.role) {
      if (user.role === "admin" && store.users.countAdmins() <= 1) return reply.code(400).send({ error: "There must be at least one admin" });
      store.users.setRole(id, body.role);
      audit(req, "user-role-changed", user.username, `${user.role} -> ${body.role}`);
    }
    if (body.password) {
      store.users.setPassword(id, await hashPassword(body.password));
      store.sessions.deleteForUser(id);
      audit(req, "user-password-reset", user.username);
    }
    return { ok: true };
  });

  app.delete("/api/users/:id", { preHandler: admin }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const user = store.users.byId(id);
    if (!user) return reply.code(404).send({ error: "User not found" });
    if (id === req.user!.id) return reply.code(400).send({ error: "You can't delete your own account" });
    if (user.role === "admin" && store.users.countAdmins() <= 1) return reply.code(400).send({ error: "There must be at least one admin" });
    store.users.delete(id);
    audit(req, "user-deleted", user.username);
    return { ok: true };
  });
}
