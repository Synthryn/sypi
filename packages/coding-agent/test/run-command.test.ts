import { describe, expect, it } from "vitest";
import { resolveRunCommand } from "../src/cli/run-command.ts";

describe("sypi run contract", () => {
  it("normalizes named noninteractive inputs", () => {
    expect(
      resolveRunCommand([
        "run",
        "--prompt",
        "summarize",
        "--cwd",
        "../work",
        "--file",
        "README.md",
        "--file=notes.md",
        "--model",
        "openai/gpt-5",
        "--tool",
        "read",
        "--tool",
        "grep",
        "--session-id",
        "daily.1",
        "--mode",
        "json",
      ]),
    ).toEqual({
      kind: "success",
      command: {
        cwd: "../work",
        args: [
          "--print",
          "--mode",
          "json",
          "--session-id",
          "daily.1",
          "--model",
          "openai/gpt-5",
          "--tools",
          "read,grep",
          "@README.md",
          "@notes.md",
          "--",
          "summarize",
        ],
      },
    });
  });

  it("uses text and an ephemeral session by default", () => {
    expect(resolveRunCommand(["run", "--prompt=hello"])).toEqual({
      kind: "success",
      command: { args: ["--print", "--mode", "text", "--no-session", "--", "hello"] },
    });
  });

  it.each([
    [["run"], "run requires --prompt <text>"],
    [["run", "hello"], 'run only accepts named options; received "hello"'],
    [
      ["run", "--prompt", "hello", "--mode", "rpc"],
      '--mode must be one of text, json; received "rpc"',
    ],
    [
      ["run", "--prompt", "hello", "--session-id", "bad/id"],
      '--session-id must be a stable session id; received "bad/id"',
    ],
    [["run", "--prompt", "one", "--prompt", "two"], "--prompt may only be provided once"],
  ] as const)("rejects %j", (args, message) => {
    expect(resolveRunCommand(args)).toEqual({ kind: "error", message });
  });

  it("keeps root positional compatibility outside run", () => {
    expect(resolveRunCommand(["legacy root prompt"])).toEqual({ kind: "not-run" });
  });
});
