import { sessionCatalogFixture } from "../../../../tests/helpers/session-catalog.ts";
import type { SessionCatalogQuery } from "../../../../packages/protocol/src/session-catalog.ts";
import assert from "node:assert/strict";
import test from "node:test";
import type { ComponentTestRenderer } from "@sytui/testing";
import { createElement } from "react";
import type { UIActionContext } from "sytui";
import type {
  RemoteProfilePeer,
  RemoteRecordedSessionPage,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { encodeRpcNotification } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type { RecordedMessagePage } from "../../../../packages/runtime/src/sessions/recorded-messages.ts";
import { parseRecordedAdmissionPage } from "../../../../packages/runtime/src/sessions/recorded-admissions.ts";
import type { RecordedReplyPreview } from "../../../../packages/runtime/src/sessions/recorded-reply.ts";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";
import {
  baseCommandId,
  detached,
  dispatchRefused,
  mountedAction,
  renderNodeSpied,
  type HandlerWrap,
  type SpiedRender,
} from "../../../../tests/helpers/action-spy.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import type { RuntimeClientSnapshot } from "../shell/shell.tsx";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

await prepareMinimalPresentation();

function capture(profileId = "work") {
  const identity = {
    runtimeId: "library-runtime",
    historyId: `history-${profileId}`,
    sessionId: `session-${profileId}`,
  };
  const execution = {
    profileId,
    runId: `run-${profileId}`,
    generation: "1",
    configRevision: "1",
  };
  const stop = {
    identity,
    execution,
    submissionId: `task-${profileId}`,
    status: "active" as const,
  };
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
  const replay = replayEventProjection(frame, []);
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") throw new Error("invalid recorded library fixture");
  const snapshot: RuntimeClientSnapshot = {
    connection: "connected",
    profile: { id: profileId, label: profileId },
    projection: replay.projection,
    transcript: [
      {
        id: "received",
        kind: "assistant",
        status: "completed",
        content: "Retained transcript",
      },
    ],
  };
  return { frame, snapshot, stop };
}

function fixture(
  mode: "full" | "minimal",
  paging = true,
  previewRecordedReply?: NonNullable<RemoteProfilePeer["previewRecordedReply"]>,
  pageRecordedMessages?: NonNullable<RemoteProfilePeer["pageRecordedMessages"]>,
  pageRecordedAdmissions?: NonNullable<RemoteProfilePeer["pageRecordedAdmissions"]>,
) {
  const initial = capture();
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(
      ["work", "personal"].map((id) => [
        id,
        {
          status: "available" as const,
          definition: { id, displayName: id, revision: "1", sections: {} },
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
  const requests: {
    cursor: string | undefined;
    resolve: (page: RemoteRecordedSessionPage) => void;
  }[] = [];
  const stops: unknown[][] = [];
  const effects: string[] = [];
  const emptyRailListing = { sessions: [], nextCursor: null, truncated: false };
  let inLibraryRead = false;
  const libraryReads = new Set(["library.refresh", "library.next", "library.previous"]);
  const detach = detached("library.refresh", "library.next", "library.previous", "library.preview");
  const wrap: HandlerWrap = (commandId, handler) =>
    detach(
      commandId,
      libraryReads.has(baseCommandId(commandId) ?? commandId)
        ? (context) => {
            inLibraryRead = true;
            try {
              return handler(context);
            } finally {
              inLibraryRead = false;
            }
          }
        : handler,
    );
  const workspace = createClientWorkspace({
    initialSnapshot: initial.snapshot,
    initialSnapshotFrame: initial.frame,
    initialStopTarget: initial.stop,
    presentationMode: mode,
    profilePeer: {
      ...createProfileEditorPeer(catalog, "recorded-library-entry"),
      ...(previewRecordedReply ? { previewRecordedReply } : {}),
      ...(pageRecordedMessages ? { pageRecordedMessages } : {}),
      ...(pageRecordedAdmissions ? { pageRecordedAdmissions } : {}),
      ...(paging
        ? {
            pageSessionCatalog: (_query: SessionCatalogQuery, cursor?: string) =>
              // The session rail and the library send the same default query, so the dispatching
              // command is the distinction: reads made by Refresh, Next or Previous are the test's
              // request queue; the rail's own reads (mount, after a close) get an empty catalogue.
              (inLibraryRead
                ? new Promise<RemoteRecordedSessionPage>((resolve) =>
                    requests.push({ cursor, resolve }),
                  )
                : Promise.resolve<RemoteRecordedSessionPage>(emptyRailListing)
              ).then(sessionCatalogFixture),
          }
        : {}),
      listReportedModels: async () => {
        effects.push("listReportedModels");
        throw new Error("recorded browsing must not discover provider models");
      },
      selectProfile: async () => {
        effects.push("selectProfile");
        throw new Error("metadata browsing must not select a profile");
      },
    },
    sendFrame: async () => {
      effects.push("sendFrame");
    },
    requestResync: (reason) => {
      throw new Error(`unexpected library resync: ${reason}`);
    },
    approvalPeer: {
      stopSession: async (...args) => {
        stops.push(args);
      },
      decideApproval: async () => {
        effects.push("decideApproval");
      },
    },
  });
  let spied: SpiedRender;
  try {
    spied = renderNodeSpied(
      createElement(workspace.Frame),
      {
        viewport: { columns: 120, rows: 44 },
        actions: workspace.actions,
        keymap: workspace.keymap,
      },
      wrap,
    );
  } catch (cause) {
    workspace.dispose();
    throw cause;
  }
  const renderer: ComponentTestRenderer = spied.renderer;
  const { idle, click, searchCommands } = createNativeJourney(renderer);
  const open = async () => {
    await searchCommands("Recorded identities");
    await click("listitem", "Recorded identities");
    renderer.screen.getByText(/Recorded session identities/u);
  };
  const settle = async (index: number, name: string, nextCursor: string | null = null) => {
    const request = requests[index];
    assert.ok(request);
    request.resolve({
      sessions: [
        {
          runtimeId: "stored-runtime",
          historyId: "stored-history",
          sessionId: name,
        },
      ],
      nextCursor,
      truncated: false,
    });
    await idle();
  };
  const retain = (commandId: string) => {
    const target = renderer.output.interaction.commandTargets.find(
      (entry) => baseCommandId(entry.semanticCommandId) === commandId,
    );
    assert.ok(target);
    const action = mountedAction(spied.registry, commandId);
    const input: UIActionContext = {
      commandId: target.semanticCommandId,
      actionId: String(target.actionId),
      nodeId: String(target.nodeId),
      inputRoute: "pointer",
      gesture: "activate",
      button: "primary",
    };
    return () => action(input);
  };
  // Minimal draws Stop only in its session status line, so elsewhere Escape is the owner.
  const stopWithEscape = async (presentation: "full" | "minimal") => {
    const targets = renderer.output.interaction.commandTargets.filter(
      (target) => baseCommandId(target.semanticCommandId) === "workspace.stop",
    );
    const receipt = await renderer.user.keyboard({ key: "Escape" });
    assert.ok(receipt.ok);
    if (presentation === "full")
      assert.ok(targets.some((target) => target.commandId === receipt.value.command?.commandId));
    await idle();
  };
  return {
    workspace,
    renderer,
    initial,
    requests,
    stops,
    effects,
    idle,
    click,
    open,
    settle,
    retain,
    stopWithEscape,
    dispose() {
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        workspace.dispose();
      }
    },
  };
}

void test("workspace reads an explicitly chosen older admission in both presentations", async () => {
  for (const mode of ["full", "minimal"] as const) {
    const metadata: (string | undefined)[] = [];
    const reads: {
      identity: RecordedMessagePage["identity"];
      selection: { submissionId: string; cursor?: string } | undefined;
      resolve: (page: RecordedMessagePage) => void;
    }[] = [];
    const current = fixture(
      mode,
      true,
      undefined,
      (identity, selection) =>
        new Promise<RecordedMessagePage>((resolve) => reads.push({ identity, selection, resolve })),
      async (identity, cursor) => {
        metadata.push(cursor);
        const parsed = parseRecordedAdmissionPage(
          JSON.parse(
            JSON.stringify({
              identity,
              cursor: cursor ?? "first-cut",
              nextCursor: cursor === "older-cut" ? null : "older-cut",
              metadataTiming: "current-records",
              admissions: (cursor === "older-cut" ? ["11", "7"] : ["19"]).map((sequence) => ({
                submissionId: `saved-${sequence}`,
                profileId: `stored-${sequence}`,
                admissionSequence: sequence,
                completion: "completed",
              })),
            }),
          ),
        );
        assert.ok(parsed);
        return parsed;
      },
    );
    const { renderer } = current;
    try {
      await current.click("textbox", "Message input");
      assert.ok((await renderer.user.text("older admission draft")).ok);
      await current.idle();
      await current.open();
      await current.click("button", "Refresh");
      await current.settle(0, "admissions");
      await current.click("listitem", "stored-runtime / stored-history / admissions");
      await current.click("button", "Choose saved admission");
      assert.equal(metadata.length, 0);
      assert.equal(reads.length, 0);
      await current.click("button", "Refresh");
      await current.click("button", "Next");
      const pointer = await current.click("listitem", "Admission 11 · completed · stored-11");
      assert.equal(pointer.command?.inputRoute, "pointer");
      const row = renderer.screen.getByRole("listitem", {
        name: "Admission 11 · completed · stored-11",
      });
      for (let tabs = 0; tabs < 24 && renderer.screen.queryFocused() !== row.nodeId; tabs++)
        assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
      assert.equal(renderer.screen.queryFocused(), row.nodeId);
      const end = await renderer.user.keyboard({ key: "End" });
      assert.ok(end.ok);
      await current.idle();
      renderer.screen.getByText(/Submission: saved-7/u);
      await current.click("button", "Read selected");
      assert.equal(reads.length, 0);
      await current.click("button", "Load");
      const request = reads[0];
      assert.ok(request);
      assert.deepEqual(request.selection, { submissionId: "saved-7" });
      assert.deepEqual(request.identity, {
        runtimeId: "stored-runtime",
        historyId: "stored-history",
        sessionId: "admissions",
      });
      await current.stopWithEscape(mode);
      assert.deepEqual(current.stops, [
        [
          current.initial.stop.identity,
          current.initial.stop.submissionId,
          current.initial.stop.execution,
        ],
      ]);
      request.resolve({
        identity: request.identity,
        status: "available",
        submissionId: "saved-7",
        profileId: "stored-7",
        admissionSequence: "7",
        messages: [
          {
            sequence: "8",
            kind: "assistant-message",
            offset: 0,
            text: "HOST-OLDER-VERIFIED",
            final: true,
          },
        ],
        cursor: "text-cut",
        nextCursor: null,
      });
      await current.idle();
      renderer.screen.getByText(/HOST-OLDER-VERIFIED/u);
      assert.ok(
        renderer.native.applied.nativeFrame,
        "selected text requires an applied native frame",
      );
      const staleLoad = current.retain("recordedMessages.load");
      await current.click("button", "Close");
      renderer.screen.getByText(/Submission: saved-7/u);
      await dispatchRefused(staleLoad, () => reads.length);
      await current.idle();
      assert.equal(reads.length, 1);
      assert.deepEqual(metadata, [undefined, "older-cut"]);
      await current.click("button", "Close");
      assert.ok(renderer.screen.getByRole("button", { name: "Choose saved admission" }));
      assert.equal(current.requests.length, 1);
      await current.click("button", "Close");
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "older admission draft",
      );
      renderer.screen.getByText(/Retained transcript/u);
      assert.deepEqual(current.effects, []);
    } finally {
      current.dispose();
    }
  }
});

void test("workspace recorded identities preserve drafts and current task cancellation", async () => {
  for (const mode of ["full", "minimal"] as const) {
    const current = fixture(mode);
    const { workspace, renderer, requests } = current;
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      await current.click("textbox", "Message input");
      assert.ok((await renderer.user.text("unsent library draft")).ok);
      await current.idle();
      await current.open();
      assert.equal(requests.length, 0, "opening metadata must not read or replay");
      await current.click("button", "Refresh");
      assert.equal(requests[0]?.cursor, undefined);
      await current.settle(0, "first", "next-page");
      await current.click("button", "Next");
      assert.equal(requests[1]?.cursor, "next-page");
      await current.settle(1, "second");
      await current.click("button", "Previous");
      assert.equal(requests[2]?.cursor, undefined);
      await current.settle(2, "first");
      await current.click("textbox", "Search session titles");
      assert.ok((await renderer.user.fill("absent")).ok);
      await current.idle();
      assert.equal(
        renderer.screen.queryByRole("listitem", {
          name: /stored-runtime.*first/u,
        }),
        null,
      );
      assert.equal(requests.length, 3);
      workspace.receiveNotification(
        encodeRpcNotification("runtime.session.progress", {
          identity: current.initial.stop.identity,
          execution: current.initial.stop.execution,
          submissionId: current.initial.stop.submissionId,
          profileId: "work",
          text: "Task continued while browsing",
        }),
      );
      await current.idle();
      const staleRefresh = current.retain("library.refresh");
      await current.click("button", "Close");
      await dispatchRefused(staleRefresh, () => current.requests.length);
      assert.equal(requests.length, 3);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "unsent library draft",
      );
      assert.match(renderer.screen.captureText(), /Retained transcript/u);
      assert.match(renderer.screen.captureText(), /Task continued while browsing/u);

      await current.open();
      await current.click("button", "Refresh");
      const replaced = capture("personal");
      workspace.updateSnapshot(replaced.snapshot, replaced.frame, undefined, replaced.stop);
      await current.settle(3, "stale-owner");
      assert.doesNotMatch(renderer.screen.captureText(), /stale-owner/u);
      assert.equal(requests.length, 4, "owner replacement must not auto-refresh");
      await current.click("button", "Refresh");
      await current.settle(4, "current-owner");
      await current.click("textbox", "Search session titles");
      assert.ok((await renderer.user.fill("current")).ok);
      await current.idle();
      await current.stopWithEscape(mode);
      assert.deepEqual(current.stops, [
        [replaced.stop.identity, replaced.stop.submissionId, replaced.stop.execution],
      ]);
      assert.match(renderer.screen.captureText(), /Stop pending/u);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Search session titles" }).node?.value,
        "current",
      );
      assert.deepEqual(current.effects, []);
      workspace.receiveNotification(
        encodeRpcNotification("runtime.session.terminal", {
          identity: replaced.stop.identity,
          execution: replaced.stop.execution,
          submissionId: replaced.stop.submissionId,
          status: "stopped",
          outcomeUnknown: true,
          snapshot: {},
        }),
      );
      await current.idle();
      assert.match(renderer.screen.captureText(), /Stopped · outcome unknown/u);
      assert.equal(current.stops.length, 1);
      await current.click("button", "Refresh");
      workspace.disconnect();
      await current.settle(5, "stale-disconnected");
      assert.match(renderer.screen.captureText(), /unavailable/u);
      assert.doesNotMatch(renderer.screen.captureText(), /stale-disconnected/u);
      await current.click("button", "Close");
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "unsent library draft",
      );
    } finally {
      current.dispose();
    }
  }
  const missing = fixture("minimal", false);
  try {
    await missing.open();
    assert.match(missing.renderer.screen.captureText(), /unavailable/u);
    assert.equal(
      missing.renderer.screen.getByRole("button", { name: "Refresh" }).node?.state.disabled,
      true,
    );
    await missing.click("button", "Close");
    assert.deepEqual(missing.effects, []);
    assert.deepEqual(missing.stops, []);
  } finally {
    missing.dispose();
  }
});

void test("workspace recorded replies open explicitly in Full and Minimal without replay", async () => {
  for (const mode of ["full", "minimal"] as const) {
    const reads: {
      identity: Parameters<NonNullable<RemoteProfilePeer["previewRecordedReply"]>>[0];
      resolve: (value: RecordedReplyPreview) => void;
    }[] = [];
    const current = fixture(
      mode,
      true,
      (identity) =>
        new Promise<RecordedReplyPreview>((resolve) => reads.push({ identity, resolve })),
    );
    const { renderer } = current;
    async function preview() {
      const button = renderer.screen.getByRole("button", {
        name: "Preview saved reply",
      });
      if (mode === "full") {
        for (let tabs = 0; tabs < 20 && renderer.screen.queryFocused() !== button.nodeId; tabs++) {
          assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
          await current.idle();
        }
        assert.equal(renderer.screen.queryFocused(), button.nodeId);
      }
      const targets = renderer.output.interaction.commandTargets.filter(
        (entry) =>
          String(entry.nodeId) === button.nodeId &&
          baseCommandId(entry.semanticCommandId) === "library.preview",
      );
      assert.equal(targets.length, 1);
      const target = targets[0];
      assert.ok(target);
      if (mode === "full") {
        const receipt = await renderer.user.keyboard({ key: "Enter" });
        assert.ok(receipt.ok);
        assert.equal(receipt.value.command?.commandId, target.commandId);
        assert.equal(receipt.value.command?.inputRoute, "keyboard");
        await current.idle();
      } else {
        const receipt = await current.click("button", "Preview saved reply");
        assert.equal(receipt.command?.commandId, target.commandId);
        assert.equal(receipt.command?.inputRoute, "pointer");
      }
    }
    async function settleReply(index: number, sessionId: string, text: string) {
      const request = reads[index];
      assert.ok(request);
      const identity = {
        runtimeId: "stored-runtime",
        historyId: "stored-history",
        sessionId,
      };
      assert.deepEqual(request.identity, identity);
      request.resolve({
        identity,
        status: "available",
        submissionId: `reply-${sessionId}`,
        profileId: "stored-profile",
        admissionSequence: "17",
        text,
        truncated: false,
      });
      await current.idle();
    }
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      await current.click("textbox", "Message input");
      assert.ok((await renderer.user.text("unsent reply draft")).ok);
      await current.idle();
      await current.open();
      assert.equal(current.requests.length, 0, "opening does not page saved identities");
      assert.equal(reads.length, 0, "opening does not fetch a reply");
      await current.click("button", "Refresh");
      await current.settle(0, "selected");
      await current.click("listitem", "stored-runtime / stored-history / selected");
      assert.equal(reads.length, 0, "selection does not fetch a reply");
      await preview();
      assert.equal(reads.length, 1);
      assert.match(renderer.screen.captureText(), /Reading saved assistant reply/u);
      await settleReply(0, "selected", "Saved host reply; /run stays inert.");
      const painted = renderer.screen.captureText();
      assert.match(painted, /Saved host reply; \/run stays inert\./u);
      assert.match(painted, /Read-only reply; not a transcript/u);
      assert.match(painted, /Request profile: work/u);
      assert.match(painted, /Stored profile: stored-profile/u);
      assert.match(painted, /Submission: reply-selected/u);
      assert.match(painted, /Admission: 17/u);
      assert.deepEqual(current.effects, []);

      const stalePreview = current.retain("library.preview");
      await preview();
      assert.equal(reads.length, 2);
      assert.match(renderer.screen.captureText(), /Reading saved assistant reply/u);
      await current.stopWithEscape(mode);
      assert.deepEqual(current.stops, [
        [
          current.initial.stop.identity,
          current.initial.stop.submissionId,
          current.initial.stop.execution,
        ],
      ]);
      await current.click("button", "Close");
      await dispatchRefused(stalePreview, () => reads.length);
      await current.idle();
      assert.equal(reads.length, 2);
      assert.doesNotMatch(renderer.screen.captureText(), /Recorded session identities/u);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "unsent reply draft",
      );
      assert.match(renderer.screen.captureText(), /Retained transcript/u);

      await current.open();
      assert.equal(current.requests.length, 1, "reopening does not auto-refresh");
      assert.equal(reads.length, 2, "reopening does not auto-preview");
      await dispatchRefused(stalePreview, () => reads.length);
      await current.idle();
      assert.equal(reads.length, 2, "a retained callback cannot target the reopened view");
      await settleReply(1, "selected", "Late closed host reply must stay hidden");
      assert.doesNotMatch(renderer.screen.captureText(), /Late closed host reply/u);
      assert.equal(renderer.screen.queryByRole("button", { name: "Preview saved reply" }), null);
      await current.click("button", "Refresh");
      await current.settle(1, "fresh");
      assert.equal(reads.length, 2);
      await current.click("listitem", "stored-runtime / stored-history / fresh");
      assert.equal(reads.length, 2);
      await preview();
      assert.equal(reads.length, 3);
      await settleReply(2, "fresh", "Fresh explicit host reply");
      assert.match(renderer.screen.captureText(), /Fresh explicit host reply/u);
      assert.doesNotMatch(renderer.screen.captureText(), /Late closed host reply/u);
      assert.deepEqual(current.effects, []);
      assert.equal(current.stops.length, 1);
      await current.click("button", "Close");
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "unsent reply draft",
      );
    } finally {
      current.dispose();
    }
  }
});

void test("recorded message entry preserves current task controls and draft owners", async () => {
  for (const mode of ["full", "minimal"] as const) {
    const reads: {
      identity: RecordedMessagePage["identity"];
      selection: { submissionId: string; cursor?: string } | undefined;
      resolve: (value: RecordedMessagePage) => void;
    }[] = [];
    const current = fixture(
      mode,
      true,
      undefined,
      (identity, selection) =>
        new Promise<RecordedMessagePage>((resolve) => reads.push({ identity, selection, resolve })),
    );
    const { renderer } = current;
    async function clickDown() {
      const receipt = await renderer.user.clickTarget(
        renderer.screen.getByRole("button", { name: "Down" }),
      );
      assert.ok(receipt.ok);
      assert.equal(receipt.value.pointer?.activated, true, "Pointer input must activate Down");
      await current.idle();
    }
    async function readMessages() {
      if (mode === "minimal") {
        await current.click("button", "Read messages");
        return;
      }
      const target = renderer.screen.getByRole("button", {
        name: "Read messages",
      });
      for (let tabs = 0; tabs < 20 && renderer.screen.queryFocused() !== target.nodeId; tabs++) {
        assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
        await current.idle();
      }
      assert.equal(renderer.screen.queryFocused(), target.nodeId);
      const receipt = await renderer.user.keyboard({ key: "Enter" });
      assert.ok(receipt.ok);
      await current.idle();
      assert.match(renderer.screen.captureText(), /This admission's saved messages/u);
    }
    async function settle(
      index: number,
      text: string,
      cursor = "first-cut",
      nextCursor: string | null = null,
    ) {
      const request = reads[index];
      assert.ok(request);
      request.resolve({
        identity: request.identity,
        status: "available",
        submissionId: "saved-submission",
        profileId: "saved-profile",
        admissionSequence: "17",
        cursor,
        nextCursor,
        messages: [
          {
            sequence: "18",
            kind: "assistant-message",
            offset: 0,
            text,
            final: true,
          },
        ],
      });
      await current.idle();
    }
    try {
      await current.click("textbox", "Message input");
      assert.ok((await renderer.user.text("retained message draft")).ok);
      await current.idle();
      await current.open();
      await current.click("button", "Refresh");
      await current.settle(0, "messages");
      await current.click("listitem", "stored-runtime / stored-history / messages");
      assert.equal(reads.length, 0);
      await readMessages();
      assert.equal(reads.length, 0);
      await current.click("button", "Load");
      await settle(
        0,
        Array.from({ length: 48 }, (_, index) => `host saved line ${index}`).join("\n") +
          "\nHOST-LONG-TAIL",
        "first-cut",
        "second-cut",
      );
      let seen = renderer.screen.captureText();
      for (let step = 0; step < 16 && !seen.includes("HOST-LONG-TAIL"); step++) {
        await clickDown();
        seen += "\n" + renderer.screen.captureText();
      }
      assert.match(seen, /HOST-LONG-TAIL/u);
      for (let index = 0; index < 48; index++)
        assert.match(seen, new RegExp(`\\bhost saved line ${index}\\b`, "u"));
      const tailPaint = renderer.screen.captureText();
      const range = /Lines (\d+)–(\d+) \/ (\d+)/u.exec(tailPaint);
      assert.ok(range);
      assert.equal(Number(range[2]), Number(range[3]));
      const visible = tailPaint
        .split("\n")
        .filter((text) => /host saved line \d+|HOST-LONG-TAIL/u.test(text));
      assert.equal(Number(range[2]) - Number(range[1]) + 1, visible.length);
      assert.equal(
        renderer.screen.getByRole("button", { name: "Down" }).node?.state.disabled,
        true,
      );
      await current.click("button", "Next");
      assert.deepEqual(reads[1]?.selection, {
        submissionId: "saved-submission",
        cursor: "second-cut",
      });
      await settle(1, "HOST-NEXT-TAIL", "second-cut");
      assert.match(renderer.screen.captureText(), /HOST-NEXT-TAIL/u);
      const staleLoad = current.retain("recordedMessages.load");
      await current.click("button", "Load");
      assert.equal(reads.length, 3);
      await current.stopWithEscape(mode);
      assert.deepEqual(current.stops, [
        [
          current.initial.stop.identity,
          current.initial.stop.submissionId,
          current.initial.stop.execution,
        ],
      ]);
      await current.click("button", "Close");
      assert.match(renderer.screen.captureText(), /Recorded session identities/u);
      await dispatchRefused(staleLoad, () => reads.length);
      await settle(2, "LATE-CLOSED-TEXT");
      assert.doesNotMatch(renderer.screen.captureText(), /LATE-CLOSED-TEXT/u);
      assert.equal(reads.length, 3);
      await readMessages();
      await dispatchRefused(staleLoad, () => reads.length);
      await current.idle();
      assert.equal(reads.length, 3, "retained callbacks cannot load a reopened reader");
      await current.click("button", "Load");
      const replaced = capture("personal");
      current.workspace.updateSnapshot(replaced.snapshot, replaced.frame, undefined, replaced.stop);
      await settle(3, "LATE-OLD-OWNER-TEXT");
      assert.doesNotMatch(renderer.screen.captureText(), /LATE-OLD-OWNER-TEXT/u);
      await current.click("button", "Close");
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "retained message draft",
      );
      assert.match(renderer.screen.captureText(), /Retained transcript/u);
      assert.deepEqual(current.effects, []);
    } finally {
      current.dispose();
    }
  }
});
