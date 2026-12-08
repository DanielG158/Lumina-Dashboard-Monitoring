import { useEffect } from "react";
import { ask } from "./components/Dialog";

/** What has unsaved edits, by name. A form counts only while it is still on the page. */
const dirty = new Map<string, HTMLFormElement | null>();
const prune = () => { for (const [name, form] of dirty) if (form && !form.isConnected) dirty.delete(name); };
export const hasUnsaved = () => { prune(); return dirty.size > 0; };

/** While `on`, leaving the page (another tab of Lumina, a reload, closing) asks first. */
export function useUnsaved(name: string, on: boolean) {
  useEffect(() => {
    if (!on) return;
    dirty.set(name, null);
    return () => { dirty.delete(name); };
  }, [name, on]);
}

export async function okToLeave(): Promise<boolean> {
  if (!hasUnsaved()) return true;
  const ok = await ask({ title: "Leave without saving?", body: <span>Your changes to {[...dirty.keys()].join(" and ")} have not been saved.</span>, confirm: "Discard changes", danger: true });
  if (ok) dirty.clear();
  return ok;
}

/**
 * Any `<form data-unsaved="what it edits">` warns before its edits are lost: typing in it marks it changed,
 * sending it clears that. Fields marked `data-nodirty` (a type picker, a search box) do not count.
 */
export function trackForms() {
  const changed = (e: Event) => {
    const t = e.target as HTMLElement | null;
    if (!t || t.closest("[data-nodirty]")) return;
    const form = t.closest<HTMLFormElement>("form[data-unsaved]");
    if (form) dirty.set(form.dataset.unsaved!, form);
  };
  document.addEventListener("input", changed, true);
  document.addEventListener("change", changed, true);
  document.addEventListener("submit", (e) => {
    const form = (e.target as HTMLElement).closest<HTMLFormElement>("form[data-unsaved]");
    if (form) dirty.delete(form.dataset.unsaved!);
  }, true);
  window.addEventListener("beforeunload", (e) => { if (hasUnsaved()) { e.preventDefault(); e.returnValue = ""; } });
}
