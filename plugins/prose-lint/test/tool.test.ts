import { matchesToolSchema } from "sypi/sdk/contributions";
import { afterEach, expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { app, cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

const tool = manifest.tools[0] as unknown as { inputSchema: never; outputSchema: never };
const valid = (input: unknown, out: unknown) => {
  expect(matchesToolSchema(tool.inputSchema, input as never)).toBe(true);
  expect(
    matchesToolSchema(tool.outputSchema, out as never),
    JSON.stringify(out).slice(0, 400),
  ).toBe(true);
};

it("the manifest names the command with an icon and aliases, and the tool", () => {
  expect(manifest.commands).toEqual([
    expect.objectContaining({ id: "prose", icon: "note", aliases: ["lint-prose"] }),
  ]);
  expect(manifest.tools.map((item) => item.contributionId)).toEqual(["prose_check"]);
  expect(manifest.requestedCapabilities).toContain("workspace.write");
});

it("prose_check returns findings with position, severity, message and fix", async () => {
  const t = app(folder());
  const input = { text: "This is is very odd.\nIn order to see." };
  const out = await t.call("prose_check", input);
  valid(input, out);
  expect(out).toMatchObject({
    ok: true,
    source: "text",
    errors: 1,
    warnings: 1,
    notes: 1,
    truncated: false,
    words: 9,
  });
  expect(out["findings"]).toEqual([
    {
      rule: "repeated-word",
      severity: "error",
      line: 1,
      column: 6,
      text: "is is",
      message: "Repeated word: “is”.",
      fix: "remove",
      suggestion: "",
    },
    {
      rule: "weasel",
      severity: "warning",
      line: 1,
      column: 12,
      text: "very",
      message: "“very” is vague: cut it or give the fact.",
      fix: "remove",
      suggestion: "",
    },
    {
      rule: "wordy",
      severity: "info",
      line: 2,
      column: 1,
      text: "In order to",
      message: "Wordy: “to” says the same.",
      fix: "replace",
      suggestion: "To",
    },
  ]);
});

it("reads a workspace file, narrows the rules, and never offers more than the settings allow", async () => {
  const t = app(folder({ "docs/a.md": "Really really good. The the end." }), { maxFindings: 2 });
  const out = await t.call("prose_check", {
    path: "docs/a.md",
    rules: ["repeated-word", "spelling"],
  });
  valid({ path: "docs/a.md" }, out);
  expect(out).toMatchObject({ source: "docs/a.md", truncated: false, errors: 2 });
  expect(out["advice"]).toEqual(["The spelling rule is switched off in the settings (rules)."]);
  const capped = await t.call("prose_check", { path: "docs/a.md", maxFindings: 5 });
  expect(capped).toMatchObject({ truncated: true });
  expect(capped["findings"] as unknown[]).toHaveLength(2);
});

it("a missing input, an outside path or a bad rule is a result, not a failed call", async () => {
  const t = app(folder());
  for (const input of [
    {},
    { path: "../x.md" },
    { path: "nope.md" },
    { text: "a", rules: ["nope"] },
  ]) {
    const out = await t.call("prose_check", input);
    expect(out).toMatchObject({ ok: false, findings: [] });
    expect(out["error"]).not.toBe("");
    valid({}, out);
  }
  await expect(t.call("prose_check", { text: "a", extra: 1 })).resolves.toMatchObject({
    ok: false,
  });
});

it("lints code comments only and a commit message without its comment lines", async () => {
  const t = app(
    folder({
      "a.ts": "const the = 1; // the the end\n",
      COMMIT_EDITMSG: "fix: add add flag\n# please please\n",
    }),
  );
  expect(await t.call("prose_check", { path: "a.ts" })).toMatchObject({ errors: 1 });
  expect(await t.call("prose_check", { path: "COMMIT_EDITMSG" })).toMatchObject({ errors: 1 });
});
