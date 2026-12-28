import { afterEach, describe, expect, it } from "vitest";
import { mount, numbered, toggle, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

describe("tool cards with very long text", () => {
  it("opens a very long output in steps and shortens it again", async () => {
    const m = await mount(
      [
        {
          id: "c1",
          name: "command",
          input: JSON.stringify({ executable: "/bin/cat", argv: ["log"], cwd: "." }),
          output: numbered(20_000),
          ok: true,
          exitCode: 0,
        },
      ],
      { tools: { bodyRows: 3 } },
    );
    await toggle(m, /show 500 more rows/u);
    expect(m.view.frame()).toContain("show 500 more rows");
    expect(m.view.frame()).toContain("line 19498");
    expect(m.view.frame()).not.toContain("line 19497");
    await toggle(m, /show less/u);
    expect(m.view.frame()).not.toContain("line 19498");
    expect(m.view.frame()).toContain("line 20000");
  });

  it.each([
    ["one line", "x".repeat(70_000)],
    ["one paragraph", "word ".repeat(13_200)],
  ])("draws a plugin result and input of 70,000 characters in %s", async (_name, long) => {
    const m = await mount(
      [{ id: "c1", name: "acme_read", input: JSON.stringify({ long }), output: long, ok: true }],
      { tools: { collapsedOther: false } },
    );
    expect(m.view.frame()).toContain(long.slice(0, 20));
    expect(m.view.frame()).not.toContain("could not be drawn");
  });
});

describe("very long coloured and command output", () => {
  it.each([
    [
      "coloured terminal output",
      { name: "command", input: "{}", output: `\u001b[31m${"x".repeat(70_000)}` },
    ],
    [
      "a command result",
      {
        name: "acme_run",
        input: "{}",
        output: JSON.stringify({
          command: "yes",
          exitCode: 0,
          stdout: "x".repeat(70_000),
          stderr: "",
        }),
      },
    ],
  ])("draws one line of 70,000 characters in %s", async (_name, call) => {
    const m = await mount([{ id: "c1", ok: true, ...call }], {
      tools: { collapsedOther: false, collapsedBash: false },
    });
    expect(m.view.frame()).toContain("x".repeat(20));
    expect(m.view.frame()).not.toContain("could not be drawn");
  });
});
