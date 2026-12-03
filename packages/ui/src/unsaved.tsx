import { useEffect } from "react";
import { ask } from "./components/Dialog";

const dirty = new Set<string>();
export const hasUnsaved = () => dirty.size > 0;

/** While `on`, leaving the page (another tab of Lumina, a reload, closing) asks first. */
export function useUnsaved(name: string, on: boolean) {
  useEffect(() => {
    if (!on) return;
    dirty.add(name);
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => { dirty.delete(name); window.removeEventListener("beforeunload", warn); };
  }, [name, on]);
}

export async function okToLeave(): Promise<boolean> {
  if (!dirty.size) return true;
  const ok = await ask({ title: "Leave without saving?", body: <span>Your changes to {[...dirty].join(" and ")} have not been saved.</span>, confirm: "Discard changes", danger: true });
  if (ok) dirty.clear();
  return ok;
}
