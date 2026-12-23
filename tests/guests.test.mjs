// Guests that are off: since when, whether anybody meant it, and across a restart of Lumina. And a list Proxmox fails to give is not
// "everything is gone".
import { fileURLToPath as __f } from "node:url";
const ROOT = __f(new URL("..", import.meta.url)).replace(/\/$/, "");
import { fakePve } from "./helpers/pve-fake.mjs";
const { trackGuests, stoppedBy } = await import(ROOT + "/packages/modules/proxmox/dist/guests.js");
const pve = (await import(ROOT + "/packages/modules/proxmox/dist/index.js")).default;
const { redactState, forViewer } = await import(ROOT + "/packages/core/dist/redact.js");
let ok = true;
const check = (n, c, x = "") => { if (!c) ok = false; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  -> " + x : ""}`); };
const quiet = { info() {}, warn() {}, error() {} };

// ---- the book --------------------------------------------------------------------------------------------------------
{
  const none = new Set();
  const g = (vmid, status, o = {}) => ({ vmid, status, ...o });
  let r = trackGuests(null, [g(1, "running"), g(2, "stopped"), g(9, "stopped", { template: 1 })], [], none, 1000);
  check("the first look: what is off has been off for longer than Lumina knows; templates are left out", r.changed && r.book[1].off === null && r.book[2].off === 0 && !r.book[9], JSON.stringify(r.book));
  let same = trackGuests(r.book, [g(1, "running"), g(2, "stopped")], [], none, 1010);
  check("nothing changed: nothing to write down", !same.changed);
  r = trackGuests(r.book, [g(1, "stopped"), g(2, "stopped"), g(3, "stopped")], [], none, 2000);
  check("one that ran and went off is noted with the time", r.book[1].off === 2000 && r.book[1].seen === 1, JSON.stringify(r.book[1]));
  check("a new guest that never ran did not stop", r.book[3].off === 2000 && !r.book[3].seen, JSON.stringify(r.book[3]));
  r = trackGuests(r.book, [g(1, "running"), g(2, "running"), g(3, "stopped")], [], none, 3000);
  check("started again", r.book[1].off === null && r.book[2].off === null);
  const byUs = trackGuests(r.book, [g(1, "stopped"), g(2, "running"), g(3, "stopped")], [], new Set([1]), 4000);
  check("stopped from Lumina: known, not a surprise", byUs.book[1].off === 4000 && !byUs.book[1].seen);
  const tasks = [{ type: "qmstop", id: "1", user: "ann@pam", starttime: 3990 }, { type: "qmstart", id: "2", user: "ann@pam", starttime: 3995 }];
  const byAnn = trackGuests(r.book, [g(1, "stopped"), g(2, "stopped"), g(3, "stopped")], tasks, none, 4000);
  check("Proxmox's task list says who stopped it", byAnn.book[1].by === "ann@pam" && byAnn.book[2].seen === 1 && !byAnn.book[2].by, JSON.stringify(byAnn.book));
  const late = trackGuests(trackGuests(r.book, [g(1, "stopped"), g(2, "running")], [], none, 4000).book, [g(1, "stopped"), g(2, "running")], tasks, none, 4010);
  check("also when the task shows up a poll later", late.book[1].by === "ann@pam" && late.changed);
  check("an old stop task does not explain a new stop", stoppedBy([{ type: "qmstop", id: "1", user: "ann@pam", starttime: 100 }], 1, 4000) === null);
  const bk = trackGuests(r.book, [g(1, "stopped", { lock: "backup" }), g(2, "running"), g(3, "stopped")], [], none, 5000);
  check("switched off for its own backup is not a stop", bk.book[1].off === null);
  const away = trackGuests(r.book, [g(1, "unknown"), g(2, "running"), g(3, "stopped")], [], none, 5000);
  check("on a node that does not answer nothing is assumed", away.book[1].off === null && !away.changed);
  check("a deleted guest is forgotten", trackGuests(r.book, [g(2, "running"), g(3, "stopped")], [], none, 6000).book[1] === undefined);
}

// ---- the module, against a fake Proxmox ------------------------------------------------------------------------------
{
  const fake = await fakePve({ guests: [{ vmid: 101, name: "web", status: "running", cpu: 0.5 }, { vmid: 102, name: "db", status: "running" }, { vmid: 103, name: "old", status: "stopped" }], storages: [{ type: "storage", id: "storage/pve/big", storage: "big", node: "pve", plugintype: "dir", content: "images", status: "available", disk: 95, maxdisk: 100, shared: 0 }] });
  const store = new Map(), memory = { get: (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), set: (k, v) => { store.set(k, JSON.stringify(v)); } };
  const start = () => pve.create(pve.configSchema.parse(fake.config()), { instanceId: "P", log: quiet, emit() {}, memory });
  let i = await start();
  const look = async () => { const d = await i.poll(); const a = i.alerts(d); return { d, a, by: Object.fromEntries(a.conditions.map((c) => [c.key, c])), g: (id) => d.guests.find((x) => x.vmid === id) }; };
  let r = await look();
  check("a guest that was off all along raises nothing and is marked as such", !r.by["guest-stopped:103"] && r.g(103).offSince === 0 && r.g(101).offSince === null, JSON.stringify(r.g(103)));
  fake.state.guests[0].status = "stopped";
  r = await look();
  check("one that stops by itself is a warning that says nobody stopped it", r.by["guest-stopped:101"]?.severity === "warning" && /no record of anyone stopping it/.test(r.by["guest-stopped:101"].detail), JSON.stringify(r.by["guest-stopped:101"]));
  await i.dispose?.();
  i = await start();
  r = await look();
  check("after a restart of Lumina it is still reported, with the time it stopped", r.by["guest-stopped:101"]?.severity === "warning" && r.g(101).offSince > 0);
  fake.state.listFails = true;
  r = await look();
  check("when Proxmox does not give its list, open alerts are left as they are", r.d.guests.length === 0 && ["guest-stopped:", "storage-full:", "backup-stale:"].every((p) => r.a.unknown.includes(p)), r.a.unknown.join(","));
  fake.state.listFails = false;
  fake.state.guests[1].status = "stopped";
  fake.state.tasks = [{ type: "qmshutdown", id: "102", user: "ann@pam", starttime: Math.floor(Date.now() / 1000) - 5, node: "pve", upid: "x" }];
  r = await look();
  const c = r.by["guest-stopped:102"];
  check("one that somebody stopped is only a note, with who did it", c?.severity === "info" && /was stopped$/.test(c.title) && /by ann@pam/.test(c.detail), JSON.stringify(c));
  check("visitors do not see who", !/ann@pam/.test(JSON.stringify(forViewer({ key: c.key, detail: c.detail }))) && !/ann@pam/.test(JSON.stringify(redactState({ instanceId: "P", moduleId: "proxmox", status: "connected", enabled: true, data: r.d, error: null }).data.guests)));
  // later: news gets old
  const book = JSON.parse(store.get("guests"));
  book[101].off -= 8 * 86400; book[102].off -= 2 * 86400;
  store.set("guests", JSON.stringify(book));
  await i.dispose?.(); i = await start();
  r = await look();
  check("after a week a crash, after a day a stop, is no longer news: closed quietly, not called fixed", !r.by["guest-stopped:101"] && !r.by["guest-stopped:102"] && r.a.covered.includes("guest-stopped:101") && r.a.covered.includes("guest-stopped:102"), JSON.stringify(r.a.covered));
  fake.state.guests[0].status = "running";
  r = await look();
  check("running again", r.g(101).offSince === null && !r.a.covered.includes("guest-stopped:101"));
  await i.actions.find((x) => x.id === "stop").run({ node: "pve", type: "qemu", vmid: 101 });
  fake.state.guests[0].status = "stopped";
  r = await look();
  check("stopped from Lumina: no alert at all", !r.by["guest-stopped:101"] && r.g(101).offSince > 0);
  await i.dispose?.();
  fake.close();
}
console.log(ok ? "\nall guest checks passed" : "\nSOME FAILED");
process.exit(ok ? 0 : 1);
