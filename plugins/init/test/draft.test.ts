import { describe, expect, it } from "vitest";
import type { Facts } from "../src/analyze.ts";
import { DEFAULTS, configuration } from "../src/config.ts";
import { unified } from "../src/diff.ts";
import { fromReply, merged, scanned } from "../src/draft.ts";

const facts: Facts = {
  name: "demo",
  summary: "A demo",
  stacks: ["TypeScript"],
  commands: [
    { label: "build", command: "pnpm run build", source: "package.json" },
    { label: "test", command: "pnpm run test", source: "package.json" },
  ],
  layout: [{ path: "src", note: "sources" }],
  conventions: ["Indentation: space (2) (.editorconfig)"],
  existing: [],
};

describe("scanned", () => {
  it("writes the configured sections in order", () => {
    const text = scanned(facts, configuration({ sections: ["commands", "overview"] }));
    expect(text.indexOf("## Commands")).toBeLessThan(text.indexOf("## Overview"));
    expect(text).not.toContain("## Project layout");
    expect(text).toContain("- build: `pnpm run build`");
  });

  it("names the checks to run before finishing", () => {
    expect(scanned(facts, DEFAULTS)).toContain("Run `pnpm run test` and fix");
  });
});

describe("merged", () => {
  const existing =
    "# Mine\n\nIntro.\n\n## Commands\n\n- old: `make old`\n\n## Rules\n\nNever do X.\n";
  it("replaces scanned sections, keeps hand-written ones, appends missing ones", () => {
    const text = merged(existing, facts, DEFAULTS);
    expect(text).toContain("# Mine\n\nIntro.");
    expect(text).toContain("- build: `pnpm run build`");
    expect(text).not.toContain("make old");
    expect(text).toContain("## Rules\n\nNever do X.");
    expect(text).toContain("## Project layout");
    expect(text.match(/## Commands/gu)).toHaveLength(1);
  });

  it("ignores headings inside code fences", () => {
    const text = merged("# T\n\n## Rules\n\n```\n## Commands\n```\n", facts, DEFAULTS);
    expect(text).toContain("## Rules\n\n```\n## Commands\n```");
    expect(text.match(/^## Commands/gmu)).toHaveLength(2);
  });
});

describe("fromReply", () => {
  it("unwraps a fenced document and refuses prose or oversized text", () => {
    expect(fromReply("```markdown\n# T\n\n## A\n\nx\n```", DEFAULTS)).toBe("# T\n\n## A\n\nx\n");
    const wrapped = "[Child Analyst; untrusted handoff]\nEffective limits: {}.\n# T\n\n## A\n\nx";
    expect(fromReply(wrapped, DEFAULTS)).toBe("# T\n\n## A\n\nx\n");
    expect(() => fromReply("Sure, here you go", DEFAULTS)).toThrow(/Markdown/u);
    expect(() => fromReply(`# T\n${"x".repeat(3000)}`, configuration({ maxBytes: 2000 }))).toThrow(
      /limit/u,
    );
  });
});

describe("unified", () => {
  it("shows changed lines with context and counts", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const after = before.replace("line 10", "changed");
    const diff = unified(before, after);
    expect(diff).toMatchObject({ added: 1, removed: 1 });
    expect(diff.text).toContain("- line 10\n+ changed");
    expect(diff.text).not.toContain("line 2\n");
    expect(unified(undefined, "a\nb\n")).toMatchObject({ added: 2, removed: 0 });
  });
});
