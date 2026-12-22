import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Io } from "../../../../apps/sypi/src/cli/shared-io.ts";
import type { ModelsSource } from "../../../../apps/sypi/src/runtime/models.ts";
import { afterAll } from "vitest";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

export interface Harness extends Io {
  readonly home: string;
  readonly workspace: string;
  readonly stdout: string[];
  readonly stderr: string[];
  readonly asked: string[];
  readonly text: () => string;
}

/** An isolated SyPi home and workspace with scripted answers; `source` stands in for the runtime. */
export function harness(
  options: {
    answers?: string[];
    source?: ModelsSource;
    env?: NodeJS.ProcessEnv;
    interactive?: boolean;
  } = {},
): Harness {
  const root = mkdtempSync(join(tmpdir(), "sypi-cli-"));
  temporaryRoots.push(root);
  const home = join(root, "home");
  const workspace = join(root, "work");
  mkdirSync(home);
  mkdirSync(workspace);
  const stdout: string[] = [];
  const stderr: string[] = [];
  const asked: string[] = [];
  const answers = [...(options.answers ?? [])];
  return {
    home,
    workspace,
    stdout,
    stderr,
    asked,
    text: () => stdout.join(""),
    out: (text) => void stdout.push(text),
    err: (text) => void stderr.push(text),
    env: { SYPI_HOME: home, ...options.env },
    cwd: workspace,
    interactive: options.interactive ?? false,
    ask: (question) => {
      asked.push(question);
      return Promise.resolve(answers.shift() ?? "");
    },
    models: () => {
      if (options.source === undefined) throw new Error("no runtime in this test");
      return Promise.resolve({ source: options.source, close: () => Promise.resolve() });
    },
  };
}
