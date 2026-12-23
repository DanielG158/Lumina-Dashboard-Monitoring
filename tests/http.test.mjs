// The one place all device requests go through: kept-open connections that were closed meanwhile, and errors that say something.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import net from "node:net";
const { httpRequestRaw, httpText } = await import(ROOT + "/packages/sdk/dist/index.js");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };

// A server that answers the first request on a connection, promises to keep it open, and hangs up on the second one.
const seen = [];
let conns = 0;
const srv = net.createServer((sock) => {
  conns++;
  let n = 0;
  sock.on("error", () => {});
  sock.on("data", (d) => {
    const line = d.toString().split("\r\n")[0];
    if (!/^(GET|POST)/.test(line)) return;
    if (++n > 1) { seen.push(`dropped ${line}`); sock.destroy(); return; }
    seen.push(line);
    sock.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nok");
  });
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${srv.address().port}`;
const tick = () => new Promise((r) => setTimeout(r, 30));

await httpText(`${base}/one`); await tick();
const two = await httpText(`${base}/two`).catch((e) => e.message);
check("a poll on a connection that was closed meanwhile is asked again on a new one", two === "ok" && conns === 2 && seen.join() === "GET /one HTTP/1.1,dropped GET /two HTTP/1.1,GET /two HTTP/1.1", seen.join());
await tick(); seen.length = 0;
const act = await httpRequestRaw(`${base}/start`, { method: "POST", body: {} }).then(() => "sent", (e) => e.code);
check("an action is never sent twice by itself", act === "ECONNRESET" && seen.length === 1, `${act} ${seen.join()}`);
await tick(); seen.length = 0;
await httpText(`${base}/x`); await tick();
const msg = await httpRequestRaw(`${base}/msg`, { method: "POST", body: { a: 1 }, repeatable: true }).then((r) => r.body, (e) => e.code);
check("a message is, because twice is better than never", msg === "ok" && seen.filter((s) => s.startsWith("POST")).length === 1, `${msg} ${seen.join()}`);
srv.close(); srv.closeAllConnections?.();

// Node gives an error without any text when a name has several addresses and none of them works
const err = await httpText("http://localhost:1/", { timeoutMs: 3000 }).catch((e) => e);
check("no address works: the error still says why", /ECONNREFUSED/.test(err.message) && err.code === "ECONNREFUSED", JSON.stringify({ message: err.message, code: err.code }));
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
