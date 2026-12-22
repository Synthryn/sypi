import {
  GRANT_TABLES,
  GRANT_SETTINGS_TABLE,
  type ConsentOffer,
} from "../../../../packages/runtime/src/permissions/grants.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync as SqliteDatabase, DatabaseSync as QueueDatabase } from "node:sqlite";
import { setImmediate as yieldToCheckpoint } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { expect, it, vi } from "vitest";
import {
  JournalConflictError,
  openJournal,
  type JournalScope,
  type PrivateJournal,
  type QueueJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  assertJournalSchemaVersion,
  supportsSqlite,
  upgradeJournalSchema,
} from "../../../../packages/runtime/src/storage/journal/schema.ts";
import { LATEST_ADMISSION_QUERY } from "../../../../packages/runtime/src/storage/journal/submissions.ts";
import type {
  JournalCommand,
  JournalMessage,
} from "../../../../packages/runtime/src/storage/journal/types.ts";

it("recovery preserves one admitted submission and unknown effects", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-candidate-"));
  const databasePath = join(root, "journal.sqlite");
  const markerPath = join(root, "effect.marker");
  const childPath = join(root, "interrupted-result.mjs");
  const scope: JournalScope = {
    identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
    clientId: "client-1",
    submissionId: "submission-1",
  };
  const payload = {
    message: "write once",
    options: { mode: "safe", label: "original" },
    details: { value: null },
  };
  const workerModule = fileURLToPath(
    new URL("../../../../packages/runtime/src/storage/journal.ts", import.meta.url),
  );
  writeFileSync(
    childPath,
    `import { appendFileSync } from "node:fs";
import { openJournal } from ${JSON.stringify(pathToFileURL(workerModule).href)};
const journal = await openJournal(${JSON.stringify(databasePath)});
try {
  const scope = ${JSON.stringify(scope)};
  const admission = await journal.admit({ scope, payload: ${JSON.stringify(payload)} });
  const intent = await journal.recordIntent(scope, "marker-write", { kind: "write-marker", details: { value: null } });
  if (!admission.created || !intent.created) throw new Error("fixture did not create a fresh intent");
  appendFileSync(${JSON.stringify(markerPath)}, "effect\\n");
  process.stdout.write(JSON.stringify({ kind: "effect-applied", admissionSequence: admission.sequence, intentSequence: intent.sequence, build: journal.build }) + "\\n");
  await new Promise(() => {});
} finally {
  await journal.close();
}
`,
  );

  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  try {
    const child = spawn(process.execPath, [childPath], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    let readyResolve: (() => void) | undefined;
    const ready = new Promise<void>((resolveReady) => {
      readyResolve = resolveReady;
    });
    const closed = once(child, "close");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.includes('"kind":"effect-applied"') && stdout.includes("\n")) readyResolve?.();
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const readyOrExit = await Promise.race([
      ready.then(() => ({ kind: "ready" as const })),
      closed.then(([code, signal]) => ({ kind: "closed" as const, code, signal })),
    ]);
    if (readyOrExit.kind !== "ready") {
      throw new Error(
        `effect child exited before readiness: ${readyOrExit.code}/${readyOrExit.signal}`,
      );
    }
    const signaled = child.kill("SIGTERM");
    const [code, signal] = (await closed) as [number | null, NodeJS.Signals | null];
    expect({ signaled, code, signal, stderr }).toMatchObject({
      signaled: true,
      code: null,
      signal: "SIGTERM",
    });
    expect(JSON.parse(stdout)).toMatchObject({
      kind: "effect-applied",
      admissionSequence: "1",
      intentSequence: "2",
    });
    expect(readFileSync(markerPath, "utf8")).toBe("effect\n");

    journal = await openJournal(databasePath);
    expect(journal.build).toMatchObject({
      nodeVersion: process.version,
      sqliteVersion: process.versions["sqlite"],
      sqliteSourceId: expect.any(String),
      journalMode: "wal",
    });

    const recovered = await journal.readSubmission(scope);
    expect(recovered?.recovery).toBe("outcome-unknown");
    expect(recovered?.effects).toMatchObject([
      { effectId: "marker-write", recovery: "outcome-unknown", resultSequence: null },
    ]);
    expect(await journal.lastSequence()).toBe("2");

    const duplicatePayload = {
      options: { label: "original", mode: "safe" },
      message: "write once",
      details: { value: null },
    };
    const duplicate = await journal.admit({ scope, payload: duplicatePayload });
    expect(duplicate).toMatchObject({
      created: false,
      sequence: "1",
      submission: { recovery: "outcome-unknown" },
    });
    await expect(journal.admit({ scope, payload: { message: "changed" } })).rejects.toBeInstanceOf(
      JournalConflictError,
    );
    await expect(
      journal.admit({
        scope,
        payload: {
          options: { label: "original", mode: "safe" },
          message: "write once",
          details: { value: Number.NaN },
        },
      }),
    ).rejects.toThrow("journal payload must be JSON-compatible");
    const duplicateIntent = await journal.recordIntent(scope, "marker-write", {
      kind: "write-marker",
      details: { value: null },
    });
    expect(duplicateIntent).toMatchObject({ created: false, sequence: "2" });
    await expect(
      journal.recordIntent(scope, "marker-write", {
        kind: "write-marker",
        details: { value: Number.POSITIVE_INFINITY },
      }),
    ).rejects.toThrow("journal payload must be JSON-compatible");
    expect(await journal.lastSequence()).toBe("2");
    expect(readFileSync(markerPath, "utf8")).toBe("effect\n");

    const completedScope: JournalScope = { ...scope, submissionId: "submission-completed" };
    const completedPayload = { message: "committed control" };
    let producerRuns = 0;
    const admission = await journal.admit({ scope: completedScope, payload: completedPayload });
    if (admission.created) {
      const intent = await journal.recordIntent(completedScope, "counter-control", {
        kind: "counter",
      });
      if (intent.created) {
        producerRuns++;
        await journal.recordResult(completedScope, "counter-control", "completed");
      }
    }
    expect(await journal.lastSequence()).toBe("5");
    await journal.close();
    journal = await openJournal(databasePath);

    const completedReplay = await journal.admit({
      scope: completedScope,
      payload: completedPayload,
    });
    expect(completedReplay).toMatchObject({
      created: false,
      sequence: "3",
      submission: { recovery: "completed" },
    });
    if (completedReplay.created) producerRuns++;
    const receipt = await journal.recordResult(completedScope, "counter-control", "completed");
    expect(receipt).toMatchObject({
      created: false,
      sequence: "5",
      effect: { outcome: "completed" },
    });
    expect(producerRuns).toBe(1);
    expect(await journal.lastSequence()).toBe("5");
    expect(readFileSync(markerPath, "utf8")).toBe("effect\n");
  } finally {
    try {
      await journal?.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

it.each(["completed", "timed out"] as const)(
  "close preserves the ACK failure when worker termination %s",
  async (terminationOutcome) => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-close-"));
    const databasePath = join(root, "journal.sqlite");
    const journal = await openJournal(databasePath);
    const scope: JournalScope = {
      identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
      clientId: "client-1",
      submissionId: "submission-1",
    };
    const blocker = new SqliteDatabase(databasePath);
    let started!: (terminated: Promise<number>) => void;
    const terminationStarted = new Promise<number>((resolve) => {
      started = resolve;
    });
    let releaseReceipt!: (code: number) => void;
    const terminationReceipt = new Promise<number>((resolve) => {
      releaseReceipt = resolve;
    });
    const termination = vi.spyOn(Worker.prototype, "terminate");
    termination.mockImplementation(function (this: Worker) {
      termination.mockRestore();
      const terminated = this.terminate();
      started(terminated);
      return terminationOutcome === "completed" ? terminated : terminationReceipt;
    });
    let closing: Promise<void> | undefined;
    let lockHeld = false;
    try {
      await journal.admit({ scope, payload: { message: "lock control" } });
      blocker.exec("BEGIN IMMEDIATE");
      lockHeld = true;
      const blockedIntent = journal
        .recordIntent(scope, "blocked-by-writer", { kind: "lock-control" })
        .catch((error: unknown) => error);
      vi.useFakeTimers();
      closing = journal.close();
      const closeFailure = closing.catch((error: unknown) => error);
      expect(journal.close()).toBe(closing);
      // Expire the ACK before yielding to native worker messages, independent of host load.
      vi.advanceTimersByTime(5_000);
      expect(await blockedIntent).toMatchObject({
        message: "journal worker close acknowledgement timed out",
      });
      await terminationStarted;
      let settled = false;
      void closeFailure.then(() => {
        settled = true;
        return settled;
      });
      await vi.advanceTimersByTimeAsync(1499);
      expect(settled).toBe(terminationOutcome === "completed");
      await vi.advanceTimersByTimeAsync(1);
      expect(await closeFailure).toMatchObject({
        message:
          terminationOutcome === "completed"
            ? "journal worker close acknowledgement timed out"
            : "journal worker close acknowledgement timed out; journal worker termination timed out",
      });
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
      termination.mockRestore();
      try {
        if (lockHeld) blocker.exec("ROLLBACK");
      } finally {
        blocker.close();
        releaseReceipt(0);
        // An expected cached close rejection must not replace the assertion that failed.
        await (closing ?? journal.close()).catch(() => {});
        rmSync(root, { recursive: true, force: true });
      }
    }
  },
);

it("bounded journal discovery isolates interrupted session submissions", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-discovery-"));
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  try {
    journal = await openJournal(join(root, "journal.sqlite"));
    const identity = {
      runtimeId: "runtime-target",
      historyId: "history-target",
      sessionId: "profile-target",
    };
    const targetScope = (submissionId: string): JournalScope => ({
      identity,
      clientId: "client-target",
      submissionId,
    });

    for (let index = 0; index < 63; index++) {
      const submissionId = `prior-${index.toString().padStart(2, "0")}`;
      await journal.admit({
        scope: targetScope(submissionId),
        payload: { message: "private payload sentinel" },
      });
    }
    const pendingScope = targetScope("interrupted-pending");
    await journal.admit({ scope: pendingScope, payload: { message: "private pending payload" } });
    const unknownScope = targetScope("interrupted-unknown");
    await journal.admit({ scope: unknownScope, payload: { message: "private unknown payload" } });
    await journal.recordIntent(unknownScope, "private-effect-id", {
      operation: "private-operation-payload",
    });

    for (const otherIdentity of [
      { ...identity, runtimeId: "runtime-other" },
      { ...identity, historyId: "history-other" },
      { ...identity, sessionId: "profile-other" },
    ]) {
      await journal.admit({
        scope: { ...targetScope("other-identity"), identity: otherIdentity },
        payload: { message: "must stay outside target scope" },
      });
    }
    await journal.admit({
      scope: { ...targetScope("other-client"), clientId: "client-other" },
      payload: { message: "must stay outside target client" },
    });

    const discovered = await journal.discoverSubmissions(identity, "client-target");
    expect(discovered).toMatchObject({ truncated: true });
    expect(discovered.submissions).toHaveLength(64);
    expect(discovered.submissions[0]).toMatchObject({
      scope: { identity, clientId: "client-target", submissionId: "prior-01" },
      admissionSequence: "2",
      recovery: "pending",
    });
    expect(discovered.submissions.at(-2)).toMatchObject({
      scope: { identity, clientId: "client-target", submissionId: "interrupted-pending" },
      recovery: "pending",
    });
    expect(discovered.submissions.at(-1)).toMatchObject({
      scope: { identity, clientId: "client-target", submissionId: "interrupted-unknown" },
      recovery: "outcome-unknown",
    });
    expect(JSON.stringify(discovered)).not.toContain("private payload");
    expect(JSON.stringify(discovered)).not.toContain("private-operation-payload");
    expect(JSON.stringify(discovered)).not.toContain("private-effect-id");
    expect(discovered.submissions).toEqual([
      ...Array.from({ length: 62 }, (_, index) => ({
        scope: targetScope(`prior-${(index + 1).toString().padStart(2, "0")}`),
        admissionSequence: String(index + 2),
        recovery: "pending",
      })),
      {
        scope: pendingScope,
        admissionSequence: "64",
        recovery: "pending",
      },
      {
        scope: unknownScope,
        admissionSequence: "65",
        recovery: "outcome-unknown",
      },
    ]);
    expect(await journal.discoverSubmissions(identity, "client-target")).toEqual(discovered);
    await expect(
      journal.discoverSubmissions({ ...identity, sessionId: "" }, "client-target"),
    ).rejects.toThrow("journal discovery identity is invalid");
  } finally {
    try {
      await journal?.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

it("bounded session identity discovery preserves scoped journal history", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-sessions-"));
  const databasePath = join(root, "journal.sqlite");
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  try {
    journal = await openJournal(databasePath);
    const target = {
      runtimeId: "runtime-target",
      historyId: "history-target",
      clientId: "client-target",
    };
    const scopeFor = (sessionId: string, submissionId: string): JournalScope => ({
      identity: { runtimeId: target.runtimeId, historyId: target.historyId, sessionId },
      clientId: target.clientId,
      submissionId,
    });
    expect(await journal.discoverSessions(target)).toEqual({ sessions: [], truncated: false });
    for (const invalid of [
      { ...target, runtimeId: "" },
      { ...target, historyId: "bad\0history" },
      { ...target, clientId: "x".repeat(257) },
      { ...target, sessionId: "not-a-catalog-scope" },
    ]) {
      await expect(journal.discoverSessions(invalid)).rejects.toThrow(
        "journal session discovery scope is invalid",
      );
    }
    const completedScope = scopeFor("session-01", "completed");
    const unknownScope = scopeFor("session-00", "unknown");
    const payload = { message: "private session payload" };
    await journal.admit({ scope: completedScope, payload });
    await journal.recordIntent(completedScope, "completed-effect", {
      operation: "private operation",
    });
    await journal.recordResult(completedScope, "completed-effect", "completed");
    await journal.admit({ scope: unknownScope, payload });
    await journal.recordIntent(unknownScope, "unknown-effect", {
      operation: "private unknown operation",
    });
    const duplicate = await journal.admit({ scope: unknownScope, payload });
    expect(duplicate.created).toBe(false);
    await journal.admit({ scope: scopeFor("session-00", "second-submission"), payload });
    const initial = {
      sessions: [unknownScope.identity, completedScope.identity],
      truncated: false,
    };
    expect(await journal.discoverSessions(target)).toEqual(initial);

    const foreignTargets = [
      { ...target, runtimeId: "runtime-other" },
      { ...target, historyId: "history-other" },
      { ...target, clientId: "client-other" },
    ];
    for (const foreign of foreignTargets) {
      const identity = {
        runtimeId: foreign.runtimeId,
        historyId: foreign.historyId,
        sessionId: "foreign-session",
      };
      await journal.admit({
        scope: { identity, clientId: foreign.clientId, submissionId: "foreign" },
        payload,
      });
      expect(await journal.discoverSessions(foreign)).toEqual({
        sessions: [identity],
        truncated: false,
      });
    }
    expect(await journal.discoverSessions(target)).toEqual(initial);
    expect(await journal.discoverSessions({ ...target, runtimeId: "runtime-absent" })).toEqual({
      sessions: [],
      truncated: false,
    });
    for (let index = 64; index >= 2; index--) {
      await journal.admit({
        scope: scopeFor(`session-${index.toString().padStart(2, "0")}`, "pending"),
        payload,
      });
    }
    const beforeSequence = await journal.lastSequence();
    const beforeUnknown = await journal.readSubmission(unknownScope);
    const beforeCompleted = await journal.readSubmission(completedScope);
    const discovered = await journal.discoverSessions(target);
    expect(discovered).toEqual({
      sessions: Array.from(
        { length: 64 },
        (_unused, index) =>
          scopeFor(`session-${index.toString().padStart(2, "0")}`, "unused").identity,
      ),
      truncated: true,
    });
    expect(await journal.lastSequence()).toBe(beforeSequence);
    expect(await journal.readSubmission(unknownScope)).toEqual(beforeUnknown);
    expect(await journal.readSubmission(completedScope)).toEqual(beforeCompleted);
    expect(beforeUnknown?.recovery).toBe("outcome-unknown");
    await journal.close();
    journal = await openJournal(databasePath);
    expect(await journal.discoverSessions(target)).toEqual(discovered);
    expect(await journal.lastSequence()).toBe(beforeSequence);
    expect(await journal.readSubmission(unknownScope)).toEqual(beforeUnknown);
    expect(await journal.readSubmission(completedScope)).toEqual(beforeCompleted);
    expect((await journal.admit({ scope: unknownScope, payload })).created).toBe(false);
    expect(await journal.lastSequence()).toBe(beforeSequence);
  } finally {
    try {
      await journal?.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

it("bounded session pages preserve one scoped journal cut", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-session-pages-"));
  const databasePath = join(root, "journal.sqlite");
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  let futureReader: Awaited<ReturnType<typeof openJournal>> | undefined;
  try {
    journal = await openJournal(databasePath);
    const target = {
      runtimeId: "runtime-target",
      historyId: "history-target",
      clientId: "client-target",
    };
    const scopeFor = (sessionId: string, submissionId: string): JournalScope => ({
      identity: { runtimeId: target.runtimeId, historyId: target.historyId, sessionId },
      clientId: target.clientId,
      submissionId,
    });
    expect(await journal.pageSessions(target)).toEqual({
      sessions: [],
      nextCursor: undefined,
      truncated: false,
    });
    const payload = { message: "private session payload" };
    const expectedSessions = Array.from(
      { length: 300 },
      (_unused, index) =>
        scopeFor(`session-${index.toString().padStart(3, "0")}`, "unused").identity,
    );

    const repeatedAdmissionResults: boolean[] = [];
    for (const [index, identity] of expectedSessions.entries()) {
      const sessionId = identity.sessionId;
      await journal.admit({ scope: scopeFor(sessionId, "primary"), payload });
      if (index % 50 === 0) {
        const repeatedScope = scopeFor(sessionId, "repeat");
        repeatedAdmissionResults.push(
          (await journal.admit({ scope: repeatedScope, payload })).created,
        );
        repeatedAdmissionResults.push(
          (await journal.admit({ scope: repeatedScope, payload })).created,
        );
      }
    }
    expect(repeatedAdmissionResults).toEqual([
      true,
      false,
      true,
      false,
      true,
      false,
      true,
      false,
      true,
      false,
      true,
      false,
    ]);
    const unknownScope = scopeFor("session-000", "unknown-outcome");
    await journal.admit({ scope: unknownScope, payload });
    await journal.recordIntent(unknownScope, "unresolved-effect", { operation: "write" });

    for (const foreign of [
      { ...target, runtimeId: "runtime-other" },
      { ...target, historyId: "history-other" },
      { ...target, clientId: "client-other" },
    ]) {
      await journal.admit({
        scope: {
          identity: {
            runtimeId: foreign.runtimeId,
            historyId: foreign.historyId,
            sessionId: "foreign-session",
          },
          clientId: foreign.clientId,
          submissionId: "foreign",
        },
        payload,
      });
    }

    const beforePageSequence = await journal.lastSequence();
    const beforeUnknownReceipt = await journal.readSubmission(unknownScope);
    const first = await journal.pageSessions(target);
    expect(first.sessions).toEqual(expectedSessions.slice(0, 64));
    expect(first.sessions).toHaveLength(64);
    expect(first.truncated).toBe(true);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(Object.keys(first).toSorted()).toEqual(["nextCursor", "sessions", "truncated"]);
    if (first.nextCursor === undefined) throw new Error("expected a session page continuation");
    const firstCursor = first.nextCursor;
    const second = await journal.pageSessions(target, firstCursor);
    expect(await journal.pageSessions(target, firstCursor)).toEqual(second);
    const tamperedCursor = `${firstCursor[0] === "A" ? "B" : "A"}${firstCursor.slice(1)}`;
    await expect(journal.pageSessions(target, tamperedCursor)).rejects.toThrow(
      "journal session page cursor is invalid, future, or stale",
    );

    const lateScope = scopeFor("session-127x", "late-admission");
    await journal.admit({ scope: lateScope, payload });
    const sequenceAfterLateAdmission = await journal.lastSequence();
    futureReader = await openJournal(databasePath);
    const futurePage = await futureReader.pageSessions(target);
    if (futurePage.nextCursor === undefined) throw new Error("expected a future continuation");
    await expect(journal.pageSessions(target, futurePage.nextCursor)).rejects.toThrow(
      "journal session page cursor is invalid, future, or stale",
    );
    await expect(journal.pageSessions(target, "future-sequence-cursor")).rejects.toThrow(
      "journal session page cursor is invalid, future, or stale",
    );
    await expect(
      journal.pageSessions({ ...target, clientId: "client-other" }, firstCursor),
    ).rejects.toThrow("journal session page cursor scope does not match");

    const discovered = [...first.sessions, ...second.sessions];
    let cursor = second.nextCursor;
    while (cursor !== undefined) {
      const page = await journal.pageSessions(target, cursor);
      expect(page.sessions.length).toBeLessThanOrEqual(64);
      expect(page.truncated).toBe(page.nextCursor !== undefined);
      discovered.push(...page.sessions);
      cursor = page.nextCursor;
    }
    expect(discovered).toEqual(expectedSessions);
    expect(new Set(discovered.map((identity) => identity.sessionId)).size).toBe(300);
    expect(discovered).not.toContainEqual(lateScope.identity);
    expect(await journal.lastSequence()).toBe(sequenceAfterLateAdmission);
    expect(await journal.readSubmission(unknownScope)).toEqual(beforeUnknownReceipt);
    expect(beforeUnknownReceipt?.recovery).toBe("outcome-unknown");
    expect(beforePageSequence).not.toBe(sequenceAfterLateAdmission);

    const staleCursor = firstCursor;
    await futureReader.close();
    futureReader = undefined;
    await journal.close();
    journal = await openJournal(databasePath);
    await expect(journal.pageSessions(target, staleCursor)).rejects.toThrow(
      "journal session page cursor is invalid, future, or stale",
    );
    const fresh = await journal.pageSessions(target);
    expect(fresh.sessions).toEqual(expectedSessions.slice(0, 64));
    expect(await journal.lastSequence()).toBe(sequenceAfterLateAdmission);
    expect(await journal.readSubmission(unknownScope)).toEqual(beforeUnknownReceipt);
  } finally {
    try {
      await futureReader?.close();
    } finally {
      try {
        await journal?.close();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

it("assistant display reads preserve exact ownership and journal state across reopen", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-assistant-display-"));
  const path = join(root, "journal.sqlite");
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  const scope = {
    identity: {
      runtimeId: "display-runtime",
      historyId: "display-history",
      sessionId: "display-session",
    },
    clientId: "display-client",
    submissionId: "display-submission",
    profileId: "display-profile",
  };
  try {
    journal = await openJournal(path);
    await journal.admit({ scope, payload: { text: "original request" } });
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "user",
      kind: "user-message",
      content: { text: "original request" },
    });
    await journal.recordIntent(scope, "unknown-provider", { kind: "provider-request" });
    for (let index = 0; index < 12; index++) {
      await journal.conversation.appendRecord({
        ...scope,
        recordId: `assistant-${index}`,
        kind: "assistant-message",
        content: { text: `original reply ${index}` },
        provider: {
          providerId: "responses",
          accountBindingId: "original-account",
          opaque: { ignoredForDisplay: true },
        },
      });
    }
    const neighbor = { ...scope, clientId: "neighbor-client" };
    await journal.admit({ scope: neighbor, payload: { text: "neighbor request" } });
    await journal.conversation.appendRecord({
      ...neighbor,
      recordId: "neighbor-user",
      kind: "user-message",
      content: { text: "neighbor request" },
    });
    await journal.conversation.appendRecord({
      ...neighbor,
      recordId: "neighbor-assistant",
      kind: "assistant-message",
      content: { text: "neighbor reply" },
      provider: { providerId: "responses", accountBindingId: "neighbor-account" },
    });
    const before = await journal.readSubmission(scope);
    const sequence = await journal.lastSequence();
    const { DatabaseSync } = await import("node:sqlite");
    const metadata = () => {
      const database = new DatabaseSync(path, { readOnly: true });
      try {
        return database
          .prepare("SELECT value FROM conversation_meta_v1 WHERE key = 'last_sequence'")
          .get();
      } finally {
        database.close();
      }
    };
    const conversationSequence = metadata();
    expect(await journal.conversation.readLatestAssistantText(scope)).toBe("original reply 11");
    expect(await journal.conversation.readLatestAssistantText(neighbor)).toBe("neighbor reply");
    // Every round's text, oldest first; the prompt and the neighbouring submission are not part of it.
    expect((await journal.conversation.readSegments(scope)).map((part) => part.kind)).toEqual(
      Array.from({ length: 12 }, () => "assistant-message"),
    );
    expect(await journal.conversation.readSegments(neighbor)).toMatchObject([
      { kind: "assistant-message", text: "neighbor reply" },
    ]);
    expect(await journal.conversation.readSegments({ ...scope, submissionId: "missing" })).toEqual(
      [],
    );
    for (const missing of [
      { ...scope, submissionId: "missing" },
      { ...scope, clientId: "missing" },
      { ...scope, identity: { ...scope.identity, runtimeId: "missing" } },
      { ...scope, identity: { ...scope.identity, historyId: "missing" } },
      { ...scope, identity: { ...scope.identity, sessionId: "missing" } },
    ])
      expect(await journal.conversation.readLatestAssistantText(missing)).toBeUndefined();
    await expect(
      journal.conversation.readLatestAssistantText({ ...scope, profileId: "wrong-profile" }),
    ).rejects.toThrow("conversation submission is already bound to another profile");
    expect(await journal.readSubmission(scope)).toEqual(before);
    expect(await journal.lastSequence()).toBe(sequence);
    expect(metadata()).toEqual(conversationSequence);
    await journal.close();
    journal = await openJournal(path);
    expect(await journal.conversation.readLatestAssistantText(scope)).toBe("original reply 11");
    expect(await journal.readSubmission(scope)).toEqual(before);
    expect(await journal.lastSequence()).toBe(sequence);
    expect(metadata()).toEqual(conversationSequence);
  } finally {
    await journal?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// DDL from dev 936db5930 journal-worker.ts, independent of the current schema.
// Keep baseline constraints and indexes literal so migrations cannot redefine their input.
const JOURNAL_V1_SCHEMA = `
  CREATE TABLE journal_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;
  CREATE TABLE journal_submissions (
    runtime_id TEXT NOT NULL,
    history_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    submission_id TEXT NOT NULL,
    payload_digest TEXT NOT NULL CHECK(length(payload_digest) = 64),
    admission_sequence TEXT NOT NULL,
    PRIMARY KEY(runtime_id, history_id, session_id, client_id, submission_id)
  ) STRICT;
  CREATE TABLE journal_effects (
    runtime_id TEXT NOT NULL,
    history_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    submission_id TEXT NOT NULL,
    effect_id TEXT NOT NULL,
    operation_digest TEXT NOT NULL CHECK(length(operation_digest) = 64),
    intent_sequence TEXT NOT NULL,
    result_sequence TEXT,
    outcome TEXT CHECK(outcome IS NULL OR outcome IN ('completed', 'failed', 'cancelled')),
    PRIMARY KEY(runtime_id, history_id, session_id, client_id, submission_id, effect_id),
    FOREIGN KEY(runtime_id, history_id, session_id, client_id, submission_id)
      REFERENCES journal_submissions(runtime_id, history_id, session_id, client_id, submission_id)
  ) STRICT;
  CREATE TABLE journal_events (
    sequence TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('submission.admitted', 'effect.intent', 'effect.result')),
    runtime_id TEXT NOT NULL,
    history_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    submission_id TEXT NOT NULL,
    effect_id TEXT,
    payload_digest TEXT CHECK(payload_digest IS NULL OR length(payload_digest) = 64),
    outcome TEXT CHECK(outcome IS NULL OR outcome IN ('completed', 'failed', 'cancelled')),
    FOREIGN KEY(runtime_id, history_id, session_id, client_id, submission_id)
      REFERENCES journal_submissions(runtime_id, history_id, session_id, client_id, submission_id)
  ) STRICT;
  CREATE TABLE conversation_meta_v1 (
    key TEXT PRIMARY KEY CHECK(key IN ('format', 'last_sequence')),
    value TEXT NOT NULL
  ) STRICT;
  CREATE TABLE conversation_submissions_v1 (
    runtime_id TEXT NOT NULL,
    history_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    submission_id TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    admission_sequence TEXT NOT NULL,
    completed INTEGER NOT NULL CHECK(completed IN (0, 1)),
    PRIMARY KEY(runtime_id, history_id, session_id, client_id, submission_id),
    UNIQUE(runtime_id, history_id, session_id, client_id, submission_id, profile_id),
    FOREIGN KEY(runtime_id, history_id, session_id, client_id, submission_id)
      REFERENCES journal_submissions(runtime_id, history_id, session_id, client_id, submission_id)
  ) STRICT;
  CREATE INDEX conversation_submissions_session_order_v1
    ON conversation_submissions_v1(
      runtime_id, history_id, session_id, length(admission_sequence), admission_sequence
    );
  CREATE TABLE conversation_records_v1 (
    sequence TEXT PRIMARY KEY CHECK(
      length(sequence) BETWEEN 1 AND 128 AND
      sequence NOT GLOB '*[^0-9]*' AND (sequence = '0' OR substr(sequence, 1, 1) <> '0')
    ),
    runtime_id TEXT NOT NULL,
    history_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    submission_id TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    record_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('user-message', 'assistant-message', 'tool-result')),
    effect_id TEXT,
    content_json TEXT NOT NULL,
    provider_id TEXT,
    account_binding_id TEXT,
    opaque_json TEXT,
    UNIQUE(runtime_id, history_id, session_id, client_id, submission_id, profile_id, record_id),
    CHECK((provider_id IS NULL) = (account_binding_id IS NULL)),
    CHECK(opaque_json IS NULL OR provider_id IS NOT NULL),
    CHECK((kind = 'tool-result' AND effect_id IS NOT NULL) OR
          (kind <> 'tool-result' AND effect_id IS NULL)),
    CHECK((kind = 'assistant-message' AND provider_id IS NOT NULL) OR
          (kind <> 'assistant-message' AND provider_id IS NULL OR kind = 'tool-result')),
    CHECK(kind <> 'user-message' OR provider_id IS NULL),
    FOREIGN KEY(runtime_id, history_id, session_id, client_id, submission_id, profile_id)
      REFERENCES conversation_submissions_v1(
        runtime_id, history_id, session_id, client_id, submission_id, profile_id
      )
  ) STRICT;
  CREATE INDEX conversation_records_session_profile_sequence_v1
    ON conversation_records_v1(runtime_id, history_id, session_id, profile_id, length(sequence), sequence);
  CREATE TABLE conversation_cuts_v1 (
    runtime_id TEXT NOT NULL,
    history_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    submission_id TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    account_binding_id TEXT NOT NULL,
    sequence TEXT NOT NULL CHECK(
      length(sequence) BETWEEN 1 AND 128 AND
      sequence NOT GLOB '*[^0-9]*' AND (sequence = '0' OR substr(sequence, 1, 1) <> '0')
    ),
    record_sequences_json TEXT NOT NULL CHECK(length(record_sequences_json) <= 16896),
    PRIMARY KEY(runtime_id, history_id, session_id, client_id, submission_id, profile_id, request_id),
    FOREIGN KEY(runtime_id, history_id, session_id, client_id, submission_id, profile_id)
      REFERENCES conversation_submissions_v1(
        runtime_id, history_id, session_id, client_id, submission_id, profile_id
      )
  ) STRICT;
`;

it("schema version helper refuses versions beyond the declared binary maximum", () => {
  expect(() => assertJournalSchemaVersion("journal-candidate-v2-indexed", 1)).toThrow(
    "unsupported SQLite journal format journal-candidate-v2-indexed; binary supports version 1; refusing downgrade",
  );
});

it("versioned index upgrade preserves legacy rows and rolls back interruption", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-upgrade-"));
  const sourcePath = join(root, "source.sqlite");
  const path = join(root, "legacy.sqlite");
  const { DatabaseSync } = await import("node:sqlite");
  const index = "journal_submissions_session_latest_v1";
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  try {
    journal = await openJournal(sourcePath);
    const scope = {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
      clientId: "client",
      submissionId: "saved",
      profileId: "profile",
    };
    await journal.admit({ scope, payload: { text: "preserve" } });
    await journal.recordIntent(scope, "effect", { operation: "preserve" });
    await journal.recordResult(scope, "effect", "completed");
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "user",
      kind: "user-message",
      content: { text: "preserve" },
    });
    await journal.conversation.completeSubmission(scope);
    await journal.close();
    journal = undefined;
    const legacy = new DatabaseSync(path);
    legacy.exec(JOURNAL_V1_SCHEMA);
    const schema = legacy
      .prepare(
        "SELECT name, type, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type DESC, name",
      )
      .all() as { name: string; type: string; sql: string }[];
    const parents = ["journal_submissions", "conversation_submissions_v1"];
    const tables = schema
      .filter((row) => row.type === "table")
      .toSorted(
        (left, right) =>
          (parents.indexOf(left.name) === -1 ? 2 : parents.indexOf(left.name)) -
          (parents.indexOf(right.name) === -1 ? 2 : parents.indexOf(right.name)),
      );
    const snapshot = (database: InstanceType<typeof DatabaseSync>) =>
      tables.map(({ name }) => ({
        name,
        rows: database.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all(),
      }));
    let before: ReturnType<typeof snapshot>;
    try {
      // Only row data comes from the current writer; the v1 DDL above is frozen.
      legacy.prepare("ATTACH DATABASE ? AS original").run(sourcePath);
      // Seed parents first so the previous schema's real foreign keys remain enforced.
      for (const { name } of tables)
        legacy.exec(`INSERT INTO ${name} SELECT * FROM original.${name}`);
      expect(legacy.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      legacy.exec("DETACH DATABASE original");
      legacy.exec("UPDATE journal_meta SET value = 'journal-candidate-v1' WHERE key = 'format'");
      legacy.exec("DELETE FROM journal_meta WHERE key = 'session_catalogue_revision'");
      before = snapshot(legacy);
      const interrupted = new Proxy(legacy, {
        get(target, key) {
          if (key === "prepare") return target.prepare.bind(target);
          if (key === "exec")
            return (sql: string) => {
              if (sql.startsWith("UPDATE journal_meta")) throw new Error("interrupted upgrade");
              return target.exec(sql);
            };
          return Reflect.get(target, key, target);
        },
      });
      expect(() => upgradeJournalSchema(interrupted)).toThrow("interrupted upgrade");
      expect(
        legacy.prepare("SELECT value FROM journal_meta WHERE key = 'format'").get(),
      ).toMatchObject({ value: "journal-candidate-v1" });
      expect(
        legacy.prepare("SELECT name FROM sqlite_schema WHERE name = ?").get(index),
      ).toBeUndefined();
      expect(snapshot(legacy)).toEqual(before);
    } finally {
      legacy.close();
    }
    journal = await openJournal(path);
    expect(await journal.readSubmission(scope)).toMatchObject({ recovery: "completed" });
    await journal.close();
    journal = undefined;
    const upgraded = new DatabaseSync(path, { readOnly: true });
    try {
      expect(snapshot(upgraded)).toEqual(
        before.map((table) =>
          table.name !== "journal_meta"
            ? table
            : {
                ...table,
                rows: table.rows
                  .map((row) =>
                    row["key"] === "format"
                      ? { ...row, value: "journal-candidate-v11-session-home" }
                      : row,
                  )
                  .concat([{ key: "session_catalogue_revision", value: "0" }]),
              },
        ),
      );
      expect(
        upgraded.prepare("SELECT value FROM journal_meta WHERE key = 'format'").get(),
      ).toMatchObject({ value: "journal-candidate-v11-session-home" });
      const upgradedSchema = upgraded
        .prepare(
          "SELECT name, type, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type DESC, name",
        )
        .all() as { name: string; type: string; sql: string }[];
      expect(
        upgradedSchema.map((row) => ({ ...row, sql: row.sql.replace(/\s+/gu, " ").trim() })),
      ).toEqual(
        expect.arrayContaining(
          schema.map((row) => ({ ...row, sql: row.sql.replace(/\s+/gu, " ").trim() })),
        ),
      );
      expect(upgraded.prepare("PRAGMA index_list(journal_submissions)").all()).toContainEqual(
        expect.objectContaining({ name: index, unique: 0 }),
      );
      const format = upgraded
        .prepare("SELECT value FROM journal_meta WHERE key = 'format'")
        .get()?.["value"];
      expect(() => assertJournalSchemaVersion(format, 1)).toThrow(Error);
      const plan = upgraded
        .prepare(`EXPLAIN QUERY PLAN ${LATEST_ADMISSION_QUERY}`)
        .all("runtime", "history", "client", "session");
      expect(plan).toContainEqual(
        expect.objectContaining({
          detail: expect.stringContaining(`USING INDEX ${index}`),
        }),
      );
      process.stdout.write(`Latest admission query plan: ${JSON.stringify(plan)}\n`);
    } finally {
      upgraded.close();
    }
    journal = await openJournal(path);
    expect(await journal.readLatestAdmission(scope.identity, scope.clientId)).toMatchObject({
      submissionId: "saved",
      admissionSequence: "1",
      completion: "completed",
    });
    await journal.admit({ scope: { ...scope, submissionId: "current" }, payload: {} });
    for (const distractor of [
      { ...scope, clientId: "foreign" },
      { ...scope, identity: { ...scope.identity, runtimeId: "foreign" } },
      { ...scope, identity: { ...scope.identity, historyId: "foreign" } },
      { ...scope, identity: { ...scope.identity, sessionId: "foreign" } },
    ])
      await journal.admit({ scope: distractor, payload: {} });
    expect(await journal.readLatestAdmission(scope.identity, scope.clientId)).toMatchObject({
      submissionId: "current",
      admissionSequence: "4",
      completion: "unavailable",
    });
  } finally {
    await journal?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

const queueScope: JournalScope = {
  identity: { runtimeId: "queue-runtime", historyId: "queue-history", sessionId: "queue-session" },
  clientId: "client-a",
  submissionId: "first",
};
const enqueue = {
  profileId: "profile-a",
  message: { text: "frozen message" },
  selectionRevision: "selection:1",
  references: { profile: "profile:1", account: "account-reference", plugin: "generation:1" },
};

async function withQueueJournal(run: (journal: QueueJournal, path: string) => Promise<void>) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-durable-queue-"));
  const path = join(root, "journal.sqlite");
  const journal = await openJournal(path);
  try {
    await run(journal, path);
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
}

it("concurrent enqueues commit one total order", async () => {
  await withQueueJournal(async (journal) => {
    const submissions = await Promise.all(
      ["a", "b", "c"].map((submissionId) =>
        journal.admit({
          scope: { ...queueScope, submissionId },
          payload: { text: submissionId },
          enqueue,
        }),
      ),
    );
    const order = submissions
      .map((item) => item.sequence)
      .toSorted((a, b) => Number(BigInt(a) - BigInt(b)));
    expect(order).toEqual(["1", "2", "3"]);
    for (const item of submissions) {
      expect(await journal.readQueue(item.submission.scope)).toEqual(item.submission.queue);
      expect(item.submission.queue).toMatchObject({
        state: "queued",
        admissionSequence: item.sequence,
        version: item.sequence,
      });
    }
    expect(await journal.lastSequence()).toBe("3");
  });
});

it("same key replays frozen admission and changed payload conflicts", async () => {
  await withQueueJournal(async (journal) => {
    const input = {
      scope: queueScope,
      payload: { text: "original", selectionRevision: "selection:1" },
      enqueue: { ...structuredClone(enqueue), accessToken: "must-not-be-stored" },
    };
    const first = await journal.admit(input);
    input.enqueue.references.profile = "profile:changed";
    const replay = await journal.admit(input);
    expect(replay).toMatchObject({ created: false, sequence: first.sequence });
    expect(replay.submission.queue?.enqueue).toEqual(enqueue);
    expect(JSON.stringify(replay.submission.queue)).not.toContain("must-not-be-stored");
    await expect(journal.admit({ ...input, payload: { text: "changed" } })).rejects.toBeInstanceOf(
      JournalConflictError,
    );
    await expect(
      journal.admit({ ...input, enqueue: { ...enqueue, selectionRevision: "selection:2" } }),
    ).rejects.toBeInstanceOf(JournalConflictError);
    expect(await journal.lastSequence()).toBe(first.sequence);
  });
});

it("queued start and removal have one winner", async () => {
  await withQueueJournal(async (journal) => {
    const first = await journal.admit({ scope: queueScope, payload: {}, enqueue });
    const results = await Promise.allSettled(
      ["running", "removed"].map((state) =>
        journal.transitionQueue({
          scope: queueScope,
          expectedVersion: first.sequence,
          state: state as "running" | "removed",
        }),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(await journal.lastSequence()).toBe("2");
    const removedScope = { ...queueScope, submissionId: "removed-control" };
    const control = await journal.admit({ scope: removedScope, payload: {}, enqueue });
    await journal.transitionQueue({
      scope: removedScope,
      expectedVersion: control.sequence,
      state: "removed",
    });
    await expect(journal.recordIntent(removedScope, "provider", {})).rejects.toBeInstanceOf(
      JournalConflictError,
    );
    expect((await journal.readSubmission(removedScope))?.effects).toEqual([]);
  });
});

it("reopened unstarted admissions are suspended and never dispatch", async () => {
  await withQueueJournal(async (journal, path) => {
    const first = await journal.admit({ scope: queueScope, payload: {}, enqueue });
    const runningScope = { ...queueScope, submissionId: "running" };
    const running = await journal.admit({ scope: runningScope, payload: {}, enqueue });
    await journal.transitionQueue({
      scope: runningScope,
      expectedVersion: running.sequence,
      state: "running",
    });
    await journal.recordIntent(runningScope, "unknown-effect", {});
    await journal.close();
    const reopened = await openJournal(path);
    try {
      const suspended = await reopened.readQueue(queueScope);
      expect(suspended).toMatchObject({
        state: "suspended",
        enqueue,
        admissionSequence: first.sequence,
      });
      if (!suspended) throw new Error("missing suspended admission");
      await expect(reopened.recordIntent(queueScope, "provider", {})).rejects.toBeInstanceOf(
        JournalConflictError,
      );
      await expect(
        reopened.transitionQueue({
          scope: queueScope,
          expectedVersion: suspended.version,
          state: "running",
        }),
      ).rejects.toBeInstanceOf(JournalConflictError);
      await expect(
        reopened.transitionQueue({
          scope: queueScope,
          expectedVersion: suspended.version,
          state: "queued",
        }),
      ).rejects.toBeInstanceOf(JournalConflictError);
      expect((await reopened.readSubmission(queueScope))?.effects).toEqual([]);
      expect((await reopened.readSubmission(runningScope))?.recovery).toBe("outcome-unknown");
      expect((await reopened.readQueue(runningScope))?.state).toBe("running");
      const resumed = await reopened.transitionQueue({
        scope: queueScope,
        expectedVersion: suspended.version,
        state: "queued",
        revalidated: true,
      });
      const started = await reopened.transitionQueue({
        scope: queueScope,
        expectedVersion: resumed.version,
        state: "running",
      });
      expect(started.enqueue).toEqual(enqueue);
      expect((await reopened.recordIntent(queueScope, "provider", {})).created).toBe(true);
      const terminal = await reopened.transitionQueue({
        scope: queueScope,
        expectedVersion: started.version,
        state: "completed",
      });
      expect(terminal.terminalSequence).toBe(terminal.version);
    } finally {
      await reopened.close();
    }
  });
});

it("approval decision compare-and-set has one winner", async () => {
  await withQueueJournal(async (journal, path) => {
    const first = await journal.admit({ scope: queueScope, payload: {}, enqueue });
    await journal.transitionQueue({
      scope: queueScope,
      expectedVersion: first.sequence,
      state: "running",
    });
    const input = {
      scope: queueScope,
      approvalId: "approval",
      target: {
        argumentsDigest: "exact-arguments",
        workspace: "workspace",
        run: "run:1",
        generation: "generation:1",
        policy: "policy:1",
      },
    };
    const results = await Promise.allSettled(
      (["approved", "denied"] as const).map((decision) =>
        journal.resolveApproval({ ...input, decision }),
      ),
    );
    const winners = results.filter((result) => result.status === "fulfilled");
    expect(winners).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const winner = winners[0];
    if (winner?.status !== "fulfilled") throw new Error("missing approval winner");
    expect(await journal.resolveApproval({ ...input, decision: winner.value.decision })).toEqual(
      winner.value,
    );
    await expect(
      journal.resolveApproval({
        ...input,
        target: { ...input.target, run: "run:2" },
        decision: winner.value.decision,
      }),
    ).rejects.toBeInstanceOf(JournalConflictError);
    expect(await journal.lastSequence()).toBe("3");
    await journal.close();
    const reopened = await openJournal(path);
    try {
      expect(await reopened.resolveApproval({ ...input, decision: winner.value.decision })).toEqual(
        winner.value,
      );
      await expect(
        reopened.resolveApproval({
          ...input,
          decision: winner.value.decision === "approved" ? "denied" : "approved",
        }),
      ).rejects.toBeInstanceOf(JournalConflictError);
      expect((await reopened.readSubmission(queueScope))?.effects).toEqual([]);
      expect(await reopened.lastSequence()).toBe("3");
    } finally {
      await reopened.close();
    }
  });
});

it("queue schema upgrade is atomic and newer formats refuse downgrade", async () => {
  await withQueueJournal(async (journal, path) => {
    const legacy = await journal.admit({
      scope: queueScope,
      payload: { text: "ambiguous legacy" },
    });
    await journal.close();
    const database = new QueueDatabase(path);
    try {
      for (const table of GRANT_TABLES) database.exec(`DROP TABLE ${table}`);
      database.exec(`DROP TABLE ${GRANT_SETTINGS_TABLE}`);
      database.exec(
        "DROP INDEX conversation_records_display_sequence_v9; DROP INDEX conversation_records_display_anchor_v9; DROP INDEX journal_queue_events_dispatch_v10; DROP INDEX journal_effects_dispatch_v10; DROP INDEX session_home_profile_v2; DROP TABLE session_home_v2",
      );
      database.exec(
        "DROP TABLE session_catalogue_v1; DELETE FROM journal_meta WHERE key = 'session_catalogue_revision'; DROP TABLE journal_children_v7; DROP TABLE context_projections_v6; DROP TABLE context_attempts_v6; DROP TABLE context_checkpoints_v6;",
      );
      database.exec(
        "DROP TABLE journal_approvals_v3; DROP TABLE journal_queue_events_v3; DROP TABLE journal_queue_v3; UPDATE journal_meta SET value = 'journal-candidate-v2-indexed' WHERE key = 'format'",
      );
      const interrupted = new Proxy(database, {
        get(target, key) {
          if (key === "prepare") return target.prepare.bind(target);
          if (key === "exec")
            return (sql: string) => {
              if (sql.startsWith("UPDATE journal_meta"))
                throw new Error("interrupted queue upgrade");
              return target.exec(sql);
            };
          return Reflect.get(target, key, target);
        },
      });
      expect(() => upgradeJournalSchema(interrupted)).toThrow("interrupted queue upgrade");
      expect(
        database.prepare("SELECT value FROM journal_meta WHERE key = 'format'").get(),
      ).toMatchObject({ value: "journal-candidate-v2-indexed" });
      expect(
        database.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'journal_%_v3'").all(),
      ).toEqual([]);
      upgradeJournalSchema(database);
      expect(() => assertJournalSchemaVersion("journal-candidate-v3-queue", 2)).toThrow(
        "refusing downgrade",
      );
      expect(database.prepare("SELECT * FROM journal_queue_v3").all()).toEqual([]);
    } finally {
      database.close();
    }
    const reopened = await openJournal(path);
    try {
      expect(await reopened.readSubmission(queueScope)).toEqual(legacy.submission);
      expect(await reopened.readQueue(queueScope)).toBeUndefined();
    } finally {
      await reopened.close();
    }
  });
});

it("reopen lists suspended rows across client instances and deleted profiles", async () => {
  await withQueueJournal(async (journal, path) => {
    const scopes = [];
    for (let index = 0; index < 66; index++) {
      const scope = {
        identity: { ...queueScope.identity, sessionId: `deleted-profile-session-${index}` },
        clientId: `client-${index}`,
        submissionId: "same-sequence",
      };
      scopes.push(scope);
      await journal.admit({
        scope,
        payload: {},
        enqueue: { ...enqueue, profileId: `deleted-profile-${index}` },
      });
    }
    const other = { ...queueScope, identity: { ...queueScope.identity, historyId: "other" } };
    await journal.admit({ scope: other, payload: {}, enqueue });
    await journal.close();
    const reopened = await openJournal(path);
    try {
      const first = await reopened.pageQueue(queueScope.identity);
      expect(first.receipts).toHaveLength(64);
      expect(first.nextSequence).toBeDefined();
      const second = await reopened.pageQueue(queueScope.identity, first.nextSequence);
      expect(second.receipts).toHaveLength(2);
      expect(second.nextSequence).toBeUndefined();
      const all = [...first.receipts, ...second.receipts];
      expect(all.map((receipt) => receipt.scope)).toEqual(scopes);
      expect(all.every((receipt) => receipt.state === "suspended")).toBe(true);
      expect(all.map((receipt) => receipt.enqueue.profileId)).toEqual(
        scopes.map((_, index) => `deleted-profile-${index}`),
      );
      expect((await reopened.readQueue(other))?.state).toBe("suspended");
    } finally {
      await reopened.close();
    }
  });
});

it("removed never-started admission does not block later request cuts", async () => {
  await withQueueJournal(async (journal) => {
    for (const state of ["removed", "suspended"] as const) {
      const scope = { ...queueScope, submissionId: state };
      const admitted = await journal.admit({ scope, payload: {}, enqueue });
      await journal.transitionQueue({ scope, expectedVersion: admitted.sequence, state });
    }
    const current = { ...queueScope, submissionId: "current", profileId: enqueue.profileId };
    const admitted = await journal.admit({ scope: queueScope, payload: {}, enqueue });
    const scope = { ...queueScope, profileId: enqueue.profileId };
    await journal.transitionQueue({
      scope: queueScope,
      expectedVersion: admitted.sequence,
      state: "running",
    });
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "user",
      kind: "user-message",
      content: { text: "current" },
    });
    const cut = await journal.conversation.captureRequestCut({
      ...scope,
      requestId: "request",
      providerId: "provider",
      accountBindingId: "account",
    });
    expect(cut.records.map((record) => record.recordId)).toEqual(["user"]);
    await journal.recordIntent(queueScope, "unknown", {});
    await journal.admit({ scope: current, payload: {}, enqueue });
    await journal.conversation.appendRecord({
      ...current,
      recordId: "later-user",
      kind: "user-message",
      content: { text: "later" },
    });
    await expect(
      journal.conversation.captureRequestCut({
        ...current,
        requestId: "later-request",
        providerId: "provider",
        accountBindingId: "account",
      }),
    ).rejects.toBeInstanceOf(JournalConflictError);
  });
});

it("grant consent and revocation survive reopen without replay or downgrade", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-authority-"));
  const path = join(root, "journal.sqlite");
  let journal = await openJournal(path);
  try {
    const initial = await journal.grants.read("profile");
    const offer: ConsentOffer = {
      approvalId: "a1",
      consentId: "c1",
      profileId: "profile",
      workspaceId: "workspace",
      incarnation: initial.incarnation,
      expectedEpoch: 0,
      userOrigin: "authenticated-user",
      executionId: "execution",
      configRevision: "config:1",
      operationDigest: "operation:1",
      riskRevision: "risk:1",
      scope: { kind: "workspace", workspaceId: "workspace" },
      selector: {
        family: "file",
        operations: ["read"],
        resource: { kind: "exact", path: "src/a.ts" },
      },
      grantId: "grant:1",
      highRiskConfirmed: false,
    };
    await expect(journal.grants.resolve(offer, "workspace", "now")).rejects.toThrow("conflict");
    await journal.grants.offer(offer);
    await journal.close();
    journal = await openJournal(path);
    const injector = new QueueDatabase(path);
    // Inject failure after grant insertion but before the consent transaction commits.
    injector.exec(
      `CREATE TRIGGER fail_consent BEFORE INSERT ON authority_consents_v4 BEGIN SELECT RAISE(ABORT, 'injected consent failure'); END`,
    );
    await expect(journal.grants.resolve(offer, "workspace", "now")).rejects.toThrow(
      "injected consent failure",
    );
    expect(await journal.grants.read("profile")).toEqual(initial);
    injector.exec("DROP TRIGGER fail_consent");
    injector.close();
    const receipt = await journal.grants.resolve(offer, "workspace", "now");
    expect(receipt).toMatchObject({ epoch: 1, grant: { status: "active", revision: 1 } });
    expect(await journal.grants.resolve(offer, "workspace", "later")).toEqual(receipt);
    await expect(journal.grants.resolve(offer, "deny", "now")).rejects.toThrow("conflict");
    await expect(
      journal.grants.resolve({ ...offer, operationDigest: "changed" }, "workspace", "now"),
    ).rejects.toThrow("conflict");
    const pending = {
      ...offer,
      approvalId: "a2",
      consentId: "c2",
      grantId: "g2",
      expectedEpoch: 1,
    };
    await journal.grants.offer(pending);
    await journal.grants.recordLegacy("profile", {
      sourceId: "config:command:1",
      executable: "/usr/bin/tool",
      directory: ".",
      requireUserApproval: true,
      status: "revoked",
    });
    await journal.grants.revoke({
      profileId: "profile",
      incarnation: initial.incarnation,
      expectedEpoch: 1,
      grantId: "grant:1",
      expectedRevision: 1,
      revokedAt: "revoked",
    });
    await journal.close();
    journal = await openJournal(path);
    expect(await journal.grants.read("profile")).toMatchObject({
      incarnation: initial.incarnation,
      epoch: 2,
      grants: [{ status: "revoked", revision: 2, revokedAt: "revoked" }],
      legacySources: [{ status: "revoked" }],
    });
    expect(await journal.grants.read("copied-profile")).toMatchObject({
      epoch: 0,
      grants: [],
      legacySources: [],
    });
    expect(await journal.grants.resolve(offer, "workspace", "again")).toEqual(receipt);
    expect((await journal.grants.read("profile")).grants[0]?.status).toBe("revoked");
    await expect(journal.grants.resolve(pending, "workspace", "now")).rejects.toThrow("conflict");
    await expect(
      journal.grants.recordLegacy("profile", {
        sourceId: "config:command:1",
        executable: "/usr/bin/tool",
        directory: ".",
        requireUserApproval: true,
        status: "configured",
      }),
    ).rejects.toThrow("conflict");
    for (const choice of ["once", "deny"] as const) {
      const transient = { ...offer, approvalId: choice, consentId: choice, expectedEpoch: 2 };
      await journal.grants.offer(transient);
      expect(await journal.grants.resolve(transient, choice, "now")).toMatchObject({
        choice,
        epoch: 2,
      });
    }
    expect((await journal.grants.read("profile")).grants).toHaveLength(1);
    await journal.close();
    journal = await openJournal(path);
    expect(
      await journal.grants.resolve(
        { ...offer, approvalId: "once", consentId: "once", expectedEpoch: 2 },
        "once",
        "later",
      ),
    ).toMatchObject({ choice: "once", createdAt: "now", epoch: 2 });
    const globalOffer: ConsentOffer = {
      ...offer,
      approvalId: "global",
      consentId: "global",
      grantId: "global",
      profileId: "global-profile",
      scope: { kind: "all-workspaces" },
    };
    await expect(journal.grants.offer(globalOffer)).rejects.toThrow(
      "invalid grant authority record",
    );
    globalOffer.highRiskConfirmed = true;
    await journal.grants.offer(globalOffer);
    await expect(journal.grants.resolve(globalOffer, "workspace", "now")).rejects.toThrow(
      "conflict",
    );
    expect(await journal.grants.resolve(globalOffer, "all-workspaces", "now")).toMatchObject({
      epoch: 1,
      grant: { profileId: "global-profile", scope: { kind: "all-workspaces" } },
    });
    const stale = {
      ...globalOffer,
      approvalId: "stale",
      incarnation: "old-owner",
      expectedEpoch: 1,
    };
    await expect(journal.grants.offer(stale)).rejects.toThrow("conflict");
    await journal.close();
    const legacy = new QueueDatabase(path);
    for (const table of GRANT_TABLES) legacy.exec(`DROP TABLE ${table}`);
    legacy.exec(`DROP TABLE ${GRANT_SETTINGS_TABLE}`);
    legacy.exec(
      "DROP INDEX conversation_records_display_sequence_v9; DROP INDEX conversation_records_display_anchor_v9; DROP INDEX journal_queue_events_dispatch_v10; DROP INDEX journal_effects_dispatch_v10; DROP INDEX session_home_profile_v2; DROP TABLE session_home_v2",
    );
    legacy.exec(
      "DROP TABLE session_catalogue_v1; DELETE FROM journal_meta WHERE key = 'session_catalogue_revision'; DROP TABLE journal_children_v7; DROP TABLE context_projections_v6; DROP TABLE context_attempts_v6; DROP TABLE context_checkpoints_v6;",
    );
    legacy.exec(
      "UPDATE journal_meta SET value = 'journal-candidate-v3-queue' WHERE key = 'format'",
    );
    legacy.close();
    journal = await openJournal(path);
    expect(await journal.grants.read("profile")).toMatchObject({ epoch: 0, grants: [] });
    await journal.close();
    expect(() => assertJournalSchemaVersion("journal-candidate-v4-authority", 3)).toThrow(
      "refusing downgrade",
    );
    expect(() => assertJournalSchemaVersion("journal-candidate-v5-profile-settings", 4)).toThrow(
      "refusing downgrade",
    );
    const newer = new QueueDatabase(path);
    newer.exec("UPDATE journal_meta SET value = 'journal-candidate-v6' WHERE key = 'format'");
    newer.close();
    await expect(openJournal(path)).rejects.toThrow("refusing downgrade");
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("refuses a real SQLITE_FULL transaction without losing transcript and recovers capacity", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-full-"));
  const databasePath = join(root, "journal.sqlite");
  const quotaPath = join(root, "quota");
  const module = new URL(
    "../../../../packages/runtime/src/storage/journal-worker.ts",
    import.meta.url,
  ).href;
  // Limit the production connection, since max_page_count is connection-local in WAL mode.
  const worker = new Worker(
    `const { DatabaseSync } = require("node:sqlite");
const { existsSync } = require("node:fs");
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function(sql) {
  if (sql === "BEGIN IMMEDIATE") {
    const pages = this.prepare("PRAGMA page_count").get().page_count;
    exec.call(this, "PRAGMA max_page_count = " + (existsSync(${JSON.stringify(quotaPath)}) ? pages : 1073741823));
  }
  return exec.call(this, sql);
};
import(${JSON.stringify(module)});`,
    { eval: true, workerData: { kind: "sypi-journal-candidate", databasePath } },
  );
  const send = worker.postMessage.bind(worker);
  let id = 0;
  const request = async (command: JournalCommand) => {
    const response = once(worker, "message");
    send({ ...command, id: ++id });
    const [message] = (await response) as [JournalMessage];
    if (message.kind !== "response" || message.id !== id) throw new Error("unexpected response");
    if (message.error) throw new Error(message.error.message);
    return message.value;
  };
  const scope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    clientId: "user",
    submissionId: "submission",
    profileId: "profile",
  };
  const write = (recordId: string, text: string) => ({
    type: "conversation-append" as const,
    write: {
      scope,
      recordId,
      kind: "assistant-message" as const,
      effectId: null,
      contentJson: JSON.stringify({ text }),
      providerId: "fixture",
      accountBindingId: "fixture-account",
      opaqueJson: null,
    },
  });
  try {
    const [ready] = (await once(worker, "message")) as [JournalMessage];
    expect(ready.kind).toBe("ready");
    await request({ type: "admit", scope, payloadDigest: "a".repeat(64) });
    await request(write("earlier", "earlier transcript"));
    writeFileSync(quotaPath, "");
    await expect(request(write("too-large", "x".repeat(256 * 1024)))).rejects.toThrow(
      /database or disk is full/u,
    );
    expect(await request({ type: "last-sequence" })).toBe("1");
    expect(await request({ type: "conversation-read-assistant-text", scope })).toBe(
      "earlier transcript",
    );
    rmSync(quotaPath);
    expect(await request(write("recovered", "capacity returned"))).toMatchObject({ sequence: "2" });
    const exited = once(worker, "exit");
    await request({ type: "close" });
    await exited;
    const journal = await openJournal(databasePath);
    try {
      expect(await journal.conversation.readLatestAssistantText(scope)).toBe("capacity returned");
      const database = new SqliteDatabase(databasePath);
      try {
        expect(database.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
        expect(
          database.prepare("SELECT record_id FROM conversation_records_v1 ORDER BY sequence").all(),
        ).toEqual([{ record_id: "earlier" }, { record_id: "recovered" }]);
      } finally {
        database.close();
      }
    } finally {
      await journal.close();
    }
  } finally {
    await worker.terminate();
    rmSync(root, { recursive: true, force: true });
  }
});

it("reopens consistently after interrupting a reader-blocked WAL checkpoint", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-checkpoint-"));
  const databasePath = join(root, "journal.sqlite");
  const childPath = join(root, "checkpoint.mjs");
  const scope: JournalScope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    clientId: "user",
    submissionId: "earlier",
  };
  let journal = await openJournal(databasePath);
  const reader = new SqliteDatabase(databasePath);
  const observer = new SqliteDatabase(databasePath);
  let child: ChildProcess | undefined;
  try {
    await journal.admit({ scope, payload: { text: "earlier" } });
    reader.exec("BEGIN");
    expect(reader.prepare("SELECT count(*) AS count FROM journal_events").get()).toEqual({
      count: 1,
    });
    const later = { ...scope, submissionId: "later" };
    await journal.admit({ scope: later, payload: { text: "later" } });
    await journal.recordIntent(later, "effect", { kind: "fixture" });
    writeFileSync(
      childPath,
      `import { DatabaseSync } from "node:sqlite";
const database = new DatabaseSync(${JSON.stringify(databasePath)});
database.exec("PRAGMA busy_timeout = 10000");
process.stdout.write("checkpoint-start\\n");
// The parent probe briefly holds the checkpointer lock; losing that race returns log -1 at once.
let status;
do status = database.prepare("PRAGMA wal_checkpoint(RESTART)").get();
while (status.busy === 1 && status.log === -1);
process.stdout.write("checkpoint-finished " + JSON.stringify(status) + "\\n");
database.close();
`,
    );
    child = spawn(process.execPath, [childPath], { stdio: ["ignore", "pipe", "pipe"] });
    const closed = once(child, "close");
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    let status;
    const deadline = performance.now() + 2000;
    // The start message precedes lock acquisition. Only BUSY proves checkpoint ownership.
    do {
      await yieldToCheckpoint();
      status = observer.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
    } while (
      (status?.["busy"] !== 1 || !stdout.includes("checkpoint-start\n")) &&
      child.exitCode === null &&
      child.signalCode === null &&
      !stdout.includes("checkpoint-finished") &&
      performance.now() < deadline
    );
    expect(
      {
        status,
        stdout,
        stderr,
      },
      "child must own the checkpoint lock before interruption",
    ).toMatchObject({
      status: { busy: 1 },
      stdout: "checkpoint-start\n",
    });
    expect(child.kill("SIGKILL")).toBe(true);
    expect(await closed).toEqual([null, "SIGKILL"]);
    reader.exec("ROLLBACK");
    await journal.close();
    journal = await openJournal(databasePath);
    expect(await journal.lastSequence()).toBe("3");
    expect(await journal.readSubmission(scope)).toMatchObject({ admissionSequence: "1" });
    expect(await journal.readSubmission(later)).toMatchObject({
      admissionSequence: "2",
      effects: [{ intentSequence: "3", recovery: "outcome-unknown" }],
    });
    expect(observer.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    expect(observer.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()).toEqual({
      busy: 0,
      log: 0,
      checkpointed: 0,
    });
    expect(await journal.recordResult(later, "effect", "completed")).toMatchObject({
      sequence: "4",
    });
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await once(child, "close");
    }
    reader.close();
    observer.close();
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("session homes: latest session of a profile, legacy self-hosting, and a stable first home", async () => {
  await withQueueJournal(async (queueJournal, path) => {
    const journal = queueJournal as PrivateJournal;
    const base = { runtimeId: "home-runtime", historyId: "home-history" };
    const admitIn = async (sessionId: string, profileId: string, submissionId: string) => {
      const scope = {
        identity: { ...base, sessionId },
        clientId: "client-a",
        submissionId,
        profileId,
      };
      await journal.admit({ scope, payload: { text: submissionId } });
      await journal.conversation.appendRecord({
        ...scope,
        recordId: `${submissionId}-user`,
        kind: "user-message",
        content: { text: submissionId },
      });
    };
    // A legacy session carries its profile's id and has no home row.
    await admitIn("profile-a", "profile-a", "legacy");
    expect(await journal.readSessionHome({ ...base, sessionId: "profile-a" })).toBeUndefined();
    expect(await journal.latestSessionOf(base, "profile-a")).toBe("profile-a");
    expect(await journal.latestSessionOf(base, "profile-b")).toBeUndefined();

    await journal.recordSessionHome({ ...base, sessionId: "s-1" }, "profile-a");
    await admitIn("s-1", "profile-a", "newer");
    await journal.recordSessionHome({ ...base, sessionId: "s-2" }, "profile-b");
    await admitIn("s-2", "profile-b", "other-profile");
    expect(await journal.latestSessionOf(base, "profile-a")).toBe("s-1");
    expect(await journal.latestSessionOf(base, "profile-b")).toBe("s-2");
    // A session with a home but no admitted work is not the latest of anything.
    await journal.recordSessionHome({ ...base, sessionId: "s-empty" }, "profile-a");
    expect(await journal.latestSessionOf(base, "profile-a")).toBe("s-1");

    // The first home sticks: recording another one changes nothing.
    await journal.recordSessionHome({ ...base, sessionId: "s-1" }, "profile-b");
    expect(await journal.readSessionHome({ ...base, sessionId: "s-1" })).toBe("profile-a");
    await journal.close();
    const reopened = await openJournal(path);
    try {
      expect(await reopened.readSessionHome({ ...base, sessionId: "s-2" })).toBe("profile-b");
      expect(await reopened.latestSessionOf(base, "profile-a")).toBe("s-1");
    } finally {
      await reopened.close();
    }
  });
});

it("session state: kept apart from the home and from other sessions, and kept over a reopen", async () => {
  await withQueueJournal(async (queueJournal, path) => {
    const journal = queueJournal as PrivateJournal;
    const base = { runtimeId: "state-runtime", historyId: "state-history" };
    const one = { ...base, sessionId: "s-1" };
    const two = { ...base, sessionId: "s-2" };
    expect(await journal.readSessionState(one)).toBeUndefined();
    await journal.recordSessionHome(one, "profile-a");
    await journal.writeSessionState(one, "profile-a", '{"version":1,"model":"x"}');
    await journal.writeSessionState(two, "profile-a", '{"version":1,"model":"y"}');
    await journal.writeSessionState(one, "profile-b", '{"version":1,"model":"z"}');
    await journal.close();
    const reopened = await openJournal(path);
    try {
      expect(JSON.parse((await reopened.readSessionState(one)) ?? "")).toMatchObject({
        model: "z",
      });
      expect(JSON.parse((await reopened.readSessionState(two)) ?? "")).toMatchObject({
        model: "y",
      });
      // Rewriting the state never moves a session to another profile.
      expect(await reopened.readSessionHome(one)).toBe("profile-a");
    } finally {
      await reopened.close();
    }
  });
});

it("accepts only SQLite builds with the WAL-reset fix", () => {
  expect(["3.9.0", "3.50.4", "3.51.2"].filter(supportsSqlite)).toEqual([]);
  expect(["3.51.3", "3.54.1", "4.0.0"].filter(supportsSqlite)).toHaveLength(3);
});
