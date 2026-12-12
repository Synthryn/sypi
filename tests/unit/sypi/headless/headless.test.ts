import { Readable } from "node:stream";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runHeadless } from "../../../../apps/sypi/src/headless/index.ts";
import { setCommandSafety } from "../../../../packages/runtime/src/sessions/command-policy.ts";
import { asksToRun, caller, io, run, sse, start, toolCall } from "./harness.ts";

describe("sypi --print", () => {
  it("prints the streamed answer and exits 0", async () => {
    const runtime = await start();
    const streams = io();
    expect(await run(runtime, ["--print", "hello there"], streams)).toBe(0);
    expect(streams.out).toBe("answer 1\n");
    expect(streams.err).toBe("");
    expect(runtime.bodies[0]).toContain("hello there");
  }, 30_000);

  it("appends piped stdin to the prompt", async () => {
    const runtime = await start();
    const streams = io("--- a/file\n+++ b/file\n");
    expect(await run(runtime, ["--print", "review this"], streams)).toBe(0);
    expect(runtime.bodies[0]).toContain("review this");
    expect(runtime.bodies[0]).toContain("+++ b/file");
  }, 30_000);

  it("joins the prompt words and the piped text with one blank line, as -p did", async () => {
    const runtime = await start();
    const streams = io("piped diff\n");
    expect(await run(runtime, ["--print", "fix", "it"], streams)).toBe(0);
    expect(runtime.bodies[0]).toContain(JSON.stringify("fix it\n\npiped diff\n").slice(1, -1));
    // Control: whitespace-only input adds nothing.
    const blank = await start();
    expect(await run(blank, ["--print", "fix", "it"], io("  \n"))).toBe(0);
    expect(blank.bodies[0]).toContain('"fix it"');
  }, 30_000);

  it("takes the whole prompt from piped stdin when no words follow --print", async () => {
    const runtime = await start();
    expect(await run(runtime, ["--print"], io("fix it\n"))).toBe(0);
    expect(runtime.bodies[0]).toContain("fix it");
  }, 30_000);

  it("fails with a usage reason when there is no prompt at all", async () => {
    const runtime = await start();
    const streams = io();
    expect(await run(runtime, ["--print"], streams)).toBe(2);
    expect(streams.err).toContain("no prompt");
  });

  it("emits one JSON object with --json", async () => {
    const runtime = await start();
    const streams = io();
    expect(await run(runtime, ["--print", "hello", "--json"], streams)).toBe(0);
    const result = JSON.parse(streams.out) as Record<string, unknown>;
    expect(result).toMatchObject({
      ok: true,
      error: null,
      text: "answer 1",
      model: expect.any(String),
      sessionId: expect.any(String),
      toolCalls: [],
    });
    expect(result["usage"]).toMatchObject({ requests: expect.any(Number) });
  }, 30_000);

  it("never approves: a tool that needs approval fails the run and names the way to allow it", async () => {
    const runtime = await start();
    const streams = io();
    expect(await run(runtime, ["--print", "please run it"], streams)).toBe(1);
    expect(streams.err).toContain('approval needed for tool "command"');
    expect(streams.err).toContain("--allow command");
    expect(streams.out).not.toContain("All done.");
    // The run was stopped, so the model never saw a tool result.
    expect(runtime.bodies.some((body) => body.includes('"role":"tool"'))).toBe(false);
  }, 30_000);

  it("lets a tool named with --allow run once", async () => {
    const runtime = await start();
    const streams = io();
    expect(
      await run(runtime, ["--print", "please run it", "--allow", "command", "--json"], streams),
    ).toBe(0);
    const result = JSON.parse(streams.out) as { text: string; toolCalls: { status: string }[] };
    expect(result.text).toContain("All done.");
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]?.status).toBe("done");
    // Allow-once is not a grant: the next run asks again.
    const again = io();
    expect(await run(runtime, ["--print", "please run it"], again)).toBe(1);
    expect(again.err).toContain("approval needed");
  }, 60_000);

  it("lets --allow read list the workspace root, then runs the command --allow command gave", async () => {
    const steps = [
      toolCall("read", { path: ".", range: null }),
      asksToRun(["/usr/bin/touch", "listed.txt"]),
    ];
    const runtime = await start({
      files: true,
      command: ["/usr/bin/touch"],
      fetcher: (body) => {
        const answered = (body.match(/"role":"tool"/gu) ?? []).length;
        return Promise.resolve(steps[answered] ?? sse({ content: "All done." }, "stop"));
      },
    });
    const streams = io();
    const argv = ["--print", "go", "--json", "--allow", "read", "--allow", "command"];
    expect(await run(runtime, argv, streams)).toBe(0);
    expect(streams.err).toBe("");
    const result = JSON.parse(streams.out) as { toolCalls: { name: string; status: string }[] };
    expect(result.toolCalls.map(({ name, status }) => `${name}:${status}`)).toEqual([
      "read:done",
      "command:done",
    ]);
    expect(existsSync(join(runtime.workspace, "listed.txt"))).toBe(true);
  }, 60_000);

  it("refuses a critical command even under --allow command, and names why", async () => {
    const shapes: readonly (readonly [string, string])[] = [
      ["dd if=/dev/zero of=/dev/null bs=1 count=1; touch crit.txt", "writes directly to a device"],
      ["git push --force ./x main; touch crit.txt", "force-pushes git history"],
    ];
    for (const [script, why] of shapes) {
      const runtime = await start({ command: ["/bin/sh", "-c", script] });
      const streams = io();
      expect(await run(runtime, ["--print", "please run it", "--allow", "command"], streams)).toBe(
        1,
      );
      expect(streams.err).toContain("critical command refused");
      expect(streams.err).toContain(why);
      expect(existsSync(join(runtime.workspace, "crit.txt"))).toBe(false);
    }
    // Control: an ordinary dd into a file is not critical and --allow runs it.
    const plain = await start({
      command: ["/bin/sh", "-c", "dd if=/dev/zero of=out.bin bs=1 count=1"],
    });
    const streams = io();
    expect(await run(plain, ["--print", "please run it", "--allow", "command"], streams)).toBe(0);
    expect(existsSync(join(plain.workspace, "out.bin"))).toBe(true);
  }, 90_000);

  it("refuses a critical command sent with the workspace's absolute path as its directory", async () => {
    const script = "dd if=/dev/zero of=/dev/null bs=1 count=1; touch crit.txt";
    let workspace = "";
    const runtime = await start({
      command: ["/bin/bash"],
      fetcher: (body) =>
        Promise.resolve(
          /"role":"tool"/u.test(body)
            ? sse({ content: "All done." }, "stop")
            : asksToRun(["/bin/bash", "-c", script], workspace),
        ),
    });
    workspace = runtime.workspace;
    const streams = io();
    expect(await run(runtime, ["--print", "please run it", "--allow", "command"], streams)).toBe(1);
    expect(streams.err).toContain("critical command refused");
    expect(streams.err).toContain("writes directly to a device");
    expect(existsSync(join(runtime.workspace, "crit.txt"))).toBe(false);
  }, 60_000);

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
      // Before, the refusal could not be journaled and the turn was reported as a cut-off reply.
      expect(streams.err).toBe("");
      expect(rc).toBe(0);
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).toContain("deny pattern");
      expect(existsSync(join(runtime.workspace, "denied.txt"))).toBe(false);
    } finally {
      setCommandSafety({ deny: [] });
    }
  }, 60_000);

  it("fails the run when the runtime refuses an approval that --allow gave", async () => {
    const runtime = await start();
    const streams = io();
    const refusing: typeof runtime.open = async (options, env, client) => {
      const session = await runtime.open(options, env, client);
      const answer = session.control.approve.bind(session.control);
      session.control.approve = (id, choice, pattern) =>
        choice === "once"
          ? Promise.resolve({ ok: false, reason: "approval store down" })
          : answer(id, choice, pattern);
      return session;
    };
    expect(
      await runHeadless(["--print", "please run it", "--allow", "command"], streams, {}, refusing),
    ).toBe(1);
    expect(streams.err).toContain("approval store down");
  }, 60_000);

  it("--continue last adds to the previous session", async () => {
    const runtime = await start();
    const first = io();
    expect(await run(runtime, ["--print", "first question", "--json"], first)).toBe(0);
    const firstId = (JSON.parse(first.out) as { sessionId: string }).sessionId;
    const second = io();
    expect(
      await run(runtime, ["--print", "second question", "--continue=last", "--json"], second),
    ).toBe(0);
    expect((JSON.parse(second.out) as { sessionId: string }).sessionId).toBe(firstId);
    expect(runtime.bodies[1]).toContain("first question");
    expect(runtime.bodies[1]).toContain("answer 1");
    expect(runtime.bodies[1]).toContain("second question");
    const unknown = io();
    expect(await run(runtime, ["--print", "x", "--continue=nope"], unknown)).toBe(1);
    expect(unknown.err).toContain('no session "nope"');
  }, 60_000);
});

describe("sypi --mode ndjson", () => {
  it("round-trips a prompt, an approval request and its answer", async () => {
    const runtime = await start();
    const input = caller();
    const events: Record<string, unknown>[] = [];
    let buffer = "";
    const streams = {
      ...io(),
      stdout: (text: string) => {
        buffer += text;
        for (const line of buffer.split("\n").slice(0, -1)) {
          events.push(JSON.parse(line) as Record<string, unknown>);
        }
        buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
      },
    };
    const finished = runHeadless(
      ["--mode", "ndjson"],
      { ...streams, stdin: Readable.from([]) },
      {},
      runtime.open,
      // The caller's lines come from `input`, not the stdin stream.
      input.lines,
    );
    await vi.waitFor(() => expect(events[0]).toMatchObject({ type: "ready" }), { timeout: 20_000 });
    input.send({ type: "prompt", text: "please run it" });
    await vi.waitFor(
      () => expect(events.some((e) => e["type"] === "approval_request")).toBe(true),
      {
        timeout: 20_000,
      },
    );
    const request = events.find((e) => e["type"] === "approval_request");
    expect(request).toMatchObject({ tool: "command" });
    input.send({ type: "approval_answer", approvalId: request?.["approvalId"], choice: "once" });
    await vi.waitFor(() => expect(events.some((e) => e["type"] === "done")).toBe(true), {
      timeout: 30_000,
    });
    input.end();
    expect(await finished).toBe(0);
    const types = events.map((e) => e["type"]);
    expect(types).toEqual(
      expect.arrayContaining([
        "ready",
        "tool_started",
        "approval_request",
        "tool_finished",
        "text",
      ]),
    );
    expect(events.find((e) => e["type"] === "done")).toMatchObject({ ok: true });
    expect(
      events
        .filter((e) => e["type"] === "text")
        .map((e) => e["text"])
        .join(""),
    ).toContain("All done.");
  }, 60_000);

  it("refuses an approval answer it did not raise, and EOF denies the one it did", async () => {
    const runtime = await start();
    const input = caller();
    const events: Record<string, unknown>[] = [];
    const finished = runHeadless(
      ["--mode", "ndjson"],
      {
        ...io(),
        stdout: (text) => {
          for (const line of text.split("\n").filter(Boolean))
            events.push(JSON.parse(line) as Record<string, unknown>);
        },
      },
      {},
      runtime.open,
      input.lines,
    );
    await vi.waitFor(() => expect(events[0]).toMatchObject({ type: "ready" }), { timeout: 20_000 });
    input.send({ type: "prompt", text: "please run it" });
    await vi.waitFor(
      () => expect(events.some((e) => e["type"] === "approval_request")).toBe(true),
      {
        timeout: 20_000,
      },
    );
    input.send({ type: "approval_answer", approvalId: "someone-elses", choice: "once" });
    await vi.waitFor(
      () =>
        expect(events).toContainEqual({
          type: "error",
          message: "approval_answer: that approval is not waiting on this run",
        }),
      { timeout: 10_000 },
    );
    // The own approval is still waiting: the refusal did not answer it.
    expect(events.some((e) => e["type"] === "tool_finished")).toBe(false);
    input.end();
    expect(await finished).toBe(0);
    expect(events.find((e) => e["type"] === "done")).toMatchObject({ ok: false });
  }, 60_000);

  it("reports a malformed line without ending the run", async () => {
    const runtime = await start();
    const input = caller();
    const out: string[] = [];
    const finished = runHeadless(
      ["--mode", "ndjson"],
      { ...io(), stdout: (text) => void out.push(text) },
      {},
      runtime.open,
      input.lines,
    );
    input.send("not an object");
    input.end();
    expect(await finished).toBe(0);
    expect(out.join("")).toContain('"type":"error"');
  }, 30_000);
});
