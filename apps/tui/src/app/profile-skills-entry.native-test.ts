import assert from "node:assert/strict";
import test from "node:test";
import type { UIActionContext } from "sytui";
import { createElement } from "react";
import {
  baseCommandId,
  dispatchRefused,
  liveCommandId,
  mountNode,
} from "../../../../tests/helpers/action-spy.ts";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

void test(
  "workspace profile Skills controls mutate only the visible current editor draft",
  { timeout: 180_000 },
  async (context) => {
    const schemas: SectionSchemas = {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    };
    const profiles = new Map<string, ProfileEntry>([
      [
        "child",
        {
          status: "available",
          definition: {
            id: "child",
            displayName: "Child",
            revision: "child-1",
            sections: {
              instructions: { local: { text: "Keep instructions" } },
            },
          },
        },
      ],
      [
        "parent",
        {
          status: "available",
          definition: {
            id: "parent",
            displayName: "Parent",
            revision: "parent-1",
            sections: {
              skills: { local: { selectedSkillIds: ["alpha"] } },
            },
          },
        },
      ],
    ]);
    const catalog = new ProfileDraftCatalog({
      profiles,
      schemas,
      builtin: {
        revision: "builtin-1",
        sections: {
          authReferences: {},
          appearance: { theme: "light" },
          permissionRequests: {},
          pluginConfiguration: {},
        },
      },
      bindings: { credential: new Set<string>(), model: new Set<string>() },
    });
    const peer = createProfileEditorPeer(catalog, "workspace-skills");
    const setSkillsSelection = peer.setSkillsSelection?.bind(peer);
    if (!setSkillsSelection) throw new Error("Skills selection unavailable");
    let selectSkills = setSkillsSelection;
    const setSkillsFollowSource = peer.setSkillsFollowSource?.bind(peer);
    if (!setSkillsFollowSource) throw new Error("Skills follow unavailable");
    let followSkills = setSkillsFollowSource;
    peer.setSkillsFollowSource = (profileId, sourceProfileId) =>
      followSkills(profileId, sourceProfileId);
    let selectionWritten = Promise.resolve();
    peer.setSkillsSelection = (profileId, ids) => {
      const result = selectSkills(profileId, ids);
      selectionWritten = Promise.resolve(result);
      return result;
    };
    const frame = new TextEncoder().encode(
      JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: {
          runtimeId: "runtime-skills",
          historyId: "history-skills",
          sessionId: "session-skills",
        },
        cursor: "0",
        state: {
          submissions: [],
          completedStreams: [],
          waitingApprovals: [],
          runtime: "quiescent",
        },
        recent: [],
      }) + "\n",
    );
    const replay = replayEventProjection(frame, []);
    if (replay.status !== "applied") throw new Error("workspace snapshot unavailable");
    const snapshot = {
      connection: "connected" as const,
      profile: { id: "child", label: "Child" },
      projection: replay.projection,
      transcript: [],
    };
    const workspace = createClientWorkspace({
      initialSnapshotFrame: frame,
      initialSnapshot: snapshot,
      profilePeer: peer,
      requestResync: (reason) => {
        throw new Error(reason);
      },
      sendFrame: async () => {
        throw new Error("Skills controls must not submit a message");
      },
    });
    let trustedInput: UIActionContext | undefined;
    let pendingAction = Promise.resolve();
    let heldMutation: Promise<unknown> = Promise.resolve();
    let releaseHeld: (() => void) | undefined;
    let restoreHeld: (() => void) | undefined;
    let actionEntered: (() => void) | undefined;
    let observeHeldClick: (() => Promise<void>) | undefined;
    const { renderer, registry } = mountNode(
      createElement(workspace.Frame),
      {
        viewport: { columns: 120, rows: 100 },
        actions: workspace.actions,
        keymap: workspace.keymap,
      },
      (commandId, action) => (input) => {
        trustedInput = input;
        pendingAction = Promise.resolve(action(input));
        if (baseCommandId(commandId) === "profile.skills.follow") actionEntered?.();
        return pendingAction;
      },
    );
    // The handler a mounted control owns right now, kept to be redelivered after it is gone.
    const grab = (baseId: string) => {
      const handler = registry.getHandler(liveCommandId(registry, baseId));
      if (!handler) throw new Error(`no mounted handler for ${baseId}`);
      return handler;
    };
    async function joinHeldWork(): Promise<void> {
      const results = await Promise.allSettled([heldMutation, pendingAction, observeHeldClick?.()]);
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
      }
    }
    context.after(async () => {
      releaseHeld?.();
      restoreHeld?.();
      try {
        await joinHeldWork();
      } finally {
        renderer.dispose();
        workspace.dispose();
      }
    });
    async function idle() {
      await renderer.user.idle();
    }
    // Settings hides the top bar, so Session and Search go through the Ctrl+P palette.
    const journey = createNativeJourney(renderer, async () => {
      await pendingAction;
      await idle();
    });
    let lastClickResult: unknown;
    async function click(name: string) {
      pendingAction = Promise.resolve();
      const result = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
      lastClickResult = result;
      const evidence = Buffer.from(
        JSON.stringify(result, (_key, entry: unknown) =>
          typeof entry === "bigint" ? entry.toString() : entry,
        ),
      )
        .subarray(0, 16_000)
        .toString("utf8");
      assert.ok(result.ok, evidence);
      const commands: Record<string, string> = {
        Profiles: "workspace.profiles",
        "Follow Skills source": "profile.skills.follow",
        "Detach Skills source": "profile.skills.detach",
        "Close editor": "profile.close.request",
        "Discard ALL profile changes and close": "profile.close.discard",
      };
      if (commands[name]) {
        assert.equal(baseCommandId(result.value.command?.commandId), commands[name], evidence);
        assert.equal(result.value.pointer?.activated, true, evidence);
      }
      await pendingAction;
      await idle();
    }
    async function fill(name: string, value: string) {
      const target = renderer.screen.getByRole("textbox", { name });
      const focusResult = await renderer.user.clickTarget(target);
      if (!focusResult.ok) {
        const geometry = renderer.native.applied.geometry ?? renderer.native.geometry;
        const evidence = JSON.stringify(
          {
            focusResult,
            target: {
              nodeId: target.nodeId,
              role: target.role,
              name: target.name,
              state: target.node?.state,
              bounds: target.node?.bounds,
            },
            viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
            acknowledgement: renderer.native.acknowledgement,
            placement: renderer.output.rendered.layout.placements.find(
              ({ id }) => id === target.nodeId,
            ),
            nativePlacement: geometry?.placements.find(({ node }) => node === target.nodeId),
          },
          (_key, entry: unknown) =>
            entry instanceof Error
              ? { name: entry.name, message: entry.message }
              : typeof entry === "bigint"
                ? entry.toString()
                : entry,
        );
        assert.ok(focusResult.ok, Buffer.from(evidence).subarray(0, 16_000).toString("utf8"));
      }
      assert.ok((await renderer.user.fill(value)).ok);
      await idle();
    }
    const draft = () => peer.resolveDraft("child");
    const sourceKind = () => peer.getSkillsSourceKind?.("child");
    await idle();
    assert.equal(renderer.native.acknowledgement.accepted, true);
    await click("Profiles");
    await click("Tools & MCP");
    await fill("Skills follow source ID", "parent");
    await click("Follow Skills source");
    assert.equal(sourceKind(), "follow");
    assert.deepEqual(draft().sections.skills.values["selectedSkillIds"], ["alpha"]);
    assert.equal(catalog.hasUnsavedChanges("workspace-skills", "child"), true);
    assert.equal(draft().sections.instructions.values["text"], "Keep instructions");

    await fill("Profile selected Skill IDs (JSON array)", '["beta"]');
    await selectionWritten;
    assert.deepEqual(draft().sections.skills.values["selectedSkillIds"], ["beta"]);
    await click("Clear local Skills selection");
    assert.deepEqual(draft().sections.skills.values["selectedSkillIds"], ["alpha"]);
    await click("Freeze followed Skills");
    assert.equal(sourceKind(), "snapshot");
    await click("Detach Skills source");
    assert.equal(sourceKind(), "none");

    if (!trustedInput) throw new Error("native input context unavailable");
    const followInput = {
      ...trustedInput,
      commandId: liveCommandId(registry, "profile.skills.follow"),
    };
    await fill("Skills follow source ID", "parent");
    const stale = grab("profile.skills.follow");
    await dispatchRefused(() => stale({ ...followInput, inputRoute: "programmatic" }), sourceKind);
    await dispatchRefused(
      () => stale({ ...followInput, commandId: liveCommandId(registry, "profile.skills.detach") }),
      sourceKind,
    );
    assert.equal(sourceKind(), "none", "missing or wrong command context cannot mutate");
    await journey.showSession();
    await dispatchRefused(() => stale(followInput), sourceKind);
    assert.equal(sourceKind(), "none", "hidden editor cannot mutate");
    await click("Profiles");
    await click("Tools & MCP");
    await dispatchRefused(() => stale(followInput), sourceKind);
    assert.equal(sourceKind(), "none", "old visibility lifetime cannot mutate after reopening");
    await fill("Skills follow source ID", "parent");
    await click("Follow Skills source");
    assert.equal(sourceKind(), "follow", "current native input remains permitted");

    await click("Detach Skills source");
    await fill("Skills follow source ID", "parent");
    const beforeOverlay = grab("profile.skills.follow");
    await journey.openSearch();
    assert.ok(renderer.screen.getByRole("dialog", { name: "Global search" }));
    await dispatchRefused(() => beforeOverlay(followInput), sourceKind);
    assert.equal(sourceKind(), "none", "overlay hides the editor");
    await click("Close search");
    assert.ok(!renderer.screen.queryByRole("dialog", { name: "Global search" }));
    await dispatchRefused(() => beforeOverlay(followInput), sourceKind);
    assert.equal(sourceKind(), "none", "closing an overlay cannot revive its cached handler");
    await click("Follow Skills source");
    assert.equal(sourceKind(), "follow", "fresh native handler works after overlay closure");
    await click("Detach Skills source");
    await fill("Skills follow source ID", "parent");
    const beforeClose = grab("profile.skills.follow");
    await click("Close editor");
    await click("Discard ALL profile changes and close");
    await renderer.screen.waitFor(
      () => {
        const sessionInput = renderer.screen.getByRole("textbox", { name: "Message input" });
        assert.equal(
          renderer.screen.queryByRole("textbox", { name: "Skills follow source ID" }),
          null,
          "completed Close must remove the prior editor",
        );
        return sessionInput;
      },
      { attempts: 20 },
    );
    await dispatchRefused(() => beforeClose(followInput), sourceKind);
    assert.equal(sourceKind(), "none", "closed editor cannot mutate");
    await click("Profiles");
    await click("Tools & MCP");
    await renderer.screen.waitFor(
      () => {
        const input = renderer.screen.getByRole("textbox", { name: "Skills follow source ID" });
        assert.equal(input.node?.state.disabled, false, "reopened Skills must be editable");
        assert.ok(
          input.node?.bounds && input.node.bounds.width > 0 && input.node.bounds.height > 0,
          "reopened Skills must have visible native bounds",
        );
        return input;
      },
      { attempts: 20 },
    );
    await fill("Skills follow source ID", "parent");
    await dispatchRefused(() => beforeClose(followInput), sourceKind);
    assert.equal(
      sourceKind(),
      "none",
      "callback from disposed editor cannot mutate its replacement",
    );
    await fill("Skills follow source ID", "parent");
    await click("Follow Skills source");
    assert.equal(sourceKind(), "follow");

    await click("Detach Skills source");
    await fill("Skills follow source ID", "parent");
    // Hold a real selection update while Follow waits, without hiding Profiles.
    const select = selectSkills;
    let enterSelection!: () => void;
    let releaseSelection!: () => void;
    const selectionEntered = new Promise<void>((resolve) => {
      enterSelection = resolve;
    });
    const selectionRelease = new Promise<void>((resolve) => {
      releaseSelection = resolve;
    });
    releaseHeld = releaseSelection;
    restoreHeld = () => {
      selectSkills = select;
    };
    selectSkills = (profileId, ids) => {
      const mutation = (async () => {
        await select(profileId, ids);
        enterSelection();
        await selectionRelease;
      })();
      heldMutation = mutation;
      return mutation;
    };
    await fill("Profile selected Skill IDs (JSON array)", '["held"]');
    await selectionEntered;
    const waitingEntered = new Promise<void>((resolve) => {
      actionEntered = resolve;
    });
    const waitingClick = renderer.user
      .clickTarget(renderer.screen.getByRole("button", { name: "Follow Skills source" }))
      .then(
        (result) => ({ result }),
        (cause: unknown) => ({ cause }),
      );
    observeHeldClick = async () => {
      const outcome = await waitingClick;
      if ("cause" in outcome) throw outcome.cause;
      assert.ok(outcome.result.ok);
      assert.equal(baseCommandId(outcome.result.value.command?.commandId), "profile.skills.follow");
      assert.equal(outcome.result.value.pointer?.activated, true);
    };
    try {
      await Promise.race([
        waitingEntered,
        waitingClick.then((outcome) => {
          if ("cause" in outcome) throw outcome.cause;
          assert.ok(outcome.result.ok);
          throw new Error("Follow click completed without entering the held action");
        }),
      ]);
      workspace.updateSnapshot(
        { ...snapshot, profile: { id: "parent", label: "Parent" } },
        frame,
        undefined,
        undefined,
      );
    } finally {
      actionEntered = undefined;
      releaseSelection();
      selectSkills = select;
      await joinHeldWork();
    }
    await idle();
    assert.equal(sourceKind(), "none", "entered Follow cannot issue after a context transition");
    assert.deepEqual(draft().sections.skills.values["selectedSkillIds"], ["held"]);
    selectSkills = select;
    workspace.updateSnapshot(snapshot, frame, undefined, undefined);
    await idle();
    const currentSource = renderer.screen.getByRole("textbox", { name: "Skills follow source ID" });
    const currentSourceEvidence = {
      value: currentSource.node?.value,
      state: currentSource.node?.state,
      bounds: currentSource.node?.bounds,
    };
    await click("Follow Skills source");
    assert.equal(
      sourceKind(),
      "follow",
      Buffer.from(
        JSON.stringify(
          {
            message: "current context still permits Follow",
            source: currentSourceEvidence,
            lastClickResult,
          },
          (_key, entry: unknown) => (typeof entry === "bigint" ? entry.toString() : entry),
        ),
      )
        .subarray(0, 16_000)
        .toString("utf8"),
    );

    // An issued mutation may finish, but its old-context result cannot replace the editor view.
    await click("Detach Skills source");
    await click("General");
    await fill("Profile name", "Context transition draft");
    await click("Tools & MCP");
    const follow = followSkills;
    let enterFollow!: () => void;
    let releaseFollow!: () => void;
    const followEntered = new Promise<void>((resolve) => {
      enterFollow = resolve;
    });
    const followRelease = new Promise<void>((resolve) => {
      releaseFollow = resolve;
    });
    releaseHeld = releaseFollow;
    restoreHeld = () => {
      followSkills = follow;
    };
    followSkills = (profileId, sourceProfileId) => {
      const mutation = (async () => {
        const result = await follow(profileId, sourceProfileId);
        enterFollow();
        await followRelease;
        return result;
      })();
      heldMutation = mutation;
      return mutation;
    };
    await fill("Skills follow source ID", "parent");
    const lateClick = renderer.user
      .clickTarget(renderer.screen.getByRole("button", { name: "Follow Skills source" }))
      .then(
        (result) => ({ result }),
        (cause: unknown) => ({ cause }),
      );
    observeHeldClick = async () => {
      const outcome = await lateClick;
      if ("cause" in outcome) throw outcome.cause;
      assert.ok(outcome.result.ok);
      assert.equal(baseCommandId(outcome.result.value.command?.commandId), "profile.skills.follow");
      assert.equal(outcome.result.value.pointer?.activated, true);
    };
    try {
      await Promise.race([
        followEntered,
        lateClick.then((outcome) => {
          if ("cause" in outcome) throw outcome.cause;
          assert.ok(outcome.result.ok);
          throw new Error("Follow click completed without entering the held mutation");
        }),
      ]);
      workspace.updateSnapshot(
        { ...snapshot, profile: { id: "parent", label: "Parent" } },
        frame,
        undefined,
        undefined,
      );
    } finally {
      releaseFollow();
      followSkills = follow;
      await joinHeldWork();
    }
    await idle();
    assert.doesNotMatch(
      renderer.screen.captureText(),
      /Skills draft updated/,
      "old-context completion must not publish its editor status",
    );
    assert.equal(peer.getDraftName?.("child"), "Context transition draft");
    followSkills = follow;
    workspace.updateSnapshot(snapshot, frame, undefined, undefined);
    await idle();
    await click("Detach Skills source");
    await fill("Skills follow source ID", "parent");
    const wrongProfile = grab("profile.skills.follow");
    workspace.updateSnapshot(
      { ...snapshot, profile: { id: "parent", label: "Parent" } },
      frame,
      undefined,
      undefined,
    );
    await dispatchRefused(() => wrongProfile(followInput), sourceKind);
    assert.equal(sourceKind(), "none", "changed runtime profile cannot reuse old input");
    workspace.updateSnapshot(snapshot, frame, undefined, undefined);
    await Promise.resolve(workspace.actions["workspace.profiles"]?.());
    await idle();
    await dispatchRefused(() => wrongProfile(followInput), sourceKind);
    assert.equal(
      sourceKind(),
      "none",
      "returning to the old identity cannot revive an old handler",
    );
    // Opening Profiles lands on the Profiles section; Skills live under Tools & MCP.
    await click("Tools & MCP");
    await click("Follow Skills source");
    assert.equal(sourceKind(), "follow");
    const detach = grab("profile.skills.detach");
    workspace.dispose();
    await dispatchRefused(
      () => detach({ ...followInput, commandId: liveCommandId(registry, "profile.skills.detach") }),
      sourceKind,
    );
    assert.equal(sourceKind(), "follow", "disposed workspace cannot mutate");
  },
);
