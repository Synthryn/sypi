import { describe, expect, it } from "vitest";
import {
  createSubagentAdapterHost,
  createSubagentAdapterRegistration,
} from "../src/core/subagent-runtime.ts";

function runtime() {
  return createSubagentAdapterHost({
    resolveProfile: (cwd: string, trusted: boolean) => ({ name: `${cwd}:${trusted}` }),
    resolveRoster: () => ({}),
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

describe("SubagentAdapterHost boundary", () => {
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
    first.track("reader", {
      cancel: () => {
        stopped.push("reader");
      },
    });
    first.track("writer", {
      cancel: () => {
        stopped.push("writer");
      },
    });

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
    session.track("child", {
      cancel: () => {
        calls += 1;
      },
    });

    const receipt = await subject.shutdown();
    const repeated = await subject.shutdown();

    expect(receipt?.cancelled.subagent).toBe(1);
    expect(calls).toBe(1);
    expect(repeated).toBeUndefined();
  });

  it("replaces an unregistered adapter without leaking its stale children", async () => {
    const registration = createSubagentAdapterRegistration({
      resolveProfile: (cwd: string, trusted: boolean) => ({ name: `${cwd}:${trusted}` }),
      resolveRoster: () => new Map<string, { readonly name: string }>(),
      projectPath: (domain: string, cwd: string) => `${cwd}/.sypi/${domain}`,
      board: { mount: "board" },
      form: { run: "form" },
      toolCard: { render: "card" },
      render: { rule: "rule" },
      abort: { now: () => 1 },
    });
    const firstHost = registration.register();
    const first = await firstHost.start("first");
    let staleCancels = 0;
    first.track("stale", {
      cancel: () => {
        staleCancels += 1;
      },
    });

    await registration.unregister();
    const replacement = registration.register();
    const current = await replacement.start("replacement");
    let currentCancels = 0;
    current.track("current", {
      cancel: () => {
        currentCancels += 1;
      },
    });

    expect(registration.pointer()).toBe(replacement);
    expect(replacement).not.toBe(firstHost);
    expect(first.signal.aborted).toBe(true);
    expect(staleCancels).toBe(1);
    expect(current.signal.aborted).toBe(false);
    expect(currentCancels).toBe(0);

    await registration.unregister();
    expect(currentCancels).toBe(1);
    expect(registration.pointer()).toBeUndefined();
  });
});
