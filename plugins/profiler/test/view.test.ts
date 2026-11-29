import { afterEach, describe, expect, it } from "vitest";
import { View } from "../src/view.ts";
import type { Node } from "../src/panel.ts";
import { app, cleanup, project, scope } from "./helpers.ts";

afterEach(cleanup);

const ALL = { table: true, code: true, image: true };
const signal = new AbortController().signal;

function open(drawn = ALL, config: unknown = null) {
  const p = project();
  const box = app(p.workspace, p.data, config);
  const view = new View(box.profiler, { registrationId: "reg", revision: "r0" }, drawn);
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
  return { p, box, view, panel };
}
const kinds = (nodes: readonly Node[]) => nodes.map((node) => node.kind);

describe("/profiler panel", () => {
  it("starts with a command box, a file box and a hint", async () => {
    const { view, panel } = open();
    await view.command("occurrence", scope, "", 60000, signal);
    expect(kinds(panel().children)).toEqual(["input", "input", "text", "button"]);
  });

  it("opens a file: summary, the top functions as a table, the picture and the call tree", async () => {
    const { view, panel } = open();
    await view.command("occurrence", scope, "open app.cpuprofile", 60000, signal);
    const { children, interactions } = panel();
    expect(kinds(children)).toEqual([
      "input",
      "input",
      "text",
      "table",
      "image",
      "group",
      "button",
    ]);
    const table = children.find((node) => node.kind === "table");
    expect(table?.kind === "table" && table.rows.map((row) => row[0])).toEqual([
      "hot",
      "main",
      "cold",
    ]);
    expect(interactions.toSorted()).toEqual([
      "button",
      "code",
      "group",
      "image",
      "input",
      "table",
      "text",
    ]);
  });

  it("falls back to text for kinds the client does not draw", async () => {
    const { view, panel } = open({ table: false, code: false, image: false });
    await view.command("occurrence", scope, "open app.cpuprofile", 60000, signal);
    const { children, interactions } = panel();
    expect(kinds(children)).not.toContain("table");
    expect(kinds(children)).not.toContain("image");
    expect(interactions.toSorted()).toEqual(["button", "group", "input", "text"]);
    const top = children.find((node) => node.nodeId === "top");
    expect(top?.kind === "text" && top.text).toContain("hot");
  });

  it("profiles a command typed in the box and shows it", async () => {
    const { view, panel } = open(ALL);
    await view.command("occurrence", scope, `run ${process.execPath} spin.js`, 60000, signal);
    const summary = panel().children.find((node) => node.nodeId === "summary");
    expect(summary?.kind === "text" && summary.text).toContain("node-cpu profile");
  });

  it("shows a problem as a notice above the boxes", async () => {
    const { view, panel } = open();
    await view.command("occurrence", scope, "open missing.cpuprofile", 60000, signal);
    const notice = panel().children[0];
    expect(notice?.kind === "text" && notice.text).toContain("No file missing.cpuprofile");
  });

  it("handles the boxes' submissions", async () => {
    const { view, panel } = open();
    const act = (nodeId: string, text: string) =>
      view.action(
        {
          occurrenceId: "occurrence",
          scope,
          nodeId,
          value: { kind: "input", text },
          remainingMs: 60000,
        } as never,
        signal,
      );
    await act("open", "app.cpuprofile");
    expect(kinds(panel().children)).toContain("table");
    const result = await act("run", "no-such-program-xyz");
    expect(result.status).toContain("no-such-program-xyz is not installed");
  });

  it("refreshes an open panel after a tool call, and leaves a closed one alone", async () => {
    const { box, view } = open();
    const published = () =>
      box.effects.filter((effect) => effect.kind === "presentation.publish").length;
    await view.refresh("occurrence", scope);
    expect(published()).toBe(0);
    await view.command("occurrence", scope, "", 60000, signal);
    await view.refresh("occurrence", scope);
    expect(published()).toBe(2);
  });
});
