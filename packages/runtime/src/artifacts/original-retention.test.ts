import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openJournal, type JournalScope } from "../storage/journal.ts";
import { createOriginalCollector, createOriginalStore } from "./originals.ts";
import {
  ORIGINAL_DAY_MS,
  originalRetentionSettings,
  setOriginalRetentionSettings,
} from "./retention.ts";

it("expires only original bytes at seven days, retaining durable pins, queued roots and receipts", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-retention-"));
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
    for (const submissionId of ["ordinary", "pinned", "active", "queued"]) {
      const scope = {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        clientId: "user",
        submissionId,
      };
      scopes.push(scope);
      await journal.admit({
        scope,
        payload: { text: submissionId },
        ...(submissionId === "queued"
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
      if (submissionId === "queued") {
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
    const [scope, pinnedScope, activeScope, queuedScope] = scopes;
    const [effect, pinnedEffect, activeEffect, queuedEffect] = effects;
    if (
      !scope ||
      !pinnedScope ||
      !activeScope ||
      !queuedScope ||
      !effect ||
      !pinnedEffect ||
      !activeEffect ||
      !queuedEffect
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
    expect(await collector.collect()).toBe(0);
    expect(
      await createOriginalStore({ directory, scope: queuedScope, journal }).read(queuedEffect),
    ).toHaveProperty("result.text", "original bytes");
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
    expect(
      await createOriginalStore({ directory, scope: queuedScope, journal }).read(queuedEffect),
    ).toHaveProperty("result.text", "original bytes");
    expect(await createOriginalStore({ directory, scope, journal }).pin(effect, true)).toBe(
      "expired",
    );
    expect(readdirSync(directory).filter((name) => name.endsWith(".json"))).toHaveLength(1);
  } finally {
    await collector.close();
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});
