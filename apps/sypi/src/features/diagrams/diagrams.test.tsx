import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import { transcriptFeature } from "../transcript/index.ts";
import { encodePng } from "./engine/canvas.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
let home: string;
const before = process.env["SYPI_HOME"];
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-diagrams-ui-")));
  process.env["SYPI_HOME"] = home;
});
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
  if (before === undefined) delete process.env["SYPI_HOME"];
  else process.env["SYPI_HOME"] = before;
  rmSync(home, { recursive: true, force: true });
});

/** A Graphviz stand-in that counts its runs and answers with a 300x200 PNG. */
function fakeDot(): { program: string; runs: () => number } {
  writeFileSync(
    join(home, "dot.png"),
    encodePng(300, 200, new Uint8Array(300 * 200 * 4).fill(200)),
  );
  const program = join(home, "dot");
  writeFileSync(
    program,
    `#!/usr/bin/env node
const fs = require("node:fs");
const runs = join => fs.existsSync(join) ? Number(fs.readFileSync(join, "utf8")) : 0;
const file = ${JSON.stringify(join(home, "runs"))};
fs.writeFileSync(file, String(runs(file) + 1));
process.stdin.resume();
process.stdin.on("end", () => process.stdout.write(fs.readFileSync(${JSON.stringify(join(home, "dot.png"))})));
`,
  );
  chmodSync(program, 0o755);
  return {
    program,
    runs: () => {
      try {
        return Number(readFileSync(join(home, "runs"), "utf8"));
      } catch {
        return 0;
      }
    },
  };
}

const ANSWER = [
  "Here is the graph:",
  "",
  "```dot",
  "digraph G { a -> b }",
  "```",
  "",
  "Done.",
].join("\n");

async function mount(
  settings: Record<string, Record<string, unknown>>,
  graphics = true,
  text = ANSWER,
) {
  const t = await mountFeature(transcriptFeature, ["transcript"], { settings, graphics, rows: 60 });
  mounted = t;
  t.client.switchSession("s1");
  t.emit(
    { sessionId: "s1", seq: 1, type: "message.started", messageId: "a1", role: "assistant" },
    { sessionId: "s1", seq: 2, type: "block.delta", messageId: "a1", blockId: "b1", text },
  );
  await t.settle();
  return t;
}

/** Redraws until `text` shows (the renderer module loads and runs after the first frame). */
const until = (t: NonNullable<typeof mounted>, text: string) =>
  vi.waitFor(
    async () => {
      await t.settle();
      expect(t.view.frame()).toContain(text);
    },
    { timeout: 5000, interval: 50 },
  );

describe("diagram blocks", () => {
  it("draw as a picture when the renderer is there, with a button for the source", async () => {
    const dot = fakeDot();
    const t = await mount({ diagrams: { dotPath: dot.program } });
    await until(t, "300x200");
    expect(t.view.frame()).not.toContain("digraph G");
    expect(t.view.frame()).toContain("Done.");
    expect(dot.runs()).toBe(1);
    await t.view.user.press(t.view.getByRole("button", { name: "show source" }));
    await t.settle();
    expect(t.view.frame()).toContain("digraph G { a -> b }");
    expect(t.view.frame()).not.toContain("300x200");
    await t.view.user.press(t.view.getByRole("button", { name: "show diagram" }));
    await until(t, "300x200");
  });

  it("stay code, with the reason, when the renderer is missing", async () => {
    const t = await mount({ diagrams: { dotPath: "/nonexistent/dot" } });
    await until(t, "not drawn: dot is not installed");
    expect(t.view.frame()).toContain("digraph G { a -> b }");
    expect(t.view.screen.queryByRole("button", { name: "show source" })).toBeNull();
  });

  it("stay code on the cell route without starting a renderer", async () => {
    const dot = fakeDot();
    const t = await mount({ diagrams: { dotPath: dot.program } }, false);
    await t.settle();
    expect(t.view.frame()).toContain("digraph G { a -> b }");
    expect(t.view.frame()).not.toContain("not drawn");
    expect(dot.runs()).toBe(0);
  });

  it("are drawn once: the same source is read back from the cache", async () => {
    const dot = fakeDot();
    const settings = { diagrams: { dotPath: dot.program } };
    const first = await mount(settings);
    await until(first, "300x200");
    await first.view.unmount();
    const second = await mount(settings);
    await until(second, "300x200");
    expect(dot.runs()).toBe(1);
  });

  it("follow the settings, live: language switch, starting on the source, sharpness", async () => {
    const dot = fakeDot();
    const on = { dotPath: dot.program };
    const t = await mount({ diagrams: on });
    await until(t, "300x200");
    t.config.set(configWith({ diagrams: { ...on, dot: false } }));
    await until(t, "digraph G { a -> b }");
    expect(t.view.frame()).not.toContain("300x200");
    t.config.set(configWith({ diagrams: on }));
    await until(t, "300x200");
    t.config.set(configWith({ diagrams: { ...on, showSource: true } }));
    await until(t, "show diagram");
    expect(t.view.frame()).toContain("digraph G { a -> b }");
    t.config.set(configWith({ diagrams: { ...on, scale: 1 } }));
    await until(t, "300x200");
    expect(dot.runs()).toBe(2);
  });

  it("stay code when the source is over the limit", async () => {
    const dot = fakeDot();
    const long = `digraph G { ${"a -> b; ".repeat(30)} }`;
    const t = await mount(
      { diagrams: { dotPath: dot.program, maxSourceChars: 100 } },
      true,
      ["```dot", long, "```"].join("\n"),
    );
    await t.settle();
    expect(t.view.frame()).toContain("a -> b;");
    expect(dot.runs()).toBe(0);
  });
});
