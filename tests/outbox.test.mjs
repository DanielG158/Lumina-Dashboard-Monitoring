// When the internet (or a mail server) is down, messages wait and go out later: one as it was, several as one summary of how things stand.
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import { mkdtempSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.LUMINA_RETRY_SECONDS = "1";
const { openDb } = await import(ROOT + "/packages/core/dist/db.js");
const { createNotifier, worthRetrying } = await import(ROOT + "/packages/core/dist/notifier.js");
const { renderEmail } = await import(ROOT + "/packages/core/dist/email.js");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const file = join(mkdtempSync(join(tmpdir(), "lumina-outbox-")), "t.db");
let store = openDb(file);
const got = [];
let status = 200;
const srv = http.createServer((q, s) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { if (status === 200) got.push({ path: q.url, ...JSON.parse(b) }); s.statusCode = status; s.end("x"); }); });
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const { port } = srv.address();
const down = () => new Promise((r) => { srv.close(r); srv.closeAllConnections(); });
const up = () => new Promise((r) => srv.listen(port, "127.0.0.1", r));

let active = [], quiet = false;
const deps = { active: () => active, blocks: (s) => quiet && s !== "critical", timezone: () => "Asia/Jakarta" };
let notifier = createNotifier(store, { warn() {} }, deps);
const chan = (name, minSeverity = "info", route = "normal") => store.channels.create({ name, type: "webhook", config: { url: `http://127.0.0.1:${port}/${name}` }, enabled: true, minSeverity, route });
const all = chan("all"), crit = chan("crit", "critical");
const alert = (key, severity = "warning", title = `Problem ${key}`) => ({ id: 1, instanceId: "PVE", key, severity, title, detail: null, since: Date.now() / 1000 });
const news = (a, resolved = false) => ({ kind: resolved ? "resolved" : "new", severity: a.severity, resolved, instanceId: "PVE", title: a.title, lines: [], items: [{ key: a.key, severity: a.severity, title: a.title, detail: null, instanceId: "PVE" }] });
const row = (id) => store.channels.get(id);
/** makes the next try due, as if the wait were over */
const later = async () => { await sleep(1050); await notifier.flush(); };

const A = alert("a"), B = alert("b", "critical"), C = alert("c");
await notifier.send(news(A));
check("(a message goes out at once while all is well)", got.length === 1 && store.outbox.targets().length === 0);

// ---- one message during an outage ----------------------------------------------------------------------------------
await down(); got.length = 0;
active = [A];
await notifier.send(news(A));
check("the connection is down: the message waits, and the channel shows why", store.outbox.waiting(`channel:${all}`) === 1 && /ECONNREFUSED/.test(row(all).lastError), row(all).lastError);
check("a channel that did not want this one has nothing waiting", store.outbox.waiting(`channel:${crit}`) === 0);
await up();
await notifier.flush();
check("it is not tried again right away", got.length === 0);
await later();
check("it goes out when the connection is back, as it was", got.length === 1 && got[0].title === "Problem a" && got[0].kind === "new" && store.outbox.targets().length === 0, JSON.stringify(got));
check("and the channel is fine again", row(all).lastError === null);

// ---- several: one summary of how things stand ----------------------------------------------------------------------
await down(); got.length = 0;
await notifier.send(news(A)); await notifier.send(news(B)); await notifier.send(news(C)); await notifier.send(news(A, true));
active = [B]; // c went away as well, a while ago, and nobody has heard of it
check("four messages wait for one channel, one for the other", store.outbox.waiting(`channel:${all}`) === 4 && store.outbox.waiting(`channel:${crit}`) === 1);
// a restart in the middle
store.close?.(); store = openDb(file); notifier = createNotifier(store, { warn() {} }, deps);
await up();
await notifier.flush();
const sum = got.filter((g) => g.path === "/all"), one = got.filter((g) => g.path === "/crit");
check("after a restart nothing is lost, and four messages become one", sum.length === 1 && sum[0].kind === "digest" && sum[0].title === "While messages could not be sent: 1 still not fixed, 2 fixed", JSON.stringify(sum.map((s) => s.title)));
check("...that says what is still broken and what came and went", /Still not fixed:/.test(sum[0].lines.join("\n")) && sum[0].lines.some((l) => /CRITICAL\] Problem b/.test(l)) && sum[0].lines.includes("- Problem a (PVE)") && sum[0].lines.includes("- Problem c (PVE)"), sum[0].lines.join(" | "));
check("the channel with one message gets that one as it was", one.length === 1 && one[0].title === "Problem b");

// ---- a new message while others wait -------------------------------------------------------------------------------
await down(); got.length = 0; active = [A];
await notifier.send(news(A));
await up();
active = [A, C];
await notifier.send(news(C));
check("something new is tried at once and takes the waiting one along", got.length === 1 && got[0].kind === "digest" && /2 still not fixed, 0 fixed/.test(got[0].title) && store.outbox.targets().length === 0, JSON.stringify(got.map((g) => g.title)));

// ---- quiet hours ---------------------------------------------------------------------------------------------------
await down(); got.length = 0; active = [A];
await notifier.send(news(A));
await up(); quiet = true;
await later();
check("the connection comes back in the middle of the night: a warning still waits", got.length === 0 && store.outbox.waiting(`channel:${all}`) === 1);
quiet = false;
await notifier.flush();
check("...until the quiet hours are over", got.length === 1);

// ---- refused, not unreachable --------------------------------------------------------------------------------------
got.length = 0; status = 404; active = [A];
await notifier.send(news(A));
check("a deleted webhook: the message is kept, and the place counts as broken at once", store.outbox.waiting(`channel:${all}`) === 1 && /HTTP 404/.test(row(all).lastError) && notifier.broken().map((x) => `${x.name} ${x.refused}`).join() === "all true", JSON.stringify(notifier.broken()));
status = 200;
await later();
check("it is not hammered with the same message", got.length === 0);
store.close?.(); store = openDb(file); notifier = createNotifier(store, { warn() {} }, deps);
check("a restart does not make it look fine", notifier.broken().length === 1);
notifier.works(`channel:${all}`); await notifier.flush();
check("mended: what waited goes out, and it is no longer broken", got.length === 1 && got[0].title === "Problem a" && notifier.broken().length === 0 && store.outbox.targets().length === 0, JSON.stringify(got.map((g) => g.title)));
status = 502; got.length = 0;
await notifier.send(news(A));
check("a server that is having trouble is tried again, and is not called broken for a moment of it", store.outbox.waiting(`channel:${all}`) === 1 && notifier.broken().length === 0);
status = 400;
await later();
check("a message that is refused for what is in it does not block the ones after it", store.outbox.targets().length === 0);
const once = notifier.broken().length;
await notifier.send(news(A));
check("one such message may be at fault, two in a row and it is the place", once === 0 && notifier.broken()[0]?.refused === true, JSON.stringify(notifier.broken()));
status = 200;
await notifier.send(news(A)); // it works again
got.length = 0;

// ---- escalations and removed channels ------------------------------------------------------------------------------
const boss = chan("boss", "info", "escalation");
await down(); got.length = 0; active = [B];
const esc = { ...news(B), kind: "escalation", title: "Not acknowledged after 15 min: Problem b" };
await notifier.escalate(esc);
check("an escalation waits too", store.outbox.waiting(`channel:${boss}`) === 1);
active = [];
await up(); await later();
check("...but is dropped when the problem is fixed by then", got.length === 0 && store.outbox.targets().length === 0);
await down(); await notifier.send(news(A)); store.channels.delete(all); await up(); await later();
check("nothing is kept for a channel that was removed", got.length === 0 && store.outbox.targets().length === 0);

// ---- which failures are temporary ----------------------------------------------------------------------------------
const e = (o) => Object.assign(new Error(o.message ?? "x"), o);
check("mail: try again after a 4xx or no answer, not after a refused password", worthRetrying(e({ responseCode: 421 })) && worthRetrying(e({ code: "ETIMEDOUT" })) && worthRetrying(e({ code: "EDNS" })) && !worthRetrying(e({ responseCode: 535, code: "EAUTH" })) && !worthRetrying(e({ code: "EAUTH" })));
const mail = renderEmail({ kind: "digest", severity: "warning", resolved: false, instanceId: "lumina", title: "x", lines: [], late: "Messages could not be sent from 14:05 on.", items: [{ ...news(A).items[0], fixed: true }, news(C).items[0]] });
check("the mail says it is about an outage, not about quiet hours", mail.subject === "[Lumina] While mail could not be sent: 1 still not fixed, 1 fixed" && /from 14:05 on/.test(mail.text) && /from 14:05 on/.test(mail.html) && !/quiet/i.test(mail.text), mail.subject);

await down();
console.log(ok ? "\nALL PASSED" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
