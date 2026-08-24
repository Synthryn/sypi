import { describe, expect, it } from "vitest";

import {
  defineKeymap,
  formatCanonicalKeySequence,
  MAX_COMPOSITE_KEY_LENGTH,
  type InteractionResult,
} from "../src/index.ts";

function valueOf<T>(result: InteractionResult<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("typed keymap definition", () => {
  it("canonicalizes human routes into display and wire forms", () => {
    expect(formatCanonicalKeySequence("ctrl+x")).toMatchObject({
      ok: true,
      value: {
        input: "ctrl+x",
        signature: "control+x",
        display: "Ctrl+X",
        sequence: [{ key: "x", modifiers: ["control"] }],
      },
    });
    expect(formatCanonicalKeySequence("g g")).toMatchObject({
      ok: true,
      value: { signature: "g>g", display: "G G" },
    });
    expect(formatCanonicalKeySequence("mod+p")).toMatchObject({
      ok: true,
      value: { signature: "meta+p", display: "Meta+P" },
    });
  });

  it("normalizes caller-provided strokes without exposing mutable input", () => {
    const source: Array<{
      key: string;
      modifiers: readonly ("control" | "meta" | "shift" | "alt")[];
    }> = [{ key: "P", modifiers: ["meta"] }];
    const formatted = formatCanonicalKeySequence(source);
    expect(valueOf(formatted).sequence).toEqual([{ key: "p", modifiers: ["meta"] }]);
    source[0] = { key: "x", modifiers: [] };
    expect(valueOf(formatted).sequence).toEqual([{ key: "p", modifiers: ["meta"] }]);
  });

  it("reports unknown syntax and bounded sequence errors", () => {
    expect(formatCanonicalKeySequence("hyper+x")).toMatchObject({
      ok: false,
      error: { code: "interaction-command-invalid" },
    });
    expect(
      formatCanonicalKeySequence(
        Array.from({ length: MAX_COMPOSITE_KEY_LENGTH + 1 }, () => ({ key: "g" })),
      ),
    ).toMatchObject({ ok: false, error: { code: "interaction-command-invalid" } });
  });

  it("returns typed prefix diagnostics and rejects exact conflicts atomically", () => {
    const ambiguous = defineKeymap([
      {
        id: "leader.open",
        title: "open palette",
        source: "application",
        keys: "g g",
      },
      {
        id: "leader.prefix",
        title: "prefix action",
        source: "application",
        keys: "g",
      },
    ]);
    expect(ambiguous).toMatchObject({
      ok: true,
      value: { inspection: { diagnostics: [{ kind: "prefix" }] } },
    });
    const rejected = defineKeymap(
      [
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
      ],
      { prefixConflicts: "reject" },
    );
    expect(rejected).toMatchObject({
      ok: false,
      error: { code: "interaction-command-conflict" },
    });
  });
});
