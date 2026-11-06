import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as eventHandoff } from "node:timers/promises";
import type { UIActionHandler } from "@sytui/jsx";
import { createElement } from "react";
import type { UIActionContext } from "sytui";
import {
  dispatchRefused,
  mountedAction,
  renderNodeSpied,
} from "../../../../tests/helpers/action-spy.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { assessContextCapacity } from "../../../../packages/runtime/src/context/capacity.ts";
import type { ContextReadback } from "../../../../packages/runtime/src/context/compaction.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import { createClientWorkspace } from "../app/client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
import type { ContributionDescriptor } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";

// Native emission excludes JavaScript fixtures; load the source fixture from the checkout.
const { components } = (await import(
  new URL(`file://${process.cwd()}/tests/fixtures/plugins/layout.mjs`).href
)) as { components: ContributionDescriptor[] };

await prepareFullPresentation();
await prepareMinimalPresentation();

function fixture(
  mode: "full" | "minimal",
  trigger: "warning" | "estimated-overflow" | "known-overflow" = "warning",
  options: {
    hidden?: boolean;
    cold?: boolean;
    lostResponse?: boolean;
    replacement?: boolean;
    pendingDecision?: boolean;
    columns?: number;
  } = {},
) {
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const frame = new TextEncoder().encode(
    JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity,
      cursor: "0",
      state: {
        submissions: [
          {
            clientId: "client",
            submissionId: "submission",
            disposition: "started",
            execution: {
              profileId: "work",
              runId: "run",
              generation: "generation",
              configRevision: "revision",
            },
            terminal: null,
          },
        ],
        completedStreams: [],
        waitingApprovals: [],
        runtime: "active",
      },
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
          definition: {
            id: "work",
            displayName: "Work",
            revision: "1",
            sections: { appearance: { local: { contextUsage: options.hidden ? "hide" : "show" } } },
          },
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
  const stops: unknown[][] = [];
  // The project's ES2022 type library does not expose Promise.withResolvers.
  let releaseDecision!: () => void;
  const decision = new Promise<void>((resolve) => {
    releaseDecision = resolve;
  });
  const peer = createProfileEditorPeer(catalog, "context-ui");
  let loaded = !options.cold;
  const delayed: UIActionContext[] = [];
  let holdOnce = false;
  const workspace = createClientWorkspace({
    initialSnapshot: {
      connection: "connected",
      profile: { id: "work", label: "Work" },
      projection: projected.projection,
      transcript: [],
    },
    initialSnapshotFrame: frame,
    presentationMode: mode,
    initialStopTarget: {
      identity,
      submissionId: "submission",
      status: "active",
      execution: {
        profileId: "work",
        runId: "run",
        generation: "generation",
        configRevision: "revision",
      },
    },
    approvalPeer: {
      decideApproval: async () => undefined,
      stopSession: async (...args) => {
        stops.push(args);
      },
    },
    ...(options.replacement
      ? {
          pluginClient: {
            subscribeContributions: async (_params, listener) => {
              listener({
                snapshot: {
                  identity,
                  cursor: { streamId: "layout-stream", sequence: "1" },
                  registryRevision: "registry",
                  configRevision: "revision",
                  deliveries: [],
                  records: components.map((descriptor) => ({
                    key: {
                      origin: "fixture",
                      packageId: "layout",
                      contributionId: descriptor.contributionId,
                      generation: "generation",
                    },
                    package: {
                      origin: "fixture",
                      id: "layout",
                      digest: "digest",
                      version: { major: 1, minor: 0, patch: 0 },
                    },
                    registrationId: descriptor.contributionId,
                    revision: "1",
                    state: "eligible",
                    descriptor,
                  })),
                  layout: [
                    {
                      slot: "main-replacement",
                      contents: [
                        {
                          origin: "fixture",
                          packageId: "layout",
                          contributionId: "main-replacement",
                        },
                      ],
                      collapsed: false,
                    },
                  ],
                },
                viewBindings: [],
              });
              return async () => {};
            },
            invokePluginCommand: async () => {
              throw new Error("No command expected");
            },
            pluginViewAction: async () => {
              throw new Error("No view action expected");
            },
          },
        }
      : {}),
    profilePeer: {
      ...peer,
      resolveDraft: (id) => {
        if (!loaded) throw new Error("profile not read");
        return peer.resolveDraft(id);
      },
      openDraft: (id) => {
        peer.openDraft(id);
        loaded = true;
      },
      getContextState: async () => state,
      decideContextConsent: async (_target, choice) => {
        choices.push(choice);
        if (options.pendingDecision) await decision;
        state = { ...state, state: "declined", offer: null };
        if (options.lostResponse) throw new Error("response lost after admission");
      },
    },
    requestResync: (reason) => {
      throw new Error(reason);
    },
    sendFrame: async () => undefined,
  });
  const retainedOnce: UIActionHandler[] = [];
  const { renderer, registry } = renderNodeSpied(
    createElement(workspace.Frame),
    {
      viewport: { columns: options.columns ?? 40, rows: 24 },
      actions: workspace.actions,
      keymap: workspace.keymap,
    },
    (commandId, handler) => {
      if (commandId !== "context.once") return handler;
      return async (input: UIActionContext) => {
        if (holdOnce) {
          delayed.push(input);
          retainedOnce.push(handler);
        } else if (options.pendingDecision) void handler(input);
        else await handler(input);
      };
    },
  );
  async function idle() {
    await eventHandoff();
    const receipt = await renderer.user.idle();
    assert.equal(receipt.ok, true, JSON.stringify(receipt));
  }
  async function click(name: string) {
    let target = renderer.screen.getByRole("button", { name });
    if (name === "Context inherit") {
      const region = renderer.screen.getByRole("region", { name: "Context settings viewport" });
      assert.ok(region.node?.bounds);
      const bounds = region.node.bounds;
      const visible = () =>
        target.node?.bounds &&
        target.node.bounds.row >= bounds.row &&
        target.node.bounds.row + target.node.bounds.height <= bounds.row + bounds.height;
      for (let step = 0; step < 24 && !visible(); step++) {
        assert.ok(
          (
            await renderer.user.pointer({
              column: region.node.bounds.column,
              row: region.node.bounds.row,
              action: "wheel",
              delta: 1,
            })
          ).ok,
        );
        await idle();
        target = renderer.screen.getByRole("button", { name });
      }
      assert.ok(visible(), renderer.screen.captureText());
    }
    const receipt = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
    assert.equal(receipt.ok, true, receipt.ok ? "" : JSON.stringify(receipt));
    if (name === "Context inherit" && receipt.ok)
      assert.equal(
        receipt.value.command?.commandId,
        "profile.settings.context.inherit",
        `${JSON.stringify(target.node?.bounds)}\n${renderer.screen.captureText()}`,
      );
    await idle();
  }
  function update(next: ContextReadback) {
    state = next;
    workspace.receiveNotification(
      new TextEncoder().encode(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "runtime.context.changed",
          params: {},
        }) + "\n",
      ),
    );
  }
  return {
    workspace,
    renderer,
    choices,
    stops,
    releaseDecision,
    idle,
    click,
    catalog,
    peer,
    delayed,
    retainedOnce,
    registry,
    holdOnce: () => {
      holdOnce = true;
    },
    update,
    state: () => state,
  };
}

for (const mode of ["full", "minimal"] as const) {
  for (const replacement of [false, true]) {
    void test(`Context ${mode} Stop remains reachable${replacement ? " over replacement" : ""}`, async () => {
      for (const pendingDecision of [false, true]) {
        const f = fixture(mode, "warning", { replacement, pendingDecision });
        try {
          await f.idle();
          assert.ok(f.renderer.screen.getByRole("dialog", { name: "Context compaction" }));
          if (pendingDecision) {
            await f.click("Once");
            assert.equal(
              f.renderer.screen.getByRole("button", { name: "Once" }).node?.state.disabled,
              true,
            );
            await f.click("Stop task");
          } else {
            assert.ok((await f.renderer.user.keyboard("Escape")).ok);
            await f.idle();
          }
          assert.equal(f.stops.length, 1);
          assert.deepEqual(f.stops[0], [
            { runtimeId: "runtime", historyId: "history", sessionId: "session" },
            "submission",
            {
              profileId: "work",
              runId: "run",
              generation: "generation",
              configRevision: "revision",
            },
          ]);
          assert.deepEqual(f.choices, pendingDecision ? ["once"] : []);
        } finally {
          f.releaseDecision();
          await f.idle();
          f.renderer.dispose();
          f.workspace.dispose();
        }
      }
    });
  }
  for (const choice of ["Once", "Decline", "Settings"] as const) {
    void test(`Context ${mode} ${choice} survives whole-terminal replacement`, async () => {
      const f = fixture(mode, "warning", { replacement: true });
      try {
        const pending = f.state();
        f.update({ ...pending, state: "declined", offer: null });
        await f.idle();
        assert.match(f.renderer.screen.captureText(), /main-replacement fixture content/u);
        assert.equal(f.renderer.screen.queryByRole("button", { name: "Profiles" }), null);
        assert.ok(f.renderer.screen.getByRole("button", { name: "SyPi · Restore default layout" }));
        f.update(pending);
        await f.idle();
        assert.ok(f.renderer.screen.getByRole("dialog", { name: "Context compaction" }));
        await f.click(choice);
        assert.deepEqual(f.choices, [choice.toLowerCase()]);
        if (choice === "Settings") assert.match(f.renderer.screen.captureText(), /Context/u);
        else
          assert.equal(
            f.renderer.screen.queryByRole("dialog", { name: "Context compaction" }),
            null,
          );
      } finally {
        f.renderer.dispose();
        f.workspace.dispose();
      }
    });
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
        f.workspace.dispose();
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
      f.workspace.dispose();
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
      f.workspace.dispose();
    }
  });
  void test(`Context ${mode} usage follows growing context and cold hidden preference`, async () => {
    const f = fixture(mode, "warning", { cold: true, columns: 100 });
    try {
      await f.idle();
      await f.click("Decline");
      assert.match(f.renderer.screen.captureText(), /context 90%/iu);
      const before = f.state();
      const capacity = {
        ...before.capacity,
        input: { ...before.capacity.input, tokens: 95 },
        ratio: 0.95,
      };
      f.update({ ...before, capacity });
      await f.idle();
      assert.match(f.renderer.screen.captureText(), /context 95%/iu);
    } finally {
      f.renderer.dispose();
      f.workspace.dispose();
    }
    const hidden = fixture(mode, "warning", { cold: true, hidden: true, columns: 100 });
    try {
      await hidden.idle();
      await hidden.click("Decline");
      assert.doesNotMatch(hidden.renderer.screen.captureText(), /context 90%|Context unknown/iu);
    } finally {
      hidden.renderer.dispose();
      hidden.workspace.dispose();
    }
  });
  void test(`Context ${mode} stale consent control cannot decide a replacement plan`, async () => {
    const f = fixture(mode);
    try {
      await f.idle();
      f.holdOnce();
      await f.click("Once");
      assert.equal(f.delayed.length, 1);
      const state = f.state();
      assert.ok(state.offer);
      f.update({
        ...state,
        offer: { ...state.offer, plan: { ...state.offer.plan, id: "replacement" } },
      });
      await f.idle();
      const retained = f.retainedOnce[0];
      const context = f.delayed[0];
      assert.ok(retained && context);
      await dispatchRefused(
        () => retained(context),
        () => f.choices,
      );
      assert.deepEqual(f.choices, []);
      await f.click("Decline");
      assert.deepEqual(f.choices, ["decline"]);
    } finally {
      f.renderer.dispose();
      f.workspace.dispose();
    }
  });
  void test(`Context ${mode} lost response reconciles without replaying consent`, async () => {
    const f = fixture(mode, "warning", { lostResponse: true });
    try {
      await f.idle();
      const retainedOnce = mountedAction(f.registry, "context.once");
      await f.click("Once");
      assert.deepEqual(f.choices, ["once"]);
      assert.equal(f.renderer.screen.queryByRole("dialog", { name: "Context compaction" }), null);
      await dispatchRefused(
        () => retainedOnce(),
        () => f.choices,
      );
      assert.deepEqual(f.choices, ["once"]);
    } finally {
      f.renderer.dispose();
      f.workspace.dispose();
    }
  });
  void test(`Context ${mode} profile edits save and inherit at 40x24`, async () => {
    const f = fixture(mode);
    try {
      await f.idle();
      await f.click("Settings");
      const input = f.renderer.screen.getByRole("textbox", {
        name: "Context warning threshold percent",
      });
      assert.ok((await f.renderer.user.clickTarget(input)).ok);
      assert.ok((await f.renderer.user.fill("75")).ok);
      await f.idle();
      await f.click("Apply warning threshold");
      assert.equal(f.peer.resolveDraft("work").sections.context.values["warningThreshold"], 75);
      assert.notEqual(
        f.catalog.resolve("saved-observer", "work").sections.context.values["warningThreshold"],
        75,
      );
      await f.click("Save ALL profile changes");
      assert.equal(
        f.catalog.resolve("saved-observer", "work").sections.context.values["warningThreshold"],
        75,
      );
      await f.click("Open profile editor");
      await f.click("Context inherit");
      assert.equal(
        f.peer.resolveDraft("work").sections.context.values["warningThreshold"],
        90,
        `${f.renderer.screen.captureText()}\n${JSON.stringify(f.catalog.getDraft("context-ui", "work"))}`,
      );
      await f.click("Save ALL profile changes");
      assert.equal(
        f.catalog.resolve("saved-observer", "work").sections.context.values["warningThreshold"],
        90,
      );
    } finally {
      f.renderer.dispose();
      f.workspace.dispose();
    }
  });
}
