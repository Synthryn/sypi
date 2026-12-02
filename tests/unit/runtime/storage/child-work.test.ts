import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import type { ChildWorkSnapshot } from "../../../../packages/protocol/src/child-work-contract.ts";

const snapshot: ChildWorkSnapshot = {
  child: {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "child-session" },
    submissionId: "child-submission",
    execution: {
      profileId: "profile",
      runId: "child-run",
      generation: "generation",
      configRevision: "config",
    },
  },
  parent: {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "parent-session" },
    submissionId: "parent-submission",
    execution: {
      profileId: "profile",
      runId: "parent-run",
      generation: "generation",
      configRevision: "config",
    },
  },
  role: {
    origin: "local",
    packageId: "roles",
    contributionId: "delegate",
    roleId: "review",
    revision: "role-v1",
    label: "Review",
    credentialReference: "credential",
    modelReference: "model",
    effort: null,
    instructions: "Review the task",
    tools: [],
    fileGrantIds: [],
  },
  version: "1",
  lifecycle: "queued",
  outcome: null,
  retirement: "active",
  result: null,
};

test("reopen retains child links without resuming queued or running children", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-children-"));
  let journal = await openJournal(join(directory, "journal.sqlite"));
  try {
    for (const [suffix, running] of [
      ["queued", false],
      ["running", true],
    ] as const) {
      const child: ChildWorkSnapshot = {
        ...snapshot,
        child: {
          ...snapshot.child,
          submissionId: suffix,
          execution: { ...snapshot.child.execution, runId: suffix },
        },
      };
      await journal.admit({
        scope: { identity: child.child.identity, clientId: "host-child", submissionId: suffix },
        payload: { text: suffix },
        enqueue: {
          profileId: "profile",
          message: { text: suffix },
          selectionRevision: "selection",
          references: {},
          child: { key: suffix, fingerprint: suffix, snapshot: child },
        },
      });
      if (running)
        await journal.children.update({ ...child, version: "2", lifecycle: "running" }, "1");
    }
    await journal.close();
    journal = await openJournal(join(directory, "journal.sqlite"));
    const children = await journal.children.read("parent-run");
    expect(children.map((child) => [child.lifecycle, child.outcome, child.retirement])).toEqual([
      ["terminal", "interrupted", "quiescent"],
      ["terminal", "unknown", "unknown"],
    ]);
    expect(children.length).toBeGreaterThan(0);
    expect(children.every((child) => child.parent.execution.runId === "parent-run")).toBe(true);
    expect(
      (
        await journal.readQueue({
          identity: snapshot.child.identity,
          clientId: "host-child",
          submissionId: "queued",
        })
      )?.state,
    ).toBe("suspended");
    // The queue row written through the real enqueue path reads back through the stored-row guards.
    const queued = await journal.readQueue({
      identity: snapshot.child.identity,
      clientId: "host-child",
      submissionId: "queued",
    });
    expect(queued?.enqueue.child?.snapshot.role).toEqual(snapshot.role);
    expect(queued?.enqueue.references).toEqual({});
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("child admission and immutable association commit atomically", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-children-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  const scope = {
    identity: snapshot.child.identity,
    clientId: "host-child",
    submissionId: snapshot.child.submissionId,
  };
  try {
    await journal.admit({
      scope,
      payload: { text: "task" },
      enqueue: {
        profileId: "profile",
        message: { text: "task" },
        selectionRevision: "selection",
        references: {},
        child: { key: "delegate", fingerprint: "original", snapshot },
      },
    });
    const conflictingScope = { ...scope, submissionId: "conflicting" };
    await expect(
      journal.admit({
        scope: conflictingScope,
        payload: { text: "other" },
        enqueue: {
          profileId: "profile",
          message: { text: "other" },
          selectionRevision: "selection",
          references: {},
          child: {
            key: "delegate",
            fingerprint: "changed",
            snapshot: {
              ...snapshot,
              child: {
                ...snapshot.child,
                submissionId: "conflicting",
                execution: { ...snapshot.child.execution, runId: "other" },
              },
            },
          },
        },
      }),
    ).rejects.toThrow("conflicts");
    expect(await journal.readSubmission(conflictingScope)).toBeUndefined();
    await expect(
      journal.children.update(
        { ...snapshot, parent: { ...snapshot.parent, submissionId: "forged" }, version: "2" },
        "1",
      ),
    ).rejects.toThrow("revision conflict");
    expect(await journal.children.read("parent-run")).toEqual([snapshot]);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
