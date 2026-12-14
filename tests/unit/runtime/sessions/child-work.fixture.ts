import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import type {
  ChildModelRef,
  ChildRoleBinding,
  ChildWorkEffect,
  ChildWorkSnapshot,
} from "../../../../packages/protocol/src/child-work-contract.ts";
import type { ControlValue } from "../../../../packages/protocol/src/session-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  createRuntimeClientPeer,
  type ClientTurnDisplayResult,
} from "../../../../packages/runtime/src/sessions/client-turn-peer.ts";
import {
  RuntimeChildWork,
  type ChildExecutionOutcome,
} from "../../../../packages/runtime/src/sessions/child-work.ts";
import { ProviderPermits } from "../../../../packages/runtime/src/sessions/provider-permits.ts";
import type { ChildSettings } from "../../../../packages/runtime/src/service/application/child-work-policy.ts";
import {
  ChildWorktrees,
  type ChildWorktree,
} from "../../../../packages/runtime/src/sessions/child-worktree.ts";

export function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
export const caller = { origin: "local", packageId: "roles", contributionId: "delegate" };
export const role: ChildRoleBinding = {
  ...caller,
  roleId: "review",
  revision: "role-1",
  label: "Review",
  credentialReference: "role-account",
  modelReference: "role-model",
  effort: null,
  instructions: "Review explicit task context only",
  tools: [{ kind: "core", id: "read" }],
  fileGrantIds: ["workspace-read"],
};
export function response(text: string): Response {
  const item = {
    id: "message",
    type: "message",
    role: "assistant",
    content: [{ type: "output_text", text }],
  };
  const events = [
    { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
    {
      type: "response.output_text.delta",
      output_index: 0,
      content_index: 0,
      item_id: "message",
      delta: text,
    },
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: { id: "response", status: "completed", output: [item] },
    },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}
/** The wired child-work owner and its parent run, the journal and the temporary workspace. */
export type ChildWorkFixture = Awaited<ReturnType<typeof fixture>>;
type Admitted = Extract<
  Awaited<ReturnType<RuntimeFileExecutionOwner["submit"]>>,
  { status: "admitted" }
>;
export async function fixture(
  input: {
    active?: number;
    queued?: number;
    total?: number;
    roles?: readonly ChildRoleBinding[];
    workspaceSearchOnly?: boolean;
    /** The workspace is a git repository and isolated children get worktrees. */
    git?: boolean;
    /** The user's live parallelism setting. */
    parallel?: number;
    /** The user's live child settings. */
    settings?: ChildSettings;
    /** The models a person approved for helpers of a session, read when a run is bound. */
    approvedModels?: (sessionId: string) => readonly ChildModelRef[];
    /** Folders of agent role files. */
    roleDirs?: readonly string[];
    /** Called with a finished background child's snapshot. */
    deliver?: (snapshot: ChildWorkSnapshot) => void;
    /** Called with a message for a live child. */
    post?: (sessionId: string, childRunId: string, text: string) => boolean;
    /** Called with a person's message for a live child. */
    postFromPerson?: (sessionId: string, childRunId: string, text: string) => true | string;
    /** Keep a worktree nobody applied when the family ends. */
    keepWorktrees?: boolean;
    fetcher?: typeof fetch;
    /** Reshapes the admitted parent before children bind to it (e.g. to give it a queue row). */
    parent?: (admitted: Admitted) => Admitted;
    fallbacks?: Readonly<Record<string, readonly ChildModelRef[]>>;
    execute?: (
      admitted: Parameters<ConstructorParameters<typeof RuntimeChildWork>[0]["execute"]>[0],
      role: ChildRoleBinding,
      signal: AbortSignal,
    ) => Promise<ChildExecutionOutcome>;
  } = {},
) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-child-work-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  writeFileSync(join(directory, "note.txt"), "authorized note");
  const created: ChildWorktree[] = [];
  const managed = `${directory}-worktrees`;
  const worktrees = new ChildWorktrees(directory, managed);
  worktrees.keepAll = input.keepWorktrees === true;
  if (input.git) {
    const run = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd: directory,
      });
    writeFileSync(join(directory, ".gitignore"), "journal.sqlite*\noriginals\n");
    run("init", "-q");
    run("add", "note.txt", ".gitignore");
    run("commit", "-qm", "init");
    const create = worktrees.create.bind(worktrees);
    worktrees.create = async (id) => {
      const tree = await create(id);
      created.push(tree);
      return tree;
    };
  }
  const roles = input.roles ?? [
    {
      ...role,
      ...(input.workspaceSearchOnly
        ? { tools: [{ kind: "core" as const, id: "workspace_search" }] }
        : {}),
    },
  ];
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "profile",
        {
          status: "available" as const,
          definition: {
            id: "profile",
            displayName: "Parent",
            revision: "saved-1",
            // Plugin configuration is profile-owned; built-in plugin state is never inherited.
            sections: {
              pluginConfiguration: {
                local: {
                  hostChildWork: {
                    roles: roles as unknown as ControlValue,
                    ...(input.fallbacks
                      ? { fallbacks: input.fallbacks as unknown as ControlValue }
                      : {}),
                    limits: {
                      active: input.active ?? 2,
                      queued: input.queued ?? 8,
                      total: input.total ?? 16,
                    },
                  },
                },
              },
            },
          },
        },
      ],
    ]),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: {} },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {},
        appearance: {},
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  const runtime = new RuntimeFileExecutionOwner({
    workspaceRoot: directory,
    ...(input.workspaceSearchOnly ? { originalsDirectory: join(directory, "originals") } : {}),
    profiles: catalog,
    journal,
    policy: { grants: [{ id: "workspace-read", directory: ".", operations: ["read"] }] },
    owner: {
      requestEdit: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    },
    checkResumeBindings: async (profile) => {
      const { values } = profile.profile.sections.authReferences;
      return [
        { credentialReference: "role-account", modelReference: "role-model" },
        ...(input.fallbacks?.["review"] ?? []),
      ].some(
        (ref) =>
          values["credentialReference"] === ref.credentialReference &&
          values["modelReference"] === ref.modelReference,
      );
    },
  });
  const submitted = await runtime.submit({
    scope: {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "parent-session" },
      clientId: "user",
      submissionId: "parent-submission",
    },
    profileId: "profile",
    message: { text: "private parent transcript sentinel" },
  });
  if (submitted.status !== "admitted") throw new Error("parent admission failed");
  const parent = input.parent ? input.parent(submitted) : submitted;
  const requests: unknown[] = [];
  const permits = new ProviderPermits(2);
  const published: ChildWorkSnapshot[] = [];
  const children = new RuntimeChildWork({
    ownerOf: () => Promise.resolve(runtime),
    folderOf: () => directory,
    journal,
    publish: (snapshot) => void published.push(snapshot),
    worktrees,
    ...(input.settings === undefined ? {} : { settings: () => input.settings as ChildSettings }),
    ...(input.approvedModels === undefined ? {} : { approvedModels: input.approvedModels }),
    ...(input.roleDirs === undefined ? {} : { roleDirs: () => input.roleDirs ?? [] }),
    ...(input.deliver === undefined ? {} : { deliver: input.deliver }),
    ...(input.post === undefined ? {} : { post: input.post }),
    ...(input.postFromPerson === undefined ? {} : { postFromPerson: input.postFromPerson }),
    ...(input.parallel === undefined ? {} : { parallel: () => input.parallel }),
    execute: async (admitted, binding, signal) => {
      if (input.execute) return input.execute(admitted, binding, signal);
      expect(
        await admitted.tools.read({ callId: "permitted-read", path: "note.txt" }),
      ).toMatchObject(
        input.workspaceSearchOnly
          ? { status: "denied", reason: "policy" }
          : { status: "completed", text: "authorized note" },
      );
      expect(
        await admitted.tools.search({
          callId: "not-offered-search",
          path: "note.txt",
          query: "note",
          range: { offset: 0, length: 15 },
          maxResults: 1,
        }),
      ).toEqual({ status: "denied", reason: "policy" });
      const workspaceResult = input.workspaceSearchOnly
        ? await admitted.tools.workspaceSearch({
            callId: "permitted-workspace-search",
            query: "authorized",
            excludes: ["journal.sqlite", "journal.sqlite-wal", "journal.sqlite-shm", "originals"],
            maxFiles: 100,
            maxBytes: 1024,
            maxResults: 10,
          })
        : undefined;
      const completedWorkspace = expect.objectContaining({
        status: "completed",
        matches: [{ path: "note.txt", offset: 0 }],
      });
      expect(workspaceResult).toEqual(input.workspaceSearchOnly ? completedWorkspace : undefined);
      let outcome: ClientTurnDisplayResult | undefined;
      const peer = createRuntimeClientPeer({
        journal,
        selection: {
          accountId: binding.credentialReference,
          apiKey: "secret-child-token",
          model: binding.modelReference,
        },
        maxModelRequests: 1,
        signal,
        fetcher: permits.wrap(async (url, init) => {
          if (typeof init?.body !== "string") throw new Error("provider body must be JSON");
          requests.push(JSON.parse(init.body));
          return input.fetcher ? input.fetcher(url, init) : response("child result");
        }),
        publish: (result) => {
          outcome = result;
          return true;
        },
      });
      try {
        await peer.runAdmitted(admitted);
      } finally {
        peer.dispose();
      }
      return {
        outcome:
          outcome?.status === "completed" ? "completed" : signal.aborted ? "interrupted" : "failed",
        text: outcome?.status === "completed" ? outcome.text : null,
        retirement: "quiescent",
      };
    },
  });
  children.bind(parent, [
    { kind: "core", id: input.workspaceSearchOnly ? "workspace_search" : "read" },
  ]);
  const start = (
    key: string,
    isolation?: "worktree",
  ): Extract<ChildWorkEffect, { kind: "child.start" }> => ({
    kind: "child.start",
    parentRunId: parent.execution.runId,
    expectedContextRevision: parent.admission.sequence,
    delegationKey: key,
    roleId: "review",
    expectedRoleBindingRevision: "role-1",
    task: `Task ${key}`,
    context: ["explicit seed"],
    ...(isolation === undefined ? {} : { isolation }),
  });
  return {
    children,
    parent,
    published,
    requests,
    journal,
    runtime,
    catalog,
    start,
    directory,
    worktrees: created,
    close: async () => {
      children.stop(parent.execution.runId);
      await children.join(parent.execution.runId);
      await journal.close();
      rmSync(directory, { recursive: true, force: true });
      rmSync(managed, { recursive: true, force: true });
    },
  };
}

/** A second turn of the same session: a new parent run the earlier turn's children answer to. */
export async function laterTurn(f: ChildWorkFixture, sessionId = "parent-session") {
  return (await laterAdmission(f, sessionId)).execution.runId;
}

/** The admission of a second turn of the same session, for effects that name its context revision. */
export async function laterAdmission(f: ChildWorkFixture, sessionId = "parent-session") {
  const submitted = await f.runtime.submit({
    scope: {
      identity: { runtimeId: "runtime", historyId: "history", sessionId },
      clientId: "user",
      submissionId: `turn-${sessionId}-${Math.random()}`,
    },
    profileId: "profile",
    message: { text: "next turn" },
  });
  if (submitted.status !== "admitted") throw new Error("turn admission failed");
  f.children.bind(submitted, [{ kind: "core", id: "read" }]);
  return submitted;
}
