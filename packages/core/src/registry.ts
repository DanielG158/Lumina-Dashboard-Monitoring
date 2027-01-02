import type { Server } from "socket.io";
import type { FastifyBaseLogger as Logger } from "fastify";
import type { AlertCondition, DeviceHistory, GuestControl, ModuleContext, ModuleDefinition, ModuleInstance, ModuleMemory, ModuleStatus, Reading } from "@lumina/sdk";

export interface InstanceOptions {
  intervalMs?: number | null;
  enabled?: boolean;
  position?: number;
}

export interface PollInfo {
  instanceId: string;
  moduleId: string;
  status: ModuleStatus;
  data: unknown;
  error: string | null;
  failures: number;
  /** null when the poll failed, so nothing is known about module-specific conditions. */
  conditions: AlertCondition[] | null;
  /** Alert key prefixes the module cannot judge in this poll; existing alerts with them are left as they are. */
  unknown: string[];
  /** Alert keys that are part of another problem on the same device now; an open alert with one is closed quietly. */
  covered: string[];
  metrics: Record<string, number>;
  readings: Reading[];
}

export interface InstanceState {
  instanceId: string;
  moduleId: string;
  status: ModuleStatus;
  enabled: boolean;
  data: unknown;
  error: string | null;
  at: number | null;
  /** when data was last read successfully; `at` is the last attempt */
  okAt: number | null;
  /** when the current run of failed polls began (ms); null while it answers */
  failingSince: number | null;
  intervalMs: number;
  defaultIntervalMs: number;
  minIntervalMs: number;
  customInterval: boolean;
  position: number;
  /** an admin locked this instance: nothing on it can be stopped, restarted or deleted from Lumina */
  protected: boolean;
}

interface RunningInstance {
  moduleId: string;
  instanceId: string;
  instance: ModuleInstance;
  intervalMs: number;
  timer: NodeJS.Timeout | null;
  polling: Promise<void> | null;
  lastData: unknown;
  lastStatus: ModuleStatus;
  lastError: string | null;
  failures: number;
  failingSince: number | null;
  at: number | null;
  okAt: number | null;
  /** how long the last check took, and usually takes (ms) */
  tookMs: number | null;
  usualMs: number | null;
  latest: Record<string, number>;
}

interface Meta {
  moduleId: string;
  instanceId: string;
  enabled: boolean;
  intervalMs: number | null;
  position: number;
}

const DEFAULT_MIN_MS = 5000;
/**
 * A device counts as unreachable after three failed polls in a row that also span this long. Counting polls alone called a UPS
 * that is asked every 2 seconds unreachable after 6 of them, and a switch after a hiccup of 30.
 */
const DOWN_AFTER_MS = Math.max(0, Number(process.env.LUMINA_DOWN_AFTER_SECONDS ?? 60)) * 1000;
const MAX_INTERVAL_MS = 3_600_000;

export class ModuleRegistry {
  private definitions = new Map<string, ModuleDefinition<any>>();
  private running = new Map<string, RunningInstance>();
  private meta = new Map<string, Meta>();
  redact: (s: InstanceState) => InstanceState = (s) => s;
  /** Set by the core: instances an admin has locked against stop/restart/delete actions. */
  isProtected: (instanceId: string) => boolean = () => false;
  /** Set by the core: where an instance keeps what it must remember across restarts. */
  memoryOf: (instanceId: string) => ModuleMemory | undefined = () => undefined;
  /** Set by the core: where a module writes down what it did without anybody pressing a button for it. */
  noteOf: (instanceId: string) => ModuleContext["note"] = () => undefined;
  /** Set by the core: puts what Lumina itself knows (the time limits of VMs) next to what a device said. */
  enrich: (instanceId: string, moduleId: string, data: unknown) => unknown = (_id, _module, data) => data;
  onPoll: (info: PollInfo) => void = () => undefined;
  onRemoved: (instanceId: string) => void = () => undefined;

  constructor(private io: Server, private log: Logger) {}

  register(def: ModuleDefinition<any>) {
    this.definitions.set(def.id, def);
    this.log.info({ module: def.id }, "module registered");
  }

  list() {
    return [...this.definitions.values()].map((d) => ({
      id: d.id,
      name: d.name,
      description: d.description,
      multiInstance: d.multiInstance,
      fields: d.fields,
      pollIntervalMs: d.pollIntervalMs,
      minPollIntervalMs: d.minPollIntervalMs ?? DEFAULT_MIN_MS,
    }));
  }

  fieldsOf(moduleId: string) {
    return this.definitions.get(moduleId)?.fields ?? [];
  }

  clampInterval(moduleId: string, ms: number) {
    const min = this.definitions.get(moduleId)?.minPollIntervalMs ?? DEFAULT_MIN_MS;
    return Math.min(MAX_INTERVAL_MS, Math.max(min, Math.round(ms)));
  }

  private effectiveInterval(meta: Meta, def: ModuleDefinition<any>) {
    return this.clampInterval(meta.moduleId, meta.intervalMs ?? def.pollIntervalMs);
  }

  async start(moduleId: string, instanceId: string, rawConfig: unknown, opts: InstanceOptions = {}) {
    const def = this.definitions.get(moduleId);
    if (!def) throw new Error(`unknown module: ${moduleId}`);

    const previous = this.meta.get(instanceId);
    const meta: Meta = {
      moduleId,
      instanceId,
      enabled: opts.enabled ?? previous?.enabled ?? true,
      intervalMs: opts.intervalMs !== undefined ? opts.intervalMs : previous?.intervalMs ?? null,
      position: opts.position ?? previous?.position ?? this.meta.size + 1,
    };

    if (!meta.enabled) {
      await this.stop(instanceId);
      this.meta.set(instanceId, meta);
      this.broadcast(this.stateOf(meta));
      return;
    }

    // Validate and build the new instance before touching the running one, so a bad edit never kills a working instance.
    const config = def.configSchema.parse(rawConfig);
    const childLog = this.log.child({ module: moduleId, instance: instanceId });
    const instance = await def.create(config, {
      instanceId,
      log: {
        info: (m, meta) => childLog.info(meta, m),
        warn: (m, meta) => childLog.warn(meta, m),
        error: (m, meta) => childLog.error(meta, m),
      },
      emit: (event, payload) => this.io.emit(`module:${instanceId}:${event}`, payload),
      memory: this.memoryOf(instanceId),
      note: this.noteOf(instanceId),
    });

    await this.stop(instanceId);
    this.meta.set(instanceId, meta);

    const entry: RunningInstance = {
      moduleId,
      instanceId,
      instance,
      intervalMs: this.effectiveInterval(meta, def),
      timer: null,
      polling: null,
      lastData: null,
      lastStatus: "disconnected",
      lastError: null,
      failures: 0,
      failingSince: null,
      at: null,
      okAt: null,
      tookMs: null,
      usualMs: null,
      latest: {},
    };
    this.running.set(instanceId, entry);
    await this.tick(entry);
    this.schedule(entry);
  }

  private schedule(entry: RunningInstance) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(async () => {
      await this.tick(entry);
      if (this.running.get(entry.instanceId) === entry) this.schedule(entry);
    }, entry.intervalMs);
  }

  /** Polls now. A poll already in flight is shared instead of starting a second one. */
  private tick(entry: RunningInstance): Promise<void> {
    if (entry.polling) return entry.polling;
    entry.polling = this.pollOnce(entry).finally(() => {
      entry.polling = null;
    });
    return entry.polling;
  }

  private async pollOnce(entry: RunningInstance) {
    const began = Date.now();
    let conditions: AlertCondition[] | null = null;
    let unknown: string[] = [];
    let covered: string[] = [];
    let metrics: Record<string, number> = {};
    let readings: Reading[] = [];
    try {
      entry.lastData = this.enrich(entry.instanceId, entry.moduleId, await entry.instance.poll());
      entry.lastStatus = await entry.instance.status();
      entry.lastError = null;
      entry.failures = 0;
      entry.failingSince = null;
      entry.okAt = Date.now();
      try {
        const raised = entry.instance.alerts?.(entry.lastData) ?? [];
        conditions = Array.isArray(raised) ? raised : raised.conditions;
        unknown = Array.isArray(raised) ? [] : raised.unknown;
        covered = Array.isArray(raised) ? [] : raised.covered ?? [];
        metrics = entry.instance.metrics?.(entry.lastData) ?? {};
        readings = entry.instance.readings?.(entry.lastData) ?? [];
      } catch (err) {
        this.log.warn({ err, instance: entry.instanceId }, "alert/metric extraction failed");
      }
    } catch (err) {
      entry.failures += 1;
      entry.failingSince ??= began;
      entry.lastError = err instanceof Error ? err.message : String(err);
      entry.lastStatus = entry.failures >= 3 && Date.now() - entry.failingSince >= DOWN_AFTER_MS ? "disconnected" : "degraded";
      this.log.warn({ err, instance: entry.instanceId }, "poll failed");
    }
    entry.at = Date.now();
    entry.tookMs = entry.at - began;
    entry.usualMs = entry.usualMs === null ? entry.tookMs : entry.usualMs * 0.9 + entry.tookMs * 0.1;
    if (conditions !== null) entry.latest = metrics;
    try {
      this.onPoll({
        instanceId: entry.instanceId,
        moduleId: entry.moduleId,
        status: entry.lastStatus,
        data: entry.lastData,
        error: entry.lastError,
        failures: entry.failures,
        conditions,
        unknown,
        covered,
        metrics,
        readings,
      });
    } catch (err) {
      this.log.error({ err }, "onPoll hook failed");
    }
    this.broadcast(this.stateOf(this.meta.get(entry.instanceId)!, entry));
  }

  /** Signed-in sockets get everything; anonymous viewers get the redacted version. */
  private broadcast(state: InstanceState) {
    this.io.to("auth").emit("module:update", state);
    this.io.to("anon").emit("module:update", this.redact(state));
  }

  /** For alert dependencies: is this instance running and failing its polls right now, and how often is it asked. */
  health(instanceId: string): { failing: boolean; intervalMs: number } | null {
    const e = this.running.get(instanceId);
    if (!e || this.meta.get(instanceId)?.enabled === false) return null;
    return { failing: e.failures > 0, intervalMs: e.intervalMs };
  }

  /** Every running device: whether it answered, how long that took, and its latest figures. */
  polled(): { instanceId: string; moduleId: string; up: boolean; tookMs: number | null; usualMs: number | null; intervalMs: number; readings: Record<string, number> }[] {
    return [...this.running.values()].filter((e) => this.meta.get(e.instanceId)?.enabled !== false)
      .map((e) => ({ instanceId: e.instanceId, moduleId: e.moduleId, up: e.failures === 0 && e.at !== null, tookMs: e.tookMs, usualMs: e.usualMs, intervalMs: e.intervalMs, readings: e.latest }));
  }

  async refresh(instanceId: string) {
    const entry = this.running.get(instanceId);
    if (!entry) throw new Error(`instance not running: ${instanceId}`);
    await this.tick(entry);
    this.schedule(entry);
  }

  /** Stops polling and disposes the instance; its settings stay registered. */
  async stop(instanceId: string) {
    const entry = this.running.get(instanceId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    this.running.delete(instanceId);
    await entry.instance.dispose?.();
  }

  /** Stops an instance and forgets it without announcing a removal (used when it is renamed and carries on under another name). */
  async drop(instanceId: string) {
    await this.stop(instanceId);
    this.meta.delete(instanceId);
  }

  async remove(instanceId: string) {
    await this.stop(instanceId);
    this.meta.delete(instanceId);
    this.onRemoved(instanceId);
  }

  setOrder(ids: string[]) {
    ids.forEach((id, i) => {
      const m = this.meta.get(id);
      if (m) m.position = i + 1;
    });
  }

  private stateOf(meta: Meta, entry?: RunningInstance): InstanceState {
    const def = this.definitions.get(meta.moduleId)!;
    return {
      instanceId: meta.instanceId,
      moduleId: meta.moduleId,
      status: meta.enabled ? entry?.lastStatus ?? "disconnected" : "disabled",
      enabled: meta.enabled,
      data: meta.enabled ? entry?.lastData ?? null : null,
      error: meta.enabled ? entry?.lastError ?? null : null,
      at: entry?.at ?? null,
      okAt: entry?.okAt ?? null,
      failingSince: entry?.failingSince ?? null,
      intervalMs: this.effectiveInterval(meta, def),
      defaultIntervalMs: def.pollIntervalMs,
      minIntervalMs: def.minPollIntervalMs ?? DEFAULT_MIN_MS,
      customInterval: meta.intervalMs !== null,
      position: meta.position,
      protected: this.isProtected(meta.instanceId),
    };
  }

  snapshot(forViewer = false): InstanceState[] {
    const all = [...this.meta.values()]
      .sort((a, b) => a.position - b.position || a.instanceId.localeCompare(b.instanceId))
      .map((m) => this.stateOf(m, this.running.get(m.instanceId)));
    return forViewer ? all.map((s) => this.redact(s)) : all;
  }

  state(instanceId: string): InstanceState | null {
    const m = this.meta.get(instanceId);
    return m ? this.stateOf(m, this.running.get(instanceId)) : null;
  }

  async runAction(instanceId: string, actionId: string, input: unknown) {
    const entry = this.running.get(instanceId);
    if (!entry) throw new Error(`instance not running: ${instanceId}`);
    const action = entry.instance.actions.find((a) => a.id === actionId);
    if (!action) throw new Error(`unknown action: ${actionId}`);
    // Checked here so it holds for the buttons, the API and scheduled actions alike.
    if (action.dangerous && this.isProtected(instanceId)) throw Object.assign(new Error(`${instanceId} is protected: "${action.label}" is switched off for it. An admin can unlock it on its card.`), { statusCode: 403 });
    const parsed = action.input ? action.input.parse(input) : input;
    const result = await action.run(parsed, {
      instanceId,
      log: {
        info: (m, meta) => this.log.info(meta, m),
        warn: (m, meta) => this.log.warn(meta, m),
        error: (m, meta) => this.log.error(meta, m),
      },
      emit: (event, payload) => this.io.emit(`module:${instanceId}:${event}`, payload),
      memory: this.memoryOf(instanceId),
      note: this.noteOf(instanceId),
    });
    void this.tick(entry);
    return result;
  }

  /** What Lumina itself knows about this device has changed: open pages get it now, without asking the device. */
  resend(instanceId: string) {
    const entry = this.running.get(instanceId), meta = this.meta.get(instanceId);
    if (!entry || !meta || entry.lastData === null) return;
    entry.lastData = this.enrich(instanceId, entry.moduleId, entry.lastData);
    this.broadcast(this.stateOf(meta, entry));
  }

  /** The guests on this device that can be suspended, woken and deleted (Protect and the time limits are the core's to look at). */
  guestsOf(instanceId: string): GuestControl | null {
    return this.running.get(instanceId)?.instance.guests ?? null;
  }

  /** Where the history of the devices behind this one is asked for (another Lumina keeps its own). */
  historyOf(instanceId: string): DeviceHistory | null {
    return this.running.get(instanceId)?.instance.history ?? null;
  }

  schedulableActions(instanceId: string) {
    return (this.running.get(instanceId)?.instance.actions ?? []).filter((a) => a.schedulable).map((a) => ({ id: a.id, label: a.label, dangerous: !!a.dangerous }));
  }

  actionInfo(instanceId: string, actionId: string) {
    return this.running.get(instanceId)?.instance.actions.find((a) => a.id === actionId) ?? null;
  }
}
