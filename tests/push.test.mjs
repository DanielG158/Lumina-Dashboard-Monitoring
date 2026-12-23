// Notifications straight to a phone or browser: encrypted for that one browser, signed by this Lumina, only to real push services, and
// a phone that has signed off is forgotten.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import { spawn } from "node:child_process";
import { createDecipheriv, createECDH, createHash, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakePve } from "./helpers/pve-fake.mjs";
const P = await import(ROOT + "/packages/core/dist/push.js");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(200); } return false; };
const un64 = (s) => Buffer.from(s, "base64url");
const hkdf = (secret, salt, info, len) => Buffer.from(hkdfSync("sha256", secret, salt, info, len));

// ---- the encryption, against the example in the standard (RFC 8291, section 5) ----------------------------------------
{
  const to = { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };
  const got = P.encryptPush(to, Buffer.from("When I grow up, I want to be a watermelon"), { salt: un64("DGv6ra1nlYgDCS1FRnbzlw"), privateKey: un64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw") });
  check("a message is encrypted exactly like the example in RFC 8291", got.toString("base64url") === "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN", got.toString("base64url"));
}

/** a browser that signed up: its keys, and how it reads a message */
function browser() {
  const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") },
    read(body) {
      const salt = body.subarray(0, 16), idlen = body[20], theirs = body.subarray(21, 21 + idlen), data = body.subarray(21 + idlen);
      const ikm = hkdf(ecdh.computeSecret(theirs), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), theirs]), 32);
      const key = hkdf(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16), nonce = hkdf(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
      const d = createDecipheriv("aes-128-gcm", key, nonce); d.setAuthTag(data.subarray(data.length - 16));
      const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
      if (plain[plain.length - 1] !== 2) throw new Error("not the last record");
      return JSON.parse(plain.subarray(0, plain.length - 1).toString("utf8"));
    },
  };
}

// ---- where messages may go -----------------------------------------------------------------------------------------
for (const [url, want] of [
  ["https://fcm.googleapis.com/fcm/send/abc", true], ["https://updates.push.services.mozilla.com/wpush/v2/x", true], ["https://web.push.apple.com/Qx", true], ["https://wns2-par02p.notify.windows.com/w/?token=x", true],
  ["http://fcm.googleapis.com/fcm/send/abc", false], ["https://192.168.1.1/admin", false], ["https://fcm.googleapis.com.evil.example/x", false], ["https://evil.example/fcm.googleapis.com", false], ["https://fcm.googleapis.com:8443/x", false], ["https://user@fcm.googleapis.com/x", false], ["file:///etc/passwd", false],
]) check(`${want ? "a push service" : "refused"}: ${url}`, P.allowedEndpoint(url) === want);

// ---- the text on the lock screen -----------------------------------------------------------------------------------
{
  const item = { key: "storage-full:x", severity: "critical", title: "Storage x is full", detail: "97% used", instanceId: "Rack" };
  const up = P.pushMessage({ kind: "new", severity: "critical", resolved: false, instanceId: "Rack", title: item.title, lines: ["97% used"], items: [item] });
  const down = P.pushMessage({ kind: "resolved", severity: "critical", resolved: true, instanceId: "Rack", title: item.title, lines: [], items: [item] });
  check("a problem: how bad, what, where", up.title === "Critical: Storage x is full" && up.body === "Rack. 97% used" && up.key === item.key && up.instanceId === "Rack", JSON.stringify(up));
  check("its 'fixed' message takes its place, and cannot be acknowledged", down.title === "Fixed: Storage x is full" && down.tag === up.tag && down.key === undefined, JSON.stringify(down));
  const huge = P.pushMessage({ kind: "new", severity: "warning", resolved: false, instanceId: "Rack", title: "ü".repeat(900), lines: Array(200).fill("a long line with 漢字 in it"), items: [] });
  check("a very long message still fits what push services take (4096 bytes)", P.encryptPush(browser().keys, Buffer.from(JSON.stringify(huge))).length <= 4096, String(Buffer.byteLength(JSON.stringify(huge))));
}

// ---- through the server -------------------------------------------------------------------------------------------
const got = [];
let answer = 201;
const service = http.createServer((q, s) => { const c = []; q.on("data", (x) => c.push(x)); q.on("end", () => { got.push({ path: q.url, headers: q.headers, body: Buffer.concat(c) }); s.statusCode = answer; s.end(); }); });
await new Promise((r) => service.listen(0, "127.0.0.1", r));
const svc = `127.0.0.1:${service.address().port}`;
const pve = await fakePve({ guests: [{ vmid: 101, name: "web", status: "running" }], storages: [{ type: "storage", id: "storage/pve/vault", storage: "vault", node: "pve", plugintype: "dir", content: "images", status: "available", disk: 40e9, maxdisk: 100e9, shared: 0 }] });
const PORT = 3970, PW = "correct horse battery";
const dir = mkdtempSync(join(tmpdir(), "lumina-push-"));
const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: dir, LUMINA_TLS: "off", LOG_LEVEL: "silent", LUMINA_STARTUP_GRACE_SECONDS: "0", LUMINA_RETRY_SECONDS: "1", LUMINA_PUSH_HOSTS: svc }, stdio: ["ignore", "ignore", "inherit"] });
process.on("exit", () => child.kill()); // also when a check throws
const base = `http://127.0.0.1:${PORT}`;
const jar = () => ({ cookie: "" });
const api = async (j, method, path, body) => {
  const res = await fetch(base + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(j.cookie ? { cookie: j.cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get("set-cookie"); if (sc && !sc.startsWith("lumina_session=;")) j.cookie = sc.split(";")[0];
  let d = null; try { d = await res.json(); } catch { /* empty */ } return { status: res.status, data: d };
};
try {
  await until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } });
  const boss = jar(), op = jar();
  await api(boss, "POST", "/api/auth/setup", { username: "boss", password: PW, setupCode: readFileSync(join(dir, "setup-code"), "utf8").trim() });
  await api(boss, "POST", "/api/users", { username: "helper", password: PW, role: "operator" });
  await api(op, "POST", "/api/auth/login", { username: "helper", password: PW });
  await api(boss, "PUT", "/api/settings", { sessionIdleMinutes: 480, alertConfirmPolls: 1, metricsRetentionDays: 14, publicView: true });

  check("visitors have nothing to do with it", (await api(jar(), "GET", "/api/push")).status === 401 && (await api(jar(), "POST", "/api/push", {})).status === 401);
  const key = (await api(boss, "GET", "/api/push")).data.publicKey;
  check("there is one signing key, and it stays the same", un64(key).length === 65 && (await api(op, "GET", "/api/push")).data.publicKey === key);
  const phone = browser(), laptop = browser();
  const sub = (b, path) => ({ endpoint: `http://${svc}/${path}`, keys: b.keys });
  check("an address that is not a push service is refused", (await api(boss, "POST", "/api/push", { name: "x", subscription: { endpoint: "http://127.0.0.1:1/x", keys: phone.keys } })).status === 400);
  const a = await api(boss, "POST", "/api/push", { name: "Phone", subscription: sub(phone, "phone") });
  const b = await api(op, "POST", "/api/push", { name: "Laptop", minSeverity: "critical", subscription: sub(laptop, "laptop") });
  check("two devices sign up", a.status === 201 && b.status === 201, JSON.stringify([a.data, b.data]));
  await api(boss, "POST", "/api/push", { name: "Phone", subscription: sub(phone, "phone") });
  const mine = (await api(op, "GET", "/api/push")).data.devices, all = (await api(boss, "GET", "/api/push")).data.devices;
  check("signing up twice makes no second entry; an admin sees everyone's, an operator only their own", all.length === 2 && mine.length === 1 && mine[0].name === "Laptop", JSON.stringify(all.map((d) => d.name)));
  check("the address of a device is never handed out, only its hash", !JSON.stringify(all).includes(svc) && all[0].hash === createHash("sha256").update(sub(phone, "phone").endpoint).digest("hex"));
  check("an operator cannot touch another person's device", (await api(op, "DELETE", `/api/push/${all[0].id}`)).status === 404 && (await api(op, "PUT", `/api/push/${all[0].id}`, { minSeverity: "info" })).status === 404);
  const files = ["lumina.db", "lumina.db-wal"].map((f) => { try { return readFileSync(join(dir, f)).toString("latin1"); } catch { return ""; } }).join("");
  check("in the database the addresses and the signing key are encrypted", files.length > 1000 && !files.includes(`${svc}/phone`) && !files.includes("BEGIN PRIVATE KEY"));

  let t = await api(boss, "POST", `/api/push/${all[0].id}/test`);
  check("a test message arrives and can be read by that browser only", t.data.ok && phone.read(got[0].body).title === "Lumina can reach this device" && (() => { try { laptop.read(got[0].body); return false; } catch { return true; } })(), JSON.stringify(t.data));
  {
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(got[0].headers.authorization);
    const [h, p, s] = jwt.split("."), claims = JSON.parse(un64(p));
    const raw = un64(k), pub = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, format: "jwk" });
    check("it is signed by this Lumina, for this push service, for less than a day", k === key && verify("sha256", Buffer.from(`${h}.${p}`), { key: pub, dsaEncoding: "ieee-p1363" }, un64(s)) && claims.aud === `http://${svc}` && claims.exp - Date.now() / 1000 < 86_400 && claims.exp * 1000 > Date.now(), JSON.stringify(claims));
    check("...and names the project as contact, not a person", /^https:\/\/github\.com\//.test(claims.sub) && !claims.sub.includes("@"), claims.sub);
    check("with the headers push services ask for", got[0].headers["content-encoding"] === "aes128gcm" && Number(got[0].headers.ttl) > 0 && ["high", "normal"].includes(got[0].headers.urgency) && /^[\w-]{1,32}$/.test(got[0].headers.topic), JSON.stringify(got[0].headers));
  }

  // a real alert
  got.length = 0;
  await api(boss, "POST", "/api/instances", { moduleId: "proxmox", instanceId: "Rack", config: pve.config(), pollIntervalSec: 5 });
  await until(async () => (await api(boss, "GET", "/api/instances")).data[0]?.data?.storage?.length === 1);
  pve.state.storages[0].disk = 92e9;
  await until(() => got.some((g) => g.path === "/phone" && /nearly full/.test(phone.read(g.body).title)));
  const warn = got.filter((g) => g.path === "/phone").map((g) => phone.read(g.body)).find((m) => /nearly full/.test(m.title));
  check("a warning reaches the phone", !!warn && warn.severity === "warning" && warn.key === "storage-full:storage/pve/vault" && warn.instanceId === "Rack", JSON.stringify(warn));
  check("...with the number of open problems for the app's icon", Number.isInteger(warn?.open) && warn.open >= 1, String(warn?.open));
  check("...and not the laptop, which asked for critical ones only", !got.some((g) => g.path === "/laptop"));
  pve.state.storages[0].disk = 98e9;
  await until(() => got.some((g) => g.path === "/laptop"), 25000);
  check("when it gets critical the laptop hears about it too", got.some((g) => g.path === "/laptop" && /^Critical: /.test(laptop.read(g.body).title)), got.map((g) => g.path).join());
  got.length = 0;
  pve.state.storages[0].disk = 30e9;
  await until(() => got.some((g) => g.path === "/phone" && phone.read(g.body).resolved), 25000);
  const fixed = got.filter((g) => g.path === "/phone").map((g) => phone.read(g.body)).find((m) => m.resolved);
  check("'fixed' takes the place of the problem on the lock screen", fixed?.tag === warn?.tag && /^Fixed: /.test(fixed.title), JSON.stringify(fixed));

  // the push service is down, then back
  got.length = 0; answer = 503;
  pve.state.storages[0].disk = 93e9;
  await until(async () => (await api(boss, "GET", "/api/push")).data.devices[0].waiting === 1);
  let d = (await api(boss, "GET", "/api/push")).data.devices[0];
  check("a push service that does not work now: the message waits, and the reason is shown", d.waiting === 1 && /503/.test(d.lastError), JSON.stringify(d));
  got.length = 0; answer = 201;
  await until(async () => (await api(boss, "GET", "/api/push")).data.devices[0].waiting === 0, 30000);
  d = (await api(boss, "GET", "/api/push")).data.devices[0];
  check("...and goes out when it works again", got.length >= 1 && /nearly full/.test(phone.read(got[got.length - 1].body).title) && d.lastError === null, JSON.stringify(d));

  // the browser has signed off
  answer = 410;
  t = await api(boss, "POST", `/api/push/${all[0].id}/test`);
  check("a browser that has signed off is forgotten", t.data.ok === false && (await api(boss, "GET", "/api/push")).data.devices.length === 1, JSON.stringify(t.data));
  answer = 201;
  const users = (await api(boss, "GET", "/api/users")).data;
  await api(boss, "DELETE", `/api/users/${users.find((u) => u.username === "helper").id}`);
  check("removing an account removes its devices", (await api(boss, "GET", "/api/push")).data.devices.length === 0);
} finally {
  child.kill("SIGTERM"); await new Promise((x) => child.on("exit", x));
  pve.close(); service.close(); service.closeAllConnections?.();
}
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
