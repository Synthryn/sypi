import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { recordRuntimeWorkspace } from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import { attachOrStartRuntime } from "./runtime-host.ts";

const RUNTIME = new URL("../../../../packages/runtime/src/main.ts", import.meta.url);
let root: string;
let state: string;
let first: string;
let second: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-runtime-host-")));
  state = join(root, "state");
  first = join(root, "first");
  second = join(root, "second");
  for (const directory of [state, first, second]) mkdirSync(directory, { mode: 0o700 });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it("reports why the forked runtime could not start", async () => {
  const missing = join(root, "missing-state");
  await expect(
    attachOrStartRuntime(
      missing,
      first,
      ["--state-directory", missing, "--workspace", first],
      RUNTIME,
    ),
  ).rejects.toThrowError(
    /Runtime startup failed: private runtime state directory must be pre-created/u,
  );
});

it("attaches only to a live runtime serving the requested workspace", async () => {
  // A socket entry stands in for the live runtime; attach never connects here.
  writeFileSync(join(state, "runtime.sock"), "");
  recordRuntimeWorkspace(state, first);
  await expect(attachOrStartRuntime(state, second, [], RUNTIME)).rejects.toThrowError(
    `serves ${first}; quit that session`,
  );
  await expect(attachOrStartRuntime(state, first, [], RUNTIME)).resolves.toEqual({
    socketPath: join(state, "runtime.sock"),
    userCredentialPath: join(state, "runtime-user.token"),
  });
});

it("refuses a live runtime that does not report its workspace", async () => {
  writeFileSync(join(state, "runtime.sock"), "");
  await expect(attachOrStartRuntime(state, first, [], RUNTIME)).rejects.toThrowError(
    "does not report its workspace",
  );
});
