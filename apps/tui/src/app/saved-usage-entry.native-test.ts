import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UIActionHandler } from "@sytui/jsx";
import { testRender } from "@sytui/testing";
import { createElement } from "react";
import type { UIActionContext } from "sytui";
import {
  baseCommandId,
  detached,
  dispatchRefused,
  renderNodeSpied,
} from "../../../../tests/helpers/action-spy.ts";
import { sypiTheme } from "../presentation/theme.ts";
import { borrowRoot } from "../../../../tests/helpers/react-view.ts";
import {
  enterNativeWorkspace,
  waitForNativeWorkspace,
} from "../../../../tests/helpers/native-workspace.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  replayEventProjection,
  type LifecycleEvent,
} from "../../../../packages/protocol/src/event-contract.ts";
import {
  encodeRpcNotification,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type { UsageReadback } from "../../../../packages/runtime/src/usage/reported.ts";
import type {
  SavedSessionRequests,
  SavedSessionRequestPage,
} from "../../../../packages/runtime/src/usage/saved-requests.ts";
import {
  requestContributor,
  type ContributorReadback,
} from "../../../../packages/runtime/src/usage/contributors.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
import { runPrivateNativeApplication } from "../main.tsx";
import { flowText } from "../../../../tests/helpers/screen-text.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application.ts";
await prepareFullPresentation();

await prepareMinimalPresentation();

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function observeRead<T>(completion: Promise<T>) {
  let pending = true;
  const observed = completion.then(
    (value) => {
      pending = false;
      return { status: "fulfilled" as const, value };
    },
    (reason: unknown) => {
      pending = false;
      return { status: "rejected" as const, reason };
    },
  );
  return {
    completion,
    observed,
    get pending() {
      return pending;
    },
  };
}

async function settleRead(
  renderer: ReturnType<typeof testRender>,
  read: ReturnType<typeof observeRead>,
  expected: "fulfilled" | "rejected" = "fulfilled",
) {
  assert.equal((await read.observed).status, expected);
  // The current receipt and host continuations after peer settlement are microtask-only.
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok((await renderer.user.idle()).ok);
  assert.equal(renderer.native.acknowledgement.accepted, true);
}

const sseEvent = (value: Record<string, unknown>) =>
  `event: ${String(value["type"])}\ndata: ${JSON.stringify(value)}\n\n`;

async function selectSavedUsage(
  renderer: ReturnType<typeof testRender>,
  label: string,
  activate: (name: string) => Promise<void>,
  ready?: () => Promise<void>,
) {
  await activate("Usage");
  await ready?.();
  for (let page = 0; page < 4; page++) {
    if (flowText(renderer.screen.captureText()).includes(label)) {
      await activate("Open request");
      return;
    }
    await activate("Next");
  }
  assert.fail(`Saved request not offered: ${label}`);
}

void test(
  "saved native request usage survives private runtime reopen without replay",
  { timeout: 80_000 },
  async () => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-saved-usage-"));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    let providerCalls = 0;
    const provider: PrivateRuntimeProvider = {
      kind: "responses",
      label: "Offline saved usage",
      credentialReference: "saved-usage-test-credential",
      modelReference: "saved-usage-test-model",
      selection: {
        accountId: "saved-usage-test-account",
        apiKey: "synthetic-offline-key",
        model: "saved-usage-test-model",
      },
      fetcher: async () => {
        providerCalls++;
        if (providerCalls === 2)
          return new Response(
            `event: response.failed\ndata: ${JSON.stringify({ type: "response.failed", response_id: "failed-saved-response", response: { id: "failed-saved-response", status: "failed", error: { code: "offline_failure", message: "Offline failure without usage." } } })}\n\n`,
            { headers: { "content-type": "text/event-stream" } },
          );
        assert.equal(providerCalls, 1, "reopening or inspecting must not replay provider effects");
        const item = {
          id: "saved-message",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: "Durably saved reply." }],
        };
        return new Response(
          [
            sseEvent({
              type: "response.output_item.added",
              response_id: "saved-response",
              output_index: 0,
              item: { ...item, status: "in_progress", content: [] },
            }),
            sseEvent({
              type: "response.output_text.delta",
              response_id: "saved-response",
              item_id: item.id,
              output_index: 0,
              content_index: 0,
              delta: "Durably saved reply.",
            }),
            sseEvent({
              type: "response.output_text.done",
              response_id: "saved-response",
              item_id: item.id,
              output_index: 0,
              content_index: 0,
              text: "Durably saved reply.",
            }),
            sseEvent({
              type: "response.output_item.done",
              response_id: "saved-response",
              output_index: 0,
              item,
            }),
            sseEvent({
              type: "response.completed",
              response_id: "saved-response",
              response: {
                id: "saved-response",
                status: "completed",
                output: [item],
                usage: {
                  input_tokens: 17,
                  output_tokens: 0,
                  total_tokens: 17,
                  input_tokens_details: { cached_tokens: 5 },
                },
              },
            }),
          ].join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    };
    let completedId = "";
    let failedId = "";
    let credentialPath = "";
    let socketPath = "";
    let savedIdentity: unknown;
    const launch = (reopened: boolean) =>
      runPrivateNativeApplication({
        stateDirectory,
        workspaceDirectory,
        provider,
        grants: [],
        runUi: async (workspace, runtime) => {
          assert.ok(runtime);
          if (reopened)
            assert.equal(
              runtime.credentialPaths.user,
              credentialPath,
              "reopen uses the same persisted private user credential path",
            );
          credentialPath = runtime.credentialPaths.user;
          socketPath = runtime.socketPath;
          // The application owns disposal; the renderer only detaches its native view.
          const renderer = testRender(borrowRoot(workspace.source), {
            theme: sypiTheme(),
            viewport: { columns: 140, rows: 48 },
            actionRegistry: workspace.source.actionRegistry,
          });
          await enterNativeWorkspace(workspace, renderer);
          const capture = () => flowText(renderer.screen.captureText());
          async function waitFor(predicate: () => boolean, label: string) {
            await waitForNativeWorkspace(workspace, renderer, predicate, label);
          }
          async function enter(name: string): Promise<void> {
            if (name.startsWith("Usage · ")) {
              await selectSavedUsage(renderer, name, enter, () =>
                waitFor(
                  () => !capture().includes("Reading saved request metadata"),
                  "saved request metadata",
                ),
              );
              return;
            }
            const target = renderer.screen.getByRole("button", { name });
            for (
              let step = 0;
              step < 64 && renderer.screen.queryFocused() !== target.nodeId;
              step++
            )
              assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
            assert.ok(target.nodeId);
            renderer.screen.assertFocus(target.nodeId);
            assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
            assert.ok((await renderer.user.idle()).ok);
            assert.equal(renderer.native.acknowledgement.accepted, true);
          }
          try {
            await renderer.user.idle();
            assert.equal(renderer.native.acknowledgement.accepted, true);
            const initial = workspace.session.snapshot;
            assert.ok(initial);
            if (!reopened) {
              savedIdentity = initial.projection.identity;
              for (const outcome of ["completed", "failed"] as const) {
                const previous = new Set(
                  workspace.session.snapshot?.projection.submissions.map(
                    (entry) => entry.submissionId,
                  ),
                );
                assert.ok(
                  (
                    await renderer.user.clickTarget(
                      renderer.screen.getByRole("textbox", { name: "Message input" }),
                    )
                  ).ok,
                );
                assert.ok((await renderer.user.text(`Offline ${outcome} receipt request.`)).ok);
                assert.ok((await renderer.user.idle()).ok);
                const submitted = await renderer.user.clickTarget(
                  renderer.screen.getByRole("button", { name: "send" }),
                );
                assert.ok(submitted.ok);
                assert.ok(submitted.value.command);
                assert.equal(submitted.value.pointer?.activated, true);
                await waitFor(
                  () =>
                    Boolean(
                      workspace.session.snapshot?.projection.submissions.some(
                        (entry) => !previous.has(entry.submissionId) && entry.terminal === outcome,
                      ),
                    ) &&
                    renderer.screen.getByRole("button", { name: "send" }).node?.state.disabled ===
                      false,
                  `${outcome} saved submission`,
                );
                const submission = workspace.session.snapshot?.projection.submissions.find(
                  (entry) => !previous.has(entry.submissionId) && entry.terminal === outcome,
                );
                assert.ok(submission);
                if (outcome === "completed") completedId = submission.submissionId;
                else failedId = submission.submissionId;
              }
              assert.equal(providerCalls, 2);
            } else {
              assert.deepEqual(initial.projection.identity, savedIdentity);
              assert.ok(
                initial.projection.submissions.every(
                  (entry) => entry.submissionId !== completedId && entry.submissionId !== failedId,
                ),
                "saved display history must not revive historical execution authority",
              );
              assert.equal(
                renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
                true,
              );
              assert.ok(
                initial.transcript.some(
                  (entry) => entry.kind === "assistant" && entry.content === "Durably saved reply.",
                ),
              );
              assert.equal(providerCalls, 2, "startup must not automatically resume or replay");
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("textbox", { name: "Message input" }),
                  )
                ).ok,
              );
              assert.ok((await renderer.user.text("Keep this unsent draft.")).ok);
              const beforeHistory = JSON.stringify(workspace.session.snapshot?.projection);
              const beforeTranscript = JSON.stringify(workspace.session.snapshot?.transcript);
              await enter(`Usage · saved request ${completedId}`);
              assert.equal(providerCalls, 2, "catalog selection never replays provider requests");
              assert.equal(
                renderer.screen.getByRole("button", { name: "Stop current task" }).node?.state
                  .disabled,
                true,
              );
              assert.ok(
                !capture().includes("Input tokens: 17"),
                "opening alone does not refresh saved evidence",
              );
              await enter("Refresh");
              await waitFor(
                () => capture().includes("Input tokens: 17"),
                "durable completed usage",
              );
              assert.match(
                capture(),
                /Provider-reported native-request and auxiliary usage · not whole-system spend/u,
              );
              assert.match(capture(), /Output tokens: 0/u);
              assert.match(capture(), /Cached input tokens: 5/u);
              assert.match(capture(), /Reasoning output tokens: unknown/u);
              assert.match(capture(), /API prices\/spend and context capacity: unavailable/u);
              await enter("Close");
              await enter(`Usage · saved request ${failedId}`);
              assert.equal(providerCalls, 2);
              await enter("Refresh");
              await waitFor(() => capture().includes("outcome: failed"), "durable failed usage");
              assert.match(capture(), /Input tokens: unknown/u);
              assert.ok(!capture().includes("Input tokens: 17"));
              await enter("Close");
              assert.equal(
                renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
                "Keep this unsent draft.",
              );
              assert.equal(JSON.stringify(workspace.session.snapshot?.projection), beforeHistory);
              assert.equal(
                JSON.stringify(workspace.session.snapshot?.transcript),
                beforeTranscript,
              );
              assert.equal(
                renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
                true,
              );
              assert.equal(providerCalls, 2, "saved reads must never replay provider requests");
            }
          } finally {
            assert.ok(renderer.dispose().ok);
          }
        },
      });
    try {
      await launch(false);
      assert.ok(
        socketPath && !existsSync(socketPath),
        "first runtime must close before reopening its state",
      );
      await launch(true);
      assert.ok(!existsSync(socketPath), "reopened runtime releases its socket");
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

const identity = { runtimeId: "runtime", historyId: "history", sessionId: "work" };
const execution = {
  profileId: "work",
  runId: "run",
  generation: "generation",
  configRevision: "revision",
};
/** A mounted handler together with the context it was last dispatched with. */
interface CapturedAction {
  readonly handler: UIActionHandler;
  readonly input: UIActionContext;
}

/** Every saved-usage read a fixture has issued. */
interface ReadLedger {
  readonly requests: readonly unknown[];
  readonly inspections: readonly unknown[];
  readonly pageRequests: readonly unknown[];
  readonly catalogRequests: readonly unknown[];
}

/** Replays a captured dispatch the way a late caller would; the owner must refuse it and read nothing. */
const replay = (f: ReadLedger, action: CapturedAction, input: UIActionContext = action.input) =>
  dispatchRefused(
    () => action.handler(input),
    () => [
      f.requests.length,
      f.inspections.length,
      f.pageRequests.length,
      f.catalogRequests.length,
    ],
  );

const wire = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value)}\n`);

// Each outcome owns and retires its native renderer within the per-case deadline.
for (const outcome of ["failed", "cancelled"] as const) {
  void test(
    `workspace explicitly reopens ${outcome} submissions and inspects saved contributors`,
    { timeout: 60_000 },
    async (t) => {
      const f = fixture(outcome);
      t.after(() => f.dispose());
      await f.renderer.user.idle();
      await f.click(`Usage · ${outcome} request first`);
      assert.equal(f.requests.length + f.inspections.length, 0, "opening never reads implicitly");
      await f.click("Refresh");
      assert.deepEqual(f.requests, [{ profileId: "work", submissionId: "first" }]);
      await f.click("Inspect");
      assert.deepEqual(f.inspections, [{ profileId: "work", submissionId: "first" }]);
      assert.match(f.capture(), /sourceId: unknown/u);
      assert.match(f.capture(), /not content-integrity proof/u);
      const stale = f.capturedInspect;
      assert.ok(stale);
      await f.click("Close");
      const before = f.inspections.length;
      await replay(f, stale);
      assert.equal(f.inspections.length, before, "old native input cannot inspect hidden evidence");
      await f.click(`Usage · ${outcome} request first`);
      await replay(f, stale);
      assert.equal(f.inspections.length, before, "replaced owner cannot inspect");
      await f.click("Inspect");
      assert.equal(f.inspections.length, before + 1, "current permitted control still reads");
      const retired = f.capturedInspect;
      assert.ok(retired);
      f.event({
        kind: "submission.accepted",
        clientId: "usage-client",
        submissionId: "later-active",
        disposition: "started",
        execution: { ...execution, runId: "later-active-run" },
      });
      await f.renderer.user.idle();
      const beforeRetired = f.inspections.length;
      await replay(f, retired);
      assert.equal(
        f.inspections.length,
        beforeRetired,
        "replaced registry owner cannot inspect a live view",
      );
      const entered = deferred<void>();
      const result = deferred<ContributorReadback>();
      f.setContributorResponse(() => {
        entered.resolve();
        return result.promise;
      });
      const pending = f.click("Inspect");
      await entered.promise;
      await pending;
      const held = f.contributorReads.at(-1);
      assert.ok(held?.pending);
      await f.click("Close");
      assert.equal(f.renderer.screen.queryByRole("button", { name: "Close" }), null);
      assert.ok(held.pending, "Close precedes the contributor response");
      result.resolve({
        identity,
        profileId: "work",
        submissionId: "first",
        status: "available",
        requests: [
          {
            effectId: "late-host-structure",
            intentSequence: "2",
            status: "available",
            contributors: [requestContributor("user-message", "responses", 0)],
          },
        ],
      });
      await settleRead(f.renderer, held);
      assert.ok(!f.capture().includes("late-host-structure"));
      assert.equal(f.submitted, 0);
    },
  );
}
function fixture(
  completed: boolean | "failed" | "cancelled" = true,
  supported = true,
  options: { minimal?: boolean; active?: boolean; savedRequests?: boolean; paged?: boolean } = {},
) {
  const activeExecution = { ...execution, runId: "unrelated-current-run" };
  const stops: Parameters<RemoteProfilePeer["stopSession"]>[] = [];
  let decisions = 0;
  const frame = wire({
    kind: "snapshot",
    version: { major: 1, minor: 0 },
    identity,
    cursor: "0",
    state: {
      submissions: [
        {
          clientId: "usage-client",
          submissionId: "first",
          disposition: "started",
          execution,
          terminal: typeof completed === "string" ? completed : completed ? "completed" : null,
        },
        ...(options.active
          ? [
              {
                clientId: "usage-client",
                submissionId: "unrelated-current-task",
                disposition: "started",
                execution: activeExecution,
                terminal: null,
              },
            ]
          : []),
      ],
      completedStreams: [],
      waitingApprovals: [],
      runtime: "quiescent",
    },
    recent: [],
  });
  const projected = replayEventProjection(frame, []);
  assert.equal(projected.status, "applied");
  if (projected.status !== "applied") throw new Error("invalid saved usage fixture");
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "work",
        {
          status: "available",
          definition: {
            id: "work",
            displayName: "Work",
            revision: "revision",
            sections: {},
          },
        },
      ],
    ]),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "builtin",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  const requests: { profileId: string; submissionId: string }[] = [];
  const inspections: { profileId: string; submissionId: string }[] = [];
  const catalogRequests: string[] = [];
  const usageReads: ReturnType<typeof observeRead>[] = [];
  const contributorReads: ReturnType<typeof observeRead>[] = [];
  const catalogReads: ReturnType<typeof observeRead>[] = [];
  const pageRequests: { profileId: string; cursor?: string }[] = [];
  const pageReads: ReturnType<typeof observeRead>[] = [];
  let pageResponse = async (
    _profileId: string,
    cursor?: string,
  ): Promise<SavedSessionRequestPage> => ({
    identity,
    profileId: "work",
    cursor: cursor ?? "newest-page",
    nextCursor: cursor !== "older-page" ? "older-page" : null,
    metadataTiming: "current-records",
    requests:
      cursor !== "older-page"
        ? Array.from({ length: 64 }, (_, index) => ({
            submissionId: `retained-${67 - index}`,
            admissionSequence: String(67 - index),
            recovery: "completed" as const,
            viewStatus: "completed" as const,
          }))
        : [
            {
              submissionId: "older-failed",
              admissionSequence: "3",
              recovery: "terminal",
              viewStatus: "provider-failed",
            },
            {
              submissionId: "older-cancelled",
              admissionSequence: "2",
              recovery: "terminal",
              viewStatus: null,
            },
            {
              submissionId: "older-no-view",
              admissionSequence: "1",
              recovery: "outcome-unknown",
              viewStatus: null,
            },
          ],
  });
  let catalogResponse = async (profileId: string): Promise<SavedSessionRequests> => ({
    identity,
    profileId,
    truncated: false,
    requests: [
      {
        submissionId: "archived-request",
        admissionSequence: "1",
        recovery: "completed",
        viewStatus: "provider-failed",
      },
    ],
  });
  let contributorResponse = async (
    profileId: string,
    submissionId: string,
  ): Promise<ContributorReadback> => ({
    identity,
    profileId,
    submissionId,
    status: "available",
    requests: [
      {
        effectId: "saved-structure",
        intentSequence: "1",
        status: "available",
        contributors: [requestContributor("user-message", "responses", 0)],
      },
    ],
  });
  let submitted = 0;
  let response = async (profileId: string, submissionId: string): Promise<UsageReadback> => ({
    identity,
    profileId,
    submissionId,
    status: "available",
    calls: [
      {
        effectId: `receipt-${submissionId}`,
        resultSequence: "4",
        outcome: "completed",
        usageStatus: "available",
        call: {
          provider: "responses",
          request: 1,
          inputTokens: 120,
          outputTokens: 20,
          totalTokens: 140,
          cachedInputTokens: 100,
          reasoningOutputTokens: null,
        },
      },
    ],
  });
  const remote = createRemoteProfilePeer({
    onFrame: () => () => {},
    close: async () => {},
    sendFrame: async (outgoing) => {
      const request = parseRpcEnvelope(outgoing);
      assert.equal(request.kind, "request");
      if (request.kind !== "request") throw new Error("expected usage request");
      assert.ok(
        request.method === "client.session.usage.get" ||
          request.method === "client.session.contributors.get" ||
          (options.savedRequests && request.method === "client.session.usage.requests.list") ||
          (options.paged && request.method === "client.session.usage.requests.page"),
      );
      const params = request.params as Record<string, unknown>;
      assert.equal(typeof params["profileId"], "string");
      const profileId = String(params["profileId"]);
      if (request.method === "client.session.usage.requests.page") {
        assert.deepEqual(
          Object.keys(params).toSorted(),
          params["cursor"] === undefined ? ["profileId"] : ["cursor", "profileId"],
        );
        const cursor = params["cursor"] as string | undefined;
        pageRequests.push({ profileId, ...(cursor === undefined ? {} : { cursor }) });
        const result = await pageResponse(profileId, cursor);
        return encodeRpcResponse(request.id, {
          result: JSON.parse(JSON.stringify(result)) as ControlObject,
        });
      }
      if (request.method === "client.session.usage.requests.list") {
        assert.deepEqual(Object.keys(params), ["profileId"]);
        catalogRequests.push(profileId);
        const result = await catalogResponse(profileId);
        return encodeRpcResponse(request.id, {
          result: JSON.parse(JSON.stringify(result)) as ControlObject,
        });
      }
      assert.equal(typeof params["submissionId"], "string");
      const submissionId = String(params["submissionId"]);
      const inspect = request.method === "client.session.contributors.get";
      (inspect ? inspections : requests).push({ profileId, submissionId });
      const result = await (inspect
        ? contributorResponse(profileId, submissionId)
        : response(profileId, submissionId));
      return encodeRpcResponse(request.id, {
        result: JSON.parse(JSON.stringify(result)) as ControlObject,
      });
    },
  });
  const readCatalog = remote.getSavedSessionRequests?.bind(remote);
  if (options.savedRequests) assert.ok(readCatalog);
  const workspace = createClientWorkspace({
    initialSnapshotFrame: frame,
    initialSnapshot: {
      connection: "connected",
      profile: { id: "work", label: "Work" },
      projection: projected.projection,
      transcript: [],
    },
    ...(options.minimal ? { presentationMode: "minimal" as const } : {}),
    ...(options.active
      ? {
          initialStopTarget: {
            identity,
            submissionId: "unrelated-current-task",
            execution: activeExecution,
            status: "active" as const,
          },
          approvalPeer: {
            decideApproval: async () => {
              decisions++;
            },
            stopSession: async (...args: Parameters<RemoteProfilePeer["stopSession"]>) => {
              stops.push(args);
            },
          },
        }
      : {}),
    profilePeer: {
      ...(options.paged
        ? {
            pageSavedSessionRequests: (owner: typeof identity, cursor?: string) => {
              assert.deepEqual(owner, identity);
              if (!remote.pageSavedSessionRequests) throw new Error("paged reader unavailable");
              const completion = remote.pageSavedSessionRequests(owner, cursor);
              pageReads.push(observeRead(completion));
              return completion;
            },
          }
        : {}),
      ...createProfileEditorPeer(catalog, "saved-usage-test"),
      ...(remote.getAdmissionMetadata
        ? { getAdmissionMetadata: remote.getAdmissionMetadata.bind(remote) }
        : {}),
      ...(remote.pageSessionCatalog
        ? { pageSessionCatalog: remote.pageSessionCatalog.bind(remote) }
        : {}),
      ...(remote.getSessionMetadata
        ? { getSessionMetadata: remote.getSessionMetadata.bind(remote) }
        : {}),
      ...(remote.updateSessionMetadata
        ? { updateSessionMetadata: remote.updateSessionMetadata.bind(remote) }
        : {}),
      ...(remote.pageRecordedSessions
        ? { pageRecordedSessions: remote.pageRecordedSessions.bind(remote) }
        : {}),
      async listReportedModels(): Promise<never> {
        throw new Error("saved usage must not request reported models");
      },
      ...(supported
        ? {
            getSessionUsage: (profileId: string, submissionId: string) => {
              const completion = remote.getSessionUsage(profileId, submissionId);
              usageReads.push(observeRead(completion));
              return completion;
            },
            getSessionContributors: (profileId: string, submissionId: string) => {
              const completion = remote.getSessionContributors(profileId, submissionId);
              contributorReads.push(observeRead(completion));
              return completion;
            },
          }
        : {}),
      ...(options.savedRequests && readCatalog
        ? {
            getSavedSessionRequests: (profileId: string) => {
              const completion = readCatalog.call(remote, profileId);
              catalogReads.push(observeRead(completion));
              return completion;
            },
          }
        : {}),
    },
    requestResync: (reason) => {
      throw new Error(reason);
    },
    requestCommandResync: (reason) => {
      throw new Error(reason);
    },
    sendFrame: async () => {
      submitted++;
    },
  });
  let captured: CapturedAction | undefined;
  let capturedInspect: CapturedAction | undefined;
  let capturedUsage: CapturedAction | undefined;
  let capturedOpen: CapturedAction | undefined;
  let holdOpen = false;
  let replayUsageOnClose = false;
  let closeReplays = 0;
  let renderer: ReturnType<typeof testRender>;
  let registry: ReturnType<typeof renderNodeSpied>["registry"];
  // Held reads must not stall the renderer's serialized dispatch queue.
  const detach = detached("savedUsage.refresh", "savedUsage.inspect", "savedUsage.select.open");
  try {
    ({ renderer, registry } = renderNodeSpied(
      createElement(workspace.Frame),
      {
        viewport:
          options.minimal || options.paged ? { columns: 80, rows: 24 } : { columns: 180, rows: 45 },
        actions: workspace.actions,
      },
      (boundId, handler) => {
        const commandId = baseCommandId(boundId);
        if (
          commandId !== "savedUsage.refresh" &&
          commandId !== "savedUsage.inspect" &&
          commandId !== "workspace.saved-usage" &&
          commandId !== "savedUsage.select.close" &&
          commandId !== "savedUsage.select.open"
        )
          return detach(boundId, handler);
        return detach(boundId, (input) => {
          const action = { handler, input };
          if (commandId === "savedUsage.inspect") capturedInspect = action;
          else if (commandId === "savedUsage.refresh") captured = action;
          if (commandId === "savedUsage.select.open") {
            capturedOpen = action;
            if (holdOpen) {
              holdOpen = false;
              return;
            }
          }
          if (commandId === "savedUsage.select.close" && replayUsageOnClose) {
            replayUsageOnClose = false;
            const nativeOpener = capturedUsage;
            assert.ok(nativeOpener);
            const beforeRequests = catalogRequests.length;
            const result = handler(input);
            // The root refuses the retired opener; any other failure stays unhandled.
            void Promise.resolve(nativeOpener.handler(nativeOpener.input)).catch(
              (error: unknown) => {
                if (
                  !(
                    error instanceof Error &&
                    Reflect.get(error, "code") === "react-adapter-disposed"
                  )
                )
                  throw error;
              },
            );
            assert.equal(
              catalogRequests.length,
              beforeRequests,
              "Close revokes the current native opener before render or paint",
            );
            closeReplays++;
            return result;
          }
          if (commandId === "workspace.saved-usage") capturedUsage = action;
          return handler(input);
        });
      },
    ));
  } catch (cause) {
    workspace.dispose();
    throw cause;
  }
  let cursor = 0;
  return {
    workspace,
    renderer,
    registry,
    requests,
    inspections,
    usageReads,
    contributorReads,
    catalogRequests,
    catalogReads,
    pageRequests,
    pageReads,
    setPageResponse(next: typeof pageResponse) {
      pageResponse = next;
    },
    get capturedOpen() {
      return capturedOpen;
    },
    holdNextOpen() {
      holdOpen = true;
    },
    frame,
    setCatalogResponse(next: typeof catalogResponse) {
      catalogResponse = next;
    },
    stops,
    activeExecution,
    get decisions() {
      return decisions;
    },
    setContributorResponse(next: typeof contributorResponse) {
      contributorResponse = next;
    },
    get submitted() {
      return submitted;
    },
    get captured() {
      return captured;
    },
    get capturedInspect() {
      return capturedInspect;
    },
    get capturedUsage() {
      return capturedUsage;
    },
    replayUsageOnNextClose() {
      replayUsageOnClose = true;
    },
    get closeReplays() {
      return closeReplays;
    },
    setResponse(next: typeof response) {
      response = next;
    },
    capture: () => flowText(renderer.screen.captureText()),
    async click(name: string): Promise<void> {
      if (name.startsWith("Usage · ")) {
        await selectSavedUsage(renderer, name, (next) => this.click(next));
        return;
      }
      const receipt = await renderer.user.clickTarget(
        renderer.screen.getByRole("button", { name }),
      );
      assert.ok(receipt.ok, `${name} click failed`);
      assert.ok((await renderer.user.idle()).ok);
      assert.equal(renderer.native.acknowledgement.accepted, true);
    },
    async enter(name: string): Promise<void> {
      const target = renderer.screen.getByRole("button", { name });
      for (let step = 0; step < 64 && renderer.screen.queryFocused() !== target.nodeId; step++)
        assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
      assert.ok(target.nodeId);
      renderer.screen.assertFocus(target.nodeId);
      assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
      assert.ok((await renderer.user.idle()).ok);
      assert.equal(renderer.native.acknowledgement.accepted, true);
    },
    event(event: LifecycleEvent) {
      assert.equal(
        workspace.session.receiveEventFrames([
          wire({
            kind: "event",
            version: { major: 1, minor: 0 },
            identity,
            cursor: String(++cursor),
            event,
          }),
        ]).status,
        "applied",
      );
    },
    dispose() {
      renderer.dispose();
      workspace.dispose();
    },
  };
}

void test(
  "workspace saved usage captures a completed request and reads only on explicit Refresh",
  { timeout: 60_000 },
  async (t) => {
    const f = fixture();
    t.after(() => f.dispose());
    await f.renderer.user.idle();
    assert.equal(f.renderer.native.acknowledgement.accepted, true);
    await f.click("Usage");
    assert.ok(
      !f.capture().includes("latest completed"),
      "snapshot order does not prove completion order",
    );
    await f.click("Close");
    await f.click("Usage · completed request first");
    assert.equal(f.requests.length, 0);
    f.event({
      kind: "submission.accepted",
      clientId: "usage-client",
      submissionId: "second",
      disposition: "started",
      execution: { ...execution, runId: "second-run" },
    });
    f.event({
      kind: "submission.terminal",
      clientId: "usage-client",
      submissionId: "second",
      outcome: "completed",
    });
    await f.renderer.user.idle();
    await f.click("Refresh");
    assert.deepEqual(f.requests, [{ profileId: "work", submissionId: "first" }]);
    assert.match(f.capture(), /receipt-first/u);
    assert.match(f.capture(), /Input tokens: 120/u);
    assert.match(f.capture(), /Reasoning output tokens: unknown/u);
    assert.match(f.capture(), /API prices\/spend and context capacity: unavailable/u);
    await f.click("Close");
    await f.click("Usage · latest completed request second");
    await f.click("Refresh");
    assert.equal(f.requests[1]?.submissionId, "second");
    assert.equal(f.submitted, 0);
  },
);

void test(
  "workspace saved usage follows terminal order rather than admission order",
  { timeout: 60_000 },
  async (t) => {
    const f = fixture(false);
    t.after(() => f.dispose());
    f.event({
      kind: "submission.accepted",
      clientId: "usage-client",
      submissionId: "second",
      disposition: "started",
      execution: { ...execution, runId: "second-run" },
    });
    f.event({
      kind: "submission.terminal",
      clientId: "usage-client",
      submissionId: "second",
      outcome: "completed",
    });
    f.event({
      kind: "submission.terminal",
      clientId: "usage-client",
      submissionId: "first",
      outcome: "completed",
    });
    await f.renderer.user.idle();
    await f.click("Usage · latest completed request first");
    await f.click("Refresh");
    assert.equal(f.requests[0]?.submissionId, "first");
    assert.equal(f.submitted, 0);
  },
);

void test(
  "workspace saved usage rejects stale hidden and changed-scope reads with a current permitted control",
  { timeout: 60_000 },
  async (t) => {
    const f = fixture();
    t.after(() => f.dispose());
    await f.renderer.user.idle();
    await f.click("Usage · completed request first");
    await f.click("Refresh");
    assert.ok(f.captured);
    const stale = f.captured;
    await replay(f, stale, { ...stale.input, nodeId: "foreign-entry" });
    assert.equal(f.requests.length, 1, "foreign action targets cannot read saved usage");
    await f.click("Close");
    await replay(f, stale);
    assert.equal(f.requests.length, 1);
    await f.click("Usage · completed request first");
    await replay(f, stale);
    assert.equal(f.requests.length, 1);
    await f.click("Refresh");
    assert.equal(f.requests.length, 2);
    const snapshot = f.workspace.session.snapshot;
    assert.ok(snapshot);
    assert.equal(
      f.workspace.session.updateRuntimeSnapshot({
        ...snapshot,
        profile: { id: "different", label: "Different" },
      }).status,
      "applied",
    );
    await replay(f, stale);
    assert.equal(f.requests.length, 2);
    await f.renderer.user.idle();
    assert.ok(!f.capture().includes("receipt-first"));
    assert.match(f.capture(), /Usage unavailable/u);
    assert.equal(f.workspace.session.updateRuntimeSnapshot(snapshot).status, "applied");
    await f.renderer.user.idle();
    await f.click("Usage · completed request first");
    await f.click("Refresh");
    assert.equal(f.requests.length, 3);
    f.workspace.disconnect();
    await replay(f, stale);
    assert.equal(f.requests.length, 3);
    await f.renderer.user.idle();
    assert.ok(!f.capture().includes("receipt-first"));
    assert.equal(f.submitted, 0);
  },
);

void test(
  "workspace saved usage is unavailable without completed profile evidence or peer support",
  { timeout: 60_000 },
  async (t) => {
    for (const f of [fixture(false), fixture(true, false)]) {
      t.after(() => f.dispose());
      await f.renderer.user.idle();
      assert.match(f.capture(), /Usage unavailable/u);
      const entry = f.renderer.screen.getByRole("button", {
        name: f.capture().includes("unsupported peer")
          ? "Usage unavailable · unsupported peer"
          : "Usage unavailable · no completed request",
      });
      await f.renderer.user.clickTarget(entry);
      await f.renderer.user.idle();
      assert.equal(f.requests.length, 0);
      assert.ok(!f.capture().includes("Refresh to inspect"));
    }
  },
);

void test(
  "workspace saved usage fences pending receipts on history navigation and disposal",
  { timeout: 60_000 },
  async (t) => {
    for (const boundary of ["history", "navigation", "disposal"] as const) {
      const f = fixture();
      t.after(() => f.dispose());
      await f.renderer.user.idle();
      await f.click("Usage · completed request first");
      await f.click("Refresh");
      assert.equal(f.requests.length, 1);
      assert.ok(f.captured);
      const stale = f.captured;
      let deliver: ((value: UsageReadback) => void) | undefined;
      let entered: (() => void) | undefined;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      f.setResponse(() => {
        entered?.();
        return new Promise((resolve) => {
          deliver = resolve;
        });
      });
      const pending = f.click("Refresh");
      await started;
      await pending;
      const held = f.usageReads.at(-1);
      assert.ok(held?.pending);
      if (boundary === "history") {
        const snapshot = f.workspace.session.snapshot;
        assert.ok(snapshot);
        const nextFrame = wire({
          kind: "snapshot",
          version: { major: 1, minor: 0 },
          identity: { ...identity, historyId: "different-history" },
          cursor: "0",
          state: {
            submissions: snapshot.projection.submissions,
            completedStreams: [],
            waitingApprovals: [],
            runtime: "quiescent",
          },
          recent: [],
        });
        const next = replayEventProjection(nextFrame, []);
        assert.equal(next.status, "applied");
        if (next.status !== "applied") throw new Error("invalid changed history");
        f.workspace.updateSnapshot(
          { ...snapshot, projection: next.projection },
          nextFrame,
          undefined,
          undefined,
        );
      } else if (boundary === "navigation") {
        await f.workspace.actions["workspace.profiles"]?.();
      } else {
        f.workspace.dispose();
      }
      assert.ok((await f.renderer.user.idle()).ok);
      assert.equal(f.registry.getHandler("savedUsage.refresh"), undefined);
      if (boundary !== "disposal")
        assert.equal(f.renderer.screen.queryByRole("button", { name: "Close" }), null);
      assert.ok(held.pending, `${boundary} precedes the receipt response`);
      assert.ok(deliver);
      deliver({
        identity,
        profileId: "work",
        submissionId: "first",
        status: "available",
        calls: [
          {
            effectId: "late-receipt",
            resultSequence: "5",
            outcome: "completed",
            usageStatus: "available",
            call: {
              provider: "responses",
              request: 1,
              inputTokens: 1,
              outputTokens: 1,
              totalTokens: 2,
              cachedInputTokens: null,
              reasoningOutputTokens: null,
            },
          },
        ],
      });
      await settleRead(f.renderer, held);
      await replay(f, stale);
      await f.renderer.user.idle();
      assert.equal(f.requests.length, 2);
      assert.ok(!f.capture().includes("late-receipt"));
      assert.equal(f.submitted, 0);
    }
  },
);

void test(
  "workspace saved usage pending receipts cannot survive file or command approval preemption",
  { timeout: 60_000 },
  async (t) => {
    for (const kind of ["file", "command"] as const) {
      const f = fixture();
      t.after(() => f.dispose());
      await f.renderer.user.idle();
      await f.click("Usage · completed request first");
      await f.click("Refresh");
      assert.equal(f.requests.length, 1, "permitted usage RPC before preemption");
      assert.ok(f.captured);
      const stale = f.captured;
      let deliver: ((value: UsageReadback) => void) | undefined;
      let entered: (() => void) | undefined;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      f.setResponse(() => {
        entered?.();
        return new Promise((resolve) => {
          deliver = resolve;
        });
      });
      const pending = f.click("Refresh");
      await started;
      await pending;
      const held = f.usageReads.at(-1);
      assert.ok(held?.pending);
      if (kind === "file") {
        f.workspace.receiveNotification(
          encodeRpcNotification("runtime.approval.pending", {
            approvalId: "file-approval",
            approvalBinding: "binding",
            operation: "edit",
            principal: { kind: "model", provider: "responses", model: "synthetic" },
            execution,
            grantId: "grant",
            path: "/synthetic/file",
            resourcePath: "/synthetic/file",
            expectedRevision: "before",
            replacementDigest: "after",
            replacement: "synthetic replacement",
          }),
        );
      } else {
        f.workspace.receiveNotification(
          encodeRpcNotification("runtime.command.approval.pending", {
            approvalId: "command-approval",
            callId: "call",
            execution,
            mode: "always-ask",
            reason: "explicit decision",
            action: { executable: "synthetic", argv: [], cwd: "/synthetic", environment: [] },
            bindings: {
              action: "action",
              context: "context",
              policy: "policy",
              decision: "decision",
            },
            rationale: "synthetic command",
            grantId: "grant",
          }),
        );
      }
      assert.ok((await f.renderer.user.idle()).ok);
      assert.match(
        f.capture(),
        kind === "file"
          ? /Review the requested file change/u
          : /Review this exact command request/u,
      );
      assert.ok(!f.capture().includes("Saved usage receipts"));
      assert.equal(f.registry.getHandler("savedUsage.refresh"), undefined);
      assert.ok(held.pending, `${kind} approval precedes the receipt response`);
      assert.ok(deliver);
      deliver({ identity, profileId: "work", submissionId: "first", status: "unknown", calls: [] });
      await settleRead(f.renderer, held);
      await replay(f, stale);
      await f.renderer.user.idle();
      assert.equal(f.requests.length, 2, "preempted stale actions cannot issue another usage RPC");
      assert.ok(!f.capture().includes("Saved usage receipts"));
      assert.equal(f.submitted, 0);
    }
  },
);

void test(
  "workspace saved usage discards pending receipts when an accepted command result leaves Session",
  { timeout: 60_000 },
  async (t) => {
    const f = fixture();
    t.after(() => f.dispose());
    await f.renderer.user.idle();
    f.workspace.receiveNotification(
      encodeRpcNotification("runtime.command.stop.state", {
        activeStop: { identity, submissionId: "command-submission", execution, status: "active" },
      }),
    );
    await f.click("Usage · completed request first");
    await f.click("Refresh");
    assert.equal(f.requests.length, 1);
    assert.ok(f.captured);
    const stale = f.captured;
    let deliver: ((value: UsageReadback) => void) | undefined;
    let entered: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    f.setResponse(() => {
      entered?.();
      return new Promise((resolve) => {
        deliver = resolve;
      });
    });
    const pending = f.click("Refresh");
    await started;
    await pending;
    const held = f.usageReads.at(-1);
    assert.ok(held?.pending);
    f.workspace.receiveNotification(
      encodeRpcNotification("runtime.command.result", {
        identity,
        submissionId: "command-submission",
        callId: "command-call",
        execution,
        status: "completed",
        action: {
          executable: "synthetic",
          argv: [],
          cwd: "/synthetic",
          environment: [],
          redacted: false,
          truncated: false,
        },
        stdout: {
          text: "accepted-command-result",
          redacted: false,
          transformed: false,
          truncated: false,
        },
        stderr: { text: "", redacted: false, transformed: false, truncated: false },
        exitCode: 0,
        signal: null,
        cleanup: {
          status: "complete",
          scope: "posix-process-group-only",
          groupEmpty: true,
          stdioClosed: true,
          detachedDescendants: "not_certified",
          signalSent: null,
        },
        decision: {
          mode: "always-ask",
          source: "user",
          binding: "decision",
          actionBinding: "action",
          contextBinding: "context",
          policyBinding: "policy",
        },
      }),
    );
    await f.renderer.user.idle();
    assert.match(f.capture(), /Command command-call/u);
    assert.match(f.capture(), /Completed · exit 0/u);
    assert.match(
      f.capture(),
      /accepted-command-result/u,
      "the real notification parser and current active target must accept the result",
    );
    assert.ok(!f.capture().includes("Saved usage receipts"), "accepted result detaches the dialog");
    assert.ok(held.pending, "accepted command navigation precedes the receipt response");
    assert.ok(deliver);
    deliver({
      identity,
      profileId: "work",
      submissionId: "first",
      status: "available",
      calls: [
        {
          effectId: "late-command-navigation-receipt",
          resultSequence: "5",
          outcome: "completed",
          usageStatus: "available",
          call: {
            provider: "responses",
            request: 1,
            inputTokens: 1,
            outputTokens: 1,
            totalTokens: 2,
            cachedInputTokens: null,
            reasoningOutputTokens: null,
          },
        },
      ],
    });
    await settleRead(f.renderer, held);
    await replay(f, stale);
    await f.renderer.user.idle();
    assert.equal(f.requests.length, 2);
    assert.ok(!f.capture().includes("late-command-navigation-receipt"));
    await f.click("Session");
    await f.click("Usage · completed request first");
    assert.ok(!f.capture().includes("late-command-navigation-receipt"));
    f.setResponse(async (profileId, submissionId) => ({
      identity,
      profileId,
      submissionId,
      status: "available",
      calls: [
        {
          effectId: "current-command-navigation-receipt",
          resultSequence: "6",
          outcome: "completed",
          usageStatus: "available",
          call: {
            provider: "responses",
            request: 1,
            inputTokens: 120,
            outputTokens: 20,
            totalTokens: 140,
            cachedInputTokens: 100,
            reasoningOutputTokens: null,
          },
        },
      ],
    }));
    await f.click("Refresh");
    assert.equal(f.requests.length, 3, "the new Session usage instance remains permitted");
    assert.match(f.capture(), /current-command-navigation-receipt/u);
    assert.equal(f.submitted, 0);
  },
);

for (const minimal of [false, true]) {
  void test(
    `saved usage pages reach older retained requests without replay in ${minimal ? "Minimal" : "Full"}`,
    { timeout: 80_000 },
    async (t) => {
      const f = fixture(true, true, { paged: true, minimal });
      t.after(() => f.dispose());
      f.event({
        kind: "submission.accepted",
        clientId: "usage-client",
        submissionId: "retained-5",
        disposition: "started",
        execution: { ...execution, runId: "retained-page-selection" },
      });
      f.event({
        kind: "submission.terminal",
        clientId: "usage-client",
        submissionId: "retained-5",
        outcome: "completed",
      });
      t.diagnostic(minimal ? "older Minimal start" : "older Full start");
      await f.renderer.user.idle();
      await f.click("Usage");
      const first = f.pageReads.at(-1);
      assert.ok(first);
      await settleRead(f.renderer, first);
      t.diagnostic("older initial metadata settled");
      assert.match(f.capture(), /Request 63 of 64 on this page/u);
      assert.ok(
        !f.capture().includes("completed request first"),
        "live entries outside the page are not inserted",
      );
      await f.enter("Next");
      assert.match(f.capture(), /Request 64 of 64 on this page/u);
      assert.equal(f.pageRequests.length, 1, "selection does not prefetch pages");
      const next = f.renderer.screen.getByRole("button", { name: "Next" });
      assert.ok((await f.renderer.user.clickTarget(next)).ok);
      await f.renderer.user.idle();
      const older = f.pageReads.at(-1);
      assert.ok(older && older !== first);
      await settleRead(f.renderer, older);
      t.diagnostic("older boundary metadata settled");
      assert.deepEqual(f.pageRequests, [
        { profileId: "work" },
        { profileId: "work", cursor: "older-page" },
      ]);
      assert.match(f.capture(), /older-failed/u);
      assert.match(f.capture(), /Saved view: provider-failed/u);
      assert.equal(f.requests.length + f.inspections.length, 0);
      await f.enter("Previous");
      const newer = f.pageReads.at(-1);
      assert.ok(newer && newer !== older);
      await settleRead(f.renderer, newer);
      t.diagnostic("older prior page restored");
      assert.match(f.capture(), /Request 64 of 64 on this page/u);
      await f.click("Next");
      const again = f.pageReads.at(-1);
      assert.ok(again && again !== newer);
      await settleRead(f.renderer, again);
      f.setResponse(async (profileId, submissionId) => ({
        identity,
        profileId,
        submissionId,
        status: "unknown",
        calls: [],
      }));
      await f.enter("Open request");
      assert.equal(f.requests.length, 0);
      await f.enter("Refresh");
      const receipt = f.usageReads.at(-1);
      assert.ok(receipt);
      await settleRead(f.renderer, receipt);
      assert.deepEqual(f.requests, [{ profileId: "work", submissionId: "older-failed" }]);
      t.diagnostic("older failed evidence settled");
      await f.click("Close");
      await f.click("Usage");
      const fresh = f.pageReads.at(-1);
      assert.ok(fresh);
      await settleRead(f.renderer, fresh);
      assert.match(f.capture(), /Request 63 of 64 on this page/u);
      await f.click("Next");
      await f.click("Next");
      const olderAgain = f.pageReads.at(-1);
      assert.ok(olderAgain);
      await settleRead(f.renderer, olderAgain);
      await f.enter("Next");
      assert.match(f.capture(), /older-cancelled/u);
      assert.match(f.capture(), /Saved view: unavailable/u);
      await f.click("Open request");
      await f.click("Refresh");
      const cancelled = f.usageReads.at(-1);
      assert.ok(cancelled);
      await settleRead(f.renderer, cancelled);
      assert.deepEqual(f.requests.at(-1), { profileId: "work", submissionId: "older-cancelled" });
      await f.click("Inspect");
      const inspection = f.contributorReads.at(-1);
      assert.ok(inspection);
      await settleRead(f.renderer, inspection);
      assert.deepEqual(f.inspections, [{ profileId: "work", submissionId: "older-cancelled" }]);
      t.diagnostic("older cancelled evidence settled");
      await f.click("Close");
      await f.click("Usage");
      const lastOpen = f.pageReads.at(-1);
      assert.ok(lastOpen);
      await settleRead(f.renderer, lastOpen);
      assert.match(f.capture(), /Request 63 of 64 on this page/u);
      await f.click("Next");
      await f.click("Next");
      const lastPage = f.pageReads.at(-1);
      assert.ok(lastPage);
      await settleRead(f.renderer, lastPage);
      await f.click("Next");
      await f.click("Next");
      assert.match(f.capture(), /older-no-view/u);
      const beforeTerminal = f.pageRequests.length;
      assert.equal(
        f.renderer.screen.getByRole("button", { name: "Next" }).node?.state.disabled,
        true,
      );
      assert.equal(
        f.pageRequests.length,
        beforeTerminal,
        "the oldest boundary never wraps or fetches",
      );
      await f.enter("Open request");
      await f.enter("Refresh");
      const missing = f.usageReads.at(-1);
      assert.ok(missing);
      await settleRead(f.renderer, missing);
      assert.deepEqual(f.requests.at(-1), { profileId: "work", submissionId: "older-no-view" });
      assert.equal(f.submitted + f.decisions, 0);
      t.diagnostic("older missing evidence settled");
    },
  );
}

void test(
  "saved usage paging fences stale owners and preserves current task controls",
  { timeout: 80_000 },
  async (t) => {
    for (const minimal of [false, true]) {
      const f = fixture(true, true, { paged: true, minimal, active: true });
      t.after(() => f.dispose());
      f.event({
        kind: "submission.accepted",
        clientId: "usage-client",
        submissionId: "retained-5",
        disposition: "started",
        execution: { ...execution, runId: "retained-page-selection" },
      });
      f.event({
        kind: "submission.terminal",
        clientId: "usage-client",
        submissionId: "retained-5",
        outcome: "completed",
      });
      t.diagnostic(minimal ? "fences Minimal start" : "fences Full start");
      await f.renderer.user.idle();
      const history = JSON.stringify(f.workspace.session.snapshot?.projection);
      await f.click("Usage");
      const first = f.pageReads.at(-1);
      assert.ok(first);
      await settleRead(f.renderer, first);
      assert.match(f.capture(), /Request 63 of 64 on this page/u);
      t.diagnostic("fences initial metadata settled");
      // Retain a real native origin, then move selection before replaying it.
      f.holdNextOpen();
      await f.click("Open request");
      const old = f.capturedOpen;
      assert.ok(old);
      await f.click("Next");
      await replay(f, old);
      assert.ok(f.renderer.screen.getByRole("button", { name: "Open request" }));
      assert.match(f.capture(), /Request 64 of 64 on this page/u);
      t.diagnostic("fences local selection changed");
      for (const invalid of ["cursor", "history", "error"] as const) {
        f.setPageResponse(async () => {
          if (invalid === "error") throw new Error("private-page-error");
          return {
            identity:
              invalid === "history" ? { ...identity, historyId: "foreign-history" } : identity,
            profileId: "work",
            cursor: invalid === "cursor" ? "wrong-cursor" : "older-page",
            nextCursor: null,
            metadataTiming: "current-records",
            requests: [],
          };
        });
        await f.click("Next");
        const rejected = f.pageReads.at(-1);
        assert.ok(rejected);
        await settleRead(f.renderer, rejected, "rejected");
        assert.match(f.capture(), /Request 64 of 64 on this page/u);
        assert.match(f.capture(), /metadata unavailable/u);
        assert.ok(!f.capture().includes("private-page-error"));
      }
      t.diagnostic("fences invalid metadata rejected");
      const held = deferred<SavedSessionRequestPage>();
      f.setPageResponse(() => held.promise);
      await f.click("Next");
      const pending = f.pageReads.at(-1);
      assert.ok(pending?.pending);
      t.diagnostic("fences held metadata pending");
      const retiredUsage = f.capturedUsage;
      assert.ok(retiredUsage);
      await replay(f, old);
      assert.ok(f.renderer.screen.getByRole("button", { name: "Open request" }));
      for (const name of ["Close", "Stop current task"]) paintedUsageButton(f.renderer, name);
      await f.click("Stop current task");
      assert.deepEqual(f.stops, [[identity, "unrelated-current-task", f.activeExecution]]);
      t.diagnostic("fences current task stopped");
      await f.click("Close");
      assert.ok(pending.pending);
      t.diagnostic("fences selector closed");
      const beforeRetired = f.pageRequests.length;
      await replay(f, retiredUsage);
      assert.equal(
        f.pageRequests.length,
        beforeRetired,
        "retired scope is rejected before metadata invocation",
      );
      held.resolve({
        identity,
        profileId: "work",
        cursor: "older-page",
        nextCursor: null,
        metadataTiming: "current-records",
        requests: [
          {
            submissionId: "stale-cancelled",
            admissionSequence: "1",
            recovery: "terminal",
            viewStatus: null,
          },
        ],
      });
      await settleRead(f.renderer, pending);
      assert.ok(!f.capture().includes("stale-cancelled"));
      assert.equal(f.requests.length + f.inspections.length + f.submitted + f.decisions, 0);
      assert.equal(JSON.stringify(f.workspace.session.snapshot?.projection), history);
      t.diagnostic("fences late metadata settled");
    }
  },
);

/** `visible` is the painted text when it differs from the accessible name (Minimal's status line). */
function paintedUsageButton(renderer: ReturnType<typeof testRender>, name: string, visible = name) {
  const target = renderer.screen.getByRole("button", { name });
  const bounds = target.node?.bounds;
  assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
  assert.ok(
    bounds.column >= 0 &&
      bounds.row >= 0 &&
      bounds.column + bounds.width <= renderer.frame.columns &&
      bounds.row + bounds.height <= renderer.frame.rows,
  );
  const text = renderer.frame.spans
    .filter((span) => {
      if (
        span.row < bounds.row ||
        span.row >= bounds.row + bounds.height ||
        span.startColumn < bounds.column ||
        span.startColumn + span.width > bounds.column + bounds.width
      )
        return false;
      for (let column = span.startColumn; column < span.startColumn + span.width; column++) {
        const cell = renderer.frame.cells[span.row * renderer.frame.columns + column];
        if (!cell || cell.kind === "empty" || cell.spanId !== span.id) return false;
      }
      return true;
    })
    .toSorted((a, b) => a.row - b.row || a.startColumn - b.startColumn)
    .map((span) => span.text)
    .join("");
  assert.ok(text.includes(visible), `Fully painted control: ${name}`);
  return target;
}

for (const boundary of ["Close", "Escape", "history"] as const) {
  void test(
    `workspace saved request catalog fences ${boundary} and retains current task controls`,
    { timeout: 80_000 },
    async (t) => {
      const f = fixture(false, true, { active: true, savedRequests: true });
      t.after(() => f.dispose());
      assert.ok((await f.renderer.user.idle()).ok);
      const initial = f.workspace.session.snapshot;
      assert.ok(initial);
      const invokerId = paintedUsageButton(f.renderer, "Usage").nodeId;
      assert.ok(invokerId);
      assert.equal(f.catalogRequests.length, 0, "metadata requires explicit Usage");
      const entered = deferred<void>();
      const response = deferred<SavedSessionRequests>();
      f.setCatalogResponse(() => {
        entered.resolve();
        return response.promise;
      });
      await f.click("Usage");
      await entered.promise;
      const retiredOpener = f.capturedUsage;
      assert.ok(retiredOpener);
      const held = f.catalogReads.at(-1);
      assert.ok(held?.pending);
      assert.match(f.capture(), /Reading saved request metadata/u);
      assert.equal(f.requests.length + f.inspections.length, 0);
      for (const name of ["Close", "Stop current task"]) paintedUsageButton(f.renderer, name);
      await f.click("Stop current task");
      assert.deepEqual(f.stops, [[identity, "unrelated-current-task", f.activeExecution]]);
      assert.ok(held.pending, "current-task Stop precedes metadata completion");
      if (boundary === "history") {
        const nextFrame = wire({
          kind: "snapshot",
          version: { major: 1, minor: 0 },
          identity: { ...identity, historyId: "another-history" },
          cursor: "0",
          state: {
            submissions: initial.projection.submissions,
            completedStreams: [],
            waitingApprovals: [],
            runtime: "quiescent",
          },
          recent: [],
        });
        const next = replayEventProjection(nextFrame, []);
        assert.equal(next.status, "applied");
        if (next.status !== "applied") throw new Error("invalid catalog history fixture");
        f.workspace.updateSnapshot(
          { ...initial, projection: next.projection },
          nextFrame,
          undefined,
          undefined,
        );
        assert.ok((await f.renderer.user.idle()).ok);
        assert.equal(
          f.workspace.session.snapshot?.projection.identity.historyId,
          "another-history",
        );
      } else if (boundary === "Close") {
        f.replayUsageOnNextClose();
        await f.click("Close");
        assert.equal(f.closeReplays, 1);
      } else {
        assert.ok((await f.renderer.user.keyboard({ key: "Escape" })).ok);
        assert.ok((await f.renderer.user.idle()).ok);
      }
      assert.equal(f.renderer.screen.queryByRole("button", { name: "Open request" }), null);
      await replay(f, retiredOpener);
      assert.equal(
        f.catalogRequests.length,
        1,
        "a retired native opener cannot issue metadata RPCs",
      );
      assert.equal(f.renderer.screen.queryByRole("button", { name: "Open request" }), null);
      if (boundary !== "history") f.renderer.screen.assertFocus(invokerId);
      assert.ok(held.pending, `${boundary} precedes metadata completion`);
      response.resolve({
        identity,
        profileId: "work",
        requests: [
          {
            submissionId: "retired-catalog-request",
            admissionSequence: "1",
            recovery: "outcome-unknown",
            viewStatus: null,
          },
        ],
        truncated: false,
      });
      await settleRead(f.renderer, held);
      assert.ok(!f.capture().includes("retired-catalog-request"));
      assert.equal(f.requests.length + f.inspections.length, 0);
      assert.equal(f.catalogRequests.length, 1, "late completion never retries metadata");
      if (boundary === "history") {
        f.workspace.updateSnapshot(initial, f.frame, undefined, undefined);
        assert.ok((await f.renderer.user.idle()).ok);
      }
      const history = JSON.stringify(f.workspace.session.snapshot?.projection);
      const freshInvoker = paintedUsageButton(f.renderer, "Usage").nodeId;
      assert.ok(freshInvoker);
      f.setCatalogResponse(async (profileId) => ({
        identity,
        profileId,
        truncated: boundary === "Close",
        requests: Array.from(
          { length: boundary === "Close" ? 64 : 1 },
          (_, index): SavedSessionRequests["requests"][number] => ({
            submissionId: index === 0 ? "archived-request" : `saved-${index}`,
            admissionSequence: String(index + 1),
            recovery: "completed",
            viewStatus: "provider-failed",
          }),
        ),
      }));
      await f.click("Usage");
      const current = f.catalogReads.at(-1);
      assert.ok(current && current !== held);
      await settleRead(f.renderer, current);
      assert.match(f.capture(), /Usage · saved request archived-request/u);
      assert.match(f.capture(), /Journal recovery: completed\. Saved view: provider-failed/u);
      if (boundary === "Close") assert.match(f.capture(), /truncated at 64 requests/u);
      assert.equal(f.requests.length + f.inspections.length, 0);
      await f.click("Open request");
      assert.equal(f.requests.length, 0, "selecting historical metadata never reads receipts");
      await f.click("Refresh");
      const refreshed = f.usageReads.at(-1);
      assert.ok(refreshed);
      await settleRead(f.renderer, refreshed);
      assert.deepEqual(f.requests, [{ profileId: "work", submissionId: "archived-request" }]);
      assert.match(f.capture(), /receipt-archived-request/u);
      await f.click("Close");
      f.renderer.screen.assertFocus(freshInvoker);
      assert.equal(JSON.stringify(f.workspace.session.snapshot?.projection), history);
      assert.equal(f.stops.length, 1);
      assert.equal(f.decisions + f.submitted, 0);
    },
  );
}

void test(
  "workspace saved request catalog refuses foreign metadata with a current permitted control",
  { timeout: 80_000 },
  async (t) => {
    const f = fixture(true, true, { savedRequests: true });
    t.after(() => f.dispose());
    assert.ok((await f.renderer.user.idle()).ok);
    for (const invalid of ["history", "profile", "error"] as const) {
      f.setCatalogResponse(async (profileId) => {
        if (invalid === "error") throw new Error("private-catalog-sentinel");
        return {
          identity: {
            ...identity,
            ...(invalid === "history"
              ? { historyId: "wrong-history" }
              : { sessionId: "wrong-profile" }),
          },
          profileId: invalid === "profile" ? "wrong-profile" : profileId,
          requests: [
            {
              submissionId: "foreign-catalog-request",
              admissionSequence: "1",
              recovery: "completed",
              viewStatus: "completed",
            },
          ],
          truncated: false,
        };
      });
      await f.click("Usage");
      const read = f.catalogReads.at(-1);
      assert.ok(read);
      await settleRead(f.renderer, read, invalid === "history" ? "fulfilled" : "rejected");
      assert.match(f.capture(), /Saved request metadata unavailable/u);
      assert.match(f.capture(), /Usage · completed request first/u);
      assert.ok(!f.capture().includes("foreign-catalog-request"));
      assert.ok(!f.capture().includes("private-catalog-sentinel"));
      assert.equal(f.requests.length, 0);
      await f.click("Close");
    }
    f.setCatalogResponse(async (profileId) => ({
      identity,
      profileId,
      requests: [
        {
          submissionId: "first",
          admissionSequence: "1",
          recovery: "completed",
          viewStatus: "provider-failed",
        },
      ],
      truncated: false,
    }));
    await f.click("Usage");
    const current = f.catalogReads.at(-1);
    assert.ok(current);
    await settleRead(f.renderer, current);
    assert.match(f.capture(), /Request 1 of 1/u);
    assert.match(f.capture(), /Usage · completed request first/u);
    assert.match(f.capture(), /Journal recovery: completed\. Saved view: provider-failed/u);
    await f.click("Open request");
    await f.click("Refresh");
    const refreshed = f.usageReads.at(-1);
    assert.ok(refreshed);
    await settleRead(f.renderer, refreshed);
    assert.match(f.capture(), /receipt-first/u);
    assert.deepEqual(f.requests, [{ profileId: "work", submissionId: "first" }]);
    assert.equal(f.submitted, 0);
  },
);

void test(
  "workspace saved usage selects long request identities in compact Minimal with reachable task controls",
  { timeout: 60_000 },
  async (t) => {
    const f = fixture(true, true, { minimal: true, active: true });
    t.after(() => f.dispose());
    const failed = "105d5d7a-e04d-4314-ae12-cdd025571c01";
    const completed = "bb918d6c-bc84-405a-810e-abd91b7c3d02";
    for (const [submissionId, outcome] of [
      [failed, "failed"],
      [completed, "completed"],
    ] as const) {
      f.event({
        kind: "submission.accepted",
        clientId: "usage-client",
        submissionId,
        disposition: "started",
        execution: { ...execution, runId: submissionId },
      });
      f.event({ kind: "submission.terminal", clientId: "usage-client", submissionId, outcome });
    }
    assert.ok((await f.renderer.user.idle()).ok);
    paintedUsageButton(f.renderer, "Stop", "esc interrupt");
    const invokerId = paintedUsageButton(f.renderer, "Usage", "usage").nodeId;
    assert.ok(invokerId);
    assert.ok(!f.capture().includes(failed), "history identities must not expand the toolbar");
    await f.click("Usage");
    assert.match(f.capture(), /latest completed request bb918d6c/u);
    for (const name of ["Previous", "Next", "Open request", "Close", "Stop current task"])
      paintedUsageButton(f.renderer, name);
    await f.click("Previous");
    assert.ok(f.capture().includes(`failed request ${failed}`));
    await f.click("Next");
    assert.match(f.capture(), /latest completed request bb918d6c/u);
    assert.equal(f.requests.length + f.inspections.length, 0);
    await f.click("Close");
    f.renderer.screen.assertFocus(invokerId);
    await f.click("Usage");
    assert.ok((await f.renderer.user.keyboard({ key: "Escape" })).ok);
    assert.ok((await f.renderer.user.idle()).ok);
    assert.equal(f.renderer.native.acknowledgement.accepted, true);
    f.renderer.screen.assertFocus(invokerId);
    await f.click("Usage");
    await f.click("Previous");
    assert.ok(f.capture().includes(`failed request ${failed}`));
    await f.click("Open request");
    for (const name of ["Refresh", "Inspect", "Close", "Stop current task"])
      paintedUsageButton(f.renderer, name);
    assert.equal(f.requests.length + f.inspections.length, 0, "opening never reads implicitly");
    await f.click("Refresh");
    const refreshed = f.usageReads.at(-1);
    assert.ok(refreshed);
    await settleRead(f.renderer, refreshed);
    assert.deepEqual(f.requests, [{ profileId: "work", submissionId: failed }]);
    assert.ok(f.capture().includes(`receipt-${failed}`));
    for (const name of ["Refresh", "Inspect", "Close", "Stop current task"])
      paintedUsageButton(f.renderer, name);
    await f.click("Inspect");
    const inspected = f.contributorReads.at(-1);
    assert.ok(inspected);
    await settleRead(f.renderer, inspected);
    assert.match(f.capture(), /saved-structure/u);
    assert.ok((await f.renderer.user.keyboard({ key: "Escape" })).ok);
    assert.ok((await f.renderer.user.idle()).ok);
    assert.equal(f.renderer.native.acknowledgement.accepted, true);
    f.renderer.screen.assertFocus(invokerId);
    await f.click(`Usage · failed request ${failed}`);
    assert.equal(f.requests.length, 1, "reopening still requires explicit Refresh");
    await f.click("Refresh");
    const reopened = f.usageReads.at(-1);
    assert.ok(reopened && reopened !== refreshed);
    await settleRead(f.renderer, reopened);
    assert.ok(f.capture().includes(`receipt-${failed}`));
    await f.click("Close");
    f.renderer.screen.assertFocus(invokerId);
    await f.click("Usage");
    await f.click("Stop current task");
    assert.deepEqual(
      f.stops,
      [[identity, "unrelated-current-task", f.activeExecution]],
      "selector Stop retains the admitted task, not a saved-history selection",
    );
    assert.equal(f.decisions, 0);
  },
);

void test(
  "workspace saved usage keeps native Stop and dismissal independent of pending saved reads",
  { timeout: 60_000 },
  async (t) => {
    for (const action of ["Refresh", "Inspect"] as const) {
      const f = fixture(true, true, { active: true });
      t.after(() => f.dispose());
      await f.renderer.user.idle();
      assert.ok(
        (
          await f.renderer.user.clickTarget(
            f.renderer.screen.getByRole("textbox", { name: "Message input" }),
          )
        ).ok,
      );
      assert.ok((await f.renderer.user.text("Keep this unsent draft.")).ok);
      assert.ok((await f.renderer.user.idle()).ok);
      const invokerId = paintedUsageButton(f.renderer, "Usage").nodeId;
      assert.ok(invokerId);
      const history = JSON.stringify(f.workspace.session.snapshot?.projection);
      await f.click("Usage · completed request first");
      assert.ok((await f.renderer.user.keyboard({ key: "Escape" })).ok);
      assert.ok((await f.renderer.user.idle()).ok);
      f.renderer.screen.assertFocus(invokerId);
      assert.equal(f.stops.length, 0, "Escape dismisses receipts without cancelling active work");
      assert.equal(f.decisions, 0);
      assert.equal(JSON.stringify(f.workspace.session.snapshot?.projection), history);
      assert.equal(
        f.renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "Keep this unsent draft.",
      );
      await f.click("Usage · completed request first");
      const entered = deferred<void>();
      const usage = deferred<UsageReadback>();
      const contributors = deferred<ContributorReadback>();
      if (action === "Refresh")
        f.setResponse(() => {
          entered.resolve();
          return usage.promise;
        });
      else
        f.setContributorResponse(() => {
          entered.resolve();
          return contributors.promise;
        });
      const pending = f.click(action);
      await entered.promise;
      await pending;
      const held = (action === "Refresh" ? f.usageReads : f.contributorReads).at(-1);
      assert.ok(held?.pending);
      paintedUsageButton(f.renderer, "Stop current task");
      await f.click("Stop current task");
      assert.deepEqual(
        f.stops,
        [[identity, "unrelated-current-task", f.activeExecution]],
        "the current admitted target must be stoppable before the historical read completes",
      );
      assert.ok(held.pending, "current-task Stop precedes the historical response");
      if (action === "Refresh") await f.click("Close");
      else {
        assert.ok((await f.renderer.user.keyboard({ key: "Escape" })).ok);
        assert.ok((await f.renderer.user.idle()).ok);
      }
      assert.equal(f.renderer.native.acknowledgement.accepted, true);
      assert.ok(!f.capture().includes("Saved usage receipts"));
      f.renderer.screen.assertFocus(invokerId);
      assert.ok(held.pending, "dismissal and focus restoration precede the historical response");
      if (action === "Refresh")
        usage.resolve({
          identity,
          profileId: "work",
          submissionId: "first",
          status: "unknown",
          calls: [],
        });
      else
        contributors.resolve({
          identity,
          profileId: "work",
          submissionId: "first",
          status: "unknown",
          requests: [],
        });
      await settleRead(f.renderer, held);
      assert.equal(f.stops.length, 1, "Close or Escape never stops background work a second time");
      assert.equal(f.decisions, 0, "usage controls never decide approvals");
      assert.equal(f.submitted, 0);
      assert.equal(JSON.stringify(f.workspace.session.snapshot?.projection), history);
      assert.equal(
        f.renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "Keep this unsent draft.",
      );
      assert.ok(!f.capture().includes("Saved usage receipts"));
      f.renderer.screen.assertFocus(invokerId);
    }
  },
);
