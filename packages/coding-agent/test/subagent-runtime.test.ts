import { describe, expect, it } from "vitest";
import { createSubagentRuntime } from "../src/core/subagent-runtime.ts";

function runtime() {
  return createSubagentRuntime({
    resolveProfile: (cwd: string, trusted: boolean) => ({ name: `${cwd}:${trusted}` }),
    projectPath: (domain: string, cwd: string) => `${cwd}/.sypi/${domain}`,
    surface: {
      board: { mount: "board" },
      form: { run: "form" },
      toolCard: { render: "card" },
      render: { rule: "rule" },
    },
    abort: { now: () => 1 },
  });
}

describe("SubagentRuntime", () => {
  it("keeps trusted profile, path, and host surfaces behind one typed boundary", () => {
    const subject = runtime();
    expect(subject.profile("/repo", true)).toEqual({ name: "/repo:true" });
    expect(subject.projectPath("subagents", "/repo")).toBe("/repo/.sypi/subagents");
    expect(subject.surface.board.mount).toBe("board");
    expect(subject.surface.form.run).toBe("form");
    expect(subject.surface.toolCard.render).toBe("card");
    expect(subject.surface.render.rule).toBe("rule");
  });

  it("cancels every child before replacing a generation without extension code", async () => {
    const subject = runtime();
    const first = await subject.start("first");
    const stopped: string[] = [];
    first.track("reader", { cancel: () => stopped.push("reader") });
    first.track("writer", { cancel: () => stopped.push("writer") });

    const second = await subject.start("reload");

    expect(first.signal.aborted).toBe(true);
    expect(stopped.toSorted()).toEqual(["reader", "writer"]);
    expect(second.generation).toBe(2);
    expect(second.signal.aborted).toBe(false);
  });

  it("cancels a live generation once on shutdown", async () => {
    const subject = runtime();
    const session = await subject.start("live");
    let calls = 0;
    session.track("child", { cancel: () => (calls += 1) });

    const receipt = await subject.shutdown();
    const repeated = await subject.shutdown();

    expect(receipt?.cancelled.subagent).toBe(1);
    expect(calls).toBe(1);
    expect(repeated).toBeUndefined();
  });
});
