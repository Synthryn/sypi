import { describe, expect, it } from "vitest";
import { compose, prompt } from "../src/message.ts";
import { parseStatus, isStaged } from "../src/status.ts";

const reply = (value: Record<string, unknown>) =>
  `Here you go:\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;

describe("commit message proposals", () => {
  it("builds a Conventional Commit from a fenced reply", () => {
    expect(
      compose(reply({ type: "fix", scope: "api", subject: "handle empty body.", body: "Why." })),
    ).toBe("fix(api): handle empty body\n\nWhy.");
    expect(compose(reply({ type: "feat", scope: null, subject: "add export", body: "" }))).toBe(
      "feat: add export",
    );
  });

  it.each([
    [{ type: "wip", scope: null, subject: "x", body: "" }, /type/u],
    [{ type: "fix", scope: "Bad Scope!", subject: "x", body: "" }, /scope/u],
    [{ type: "fix", scope: null, subject: "", body: "" }, /subject/u],
    [{ type: "fix", scope: null, subject: "two\nlines", body: "" }, /subject/u],
    [{ type: "fix", scope: null, subject: "x".repeat(80), body: "" }, /over 72/u],
  ])("refuses an unusable proposal %#", (value, why) => {
    expect(() => compose(reply(value))).toThrow(why);
  });

  it("refuses a reply that is not JSON", () => {
    expect(() => compose("I would write: fix stuff")).toThrow(/not JSON/u);
  });

  it("keeps the whole prompt inside the host's 16384-character limit at the caps used", () => {
    const text = prompt({
      branch: "b".repeat(200),
      recent: "r".repeat(800),
      stat: "s".repeat(3000),
      patch: "p".repeat(8000),
      cut: true,
    });
    expect(text.length).toBeLessThan(16384);
    expect(text).toContain("cut to fit");
  });
});

describe("status parsing", () => {
  it("reads staged, unstaged, untracked, renamed and conflicted entries", () => {
    const entries = parseStatus(
      [
        "M  staged.ts",
        " M edited.ts",
        "?? new.ts",
        "R  renamed.ts",
        "old.ts",
        "UU clash.ts",
        "",
      ].join("\0"),
    );
    expect(entries.map((e) => [e.path, e.index, e.worktree, e.conflicted])).toEqual([
      ["staged.ts", "M", " ", false],
      ["edited.ts", " ", "M", false],
      ["new.ts", "?", "?", false],
      ["renamed.ts", "R", " ", false],
      ["clash.ts", "U", "U", true],
    ]);
    expect(entries.filter(isStaged).map((e) => e.path)).toEqual([
      "staged.ts",
      "renamed.ts",
      "clash.ts",
    ]);
  });
});
