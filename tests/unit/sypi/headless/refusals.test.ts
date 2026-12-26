import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runHeadless } from "../../../../apps/sypi/src/headless/index.ts";
import { setCommandSafety } from "../../../../packages/runtime/src/sessions/command-policy.ts";
import { setDeniedPaths } from "../../../../packages/runtime/src/tools/denied-paths.ts";
import { asksToRun, caller, io, run, sse, start, toolCall } from "./harness.ts";
import { eventually } from "../../../helpers/eventually.ts";

const createFile = (path: string) =>
  toolCall(
    "write",
    { path, mode: "create", expectedRevision: "target-absent", content: "NEW" },
    `call-${path}`,
  );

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
      // The turn goes on, but a run that was refused something did not do what it was asked.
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
  });

  it.each([
    { name: "a dotenv file nobody allowed", path: ".env", says: "may hold secrets" },
    { name: "a path on the deny list", path: "secret/key.txt", says: "write:" },
  ])("fails the run and says why when it writes $name", async ({ path, says }) => {
    const runtime = await start({
      files: true,
      fetcher: (body) =>
        Promise.resolve(
          /"role":"tool"/u.test(body) ? sse({ content: "All done." }, "stop") : createFile(path),
        ),
    });
    mkdirSync(join(runtime.workspace, "secret"));
    setDeniedPaths(["secret"], runtime.workspace);
    try {
      const streams = io();
      const rc = await run(runtime, ["--print", "go", "--json", "--allow", "create"], streams);
      expect(rc).toBe(1);
      expect(streams.err).toContain("tool call refused: write:");
      expect(streams.err).toContain(says);
      const result = JSON.parse(streams.out) as { toolCalls: Record<string, unknown>[] };
      expect(result.toolCalls).toEqual([expect.objectContaining({ name: "write", refused: true })]);
      expect(existsSync(join(runtime.workspace, path))).toBe(false);
    } finally {
      setDeniedPaths([], "/");
    }
  });

  it("keeps exit 0 when the model corrects a write that did not fit the file", async () => {
    let requests = 0;
    const runtime = await start({
      files: true,
      fetcher: () => {
        requests++;
        return Promise.resolve(
          requests === 1
            ? createFile("taken.txt")
            : requests === 2
              ? createFile("free.txt")
              : sse({ content: "All done." }, "stop"),
        );
      },
    });
    writeFileSync(join(runtime.workspace, "taken.txt"), "OLD");
    const streams = io();
    const rc = await run(runtime, ["--print", "go", "--json", "--allow", "create"], streams);
    expect(streams.err).toBe("");
    expect(rc).toBe(0);
    const result = JSON.parse(streams.out) as { toolCalls: Record<string, unknown>[] };
    expect(result.toolCalls).toHaveLength(2);
    expect(result.toolCalls[0]).toMatchObject({ name: "write", status: "failed" });
    expect(result.toolCalls[0]).not.toHaveProperty("refused");
    expect(readFileSync(join(runtime.workspace, "taken.txt"), "utf8")).toBe("OLD");
    expect(readFileSync(join(runtime.workspace, "free.txt"), "utf8")).toBe("NEW");
  });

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
  });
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
  await eventually(() => expect(events[0]).toMatchObject({ type: "ready" }));
  input.send({ type: "prompt", text: "please run it" });
  await eventually(() => expect(events.some((e) => e["type"] === "done")).toBe(true));
  input.end();
  expect(await finished).toBe(0);
  return events.filter((e) => e["type"] === "tool_finished");
}

describe("sypi --mode ndjson refusals", () => {
  it("does not mark a command that exited non-zero as refused", async () => {
    const exited = await finishedCalls(await start({ command: ["/bin/sh", "-c", "exit 3"] }));
    expect(exited).toHaveLength(1);
    expect(exited[0]).toMatchObject({ name: "command" });
    expect(exited[0]).not.toHaveProperty("refused");
  });

  it("marks a refused call's tool_finished as refused", async () => {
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
  });
});
