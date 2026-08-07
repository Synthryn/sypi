import { randomUUID } from "node:crypto";
import type {
  AgentSessionEvent,
  AgentSessionEventListener,
  RpcCommand,
  RpcExtensionUIRequest,
  RpcExtensionUIResponse,
  RpcResponse,
} from "@synthryn/sypi-coding-agent";
import { radiusPresence } from "./radius.ts";
import { createRpcProcessInstance, type RpcProcessInstance } from "./rpc-process.ts";
import {
  getInstance,
  loadInstances,
  removeInstance,
  saveInstances,
  upsertInstance,
} from "./storage.ts";
import type { InstanceRecord, InstanceStatus } from "./types.ts";

interface LiveInstanceResources {
  rpcProcess?: RpcProcessInstance;
  radiusPiId?: string;
  sessionId?: string;
}

interface LiveInstance {
  record: InstanceRecord;
  resources: LiveInstanceResources;
  subscribers: Set<AgentSessionEventListener>;
  /** One handler per attached RPC stream — a second `openRpcStream` must not
   *  silently stop the first from receiving `extension_ui_request` events. */
  uiRequestHandlers: Set<(request: RpcExtensionUIRequest) => void>;
  unsubscribeEvents?: () => void;
  unsubscribeExit?: () => void;
}

function cloneInstance(record: InstanceRecord): InstanceRecord {
  return { ...record };
}

// Only refresh persisted session metadata after commands that can plausibly change
// the instance identity/details we store in instances.json. Most RPCs mutate transient
// runtime state only, so forcing a follow-up get_state after every command is wasted IO.
//
// - new_session / switch_session / fork / clone can change sessionId/sessionFile
// - set_session_name changes a persisted session detail we may want reflected externally
// - prompt can materialize or advance persisted session state after the child processes it
const SESSION_METADATA_COMMANDS: ReadonlySet<RpcCommand["type"]> = new Set([
  "new_session",
  "switch_session",
  "fork",
  "clone",
  "set_session_name",
  "prompt",
]);

function shouldRefreshSessionMetadata(command: RpcCommand): boolean {
  return SESSION_METADATA_COMMANDS.has(command.type);
}

function isGetStateSuccess(
  response: RpcResponse,
): response is Extract<
  RpcResponse,
  { success: true; command: "get_state"; data: { sessionId: string; sessionFile?: string } }
> {
  return response.success === true && response.command === "get_state" && "data" in response;
}

export class ServerSupervisor {
  private readonly liveInstances = new Map<string, LiveInstance>();

  private setStatus(live: LiveInstance, status: InstanceStatus): void {
    live.record = {
      ...live.record,
      status,
      lastSeenAt: new Date().toISOString(),
    };
    upsertInstance(live.record);
  }

  private updateRecord(live: LiveInstance, updates: Partial<InstanceRecord>): void {
    live.record = {
      ...live.record,
      ...updates,
      lastSeenAt: new Date().toISOString(),
    };
    if (updates.radiusPiId !== undefined) {
      live.resources.radiusPiId = updates.radiusPiId;
    }
    if (updates.sessionId !== undefined) {
      live.resources.sessionId = updates.sessionId;
    }
    upsertInstance(live.record);
  }

  private clearBindings(live: LiveInstance): void {
    live.unsubscribeEvents?.();
    live.unsubscribeExit?.();
    live.unsubscribeEvents = undefined;
    live.unsubscribeExit = undefined;
    live.uiRequestHandlers.clear();
    live.resources.rpcProcess?.setUiRequestHandler(undefined);
  }

  private bindRpcProcess(live: LiveInstance, rpcProcess: RpcProcessInstance): void {
    this.clearBindings(live);
    live.resources.rpcProcess = rpcProcess;
    live.unsubscribeEvents = rpcProcess.onEvent((event) => {
      for (const subscriber of live.subscribers) {
        subscriber(event);
      }
    });
    live.unsubscribeExit = rpcProcess.onExit((error) => {
      void this.handleUnexpectedRpcExit(live, error);
    });
    rpcProcess.setUiRequestHandler((request) => {
      for (const handler of live.uiRequestHandlers) {
        handler(request);
      }
    });
  }

  private async handleUnexpectedRpcExit(live: LiveInstance, error?: Error): Promise<void> {
    if (this.liveInstances.get(live.record.id) !== live) {
      return;
    }
    if (live.record.status === "stopping" || live.record.status === "stopped") {
      return;
    }
    // The record only carries a status, so the exit cause — which carries the
    // child's captured stderr tail — is reported here or it is lost.
    process.stderr.write(
      `instance ${live.record.id} rpc process exited unexpectedly: ${error ? error.message : "no error reported"}\n`,
    );
    this.setStatus(live, "error");
    this.clearBindings(live);
    live.resources.rpcProcess = undefined;
    if (live.resources.radiusPiId) {
      try {
        await radiusPresence.disconnectPi(live.record);
        this.updateRecord(live, { radiusPiId: undefined });
      } catch (disconnectError) {
        process.stderr.write(
          `failed to disconnect Radius SyPi ${live.record.id}: ${String(disconnectError)}\n`,
        );
      }
    }
    this.liveInstances.delete(live.record.id);
  }

  private getRpcProcess(live: LiveInstance): RpcProcessInstance | undefined {
    return live.resources.rpcProcess;
  }

  private async syncInstanceRecord(live: LiveInstance): Promise<void> {
    const rpcProcess = this.getRpcProcess(live);
    if (!rpcProcess) {
      this.updateRecord(live, {});
      return;
    }
    const response = await rpcProcess.send({ type: "get_state" });
    if (!isGetStateSuccess(response)) {
      this.updateRecord(live, {});
      return;
    }
    this.updateRecord(live, {
      sessionId: response.data.sessionId,
      sessionFile: response.data.sessionFile,
    });
  }

  private async cleanupAcquiredResources(live: LiveInstance): Promise<void> {
    const rpcProcess = live.resources.rpcProcess;
    this.clearBindings(live);
    try {
      if (live.resources.radiusPiId) {
        await radiusPresence.disconnectPi(live.record);
      }
    } finally {
      live.resources.radiusPiId = undefined;
      live.record = {
        ...live.record,
        radiusPiId: undefined,
        lastSeenAt: new Date().toISOString(),
      };
      live.resources.sessionId = undefined;
      if (rpcProcess) {
        live.resources.rpcProcess = undefined;
        await rpcProcess.dispose();
      }
    }
  }

  private async failSpawn(live: LiveInstance, error: unknown): Promise<never> {
    this.setStatus(live, "error");
    try {
      await this.cleanupAcquiredResources(live);
    } finally {
      this.setStatus(live, "stopped");
      this.liveInstances.delete(live.record.id);
    }
    throw error;
  }

  updateInstance(instance: InstanceRecord): void {
    const live = this.liveInstances.get(instance.id);
    if (live) {
      live.record = instance;
      live.resources.radiusPiId = instance.radiusPiId;
      live.resources.sessionId = instance.sessionId;
    }
    upsertInstance(instance);
  }

  openRpcStream(
    instanceId: string,
    onEvent: (event: AgentSessionEvent) => void,
    onUiRequest: (request: RpcExtensionUIRequest) => void,
  ):
    | {
        handleRpc(command: RpcCommand): Promise<RpcResponse>;
        handleUiResponse(response: RpcExtensionUIResponse): void;
        close(): void;
      }
    | undefined {
    const live = this.liveInstances.get(instanceId);
    const rpcProcess = live ? this.getRpcProcess(live) : undefined;
    if (!live || !rpcProcess) {
      return undefined;
    }
    live.subscribers.add(onEvent);
    live.uiRequestHandlers.add(onUiRequest);
    return {
      handleRpc: async (command) => {
        const response = await rpcProcess.send(command);
        if (shouldRefreshSessionMetadata(command)) {
          await this.syncInstanceRecord(live);
        }
        return response;
      },
      handleUiResponse: (response) => {
        rpcProcess.handleUiResponse(response);
      },
      close: () => {
        live.uiRequestHandlers.delete(onUiRequest);
        live.subscribers.delete(onEvent);
      },
    };
  }

  getLiveInstance(instanceId: string): InstanceRecord | undefined {
    const live = this.liveInstances.get(instanceId);
    return live ? cloneInstance(live.record) : undefined;
  }

  listLiveInstances(): InstanceRecord[] {
    return [...this.liveInstances.values()].map((live) => cloneInstance(live.record));
  }

  async recoverAfterRestart(): Promise<void> {
    const recoveredAt = new Date().toISOString();
    const instances = loadInstances().map((instance) => ({
      ...instance,
      status:
        instance.status === "online" || instance.status === "starting"
          ? "stopped"
          : instance.status,
      lastSeenAt: recoveredAt,
    }));
    for (const instance of instances) {
      try {
        await radiusPresence.disconnectPi(instance);
      } catch (error) {
        // Radius is optional and remote. Letting its outage escape here aborts
        // boot before the recovered records are written, so the server would
        // stay down for as long as the outage lasts.
        process.stderr.write(
          `failed to disconnect Radius SyPi ${instance.id} during recovery: ${String(error)}\n`,
        );
      }
    }
    saveInstances(instances);
  }

  listInstances(): InstanceRecord[] {
    return loadInstances().map(cloneInstance);
  }

  getInstance(instanceId: string): InstanceRecord | undefined {
    const live = this.liveInstances.get(instanceId);
    if (live) {
      return cloneInstance(live.record);
    }
    const stored = getInstance(instanceId);
    return stored ? cloneInstance(stored) : undefined;
  }

  async spawnInstance(options: { cwd: string; label?: string }): Promise<InstanceRecord> {
    const now = new Date().toISOString();
    const live: LiveInstance = {
      record: {
        id: randomUUID(),
        status: "starting",
        cwd: options.cwd,
        createdAt: now,
        lastSeenAt: now,
        label: options.label,
      },
      resources: {},
      subscribers: new Set(),
      uiRequestHandlers: new Set(),
    };
    this.liveInstances.set(live.record.id, live);
    try {
      upsertInstance(live.record);
    } catch (error) {
      // Nothing cleans up an entry whose first write never landed: it would be
      // reported as running and re-registered with Radius for the life of the
      // process, while no stored record backs it.
      this.liveInstances.delete(live.record.id);
      throw error;
    }

    try {
      const rpcProcess = createRpcProcessInstance({ cwd: options.cwd });
      this.bindRpcProcess(live, rpcProcess);
      await this.syncInstanceRecord(live);
      const registeredRecord = await radiusPresence.registerPi(live.record);
      this.updateRecord(live, { radiusPiId: registeredRecord.radiusPiId });
      this.setStatus(live, "online");
      return cloneInstance(live.record);
    } catch (error) {
      return await this.failSpawn(live, error);
    }
  }

  async stopInstance(instanceId: string): Promise<InstanceRecord | undefined> {
    const live = this.liveInstances.get(instanceId);
    if (!live) {
      return undefined;
    }

    this.setStatus(live, "stopping");
    try {
      await this.cleanupAcquiredResources(live);
    } finally {
      live.record = {
        ...live.record,
        status: "stopped",
        lastSeenAt: new Date().toISOString(),
      };
      this.liveInstances.delete(instanceId);
      removeInstance(instanceId);
    }
    return cloneInstance(live.record);
  }

  async handleRpc(instanceId: string, command: RpcCommand): Promise<RpcResponse | undefined> {
    const live = this.liveInstances.get(instanceId);
    const rpcProcess = live ? this.getRpcProcess(live) : undefined;
    if (!live || !rpcProcess) {
      return undefined;
    }

    const response = await rpcProcess.send(command);
    if (shouldRefreshSessionMetadata(command)) {
      await this.syncInstanceRecord(live);
    }
    return response;
  }

  async shutdown(): Promise<void> {
    for (const instanceId of this.liveInstances.keys()) {
      await this.stopInstance(instanceId);
    }
  }
}

export const supervisor = new ServerSupervisor();

/** Called by `serve`: importing this module must not mutate the Radius singleton. */
export function wireRadiusPresence(): void {
  radiusPresence.setCoordinator({
    getLiveInstance(instanceId) {
      return supervisor.getLiveInstance(instanceId);
    },
    listLiveInstances() {
      return supervisor.listLiveInstances();
    },
    updateInstance(instance) {
      supervisor.updateInstance(instance);
    },
  });
}
