import { Type } from "typebox";
import { describe, expect, test } from "vitest";
import {
  coercersFromSchema,
  readExtConfig,
  resetExtConfigWarnings,
} from "../src/core/profile-config.ts";

/** sypi-checkpoint's hand-rolled per-key coercer (mirrors its config.ts). */
function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

const checkpointDefaults = { listLimit: 20, reviewDiffLines: 400, execOutputClamp: 500 };

const checkpointSchema = Type.Object({
  listLimit: Type.Optional(Type.Integer({ minimum: 1 })),
  reviewDiffLines: Type.Optional(Type.Integer({ minimum: 1 })),
  execOutputClamp: Type.Optional(Type.Integer({ minimum: 1 })),
});

function readCheckpointHandRolled(settings: unknown): typeof checkpointDefaults {
  const block =
    typeof settings === "object" && settings !== null
      ? (settings as Record<string, unknown>)
      : undefined;
  return {
    listLimit: positiveInteger(block?.["listLimit"], checkpointDefaults.listLimit),
    reviewDiffLines: positiveInteger(
      block?.["reviewDiffLines"],
      checkpointDefaults.reviewDiffLines,
    ),
    execOutputClamp: positiveInteger(
      block?.["execOutputClamp"],
      checkpointDefaults.execOutputClamp,
    ),
  };
}

function readCheckpointSchemaDriven(settings: unknown): typeof checkpointDefaults {
  return readExtConfig(settings, {
    schema: checkpointSchema,
    defaults: checkpointDefaults,
  });
}

/** The same shape sypi-budget's config.ts declares (mixed types, enum, record). */
const budgetSchema = Type.Object({
  prefixTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  announce: Type.Optional(Type.Boolean()),
  announceCache: Type.Optional(
    Type.Union([Type.Literal("never"), Type.Literal("changes"), Type.Literal("always")]),
  ),
  values: Type.Optional(Type.Record(Type.String(), Type.Number())),
  cacheBreakpoints: Type.Optional(Type.Integer({ minimum: 0 })),
});

const budgetDefaults = {
  prefixTokens: 32_000,
  announce: true,
  announceCache: "changes",
  values: {},
  cacheBreakpoints: 128,
} as const;

describe("coercersFromSchema", () => {
  test("derives one coercer per schema key", () => {
    const coercers = coercersFromSchema(
      Type.Object({
        count: Type.Number(),
        label: Type.String(),
        enabled: Type.Boolean(),
        tags: Type.Array(Type.String()),
        mode: Type.Union([Type.Literal("a"), Type.Literal("b")]),
        nested: Type.Object({ depth: Type.Integer() }),
      }),
    );
    expect(Object.keys(coercers).toSorted()).toEqual([
      "count",
      "enabled",
      "label",
      "mode",
      "nested",
      "tags",
    ]);
  });

  test("accepts exactly what each property schema accepts", () => {
    const coercers = coercersFromSchema(
      Type.Object({
        count: Type.Number(),
        limit: Type.Integer({ minimum: 1 }),
        label: Type.String(),
        enabled: Type.Boolean(),
        tags: Type.Array(Type.String()),
        mode: Type.Union([Type.Literal("a"), Type.Literal("b")]),
        nested: Type.Object({ depth: Type.Integer() }),
      }),
    );
    expect(coercers["count"]?.(3.5)).toBe(3.5);
    expect(coercers["count"]?.("3")).toBeUndefined();
    expect(coercers["limit"]?.(2)).toBe(2);
    expect(coercers["limit"]?.(0)).toBeUndefined();
    expect(coercers["limit"]?.(1.5)).toBeUndefined();
    expect(coercers["label"]?.("x")).toBe("x");
    expect(coercers["label"]?.(5)).toBeUndefined();
    expect(coercers["enabled"]?.(true)).toBe(true);
    expect(coercers["enabled"]?.("true")).toBeUndefined();
    expect(coercers["tags"]?.([])).toEqual([]);
    expect(coercers["tags"]?.(["a"])).toEqual(["a"]);
    expect(coercers["tags"]?.(42)).toBeUndefined();
    expect(coercers["tags"]?.([1])).toBeUndefined();
    expect(coercers["mode"]?.("a")).toBe("a");
    expect(coercers["mode"]?.("A")).toBeUndefined();
    expect(coercers["mode"]?.(null)).toBeUndefined();
    expect(coercers["nested"]?.({ depth: 1 })).toEqual({ depth: 1 });
    expect(coercers["nested"]?.({ depth: "1" })).toBeUndefined();
  });

  test("rejected values fall back to the default and warn once per key", () => {
    resetExtConfigWarnings();
    const warnings: string[] = [];
    const read = (block: unknown) =>
      readExtConfig(
        block,
        coercersFromSchema(
          Type.Object({
            count: Type.Optional(Type.Number()),
            label: Type.Optional(Type.String()),
          }),
        ),
        { count: 1, label: "fallback" },
        { scope: "schema-warn", onBadKey: (message) => warnings.push(message) },
      );

    expect(read({ count: "bad", label: "ok" })).toEqual({ count: 1, label: "ok" });
    expect(read({ count: "bad", label: "ok" })).toEqual({ count: 1, label: "ok" });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('"schema-warn.count"');
  });
});

describe("readExtConfig schema form parity with hand-rolled coercers", () => {
  test("checkpoint config: identical values for valid, malformed, and absent inputs", () => {
    const cases: unknown[] = [
      undefined,
      {},
      { listLimit: 20, reviewDiffLines: 400, execOutputClamp: 500 },
      { listLimit: 99 },
      { listLimit: "20" },
      { listLimit: 20.5 },
      { listLimit: -3 },
      { listLimit: 0 },
      { listLimit: null },
      { listLimit: false },
      { reviewDiffLines: 1, execOutputClamp: "500", listLimit: NaN },
      { listLimit: Number.POSITIVE_INFINITY },
      "not-an-object",
      42,
    ];
    for (const input of cases) {
      expect(
        readCheckpointSchemaDriven(input),
        `schema-derived mismatch for ${JSON.stringify(input)}`,
      ).toEqual(readCheckpointHandRolled(input));
    }
  });

  test("budget config: identical values for a valid block", () => {
    const valid = {
      prefixTokens: 16_000,
      announce: false,
      announceCache: "always",
      values: { reads: 1200 },
      cacheBreakpoints: 256,
    };
    const read = (block: unknown) =>
      readExtConfig(block, { schema: budgetSchema, defaults: budgetDefaults });
    expect(read(valid)).toEqual(valid);
    // Absent keys take defaults silently.
    expect(read({ prefixTokens: 16_000 })).toEqual({
      ...budgetDefaults,
      prefixTokens: 16_000,
    });
  });

  test("budget config: per-key rejection keeps the remaining keys (whole-block Check would drop all)", () => {
    resetExtConfigWarnings();
    const result = readExtConfig(
      { prefixTokens: "not-a-number", announce: false },
      { schema: budgetSchema, defaults: budgetDefaults },
    );
    // The malformed key falls back; the valid sibling key is still read.
    expect(result).toEqual({ ...budgetDefaults, announce: false });
  });

  test("schema form and coercersFromSchema form produce identical results", () => {
    resetExtConfigWarnings();
    const block = { listLimit: "bad", reviewDiffLines: 800 };
    const defaults = checkpointDefaults;
    const options = { scope: "parity", onBadKey: () => {} };
    expect(readExtConfig(block, { schema: checkpointSchema, defaults, options })).toEqual(
      readExtConfig(block, coercersFromSchema(checkpointSchema), defaults, options),
    );
  });
});

/** Hand-rolled enum coercer exercising the classic readExtConfig form. */
const coerceMode = (raw: unknown): "a" | "b" | undefined =>
  raw === "a" || raw === "b" ? raw : undefined;

describe("readExtConfig back-compat", () => {
  test("the hand-rolled coercer form still works unchanged", () => {
    resetExtConfigWarnings();
    const result = readExtConfig(
      { source: "b" },
      { source: coerceMode },
      { source: "a" },
      { scope: "compat" },
    );
    expect(result).toEqual({ source: "b" });
    const rejected = readExtConfig({ source: "z" }, { source: coerceMode }, { source: "a" });
    expect(rejected).toEqual({ source: "a" });
  });
});
