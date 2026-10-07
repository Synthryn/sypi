import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { JournalConflictError, openJournal, type JournalScope } from "./journal.ts";

it("recovery preserves one admitted submission and unknown effects", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-journal-candidate-"));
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
  const workerModule = fileURLToPath(new URL("./journal.ts", import.meta.url));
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
      nodeVersion: "v22.23.2",
      sqliteVersion: "3.51.3",
      sqliteSourceId:
        "2026-03-13 10:38:09 737ae4a34738ffa0c3ff7f9bb18df914dd1cad163f28fd6b6e114a344fe6d618",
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

    const { DatabaseSync } = await import("node:sqlite");
    const blocker = new DatabaseSync(databasePath);
    let lockHeld = false;
    try {
      blocker.exec("BEGIN IMMEDIATE");
      lockHeld = true;
      let blockedFailure: unknown;
      const blockedIntent = journal
        .recordIntent(completedScope, "blocked-by-writer", { kind: "lock-control" })
        .catch((error: unknown) => {
          blockedFailure = error;
        });
      await expect(journal.close()).rejects.toMatchObject({
        message:
          "journal worker close acknowledgement timed out; journal worker termination timed out",
      });
      journal = undefined;
      await blockedIntent;
      expect(blockedFailure).toMatchObject({
        message: "journal worker close acknowledgement timed out",
      });
    } finally {
      try {
        if (lockHeld) blocker.exec("ROLLBACK");
      } finally {
        blocker.close();
      }
    }
  } finally {
    try {
      await journal?.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

it("bounded journal discovery isolates interrupted session submissions", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-journal-discovery-"));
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
    for (const submission of discovered.submissions) {
      expect(Object.keys(submission).toSorted()).toEqual([
        "admissionSequence",
        "recovery",
        "scope",
      ]);
      expect(Object.keys(submission.scope).toSorted()).toEqual([
        "clientId",
        "identity",
        "submissionId",
      ]);
    }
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
