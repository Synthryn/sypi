import { describe, expect, it } from "vitest";
import { segmentUnicode } from "@sytui/core";
import { TextInputController } from "../src/index.ts";

function dispatch(controller: TextInputController, key: string): void {
  const result = controller.dispatch({ kind: "keyboard", key });
  if (!result.ok) throw new Error(result.error.code);
}

function insert(controller: TextInputController, text: string): void {
  const result = controller.dispatch({ kind: "command", commandId: "input.insert", text });
  if (!result.ok) throw new Error(result.error.code);
}

function boundaries(value: string): readonly number[] {
  const result = segmentUnicode({ text: value });
  if (!result.ok) throw new Error(result.error.code);
  return [0, ...result.value.clusters.map((cluster) => cluster.sourceEnd)];
}

function cursorPath(controller: TextInputController): readonly number[] {
  dispatch(controller, "Home");
  const path = [controller.snapshot.cursor];
  while (controller.snapshot.cursor < controller.snapshot.value.length) {
    dispatch(controller, "ArrowRight");
    path.push(controller.snapshot.cursor);
  }
  return path;
}

const MIXED_EDIT_ATOMS = [
  "a",
  "e\u0301",
  "😀",
  "👨‍👩‍👧‍👦",
  "🇺🇸",
  "क्",
  "ष",
  "中",
  "\u200d",
  "x",
  "\r\n",
  "\r",
  "\n",
  "\u0001",
  "\u0600",
  "\u0915",
  "\u094d",
  "\u0937",
  "🇨",
];

function runMixedEdits(): { readonly value: string; readonly cursors: readonly number[] } {
  let state = "a😀e\u0301👨‍👩‍👧‍👦🇺🇸क् ष中";
  const controller = new TextInputController({ value: state, maxLength: 65_536 });
  let seed = 0x12345678;
  for (let operation = 0; operation < 20_000; operation += 1) {
    seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
    const path = boundaries(state);
    const boundary = path[seed % path.length] ?? 0;
    dispatch(controller, "Home");
    for (let index = 0; index < path.indexOf(boundary); index += 1) {
      dispatch(controller, "ArrowRight");
    }
    const kind = seed % 4;
    if (kind === 0 || kind === 1) {
      seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
      const text = MIXED_EDIT_ATOMS[seed % MIXED_EDIT_ATOMS.length] ?? "x";
      insert(controller, text);
      state = `${state.slice(0, boundary)}${text}${state.slice(boundary)}`;
    } else if (kind === 2 && boundary < state.length) {
      dispatch(controller, "Delete");
      const end = path[path.indexOf(boundary) + 1] ?? state.length;
      state = `${state.slice(0, boundary)}${state.slice(end)}`;
    } else if (kind === 3 && boundary > 0) {
      dispatch(controller, "Backspace");
      const start = path[path.indexOf(boundary) - 1] ?? 0;
      state = `${state.slice(0, start)}${state.slice(boundary)}`;
    }
    if (controller.snapshot.value !== state) {
      throw new Error("incremental edit changed text outside the requested grapheme");
    }
    if (!sameNumbers(cursorPath(controller), boundaries(state))) {
      throw new Error("incremental boundaries differ from full segmentation");
    }
  }
  return { value: controller.snapshot.value, cursors: cursorPath(controller) };
}

function sameNumbers(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

describe("incremental boundaries", () => {
  it("matches full segmentation across mixed edits", () => {
    const result = runMixedEdits();
    expect(result.cursors).toEqual(boundaries(result.value));
  }, 15_000);
});
