import { describe, expect, it } from "vitest";

import {
  compileKeymap,
  formatKeySequence,
  parseKeySequence,
  type InteractionResult,
} from "../src/index.ts";

function valueOf<T>(result: InteractionResult<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("bounded keymap authoring", () => {
  it("parses modifier aliases, leaders, and multi-stroke routes", () => {
    const parsed = parseKeySequence("<leader> f");
    expect(parsed).toMatchObject({
      ok: true,
      value: [
        { key: "space", modifiers: [] },
        { key: "f", modifiers: [] },
      ],
    });
    expect(formatKeySequence(valueOf(parsed))).toMatchObject({ ok: true, value: "Space F" });
    expect(parseKeySequence("ctrl+shift+p")).toMatchObject({
      ok: true,
      value: [{ key: "p", modifiers: ["control", "shift"] }],
    });
  });

  it("compiles commands through the same atomic conflict and limit path as dispatch", () => {
    const compiled = compileKeymap([
      {
        id: "palette.open",
        title: "open command palette",
        source: "application",
        keys: ["ctrl+p", "<leader> p"],
      },
      {
        id: "editor.save",
        title: "save file",
        source: "application",
        keys: "ctrl+s",
      },
    ]);
    expect(compiled.ok).toBe(true);
    const value = valueOf(compiled);
    expect(value.commands).toHaveLength(2);
    expect(value.inspection.legend[0]?.routes.length).toBeGreaterThan(0);
    expect(value.inspection.layers[0]?.bindings.length).toBe(3);
  });

  it("rejects duplicate equal-precedence routes before publishing any commands", () => {
    const compiled = compileKeymap([
      {
        id: "first",
        title: "first",
        source: "application",
        keys: "ctrl+x",
      },
      {
        id: "second",
        title: "second",
        source: "application",
        keys: "control+x",
      },
    ]);
    expect(compiled).toMatchObject({ ok: false, error: { code: "interaction-command-conflict" } });
  });

  it("fails closed for oversized or malformed routes", () => {
    expect(parseKeySequence(" ")).toMatchObject({ ok: false });
    expect(parseKeySequence("ctrl+unknownmodifier+x")).toMatchObject({ ok: false });
    expect(parseKeySequence("a a a a a a a a a")).toMatchObject({ ok: false });
  });
});
