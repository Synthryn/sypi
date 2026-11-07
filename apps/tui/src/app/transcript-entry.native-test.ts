import assert from "node:assert/strict";
import test from "node:test";
import type { ComponentTestRenderer } from "@sytui/testing";
import type { UIActionRegistry } from "@sytui/jsx";
import { createElement } from "react";
import {
  dispatchRefused,
  mountedAction,
  renderNodeSpied,
} from "../../../../tests/helpers/action-spy.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import {
  encodeRpcNotification,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import type { RuntimeClientSnapshot, RuntimeTranscriptEntry } from "../shell/shell.tsx";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
import type { TranscriptHistoryLoader } from "../transcript/state.ts";
await prepareFullPresentation();
await prepareMinimalPresentation();

const execution = {
  profileId: "profile-work",
  runId: "run-work",
  generation: "generation-work",
  configRevision: "revision-work",
};

function capture(profileId = "profile-work", historyId = "history-1", count = 10) {
  const identity = { runtimeId: "runtime-1", historyId, sessionId: "session-1" };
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
            submissionId: "submission-work",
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
  if (result.status !== "applied") throw new Error("invalid transcript workspace fixture");
  const snapshot: RuntimeClientSnapshot = {
    connection: "connected",
    selectionRevision: "transcript-selection",
    profile: { id: profileId, label: profileId === "profile-work" ? "Work" : "Personal" },
    projection: result.projection,
    transcript: Array.from(
      { length: count },
      (_, index): RuntimeTranscriptEntry => ({
        id: `entry-${index}`,
        kind: "assistant",
        status: "running",
        content: `message-${index}`,
      }),
    ),
  };
  return { snapshot, frame };
}

/** The reader's visible 1-based entry range, as announced to the user. */
function position(text: string, mode: "Live" | "Reading") {
  const match = new RegExp(`${mode} (\\d+)–(\\d+)/(\\d+)`, "u").exec(text);
  assert.ok(match, `missing ${mode} position:\n${text}`);
  return { first: Number(match[1]), last: Number(match[2]), total: Number(match[3]) };
}

/** A speaker heading alone on its row inside the bordered transcript. */
const USER_HEADING = /^[\s│]*YOU[\s│]*$/mu;

function fixture(
  presentationMode: "full" | "minimal" = "full",
  pageSessionHistory?: TranscriptHistoryLoader,
) {
  const initial = capture();
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(
      ["profile-work", "profile-personal"].map((id) => [
        id,
        {
          status: "available" as const,
          definition: { id, displayName: id, revision: "1", sections: {} },
        },
      ]),
    ),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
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
  const sent: Uint8Array[] = [];
  const stops: unknown[][] = [];
  const decisions: unknown[][] = [];
  const resyncs: string[] = [];
  const stop = {
    identity: initial.snapshot.projection.identity,
    submissionId: "submission-work",
    execution,
    status: "active" as const,
  };
  const workspace = createClientWorkspace({
    presentationMode,
    initialSnapshot: initial.snapshot,
    initialSnapshotFrame: initial.frame,
    initialStopTarget: stop,
    profilePeer: {
      ...createProfileEditorPeer(catalog, "transcript-workspace"),
      ...(pageSessionHistory ? { pageSessionHistory } : {}),
    },
    sendFrame: async (frame) => {
      sent.push(frame.slice());
    },
    requestResync: (reason) => {
      resyncs.push(reason);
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
  let renderer: ComponentTestRenderer;
  let registry: UIActionRegistry;
  try {
    ({ renderer, registry } = renderNodeSpied(createElement(workspace.Frame), {
      viewport: { columns: 120, rows: 40 },
      actions: workspace.actions,
      keymap: workspace.keymap,
    }));
  } catch (cause) {
    workspace.dispose();
    throw cause;
  }
  if (!renderer.native.acknowledgement.accepted) {
    renderer.dispose();
    workspace.dispose();
    assert.fail("native transcript workspace render was not accepted");
  }
  return {
    workspace,
    renderer,
    registry,
    /** The transcript commands the rendered controls own right now, retained for later use. */
    retainTranscriptActions() {
      return renderer.output.interaction.commandTargets
        .map((target) => target.semanticCommandId)
        .filter((id) => id.startsWith("transcript."))
        .map((id) => [id, mountedAction(registry, id)] as const);
    },
    sent,
    stops,
    decisions,
    resyncs,
    text: () => renderer.screen.captureText(),
    async idle() {
      await renderer.user.idle();
    },
    async click(name: string) {
      const target = renderer.screen.getByRole("button", { name });
      const bounds = target.node?.bounds;
      assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
      assert.ok(bounds.row >= 0 && bounds.row + bounds.height <= renderer.frame.rows);
      const receipt = await renderer.user.clickTarget(target);
      assert.ok(receipt.ok);
      assert.equal(receipt.value.route, "pointer");
      assert.equal(receipt.value.pointer?.activated, true);
      await renderer.user.idle();
    },
    async update(next: ReturnType<typeof capture>) {
      workspace.updateSnapshot(next.snapshot, next.frame, undefined, stop);
      await renderer.user.idle();
    },
    dispose() {
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        workspace.dispose();
      }
    },
  };
}

for (const mode of ["full", "minimal"] as const) {
  for (const route of ["keyboard", "pointer"] as const) {
    void test(`${mode} transcript and draft navigation via ${route}`, async () => {
      const current = fixture(mode);
      const { renderer } = current;
      const activate = async (role: "button" | "textbox", name: string) => {
        const target = renderer.screen.getByRole(role, { name });
        if (route === "pointer") {
          const receipt = await renderer.user.clickTarget(target);
          assert.ok(receipt.ok);
          assert.equal(receipt.value.pointer?.activated, true);
        } else {
          for (
            let tabs = 0;
            tabs < 60 && renderer.screen.queryFocused() !== target.nodeId;
            tabs++
          ) {
            assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
          }
          assert.equal(renderer.screen.queryFocused(), target.nodeId, `${name} is Tab reachable`);
          if (role === "button") assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
        }
        await current.idle();
      };
      try {
        await current.idle();
        const live = position(current.text(), "Live");
        assert.equal(live.last, 10);
        assert.ok(live.first > 1, "the live window stays bounded");
        await activate("textbox", "Message input");
        const draft = "Retained draft ".repeat(150);
        const paste = await renderer.user.paste(draft);
        assert.ok(paste.ok);
        assert.equal(paste.value.handled, true);
        await current.idle();
        await activate("button", "Expand message draft");
        assert.ok(renderer.screen.queryByRole("button", { name: "Collapse message draft" }));
        await activate("button", "Collapse message draft");
        await activate("button", "Earlier entries");
        assert.deepEqual(position(current.text(), "Reading"), {
          first: live.first - 1,
          last: live.last - 1,
          total: 10,
        });
        await activate("button", "Later entries");
        assert.deepEqual(position(current.text(), "Reading"), { ...live, total: 10 });
        await activate("button", "Follow live tail");
        assert.deepEqual(position(current.text(), "Live"), { ...live, total: 10 });
        await activate("button", "Expand message draft");
        assert.equal(
          renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
          draft,
        );
        assert.equal(current.sent.length, 0, "navigation never submits the draft");
      } finally {
        current.dispose();
      }
    });
  }
}

void test("workspace transcript keeps a paused reader through stream updates and explicit Live", async () => {
  const current = fixture();
  try {
    const live = position(current.text(), "Live");
    assert.equal(live.last, 10);
    assert.ok(live.first > 1, "the live window stays bounded");
    const size = live.last - live.first;
    const input = current.renderer.screen.getByRole("textbox", { name: "Message input" });
    assert.ok((await current.renderer.user.clickTarget(input)).ok);
    assert.ok((await current.renderer.user.text("keep my draft")).ok);
    await current.click("Earlier entries");
    assert.deepEqual(position(current.text(), "Reading"), {
      first: live.first - 1,
      last: live.last - 1,
      total: 10,
    });
    const keyboard = await current.renderer.user.keyboard({ key: "Enter" });
    assert.ok(keyboard.ok);
    assert.match(keyboard.value.command?.commandId ?? "", /^transcript\.earlier\./u);
    await current.idle();
    const anchored = live.first - 2;
    assert.deepEqual(position(current.text(), "Reading"), {
      first: anchored,
      last: anchored + size,
      total: 10,
    });
    const appended = capture("profile-work", "history-1", 12);
    await current.update({
      ...appended,
      snapshot: {
        ...appended.snapshot,
        transcript: appended.snapshot.transcript.map((entry) =>
          entry.id === "entry-5" ? { ...entry, content: "streamed anchor" } : entry,
        ),
      },
    });
    assert.deepEqual(position(current.text(), "Reading"), {
      first: anchored,
      last: anchored + size,
      total: 12,
    });
    assert.match(current.text(), /streamed anchor/u);
    assert.doesNotMatch(current.text(), /message-11/u);
    assert.match(current.text(), /keep my draft/u);
    assert.equal(current.sent.length, 0);
    await current.click("Follow live tail");
    assert.deepEqual(position(current.text(), "Live"), {
      first: 12 - size,
      last: 12,
      total: 12,
    });
    assert.match(current.text(), /message-11/u);
    await current.click("Stop");
    assert.equal(current.stops.length, 1);
    assert.equal(current.sent.length, 0);
    assert.equal(current.decisions.length, 0);
    assert.deepEqual(current.resyncs, []);
  } finally {
    current.dispose();
  }
});

void test("workspace shows the user's message only once the runtime admits it", async () => {
  const current = fixture();
  const submit = async (text: string) => {
    const input = current.renderer.screen.getByRole("textbox", { name: "Message input" });
    assert.ok((await current.renderer.user.clickTarget(input)).ok);
    assert.ok((await current.renderer.user.text(text)).ok);
    assert.ok((await current.renderer.user.keyboard({ key: "Enter" })).ok);
    await current.idle();
  };
  try {
    await submit("refused question");
    assert.equal(current.sent.length, 1);
    assert.doesNotMatch(current.text(), USER_HEADING);

    await submit("admitted question");
    assert.equal(current.sent.length, 2);
    assert.doesNotMatch(current.text(), USER_HEADING);
    const request = parseRpcEnvelope(current.sent[1] as Uint8Array);
    assert.equal(request.kind, "request");
    const submissionId = (request.params as { sequenceId: string }).sequenceId;
    const admitted = current.workspace.session.receiveEventFrames([
      new TextEncoder().encode(
        `${JSON.stringify({
          kind: "event",
          version: { major: 1, minor: 0 },
          identity: current.workspace.session.snapshot?.projection.identity,
          cursor: "1",
          event: {
            kind: "submission.accepted",
            clientId: "private-user",
            submissionId,
            disposition: "started",
            execution,
          },
        })}\n`,
      ),
    ]);
    assert.equal(admitted.status, "applied");
    await current.idle();
    assert.match(current.text(), USER_HEADING);
    assert.match(current.text(), /^[\s│]*admitted question[\s│]*$/mu);
    assert.doesNotMatch(current.text(), /refused question[\s│]*$/mu);
  } finally {
    current.dispose();
  }
});

void test("workspace refreshes transcript actions and refuses stale profile history and reconnect controls", async () => {
  const current = fixture();
  try {
    for (const replacement of [
      capture("profile-personal"),
      capture("profile-personal", "history-2"),
    ]) {
      await current.click("Earlier entries");
      const stale = current.retainTranscriptActions();
      assert.deepEqual(stale.map(([id]) => id.replace(/\.\d+$/u, "")).toSorted(), [
        "transcript.earlier",
        "transcript.later",
        "transcript.live",
        "transcript.older",
      ]);
      await current.update(replacement);
      const before = current.text();
      assert.equal(stale.length, 4, "all four transcript actions were retained");
      for (const [id, action] of stale) {
        assert.equal(current.registry.getHandler(id), undefined);
        await dispatchRefused(action, () => current.text());
      }
      await current.idle();
      assert.equal(current.text(), before);
      await current.click("Earlier entries");
      assert.match(current.text(), /Reading/u);
      await current.click("Follow live tail");
      assert.match(current.text(), /Live/u);
    }
    await current.click("Earlier entries");
    const stale = current.retainTranscriptActions();
    assert.deepEqual(stale.map(([id]) => id.replace(/\.\d+$/u, "")).toSorted(), [
      "transcript.earlier",
      "transcript.later",
      "transcript.live",
      "transcript.older",
    ]);
    current.workspace.session.setConnection("disconnected");
    current.workspace.session.setConnection("connected");
    await current.idle();
    const before = current.text();
    assert.equal(stale.length, 4, "all four transcript actions were retained");
    for (const [id, action] of stale) {
      assert.equal(current.registry.getHandler(id), undefined);
      await dispatchRefused(action, () => current.text());
    }
    await current.idle();
    assert.equal(current.text(), before);
    assert.match(before, /Reading/u);
    await current.click("Follow live tail");
    assert.match(current.text(), /Live/u);
    assert.equal(current.sent.length, 0);
    assert.deepEqual(current.resyncs, []);
  } finally {
    current.dispose();
  }
});

void test("workspace transcript navigation cannot displace a pending file decision", async () => {
  const current = fixture();
  try {
    const input = current.renderer.screen.getByRole("textbox", { name: "Message input" });
    assert.ok((await current.renderer.user.clickTarget(input)).ok);
    assert.ok((await current.renderer.user.text("draft during decision")).ok);
    await current.click("Earlier entries");
    const actions = Object.entries(current.workspace.actions).filter(([id]) =>
      id.startsWith("transcript."),
    );
    current.workspace.receiveNotification(
      encodeRpcNotification("runtime.approval.pending", {
        approvalId: "approval-1",
        approvalBinding: "binding-1",
        execution,
        principal: { kind: "model", provider: "responses", model: "fixture-model" },
        grantId: "grant-1",
        path: "notes.txt",
        resourcePath: "/workspace/notes.txt",
        operation: "replace",
        expectedRevision: "revision-1",
        replacementDigest: "digest-1",
        replacement: "after",
      }),
    );
    await current.idle();
    assert.ok(current.workspace.getPendingApproval());
    const before = current.text();
    for (const [, action] of actions) await action();
    await current.idle();
    assert.equal(current.text(), before);
    assert.equal(current.sent.length, 0);
    assert.equal(current.decisions.length, 0);
    assert.equal(current.stops.length, 0);
    await current.click("Deny this file replacement");
    assert.equal(current.decisions.length, 1);
    assert.equal(current.decisions[0]?.[1], "deny");
    await current.click("Session");
    assert.match(current.text(), /draft during decision/u);
    assert.match(current.text(), /Reading/u);
    await current.click("Follow live tail");
    assert.match(current.text(), /Live/u);
    assert.equal(current.sent.length, 0);
  } finally {
    current.dispose();
  }
});

for (const route of ["keyboard", "pointer", "Older"] as const) {
  void test(`older transcript history preserves the reader and bounds four pages via ${route}`, async () => {
    const requests: (string | undefined)[] = [];
    const gate: { release?: () => void } = {};
    const firstPage = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    const current = fixture("full", async (identity, profileId, cursor, limit) => {
      assert.equal(limit, 8);
      requests.push(cursor);
      const index = requests.length - 1;
      if (index === 0) await firstPage;
      return {
        identity,
        profileId,
        cursor: `page-${index}`,
        nextCursor: `page-${index + 1}`,
        entries: Array.from({ length: 8 }, (_, offset) => ({
          id: `historical-${index}-${offset}`,
          messageId: `removed-renderer-${index}-${offset}`,
          kind: "assistant" as const,
          content: `Generic historical message ${index}-${offset}`,
        })),
      };
    });
    const live = position(current.text(), "Live");
    const size = live.last - live.first;
    async function earlier() {
      if (route !== "keyboard") return current.click("Earlier entries");
      const target = current.renderer.screen.getByRole("button", { name: "Earlier entries" });
      for (
        let tabs = 0;
        tabs < 60 && current.renderer.screen.queryFocused() !== target.nodeId;
        tabs++
      )
        assert.ok((await current.renderer.user.keyboard({ key: "Tab" })).ok);
      assert.equal(current.renderer.screen.queryFocused(), target.nodeId);
      assert.ok((await current.renderer.user.keyboard({ key: "Enter" })).ok);
      await current.idle();
    }
    try {
      // The Older action's promise is the load itself, which stays held until the gate opens.
      let opening: Promise<void> | undefined;
      if (route === "Older") {
        opening = current.click("Load older history");
        await current.renderer.screen.waitForText(/Loading older history/u);
      } else for (let step = 0; step < live.first - 1; step++) await earlier();
      assert.equal(requests.length, 1);
      assert.match(current.text(), /Loading older history/u);
      const anchor = route === "Older" ? `message-${String(live.first - 1)}` : "message-0";
      assert.ok(current.text().includes(anchor));
      await current.update(capture("profile-work", "history-1", 12));
      assert.ok(current.text().includes(anchor), "streaming while paging retains the reader");
      assert.doesNotMatch(current.text(), /message-11/u);
      assert.ok(gate.release);
      gate.release?.();
      await opening;
      await current.renderer.screen.waitForText(/Saved history · generic text/u);
      assert.ok(current.text().includes(anchor), "prepend retains the reading anchor");
      for (let page = 1; page < 4; page++) {
        await current.click("Load older history");
        await current.renderer.screen.waitForText(/Saved history · generic text/u);
        assert.equal(requests.length, page + 1);
      }
      assert.deepEqual(requests, [undefined, "page-1", "page-2", "page-3"]);
      assert.match(current.text(), /Reading entry unavailable; nearest captured entry/u);
      await current.click("Earlier entries");
      assert.match(current.text(), /\/24\b/u, "only three eight-entry historical pages remain");
      assert.match(
        current.text(),
        /Generic historical message/u,
        "paged entries render inert generic text without an installed renderer",
      );
      assert.doesNotMatch(current.text(), /message-11/u);
      await current.click("Follow live tail");
      assert.deepEqual(position(current.text(), "Live"), {
        first: 12 - size,
        last: 12,
        total: 12,
      });
      assert.match(current.text(), /message-11/u);
      await current.update(capture("profile-work", "history-1", 13));
      assert.deepEqual(position(current.text(), "Live"), {
        first: 13 - size,
        last: 13,
        total: 13,
      });
      assert.match(current.text(), /message-12/u);
      assert.equal(current.sent.length, 0);
    } finally {
      gate.release?.();
      current.dispose();
    }
  });
}
