import type {
  CommandContext,
  CommandInvocation,
  CommandRegistry,
  FocusManager,
  InteractionError,
  InteractionResult,
  KeyboardOutcome,
  PointerButton,
  PointerEventMetadata,
  PointerGesture,
  PointerOutcome,
} from "@sytui/core";
import type { InputParserEvent } from "./input-parser-types.ts";
import type {
  InputInteractionReceipt,
  InputInteractionRoute,
  InputInteractionViewport,
} from "./interaction-host.ts";

interface InteractionReceiptState {
  readonly terminalFocused: boolean;
  readonly viewport: InputInteractionViewport | null;
}

type InteractionReceiptArguments = [
  event: InputParserEvent,
  route: InputInteractionRoute,
  handled: boolean,
  targetId: bigint | null,
  command: CommandInvocation | null,
  keyboard: KeyboardOutcome | null,
  pointer?: PointerOutcome | null,
];

export function createInteractionReceipt(
  readState: () => InteractionReceiptState,
): (...args: InteractionReceiptArguments) => InteractionResult<InputInteractionReceipt> {
  return (event, route, handled, targetId, command, keyboard, pointer = null) => {
    const state = readState();
    return success(
      Object.freeze({
        command,
        event,
        handled,
        keyboard,
        pointer,
        route,
        targetId,
        terminalFocused: state.terminalFocused,
        viewport: state.viewport,
      }),
    );
  };
}

export function createCommandContext(
  focus: FocusManager,
  inputRoute: "keyboard" | "pointer",
): CommandContext {
  const state = focus.state;
  return {
    focusedNodeId: state.focusedNodeId,
    modalScopeId: state.modalScopeIds.at(-1) ?? null,
    selectedNodeIds: state.selectedNodeIds,
    inputRoute,
  };
}

export function dispatchPointerCommand(
  commands: CommandRegistry,
  focus: FocusManager,
  gesture: PointerGesture,
  button: PointerButton,
  ownerId: bigint | null,
  pointer: PointerEventMetadata,
): InteractionResult<CommandInvocation | null> {
  if (ownerId === null) return success(null);
  const command = commands.dispatch(
    { kind: "pointer", gesture, button, targetId: ownerId, pointer },
    createCommandContext(focus, "pointer"),
  );
  if (!command.ok && command.error.code === "interaction-command-missing") return success(null);
  return command;
}

export function dispatchInteractionBatch<Value>(
  events: readonly InputParserEvent[],
  dispatch: (event: InputParserEvent) => Value,
): readonly Value[] {
  return Object.freeze(events.map((event) => dispatch(event)));
}

export async function dispatchInteractionBatchAsync<Value>(
  events: readonly InputParserEvent[],
  dispatch: (event: InputParserEvent) => Promise<Value>,
): Promise<readonly Value[]> {
  const results: Value[] = [];
  for (const event of events) results.push(await dispatch(event));
  return Object.freeze(results);
}

export function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

export function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
