import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import {
  InstallReceiptStore,
  stagedPackageKey,
} from "../../../../packages/runtime/src/plugins/install-receipts.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { sessionIdentity } from "../../../../packages/runtime/src/service/application/session-state.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { takeStartupNotices } from "../../../../packages/runtime/src/storage/startup-notices.ts";

let root: string;
let stateDirectory: string;
let workspaceDirectory: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-rec-")));
  stateDirectory = join(root, "state");
  workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const scope = (state: string, submissionId: string) => ({
  identity: sessionIdentity(state, "session"),
  clientId: "client",
  submissionId,
});

async function fill(count: number): Promise<void> {
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  for (let n = 0; n < count; n++)
    await journal.admit({ scope: scope(stateDirectory, `turn-${n}`), payload: { n } });
  await journal.close();
}

/** Starts the runtime, stops it, and returns what it has to tell the user. */
async function start(state = stateDirectory): Promise<readonly string[]> {
  const application = await startPrivateRuntimeApplication({
    stateDirectory: state,
    workspaceDirectory,
  });
  await application.close();
  return takeStartupNotices(state);
}

async function admitted(submissionId: string): Promise<boolean> {
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  try {
    return (await journal.readSubmission(scope(stateDirectory, submissionId))) !== undefined;
  } finally {
    await journal.close();
  }
}

const file = () => join(stateDirectory, "journal.sqlite");

it.each([
  ["truncated to half", () => truncateSync(file(), Math.floor(statSync(file()).size / 2)), true],
  ["cut at its tail", () => truncateSync(file(), statSync(file()).size - 8192), true],
  ["not a database", () => writeFileSync(file(), "not a database ".repeat(1000)), false],
])("starts with a journal %s and names the set-aside file", async (_, damage, readable) => {
  await fill(600);
  damage();
  const damaged = readFileSync(file());

  const notices = await start();

  const aside = readdirSync(stateDirectory).find((name) =>
    /^journal\.sqlite\.bad-\d+$/u.test(name),
  );
  const kept = join(stateDirectory, aside ?? "missing");
  expect(readFileSync(kept)).toEqual(damaged);
  expect(notices.join("\n")).toContain(kept);
  expect(notices.join("\n")).toContain(file());
  expect(await admitted("turn-0")).toBe(readable);
});

it("a home copied to another path keeps its sessions despite leftover tokens", async () => {
  await fill(1);
  await start();
  // What a runtime that was killed leaves behind.
  writeFileSync(join(stateDirectory, "runtime-user.token"), "stale\n", { mode: 0o600 });
  const identity = sessionIdentity(stateDirectory, "session");
  const moved = join(root, "moved");
  execFileSync("cp", ["-Rp", stateDirectory, moved]);
  renameSync(stateDirectory, join(root, "gone"));

  await start(moved);

  expect(sessionIdentity(moved, "session")).toEqual(identity);
});

it("a journal from before the pinned id keeps the id its rows carry after a move", async () => {
  await fill(1);
  const identity = sessionIdentity(stateDirectory, "session");
  rmSync(join(stateDirectory, "runtime-id"), { force: true });
  const moved = join(root, "moved");
  renameSync(stateDirectory, moved);

  await start(moved);

  expect(sessionIdentity(moved, "session")).toEqual(identity);
});

it("installed plugin receipts follow a moved home", () => {
  const template = JSON.parse(
    readFileSync(
      new URL("../../../../plugins/notifications/sypi-plugin.json", import.meta.url),
      "utf8",
    ),
  ) as PluginManifest;
  const review = { sha256: `sha256:${"a".repeat(64)}`, manifest: template };
  const store = new InstallReceiptStore({ stateDirectory, workspaceDirectory });
  store.approve(review, "user");
  const transaction = store.prepare("initial", {
    revision: "installed",
    packages: [
      { review, directory: join(store.stagingDirectory, stagedPackageKey(review), "package") },
    ],
  });
  store.commit(transaction);
  store.acknowledge(transaction);
  const moved = join(root, "moved");
  renameSync(stateDirectory, moved);

  const after = new InstallReceiptStore({ stateDirectory: moved, workspaceDirectory });

  expect(after.recover().graph.packages.map((item) => item.directory)).toEqual([
    join(after.stagingDirectory, stagedPackageKey(review), "package"),
  ]);
});
