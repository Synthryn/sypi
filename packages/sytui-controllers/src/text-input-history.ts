import type { TextInputViewport } from "./text-input-viewport.ts";
import type { TextInputComposition } from "./text-input-composition.ts";
import { ControllerInputError, isFiniteInteger, success, type ControllerResult } from "./shared.ts";

export const MAX_TEXT_INPUT_HISTORY = 512;
export const MAX_TEXT_INPUT_HISTORY_BYTES = 16 * 1024 * 1024;

export interface TextHistory {
  readonly value: string;
  readonly cursor: number;
  readonly anchor: number;
  readonly focused: boolean;
  readonly viewport: TextInputViewport;
}

export interface TextHistoryMove {
  readonly state: TextHistory;
  readonly rollback: () => void;
}

export interface ActiveTextInputComposition extends TextInputComposition {
  readonly baseValue: string;
  readonly baseCursor: number;
  readonly baseAnchor: number;
  readonly baseFocused: boolean;
  readonly baseViewport: TextInputViewport;
}

export function textHistoryState(
  value: string,
  cursor: number,
  anchor: number,
  focused: boolean,
  viewport: TextInputViewport,
): TextHistory {
  return Object.freeze({ value, cursor, anchor, focused, viewport });
}

export class TextInputHistory {
  readonly maxHistory: number;
  readonly maxHistoryBytes: number;
  #undo: TextHistory[] = [];
  #redo: TextHistory[] = [];
  #undoBytes = 0;
  #redoBytes = 0;

  constructor(maxHistory = MAX_TEXT_INPUT_HISTORY, maxHistoryBytes = MAX_TEXT_INPUT_HISTORY_BYTES) {
    if (!isFiniteInteger(maxHistory) || maxHistory < 1 || maxHistory > MAX_TEXT_INPUT_HISTORY) {
      throw new ControllerInputError(`maxHistory must be between 1 and ${MAX_TEXT_INPUT_HISTORY}`);
    }
    if (
      !Number.isSafeInteger(maxHistoryBytes) ||
      maxHistoryBytes < 1 ||
      maxHistoryBytes > MAX_TEXT_INPUT_HISTORY_BYTES
    ) {
      throw new ControllerInputError(
        `maxHistoryBytes must be between 1 and ${MAX_TEXT_INPUT_HISTORY_BYTES}`,
      );
    }
    this.maxHistory = maxHistory;
    this.maxHistoryBytes = maxHistoryBytes;
  }

  get canUndo(): boolean {
    return this.#undo.length > 0;
  }

  get canRedo(): boolean {
    return this.#redo.length > 0;
  }

  get bytes(): number {
    return this.#undoBytes + this.#redoBytes;
  }

  undo<Value>(
    current: TextHistory,
    unchanged: Value,
    restore: (state: TextHistory) => ControllerResult<Value>,
  ): ControllerResult<Value> {
    const move = this.takeUndo(current);
    if (move === undefined) return success(unchanged);
    const restored = restore(move.state);
    if (!restored.ok) move.rollback();
    return restored;
  }

  redo<Value>(
    current: TextHistory,
    unchanged: Value,
    restore: (state: TextHistory) => ControllerResult<Value>,
  ): ControllerResult<Value> {
    const move = this.takeRedo(current);
    if (move === undefined) return success(unchanged);
    const restored = restore(move.state);
    if (!restored.ok) move.rollback();
    return restored;
  }

  pushUndo(state: TextHistory, clearRedo = true): void {
    this.#undo.push(state);
    this.#undoBytes += historyByteLength(state);
    this.trim(this.#undo, "undo");
    if (clearRedo) {
      this.#redo = [];
      this.#redoBytes = 0;
    }
  }

  takeUndo(current: TextHistory): TextHistoryMove | undefined {
    const backup = this.backup();
    const state = this.#undo.pop();
    if (state === undefined) return undefined;
    this.#undoBytes -= historyByteLength(state);
    this.pushRedo(current);
    return this.move(state, backup);
  }

  takeRedo(current: TextHistory): TextHistoryMove | undefined {
    const backup = this.backup();
    const state = this.#redo.pop();
    if (state === undefined) return undefined;
    this.#redoBytes -= historyByteLength(state);
    this.pushUndo(current, false);
    return this.move(state, backup);
  }

  private pushRedo(state: TextHistory): void {
    this.#redo.push(state);
    this.#redoBytes += historyByteLength(state);
    this.trim(this.#redo, "redo");
  }

  private trim(stack: TextHistory[], direction: "undo" | "redo"): void {
    let bytes = direction === "undo" ? this.#undoBytes : this.#redoBytes;
    while (stack.length > this.maxHistory || bytes > this.maxHistoryBytes) {
      const removed = stack.shift();
      if (removed === undefined) break;
      bytes -= historyByteLength(removed);
    }
    if (direction === "undo") this.#undoBytes = bytes;
    else this.#redoBytes = bytes;
  }

  private backup(): HistoryBackup {
    return {
      undo: this.#undo.slice(),
      redo: this.#redo.slice(),
      undoBytes: this.#undoBytes,
      redoBytes: this.#redoBytes,
    };
  }

  private move(state: TextHistory, backup: HistoryBackup): TextHistoryMove {
    return {
      state,
      rollback: () => {
        this.#undo = backup.undo;
        this.#redo = backup.redo;
        this.#undoBytes = backup.undoBytes;
        this.#redoBytes = backup.redoBytes;
      },
    };
  }
}

interface HistoryBackup {
  readonly undo: TextHistory[];
  readonly redo: TextHistory[];
  readonly undoBytes: number;
  readonly redoBytes: number;
}

function historyByteLength(state: TextHistory): number {
  let bytes = 0;
  for (let index = 0; index < state.value.length; index += 1) {
    const code = state.value.charCodeAt(index);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < state.value.length) {
      const next = state.value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}
