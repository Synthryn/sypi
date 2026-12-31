import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isHeadless } from "../../../../../apps/sypi/src/headless/args.ts";
import {
  openRuntime,
  runHeadless,
  type HeadlessIo,
} from "../../../../../apps/sypi/src/headless/index.ts";
import type { ControlObject } from "../../../../../packages/protocol/src/session-contract.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { eventually } from "../../../../helpers/eventually.ts";
import { io, sse, start, toolCall } from "../../headless/harness.ts";

/**
 * A person at a terminal: each entry is typed once the next question has been said, and the lines of
 * an array arrive together, as one read does.
 */
function atTerminal(typed: readonly (string | readonly string[])[]) {
  const captured = io();
  let asked = 0;
  let wake: (() => void) | undefined;
  const streams: HeadlessIo = {
    ...captured,
    stdout: (text) => {
      captured.stdout(text);
      if (!/(then Enter:|Your message:|\[y\/N\] )\n$/u.test(text)) return;
      asked += 1;
      wake?.();
    },
  };
  const said = async (count: number) => {
    const behind = () => asked < count;
    while (behind()) await new Promise<void>((resolve) => (wake = resolve));
  };
  const lines = (async function* () {
    for (const [at, group] of typed.entries()) {
      await said(at + 1);
      yield* typeof group === "string" ? [group] : group;
    }
    await said(typed.length + 1);
  })();
  return { streams, lines, captured };
}

const talk = async (
  runtime: Awaited<ReturnType<typeof start>>,
  typed: readonly (string | readonly string[])[],
  open = runtime.open,
) => {
  const { streams, lines, captured } = atTerminal(typed);
  const code = await runHeadless(["--screen-reader"], streams, {}, open, lines);
  return { code, out: captured.out };
};

const write = (path: string, content: string, id: string) =>
  toolCall("write", { path, mode: "create", expectedRevision: "target-absent", content }, id);

describe("sypi --screen-reader", () => {
  it("runs without the screen", () => {
    expect(isHeadless(["--screen-reader"])).toBe(true);
  });

  it("reads each reply once, as plain lines, and asks for the next message", async () => {
    const runtime = await start();
    const { code, out } = await talk(runtime, ["hello", "/model", "again", "/quit"]);
    expect(code).toBe(0);
    expect(out.match(/answer \d/gu)).toEqual(["answer 1", "answer 2"]);
    expect(out).toContain("Your message:\nanswer 1\nReply finished.\nYour message:");
    expect(out).toContain("Commands are not available");
    expect(out).not.toContain("\x1b");
  });

  it("says the text before a refused call apart from the answer after it", async () => {
    let asked = 0;
    const runtime = await start({
      files: true,
      fetcher: async () =>
        asked++ > 0
          ? sse({ content: "The answer is four." }, "stop")
          : sse(
              {
                content: "Let me read it",
                tool_calls: [
                  {
                    index: 0,
                    id: "c1",
                    type: "function",
                    function: { name: "read", arguments: "{}" },
                  },
                ],
              },
              "tool_calls",
            ),
    });
    const { out } = await talk(runtime, ["go", "/quit"]);
    expect(out).toContain("Let me read it\n");
    expect(out).toContain("read failed: Not run:");
    expect(out).toContain("\nThe answer is four.\n");
  });

  it("offers an approval as numbered choices and runs the tool only when allowed", async () => {
    const runtime = await start({ files: true });
    const made = join(runtime.workspace, "made.txt");
    const denied = await talk(runtime, ["please write it", "nonsense", "1", "/quit"]);
    expect(denied.out).toContain("1. Deny\n2. Allow once\nType a number, then Enter:");
    expect(denied.out.match(/Approval needed/gu)).toHaveLength(2);
    expect(existsSync(made)).toBe(false);
    const other = await start({ files: true });
    await talk(other, ["please write it", "2", "/quit"]);
    expect(existsSync(join(other.workspace, "made.txt"))).toBe(true);
  });

  it("offers a question's options by number", async () => {
    const runtime = await start();
    const { out } = await talk(runtime, ["please ask me", "2", "/quit"]);
    expect(out).toContain("Which colour?\n1. crimson\n2. teal");
    expect(out).toContain("All done.");
    expect(runtime.bodies.at(-1)).toContain("teal");
  });

  it("denies what is waiting when the input ends", async () => {
    const runtime = await start({ files: true });
    const { code } = await talk(runtime, ["please write it"]);
    expect(code).toBe(0);
    expect(existsSync(join(runtime.workspace, "made.txt"))).toBe(false);
  });

  it("says the added and removed lines before a file change can be allowed", async () => {
    let asked = 0;
    const edit = await start({
      files: true,
      fetcher: () =>
        Promise.resolve(
          asked++ === 0
            ? write("new.txt", "first\nse\u200bcond", "call-1")
            : sse({ content: "All done." }, "stop"),
        ),
    });
    const { out } = await talk(edit, ["please write it", "1", "/quit"]);
    expect(out).toContain(
      "The change adds 2 lines and removes 0 lines.\nAdded, line 1: first\nAdded, line 2: se⟨U+200B⟩cond\n1. Deny\n2. Allow once\nType",
    );
  });

  it("reads a long change a part at a time, on request, before it is answered", async () => {
    const content = Array.from({ length: 45 }, (_, at) => `row ${at + 1}`).join("\n");
    let asked = 0;
    const runtime = await start({
      files: true,
      fetcher: () =>
        Promise.resolve(
          asked++ === 0
            ? write("long.txt", content, "call-1")
            : sse({ content: "All done." }, "stop"),
        ),
    });
    const { out } = await talk(runtime, [
      "please write it",
      "3",
      "2",
      "3",
      "3",
      "3",
      "3",
      "2",
      "/quit",
    ]);
    // The 2 after the second part names nothing yet: that part is asked about again.
    const [first = "", second = "", again = "", third = ""] = out.split(
      "Type a number, then Enter:",
    );
    expect(again).toContain("Changed lines 21 to 40 of 45:");
    expect(first).toContain("adds 45 lines and removes 0 lines.\nChanged lines 1 to 20 of 45:");
    expect(first).toContain("row 20\n1. Deny\n3. Hear more of the change\n");
    expect(first).not.toContain("row 21");
    expect(`${first}${second}${again}`).not.toContain("Allow once");
    expect(second).toContain("Changed lines 21 to 40 of 45:\nAdded, line 21: row 21");
    expect(third).toContain(
      "Added, line 45: row 45\nApproval needed for create.\n1. Deny\n2. Allow once\n3. Hear the change again",
    );
    expect(third).not.toContain("Hear more");
    expect(existsSync(join(runtime.workspace, "long.txt"))).toBe(true);
  });

  it.each([[["1"]], [["3", "1"]], [["3", "3", "1"]]])(
    "denies a long change with 1 after any part (%j)",
    async (answers) => {
      let asked = 0;
      const runtime = await start({
        files: true,
        fetcher: () =>
          Promise.resolve(
            asked++ === 0
              ? write("long.txt", "row\n".repeat(45), "call-1")
              : sse({ content: "All done." }, "stop"),
          ),
      });
      await talk(runtime, ["please write it", ...answers, "/quit"]);
      expect(existsSync(join(runtime.workspace, "long.txt"))).toBe(false);
    },
  );

  it("never takes a line typed before an approval was said as its answer", async () => {
    const runtime = await start({ files: true });
    const { out } = await talk(runtime, [["please write it", "2"], "1", "/quit"]);
    expect(out).toContain("Not used as an answer, it was typed before the question: 2\n");
    expect(existsSync(join(runtime.workspace, "made.txt"))).toBe(false);
  });

  it("asks the second of two approvals afresh", async () => {
    let asked = 0;
    const runtime = await start({
      files: true,
      fetcher: () => {
        const at = asked++;
        return Promise.resolve(
          at < 2 ? write(`${at}.txt`, "x", `call-${at}`) : sse({ content: "All done." }, "stop"),
        );
      },
    });
    const { out } = await talk(runtime, ["please write both", ["2", "2"], "1", "/quit"]);
    expect(out).toContain("typed before the question: 2\n");
    expect(existsSync(join(runtime.workspace, "0.txt"))).toBe(true);
    expect(existsSync(join(runtime.workspace, "1.txt"))).toBe(false);
  });

  it("never takes a line typed before a question was said as its answer", async () => {
    const runtime = await start();
    const { out } = await talk(runtime, [["please ask me", "1"], "2", "/quit"]);
    expect(out).toContain("typed before the question: 1\n");
    expect(runtime.bodies.at(-1)).toContain("teal");
    expect(runtime.bodies.at(-1)).not.toContain('selected\\":[\\"crimson');
  });

  it("answers piped lines in the order given", async () => {
    const runtime = await start({ files: true });
    const streams = io("");
    await runHeadless(
      ["--screen-reader"],
      streams,
      {},
      runtime.open,
      (async function* () {
        yield* ["please write it", "2", "/quit"];
      })(),
    );
    expect(existsSync(join(runtime.workspace, "made.txt"))).toBe(true);
  });

  it("marks hidden characters in the question about an MCP tool", async () => {
    const runtime = await start();
    let raise: ((approval: ControlObject) => void) | undefined;
    let runId: (() => string | undefined) | undefined;
    const open: typeof runtime.open = async (options, env, client) => {
      runId = () => {
        client.flush();
        return Object.values(client.get().entities.runs).find((run) => run.status === "running")
          ?.id;
      };
      const session = await runtime.open(options, env, client);
      const { control } = session;
      // Not a spread: the session's `sessionId` is read live.
      return Object.assign(Object.create(session) as typeof session, {
        control: {
          ...control,
          hostTools: {
            ...control.hostTools,
            onApproval: (listener: (approval: ControlObject) => void) => {
              raise = listener;
              return () => undefined;
            },
            decide: () => Promise.resolve({ ok: true as const }),
          },
        },
      });
    };
    // The input ends at the question, which denies it and stops the run.
    const done = talk(runtime, ["hang forever"], open);
    const id = await eventually(() => {
      const found = runId?.();
      expect(found).toBeDefined();
      return found ?? "";
    });
    raise?.({
      approvalId: "p1",
      tool: "sea\u200brch",
      serverName: "do\u202ecs",
      arguments: { query: `ot\u{e0041}ter${" ".repeat(60)}end` },
      execution: { runId: id },
      selector: { family: "mcp", serverIdentity: "sha256:docs" },
    });
    const { out } = await done;
    expect(out).toContain("sea⟨U+200B⟩rch of server do⟨U+202E⟩cs");
    expect(out).toContain("ot⟨U+E0041⟩ter");
    expect(out).toContain("⟨60 spaces⟩");
  });

  it("asks a person at a terminal to trust the folder instead of sending them to one", async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-trust-"));
    try {
      const [home, folder] = [join(root, "home"), join(root, "folder")];
      mkdirSync(join(home, "config"), { recursive: true, mode: 0o700 });
      mkdirSync(folder);
      writeFileSync(join(home, "config", "settings.toml"), "[workspace]\nrequireTrust = true\n");
      const { streams, lines, captured } = atTerminal(["n"]);
      const code = await runHeadless(
        ["--screen-reader", "--workspace", folder, "--state-directory", join(root, "state")],
        streams,
        { SYPI_HOME: home },
        openRuntime,
        lines,
      );
      expect(code).toBe(1);
      expect(captured.out).toContain(`Do you trust the folder ${JSON.stringify(folder)}?`);
      expect(captured.err).toContain("is not trusted");
      expect(captured.err).not.toContain("from a terminal");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("sypi --screen-reader, finding the way", () => {
  it("stops one reply on the first interrupt and takes the next message", async () => {
    const runtime = await start();
    let interrupt: (() => boolean) | undefined;
    const { streams, lines, captured } = atTerminal(["hang forever", "after the hang", "/quit"]);
    const done = runHeadless(
      ["--screen-reader"],
      { ...streams, interruptible: (value) => void (interrupt = value) },
      {},
      runtime.open,
      lines,
    );
    await eventually(() => expect(runtime.bodies).toHaveLength(1));
    expect(interrupt?.()).toBe(true);
    // A second one while the reply is ending is not taken: it leaves.
    expect(interrupt?.()).toBe(false);
    expect(await done).toBe(0);
    expect(captured.out).toMatch(/Reply stopped\.\nYour message:\nanswer 2\nReply finished\./u);
    expect(interrupt).toBeUndefined();
  });

  it("names a continued session and says how to return", async () => {
    const runtime = await start();
    const first = await talk(runtime, ["hello", "/quit"]);
    const back = /To return: sypi --screen-reader --continue=(\S+)\n/u.exec(first.out)?.[1];
    expect(back).toBeDefined();
    const client = createClientStore();
    const other = await runtime.open({} as Parameters<typeof openRuntime>[0], {}, client);
    const found = (await other.control.library?.list())?.find((entry) => entry.id === back);
    if (found === undefined) throw new Error("the session was not listed");
    await other.control.library?.update(found, { title: "Retry loop" });
    await other.close();
    const { streams, lines, captured } = atTerminal(["/quit"]);
    await runHeadless(["--screen-reader", `--continue=${back}`], streams, {}, runtime.open, lines);
    expect(captured.out).toContain("Session: Retry loop.\n");
  });

  it("reads each choice's description with its label", async () => {
    let asked = false;
    const runtime = await start({
      fetcher: async () => {
        if (asked) return sse({ content: "All done." }, "stop");
        asked = true;
        return toolCall("ask", {
          question: "Which colour?",
          mode: "single",
          options: [{ label: "crimson", description: "A deep red." }],
          recommended: null,
          timeoutSeconds: null,
          intent: null,
        });
      },
    });
    const { out } = await talk(runtime, ["pick", "1", "/quit"]);
    expect(out).toContain("1. crimson: A deep red.\n");
    expect(out).toContain("All done.");
  });
});
