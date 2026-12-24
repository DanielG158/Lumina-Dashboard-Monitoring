/**
 * A folder on a pool and the pool itself are two storages to Proxmox, with the same size and the same use: one disk. Returns, for each
 * volume that is such a second name, the one that speaks for both ("backup-dir@pve" -> "backup@pve").
 */
export function twinVolumes(list: { name: string; node: string; kind?: string | null; used: number; total: number; shared?: boolean }[]): Map<string, string> {
  const id = (v: { name: string; node: string }) => `${v.name}@${v.node}`;
  const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(a, b) * 0.005;
  // the pool speaks for its folders; between equals the shorter name does
  const order = [...list].filter((v) => v.total > 0).sort((a, b) => Number(a.kind === "dir") - Number(b.kind === "dir") || a.name.length - b.name.length || a.name.localeCompare(b.name));
  const out = new Map<string, string>(), leads: typeof order = [];
  for (const v of order) {
    const lead = leads.find((x) => x.node === v.node && !x.shared === !v.shared && near(x.total, v.total) && near(x.used, v.used));
    if (lead) out.set(id(v), id(lead)); else leads.push(v);
  }
  return out;
}
