import { mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type {
  ChildModelRef,
  ChildRoleBinding,
  ChildWorkEffect,
  ChildWorkSnapshot,
} from "../../../protocol/src/child-work-contract.ts";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import { ProfileDraftCatalog } from "../profiles/drafts.ts";
import { openJournal } from "../storage/journal.ts";
import { RuntimeFileExecutionOwner } from "./file-execution.ts";
import { createRuntimeClientPeer, type ClientTurnDisplayResult } from "./client-turn-peer.ts";
import { RuntimeChildWork, type ChildExecutionOutcome } from "./child-work.ts";
import { ProviderPermits } from "./provider-permits.ts";
import {
  appendAdmittedUserMessage,
  captureProviderRequestContext,
} from "../context/request-context.ts";

function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const caller = { origin: "local", packageId: "roles", contributionId: "delegate" };
const role: ChildRoleBinding = {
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
function response(text: string) {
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
async function fixture(
  input: {
    active?: number;
    queued?: number;
    total?: number;
    roles?: readonly ChildRoleBinding[];
    workspaceSearchOnly?: boolean;
    fetcher?: typeof fetch;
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
  const parent = await runtime.submit({
    scope: {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "parent-session" },
      clientId: "user",
      submissionId: "parent-submission",
    },
    profileId: "profile",
    message: { text: "private parent transcript sentinel" },
  });
  if (parent.status !== "admitted") throw new Error("parent admission failed");
  const requests: unknown[] = [];
  const permits = new ProviderPermits(2);
  const published: ChildWorkSnapshot[] = [];
  const children = new RuntimeChildWork({
    runtime,
    journal,
    publish: (snapshot) => void published.push(snapshot),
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
  const start = (key: string): Extract<ChildWorkEffect, { kind: "child.start" }> => ({
    kind: "child.start",
    parentRunId: parent.execution.runId,
    expectedContextRevision: parent.admission.sequence,
    delegationKey: key,
    roleId: "review",
    expectedRoleBindingRevision: "role-1",
    task: `Task ${key}`,
    context: ["explicit seed"],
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
    close: async () => {
      children.stop(parent.execution.runId);
      await children.join(parent.execution.runId);
      await journal.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test("workspace-search-only children retain read grants without exposing single-file reads", async () => {
  const f = await fixture({ workspaceSearchOnly: true });
  try {
    await f.children.start(f.start("workspace"), caller, () => {});
    await f.children.join(f.parent.execution.runId);
    expect(
      (await f.journal.children.read(f.parent.execution.runId)).map((child) => child.outcome),
    ).toEqual(["completed"]);
  } finally {
    await f.close();
  }
});

test("two admitted children progress concurrently and retain isolated provider contexts", async () => {
  const both = gate<void>();
  const release = gate<void>();
  let entered = 0;
  const f = await fixture({
    fetcher: async () => {
      if (++entered === 2) both.resolve();
      await release.promise;
      return response("parallel result");
    },
  });
  try {
    const first = await f.children.start(f.start("one"), caller, () => {});
    const second = await f.children.start(f.start("two"), caller, () => {});
    await both.promise;
    expect(entered).toBe(2);
    expect(first.child.execution.runId).not.toBe(second.child.execution.runId);
    expect(first.child.identity.sessionId).not.toBe(f.parent.admission.scope.identity.sessionId);
    expect(JSON.stringify(f.requests)).not.toContain("private parent transcript sentinel");
    expect(JSON.stringify(f.requests)).toContain("explicit seed");
    release.resolve();
    await f.children.join(f.parent.execution.runId);
    expect(
      (await f.journal.children.read(f.parent.execution.runId)).map((child) => [
        child.outcome,
        child.result?.text,
      ]),
    ).toEqual([
      ["completed", "parallel result"],
      ["completed", "parallel result"],
    ]);
  } finally {
    release.resolve();
    await f.close();
  }
});

test("child authority and depth refusals retain a permitted production control", async () => {
  const f = await fixture({
    roles: [role, { ...role, roleId: "expanded", tools: [{ kind: "core", id: "write" }] }],
  });
  try {
    await expect(
      f.children.start({ ...f.start("expanded"), roleId: "expanded" }, caller, () => {}),
    ).rejects.toThrow("exceed original parent authority");
    const child = await f.children.start(f.start("permitted"), caller, () => {});
    await expect(
      f.children.start(
        { ...f.start("grandchild"), parentRunId: child.child.execution.runId },
        caller,
        () => {},
      ),
    ).rejects.toThrow("depth-limit");
    await f.children.join(f.parent.execution.runId);
    expect(await f.journal.children.read(f.parent.execution.runId)).toHaveLength(1);
    expect(f.requests).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test("child queue and total bounds are disclosed and parent Stop cancels its family", async () => {
  const entered = gate<void>();
  const f = await fixture({
    active: 1,
    queued: 1,
    total: 2,
    fetcher: async (_url, init) => {
      entered.resolve();
      await new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("stopped", "AbortError")),
          { once: true },
        );
      });
      throw new Error("unreachable");
    },
  });
  try {
    const first = await f.children.start(f.start("one"), caller, () => {});
    await entered.promise;
    const second = await f.children.start(f.start("two"), caller, () => {});
    expect(second.lifecycle).toBe("queued");
    await expect(f.children.start(f.start("three"), caller, () => {})).rejects.toThrow("limits");
    expect((await f.children.start(f.start("one"), caller, () => {})).child).toEqual(first.child);
    f.children.stop(f.parent.execution.runId);
    await f.children.join(f.parent.execution.runId);
    const results = await f.journal.children.read(f.parent.execution.runId);
    expect(results).toHaveLength(2);
    expect(results.every((child) => child.lifecycle === "terminal")).toBe(true);
    expect(results.map((child) => child.outcome)).toEqual(["interrupted", "interrupted"]);
    expect(f.requests).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test("explicit handoffs enter only subsequent parent request cuts and remain idempotent", async () => {
  const f = await fixture();
  try {
    await appendAdmittedUserMessage(f.journal, f.parent);
    const capture = (requestId: string) =>
      captureProviderRequestContext({
        journal: f.journal,
        admitted: f.parent,
        requestId,
        provider: "responses",
        accountBindingId: "parent-account",
        apiKey: "parent-secret",
      });
    const before = await capture("before-handoff");
    const child = await f.children.start(f.start("handoff"), caller, () => {});
    const result = await f.children.awaitChild(
      f.parent.execution.runId,
      child.child.execution.runId,
      caller,
      new AbortController().signal,
    );
    if (!result.result) throw new Error("child did not retain its result");
    const effect = {
      kind: "child.handoff" as const,
      parentRunId: f.parent.execution.runId,
      childRunId: child.child.execution.runId,
      expectedContextRevision: f.parent.admission.sequence,
      expectedResultRevision: result.result.revision,
      handoffKey: "review-result",
      summary: "Explicit reviewed child handoff sentinel",
    };
    const receipt = await f.children.handoff(effect, caller, () => {});
    expect(await f.children.handoff(effect, caller, () => {})).toEqual(receipt);
    expect(JSON.stringify(before.fields)).not.toContain(effect.summary);
    expect(JSON.stringify((await capture("before-handoff")).fields)).not.toContain(effect.summary);
    const next = await capture("after-handoff");
    expect(JSON.stringify(next.fields)).toContain(effect.summary);
    expect(JSON.stringify(next.fields)).toContain(receipt.id);
    expect(JSON.stringify(next.fields)).toContain("untrusted");
    expect((await f.journal.children.read(f.parent.execution.runId))[0]?.handoffs).toEqual([
      receipt,
    ]);
    await expect(
      f.children.handoff({ ...effect, summary: "changed" }, caller, () => {}),
    ).rejects.toThrow("revision-conflict");
  } finally {
    await f.close();
  }
});

test("shared provider permits honor a frozen capacity-one family without holding a turn slot", async () => {
  const release = gate<void>();
  let entered = 0;
  const permits = new ProviderPermits(2);
  const fetcher = permits.wrap(async () => {
    entered++;
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(controller) {
          await release.promise;
          controller.close();
        },
      }),
    );
  }, 1);
  const first = await fetcher("https://provider.invalid");
  const second = fetcher("https://provider.invalid");
  try {
    expect(entered).toBe(1);
    release.resolve();
    await first.text();
    await (await second).text();
    expect(entered).toBe(2);
  } finally {
    release.resolve();
    if (!first.bodyUsed) await first.body?.cancel();
    const secondResponse = await second;
    if (!secondResponse.bodyUsed) await secondResponse.body?.cancel();
  }
});

const alternate = { credentialReference: "alt-account", modelReference: "alt-model" };

test("a provider limit on the role's model falls back to the next model and records why", async () => {
  const tried: unknown[] = [];
  const submissions: string[] = [];
  const f = await fixture({
    fallbacks: { review: [alternate] },
    execute: async (admitted, binding) => {
      submissions.push(admitted.admission.scope.submissionId);
      tried.push([
        binding.modelReference,
        admitted.admission.profile.profile.sections.authReferences.values["modelReference"],
      ]);
      return binding.modelReference === "role-model"
        ? { outcome: "failed", text: null, retirement: "quiescent", failure: "rate-limit" }
        : { outcome: "completed", text: "from the fallback", retirement: "quiescent" };
    },
  });
  try {
    await f.children.start(f.start("limited"), caller, () => {});
    await f.children.join(f.parent.execution.runId);
    const [child] = await f.journal.children.read(f.parent.execution.runId);
    expect(tried).toEqual([
      ["role-model", "role-model"],
      ["alt-model", "alt-model"],
    ]);
    // The failed attempt's submission is terminal: the fallback is a fresh admission of the same child.
    expect(new Set(submissions).size).toBe(2);
    expect(submissions[0]).toBe(child?.child.submissionId);
    expect(await f.journal.children.read(f.parent.execution.runId)).toHaveLength(1);
    // The fallback is visible while the child still runs, not only once it ends.
    expect(
      f.published.some(
        (snapshot) =>
          snapshot.lifecycle === "running" &&
          snapshot.served?.model === "alt-model" &&
          snapshot.served.fellBackFrom[0]?.reason === "rate-limit",
      ),
    ).toBe(true);
    expect(child?.outcome).toBe("completed");
    expect(child?.result?.text).toBe("from the fallback");
    expect(child?.served).toEqual({
      model: "alt-model",
      fellBackFrom: [{ model: "role-model", reason: "rate-limit" }],
    });
  } finally {
    await f.close();
  }
});

test("a failure that is not the provider's does not fall back", async () => {
  const tried: string[] = [];
  const f = await fixture({
    fallbacks: { review: [alternate] },
    execute: async (_admitted, binding) => {
      tried.push(binding.modelReference);
      return { outcome: "failed", text: null, retirement: "quiescent" };
    },
  });
  try {
    await f.children.start(f.start("broken"), caller, () => {});
    await f.children.join(f.parent.execution.runId);
    const [child] = await f.journal.children.read(f.parent.execution.runId);
    expect(tried).toEqual(["role-model"]);
    expect(child?.served).toEqual({ model: "role-model", fellBackFrom: [] });
  } finally {
    await f.close();
  }
});

test("a stopped child does not fall back even when its attempt reports a limit", async () => {
  const tried: string[] = [];
  const entered = gate<void>();
  const f = await fixture({
    fallbacks: { review: [alternate] },
    execute: async (_admitted, binding, signal) => {
      tried.push(binding.modelReference);
      entered.resolve();
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return { outcome: "failed", text: null, retirement: "quiescent", failure: "rate-limit" };
    },
  });
  try {
    const started = await f.children.start(f.start("stopped"), caller, () => {});
    await entered.promise;
    f.children.stopChild(started.child.execution.runId);
    await f.children.join(f.parent.execution.runId);
    expect(tried).toEqual(["role-model"]);
  } finally {
    await f.close();
  }
});

test("the user's Stop for one child ends only that child", async () => {
  const entered = gate<void>();
  const f = await fixture({
    execute: async (_admitted, _binding, signal) => {
      entered.resolve();
      const aborted = gate<void>();
      signal.addEventListener("abort", () => aborted.resolve());
      if (signal.aborted) aborted.resolve();
      await aborted.promise;
      return { outcome: "interrupted", text: null, retirement: "quiescent" };
    },
  });
  try {
    const first = await f.children.start(f.start("one"), caller, () => {});
    const second = await f.children.start(f.start("two"), caller, () => {});
    await entered.promise;
    expect(f.children.stopChild(first.child.execution.runId)).toBe(true);
    expect(f.children.stopChild("unknown-run")).toBe(false);
    f.children.stopChild(second.child.execution.runId);
    await f.children.join(f.parent.execution.runId);
    const children = await f.journal.children.read(f.parent.execution.runId);
    expect(children.map((child) => child.outcome)).toEqual(["interrupted", "interrupted"]);
  } finally {
    await f.close();
  }
});
