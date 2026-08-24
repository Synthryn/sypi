import {
  ControllerInputError,
  describeCause,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerResult,
} from "./shared.ts";
import { type TextInputController, type TextInputSnapshot } from "./text-input.ts";
import {
  MAX_EDITOR_COMMAND_DESCRIPTION_LENGTH,
  MAX_EDITOR_COMMANDS,
  MAX_EDITOR_COMMAND_ID_LENGTH,
  MAX_EDITOR_COMMAND_LABEL_LENGTH,
} from "./editor-tool-limits.ts";

export interface EditorCommandDefinition {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

export interface EditorCommandContext {
  readonly commandId: string;
  readonly controller: TextInputController;
  readonly snapshot: TextInputSnapshot;
}

export type EditorCommandHandler = (
  context: EditorCommandContext,
) => void | ControllerResult<TextInputSnapshot>;

export interface EditorCommandRegistration extends EditorCommandDefinition {
  readonly handler: EditorCommandHandler;
}

export interface EditorCommandDispatch {
  readonly commandId: string;
  readonly changed: boolean;
  readonly snapshot: TextInputSnapshot;
}

export interface EditorCommandRegistryOptions {
  readonly maxCommands?: number;
  readonly commands?: readonly EditorCommandRegistration[];
}

/** Small, bounded command palette registry for application-owned editor actions. */
export class EditorCommandRegistry {
  readonly #maxCommands: number;
  readonly #handlers = new Map<string, EditorCommandHandler>();
  #definitions: readonly EditorCommandDefinition[] = Object.freeze([]);

  constructor(options: EditorCommandRegistryOptions = {}) {
    this.#maxCommands = validateCommandLimit(options.maxCommands ?? MAX_EDITOR_COMMANDS);
    for (const command of options.commands ?? []) {
      const registered = this.register(command);
      if (!registered.ok)
        throw new ControllerInputError(registered.error.received[0] ?? "invalid command");
    }
  }

  get definitions(): readonly EditorCommandDefinition[] {
    return this.#definitions;
  }

  register(command: EditorCommandRegistration): ControllerResult<EditorCommandDefinition> {
    const valid = validateCommand(command, "editor.command.register");
    if (!valid.ok) return valid;
    if (this.#handlers.has(valid.value.id)) {
      return failure(
        invalidInput("editor.command.register", valid.value.id, "a unique command ID"),
      );
    }
    if (this.#handlers.size >= this.#maxCommands) {
      return failure(
        invalidInput(
          "editor.command.register",
          String(this.#handlers.size + 1),
          `at most ${this.#maxCommands} commands`,
        ),
      );
    }
    this.#handlers.set(valid.value.id, command.handler);
    this.#definitions = Object.freeze([...this.#definitions, valid.value.definition]);
    return success(valid.value.definition);
  }

  unregister(id: string): ControllerResult<boolean> {
    const valid = validateCommandIdResult(id, "editor.command.unregister");
    if (!valid.ok) return valid;
    if (!this.#handlers.delete(valid.value)) return success(false);
    this.#definitions = Object.freeze(
      this.#definitions.filter((command) => command.id !== valid.value),
    );
    return success(true);
  }

  invoke(id: string, controller: TextInputController): ControllerResult<EditorCommandDispatch> {
    const valid = validateCommandIdResult(id, "editor.command.invoke");
    if (!valid.ok) return valid;
    const handler = this.#handlers.get(valid.value);
    if (handler === undefined) {
      return failure(invalidInput("editor.command.invoke", valid.value, "a registered command ID"));
    }
    const before = controller.snapshot;
    try {
      const result = handler(
        Object.freeze({ commandId: valid.value, controller, snapshot: before }),
      );
      if (result === undefined) {
        return success(
          Object.freeze({
            commandId: valid.value,
            changed: false,
            snapshot: controller.snapshot,
          }),
        );
      }
      if (!result.ok) return failure(result.error);
      if (result.value.kind !== "text-input") {
        return failure(
          invalidInput("editor.command.invoke", "invalid hook snapshot", "a text-input snapshot"),
        );
      }
      return success(
        Object.freeze({
          commandId: valid.value,
          changed: result.value !== before,
          snapshot: result.value,
        }),
      );
    } catch (cause: unknown) {
      return failure(
        invalidInput("editor.command.invoke", describeCause(cause), "a non-throwing command hook"),
      );
    }
  }
}

function validateCommandLimit(value: number): number {
  if (!isFiniteInteger(value) || value < 1 || value > MAX_EDITOR_COMMANDS) {
    throw new ControllerInputError(`maxCommands must be between 1 and ${MAX_EDITOR_COMMANDS}`);
  }
  return value;
}

function validateCommandIdResult(id: string, operation: string): ControllerResult<string> {
  if (typeof id !== "string" || id.length === 0 || id.length > MAX_EDITOR_COMMAND_ID_LENGTH) {
    return failure(
      invalidInput(
        operation,
        typeof id === "string" ? String(id.length) : typeof id,
        "a bounded command ID",
      ),
    );
  }
  return success(id);
}

function validateCommand(
  command: EditorCommandRegistration,
  operation: string,
): ControllerResult<{ readonly definition: EditorCommandDefinition; readonly id: string }> {
  if (command === null || typeof command !== "object") {
    return failure(invalidInput(operation, typeof command, "a bounded command registration"));
  }
  const id = validateCommandIdResult(command.id, operation);
  if (!id.ok) return id;
  if (typeof command.handler !== "function") {
    return failure(invalidInput(operation, "missing handler", "a command function"));
  }
  if (typeof command.label !== "string" || command.label.length === 0) {
    return failure(invalidInput(operation, "empty label", "a non-empty command label"));
  }
  if (command.label.length > MAX_EDITOR_COMMAND_LABEL_LENGTH) {
    return failure(
      invalidInput(
        operation,
        String(command.label.length),
        `a label within ${MAX_EDITOR_COMMAND_LABEL_LENGTH} UTF-16 units`,
      ),
    );
  }
  if (command.description !== undefined && typeof command.description !== "string") {
    return failure(invalidInput(operation, "non-text description", "a text description"));
  }
  if (
    command.description !== undefined &&
    command.description.length > MAX_EDITOR_COMMAND_DESCRIPTION_LENGTH
  ) {
    return failure(
      invalidInput(
        operation,
        String(command.description.length),
        `a description within ${MAX_EDITOR_COMMAND_DESCRIPTION_LENGTH} UTF-16 units`,
      ),
    );
  }
  const definition = Object.freeze({
    id: id.value,
    label: command.label,
    ...(command.description === undefined ? {} : { description: command.description }),
  });
  return success({ definition, id: id.value });
}
