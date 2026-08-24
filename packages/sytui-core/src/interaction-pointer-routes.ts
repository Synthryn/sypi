import {
  type CommandContext,
  type CommandDefinition,
  type NodeId,
  type PointerButton,
  type PointerGesture,
  type StoredCommand,
  pointerSignature,
} from "./interaction-shared.ts";

export function hasPointerRoute(
  storedCommands: Iterable<StoredCommand>,
  gesture: PointerGesture,
  button: PointerButton,
  targetId: NodeId | null,
  context: CommandContext,
  isAllowed: (definition: CommandDefinition, context: CommandContext) => boolean,
): boolean {
  const signature = pointerSignature({ gesture, button });
  for (const stored of storedCommands) {
    const definition = stored.definition;
    if (
      definition.disabled === true ||
      !isAllowed(definition, context) ||
      (definition.targetId !== undefined && definition.targetId !== targetId) ||
      !stored.pointer.includes(signature)
    ) {
      continue;
    }
    return true;
  }
  return false;
}
