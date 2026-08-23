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
  #undo: HistoryEntry[] = [];
  #redo: HistoryEntry[] = [];
  #undoBytes = 0;
  #redoBytes = 0;
  #nextSequence = 0n;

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
    const entry = this.entry(state);
    this.#undo.push(entry);
    this.#undoBytes += entry.bytes;
    if (clearRedo) {
      this.#redo = [];
      this.#redoBytes = 0;
    }
    this.trim();
  }

  takeUndo(current: TextHistory): TextHistoryMove | undefined {
    const backup = this.backup();
    const entry = this.#undo.pop();
    if (entry === undefined) return undefined;
    this.#undoBytes -= entry.bytes;
    this.pushRedo(current);
    return this.move(entry.state, backup);
  }

  takeRedo(current: TextHistory): TextHistoryMove | undefined {
    const backup = this.backup();
    const entry = this.#redo.pop();
    if (entry === undefined) return undefined;
    this.#redoBytes -= entry.bytes;
    this.pushUndo(current, false);
    return this.move(entry.state, backup);
  }

  private pushRedo(state: TextHistory): void {
    const entry = this.entry(state);
    this.#redo.push(entry);
    this.#redoBytes += entry.bytes;
    this.trim();
  }

  private trim(): void {
    while (this.#undo.length > this.maxHistory) this.dropOldest(this.#undo, "undo");
    while (this.#redo.length > this.maxHistory) this.dropOldest(this.#redo, "redo");
    while (this.bytes > this.maxHistoryBytes) {
      if (this.#undo.length === 0 && this.#redo.length === 0) break;
      if (this.#redo.length === 0) {
        this.dropOldest(this.#undo, "undo");
        continue;
      }
      if (this.#undo.length === 0) {
        this.dropOldest(this.#redo, "redo");
        continue;
      }
      const undo = this.#undo[0];
      const redo = this.#redo[0];
      if (undo === undefined || redo === undefined) break;
      if (undo.sequence < redo.sequence) this.dropOldest(this.#undo, "undo");
      else this.dropOldest(this.#redo, "redo");
    }
  }

  private dropOldest(stack: HistoryEntry[], direction: "undo" | "redo"): void {
    const removed = stack.shift();
    if (removed === undefined) return;
    if (direction === "undo") this.#undoBytes -= removed.bytes;
    else this.#redoBytes -= removed.bytes;
  }

  private entry(state: TextHistory): HistoryEntry {
    const entry = {
      bytes: historyByteLength(state),
      sequence: this.#nextSequence,
      state,
    } satisfies HistoryEntry;
    this.#nextSequence += 1n;
    return entry;
  }

  private backup(): HistoryBackup {
    return {
      undo: this.#undo.slice(),
      redo: this.#redo.slice(),
      undoBytes: this.#undoBytes,
      redoBytes: this.#redoBytes,
      nextSequence: this.#nextSequence,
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
        this.#nextSequence = backup.nextSequence;
      },
    };
  }
}

interface HistoryBackup {
  readonly undo: HistoryEntry[];
  readonly redo: HistoryEntry[];
  readonly undoBytes: number;
  readonly redoBytes: number;
  readonly nextSequence: bigint;
}

interface HistoryEntry {
  readonly bytes: number;
  readonly sequence: bigint;
  readonly state: TextHistory;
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
