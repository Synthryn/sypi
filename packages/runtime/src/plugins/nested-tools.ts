import type {
  PluginHostEffectSpec,
  PluginHostJson,
  PluginHostToolCatalogValue,
  PluginHostToolNestedValue,
} from "../../../protocol/src/plugin-host-contract.ts";
import { EffectRefusal, type EffectBackend, type EffectBackendContext } from "./effects.ts";

/** The package that is asking; its own model tools never appear in what it sees or may call. */
export interface NestedCaller {
  readonly origin: string;
  readonly packageId: string;
}
/** The tools of one run, as the run itself offers them to the model. */
export interface ToolSurface {
  catalog(caller: NestedCaller): Promise<{
    readonly selected: boolean;
    readonly tools: PluginHostToolCatalogValue["tools"];
  }>;
  call(request: {
    readonly caller: NestedCaller;
    readonly name: string;
    readonly argumentsJson: string;
    /** Names the nested call in the transcript: its parent's call id, `::`, a number. */
    readonly callId: string;
    readonly signal: AbortSignal;
  }): Promise<PluginHostToolNestedValue>;
}

/** Most nested calls one top-level tool call may make (nesting is one level deep), and most it may have running at once. */
export const MAX_NESTED_CALLS = 128;
export const MAX_NESTED_ACTIVE = 8;
/** One frame carries a catalog; this leaves room for the frame's envelope. */
const CATALOG_BYTES = 56_000;
const MAX_RUNS = 32;

const runs = new Map<string, ToolSurface>();
/** Makes a run's tools reachable to its packages until the run ends. */
export function exposeToolSurface(runId: string, surface: ToolSurface): () => void {
  runs.set(runId, surface);
  // A run that never reports its end must not pin its journal for ever.
  for (const old of runs.keys()) {
    if (runs.size <= MAX_RUNS) break;
    runs.delete(old);
  }
  return () => {
    if (runs.get(runId) === surface) runs.delete(runId);
  };
}

interface Call {
  readonly parentCallId: string;
  readonly signal: AbortSignal;
  made: number;
  active: number;
}

/** Lets a package's tool call, or its request hook, see and call the tools of its own run. */
export class NestedToolBackend implements EffectBackend {
  readonly capMs = 120_000;
  private readonly calls = new Map<string, Call>();

  /** Binds the running tool call `operationId`; nested calls end with it. */
  bindCall(operationId: string, parentCallId: string, parent: AbortSignal | undefined): () => void {
    const controller = new AbortController();
    const stop = () => controller.abort();
    parent?.addEventListener("abort", stop, { once: true });
    if (parent?.aborted) stop();
    this.calls.set(operationId, { parentCallId, signal: controller.signal, made: 0, active: 0 });
    return () => {
      parent?.removeEventListener("abort", stop);
      controller.abort();
      this.calls.delete(operationId);
    };
  }

  async prepare(effect: PluginHostEffectSpec, context: EffectBackendContext) {
    if (effect.kind !== "tool.catalog" && effect.kind !== "tool.nested")
      throw new EffectRefusal("unavailable");
    const { runId, operationId, instance } = {
      runId: context.occurrence.runId,
      operationId: context.occurrence.operationId,
      instance: context.occurrence.instance,
    };
    const surface = runId ? runs.get(runId) : undefined;
    if (!surface) throw new EffectRefusal("unavailable");
    const caller: NestedCaller = {
      origin: instance.package.origin,
      packageId: instance.package.id,
    };
    if (effect.kind === "tool.catalog")
      return {
        dispatch: async (): Promise<PluginHostJson> => {
          context.assertCurrent();
          const seen = await surface.catalog(caller);
          context.assertCurrent();
          let size = 0;
          const tools = seen.tools.slice(0, 128).filter((tool) => {
            size += Buffer.byteLength(JSON.stringify(tool));
            return size <= CATALOG_BYTES;
          });
          return {
            selected: seen.selected,
            tools: tools as unknown as PluginHostJson,
            omitted: seen.tools.length - tools.length,
          };
        },
        release() {},
      };
    // Only a tool call in progress may call tools: a command, hook or view has no call to nest under.
    const call = operationId ? this.calls.get(operationId) : undefined;
    // A nested call has `::` in its id; it may not nest again, so one top-level call owns the one budget below.
    if (
      !call ||
      call.parentCallId.includes("::") ||
      context.occurrence.purpose !== "invocation" ||
      context.occurrence.hook
    )
      throw new EffectRefusal("not-authorized");
    return {
      dispatch: async (): Promise<PluginHostJson> => {
        context.assertCurrent();
        if (call.signal.aborted) throw new EffectRefusal("stale-scope");
        if (call.made >= MAX_NESTED_CALLS || call.active >= MAX_NESTED_ACTIVE)
          throw new EffectRefusal("limit-exceeded");
        const callId = `${call.parentCallId}::${++call.made}`;
        call.active++;
        try {
          return (await surface.call({
            caller,
            name: effect.name,
            argumentsJson: effect.argumentsJson,
            callId,
            signal: AbortSignal.any([context.signal, call.signal]),
          })) as unknown as PluginHostJson;
        } finally {
          call.active--;
        }
      },
      release() {},
    };
  }
}
