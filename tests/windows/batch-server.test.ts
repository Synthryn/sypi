import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startOwnedSession } from "../../packages/runtime/src/commands/process-runner.ts";
import { onPath } from "../../packages/runtime/src/mcp/project-file.ts";
import { passedCommandEnvironment } from "../../packages/runtime/src/sessions/command-policy.ts";
import { eventually } from "../helpers/eventually.ts";

/** Answers one line with its own process id and arguments, then stays. */
const SERVER = `
process.stdin.once("data", () =>
  console.log(JSON.stringify({ pid: process.pid, argv: process.argv.slice(2) })));
setInterval(() => {}, 1000);
`;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.skipIf(process.platform !== "win32")(
  "a server started by a batch file (needs cmd.exe; skipped elsewhere)",
  () => {
    let root = "";
    beforeAll(() => {
      root = realpathSync.native(mkdtempSync(join(tmpdir(), "sypi-batch-")));
      mkdirSync(join(root, "with space"));
      writeFileSync(join(root, "with space", "server.cjs"), SERVER);
      writeFileSync(
        join(root, "with space", "serve.cmd"),
        `@echo off\r\n"${process.execPath}" "%~dp0server.cjs" %*\r\n`,
      );
    });
    afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));

    it("gets its arguments as written, answers, and leaves nothing running", async () => {
      const found = onPath("serve", [join(root, "with space")].join(delimiter));
      expect(found).toBe(join(root, "with space", "serve.cmd"));
      const argv = ["a b", "x&echo injected", "|<>^()", "C:\\dir\\", ""];
      let output = "";
      const session = startOwnedSession({
        executable: found as string,
        argv,
        cwd: root,
        env: passedCommandEnvironment(),
        batchFiles: true,
        deadlineMs: 60_000,
        maxStdoutBytes: 10_000,
        maxStderrBytes: 10_000,
        maxPendingStdinBytes: 1_000,
        onStdout: (chunk) => {
          output += chunk.toString();
        },
      });
      await session.write(Buffer.from("go\n"));
      await eventually(() => expect(output).toContain("\n"));
      const reply = JSON.parse(output) as { pid: number; argv: string[] };
      expect(reply.argv).toEqual(argv);
      const result = await session.stop();
      expect(result.cleanup.status).toBe("complete");
      await eventually(() => expect(alive(reply.pid)).toBe(false));
    });
  },
);
