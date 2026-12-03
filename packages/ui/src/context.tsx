import { createContext, useContext } from "react";
import type { ActiveAlert, ActiveMaintenance, AlertsPayload, AuthStatus, InstanceUpdate, MaintenanceStatus, ModuleInfo, Role } from "./api";

export interface Can {
  operate: boolean;
  admin: boolean;
}

export type Load = "loading" | "ok" | "failed";

export interface Lumina {
  /** whether the lists below have actually arrived: an empty list is not the same as "nothing wrong" */
  loaded: { instances: Load; alerts: Load };
  /** opens a device (and one row of it, such as a guest) on the Devices page */
  show: (instanceId: string, row?: string) => void;
  auth: AuthStatus | null;
  role: Role;
  can: Can;
  modules: ModuleInfo[];
  instances: InstanceUpdate[];
  alerts: AlertsPayload;
  alertsFor: (instanceId: string) => ActiveAlert[];
  maintenance: MaintenanceStatus | null;
  maintenanceFor: (instanceId: string) => ActiveMaintenance | null;
  reloadMaintenance: () => Promise<void>;
  connected: boolean;
  notify: (msg: string, bad?: boolean, action?: { label: string; run: () => void }) => void;
  reloadAuth: () => Promise<void>;
  reloadAlerts: () => Promise<void>;
  reloadInstances: () => Promise<void>;
  requireLogin: () => void;
  go: (tab: string) => void;
  edit: (instanceId: string) => void;
  startAdding: () => void;
}

export const LuminaContext = createContext<Lumina | null>(null);

/** True inside a card that shows a device of another Lumina: it has no local history, and nothing on it can be changed from here. */
export const RemoteView = createContext(false);

export function useLumina(): Lumina {
  const ctx = useContext(LuminaContext);
  if (!ctx) throw new Error("useLumina must be used inside <LuminaContext.Provider>");
  return ctx;
}

export const roleOf = (auth: AuthStatus | null): Role => auth?.user?.role ?? (auth?.openAccess ? "admin" : "viewer");
export const canOf = (role: Role): Can => ({ operate: role === "operator" || role === "admin", admin: role === "admin" });
