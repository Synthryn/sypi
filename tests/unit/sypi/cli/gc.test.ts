import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { describe, run } from "../../../../apps/sypi/src/cli/gc.ts";
import { Store } from "../../../../plugins/checkpoints/src/store.ts";
import { runGc, type GcInput } from "../../../../apps/sypi/src/cli/gc-run.ts";
import {
  openJournal,
  type JournalScope,
  type PrivateJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../../../packages/protocol/src/session-catalog.ts";
import {
  historyScope,
  sessionIdentity,
} from "../../../../packages/runtime/src/service/application/session-state.ts";
import { ORIGINAL_DAY_MS } from "../../../../packages/runtime/src/artifacts/retention.ts";
import { harness } from "./support.ts";

const NOW = 100 * ORIGINAL_DAY_MS;

/** Stores one original at `capturedAt`; `running` leaves its request queued work, `pinned` pins it. */
async function store(
  root: string,
  journal: PrivateJournal,
  name: string,
  capturedAt: number,
  kind: "plain" | "pinned" | "running" = "plain",
): Promise<string> {
  const scope: JournalScope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    clientId: "user",
    submissionId: name,
  };
  await journal.admit({
    scope,
    payload: { text: name },
    ...(kind === "running"
      ? {
          enqueue: {
            profileId: "profile",
            message: { text: name },
            selectionRevision: "selection:1",
            references: { profile: "revision:1" },
          },
        }
      : {}),
  });
  if (kind === "running") {
    const receipt = await journal.readQueue(scope);
    if (!receipt) throw new Error("missing queue receipt");
    await journal.transitionQueue({
      scope,
      expectedVersion: receipt.version,
      state: "running",
      revalidated: true,
    });
  }
  const operation = { kind: "stored-fixture", name };
  const intent = await journal.recordIntent(scope, "call", operation);
  if (!intent.effect) throw new Error("missing effect");
  const directory = join(root, "originals");
  const files = () => (existsSync(directory) ? readdirSync(directory) : []);
  const before = new Set(files());
  const originals = createOriginalStore({ directory, scope, journal, now: () => capturedAt });
  await originals.capture(intent.effect, { operation, result: { text: name } });
  await journal.recordResult(scope, "call", "completed");
  const completed = (await journal.readSubmission(scope))?.effects[0];
  if (!completed) throw new Error("missing completed effect");
  if (kind === "pinned") await originals.pin(completed, true);
  const added = files().find((file) => file.endsWith(".json") && !before.has(file));
  if (added === undefined) throw new Error("the original was not stored");
  return join(directory, added);
}

it("gc lists what is past retention, and only --apply removes it, never pinned or unfinished work", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-gc-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  try {
    const old = NOW - 8 * ORIGINAL_DAY_MS;
    const stale = await store(root, journal, "stale", old);
    const recent = await store(root, journal, "recent", NOW - ORIGINAL_DAY_MS);
    const pinned = await store(root, journal, "pinned", old, "pinned");
    const running = await store(root, journal, "running", old, "running");
    const input: GcInput = {
      stateDirectory: root,
      storage: {
        blobs: true,
        archive: false,
        coldArchiveAfterDays: 30,
        retentionDays: 0,
        deleteSessionsAfterDays: 0,
      },
      activity: {},
      now: NOW,
      apply: false,
    };

    expect(await runGc(input, journal)).toMatchObject({
      originals: { eligible: 2, removed: 0 }, // stale and running: the journal decides the second
    });
    for (const path of [stale, recent, pinned, running]) expect(existsSync(path)).toBe(true);

    expect(await runGc({ ...input, apply: true }, journal)).toMatchObject({
      originals: { eligible: 2, removed: 1 },
    });
    expect(existsSync(stale)).toBe(false);
    for (const path of [recent, pinned, running]) expect(existsSync(path)).toBe(true);

    expect(
      (await runGc({ ...input, storage: { ...input.storage, blobs: false } }, journal)).originals,
    ).toBeUndefined();
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("gc archives cold sessions only on --apply, keeping pinned, recent, unfinished and unknown-age ones", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-gc-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  try {
    const scope = { ...historyScope(root), clientId: null };
    const ids = ["cold", "pinned", "recent", "unfinished", "unknown"];
    for (const id of ids) {
      const turn = { identity: sessionIdentity(root, id), clientId: "user", submissionId: id };
      await journal.admit({ scope: turn, payload: { text: id } });
      await journal.recordIntent(turn, "call", { kind: "x" });
      if (id !== "unfinished") await journal.recordResult(turn, "call", "completed");
    }
    const listed = async () =>
      (await journal.pageSessionCatalog(scope, { ...DEFAULT_SESSION_CATALOG_QUERY, view: "all" }))
        .sessions;
    const pin = (await listed()).find((row) => row.identity.sessionId === "pinned");
    if (!pin) throw new Error("missing session");
    await journal.updateSessionMetadata(scope, pin.identity, pin.metadata.revision, {
      title: null,
      pinned: true,
      archived: false,
    });
    const DAY = ORIGINAL_DAY_MS;
    const input: GcInput = {
      stateDirectory: root,
      storage: {
        blobs: false,
        archive: true,
        coldArchiveAfterDays: 30,
        retentionDays: 0,
        deleteSessionsAfterDays: 0,
      },
      activity: Object.fromEntries(
        [
          ["cold", NOW - 40 * DAY],
          ["pinned", NOW - 40 * DAY],
          ["unfinished", NOW - 40 * DAY],
          ["recent", NOW - 2 * DAY],
        ].map(([id, at]) => [id, { workspace: undefined, messages: 1, title: undefined, at }]),
      ) as GcInput["activity"],
      now: NOW,
      apply: false,
    };
    const archived = async () =>
      (await listed()).filter((row) => row.metadata.archived).map((row) => row.identity.sessionId);

    expect((await runGc(input, journal)).sessions).toEqual({ eligible: ["cold"], archived: 0 });
    expect(await archived()).toEqual([]);
    expect((await runGc({ ...input, apply: true }, journal)).sessions).toEqual({
      eligible: ["cold"],
      archived: 1,
    });
    expect(await archived()).toEqual(["cold"]);
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("gc deletes a session past the age limit with its files, only on --apply", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-gc-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  try {
    const files = ["old", "new"].map((id) => {
      const identity = sessionIdentity(root, id);
      const key = JSON.stringify([identity.runtimeId, identity.historyId, identity.sessionId]);
      const view = `session-views/${createHash("sha256").update(key).digest("hex")}.a.json`;
      const receipt = `contributor-receipts/${id}.json`;
      const original = `originals/${id}.json`;
      for (const path of [view, receipt, original, `${original}.lifetime`]) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), JSON.stringify({ scope: { identity } }));
      }
      return { id, identity, paths: [view, receipt, original, `${original}.lifetime`] };
    });
    for (const { id, identity } of files) {
      const turn = { identity, clientId: "user", submissionId: id };
      await journal.admit({ scope: turn, payload: { text: id } });
      await journal.recordIntent(turn, "call", { kind: "x" });
      await journal.recordResult(turn, "call", "completed");
    }
    const at = (days: number) => ({
      workspace: undefined,
      messages: 1,
      title: undefined,
      at: NOW - days * ORIGINAL_DAY_MS,
    });
    const input: GcInput = {
      stateDirectory: root,
      storage: {
        blobs: false,
        archive: true,
        coldArchiveAfterDays: 30,
        retentionDays: 0,
        deleteSessionsAfterDays: 60,
      },
      activity: { old: at(61), new: at(2) },
      now: NOW,
      apply: false,
    };
    const present = () =>
      files.map((file) => file.paths.map((path) => existsSync(join(root, path))));

    const aside = join(root, "journal.sqlite.bad-1");
    writeFileSync(aside, "old");
    // The checkpoints plugin's data: an index, a file copy and a context report per session.
    const checkpoints = join(root, "data", "checkpoints", "0123456789abcdef");
    const copy = new Store(checkpoints);
    const kept = ["old", "new"].map((id) => {
      const blob = copy.put(Buffer.from(id));
      copy.load(id).turns.push({
        id: "r",
        n: 1,
        at: 1,
        label: "",
        files: [{ path: "a", before: blob, after: blob }],
      });
      copy.save(id);
      writeFileSync(join(checkpoints, `${id}.context.json`), id);
      return [`${id}.json`, `${id}.context.json`, join("blobs", blob)];
    });
    const copies = () =>
      kept.map((paths) => paths.map((path) => existsSync(join(checkpoints, path))));

    expect((await runGc(input, journal)).expired).toEqual({ eligible: 1, deleted: 0 });
    expect(present().flat()).not.toContain(false);

    const report = await runGc({ ...input, apply: true }, journal);
    expect(report.expired).toEqual({ eligible: 1, deleted: 1, setAside: [aside] });
    expect(describe(report, true)).toContain(`still holds deleted text`);
    expect(present()).toEqual([
      [false, false, false, false],
      [true, true, true, true],
    ]);
    expect(copies()).toEqual([
      [false, false, false],
      [true, true, true],
    ]);
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("sypi --gc says so when nothing is stored, and refuses stray arguments", async () => {
  const io = harness();
  expect(await run(["--state-directory", join(io.home, "none")], io)).toBe(0);
  expect(io.text()).toContain("Nothing is stored yet");
  expect(await run(["stray"], io)).toBe(2);
  expect(io.stderr.join("")).toContain("usage: sypi --gc");
});

function journalFingerprint(root: string): string {
  const hash = createHash("sha256");
  for (const name of ["journal.sqlite", "journal.sqlite-wal"]) {
    const path = join(root, name);
    if (existsSync(path)) hash.update(name).update(readFileSync(path));
  }
  return hash.digest("hex");
}

it("sypi --gc dry run leaves the journal untouched and is refused while the runtime lives; --apply still runs when it is gone", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-gc-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  const queued = {
    identity: sessionIdentity(root, "s"),
    clientId: "user",
    submissionId: "queued",
  };
  try {
    await journal.admit({
      scope: queued,
      payload: { text: "q" },
      enqueue: {
        profileId: "profile",
        message: { text: "q" },
        selectionRevision: "selection:1",
        references: { profile: "revision:1" },
      },
    });
  } finally {
    await journal.close();
  }
  try {
    const before = journalFingerprint(root);
    const io = harness();
    expect(await run(["--state-directory", root], io)).toBe(0);
    expect(journalFingerprint(root)).toBe(before);
    const reopened = await openJournal(join(root, "journal.sqlite"));
    await reopened.close(); // opening suspends queued work: the proof is that gc did not
    expect(journalFingerprint(root)).not.toBe(before);

    const live = join(root, "runtime.sock.lock");
    writeFileSync(live, JSON.stringify({ pid: process.pid }));
    const settled = journalFingerprint(root);
    for (const args of [[], ["--apply"]]) {
      const refused = harness();
      expect(await run(["--state-directory", root, ...args], refused)).toBe(1);
      expect(refused.stderr.join("")).toContain("still running");
    }
    expect(journalFingerprint(root)).toBe(settled);
    rmSync(live);
    expect(await run(["--state-directory", root, "--apply"], harness())).toBe(0);
    expect(existsSync(join(root, "runtime-launch.lock"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("gc keeps an original whose retention record is corrupt, reports it, and still removes the others", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-gc-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  try {
    const old = NOW - 8 * ORIGINAL_DAY_MS;
    const stale = await store(root, journal, "stale", old);
    const broken = await store(root, journal, "broken", old);
    writeFileSync(`${broken}.lifetime`, "{not json", { mode: 0o600 });
    const input: GcInput = {
      stateDirectory: root,
      storage: {
        blobs: true,
        archive: false,
        coldArchiveAfterDays: 30,
        retentionDays: 0,
        deleteSessionsAfterDays: 0,
      },
      activity: {},
      now: NOW,
      apply: false,
    };
    expect((await runGc(input, journal)).originals).toEqual({
      eligible: 1,
      removed: 0,
      unreadable: 1,
    });
    expect((await runGc({ ...input, apply: true }, journal)).originals).toEqual({
      eligible: 1,
      removed: 1,
      unreadable: 1,
    });
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(broken)).toBe(true);
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("sypi --gc dry run on a state directory with no journal yet reports and creates none", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-gc-"));
  try {
    expect(await run(["--state-directory", root], harness())).toBe(0);
    expect(existsSync(join(root, "journal.sqlite"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
