import { describe, expect, it } from "vitest";
import { createNarrator } from "../../../../../apps/sypi/src/features/linear/narrator.ts";
import type { ClientState } from "../../../../../apps/sypi/src/state/client-store.ts";
import { configWith } from "../testing.tsx";

interface Turn {
  readonly reply?: string;
  readonly call?: "running" | "done";
  readonly approval?: "pending" | "approved";
  readonly run: "running" | "done";
}

const state = ({ reply, call, approval, run }: Turn): ClientState =>
  ({
    activeSessionId: "s",
    entities: {
      sessions: { s: { messageIds: reply === undefined ? [] : ["m"], runIds: ["r"] } },
      messages: {
        m: {
          id: "m",
          role: "assistant",
          blockIds: ["b"],
          toolCallIds: call === undefined ? [] : ["c"],
        },
      },
      blocks: { b: { id: "b", kind: "text", text: reply ?? "" } },
      toolCalls: { c: { id: "c", name: "command", status: call } },
      runs: { r: { id: "r", status: run } },
      asks: {},
      approvals:
        approval === undefined
          ? {}
          : {
              a: {
                id: "a",
                sessionId: "s",
                prompt: "Run a command",
                status: approval,
                detail: { tool: "command", arguments: "git status", scope: "" },
              },
            },
    },
  }) as unknown as ClientState;

const lines = (narrate: ReturnType<typeof createNarrator>, turn: Turn) =>
  narrate(state(turn)).map((line) => line.text);

describe("linear mode narration", () => {
  it("reads a streaming reply a whole sentence at a time, each once", () => {
    const narrate = createNarrator(() => configWith({}));
    narrate(state({ run: "running" }));
    expect(lines(narrate, { run: "running", reply: "One. Tw" })).toEqual(["One."]);
    expect(lines(narrate, { run: "running", reply: "One. Two. Thr" })).toEqual(["Two."]);
    expect(lines(narrate, { run: "done", reply: "One. Two. Three" })).toEqual([
      "Three",
      "Reply finished.",
    ]);
    expect(lines(narrate, { run: "done", reply: "One. Two. Three" })).toEqual([]);
  });

  it("reads Markdown without its signs, and keeps code as written", () => {
    const narrate = createNarrator(() => configWith({}));
    narrate(state({ run: "running" }));
    const reply = [
      "## The **retry loop**",
      "- see [the docs](https://example.com) and `max_tries`",
      "| Name | Value |",
      "| --- | :---: |",
      "| *wait* | 2 |",
      "```ts",
      "const a = b ** 2; // **not bold**",
      "```",
    ].join("\n");
    expect(lines(narrate, { run: "done", reply })[0]).toBe(
      [
        "The retry loop",
        "see the docs and max_tries",
        "Name, Value.",
        "",
        "wait, 2.",
        "Code, ts:",
        "const a = b ** 2; // **not bold**",
        "End of code.",
      ].join("\n"),
    );
  });

  it("knows a sentence that arrives inside a code block for code", () => {
    const narrate = createNarrator(() => configWith({}));
    narrate(state({ run: "running" }));
    const head = "```\nrun it. ";
    narrate(state({ run: "running", reply: head }));
    expect(lines(narrate, { run: "done", reply: `${head}\n# **keep**\n` })[0]).toBe("# **keep**");
  });

  it("says how to answer a question with the number keys", () => {
    const narrate = createNarrator(() => configWith({}));
    const asked = state({ run: "running" });
    Object.assign(asked.entities.asks, {
      q: {
        id: "q",
        callId: "call-q",
        sessionId: "s",
        status: "pending",
        mode: "single",
        question: "Which?",
        options: [{ label: "pnpm" }, { label: "npm" }],
      },
    });
    expect(narrate(asked)[0]?.text).toBe(
      "Question: Which? 1. pnpm. 2. npm. Press a number from 1 to 2 to choose, or use the arrow keys, then Enter to send. In the answer field, press Escape first.",
    );
  });

  it("asks for an approval after the reply and the call it belongs to, then says the answer", () => {
    const narrate = createNarrator(() => configWith({}));
    narrate(state({ run: "running" }));
    const asked = narrate(
      state({ run: "running", reply: "Checking", call: "running", approval: "pending" }),
    );
    expect(asked.map((line) => line.urgent === true)).toEqual([false, false, true]);
    expect(asked.map((line) => line.text).slice(0, 2)).toEqual(["Checking", "Running command."]);
    expect(asked[2]?.text).toMatch(/^Approval needed: command\. git status\. .*alt\+w.*ctrl\+x/u);
    expect(
      lines(narrate, { run: "running", reply: "Checking", call: "done", approval: "approved" }),
    ).toEqual(["command finished.", "Allowed."]);
  });

  it("does not read a session's history out, but does say what still waits for an answer", () => {
    const narrate = createNarrator(() => configWith({}));
    const first = lines(narrate, {
      run: "running",
      reply: "Old words.",
      call: "done",
      approval: "pending",
    });
    expect(first).toEqual([expect.stringMatching(/^Approval needed/u)]);
  });

  it("says the details of a request when they arrive and when they change, each once", () => {
    const narrate = createNarrator(() => configWith({}));
    narrate(state({ run: "running" }));
    const base = state({ run: "running", approval: "pending" });
    const request = (args?: string) =>
      narrate({
        ...base,
        entities: {
          ...base.entities,
          approvals: {
            a: {
              id: "a",
              sessionId: "s",
              prompt: "command",
              status: "pending",
              ...(args === undefined
                ? {}
                : { detail: { tool: "command", arguments: args, scope: "" } }),
            },
          },
        },
      } as unknown as ClientState).map((line) => line.text);
    const [bare] = request();
    expect(bare).toMatch(/^Approval needed: command\. Loading details.*Deny/u);
    expect(bare).not.toContain("Allow");
    expect(request()).toEqual([]);
    expect(request("git status")).toEqual([expect.stringMatching(/git status.*Allow once/u)]);
    expect(request("git status")).toEqual([]);
    expect(request("git push")).toEqual([expect.stringContaining("git push")]);
    expect(lines(narrate, { run: "running", approval: "approved" })).toEqual(["Allowed."]);
  });

  it("says a file change before the answers, and holds the rest of a long one for asking", () => {
    const narrate = createNarrator(() => configWith({}));
    narrate(state({ run: "running" }));
    const rows = Array.from({ length: 25 }, (_, at) => `+row ${at + 1}`).join("\n");
    const base = state({ run: "running", approval: "pending" });
    const asked = narrate({
      ...base,
      entities: {
        ...base.entities,
        approvals: {
          a: {
            id: "a",
            sessionId: "s",
            prompt: "Change a file",
            status: "pending",
            detail: {
              tool: "create",
              arguments: "path: f",
              scope: "",
              diff: {
                patch: `--- f\n+++ f\n@@ -1,0 +1,25 @@\n${rows}`,
                added: 25,
                removed: 0,
                truncated: false,
              },
            },
          },
        },
      },
    } as unknown as ClientState).at(-1);
    expect(asked?.text).toContain("adds 25 lines");
    expect(asked?.text).toContain("Added, line 20: row 20\n Before you answer, Tab to Hear more");
    expect(asked?.text).not.toContain("row 21");
    expect(asked?.more?.pages).toEqual([expect.stringContaining("Added, line 25: row 25")]);
  });
});
