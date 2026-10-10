import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openJournal, type OpenJournal } from "./journal.ts";
import { openUsageReceiptStore, readSubmissionUsage } from "./usage-receipts.ts";
import {
  parseUsageReadback,
  reportedUsage,
  settleProviderUsage,
  type UsageObservation,
} from "../usage/reported.ts";

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing ${label}`);
  return value;
}

const classify = (effectId: string) =>
  /^native-request-[1-3]$/u.test(effectId)
    ? { provider: "responses" as const, request: Number(effectId.slice(-1)) }
    : undefined;

it("provider usage receipts preserve known outcomes across restart and storage gaps", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-usage-store-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const scope = {
    identity: {
      runtimeId: "usage-runtime",
      historyId: "usage-history",
      sessionId: "usage-profile",
    },
    clientId: "private-user",
    submissionId: "usage-submission",
  };
  let journal: OpenJournal | undefined;
  try {
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    await journal.admit({
      scope,
      payload: { text: "synthetic prompt must not enter usage files" },
    });
    let store = openUsageReceiptStore({ stateDirectory, workspaceDirectory });
    const observations: UsageObservation[] = [];
    for (const [index, outcome] of (["completed", "failed", "cancelled"] as const).entries()) {
      const effectId = `native-request-${index + 1}`;
      await journal.recordIntent(scope, effectId, { request: index + 1 });
      const call = reportedUsage("responses", index + 1, {
        usage: {
          input_tokens: 17,
          output_tokens: 0,
          secret: "discard-private-key",
          total_tokens: -1,
        },
      });
      let newNormalizations = 0;
      let newRecordings = 0;
      const result = await settleProviderUsage({
        journal,
        scope,
        effectId,
        outcome,
        call: () => {
          newNormalizations++;
          return call;
        },
        recordUsage: (observation) => {
          newRecordings++;
          observations.push(observation);
          store.record(observation);
        },
      });
      expect(result.created).toBe(true);
      expect(newNormalizations).toBe(1);
      expect(newRecordings).toBe(1);
      let duplicateNormalizations = 0;
      let duplicateRecordings = 0;
      const duplicate = await settleProviderUsage({
        journal,
        scope,
        effectId,
        outcome,
        call: () => {
          duplicateNormalizations++;
          return call;
        },
        recordUsage: () => {
          duplicateRecordings++;
        },
      });
      expect(duplicate.created).toBe(false);
      expect(duplicateNormalizations).toBe(0);
      expect(duplicateRecordings).toBe(0);
      expect(duplicate.effect).toEqual(result.effect);
      expect(duplicate.sequence).toBe(result.sequence);
    }
    const first = required(observations[0], "first usage observation");
    store.record(first);
    const directory = join(stateDirectory, "usage-receipts");
    const files = readdirSync(directory).filter((file) => file.endsWith(".json"));
    expect(files).toHaveLength(3);
    for (const file of files) {
      const bytes = readFileSync(join(directory, file), "utf8");
      expect(bytes).not.toContain("discard-private-key");
      expect(bytes).not.toContain("synthetic prompt");
    }
    const firstPath = required(
      files
        .map((file) => join(directory, file))
        .find((path) => {
          const receipt: unknown = JSON.parse(readFileSync(path, "utf8"));
          return (
            receipt !== null &&
            typeof receipt === "object" &&
            "effectId" in receipt &&
            receipt.effectId === first.effectId
          );
        }),
      "first receipt path",
    );
    const original = readFileSync(firstPath, "utf8");
    expect(() =>
      store.record({
        ...first,
        call: reportedUsage("responses", 1, { usage: { input_tokens: 99 } }),
      }),
    ).toThrow("provider usage receipt conflict");
    expect(readFileSync(firstPath, "utf8")).toBe(original);
    expect(store.read(first).status).toBe("unavailable");
    await journal.close();
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    store = openUsageReceiptStore({ stateDirectory, workspaceDirectory });
    const reopenedJournal = journal;
    const read = async () =>
      readSubmissionUsage({
        scope,
        profileId: "usage-profile",
        submission: await reopenedJournal.readSubmission(scope),
        store,
        classify,
      });
    const restored = await read();
    expect(restored.status).toBe("available");
    expect(restored.calls.map((call) => call.outcome)).toEqual([
      "completed",
      "failed",
      "cancelled",
    ]);
    expect(required(restored.calls[0], "restored first call").call).toMatchObject({
      inputTokens: 17,
      outputTokens: 0,
      totalTokens: null,
    });
    expect(parseUsageReadback(restored)).toEqual(restored);
    expect(
      parseUsageReadback({
        ...restored,
        identity: { ...scope.identity, sessionId: "other-profile" },
      }),
    ).toBeUndefined();
    expect(store.read({ ...first, resultSequence: "999" }).status).toBe("unavailable");
    expect(store.read({ ...first, scope: { ...scope, clientId: "other-user" } }).status).toBe(
      "unknown",
    );
    writeFileSync(firstPath, "{corrupt", { mode: 0o600 });
    expect((await read()).status).toBe("unavailable");
    expect(() => store.record(first)).toThrow(
      /Expected property name or '\}' in JSON at position 1/u,
    );
    expect(readFileSync(firstPath, "utf8")).toBe("{corrupt");
    writeFileSync(firstPath, original);
    chmodSync(firstPath, 0o644);
    expect(store.read(first).status).toBe("unavailable");
    chmodSync(firstPath, 0o600);
    unlinkSync(firstPath);
    symlinkSync(join(temporary, "not-a-receipt"), firstPath);
    expect(store.read(first).status).toBe("unavailable");
    unlinkSync(firstPath);
    expect((await read()).status).toBe("unknown");
    const before = required(await journal.readSubmission(scope), "submission before write failure");
    await journal.recordIntent(scope, "usage-write-failure", { request: 4 });
    chmodSync(directory, 0o755);
    const failedWrite = await settleProviderUsage({
      journal,
      scope,
      effectId: "usage-write-failure",
      outcome: "completed",
      call: reportedUsage("responses", 4, {}),
      recordUsage: (observation) => store.record(observation),
    });
    chmodSync(directory, 0o700);
    expect(failedWrite.created).toBe(true);
    const after = required(await journal.readSubmission(scope), "submission after write failure");
    expect(after.effects.slice(0, 3)).toEqual(before.effects);
    expect(required(after.effects[3], "known effect after usage write failure")).toMatchObject({
      outcome: "completed",
      resultSequence: failedWrite.sequence,
    });
    const empty = readSubmissionUsage({
      scope,
      profileId: "usage-profile",
      submission: after,
      store,
      classify: () => undefined,
    });
    expect(empty).toMatchObject({ status: "unknown", calls: [] });
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);
