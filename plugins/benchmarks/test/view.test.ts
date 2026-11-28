import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Node } from "../../profiler/src/panel.ts";
import { View } from "../src/view.ts";
import { app, cleanup, project, scope } from "./helpers.ts";

afterEach(cleanup);

const ALL = { table: true, code: true, image: true };
const signal = new AbortController().signal;

function open(drawn = ALL, extra: Record<string, unknown> = {}) {
  const p = project();
  const box = app(p.workspace, p.data, { command: p.command, ...extra });
  const view = new View(box.bench, { registrationId: "reg", revision: "r0" }, drawn);
  /** The newest published panel: its children and the interactions it asked for. */
  const panel = () => {
    const sent = box.effects
      .filter((effect) => effect.kind === "presentation.publish")
      .at(-1) as unknown as {
      delivery: { view: { requiredInteractions: string[]; root: { children: Node[] } } };
    };
    return {
      children: sent.delivery.view.root.children,
      interactions: sent.delivery.view.requiredInteractions,
    };
  };
  const text = () => JSON.stringify(panel().children);
  const say = (words: string) => view.command("occurrence", scope, words, 60000, signal);
  return { p, box, view, panel, text, say };
}
const kinds = (nodes: readonly Node[]) => nodes.map((node) => node.kind);

describe("/bench panel", () => {
  it("starts with a hint, three boxes and what it found", async () => {
    const { say, panel, text } = open();
    await say("");
    expect(kinds(panel().children)).toEqual(["text", "input", "input", "input", "text", "button"]);
    expect(text()).toContain("Suites: custom");
    expect(text()).toContain("Baselines: none saved");
  });

  it("runs a suite: the summary, the table and the chart picture", async () => {
    const { say, panel } = open();
    await say("run");
    const { children, interactions } = panel();
    expect(kinds(children)).toEqual([
      "text",
      "table",
      "image",
      "group",
      "input",
      "input",
      "input",
      "text",
      "button",
    ]);
    expect(interactions.toSorted((a, b) => a.localeCompare(b))).toEqual([
      "button",
      "group",
      "image",
      "input",
      "table",
      "text",
    ]);
    const table = children.find((node) => node.kind === "table");
    expect(table).toMatchObject({
      rows: [
        ["parse", expect.any(String), expect.any(String), expect.any(String)],
        expect.anything(),
      ],
    });
  });

  it("saves the run and compares the next one, listing the baseline", async () => {
    const { say, text, p } = open();
    await say("run --save main");
    expect(text()).toContain("Baselines: main");
    writeFileSync(join(p.workspace, "scale.txt"), "1.5");
    await say("run --baseline main");
    expect(text()).toContain("2 slower");
    expect(text()).toContain("▲ slower");
    await say("save second");
    expect(text()).toContain("Baselines: main, second");
    await say("compare main");
    expect(text()).toContain("+50.0%");
  });

  it("shows a refusal as a notice above the boxes", async () => {
    const { say, text } = open();
    await say("compare nope");
    expect(text()).toContain("No baseline named nope");
    await say("explode");
    expect(text()).toContain("Use /bench");
    await say("save x");
    expect(text()).toContain("Run a suite first");
  });

  it("draws plain text when the client has no tables or pictures", async () => {
    const { say, panel } = open({ table: false, code: false, image: false });
    await say("run");
    expect(kinds(panel().children)).toEqual([
      "text",
      "text",
      "text",
      "group",
      "input",
      "input",
      "input",
      "text",
      "button",
    ]);
  });

  it("runs from the panel's boxes, and the settings change the chart note", async () => {
    const { view, text, box } = open(ALL, { chart: false });
    await view.action(
      {
        occurrenceId: "occurrence",
        scope,
        nodeId: "run",
        value: { kind: "input", text: "" },
        remainingMs: 60000,
      } as never,
      signal,
    );
    expect(text()).toContain("2 benchmarks (custom)");
    expect(text()).not.toContain("image");
    await view.action(
      {
        occurrenceId: "occurrence",
        scope,
        nodeId: "save",
        value: { kind: "input", text: "from-box" },
        remainingMs: 60000,
      } as never,
      signal,
    );
    expect(box.bench.baselines.names()).toEqual(["from-box"]);
  });

  it("refreshes after a tool call only once the person has opened it", async () => {
    const { view, box, say } = open();
    await view.refresh("occurrence", scope);
    expect(box.effects).toEqual([]);
    await say("");
    const before = box.effects.length;
    await view.refresh("occurrence", scope);
    expect(box.effects.length).toBeGreaterThan(before);
  });
});
