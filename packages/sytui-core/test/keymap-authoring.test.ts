import { describe, expect, it } from "vitest";

import {
  compileKeymap,
  formatCommandConflict,
  formatKeySignature,
  formatKeySequence,
  MAX_KEYMAP_LAYERS,
  parseKeySequence,
  type InteractionResult,
} from "../src/index.ts";

function valueOf<T>(result: InteractionResult<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function firstOf<T>(values: readonly T[]): T {
  const value = values[0];
  if (value === undefined) throw new Error("missing test value");
  return value;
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
    expect(parseKeySequence("ctrl+k>ctrl+c")).toMatchObject({
      ok: true,
      value: [
        { key: "k", modifiers: ["control"] },
        { key: "c", modifiers: ["control"] },
      ],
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
    expect(value.inspect()).toEqual(value.inspection);
  });

  it("recomputes inspection against a caller-owned context", () => {
    const compiled = compileKeymap([
      {
        id: "editor.only",
        title: "editor-only action",
        source: "focused-component",
        focusScopeId: "editor",
        contextPredicate: (context) => context.values?.mode === "edit",
        keys: "ctrl+e",
      },
    ]);
    const value = valueOf(compiled);
    const inspection = value.inspect({
      focusedNodeId: null,
      modalScopeId: null,
      focusScopeId: "editor",
      selectedNodeIds: [],
      inputRoute: "keyboard",
      values: { mode: "view" },
    });
    expect(inspection.legend).toEqual([
      expect.objectContaining({ commandId: "editor.only", active: false }),
    ]);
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

  it("accepts explicit named layers without requiring repeated layer metadata", () => {
    const compiled = compileKeymap({
      layers: [
        {
          id: "global",
          commands: [
            {
              id: "app.help",
              title: "show help",
              source: "application",
              keys: "?",
            },
          ],
        },
        {
          id: "editor",
          commands: [
            {
              id: "editor.save",
              title: "save file",
              source: "focused-component",
              keys: "ctrl+s",
            },
          ],
        },
      ],
    });
    expect(compiled).toMatchObject({ ok: true });
    const value = valueOf(compiled);
    expect(value.inspection.layers.map((layer) => layer.id)).toEqual(["editor", "global"]);
    expect(value.inspection.layers[0]?.commandIds).toEqual(["editor.save"]);
  });

  it("can reject ambiguous exact/prefix routes at admission", () => {
    const routes = [
      {
        id: "leader.open",
        title: "open palette",
        source: "application" as const,
        keys: "ctrl+k ctrl+p",
      },
      {
        id: "leader.toggle",
        title: "toggle palette",
        source: "application" as const,
        keys: "ctrl+k",
      },
    ];
    expect(compileKeymap(routes)).toMatchObject({
      ok: true,
      value: { inspection: { diagnostics: [{ kind: "prefix" }] } },
    });
    expect(compileKeymap(routes, { prefixConflicts: "reject" })).toMatchObject({
      ok: false,
      error: { code: "interaction-command-conflict" },
    });
    const diagnostic = firstOf(valueOf(compileKeymap(routes)).inspection.diagnostics);
    expect(formatCommandConflict(diagnostic)).toContain("prefix Ctrl+K");
    expect(formatKeySignature("control+k>p")).toBe("Ctrl+K P");
    expect(formatKeySignature("control+k>p>q>r>s>t>u>v>z")).toBe("?");
  });

  it("fails closed for hostile runtime values and layer budgets", () => {
    expect(
      compileKeymap({
        layers: Array.from({ length: MAX_KEYMAP_LAYERS + 1 }, (_, index) => ({
          id: `layer.${index}`,
          commands: [],
        })),
      }),
    ).toMatchObject({ ok: false });
    expect(
      compileKeymap(
        {
          layers: [
            { id: "global", commands: [] },
            { id: "editor", commands: [] },
          ],
        },
        { maxLayers: 1 },
      ),
    ).toMatchObject({ ok: false });
  });
});
