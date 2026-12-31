import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { resumeRequested } from "../../../../apps/sypi/src/features/session-commands/resume-last.ts";
import { parseHeadless } from "../../../../apps/sypi/src/headless/args.ts";
import { openRuntime, runHeadless } from "../../../../apps/sypi/src/headless/index.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { io, start } from "./harness.ts";

it.each([
  { named: "by its own path", linked: false },
  { named: "by a link to it", linked: true },
])(
  "an interactive --continue takes up the --print session of a workspace the runtime was started on $named, never another workspace's",
  async ({ linked }) => {
    const { stateDirectory, workspace } = await start({ linked });
    const home = mkdtempSync(join(tmpdir(), "sypi-printed-home-"));
    const other = join(workspace, "..", "other");
    mkdirSync(other);
    const env = { SYPI_HOME: home };
    const connect = ["--connect", stateDirectory, "--workspace"];
    const argv = (folder: string) => ["--print", "--json", "hi", ...connect, folder];
    const print = async (folder: string): Promise<string> => {
      const streams = io();
      expect(await runHeadless(argv(folder), streams, env)).toBe(0);
      return (JSON.parse(streams.out) as { sessionId: string }).sessionId;
    };
    const client = createClientStore();
    try {
      const printed = await print(workspace);
      expect(await print(other)).not.toBe(printed);
      const session = await openRuntime(parseHeadless(argv(workspace)), env, client);
      try {
        const problems: string[] = [];
        const report = (problem: string) => void problems.push(problem);
        const where = { home, workspace };
        expect(await resumeRequested(session, where, { kind: "last" }, report)).toBe(printed);
        expect(problems).toEqual([]);
      } finally {
        await session.close();
      }
    } finally {
      client.dispose();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
