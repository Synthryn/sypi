import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runHeadless } from "../../../../apps/sypi/src/headless/index.ts";
import { setCommandSafety } from "../../../../packages/runtime/src/sessions/command-policy.ts";
import { asksToRun, caller, io, run, sse, start } from "./harness.ts";

describe("sypi --print refusals", () => {
  it("journals a deny-pattern refusal and hands its reason to the model instead of failing the turn", async () => {
    const bodies: string[] = [];
    const runtime = await start({
      command: ["/usr/bin/touch"],
      fetcher: (body) => {
        bodies.push(body);
        return Promise.resolve(
          /"role":"tool"/u.test(body)
            ? sse({ content: "All done." }, "stop")
            : asksToRun(["/usr/bin/touch", "denied.txt"]),
        );
      },
    });
    setCommandSafety({ deny: ["touch"] });
    try {
      const streams = io();
      const rc = await run(runtime, ["--print", "go", "--json", "--allow", "command"], streams);
      // Before, the refusal could not be journaled and the turn was reported as a cut-off reply. The
      // turn goes on, but a run that was refused something did not do what it was asked.
      expect(streams.err).toContain("tool call refused: command:");
      expect(rc).toBe(1);
      const result = JSON.parse(streams.out) as { toolCalls: Record<string, unknown>[] };
      expect(result.toolCalls).toEqual([
        expect.objectContaining({ name: "command", refused: true }),
      ]);
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).toContain("deny pattern");
      expect(existsSync(join(runtime.workspace, "denied.txt"))).toBe(false);
    } finally {
      setCommandSafety({ deny: [] });
    }
  }, 60_000);

  it("keeps exit 0 for a command that ran and exited non-zero: only a refused call fails the run", async () => {
    const runtime = await start({ command: ["/bin/sh", "-c", "exit 3"] });
    const streams = io();
    const argv = ["--print", "please run it", "--json", "--allow", "command"];
    expect(await run(runtime, argv, streams)).toBe(0);
    expect(streams.err).toBe("");
    const result = JSON.parse(streams.out) as { toolCalls: Record<string, unknown>[] };
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]?.["name"]).toBe("command");
    expect(result.toolCalls[0]).not.toHaveProperty("refused");
  }, 60_000);
});

// Answers every approval once and returns the tool_finished events of one prompt.
async function finishedCalls(runtime: Awaited<ReturnType<typeof start>>) {
  const input = caller();
  const events: Record<string, unknown>[] = [];
  const finished = runHeadless(
    ["--mode", "ndjson"],
    {
      ...io(),
      stdout: (text) => {
        for (const line of text.split("\n").filter(Boolean)) {
          const event = JSON.parse(line) as Record<string, unknown>;
          events.push(event);
          if (event["type"] === "approval_request")
            input.send({
              type: "approval_answer",
              approvalId: event["approvalId"],
              choice: "once",
            });
        }
      },
    },
    {},
    runtime.open,
    input.lines,
  );
  await vi.waitFor(() => expect(events[0]).toMatchObject({ type: "ready" }), {
    timeout: 20_000,
  });
  input.send({ type: "prompt", text: "please run it" });
  await vi.waitFor(() => expect(events.some((e) => e["type"] === "done")).toBe(true), {
    timeout: 30_000,
  });
  input.end();
  expect(await finished).toBe(0);
  return events.filter((e) => e["type"] === "tool_finished");
}

describe("sypi --mode ndjson refusals", () => {
  it("marks a refused call's tool_finished as refused, and a command that exited non-zero not", async () => {
    const exited = await finishedCalls(await start({ command: ["/bin/sh", "-c", "exit 3"] }));
    expect(exited).toHaveLength(1);
    expect(exited[0]).toMatchObject({ name: "command" });
    expect(exited[0]).not.toHaveProperty("refused");
    const denying = await start({
      command: ["/usr/bin/touch"],
      fetcher: (body) =>
        Promise.resolve(
          /"role":"tool"/u.test(body)
            ? sse({ content: "All done." }, "stop")
            : asksToRun(["/usr/bin/touch", "denied.txt"]),
        ),
    });
    setCommandSafety({ deny: ["touch"] });
    try {
      expect(await finishedCalls(denying)).toEqual([
        expect.objectContaining({ name: "command", status: "failed", refused: true }),
      ]);
    } finally {
      setCommandSafety({ deny: [] });
    }
  }, 90_000);
});
