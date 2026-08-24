import { EditorCommandRegistry, type EditorCommandDispatch } from "./editor-commands.ts";
import { EditorCompletionController, type EditorCompletionRange } from "./editor-completion.ts";
import { EditorSearchController } from "./editor-search.ts";
import { type ControllerResult } from "./shared.ts";
import { type TextInputController, type TextInputSnapshot } from "./text-input.ts";

export interface EditorToolkitOptions {
  readonly search?: EditorSearchController;
  readonly completion?: EditorCompletionController;
  readonly commands?: EditorCommandRegistry;
}

/**
 * Composition root for editor tools. Search and completion mutate a supplied
 * TextInputController only through its public API, so history and lifecycle
 * guarantees remain owned by the input controller.
 */
export class EditorToolkit {
  readonly search: EditorSearchController;
  readonly completion: EditorCompletionController;
  readonly commands: EditorCommandRegistry;

  constructor(options: EditorToolkitOptions = {}) {
    this.search = options.search ?? new EditorSearchController();
    this.completion = options.completion ?? new EditorCompletionController();
    this.commands = options.commands ?? new EditorCommandRegistry();
  }

  replaceCurrent(
    controller: TextInputController,
    replacement: string,
  ): ControllerResult<TextInputSnapshot> {
    return this.search.replaceCurrent(controller, replacement);
  }

  replaceAll(
    controller: TextInputController,
    replacement: string,
  ): ControllerResult<TextInputSnapshot> {
    return this.search.replaceAll(controller, replacement);
  }

  acceptCompletion(
    controller: TextInputController,
    range?: EditorCompletionRange,
  ): ControllerResult<TextInputSnapshot> {
    return this.completion.accept(controller, range);
  }

  executeCommand(
    id: string,
    controller: TextInputController,
  ): ControllerResult<EditorCommandDispatch> {
    return this.commands.invoke(id, controller);
  }
}

export * from "./editor-search.ts";
export * from "./editor-completion.ts";
export * from "./editor-commands.ts";
export * from "./editor-tool-limits.ts";
