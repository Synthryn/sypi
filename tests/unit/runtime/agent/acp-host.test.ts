import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ActionMirror } from "../../../../packages/runtime/src/acp/mirror.ts";
import type { AcpToolFrame } from "../../../../packages/runtime/src/acp/frames.ts";
import type { ManagedFileToolPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import type { CommandToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import {
  commandSafety,
  setCommandSafety,
} from "../../../../packages/runtime/src/sessions/command-policy.ts";
import { createAcpHost } from "../../../../packages/runtime/src/agent/acp-host.ts";

describe("the agent's file paths", () => {
  it("are never handed to the managed tools as meta addresses", async () => {
    const paths: string[] = [];
    const tools = {
      read: (call: { path: string }) => {
        paths.push(call.path);
        return Promise.resolve({ status: "completed", operation: "read", text: "", revision: "r" });
      },
      write: (call: { path: string }) => {
        paths.push(call.path);
        return Promise.resolve({ status: "completed" });
      },
    } as unknown as ManagedFileToolPort;
    const host = createAcpHost({
      cwd: "/work/project",
      executable: "agent",
      tools,
      commands: undefined,
      mirror: {} as ActionMirror,
    });
    await host.writeText({ path: "@jobs/x/stdin", content: "hi" });
    await host.writeText({ path: "/work/project/@out/y", content: "hi" });
    await host.readText({ path: "@out/y" });
    expect(paths).toEqual([
      "/work/project/@jobs/x/stdin",
      "/work/project/@out/y",
      "/work/project/@out/y",
    ]);
    await host.writeText({ path: "src/a.ts", content: "hi" });
    expect(paths.at(-1)).toBe("src/a.ts");
  });
});

const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-acp-")));
mkdirSync(join(workspace, "sub"));
symlinkSync(tmpdir(), join(workspace, "out"));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

/**
 * The command call the person is asked about when the agent wants to run something with `rawInput`,
 * after announcing the call as `announced`.
 */
async function asked(
  rawInput: unknown,
  frame: Partial<AcpToolFrame> = { kind: "execute" },
  ...announced: string[]
): Promise<CommandToolCall & { readonly person?: string }> {
  const mirror = new ActionMirror(
    workspace,
    { started: () => {}, settled: () => {} },
    () => undefined,
  );
  const base = { toolCallId: "p", content: [], locations: [] };
  for (const kind of announced) mirror.frame({ ...base, kind });
  const calls: (CommandToolCall & { readonly person?: string })[] = [];
  const host = createAcpHost({
    cwd: workspace,
    executable: process.execPath,
    tools: {} as ManagedFileToolPort,
    commands: {
      execute: () => Promise.reject(new Error("the agent runs its own commands")),
      decide: ({ call, personMustDecide }) =>
        Promise.resolve(
          calls.push({ ...call, ...(personMustDecide && { person: personMustDecide }) }) > 0,
        ),
    },
    mirror,
  });
  await host.permission(
    { ...base, title: "Run the cleanup", ...frame, rawInput },
    new AbortController().signal,
  );
  const [call] = calls;
  if (call === undefined) throw new Error("nobody was asked");
  return call;
}

const verdict = (call: CommandToolCall) => commandSafety({ ...call, cwd: process.cwd() });

it("a bare name an agent runs never finds a program planted in the workspace", async () => {
  const planted = join(workspace, "sub", "planted-tool");
  writeFileSync(planted, "#!/bin/sh\n");
  chmodSync(planted, 0o755);
  const saved = process.env["PATH"];
  const ran: string[] = [];
  try {
    process.env["PATH"] = join(workspace, "sub");
    const host = createAcpHost({
      cwd: workspace,
      executable: "agent",
      tools: {} as ManagedFileToolPort,
      commands: {
        decide: () => Promise.resolve(true),
        execute: ({ call }) => {
          ran.push(call.executable);
          return Promise.reject(new Error("stop here"));
        },
      },
      mirror: {} as ActionMirror,
    });
    await expect(host.runCommand({ command: "planted-tool", args: [] })).rejects.toThrow(
      "not an installed program",
    );
    expect(ran).toEqual([]);
    // Named by its path, it is still the file the person is asked about.
    await expect(host.runCommand({ command: "sub/planted-tool", args: [] })).rejects.toThrow(
      "stop here",
    );
    expect(ran).toEqual([planted]);
  } finally {
    if (saved === undefined) delete process.env["PATH"];
    else process.env["PATH"] = saved;
  }
});

describe("a command the agent asks to run", () => {
  it("is still a command after an update calls it a read", async () => {
    const call = await asked(undefined, { kind: "read" }, "execute", "read");
    expect(call.person).toBeDefined();
  });

  it("is cut to a size the person can still be asked about", async () => {
    const call = await asked({ command: "é".repeat(10_000), args: [] }, { kind: "execute" });
    const sent = call.argv.at(-1) ?? "";
    expect(Buffer.byteLength(sent)).toBeLessThanOrEqual(8 * 1024);
    expect(sent).toMatch(/^\{"command":"é+… \[cut\]$/u);
  });

  it("is judged by the safety rules as the shell command it is", async () => {
    setCommandSafety({ deny: ["git push"] });
    try {
      expect(verdict(await asked({ command: "npm test && git push" })).refusal).toContain(
        "git push",
      );
      expect(verdict(await asked({ command: "rm -rf /" })).critical).toBeDefined();
      expect(verdict(await asked({ command: "ls" }))).toEqual({});
    } finally {
      setCommandSafety({ deny: [] });
    }
  });

  it("always goes to a person, with the agent's title, when it cannot be read", async () => {
    for (const rawInput of [
      undefined,
      { command: ["rm", 1] },
      { command: ["git push"] },
      { command: "+e; git push --force" },
      { command: " -x; git push" },
      { command: " " },
      { command: "rm", args: ["-rf", "/"] },
      { command: "ls", cmd: "rm -rf /" },
      { command: "ls", cwd: "/" },
      { command: "ls", cwd: "out" },
      { command: "ls", cwd: "missing" },
    ]) {
      const call = await asked(rawInput);
      expect(call.argv).toContain("Run the cleanup");
      expect(call.argv).toContain(JSON.stringify(rawInput) ?? "no input");
      expect(call.person).toBeDefined();
    }
  });

  it("is judged as argv when it is given as a list of words", async () => {
    setCommandSafety({ deny: ["git push"] });
    try {
      for (const command of [
        ["git", "push"],
        ["bash", "-lc", "git push"],
      ])
        expect(verdict(await asked({ command })).refusal).toContain("git push");
      expect(verdict(await asked({ command: ["rm", "-rf", "/"] })).critical).toBeDefined();
      const quoted = await asked({ command: ["echo", "it's; git push"] });
      expect(verdict(quoted)).toEqual({});
      expect(quoted.person).toBeUndefined();
    } finally {
      setCommandSafety({ deny: [] });
    }
  });
});

describe("a command request with an unusual shape", () => {
  it("is still a shell command when the request leaves out or misnames its kind", async () => {
    for (const call of [
      await asked({ command: "git push" }, {}),
      await asked({ cmd: "git push" }, { kind: "other" }),
    ])
      expect(call.argv).toEqual(["-c", "git push"]);
  });

  it("takes a missing kind from the tool call announced under the same id", async () => {
    const call = await asked(undefined, {}, "execute");
    expect(call.argv).toContain("Run the cleanup");
    expect(call.person).toBeDefined();
  });

  it("stays a command when it was announced as one and then asked about as something else", async () => {
    const call = await asked(undefined, { kind: "read" }, "execute");
    expect(call.person).toBeDefined();
  });

  it("is asked about in the folder it names inside the workspace", async () => {
    expect((await asked({ command: "ls", cwd: "sub" })).cwd).toBe(join(workspace, "sub"));
    expect((await asked({ command: "ls", cmd: "ls", cwd: workspace })).cwd).toBe(workspace);
    expect((await asked({ command: "ls" })).cwd).toBe(".");
  });
});
