import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as eventHandoff } from "node:timers/promises";
import { testRender } from "@sytui/testing";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { assessContextCapacity } from "../../../../packages/runtime/src/context/capacity.ts";
import type { ContextReadback } from "../../../../packages/runtime/src/context/compaction.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import { createClientWorkspace } from "../app/client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";

await prepareFullPresentation();
await prepareMinimalPresentation();

function fixture(
  mode: "full" | "minimal",
  trigger: "warning" | "estimated-overflow" | "known-overflow" = "warning",
) {
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const frame = new TextEncoder().encode(
    JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity,
      cursor: "0",
      state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "active" },
      recent: [],
    }) + "\n",
  );
  const projected = replayEventProjection(frame, []);
  assert.equal(projected.status, "applied");
  if (projected.status !== "applied") throw new Error("invalid fixture");
  const capacity = assessContextCapacity({
    observation: {
      status: trigger === "known-overflow" ? "known" : "estimated",
      tokens: trigger === "warning" ? 90 : 110,
      source: "fixture",
    },
    limits: { contextWindow: 100, maxInputTokens: null, maxOutputTokens: null, source: "fixture" },
    outputReserve: 0,
    warningThreshold: 90,
  });
  let state: ContextReadback = {
    profileId: "work",
    runId: "run",
    requestId: "request",
    model: "coding-model",
    capacity,
    state: "awaiting-consent",
    reason: "Capacity threshold reached",
    offer: {
      capacity,
      retainedRecordIds: ["latest-user"],
      removedRecordIds: ["older-message"],
      originals: [],
      disclosure: "Originals retain normal expiry.",
      plan: {
        id: "plan",
        requestId: "request",
        sourceSequence: "1",
        scope: { identity, clientId: "client", submissionId: "submission", profileId: "work" },
        parentId: null,
        providerId: "provider",
        accountBindingId: "account",
        model: "coding-model",
        configRevision: "revision",
        promptDigest: "digest",
        method: "summary",
        boundary: "next-request",
        sourceSequences: ["1"],
        retainedSequences: ["2"],
        originalReferences: [],
      },
    },
  };
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "work",
        {
          status: "available",
          definition: { id: "work", displayName: "Work", revision: "1", sections: {} },
        },
      ],
    ]),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: {
        kind: "object",
        fields: { theme: { kind: "string", required: true }, contextUsage: { kind: "string" } },
      },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  const choices: string[] = [];
  const peer = createProfileEditorPeer(catalog, "context-ui");
  const workspace = createClientWorkspace({
    initialSnapshot: {
      connection: "connected",
      profile: { id: "work", label: "Work" },
      projection: projected.projection,
      transcript: [],
    },
    initialSnapshotFrame: frame,
    presentationMode: mode,
    profilePeer: {
      ...peer,
      getContextState: async () => state,
      decideContextConsent: async (_target, choice) => {
        choices.push(choice);
        state = { ...state, state: "declined", offer: null };
      },
    },
    requestResync: (reason) => {
      throw new Error(reason);
    },
    sendFrame: async () => undefined,
  });
  const renderer = testRender(workspace.source, {
    viewport: { columns: 40, rows: 24 },
    actions: workspace.actions,
  });
  async function idle() {
    await eventHandoff();
    const receipt = await renderer.user.idle();
    assert.equal(receipt.ok, true, JSON.stringify(receipt));
  }
  async function click(name: string) {
    const receipt = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
    assert.equal(receipt.ok, true, receipt.ok ? "" : JSON.stringify(receipt));
    await idle();
  }
  return { workspace, renderer, choices, idle, click };
}

for (const mode of ["full", "minimal"] as const) {
  for (const choice of ["Once", "Decline", "Settings"] as const) {
    void test(`Context ${mode} ${choice} is reachable at 40x24`, async () => {
      const f = fixture(mode);
      try {
        await f.idle();
        assert.ok(
          f.renderer.screen.queryByRole("dialog", { name: "Context compaction" }),
          f.renderer.screen.captureText(),
        );
        await f.click(choice);
        assert.deepEqual(f.choices, [choice.toLowerCase()]);
        if (choice === "Settings") assert.match(f.renderer.screen.captureText(), /Context/u);
      } finally {
        f.renderer.dispose();
        f.workspace.source.dispose();
      }
    });
  }
  void test(`Context ${mode} estimated overflow permits Send unchanged`, async () => {
    const f = fixture(mode, "estimated-overflow");
    try {
      await f.idle();
      await f.click("Send unchanged");
      assert.deepEqual(f.choices, ["send-unchanged"]);
    } finally {
      f.renderer.dispose();
      f.workspace.source.dispose();
    }
  });
  void test(`Context ${mode} known overflow blocks unchanged send`, async () => {
    const f = fixture(mode, "known-overflow");
    try {
      await f.idle();
      assert.equal(f.renderer.screen.queryByRole("button", { name: "Send unchanged" }), null);
      assert.match(f.renderer.screen.captureText(), /known|Blocked/u);
      await f.click("Decline");
    } finally {
      f.renderer.dispose();
      f.workspace.source.dispose();
    }
  });
}
