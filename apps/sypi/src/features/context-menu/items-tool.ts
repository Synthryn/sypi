import type { ActionRegistry } from "../../actions/registry.ts";
import type { ToolKind } from "../../config/domains/tools.ts";
import { maskForDisplay, maskResultForDisplay } from "../../redaction.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectToolCall } from "../../state/selectors.ts";
import { ORIGINALS_OPEN, originalArgument } from "../originals/argument.ts";
import { filePathOf, kindOf, parseCall, prettyJson } from "../tool-cards/model.ts";
import { fill } from "../session-commands/model.ts";
import type { MenuEntry, TargetRef } from "./registry.ts";

/** A tool card as a menu target. */
export interface ToolTarget {
  readonly toolCallId: string;
}

type Entry = MenuEntry<ToolTarget>;

/** The kind of the card, and the file it is about (empty for a call that is not about one). */
export function toolFacts(
  client: ClientStore,
  target: TargetRef<ToolTarget>,
): { readonly kind: ToolKind; readonly file: string; readonly name: string } | undefined {
  const call = selectToolCall(client.get(), target.payload.toolCallId);
  if (call === undefined) return undefined;
  const kind = kindOf(call.name);
  return { kind, file: filePathOf(kind, parseCall(call.name, call.input)), name: call.name };
}

export function toolEntries(client: ClientStore, actions: ActionRegistry): readonly Entry[] {
  const call = (target: TargetRef<ToolTarget>) =>
    selectToolCall(client.get(), target.payload.toolCallId);
  return [
    {
      id: "tool.copyInput",
      target: "tool",
      icon: "copy",
      order: 0,
      label: (_, { config }) => config.contextMenu.toolCopyInput,
      when: (target) => (call(target)?.input ?? "") !== "",
      run(target, { copy, config }) {
        copy(maskForDisplay(prettyJson(call(target)?.input ?? "").text, config));
      },
    },
    {
      id: "tool.copyOutput",
      target: "tool",
      icon: "copy",
      order: 1,
      label: (_, { config }) => config.contextMenu.toolCopyOutput,
      when: (target) => (call(target)?.output ?? "") !== "",
      run(target, { copy, config }) {
        copy(maskResultForDisplay(call(target)?.output ?? "", config));
      },
    },
    {
      id: "tool.original",
      target: "tool",
      icon: "eye",
      order: 2,
      group: "more",
      label: (_, { config }) => config.contextMenu.toolOriginal,
      when: (target) =>
        call(target)?.original !== undefined && actions.get(ORIGINALS_OPEN) !== undefined,
      async run(target) {
        const original = call(target)?.original;
        if (original === undefined) return;
        const result = await actions.run(ORIGINALS_OPEN, originalArgument(original));
        if (!result.ok) throw new Error(result.reason);
      },
    },
    {
      id: "tool.rerun",
      target: "tool",
      icon: "refresh",
      order: 3,
      group: "more",
      label: (_, { config }) => config.contextMenu.toolRerun,
      when(target, { config }) {
        const facts = toolFacts(client, target);
        const kinds = config.contextMenu.rerunKinds.split(",").map((word) => word.trim());
        return (
          facts !== undefined &&
          kinds.includes(facts.kind) &&
          call(target)?.status !== "running" &&
          actions.get("session.send") !== undefined
        );
      },
      async run(target, { config }) {
        const found = call(target);
        if (found === undefined) return;
        const text = fill(config.contextMenu.rerunPrompt, {
          tool: found.name,
          input: maskForDisplay(found.input, config),
        });
        const result = await actions.run("session.send", text);
        if (!result.ok) throw new Error(result.reason);
      },
    },
  ];
}
