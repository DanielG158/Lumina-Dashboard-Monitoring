/**
 * Drive health (SMART) read from a server's own operating system, including drives that sit behind a hardware RAID controller,
 * where the operating system only sees one "logical volume". `smartctl` can ask an HPE Smart Array (`-d cciss,N`) or a
 * Dell PERC / LSI MegaRAID (`-d megaraid,N`) about each drive behind it; LUMINA_SMART_SCRIPT does that for every controller
 * and prints one JSON report. It runs on the server through an SSH key that can run nothing else (see ssh.ts).
 */

/** Where the setup installs the script on the server; the key's forced command points here. */
export const SMART_SCRIPT_PATH = "/usr/local/bin/lumina-smart";

/**
 * The script installed on the server. Plain POSIX sh, reads only. LUMINA_SMART_SYS and LUMINA_SMARTCTL exist for Lumina's
 * tests; sshd does not let a client set them, so over the forced command they are always unset.
 */
export const LUMINA_SMART_SCRIPT = String.raw`#!/bin/sh
# lumina-smart: prints the health (SMART) of this server's drives as JSON, including the drives behind an HPE Smart Array
# or a Dell PERC / LSI MegaRAID controller. It only reads. Lumina runs it over SSH with a key that can run nothing else.
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
SYS=$LUMINA_SMART_SYS; [ -n "$SYS" ] || SYS=/sys
SMARTCTL=$LUMINA_SMARTCTL; [ -n "$SMARTCTL" ] || SMARTCTL=smartctl
if ! command -v "$SMARTCTL" >/dev/null 2>&1; then
  printf '{"lumina":1,"error":"smartctl is not installed on this server (apt install smartmontools)"}\n'; exit 0
fi
case "$("$SMARTCTL" -j --version 2>/dev/null)" in
  "{"*) ;;
  *) printf '{"lumina":1,"error":"smartctl on this server is older than 7.0 and cannot print JSON"}\n'; exit 0 ;;
esac
first=1
# prints one drive; a reply without a serial number is not a drive (an empty slot, a card reader, a sleeping disk)
emit() {
  case "$3" in *'"serial_number"'*) ;; *) return 1 ;; esac
  if [ "$first" = 1 ]; then first=0; else printf ','; fi
  printf '{"via":"%s","device":"%s","smart":%s}' "$1" "$2" "$3"
  return 0
}
# every drive behind one HPE Smart Array, asked for by number until four numbers in a row answer nothing
smart_array() {
  n=0; miss=0
  while [ "$n" -lt 64 ] && [ "$miss" -lt 4 ]; do
    if emit "cciss,$n" "$1" "$("$SMARTCTL" -j -a -d "cciss,$n" "$1" 2>/dev/null)"; then miss=0; else miss=$((miss + 1)); fi
    n=$((n + 1))
  done
}
# every drive behind every MegaRAID / PERC controller, as smartctl's own scan lists them
megaraid_done=0
megaraid() {
  [ "$megaraid_done" = 1 ] && return
  megaraid_done=1
  for x in $("$SMARTCTL" --scan-open 2>/dev/null | awk '$2 == "-d" && $3 ~ /^megaraid,/ { print $1 "|" $3 }'); do
    d=$(echo "$x" | cut -d'|' -f1); t=$(echo "$x" | cut -d'|' -f2)
    emit "$t" "$d" "$("$SMARTCTL" -j -a -d "$t" "$d" 2>/dev/null)" || emit "sat+$t" "$d" "$("$SMARTCTL" -j -a -d "sat+$t" "$d" 2>/dev/null)"
  done
}
printf '{"lumina":1,"host":"%s","drives":[' "$(hostname)"
seen=" "
for b in "$SYS"/block/sd* "$SYS"/block/nvme*; do
  [ -e "$b/device" ] || continue
  name=$(basename "$b")
  case "$name" in nvme*c*) continue ;; esac
  [ "$(cat "$b/removable" 2>/dev/null)" = 1 ] && continue
  model=$(cat "$b/device/model" 2>/dev/null)
  vendor=$(cat "$b/device/vendor" 2>/dev/null)
  ctl=$(readlink -f "$b/device" | sed -n 's#.*/\(host[0-9][0-9]*\)/.*#\1#p')
  case "$model|$vendor" in
    *"LOGICAL VOLUME"*)
      case "$seen" in *" $ctl "*) continue ;; esac
      seen="$seen$ctl "
      smart_array "/dev/$name" ;;
    *PERC*|*MegaRAID*|*MR9*|*"|LSI"*|*"|AVAGO"*|*"|BROADCOM"*)
      megaraid ;;
    *)
      emit "direct" "/dev/$name" "$("$SMARTCTL" -j -a -n standby "/dev/$name" 2>/dev/null)" ;;
  esac
done
printf ']}\n'
`;

/** One drive as Lumina shows it. Counters a drive does not report are null, never 0. */
export interface SmartDrive {
  /** how it was reached: "direct", "cciss,3", "megaraid,8" */
  via: string;
  device: string;
  serial: string | null;
  /** the drive's world-wide name as plain hex ("500003999879d15d"): Proxmox knows SAS drives by it instead of by their serial number */
  wwn: string | null;
  model: string | null;
  protocol: "SAS" | "ATA" | "NVMe" | null;
  /** the drive's own verdict; false means it says it is failing */
  passed: boolean | null;
  powerOnHours: number | null;
  tempC: number | null;
  /** sectors the drive has replaced with spares (SAS "grown defect list", ATA attribute 5) */
  defects: number | null;
  /** sectors waiting to be replaced (ATA attribute 197) */
  pending: number | null;
  /** reads and writes the drive could not recover, even with its own error correction */
  uncorrected: number | null;
  readTB: number | null;
  writtenTB: number | null;
  /** SSD / NVMe: share of the rated life already used */
  wearPct: number | null;
}

export interface SmartReport { host: string | null; drives: SmartDrive[] }

type Obj = Record<string, any>;
const n = (v: unknown): number | null => {
  const x = typeof v === "string" ? Number(v.replace(/,/g, "")) : v;
  return typeof x === "number" && Number.isFinite(x) ? x : null;
};
const tb = (bytes: number | null) => (bytes === null ? null : Math.round((bytes / 1e12) * 10) / 10);

/** "0x500003999879D15D" (SAS), or the three numbers smartctl splits a SATA drive's name into, as plain lower-case hex. */
export function wwnOf(j: Obj): string | null {
  const lu = /^(?:0x)?([0-9a-f]{16})$/i.exec(String(j.logical_unit_id ?? "").trim())?.[1];
  if (lu) return lu.toLowerCase();
  const w = j.wwn as Obj | undefined;
  if (!w || ![w.naa, w.oui, w.id].every((x) => typeof x === "number")) return null;
  const hex = `${w.naa.toString(16)}${w.oui.toString(16).padStart(6, "0")}${w.id.toString(16).padStart(9, "0")}`;
  return hex.length === 16 ? hex : null;
}

/** The names one physical disk goes by, for telling that two devices are talking about the same one. */
export function diskIds(kind: string, d: { serial?: string | null; wwn?: string | null }): string[] {
  const wwn = /^(?:0x)?([0-9a-f]{16})$/i.exec(String(d.wwn ?? "").trim())?.[1]?.toLowerCase();
  const serial = normSerial(String(d.serial ?? "").trim().split(/\s{2,}/)[0]).replace(/^0X/, "").toLowerCase();
  // short or made-up serial numbers ("unknown", "0", "N/A") would match drives that have nothing to do with each other
  return [...new Set([wwn, serial.length >= 6 && !/^(unknown|none|n\/a|0+|x+|serial.*)$/.test(serial) ? serial : null].filter((x): x is string => !!x))].map((x) => `${kind}:${x}`);
}

/** One `smartctl -j -a` reply, for SAS/SCSI, SATA and NVMe drives. */
export function parseSmartctl(j: Obj, via = "direct", device = ""): SmartDrive {
  const proto = String(j.device?.protocol ?? "").toUpperCase();
  const protocol: SmartDrive["protocol"] = proto === "SCSI" ? "SAS" : proto === "ATA" ? "ATA" : proto === "NVME" ? "NVMe" : null;
  const vendor = j.scsi_vendor ?? j.vendor ?? null;
  const product = j.scsi_product ?? j.product ?? null;
  const model = (j.model_name ?? j.scsi_model_name ?? ([vendor, product].filter(Boolean).join(" ") || null)) as string | null;
  const out: SmartDrive = {
    via, device, serial: j.serial_number ? String(j.serial_number).trim() : null, wwn: wwnOf(j), model: model ? String(model).trim() : null, protocol,
    passed: typeof j.smart_status?.passed === "boolean" ? j.smart_status.passed : null,
    powerOnHours: n(j.power_on_time?.hours),
    tempC: ((t) => (t !== null && t > 0 && t < 120 ? t : null))(n(j.temperature?.current)),
    defects: null, pending: null, uncorrected: null, readTB: null, writtenTB: null, wearPct: null,
  };
  if (protocol === "SAS") {
    out.defects = n(j.scsi_grown_defect_list);
    const log = j.scsi_error_counter_log as Obj | undefined;
    if (log) {
      const r = n(log.read?.total_uncorrected_errors), w = n(log.write?.total_uncorrected_errors);
      out.uncorrected = r === null && w === null ? null : (r ?? 0) + (w ?? 0);
      const gr = n(log.read?.gigabytes_processed), gw = n(log.write?.gigabytes_processed);
      out.readTB = gr === null ? null : tb(gr * 1e9);
      out.writtenTB = gw === null ? null : tb(gw * 1e9);
    }
    const used = n(j.scsi_percentage_used_endurance_indicator);
    if (used !== null) out.wearPct = used;
  } else if (protocol === "ATA") {
    const attrs = (j.ata_smart_attributes?.table ?? []) as Obj[];
    const raw = (id: number) => { const a = attrs.find((x) => x.id === id); return a ? n(a.raw?.value) : null; };
    out.defects = raw(5);
    out.pending = raw(197);
    out.uncorrected = raw(187) ?? raw(198);
    // attribute 241 counts logical blocks on most drives; some count larger units, which would give an absurdly small number
    const lbas = raw(241);
    const block = n(j.logical_block_size) ?? 512;
    if (lbas !== null && lbas > 1e7) out.writtenTB = tb(lbas * block);
    // SATA SSDs report wear in vendor-specific attributes; guessing would show wrong numbers, so it is left out
  } else if (protocol === "NVMe") {
    const h = (j.nvme_smart_health_information_log ?? {}) as Obj;
    out.powerOnHours = out.powerOnHours ?? n(h.power_on_hours);
    out.uncorrected = n(h.media_errors);
    out.wearPct = n(h.percentage_used);
    const units = (k: string) => { const v = n(h[k]); return v === null ? null : tb(v * 512000); };
    out.readTB = units("data_units_read");
    out.writtenTB = units("data_units_written");
    if (out.tempC === null) out.tempC = ((t) => (t !== null && t > 0 && t < 120 ? t : null))(n(h.temperature));
    if (typeof h.critical_warning === "number" && h.critical_warning & 0x0c) out.passed = false; // reliability degraded or read-only
  }
  return out;
}

/** The script's whole reply. A report that carries an error (no smartctl, too old) is thrown as that error. */
export function parseSmartReport(text: string): SmartReport {
  let j: Obj;
  try { j = JSON.parse(text); } catch { throw new Error("The server's reply was not a drive report. Is the forced command pointing at lumina-smart?"); }
  if (j?.lumina !== 1) throw new Error("The server's reply was not a drive report from lumina-smart");
  if (typeof j.error === "string") throw new Error(j.error);
  const seen = new Set<string>();
  const drives: SmartDrive[] = [];
  for (const d of (j.drives ?? []) as Obj[]) {
    if (!d?.smart || typeof d.smart !== "object") continue;
    const x = parseSmartctl(d.smart, String(d.via ?? "direct"), String(d.device ?? ""));
    const id = x.serial ? normSerial(x.serial) : `${x.device}|${x.via}`;
    if (seen.has(id)) continue;
    seen.add(id);
    drives.push(x);
  }
  return { host: typeof j.host === "string" ? j.host : null, drives };
}

/** Serial numbers as the iLO and smartctl both mean them (case and spacing differ between the two). */
export const normSerial = (s: string | null | undefined) => String(s ?? "").replace(/\s+/g, "").toUpperCase();

/**
 * How to match the server's drives with the iLO's. Some drives (Sun/Oracle-branded ones) put two numbers in the serial field with a
 * wide gap, "001730TESTAB        0EHTESTAB", and an iLO shows only the first. So the first is used, on both sides, unless two of the
 * server's drives share it: then the whole field has to agree, and a drive is left unmatched rather than given another one's counts.
 */
export function serialMatcher(serials: (string | null | undefined)[]): (s: string | null | undefined) => string {
  const first = (s: string | null | undefined) => {
    const part = String(s ?? "").trim().split(/\s{2,}/)[0] ?? "";
    return normSerial(part.length >= 8 ? part : s);
  };
  const owners = new Map<string, Set<string>>();
  for (const s of serials) if (s) owners.set(first(s), (owners.get(first(s)) ?? new Set()).add(normSerial(s)));
  return (s) => ((owners.get(first(s))?.size ?? 0) > 1 ? normSerial(s) : first(s));
}

/**
 * What to paste on the server once, as root: installs the script and lets Lumina's key run it, and only it.
 * `restrict` turns off shells, terminals and forwarding; `from` (when known) limits the key to Lumina's address.
 */
export function smartSetup(publicKey: string, from: string | null): { line: string; install: string } {
  const key = publicKey.trim();
  const line = `restrict,${from ? `from="${from}",` : ""}command="${SMART_SCRIPT_PATH}" ${key}`;
  const body = key.split(/\s+/)[1] ?? key;
  const install = [
    `cat > ${SMART_SCRIPT_PATH} <<'LUMINA_SMART_EOF'`,
    LUMINA_SMART_SCRIPT.trimEnd(),
    "LUMINA_SMART_EOF",
    `chmod 755 ${SMART_SCRIPT_PATH}`,
    "mkdir -p /root/.ssh && chmod 700 /root/.ssh",
    `grep -qF '${body}' /root/.ssh/authorized_keys 2>/dev/null || echo '${line}' >> /root/.ssh/authorized_keys`,
    `echo "Lumina can now read this server's drive health."`,
  ].join("\n");
  return { line, install };
}
