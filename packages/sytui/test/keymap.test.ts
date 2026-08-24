import { describe, expect, it } from "vitest";

import {
  compileKeymap,
  createApp,
  defineKeymap,
  formatCanonicalKeySequence,
  formatCommandConflict,
  formatKeySequence,
  formatKeySignature,
  parseKeySequence,
  staticSource,
  type SytuiCommandContext,
  type SytuiInteractionResult,
} from "../src/index.ts";

function valueOf<Value>(result: SytuiInteractionResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function compileTimeoutKeymap(timeoutMs: number | undefined) {
  return compileKeymap(
    [{ id: "palette.open", title: "open palette", source: "application", keys: "g g" }],
    timeoutMs === undefined ? {} : { timeoutMs },
  );
}

describe("public keymap facade", () => {
  it("shares one parser and display contract for legends and palettes", () => {
    const parsed = valueOf(parseKeySequence("<leader> f"));
    expect(parsed).toEqual([
      { key: "space", modifiers: [] },
      { key: "f", modifiers: [] },
    ]);
    expect(valueOf(formatKeySequence(parsed))).toBe("Space F");
    expect(formatKeySignature("control+k>p")).toBe("Ctrl+K P");
    expect(valueOf(formatCanonicalKeySequence("ctrl+k ctrl+p"))).toMatchObject({
      signature: "control+k>control+p",
      display: "Ctrl+K Ctrl+P",
    });
  });

  it("compiles named layers with precedence, disabled routes, conflicts, and timeout metadata", () => {
    const compiled = valueOf(
      compileKeymap(
        {
          layers: [
            {
              id: "global",
              commands: [
                {
                  id: "palette.open",
                  title: "open command palette",
                  source: "application",
                  keys: "ctrl+k ctrl+p",
                },
                {
                  id: "palette.disabled",
                  title: "disabled palette action",
                  source: "application",
                  keys: "ctrl+d",
                  disabled: true,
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
        },
        { timeoutMs: 2_500 },
      ),
    );

    expect(compiled.timeoutMs).toBe(2_500);
    expect(compiled.inspection.layers.map((layer) => layer.id)).toEqual(["editor", "global"]);
    expect(compiled.inspection.legend).toEqual(compiled.inspection.palette);
    expect(compiled.inspection.legend).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "palette.disabled", disabled: true }),
        expect.objectContaining({
          commandId: "palette.open",
          routes: [expect.objectContaining({ display: "Ctrl+K Ctrl+P", multiStroke: true })],
        }),
      ]),
    );
  });

  it("keeps timeout metadata bounded across public inspection views", () => {
    const cases: readonly Readonly<{
      readonly requestedTimeout: number | undefined;
      readonly expectedTimeout: number;
    }>[] = [
      { requestedTimeout: undefined, expectedTimeout: 1_000 },
      { requestedTimeout: 0, expectedTimeout: 0 },
      { requestedTimeout: 37.9, expectedTimeout: 37 },
      { requestedTimeout: Number.MAX_SAFE_INTEGER, expectedTimeout: 60_000 },
      { requestedTimeout: Number.NaN, expectedTimeout: 1_000 },
    ];

    for (const testCase of cases) {
      const compiled = valueOf(compileTimeoutKeymap(testCase.requestedTimeout));
      expect(compiled.timeoutMs).toBe(testCase.expectedTimeout);
      expect(compiled.inspection.timeoutMs).toBe(testCase.expectedTimeout);
      expect(compiled.inspect().timeoutMs).toBe(testCase.expectedTimeout);
    }
  });

  it("evaluates context predicates in inspection without poisoning the public result", () => {
    const compiled = valueOf(
      compileKeymap([
        {
          id: "editor.only",
          title: "editor-only action",
          source: "focused-component",
          focusScopeId: "editor",
          contextPredicate: (context) => context.values?.mode === "edit",
          keys: "ctrl+e",
        },
        {
          id: "leader.open",
          title: "open palette",
          source: "application",
          keys: "ctrl+k ctrl+p",
        },
        {
          id: "leader.toggle",
          title: "toggle palette",
          source: "application",
          keys: "ctrl+k",
        },
      ]),
    );
    const context: SytuiCommandContext = {
      focusedNodeId: null,
      modalScopeId: null,
      focusScopeId: "editor",
      selectedNodeIds: [],
      inputRoute: "keyboard",
      values: { mode: "view" },
    };
    const inspection = compiled.inspect(context);
    expect(inspection.legend).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "editor.only", active: false }),
      ]),
    );
    expect(inspection.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "prefix" })]),
    );
    expect(inspection.diagnostics.map(formatCommandConflict)).toEqual(
      expect.arrayContaining([expect.stringContaining("prefix Ctrl+K")]),
    );
    expect(
      defineKeymap([
        { id: "defined", title: "defined action", source: "application", keys: "ctrl+z" },
      ]),
    ).toMatchObject({ ok: true });
  });

  it("fails closed for malformed and equal-precedence routes", () => {
    expect(parseKeySequence("ctrl+unknownmodifier+x")).toMatchObject({ ok: false });
    expect(
      compileKeymap([
        { id: "first", title: "first", source: "application", keys: "ctrl+x" },
        { id: "second", title: "second", source: "application", keys: "control+x" },
      ]),
    ).toMatchObject({ ok: false, error: { code: "interaction-command-conflict" } });
    expect(
      compileKeymap(
        [
          { id: "leader.short", title: "short", source: "application", keys: "ctrl+k" },
          { id: "leader.long", title: "long", source: "application", keys: "ctrl+k ctrl+p" },
        ],
        { prefixConflicts: "reject" },
      ),
    ).toMatchObject({ ok: false, error: { code: "interaction-command-conflict" } });
  });

  it("publishes an authored keymap on the app facade", async () => {
    const app = createApp({
      source: staticSource({
        kind: "text",
        key: null,
        props: { text: "ready" },
        children: [],
      }),
      keymap: [{ id: "app.help", title: "show help", source: "application", keys: "?" }],
    });
    expect(app.keymap?.inspection.legend).toEqual([
      expect.objectContaining({ commandId: "app.help", label: "show help" }),
    ]);
    await app.dispose();
  });
});
