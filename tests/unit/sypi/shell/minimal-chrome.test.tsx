import { afterEach, describe, expect, it } from "vitest";
import { composerFeature } from "../../../../apps/sypi/src/features/composer/index.ts";
import { intent } from "../../../../apps/sypi/src/features/intent/index.tsx";
import { statusline } from "../../../../apps/sypi/src/features/statusline/index.tsx";
import { todos } from "../../../../apps/sypi/src/features/todos/index.tsx";
import { mountShell } from "./testing.tsx";

const features = [composerFeature, statusline, intent, todos];
const MINIMAL = { ui: { mode: "minimal" } };

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

const start = async (
  settings: Record<string, Record<string, unknown>>,
  columns: number,
  rows: number,
) => {
  mounted = await mountShell(features, settings, { columns, rows });
  mounted.client.switchSession("s1");
  return mounted;
};

const working = (m: NonNullable<typeof mounted>) => {
  m.client.push(
    { type: "run.started", sessionId: "s1", seq: 1, runId: "r1" },
    { type: "run.intent", sessionId: "s1", seq: 2, text: "Reading the config" },
    {
      type: "todo.updated",
      sessionId: "s1",
      seq: 3,
      phases: [
        {
          name: "Fix",
          items: [
            { content: "Reproduce the crash", status: "in_progress" },
            { content: "Patch the parser", status: "pending" },
          ],
        },
      ],
    },
  );
  m.client.flush();
};

describe.each([
  [110, 34],
  [60, 40],
])("minimal bottom chrome at %sx%s", (columns, rows) => {
  it("stacks todos, the working row, the filled prompt, its hint line and one status row without buttons", async () => {
    const m = await start(MINIMAL, columns, rows);
    working(m);
    await m.settle();
    const lines = m.view.frame().split("\n");
    const at = (text: string) => lines.findIndex((line) => line.includes(text));
    const prompt = lines.findIndex((line) => /^\s*\u2590?\s*\u203a/u.test(line));
    expect(prompt).toBeGreaterThan(0);
    expect(at("Reproduce the crash")).toBeGreaterThan(-1);
    expect(at("Reading the config")).toBeGreaterThan(at("Reproduce the crash"));
    expect(at("Esc to stop")).toBe(at("Reading the config"));
    expect(at("Reading the config")).toBeLessThan(prompt);
    const frame = m.view.frame();
    expect(frame).not.toContain("Send");
    // The hint is the line under the prompt box (its bottom edge comes first), not part of the placeholder.
    expect(lines[prompt]).not.toContain("shift+enter newline");
    expect(lines[prompt + 1]).toMatch(/^\s*\u2580+\s*$/u);
    expect(lines[prompt + 2]).toContain("shift+enter newline");
    expect(frame).not.toContain("HEADER");
  });

  it("keeps the idle frame to the prompt, its hint and the status row", async () => {
    const m = await start(MINIMAL, columns, rows);
    await m.settle();
    const lines = m.view.frame().split("\n");
    expect(lines.at(-1)).toContain("/work");
    expect(lines.filter((line) => /^\s?─+\s?$/u.test(line))).toHaveLength(0);
  });
});

describe("full is unchanged", () => {
  it("keeps the composer card and its buttons", async () => {
    const m = await start({}, 110, 34);
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("Send");
    expect(frame).not.toContain("\u203a");
  });
});
