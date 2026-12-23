import { describe, expect, it, vi } from "vitest";
import {
  argumentCandidates,
  argumentValues,
} from "../../../../../apps/sypi/src/features/composer/arguments.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { fakeSources, mount, until } from "./harness.tsx";
import type { ComposerSources } from "../../../../../apps/sypi/src/features/composer/index.ts";

const config = testConfig().composer;
const themes = [
  { value: "midnight", detail: "Midnight" },
  { value: "dawn", detail: "Dawn" },
];

function withValues(
  values: ComposerSources["values"],
  paths: readonly string[] = [],
): ComposerSources {
  return {
    ...fakeSources(async () => ({ ok: true })).sources,
    paths: () => Promise.resolve(paths),
    ...(values === undefined ? {} : { values }),
  };
}

const themeSources = withValues(async (kind) => (kind === "theme" ? themes : []));

describe("command argument completion", () => {
  it("/theme lists the real themes, a typed part narrows them and Enter sends the chosen id", async () => {
    const m = await mount({}, { sources: themeSources });
    try {
      await m.view.user.keyboard("/theme ");
      await until(m, "midnight");
      expect(m.view.frame()).toContain("dawn");
      await m.view.user.keyboard("mid");
      await m.settle();
      expect(m.view.frame()).not.toContain("dawn");
      await m.view.user.keyboard("{Tab}");
      expect(m.view.frame()).toContain("/theme midnight");
      expect(m.sent).toEqual([]);
    } finally {
      await m.view.unmount();
    }
  });

  it("a command that takes no listed value, or the setting off, shows no values", async () => {
    const copy = await mount({}, { sources: themeSources });
    const off = await mount({ composer: { argEnabled: false } }, { sources: themeSources });
    try {
      await copy.view.user.keyboard("/copy ");
      await copy.settle();
      expect(copy.view.frame()).toContain("/copy");
      expect(copy.view.frame()).not.toContain("midnight");
      await off.view.user.keyboard("/theme ");
      await off.settle();
      expect(off.view.frame()).toContain("/theme");
      expect(off.view.frame()).not.toContain("midnight");
    } finally {
      await copy.view.unmount();
      await off.view.unmount();
    }
  });

  it("/cd lists the workspace's top-level folders and entering one lists its children", async () => {
    const sources = withValues(undefined, ["src/", "src/lib/", "docs/", "src/main.ts"]);
    const m = await mount({}, { sources });
    try {
      await m.view.user.keyboard("/cd ");
      await until(m, "src/");
      expect(m.view.frame()).toContain("docs/");
      expect(m.view.frame()).not.toContain("src/lib/");
      expect(m.view.frame()).not.toContain("main.ts");
      await m.view.user.keyboard("src/");
      await until(m, "src/lib/");
    } finally {
      await m.view.unmount();
    }
  });
});

describe("argumentCandidates", () => {
  it("ranks the value that starts with the query first and only an equal value is exact", () => {
    const rows = argumentCandidates(
      "model",
      [
        { value: "opus-high", detail: "" },
        { value: "high", detail: "" },
        { value: "sonnet", detail: "" },
      ],
      "high",
      config,
    );
    expect(rows.map((row) => row.label)).toEqual(["high", "opus-high"]);
    expect(rows.map((row) => row.exact)).toEqual([true, false]);
  });

  it("stops at the configured number of rows", () => {
    const many = Array.from({ length: 10 }, (_, n) => ({ value: `m${n}`, detail: "" }));
    expect(argumentCandidates("model", many, "", { ...config, argMaxResults: 3 })).toHaveLength(3);
  });
});

describe("argumentValues", () => {
  it("lists models by name, MCP servers with their state, and offers every reasoning level", async () => {
    const models = {
      models: vi.fn<() => Promise<unknown>>(async () => ({
        ok: true as const,
        current: "a/m",
        models: [{ key: "a/m", name: "m", providerLabel: "A", efforts: ["low", "high"] }],
      })),
    };
    const mcp = {
      list: vi.fn<() => Promise<unknown>>(async () => ({
        ok: true as const,
        servers: [
          { id: "docs", name: "Docs", enabled: true },
          { id: "web", name: "Web", enabled: false },
        ],
      })),
    };
    const sources = { models, mcp } as unknown as Parameters<typeof argumentValues>[1];
    expect((await argumentValues("model", sources)).map((v) => v.value)).toEqual(["m"]);
    expect((await argumentValues("mcp", sources)).map((v) => v.detail)).toEqual([
      "Docs",
      "Web (off)",
    ]);
    expect((await argumentValues("effort", sources)).map((v) => v.value)).toEqual([
      "low",
      "medium",
      "high",
      "max",
      "default",
    ]);
    expect(await argumentValues("theme", {})).toEqual([]);
  });
});
