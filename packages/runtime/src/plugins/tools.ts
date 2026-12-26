import { randomUUID } from "node:crypto";
import type { PluginSelector } from "../../../protocol/src/plugin-customization-contract.ts";
import type { OriginalStore } from "../artifacts/originals.ts";
import type { JournalEffect } from "../storage/journal.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type {
  PluginHostScope,
  PluginHostJson,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { SelectedMcpTool } from "../agent/file-turn-core.ts";
import type { CommandOwner, PluginCommandDispatcher } from "./dispatch.ts";
import {
  captureContributionToolMetadata,
  type ContributionToolBinding,
} from "./contribution-registry.ts";
import type { PluginInvocationResult } from "./process-host.ts";
import { EffectRefusal } from "./effects.ts";
import { withDelegationNote } from "./delegation-note.ts";

/** A plugin tool is not an MCP server and never inherits MCP consent. */
export interface SelectedPluginTool {
  readonly plugin: ContributionToolBinding;
  readonly alias: string;
  readonly execution: SelectedMcpTool["execution"];
  readonly entry: { readonly descriptor: ControlObject };
  readonly catalogue: { readonly entries: readonly SelectedPluginTool["entry"][] };
  readonly authorizeInvocation: () => boolean;
  /** `callId` is the model's call id: the tool may call other tools of the run under it. */
  invoke(
    arguments_: ControlObject,
    signal?: AbortSignal,
    callId?: string,
    onDispatched?: () => void,
  ): Promise<PluginInvocationResult>;
  /** Keeps the call and its result as the effect's original so the saved transcript can show the card. */
  retain(effect: JournalEffect, operation: ControlObject, value: ControlValue): Promise<void>;
  /**
   * Keeps why a call did not complete, so the saved transcript shows its name and reason: "failed"
   * when it provably never ran, "unknown" when it may have.
   */
  retainFailure(
    effect: JournalEffect,
    operation: ControlObject,
    outcome: "failed" | "unknown",
    reason: string,
  ): Promise<void>;
}
export type SelectedModelTool = SelectedMcpTool | SelectedPluginTool;

export function selectPluginTools(input: {
  dispatcher: PluginCommandDispatcher;
  selectors: readonly PluginSelector[];
  scope: PluginHostScope;
  owner: CommandOwner;
  bindings?: readonly { readonly registrationId: string; readonly revision: string }[];
  /** Where a completed call's result is kept for the transcript; absent means it is not kept. */
  originals?: OriginalStore;
}): readonly SelectedPluginTool[] {
  if (
    new Set(
      input.selectors.map((selector) =>
        JSON.stringify([selector.origin, selector.packageId, selector.contributionId]),
      ),
    ).size !== input.selectors.length
  )
    throw new TypeError("duplicate selected plugin tool");
  const records = input.dispatcher
    .contributionsForRun(input.owner, input.scope.runId, input.scope.generation)
    .filter(
      (record) =>
        record.descriptor.kind === "tool" &&
        (!input.bindings ||
          input.bindings.some(
            (binding) =>
              binding.registrationId === record.registrationId &&
              binding.revision === record.revision,
          )) &&
        input.selectors.some(
          (selector) =>
            selector.origin === record.key.origin &&
            selector.packageId === record.key.packageId &&
            selector.contributionId === record.key.contributionId,
        ),
    );
  const selection = captureContributionToolMetadata(
    randomUUID(),
    input.scope,
    { revision: "model-tools-v1", maxBytes: 64, maxTools: 32 },
    records,
  );
  if (!selection) throw new TypeError("plugin tool selection is invalid");
  return Object.freeze(
    selection.bindings.map((binding): SelectedPluginTool => {
      const entry = Object.freeze({
        descriptor: {
          name: binding.key.contributionId,
          description: withDelegationNote(binding.key, binding.description),
          inputSchema: binding.inputSchema,
        },
      });
      const current = () =>
        input.dispatcher.toolRecord(input.owner, input.scope.runId, {
          registrationId: binding.registrationId,
          expectedRevision: binding.registrationRevision,
        }) !== undefined;
      return Object.freeze({
        plugin: binding,
        alias: binding.alias,
        execution: {
          profileId: input.owner.profileId,
          runId: input.scope.runId,
          generation: input.scope.generation,
          configRevision: input.owner.configRevision,
        },
        entry,
        catalogue: {
          get entries() {
            return current() ? [entry] : [];
          },
        },
        authorizeInvocation: current,
        invoke: async (
          arguments_: ControlObject,
          signal?: AbortSignal,
          callId?: string,
          onDispatched?: () => void,
        ): Promise<PluginInvocationResult> => {
          try {
            return await input.dispatcher.invokeTool(
              {
                registrationId: binding.registrationId,
                expectedRevision: binding.registrationRevision,
              },
              arguments_ as PluginHostJson,
              input.owner,
              input.scope.runId,
              signal,
              callId,
              onDispatched,
            );
          } catch (error) {
            if (error instanceof EffectRefusal) {
              // Only an authority refusal is a policy denial; the rest are failures the model can act on.
              if (error.kind === "not-authorized") return { status: "cancelled" };
              return {
                status: "failed",
                effects: "none",
                reason:
                  error.kind === "undeclared-contribution"
                    ? "The arguments do not match the tool's input schema"
                    : error.message,
              };
            }
            throw error;
          }
        },
        retain: async (effect: JournalEffect, operation: ControlObject, value: ControlValue) => {
          try {
            await input.originals?.capture(effect, {
              operation,
              result: { status: "completed", operation: "plugin-tool", value },
            });
          } catch {
            // The card is a convenience; the model still gets the result.
          }
        },
        retainFailure: async (
          effect: JournalEffect,
          operation: ControlObject,
          outcome: "failed" | "unknown",
          reason: string,
        ) => {
          try {
            await input.originals?.capture(effect, {
              operation,
              result:
                outcome === "failed"
                  ? { status: "failed", operation: "plugin-tool", reason }
                  : {
                      status: "partial",
                      captureStatus: "partial",
                      operation: "plugin-tool",
                      reason,
                    },
            });
          } catch {
            // The card is a convenience; the model still hears the outcome.
          }
        },
      });
    }),
  );
}
