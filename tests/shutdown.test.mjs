// A restart must be quick: with a dashboard open (a live connection and a kept-alive request), Lumina stops within a few
// seconds of being asked, instead of waiting for the service manager to kill it after 90.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";

const req = createRequire(ROOT + "/packages/ui/");
const { io: ioClient } = req("socket.io-client");

let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(200); } return false; };

const PORT = 3982;
const dir = mkdtempSync(join(tmpdir(), "lumina-shutdown-"));
const child = spawn("node", [ROOT + "/packages/core/dist/index.js"], { env: { ...process.env, PORT: String(PORT), LUMINA_DATA: dir, LUMINA_TLS: "off", LOG_LEVEL: "error" }, stdio: "ignore" });
const exited = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal, at: Date.now() })));
const base = `http://127.0.0.1:${PORT}`;
check("the server starts", await until(async () => { try { return (await fetch(`${base}/health`)).ok; } catch { return false; } }, 20000));

// an open dashboard: a live socket and an idle kept-alive HTTP connection
const sock = ioClient(base, { transports: ["websocket"], reconnection: false });
check("a live connection is open", await until(() => sock.connected, 10000));
const agent = new http.Agent({ keepAlive: true });
await new Promise((r) => http.get(`${base}/health`, { agent }, (res) => { res.resume(); res.on("end", r); }));
// a long-polling socket too, which holds a request open
const poll = ioClient(base, { transports: ["polling"], reconnection: false });
await until(() => poll.connected, 10000);

const t0 = Date.now();
child.kill("SIGTERM");
const res = await Promise.race([exited, sleep(15000).then(() => null)]);
check("it stops within 5 seconds of SIGTERM with a dashboard open", res !== null && res.at - t0 < 5000, res ? `${res.at - t0} ms, code ${res.code}` : "still running after 15 s");
check("and exits cleanly (code 0)", res?.code === 0, JSON.stringify(res));

sock.close(); poll.close(); agent.destroy();
if (!res) child.kill("SIGKILL");
process.exit(ok ? 0 : 1);
