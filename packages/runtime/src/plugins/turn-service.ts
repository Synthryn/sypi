import { isDeepStrictEqual } from "node:util";
import type {
  LoopInput,
  PluginTurnEffectSpec,
  PluginTurnEffectValue,
  ToolTarget,
  ToolOffer,
} from "../../../protocol/src/plugin-customization-contract.ts";
import type {
  PluginHostEffectSpec,
  PluginHostJson,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { ModelRole } from "../../../protocol/src/model-controls.ts";
import { EffectRefusal, type EffectBackend, type EffectBackendContext } from "./effects.ts";

export interface RuntimeTurnService {
  readonly snapshot: LoopInput;
  /** Admitted legacy bindings remain dispatchable, not publishable, after withdrawal. */
  readonly retainedTools?: readonly ToolOffer[];
  readonly effectsAllowed?: () => boolean;
  model(
    effect: Extract<PluginTurnEffectSpec, { kind: "model.request" }>,
    signal: AbortSignal,
  ): Promise<PluginTurnEffectValue>;
  tool(
    effect: Extract<PluginTurnEffectSpec, { kind: "tool.call" }>,
    signal: AbortSignal,
  ): Promise<PluginTurnEffectValue>;
}
/** Summed over a submitted turn's model calls; a call with no price makes `unpriced` true. */
export type TurnUsage = { tokens: number; costUsd: number; unpriced: boolean };
/** What a package's submitted turn answers: its text and what its model calls used. */
export type SubmittedTurn = { readonly text: string; readonly usage: Readonly<TurnUsage> };
/** Only an admitted loop operation can reach its frozen model/tool bindings. */
export class PluginTurnBackend implements EffectBackend {
  readonly capMs = 120000;
  private readonly originals = new Map<
    string,
    {
      profileId: string;
      configRevision: string;
      read(
        effect: Extract<PluginHostEffectSpec, { kind: "original.read" }>,
      ): Promise<PluginHostJson>;
    }
  >();
  bindOriginals(
    runId: string,
    profileId: string,
    configRevision: string,
    read: (
      effect: Extract<PluginHostEffectSpec, { kind: "original.read" }>,
    ) => Promise<PluginHostJson>,
  ): () => void {
    if (this.originals.has(runId)) throw new EffectRefusal("occurrence-conflict");
    const source = { profileId, configRevision, read };
    this.originals.set(runId, source);
    return () => {
      if (this.originals.get(runId) === source) this.originals.delete(runId);
    };
  }
  private readonly submissions = new Map<
    string,
    (
      text: string,
      signal: AbortSignal,
      role: ModelRole | undefined,
      usage: TurnUsage,
    ) => Promise<SubmittedTurn>
  >();
  bindSubmission(
    operationId: string,
    submit: (
      text: string,
      signal: AbortSignal,
      role: ModelRole | undefined,
      /** The turn adds to this as it goes, so a turn that fails or times out is still counted. */
      usage: TurnUsage,
    ) => Promise<SubmittedTurn>,
  ): () => void {
    this.submissions.set(operationId, submit);
    return () => this.submissions.delete(operationId);
  }
  private readonly turns = new Map<
    string,
    {
      service: RuntimeTurnService;
      modelCalls: number;
      toolCalls: number;
      calls: Set<string>;
      busy: boolean;
    }
  >();
  bind(operationId: string, service: RuntimeTurnService): () => void {
    if (this.turns.has(operationId)) throw new EffectRefusal("occurrence-conflict");
    this.turns.set(operationId, {
      service,
      modelCalls: 0,
      toolCalls: 0,
      calls: new Set(),
      busy: false,
    });
    return () => {
      this.turns.delete(operationId);
    };
  }
  async prepare(effect: PluginHostEffectSpec, context: EffectBackendContext) {
    if (effect.kind === "original.read") {
      const source = context.occurrence.runId
        ? this.originals.get(context.occurrence.runId)
        : undefined;
      if (
        !source ||
        source.profileId !== context.occurrence.instance.profileId ||
        source.configRevision !== context.occurrence.configRevision
      )
        throw new EffectRefusal("not-authorized");
      return {
        dispatch: async () => {
          context.assertCurrent();
          const value = await source.read(effect);
          context.assertCurrent();
          return value;
        },
        release() {},
      };
    }
    if (effect.kind === "model.submit") {
      const submit = context.occurrence.operationId
        ? this.submissions.get(context.occurrence.operationId)
        : undefined;
      if (
        !submit ||
        context.occurrence.purpose !== "invocation" ||
        effect.admission !== "read-only"
      )
        throw new EffectRefusal("not-authorized");
      const usage: TurnUsage = { tokens: 0, costUsd: 0, unpriced: false };
      return {
        dispatch: async () => {
          context.assertCurrent();
          return await submit(effect.text, context.signal, effect.role, usage);
        },
        partial: () => ({ usage: { ...usage } }),
        release() {},
      };
    }
    if (effect.kind !== "model.request" && effect.kind !== "tool.call")
      throw new EffectRefusal("unavailable");
    const turn = context.occurrence.operationId
      ? this.turns.get(context.occurrence.operationId)
      : undefined;
    if (!turn || effect.turnId !== turn.service.snapshot.turnId)
      throw new EffectRefusal("stale-scope");
    const selected = (target: ToolTarget) =>
      turn.service.snapshot.tools.some((offer) => isDeepStrictEqual(offer.target, target));
    if (effect.kind === "model.request") {
      if (
        effect.contextRevision !== turn.service.snapshot.contextRevision ||
        effect.tools.some((target) => !selected(target)) ||
        new Set(effect.tools.map((target) => JSON.stringify(target))).size !==
          effect.tools.length ||
        effect.options.maxOutputTokens > turn.service.snapshot.model.options.maxOutputTokens ||
        (effect.options.effort !== null &&
          !turn.service.snapshot.model.options.effort.includes(effect.options.effort))
      )
        throw new EffectRefusal("revision-conflict");
    } else if (
      !selected(effect.tool) &&
      !turn.service.retainedTools?.some((offer) => isDeepStrictEqual(offer.target, effect.tool))
    )
      throw new EffectRefusal("revision-conflict");
    return {
      dispatch: async (): Promise<PluginHostJson> => {
        context.assertCurrent();
        if (turn.busy) throw new EffectRefusal("occurrence-conflict");
        const kind = effect.kind === "model.request" ? "modelCalls" : "toolCalls";
        if (
          turn[kind] >= turn.service.snapshot.limits[kind] ||
          (effect.kind === "tool.call" && turn.calls.has(effect.callId))
        )
          throw new EffectRefusal("limit-exceeded");
        turn[kind]++;
        if (effect.kind === "tool.call") turn.calls.add(effect.callId);
        turn.busy = true;
        try {
          return (await (effect.kind === "model.request"
            ? turn.service.model(effect, context.signal)
            : turn.service.tool(effect, context.signal))) as unknown as PluginHostJson;
        } finally {
          turn.busy = false;
        }
      },
      release() {},
    };
  }
}
