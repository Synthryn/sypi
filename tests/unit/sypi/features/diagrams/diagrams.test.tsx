import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { encodePng } from "../../../../../packages/plugin-sdk/src/draw/canvas.ts";
import { builtin } from "../../../../../apps/sypi/src/features/diagrams/engine/pool.ts";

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
const canon = process.argv.includes("-Tcanon");
if (!canon) fs.writeFileSync(file, String(runs(file) + 1));
let source = "";
process.stdin.on("data", (c) => (source += c));
process.stdin.on("end", () => process.stdout.write(canon ? source : fs.readFileSync(${JSON.stringify(join(home, "dot.png"))})));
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
    // The code block names its language itself; the diagram header must not say it twice.
    expect(t.view.frame().match(/\bdot\b/gu)).toHaveLength(1);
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

  it("hold a placeholder while the built-in renderer draws on its worker, then the picture", async () => {
    const flow = ["```mermaid", "flowchart TD", " A --> B", " B --> C", "```"].join("\n");
    const t = await mount({}, true, flow);
    expect(t.view.frame()).toContain("drawing");
    await until(t, "flowchart diagram");
    expect(t.view.frame()).not.toContain("A --> B");
  });

  it("cancel the drawing when the block unmounts", async () => {
    const draw = vi.spyOn(builtin, "draw");
    const nodes = Array.from({ length: 150 }, (_, i) => ` N${i} --> N${i + 1}`);
    const t = await mount({}, true, ["```mermaid", "flowchart TD", ...nodes, "```"].join("\n"));
    await vi.waitFor(() => expect(draw).toHaveBeenCalled());
    const signal = draw.mock.calls[0]?.[1];
    expect(signal?.aborted).toBe(false);
    await t.view.unmount();
    expect(signal?.aborted).toBe(true);
    draw.mockRestore();
  });

  it("make the source button a three-row tap target on a phone", async () => {
    const gap = async (columns: number) => {
      const dot = fakeDot();
      const t = await mountFeature(transcriptFeature, ["transcript"], {
        settings: { diagrams: { dotPath: dot.program } },
        graphics: true,
        rows: 60,
        columns,
      });
      mounted = t;
      t.client.switchSession("s1");
      t.emit(
        { sessionId: "s1", seq: 1, type: "message.started", messageId: "a1", role: "assistant" },
        {
          sessionId: "s1",
          seq: 2,
          type: "block.delta",
          messageId: "a1",
          blockId: "b1",
          text: ANSWER,
        },
      );
      await until(t, "300x200");
      const lines = t.view.frame().split("\n");
      const at = (text: string) => lines.findIndex((line) => line.includes(text));
      const span = at("show source") - at("Here is the graph:");
      await t.view.unmount();
      mounted = undefined;
      return span;
    };
    // The button's row has a row of padding above it on a phone, so the label sits one row lower.
    expect(await gap(40)).toBeGreaterThanOrEqual((await gap(100)) + 1);
  });
});
