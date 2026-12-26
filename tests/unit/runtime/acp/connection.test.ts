import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AcpConnection,
  type AcpHost,
  type AcpTurnSink,
} from "../../../../packages/runtime/src/acp/connection.ts";
import type { AcpToolFrame } from "../../../../packages/runtime/src/acp/frames.ts";

const FAKE = fileURLToPath(new URL("./fake-agent.fixture.mjs", import.meta.url));
const CLIENT = { name: "sypi", title: "SyPi", version: "9.9.9" };

function open(config: object): Promise<AcpConnection> {
  return AcpConnection.open(
    {
      command: process.execPath,
      args: [FAKE, JSON.stringify(config)],
      cwd: process.cwd(),
      env: process.env,
    },
    CLIENT,
  );
}

const host = (overrides: Partial<AcpHost> = {}): AcpHost => ({
  permission: () => Promise.resolve(false),
  readText: () => Promise.reject(new Error("unexpected read")),
  writeText: () => Promise.reject(new Error("unexpected write")),
  runCommand: () => Promise.reject(new Error("unexpected command")),
  ...overrides,
});

interface Heard {
  text: string;
  thought: string;
  frames: string[];
}

function listen(): { sink: AcpTurnSink; heard: Heard } {
  const heard: Heard = { text: "", thought: "", frames: [] };
  return {
    heard,
    sink: {
      text: (chunk) => void (heard.text += chunk),
      thought: (chunk) => void (heard.thought += chunk),
      toolCall: (frame) => void heard.frames.push(`call:${frame.toolCallId}`),
      toolUpdate: (frame) => void heard.frames.push(`update:${frame.toolCallId}`),
    },
  };
}

const chunk = (kind: string, text: string) => ({
  update: { sessionUpdate: kind, content: { type: "text", text } },
});

/** The agent's closing report of what it saw and what the client answered. */
function results(text: string): Record<string, unknown> {
  const start = text.indexOf("RESULTS ");
  return JSON.parse(text.slice(start + "RESULTS ".length)) as Record<string, unknown>;
}

async function prompt(
  config: object,
  hostPort: AcpHost,
  signal = new AbortController().signal,
): Promise<{ heard: Heard; stop: string; report: Record<string, unknown> }> {
  const connection = await open(config);
  try {
    const { sessionId } = await connection.newSession(process.cwd());
    const { sink, heard } = listen();
    const stop = await connection.prompt(sessionId, "do the work", sink, hostPort, signal);
    return { heard, stop, report: results(heard.text) };
  } finally {
    connection.close();
  }
}

describe("an ACP turn", () => {
  it("streams text and thinking in order and says honestly what SyPi is", async () => {
    const { heard, stop, report } = await prompt(
      {
        steps: [
          chunk("agent_thought_chunk", "Looking at "),
          chunk("agent_thought_chunk", "the code."),
          chunk("agent_message_chunk", "Hello "),
          chunk("agent_message_chunk", "there. "),
        ],
      },
      host(),
    );
    expect(stop).toBe("end_turn");
    expect(heard.thought).toBe("Looking at the code.");
    expect(heard.text.startsWith("Hello there. RESULTS")).toBe(true);
    expect(report["client"]).toMatchObject({
      clientInfo: CLIENT,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true },
    });
    expect(report["prompt"]).toEqual([{ type: "text", text: "do the work" }]);
  });

  it("lists the models of the plan and offers only the agent's own sign-in method", async () => {
    const connection = await open({
      authMethods: [{ id: "oauth-personal", name: "Google" }],
      models: [
        { modelId: "gemini-a", name: "Gemini A" },
        { modelId: "gemini-b", name: "Gemini B" },
      ],
    });
    try {
      expect(connection.authMethods).toEqual([{ id: "oauth-personal", name: "Google" }]);
      const opened = await connection.newSession(process.cwd());
      expect(opened.models).toEqual([
        { id: "gemini-a", name: "Gemini A" },
        { id: "gemini-b", name: "Gemini B" },
      ]);
      expect(opened.currentModelId).toBe("gemini-a");
    } finally {
      connection.close();
    }
  });
});

it("picks the model through the config option when the agent offers one", async () => {
  const connection = await open({
    configOptions: [
      {
        id: "llm",
        category: "model",
        type: "select",
        currentValue: "gemini-a",
        options: [{ group: "g", name: "G", options: [{ value: "gemini-a", name: "Gemini A" }] }],
      },
    ],
  });
  try {
    const opened = await connection.newSession(process.cwd());
    expect(opened.models).toEqual([{ id: "gemini-a", name: "Gemini A" }]);
    expect(opened.currentModelId).toBe("gemini-a");
    // This agent refuses `session/set_model` and any option id it did not offer.
    await expect(connection.setModel(opened.sessionId, "gemini-a")).resolves.toBeUndefined();
  } finally {
    connection.close();
  }
});

const ask = (name: string) => ({
  ask: {
    name,
    method: "session/request_permission",
    params: {
      toolCall: { toolCallId: "t1", title: "Edit a.ts", kind: "edit" },
      options: [
        { optionId: "always", name: "Always", kind: "allow_always" },
        { optionId: "once", name: "Once", kind: "allow_once" },
        { optionId: "no-always", name: "Never", kind: "reject_always" },
        { optionId: "no", name: "No", kind: "reject_once" },
      ],
    },
  },
});

describe("permission requests", () => {
  it("answers an allowed request with the one-time allow, never a standing one", async () => {
    const seen: AcpToolFrame[] = [];
    const { report } = await prompt(
      { steps: [ask("answer")] },
      host({
        permission: (frame) => {
          seen.push(frame);
          return Promise.resolve(true);
        },
      }),
    );
    expect(report["answer"]).toEqual({ outcome: { outcome: "selected", optionId: "once" } });
    expect(seen).toMatchObject([{ toolCallId: "t1", title: "Edit a.ts", kind: "edit" }]);
  });

  it("answers a refused request with the one-time reject", async () => {
    const { report } = await prompt({ steps: [ask("answer")] }, host());
    expect(report["answer"]).toEqual({ outcome: { outcome: "selected", optionId: "no" } });
  });

  it("cancels the request when the run was stopped while it was being decided", async () => {
    const controller = new AbortController();
    const { report } = await prompt(
      { steps: [ask("answer")] },
      host({
        permission: () => {
          controller.abort();
          return Promise.resolve(true);
        },
      }),
      controller.signal,
    );
    expect(report["answer"]).toEqual({ outcome: { outcome: "cancelled" } });
  });
});

describe("what the agent asks of SyPi itself", () => {
  it("reads, writes and runs commands only through the host", async () => {
    const calls: string[] = [];
    const { report } = await prompt(
      {
        steps: [
          {
            ask: {
              name: "read",
              method: "fs/read_text_file",
              params: { path: "a.txt", line: 2, limit: 1 },
            },
          },
          {
            ask: {
              name: "write",
              method: "fs/write_text_file",
              params: { path: "b.txt", content: "x" },
            },
          },
          {
            ask: {
              name: "terminal",
              method: "terminal/create",
              params: { command: "echo", args: ["hi"], env: [{ name: "A", value: "1" }] },
            },
          },
          {
            ask: {
              name: "output",
              method: "terminal/output",
              params: { terminalId: "terminal-1" },
            },
          },
          { ask: { name: "unknown", method: "fs/delete", params: { path: "a.txt" } } },
        ],
      },
      host({
        readText: (input) => {
          calls.push(`read ${input.path} ${input.line} ${input.limit}`);
          return Promise.resolve("line two");
        },
        writeText: (input) => {
          calls.push(`write ${input.path} ${input.content}`);
          return Promise.resolve();
        },
        runCommand: (input) => {
          calls.push(`run ${input.command} ${input.args.join(" ")} ${JSON.stringify(input.env)}`);
          return Promise.resolve({ output: "hi\n", truncated: false, exitCode: 0, signal: null });
        },
      }),
    );
    expect(calls).toEqual(["read a.txt 2 1", "write b.txt x", 'run echo hi {"A":"1"}']);
    expect(report["read"]).toEqual({ content: "line two" });
    expect(report["terminal"]).toEqual({ terminalId: "terminal-1" });
    expect(report["output"]).toEqual({
      output: "hi\n",
      truncated: false,
      exitStatus: { exitCode: 0, signal: null },
    });
    expect(report["unknown"]).toMatchObject({ code: -32601 });
  });

  it("tells the agent a refused file operation was refused, not that it failed oddly", async () => {
    const { report } = await prompt(
      {
        steps: [
          { ask: { name: "read", method: "fs/read_text_file", params: { path: "../secret" } } },
        ],
      },
      host({ readText: () => Promise.reject(new Error("outside the workspace")) }),
    );
    expect(report["read"]).toMatchObject({ code: -32603 });
  });
});

describe("stopping a turn", () => {
  it("sends the agent a cancel and ends the prompt as cancelled", async () => {
    const controller = new AbortController();
    const connection = await open({ steps: [{ untilCancelled: true }] });
    try {
      const { sessionId } = await connection.newSession(process.cwd());
      const { sink } = listen();
      const running = connection.prompt(sessionId, "work", sink, host(), controller.signal);
      controller.abort();
      await expect(running).resolves.toBe("cancelled");
    } finally {
      connection.close();
    }
  });

  describe("the grace period after a stop", () => {
    afterEach(() => vi.useRealTimers());

    it("leaves the agent running once it answered the cancel", async () => {
      const controller = new AbortController();
      const connection = await open({ steps: [{ untilCancelled: true }] });
      try {
        const { sessionId } = await connection.newSession(process.cwd());
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const running = connection.prompt(
          sessionId,
          "work",
          listen().sink,
          host(),
          controller.signal,
        );
        controller.abort();
        await expect(running).resolves.toBe("cancelled");
        vi.advanceTimersByTime(60_000);
        expect(connection.alive).toBe(true);
      } finally {
        connection.close();
      }
    });

    it("stops an agent that never answered the cancel", async () => {
      const controller = new AbortController();
      const connection = await open({ steps: [{ stall: true }] });
      try {
        const { sessionId } = await connection.newSession(process.cwd());
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const running = connection.prompt(
          sessionId,
          "work",
          listen().sink,
          host(),
          controller.signal,
        );
        const outcome = running.then(
          () => "answered",
          () => "closed",
        );
        controller.abort();
        vi.advanceTimersByTime(5_001);
        expect(await outcome).toBe("closed");
        expect(connection.alive).toBe(false);
      } finally {
        connection.close();
      }
    });
  });

  it("does not start a prompt for a run stopped before it began", async () => {
    const controller = new AbortController();
    controller.abort();
    const connection = await open({
      steps: [{ update: chunk("agent_message_chunk", "x").update }],
    });
    try {
      const { sessionId } = await connection.newSession(process.cwd());
      const { sink, heard } = listen();
      await expect(
        connection.prompt(sessionId, "work", sink, host(), controller.signal),
      ).resolves.toBe("cancelled");
      expect(heard.text).toBe("");
      expect(connection.busy).toBe(false);
    } finally {
      connection.close();
    }
  });
});
