import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "../../../../tests/helpers/sypi-test-render.ts";
import { UIActionRegistry } from "@sytui/jsx";
import { createRoot } from "@sytui/react";
import { createElement } from "react";
import type { UIActionContext } from "sytui";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { dispatchRefused } from "../../../../tests/helpers/action-spy.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import type { RuntimeClientSnapshot, RuntimeTranscriptEntry } from "../shell/shell.tsx";
import { createClientWorkspace, type WorkspaceShortcutOptions } from "./client-app.tsx";
import { parsePrivateNativeArguments } from "../main.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
await prepareFullPresentation();
await prepareMinimalPresentation();

const identity = {
  runtimeId: "search-runtime",
  historyId: "search-history",
  sessionId: "search-session",
};
const execution = {
  profileId: "work",
  runId: "work-run",
  generation: "1",
  configRevision: "work-revision",
};
const stop = {
  identity,
  execution,
  submissionId: "admitted-work",
  status: "active" as const,
};

function capture(profileId = "work") {
  const frame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity,
      cursor: "0",
      state: {
        submissions: [
          {
            clientId: "private-user",
            submissionId: stop.submissionId,
            disposition: "started",
            execution,
            terminal: null,
          },
        ],
        completedStreams: [],
        waitingApprovals: [],
        runtime: "active",
      },
      recent: [],
    })}\n`,
  );
  const result = replayEventProjection(frame, []);
  assert.equal(result.status, "applied");
  if (result.status !== "applied") throw new Error("invalid search workspace snapshot");
  const snapshot: RuntimeClientSnapshot = {
    connection: "connected",
    profile: {
      id: profileId,
      label: profileId === "work" ? "Work" : "Personal",
    },
    projection: result.projection,
    transcript: Array.from(
      { length: 8 },
      (_, index): RuntimeTranscriptEntry =>
        Object.freeze({
          id: `entry-${index}`,
          kind: "assistant",
          status: "completed",
          content: index === 0 ? "needle original assistant output" : `captured output ${index}`,
        }),
    ),
  };
  return { snapshot, frame };
}

function fixture(
  mode: "full" | "minimal" = "full",
  shortcuts: WorkspaceShortcutOptions = {},
  rows = 44,
) {
  const initial = capture();
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(
      ["work", "personal"].map((id) => [
        id,
        {
          status: "available" as const,
          definition: {
            id,
            displayName: id === "work" ? "Work" : "Personal",
            revision: "1",
            sections: {},
          },
        },
      ]),
    ),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: {
        kind: "object",
        fields: { theme: { kind: "string", required: true } },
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
  const profiles = [
    { id: "work", label: "Work", revision: "1" },
    { id: "personal", label: "Personal", revision: "1" },
  ];
  const selectedProfiles: string[] = [];
  const draftOperations: string[] = [];
  const stops: unknown[][] = [];
  const continuations: unknown[][] = [];
  const decisions: unknown[][] = [];
  const sent: Uint8Array[] = [];
  const workspace = createClientWorkspace({
    ...(shortcuts.searchKey === undefined ? {} : { searchKey: shortcuts.searchKey }),
    ...(shortcuts.stopContinueKey === undefined
      ? {}
      : { stopContinueKey: shortcuts.stopContinueKey }),
    presentationMode: mode,
    initialSnapshot: initial.snapshot,
    initialSnapshotFrame: initial.frame,
    initialStopTarget: stop,
    profilePeer: {
      ...createProfileEditorPeer(catalog, "search-consumer"),
      saveDraft: (id) => {
        draftOperations.push(`save:${id}`);
        return catalog.saveDraft("search-consumer", id);
      },
      discardDraft: (id) => {
        draftOperations.push(`discard:${id}`);
        return catalog.discardDraft("search-consumer", id);
      },
      deleteProfile: (id) => {
        draftOperations.push(`delete:${id}`);
        return catalog.deleteProfile(id);
      },
      listProfiles: () => profiles,
      selectProfile: async (id) => {
        selectedProfiles.push(id);
        const selected = capture(id);
        return {
          snapshotFrame: selected.frame,
          savedSidebar: {
            status: "unavailable",
            reason: "producer-unavailable",
          },
          runtime: selected.snapshot,
          profiles,
          providerLabel: "Synthetic provider",
          activeStop: stop,
        };
      },
    },
    requestResync: (reason) => {
      throw new Error(`unexpected search resync: ${reason}`);
    },
    sendFrame: async (frame) => {
      sent.push(frame.slice());
    },
    queuePeer: {
      stopAndContinue: async (...args) => {
        continuations.push(args);
      },
      mutateQueue: async () => {
        throw new Error("Unexpected search queue mutation");
      },
    },
    approvalPeer: {
      stopSession: async (...args) => {
        stops.push(args);
      },
      decideApproval: async (...args) => {
        decisions.push(args);
      },
    },
  });
  const registry = new UIActionRegistry();
  const root = createRoot({
    actions: workspace.actions,
    actionRegistry: registry,
  });
  root.render(createElement(workspace.Frame));
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(root, {
      viewport: { columns: 120, rows },
      actionRegistry: registry,
      keymap: workspace.keymap,
    });
  } catch (cause) {
    workspace.dispose();
    throw cause;
  }
  const click = async (role: "button" | "textbox" | "listitem", name: string) => {
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok,
      true,
    );
    await renderer.user.idle();
  };
  const journey = createNativeJourney(renderer);
  const query = async (value: string) => {
    await click("textbox", "Scoped search");
    assert.equal((await renderer.user.text(value)).ok, true);
    await renderer.user.idle();
  };
  const retainResult = () => {
    const target = renderer.output.interaction.commandTargets.find((entry) =>
      entry.semanticCommandId.startsWith("global-search.result."),
    );
    assert.ok(target);
    const action = registry.getHandler(target.semanticCommandId);
    assert.ok(action);
    const input: UIActionContext = {
      commandId: target.semanticCommandId,
      actionId: String(target.actionId),
      nodeId: String(target.nodeId),
      inputRoute: "pointer",
      gesture: "activate",
      button: "primary",
    };
    return () =>
      dispatchRefused(
        () => action(input),
        () => [
          selectedProfiles.length,
          draftOperations.length,
          stops.length,
          continuations.length,
          decisions.length,
          sent.length,
        ],
      );
  };
  return {
    workspace,
    renderer,
    initial,
    selectedProfiles,
    draftOperations,
    stops,
    continuations,
    decisions,
    sent,
    click,
    openSearch: journey.openSearch,
    showSession: journey.showSession,
    query,
    retainResult,
    dispose() {
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        workspace.dispose();
      }
    },
  };
}

void test("workspace scoped search preserves drafts and profile ownership", async () => {
  const current = fixture();
  const { renderer, workspace } = current;
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    await current.click("textbox", "Message input");
    assert.equal((await renderer.user.text("keep this admitted draft")).ok, true);
    await renderer.user.idle();
    await current.click("button", "Search");
    await current.query("@profiles personal");
    const stale = current.retainResult();
    await current.click("listitem", "Personal");
    await waitForNativeWorkspace(
      workspace,
      renderer,
      () => workspace.session.snapshot?.profile.id === "personal",
      "selected search profile",
    );
    assert.deepEqual(current.selectedProfiles, ["personal"]);
    assert.equal(workspace.session.snapshot?.profile.id, "personal");
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
      "keep this admitted draft",
    );
    const profilesTarget = renderer.screen.getByRole("button", {
      name: "Profiles",
    });
    assert.equal(profilesTarget.node?.state.disabled, false);
    const focused = renderer.screen.queryFocused();
    assert.ok(
      focused !== null &&
        [
          profilesTarget.node?.id,
          renderer.screen.getByRole("button", { name: "Session" }).node?.id,
        ].includes(focused),
      "focus must stay on the workspace toolbar",
    );
    await current.click("button", "Search");
    assert.equal((await renderer.user.keyboard({ key: "Escape" })).ok, true);
    await renderer.user.idle();
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
    const searchTarget = renderer.screen.getByRole("button", {
      name: "Search",
    });
    assert.equal(searchTarget.node?.state.disabled, false);
    assert.equal(renderer.screen.queryFocused(), searchTarget.node?.id);
    assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
    await renderer.user.idle();
    assert.ok(renderer.screen.getByRole("dialog", { name: "Global search" }));
    assert.deepEqual(current.stops, []);
    assert.equal(current.sent.length, 0);
    await current.click("button", "Close search");
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
    assert.equal(
      renderer.screen.queryFocused(),
      renderer.screen.getByRole("button", { name: "Search" }).node?.id,
    );
    await current.click("button", "Search");
    await stale();
    assert.deepEqual(current.selectedProfiles, ["personal"]);
    await current.click("button", "@settings");
    assert.ok(renderer.screen.getByRole("listitem", { name: "Profile name" }));
    assert.deepEqual(current.draftOperations, []);
    await current.click("button", "@commands");
    await current.query("workspace.profiles");
    const replaced = current.retainResult();
    const navigateProfiles = workspace.actions["workspace.profiles"];
    assert.ok(navigateProfiles);
    workspace.actions["workspace.profiles"] = () => {
      throw new Error("Search must not invoke a replacement navigation handler");
    };
    await replaced();
    assert.equal(renderer.screen.queryByRole("textbox", { name: "New profile name" }), null);
    workspace.actions["workspace.profiles"] = navigateProfiles;
    await current.click("button", "@commands");
    await current.query("workspace.profiles");
    assert.equal(renderer.screen.queryByRole("listitem", { name: "Stop" }), null);
    assert.equal(renderer.screen.queryByRole("listitem", { name: "send" }), null);
    assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
    assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
    await renderer.user.idle();
    assert.ok(renderer.screen.getByRole("textbox", { name: "New profile name" }));
    await current.openSearch();
    await current.query("@profiles work");
    const resultBeforeModal = current.retainResult();
    // Profile controls are fenced while Search is open, so dismiss it before the modal.
    assert.equal((await renderer.user.keyboard({ key: "Escape" })).ok, true);
    await renderer.user.idle();
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
    await current.click("button", "Delete profile");
    const refused = resultBeforeModal();
    assert.deepEqual(current.selectedProfiles, ["personal"]);
    assert.deepEqual(current.draftOperations, []);
    assert.equal(workspace.session.snapshot?.profile.id, "personal");
    await refused;
    await renderer.user.idle();
    assert.ok(renderer.screen.getByRole("dialog", { name: "Delete profile" }));
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
    await current.click("button", "Keep profile");
    await current.openSearch();
    await current.query("@profiles work");
    await current.click("listitem", "Work");
    assert.deepEqual(current.selectedProfiles, ["personal", "work"]);
    assert.deepEqual(current.draftOperations, []);
    assert.equal(workspace.session.snapshot?.profile.id, "work");
    await current.showSession();
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
      "keep this admitted draft",
    );
    await current.click("button", "Stop");
    assert.deepEqual(current.stops, [[identity, stop.submissionId, execution]]);
    assert.deepEqual(current.decisions, []);
    assert.equal(current.sent.length, 0);
  } finally {
    current.dispose();
  }
});

void test("workspace search Escape dismisses before stopping work", async () => {
  const current = fixture();
  const { renderer } = current;
  try {
    await current.click("textbox", "Message input");
    assert.equal((await renderer.user.text("draft survives search dismissal")).ok, true);
    await renderer.user.idle();
    await current.click("button", "Search");
    await current.click("textbox", "Scoped search");
    assert.equal((await renderer.user.keyboard({ key: "Escape" })).ok, true);
    await renderer.user.idle();
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
    assert.deepEqual(current.stops, []);
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
      "draft survives search dismissal",
    );
    assert.equal(
      renderer.screen.queryFocused(),
      renderer.screen.getByRole("button", { name: "Search" }).node?.id,
    );
    assert.equal((await renderer.user.keyboard({ key: "Escape" })).ok, true);
    await renderer.user.idle();
    assert.deepEqual(current.stops, [[identity, stop.submissionId, execution]]);
    assert.deepEqual(current.decisions, []);
    assert.equal(current.sent.length, 0);
  } finally {
    current.dispose();
  }
});

/** The reader's visible 1-based entry range, as announced to the user. */
function position(text: string, mode: "Live" | "Reading") {
  const match = new RegExp(`${mode} (\\d+)–(\\d+)/(\\d+)`, "u").exec(text);
  assert.ok(match, `missing ${mode} position:\n${text}`);
  return {
    first: Number(match[1]),
    last: Number(match[2]),
    total: Number(match[3]),
  };
}

void test("workspace captured search selects originals without starting work", async () => {
  const current = fixture("full", {}, 24);
  const { renderer, workspace } = current;
  const findCaptured = async () => {
    await current.click("button", "Search");
    await current.click("button", "@sessions");
    await current.click("button", "Search captured assistant entries");
    await current.query("needle");
  };
  try {
    const original = current.initial.snapshot.transcript[0];
    assert.ok(original);
    const live = position(renderer.screen.captureText(), "Live");
    assert.equal(live.total, 8);
    assert.ok(live.first > 1, "the live window stays bounded");
    const size = live.last - live.first;
    assert.doesNotMatch(renderer.screen.captureText(), /needle original/u);
    await findCaptured();
    await current.click("listitem", "Captured entry 1");
    assert.deepEqual(position(renderer.screen.captureText(), "Reading"), {
      first: 1,
      last: 1 + size,
      total: 8,
    });
    assert.match(renderer.screen.captureText(), /needle original assistant output/u);
    assert.strictEqual(workspace.session.snapshot?.transcript[0], original);
    await current.click("button", "Follow live tail");
    await findCaptured();
    const replaced = current.retainResult();
    const next = {
      ...current.initial.snapshot,
      transcript: current.initial.snapshot.transcript.map((entry) => ({
        ...entry,
      })),
    };
    workspace.updateSnapshot(next, current.initial.frame, undefined, stop);
    await renderer.user.idle();
    await replaced();
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
    assert.deepEqual(position(renderer.screen.captureText(), "Live"), live);
    await findCaptured();
    const disconnected = current.retainResult();
    workspace.disconnect();
    await renderer.user.idle();
    await disconnected();
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
    assert.equal(workspace.session.snapshot?.connection, "disconnected");
    assert.deepEqual(current.selectedProfiles, []);
    assert.deepEqual(current.stops, []);
    assert.deepEqual(current.decisions, []);
    assert.equal(current.sent.length, 0);
  } finally {
    current.dispose();
  }
});

void test("search shortcut conflicts fail before workspace startup", () => {
  const base = ["--state-directory", "/tmp/sypi-search-key-state"];
  for (const key of ["Escape", "Enter", "Ctrl+Enter", "Tab", "Shift+Tab", "F4", "Shift+Escape"])
    assert.throws(() => parsePrivateNativeArguments([...base, "--search-key", key]), /conflicts/u);
  for (const args of [
    ["--search-key"],
    ["--search-key", "Control+G", "--search-key", "Control+H"],
    ["--search-key", "NotARealModifier+G"],
    ["--stop-continue-key", "Control+P"],
    ["--search-key", "Control+G", "--stop-continue-key", "Ctrl+G"],
    ["--search-key", "Control+G", "--stop-continue-key", "Control+G Control+H"],
  ])
    assert.throws(() => parsePrivateNativeArguments([...base, ...args]));
});

void test(
  "configured global search shortcut preserves draft in Full and Minimal",
  { timeout: 150_000 },
  async () => {
    for (const mode of ["full", "minimal"] as const) {
      for (const custom of [false, true]) {
        const search = ["--search-key", "Control+G"];
        const stopShortcut = ["--stop-continue-key", "Control+P"];
        const parsed = parsePrivateNativeArguments([
          "--state-directory",
          "/tmp/sypi-search-key-state",
          ...(custom
            ? mode === "full"
              ? [...search, ...stopShortcut]
              : [...stopShortcut, ...search]
            : []),
        ]);
        const f = fixture(mode, parsed);
        try {
          await f.renderer.user.idle();
          const command = f.workspace.actions["workspace.global-search-key"];
          assert.ok(command);
          await command();
          await f.renderer.user.idle();
          assert.equal(f.renderer.screen.queryByRole("textbox", { name: "Scoped search" }), null);
          await f.click("textbox", "Message input");
          assert.equal((await f.renderer.user.text("retained search draft")).ok, true);
          await f.renderer.user.idle();
          assert.equal(
            (
              await f.renderer.user.keyboard({
                key: custom ? "g" : "p",
                modifiers: ["ctrl"],
              })
            ).ok,
            true,
          );
          await f.renderer.user.idle();
          assert.ok(f.renderer.screen.getByRole("textbox", { name: "Scoped search" }));
          assert.ok(f.renderer.screen.getByRole("listitem", { name: "Work" }));
          await f.click("textbox", "Scoped search");
          assert.equal((await f.renderer.user.text("Work")).ok, true);
          assert.equal(
            (
              await f.renderer.user.keyboard({
                key: custom ? "g" : "p",
                modifiers: ["ctrl"],
              })
            ).ok,
            true,
          );
          await f.renderer.user.idle();
          assert.equal(
            f.renderer.screen.getByRole("textbox", { name: "Scoped search" }).node?.value,
            "Work",
          );
          await f.click("button", "Close search");
          assert.equal(f.renderer.screen.queryByRole("textbox", { name: "Scoped search" }), null);
          assert.equal(
            f.renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
            "retained search draft",
          );
          if (custom) {
            await f.click("textbox", "Message input");
            assert.equal(
              (
                await f.renderer.user.keyboard({
                  key: "p",
                  modifiers: ["ctrl"],
                })
              ).ok,
              true,
            );
            await f.renderer.user.idle();
            assert.equal(
              f.renderer.screen.queryByRole("textbox", {
                name: "Scoped search",
              }),
              null,
            );
            assert.deepEqual(f.continuations, [[stop.identity, stop.submissionId, stop.execution]]);
          } else assert.deepEqual(f.continuations, []);
          assert.deepEqual(f.stops, []);
          // Minimal has no Search button; its keyboard route is the owner.
          if (mode === "full") await f.click("button", "Search");
          else {
            assert.equal(
              (
                await f.renderer.user.keyboard({
                  key: custom ? "g" : "p",
                  modifiers: ["ctrl"],
                })
              ).ok,
              true,
            );
            await f.renderer.user.idle();
          }
          assert.ok(f.renderer.screen.getByRole("textbox", { name: "Scoped search" }));
          await f.click("button", "Close search");
          assert.equal(
            f.renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
            "retained search draft",
          );
          assert.deepEqual(f.sent, []);
          assert.deepEqual(f.draftOperations, []);
          assert.deepEqual(f.decisions, []);
        } finally {
          f.dispose();
        }
      }
    }
  },
);
