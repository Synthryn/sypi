import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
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
