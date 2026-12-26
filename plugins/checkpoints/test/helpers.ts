import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Checkpoints } from "../src/checkpoints.ts";
import { DEFAULTS, type Configuration } from "../src/config.ts";
import type { FileChange } from "../src/store.ts";

export const settings = (over: Partial<Configuration> = {}): Configuration => ({
  ...DEFAULTS,
  ...over,
});

/** A throwaway workspace and data folder with a recorder over them. */
export function sandbox(files: Record<string, string> = {}) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-checkpoints-")));
  const workspace = join(root, "work");
  const data = join(root, "data");
  mkdirSync(workspace);
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(workspace, path)), { recursive: true });
    writeFileSync(join(workspace, path), text);
  };
  for (const [path, text] of Object.entries(files)) put(path, text);
  const checkpoints = new Checkpoints(workspace, data);
  let batch = 0;
  return {
    root,
    workspace,
    checkpoints,
    put,
    read: (path: string) => readFileSync(join(workspace, path), "utf8"),
    exists: (path: string) => existsSync(join(workspace, path)),
    remove: () => rmSync(root, { recursive: true, force: true }),
    /** What the agent does in a run: the hook sees the call, the file changes, the next request settles it. */
    agentWrites(run: string, path: string, text: string, config = settings(), label = "") {
      const id = `batch-${++batch}`;
      checkpoints.settle("session", config, id);
      checkpoints.record("session", { id: run, label, prompt: label }, path, id, config);
      put(path, text);
      checkpoints.finished("session", id, config);
    },
    agentDeletes(run: string, path: string, config = settings()) {
      const id = `batch-${++batch}`;
      checkpoints.settle("session", config, id);
      checkpoints.record("session", { id: run, label: "" }, path, id, config);
      rmSync(join(workspace, path));
      checkpoints.finished("session", id, config);
    },
    settle: (config = settings()) => checkpoints.settle("session", config),
  };
}

/** The turn at `index` (oldest first) of the test session; a missing one fails the test. */
export function turnAt(box: ReturnType<typeof sandbox>, index: number) {
  const turn = box.checkpoints.turns("session")[index];
  if (!turn) throw new Error(`no turn ${index}`);
  return turn;
}
/** The change at `index` of a turn; a missing one fails the test. */
export function fileAt(turn: { readonly files: readonly FileChange[] }, index: number) {
  const file = turn.files[index];
  if (!file) throw new Error(`no file ${index}`);
  return file;
}
