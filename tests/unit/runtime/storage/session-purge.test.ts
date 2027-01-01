import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChildWorkSnapshot } from "../../../../packages/protocol/src/child-work-contract.ts";
import type { ConsentChoice } from "../../../../packages/runtime/src/permissions/grants.ts";
import {
  openJournal,
  type PrivateJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";

let directory = "";
let journal: PrivateJournal;
const path = (): string => join(directory, "journal.sqlite");
beforeEach(async () => {
  directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-purge-"));
  journal = await openJournal(path());
});
afterEach(async () => {
  await journal.close();
  rmSync(directory, { recursive: true, force: true });
});

const identity = (sessionId: string) => ({ runtimeId: "runtime", historyId: "history", sessionId });
const scopeOf = (sessionId: string) => ({
  identity: identity(sessionId),
  clientId: "client",
  submissionId: "turn",
});

/** Every table that still holds `text` anywhere in a row. */
function tablesHolding(text: string): string[] {
  const database = new DatabaseSync(path(), { readOnly: true });
  try {
    return database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String(row["name"]))
      .filter((name) =>
        JSON.stringify(database.prepare(`SELECT * FROM ${name}`).all()).includes(text),
      )
      .toSorted();
  } finally {
    database.close();
  }
}

async function decide(sessionId: string, secret: string, choice: ConsentChoice): Promise<void> {
  const authority = await journal.grants.read("profile");
  const offer = {
    approvalId: `approval-${secret}`,
    consentId: `consent-${secret}`,
    profileId: "profile",
    workspaceId: "workspace",
    incarnation: authority.incarnation,
    expectedEpoch: authority.epoch,
    userOrigin: "private-local-user",
    executionId: "execution",
    configRevision: "config",
    operationDigest: "operation",
    riskRevision: "risk",
    scope: { kind: "workspace" as const, workspaceId: "workspace" },
    selector: {
      family: "command" as const,
      executable: "/bin/sh",
      cwd: { kind: "exact" as const, path: `folder-${secret}` },
      environmentDigest: "environment",
      mode: "exact" as const,
      argv: ["-c", secret],
    },
    grantId: `grant-${secret}`,
    highRiskConfirmed: false,
  };
  await journal.grants.offer(offer);
  await journal.grants.resolve(offer, choice, "2026-01-01T00:00:00.000Z");
  await journal.resolveApproval({
    scope: scopeOf(sessionId),
    approvalId: offer.approvalId,
    target: { approvalId: offer.approvalId },
    decision: choice === "deny" ? "denied" : "approved",
  });
}

async function chat(sessionId: string): Promise<void> {
  await journal.admit({ scope: scopeOf(sessionId), payload: { text: "hello" } });
}

describe("session delete and approvals", () => {
  it("erases the session's decisions, keeping only a permission that is still active", async () => {
    await chat("gone");
    await chat("kept");
    await decide("gone", "once-args", "once");
    await decide("gone", "denied-args", "deny");
    await decide("gone", "revoked-args", "workspace");
    const authority = await journal.grants.read("profile");
    await journal.grants.revoke({
      profileId: "profile",
      incarnation: authority.incarnation,
      expectedEpoch: authority.epoch,
      grantId: "grant-revoked-args",
      expectedRevision: 1,
      revokedAt: "2026-01-02T00:00:00.000Z",
    });
    await decide("gone", "active-args", "workspace");
    await decide("kept", "other-args", "once");

    expect(await journal.deleteSession(identity("gone"))).toEqual({ status: "deleted" });

    expect(tablesHolding("once-args")).toEqual([]);
    expect(tablesHolding("denied-args")).toEqual([]);
    expect(tablesHolding("revoked-args")).toEqual([]);
    expect(tablesHolding("active-args")).toEqual(["authority_grants_v4"]);
    expect(tablesHolding("other-args")).toEqual(["authority_consents_v4", "journal_approvals_v3"]);
    expect((await journal.grants.read("profile")).grants.map((grant) => grant.id)).toEqual([
      "grant-active-args",
    ]);
  });
});

describe("session delete and `!` commands", () => {
  it("waits for one that runs, but not for one that was cut off by a crash", async () => {
    const scope = {
      identity: { ...identity("command"), historyId: "user-shell:chat" },
      clientId: "user-shell",
      submissionId: "run",
    };
    await journal.admit({ scope, payload: { text: "a secret command" } });
    await journal.conversation.appendRecord({
      ...scope,
      profileId: "profile",
      recordId: "shell",
      kind: "user-message",
      content: { text: "a secret command" },
    });
    await journal.recordIntent(scope, "effect", { argv: ["a secret command"] });
    expect(await journal.deleteSession(identity("chat"))).toMatchObject({ status: "refused" });

    await journal.close();
    journal = await openJournal(path());

    expect(await journal.deleteSession(identity("chat"))).toMatchObject({ status: "deleted" });
    expect(tablesHolding("a secret command")).toEqual([]);
  });
});

describe("session delete and helper agents", () => {
  it("erases what its helper agents said", async () => {
    await chat("parent");
    const execution = {
      profileId: "profile",
      runId: "parent-run",
      generation: "generation",
      configRevision: "config",
    };
    const child = {
      identity: identity("helper"),
      submissionId: "task",
      execution: { ...execution, runId: "child-run" },
    };
    const snapshot: ChildWorkSnapshot = {
      child,
      parent: { identity: identity("parent"), submissionId: "turn", execution },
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
    const scope = { identity: child.identity, clientId: "host-child", submissionId: "task" };
    await journal.admit({
      scope,
      payload: { text: "task" },
      enqueue: {
        profileId: "profile",
        message: { text: "helper-secret" },
        selectionRevision: "selection",
        references: {},
        child: { key: "delegate", fingerprint: "fingerprint", snapshot },
      },
    });
    await journal.conversation.appendRecord({
      ...scope,
      profileId: "profile",
      recordId: "user",
      kind: "user-message",
      content: { text: "helper-secret" },
    });
    await journal.children.update(
      {
        ...snapshot,
        version: "2",
        lifecycle: "terminal",
        outcome: "failed",
        retirement: "quiescent",
      },
      "1",
    );

    expect(await journal.deleteSession(identity("parent"))).toEqual({
      status: "deleted",
      helpers: ["helper"],
    });
    expect(tablesHolding("helper-secret")).toEqual([]);
  });
});

describe("the journal's files", () => {
  const files = () => ["", "-wal", "-shm"].map((suffix) => `${path()}${suffix}`);
  const modes = () => files().map((file) => statSync(file).mode & 0o777);

  it("are private when new, and tightened when an existing journal is opened", async () => {
    await chat("kept");
    expect(modes()).toEqual([0o600, 0o600, 0o600]);
    for (const file of files()) chmodSync(file, 0o644);
    const again = await openJournal(path());
    expect(modes()).toEqual([0o600, 0o600, 0o600]);
    await again.close();
  });

  it("no longer hold an erased session's text, in the database or its log", async () => {
    const marker = "erase-me-marker-7f3a";
    await chat("kept");
    await chat("gone");
    for (let n = 0; n < 40; n++) await decide("gone", `${marker}-${n}`, "once");
    const holding = () =>
      files().filter((file) => existsSync(file) && readFileSync(file).includes(marker));
    expect(holding()).not.toEqual([]);
    expect(await journal.deleteSession(identity("gone"))).toEqual({ status: "deleted" });
    expect(holding()).toEqual([]);
  });
});
