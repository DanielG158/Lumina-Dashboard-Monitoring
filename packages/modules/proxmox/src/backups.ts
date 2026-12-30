/**
 * When was each guest last backed up? The backup files say so best, but Proxmox leaves files out of the list without a word when
 * the token may not read them (a view-only token sees none at all). For those guests the job history answers instead: every
 * vzdump run is in the node's task list, which a view-only token may read. Everything here only reads.
 */
type Get = <T>(path: string) => Promise<T>;
type Perms = Record<string, Record<string, number>>;

/** The privileges on one path: its own entry when it has one, otherwise what the nearest parent passes down. */
export function has(perms: Perms, path: string, priv: string): boolean {
  if (perms[path]) return priv in perms[path];
  for (let p = path; p !== "/"; ) {
    p = p.slice(0, p.lastIndexOf("/")) || "/";
    if (perms[p]) return perms[p][priv] === 1;
  }
  return false;
}

/** Proxmox lists a backup file only to someone who may manage the storage, or may write to it and back up that guest. */
export const seesBackupFiles = (perms: Perms, storage: string, vmid: number) =>
  has(perms, `/storage/${storage}`, "Datastore.Allocate") || (has(perms, `/storage/${storage}`, "Datastore.AllocateSpace") && has(perms, `/vms/${vmid}`, "VM.Backup"));

export const seesJobHistory = (perms: Perms, node: string) => has(perms, `/nodes/${node}`, "Sys.Audit");

/** Guests a backup job finished, from its log ("INFO: Finished Backup of VM 150 (00:18:01)"). */
export const finishedGuests = (lines: string[]): number[] => [...new Set(lines.flatMap((l) => { const m = /Finished Backup of VM (\d+)/.exec(l); return m ? [Number(m[1])] : []; }))];

interface VzTask { upid: string; id?: string; starttime: number; endtime?: number; status?: string }

const MAX_LOGS_PER_READ = 60;

export function backupHistory(get: Get) {
  /** guests finished per job run; a finished run never changes, so its log is read once */
  const runs = new Map<string, number[]>();
  return {
    /** Newest successful backup (seconds) per guest on one node since `since`; null when the history could not be read completely. */
    async read(node: string, since: number): Promise<Map<number, number> | null> {
      const tasks = await get<VzTask[]>(`/nodes/${encodeURIComponent(node)}/tasks?typefilter=vzdump&limit=1000&since=${Math.floor(since)}`);
      const last = new Map<number, number>();
      const note = (vmid: number, t: number) => { if (t > (last.get(vmid) ?? 0)) last.set(vmid, t); };
      let logs = 0, complete = true;
      const keep = new Set<string>();
      for (const t of [...tasks].sort((a, b) => b.starttime - a.starttime)) {
        if (!t.endtime || t.starttime < since) continue;
        // a run for one guest carries its number and its result
        if (t.id && /^\d+$/.test(t.id)) {
          if (t.status === "OK" || t.status?.startsWith("WARNINGS")) note(Number(t.id), t.starttime);
          continue;
        }
        // a run for several guests names them in its log, and one of them failing does not undo the others
        keep.add(t.upid);
        let done = runs.get(t.upid);
        if (!done) {
          if (logs >= MAX_LOGS_PER_READ) { complete = false; continue; }
          logs += 1;
          try {
            const lines = await get<{ t?: string }[]>(`/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(t.upid)}/log?limit=50000`);
            done = finishedGuests(lines.map((l) => String(l.t ?? "")));
            runs.set(t.upid, done);
          } catch { complete = false; continue; }
        }
        for (const v of done) note(v, t.starttime);
      }
      for (const u of runs.keys()) if (u.includes(`:${node}:`) && !keep.has(u)) runs.delete(u);
      return complete ? last : null;
    },
  };
}

/** Guests in use that no backup job includes. `rev` changes only when a guest joins the list, so a reboot or a removal is not news. */
export interface NoJob { guests: { vmid: number; name: string; type: string }[]; anyJob: boolean; rev: string }
export interface NoJobMemory { n: number; seen: Record<string, number> }

/** A guest counts as in use while it runs and for a day after, so stopping it for a moment does not close and reopen the alert. */
const IN_USE_MS = 86400_000;

export function updateNoJob(mem: NoJobMemory, uncovered: { vmid: number; running: boolean }[], now: number): { inUse: Set<number>; changed: boolean } {
  let changed = false;
  const ids = new Set(uncovered.map((g) => String(g.vmid)));
  for (const k of Object.keys(mem.seen)) if (!ids.has(k)) { delete mem.seen[k]; changed = true; }
  let joined = false;
  for (const g of uncovered) {
    const was = mem.seen[g.vmid];
    if (!g.running) continue;
    if (was === undefined || now - was > IN_USE_MS) joined = true;
    if (was === undefined || now - was > 3600_000) { mem.seen[g.vmid] = now; changed = true; }
  }
  if (joined) mem.n += 1;
  return { inUse: new Set(uncovered.filter((g) => g.running || now - (mem.seen[g.vmid] ?? 0) <= IN_USE_MS).map((g) => g.vmid)), changed };
}
