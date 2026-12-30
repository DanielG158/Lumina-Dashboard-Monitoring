import { useCallback, useEffect, useRef, useState } from "react";
import { api, type InstanceUpdate } from "../api";
import { useLumina } from "../context";

interface Wait {
  doing: string;
  /** looks at the newest data of the device */
  done: (data: unknown) => boolean;
  success: string;
  /** the device says that it did not work: why */
  failed?: (data: unknown) => string | null;
  until: number;
}

/**
 * "Sent" is not "done". After an action this keeps asking the device until it shows the result, then says so,
 * or says plainly that it never did.
 */
export function useConfirmed(instance: InstanceUpdate) {
  const { notify } = useLumina();
  const [waits, setWaits] = useState<Record<string, Wait>>({});
  const latest = useRef(waits);
  latest.current = waits;
  const data = useRef(instance.data);
  data.current = instance.data;

  const settle = useCallback(() => {
    for (const [key, w] of Object.entries(latest.current)) {
      const ok = w.done(data.current), why = ok ? null : (w.failed?.(data.current) ?? null);
      if (!ok && !why && Date.now() < w.until) continue;
      notify(ok ? w.success : why ?? `${w.doing}: the result has not shown up. Check the device.`, !ok);
      delete latest.current[key];
      setWaits((all) => { const { [key]: _gone, ...rest } = all; return rest; });
    }
  }, [notify]);

  useEffect(settle, [instance.data, instance.at, settle]);
  const any = Object.keys(waits).length > 0;
  useEffect(() => {
    if (!any) return;
    const t = window.setInterval(() => { void api.refresh(instance.instanceId).catch(() => undefined); settle(); }, 5000);
    return () => window.clearInterval(t);
  }, [any, instance.instanceId, settle]);

  const expect = useCallback((key: string, w: Omit<Wait, "until">, seconds = 120) => {
    setWaits((all) => ({ ...all, [key]: { ...w, until: Date.now() + seconds * 1000 } }));
  }, []);
  return { waiting: (key: string): string | null => waits[key]?.doing ?? null, expect };
}
