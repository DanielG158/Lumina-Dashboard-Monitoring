// A small Proxmox VE: one node, the guests you give it, and what they do can be changed while Lumina watches.
import https from "node:https";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function fakePve({ guests, storages = [], tasks = [], disks = [], smart = {}, node = "pve", cores = 16, configs = {}, permissions = null }) {
  const dir = mkdtempSync(join(tmpdir(), "lumina-pve-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "2", "-subj", "/CN=fake"], { stdio: "ignore" });
  const state = { guests, storages, tasks, disks, smart, broken: false, listFails: false };
  const srv = https.createServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (q, s) => {
    q.resume();
    q.on("end", () => {
      const send = (code, obj) => { s.statusCode = code; s.setHeader("content-type", "application/json"); s.end(JSON.stringify(obj)); };
      if (state.broken) return q.socket.destroy();
      const p = q.url.replace("/api2/json", "").split("?")[0];
      if (q.method !== "GET") { state.posts = [...(state.posts ?? []), p]; return send(200, { data: `UPID:${node}:1` }); }
      if (p === "/nodes") return send(200, { data: [{ node, status: "online", cpu: 0.1, mem: 16e9, maxmem: 64e9, disk: 1e9, maxdisk: 1e10, uptime: 100000 }] });
      if (p === "/cluster/resources") return state.listFails ? send(500, { data: null }) : send(200, { data: [...state.guests.map((g) => ({ type: g.type ?? "qemu", id: `${g.type ?? "qemu"}/${g.vmid}`, node, template: 0, maxcpu: 2, maxmem: 4e9, mem: g.status === "running" ? 2e9 : 0, cpu: 0, maxdisk: 2e10, uptime: g.status === "running" ? 5000 : 0, ...g })), ...state.storages] });
      if (p === "/cluster/tasks") return send(200, { data: state.tasks });
      if (p === `/nodes/${node}/status`) return send(200, { data: { cpuinfo: { cpus: cores, sockets: 1, model: "Fake" }, loadavg: ["0.1", "0.1", "0.1"], memory: { used: 16e9, total: 64e9 } } });
      if (p === `/nodes/${node}/disks/list`) return send(200, { data: state.disks });
      if (p === `/nodes/${node}/disks/smart`) { const d = decodeURIComponent(/disk=([^&]+)/.exec(q.url)?.[1] ?? ""); return state.smart[d] ? send(200, { data: state.smart[d] }) : send(500, {}); }
      const cfg = /^\/nodes\/[^/]+\/(?:qemu|lxc)\/(\d+)\/config$/.exec(p);
      if (cfg && configs[cfg[1]]) return send(200, { data: configs[cfg[1]] });
      if (p === "/access/permissions" && permissions) return send(200, { data: permissions });
      return send(403, {});
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `https://127.0.0.1:${srv.address().port}`, state, close: () => srv.close(), config: (o = {}) => ({ host: `https://127.0.0.1:${srv.address().port}`, tokenId: "root@pam!t", tokenSecret: "secret-secret", verifyTls: false, backupMaxAgeDays: 0, ...o }) };
}
