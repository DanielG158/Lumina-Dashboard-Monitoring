import { createElement, type ReactNode } from "react";
import { ask } from "./components/Dialog";

/**
 * For actions that stop or restart something: the name has to be typed, so a slip of the mouse or a click on the wrong row
 * (the test server and the production server look alike) cannot take a machine down.
 */
export function confirmTyped(title: string, name: string, confirm: string, body?: ReactNode): Promise<boolean> {
  return ask({ title, body: body ?? createElement("span", null, "This stops or restarts a running machine."), confirm, danger: true, typeName: name });
}
