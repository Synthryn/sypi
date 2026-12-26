import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  createOriginalCollector,
  createOriginalStore,
} from "../../../../packages/runtime/src/artifacts/originals.ts";
import {
  ORIGINAL_DAY_MS,
  originalRetentionSettings,
  setOriginalRetentionSettings,
} from "../../../../packages/runtime/src/artifacts/retention.ts";

it("expires only original bytes at seven days, retaining durable pins, running turns and receipts", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-retention-"));
  const directory = join(root, "originals");
  const database = join(root, "journal.sqlite");
  let journal = await openJournal(database);
  let now = 0;
  const scopes: JournalScope[] = [];
  const effects = [];
  const settings = join(root, "retention.json");
  let active = true;
  let collector = createOriginalCollector({
    directory,
    journal,
    now: () => now,
    retentionDays: () => originalRetentionSettings(settings).retentionDays,
    protectedNow: (scope) => active && scope.submissionId === "active",
  });
  try {
    for (const submissionId of ["ordinary", "pinned", "active", "running"]) {
      const scope = {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        clientId: "user",
        submissionId,
      };
      scopes.push(scope);
      await journal.admit({
        scope,
        payload: { text: submissionId },
        ...(submissionId === "running"
          ? {
              enqueue: {
                profileId: "profile",
                message: { text: "queued" },
                selectionRevision: "selection:1",
                references: { profile: "revision:1" },
              },
            }
          : {}),
      });
      if (submissionId === "running") {
        const receipt = await journal.readQueue(scope);
        if (!receipt) throw new Error("missing queue receipt");
        await journal.transitionQueue({
          scope,
          expectedVersion: receipt.version,
          state: "running",
          revalidated: true,
        });
      }
      const operation = { kind: "stored-fixture", submissionId };
      const intent = await journal.recordIntent(scope, "call", operation);
      if (!intent.effect) throw new Error("missing fixture effect");
      const store = createOriginalStore({ directory, scope, journal, now: () => now });
      await store.capture(intent.effect, { operation, result: { text: "original bytes" } });
      await journal.recordResult(scope, "call", "completed");
      const completed = (await journal.readSubmission(scope))?.effects[0];
      if (!completed) throw new Error("missing completed effect");
      effects.push(completed);
      const pinned = submissionId === "pinned";
      expect(await store.pin(completed, pinned)).toBe(pinned ? "pinned" : "unpinned");
    }
    now = 7 * ORIGINAL_DAY_MS - 3_600_000;
    expect(await collector.collect()).toBe(0);
    expect(readdirSync(directory).filter((name) => name.endsWith(".json"))).toHaveLength(4);
    now = 7 * ORIGINAL_DAY_MS;
    expect(await collector.collect()).toBe(1);
    const [scope, pinnedScope, activeScope, runningScope] = scopes;
    const [effect, pinnedEffect, activeEffect, runningEffect] = effects;
    if (
      !scope ||
      !pinnedScope ||
      !activeScope ||
      !runningScope ||
      !effect ||
      !pinnedEffect ||
      !activeEffect ||
      !runningEffect
    )
      throw new Error("missing fixtures");
    expect(await createOriginalStore({ directory, scope, journal }).read(effect)).toEqual({
      operation: { kind: "stored-fixture", submissionId: "ordinary" },
      result: { status: "expired" },
    });
    expect(
      await createOriginalStore({ directory, scope: pinnedScope, journal }).read(pinnedEffect),
    ).toHaveProperty("result.text", "original bytes");
    expect(
      await createOriginalStore({ directory, scope: activeScope, journal }).read(activeEffect),
    ).toHaveProperty("result.text", "original bytes");
    expect(
      await createOriginalStore({ directory, scope: runningScope, journal }).read(runningEffect),
    ).toHaveProperty("result.text", "original bytes");
    expect(await journal.readSubmission(scope)).toMatchObject({
      effects: [{ outcome: "completed", resultSequence: effect.resultSequence }],
    });
    await collector.close();
    await journal.close();
    journal = await openJournal(database);
    collector = createOriginalCollector({
      directory,
      journal,
      now: () => now,
      retentionDays: () => originalRetentionSettings(settings).retentionDays,
      protectedNow: (candidate) => active && candidate.submissionId === "active",
    });
    expect(await createOriginalStore({ directory, scope, journal }).read(effect)).toHaveProperty(
      "result.status",
      "expired",
    );
    expect(
      await createOriginalStore({ directory, scope: pinnedScope, journal }).lifetime(pinnedEffect),
    ).toMatchObject({ pinned: true, expired: false });
    // Reopening ends the turn a dead process left running, so its original expires like any other.
    expect(await collector.collect()).toBe(1);
    expect(
      await createOriginalStore({ directory, scope: runningScope, journal }).read(runningEffect),
    ).toHaveProperty("result.status", "expired");
    expect(originalRetentionSettings(settings)).toEqual({ revision: 0, retentionDays: 7 });
    expect(setOriginalRetentionSettings(settings, 0, 14)).toMatchObject({
      status: "updated",
      revision: 1,
      retentionDays: 14,
    });
    expect(setOriginalRetentionSettings(settings, 0, 1)).toMatchObject({
      status: "conflict",
      revision: 1,
      retentionDays: 14,
    });
    // Ownership/authority changing during the store's final journal read refuses the change.
    let current = true;
    const changingJournal = {
      ...journal,
      readSubmission: async (...args: Parameters<typeof journal.readSubmission>) => {
        const read = await journal.readSubmission(...args);
        current = false;
        return read;
      },
    };
    const fenced = createOriginalStore({ directory, scope: pinnedScope, journal: changingJournal });
    expect(await fenced.pin(pinnedEffect, false, () => current)).toBe("unavailable");
    current = true;
    expect(await fenced.lifetime(pinnedEffect, () => current)).toBeUndefined();
    expect(
      await createOriginalStore({ directory, scope: pinnedScope, journal }).lifetime(pinnedEffect),
    ).toMatchObject({ pinned: true });
    expect(
      await createOriginalStore({ directory, scope: pinnedScope, journal }).pin(
        pinnedEffect,
        false,
        () => true,
      ),
    ).toBe("unpinned");
    active = false;
    expect(await collector.collect()).toBe(0);
    now = 14 * ORIGINAL_DAY_MS;
    expect(await collector.collect()).toBe(2);
    expect(await createOriginalStore({ directory, scope, journal }).pin(effect, true)).toBe(
      "expired",
    );
    expect(readdirSync(directory).filter((name) => name.endsWith(".json"))).toHaveLength(0);
  } finally {
    await collector.close();
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("collects unreferenced originals but fences a durable pin acquired after selection", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-orphan-"));
  const directory = join(root, "originals");
  const database = join(root, "journal.sqlite");
  let journal = await openJournal(database);
  const scope: JournalScope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    clientId: "user",
    submissionId: "result",
  };
  const collectorInput = {
    directory,
    now: () => 8 * ORIGINAL_DAY_MS,
    retentionDays: () => 7,
    protectedNow: () => false,
  };
  let collector = createOriginalCollector({ ...collectorInput, journal });
  try {
    await journal.admit({ scope, payload: { text: "original" } });
    const intent = await journal.recordIntent(scope, "call", { kind: "fixture" });
    if (!intent.effect) throw new Error("missing fixture effect");
    const effect = intent.effect;
    await createOriginalStore({ directory, scope, journal, now: () => 0 }).capture(effect, {
      result: { text: "retained bytes" },
    });
    await journal.recordResult(scope, "call", "completed");
    const name = readdirSync(directory).find((entry) => entry.endsWith(".json"));
    if (!name) throw new Error("missing original");
    const path = join(directory, name);
    const orphan = join(directory, `original-${"a".repeat(64)}.json`);
    const record = JSON.parse(readFileSync(path, "utf8"));
    record.scope.submissionId = "never-admitted";
    writeFileSync(orphan, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    // Use an aged lifetime from the real capture, not the new file's wall clock.
    writeFileSync(`${orphan}.lifetime`, readFileSync(`${path}.lifetime`), { mode: 0o600 });
    await journal.close();
    journal = await openJournal(database);
    let pinned = false;
    collector = createOriginalCollector({
      ...collectorInput,
      journal: {
        ...journal,
        readSubmission: async (selected) => {
          const result = await journal.readSubmission(selected);
          if (selected.submissionId === scope.submissionId) {
            pinned =
              (await createOriginalStore({ directory, scope, journal }).pin(effect, true)) ===
              "pinned";
          }
          return result;
        },
      },
    });
    expect(await collector.collect()).toBe(1);
    expect(pinned).toBe(true);
    expect(existsSync(orphan)).toBe(false);
    expect(await createOriginalStore({ directory, scope, journal }).read(effect)).toHaveProperty(
      "result.text",
      "retained bytes",
    );
    await collector.close();
    await journal.close();
    journal = await openJournal(database);
    collector = createOriginalCollector({ ...collectorInput, journal });
    expect(await collector.collect()).toBe(0);
    expect(await createOriginalStore({ directory, scope, journal }).pin(effect, false)).toBe(
      "unpinned",
    );
    expect(await collector.collect()).toBe(1);
    expect(existsSync(path)).toBe(false);
    expect(await journal.readSubmission(scope)).toMatchObject({
      effects: [{ outcome: "completed", resultSequence: "3" }],
    });
  } finally {
    await collector?.close();
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("resumes an interrupted unlink from its durable expiration tombstone", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-unlink-"));
  const directory = join(root, "originals");
  const database = join(root, "journal.sqlite");
  let journal = await openJournal(database);
  const scope: JournalScope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    clientId: "user",
    submissionId: "result",
  };
  let collector = createOriginalCollector({
    directory,
    journal,
    now: () => 8 * ORIGINAL_DAY_MS,
    retentionDays: () => 7,
    protectedNow: () => false,
  });
  try {
    await journal.admit({ scope, payload: { text: "original" } });
    const intent = await journal.recordIntent(scope, "call", { kind: "fixture" });
    if (!intent.effect) throw new Error("missing fixture effect");
    const effect = intent.effect;
    await createOriginalStore({ directory, scope, journal, now: () => 0 }).capture(effect, {
      result: { text: "original bytes" },
    });
    await journal.recordResult(scope, "call", "completed");
    const name = readdirSync(directory).find((entry) => entry.endsWith(".json"));
    if (!name) throw new Error("missing original");
    const path = join(directory, name);
    let checks = 0;
    collector = createOriginalCollector({
      directory,
      journal,
      now: () => 8 * ORIGINAL_DAY_MS,
      retentionDays: () => 7,
      protectedNow: () => {
        if (++checks === 2) {
          // Force a real unlink failure after selection, without filesystem permission assumptions.
          renameSync(path, `${path}.saved`);
          mkdirSync(path);
        }
        return false;
      },
    });
    await expect(collector.collect()).rejects.toThrow(/EISDIR|EPERM/u);
    expect(JSON.parse(readFileSync(`${path}.lifetime`, "utf8"))).toMatchObject({ expired: true });
    rmSync(path, { recursive: true });
    renameSync(`${path}.saved`, path);
    await collector.close();
    await journal.close();
    journal = await openJournal(database);
    collector = createOriginalCollector({
      directory,
      journal,
      now: () => 8 * ORIGINAL_DAY_MS,
      retentionDays: () => 7,
      protectedNow: () => false,
    });
    expect(await collector.collect()).toBe(1);
    expect(existsSync(path)).toBe(false);
    expect(await createOriginalStore({ directory, scope, journal }).read(effect)).toHaveProperty(
      "result.status",
      "expired",
    );
    expect(await journal.readSubmission(scope)).toMatchObject({
      effects: [{ outcome: "completed", resultSequence: "3" }],
    });
  } finally {
    await collector?.close();
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});
