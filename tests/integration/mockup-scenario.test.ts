import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, afterAll } from "vitest";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../packages/protocol/src/session-catalog.ts";
import { BatchActivity } from "../../packages/runtime/src/agent/run-tools.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import {
  createMockupProviderFixture,
  installMockupShim,
  removeMockupShim,
  finishMockupRefactor,
  MOCKUP_TITLES,
  mockupAges,
  scheduleMockupLive,
  seedMockupSessions,
} from "../fixtures/mockup-provider.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import { createMockupState, QUEUED_PROMPT } from "../fixtures/mockup-state.ts";
import { eventually } from "../helpers/eventually.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  removeMockupShim();
});

/** `mockup-runtime.ts`: the mockup's sessions arrive through the runtime's own pack import. */
it("seeds the mockup's sessions into the runtime's catalogue, newest first", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-mockup-scenario-")));
  temporaryRoots.push(root);
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  installMockupShim(BatchActivity);
  const provider = createMockupProviderFixture();
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider,
    grants: [{ id: "mockup-files", directory: ".", operations: ["read", "edit"] }],
    commandPolicy: {
      grants: [{ id: "mockup-sh", executable: "/bin/sh", directory: "." }],
      limits: {
        // The shim must never be cut off, however slow the machine.
        deadlineMs: 60_000,
        cleanupBudgetMs: 1_000,
        terminationGraceMs: 100,
        maxStdoutBytes: 4096,
        maxStderrBytes: 4096,
      },
    },
  });
  const home = join(root, "home");
  // The refactor run is stamped by the real clock, so the ages are read from it.
  const now = new Date();
  await seedMockupSessions(app, { home, workspace: workspaceDirectory, now });
  await finishMockupRefactor(app, workspaceDirectory);
  const client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  try {
    const peer = createRemoteProfilePeer(client);
    await peer.openWorkspace();
    const page = await peer.pageSessionCatalog?.(
      { ...DEFAULT_SESSION_CATALOG_QUERY, view: "all" },
      undefined,
    );
    if (page === undefined) throw new Error("the profile peer cannot page the session catalog");
    const titles = page.sessions.map((row) => row.metadata.title);
    // The pinned release notes lead, as in the mockup; the rest follow by recency.
    const recent = MOCKUP_TITLES.toReversed().filter((title) => title !== "Draft release notes");
    expect(titles.slice(0, MOCKUP_TITLES.length)).toEqual(["Draft release notes", ...recent]);
    // The sidebar's states come from the runtime's journal: a finished model request, a stopped one, none.
    const states = Object.fromEntries(
      page.sessions.map((row) => [row.metadata.title, [row.recovery, row.messages]]),
    );
    expect(states).toMatchObject({
      "Draft release notes": ["completed", 2],
      "Refactor auth middleware": ["completed", expect.any(Number)],
      "Fix flaky retry test": ["pending", 3],
      "Audit CI cache keys": ["outcome-unknown", 2],
      "Plan the storage migration": ["completed", 2],
    });
    // The runtime's own stamps carry the mockup's ages too, which is what the sidebar lists by:
    // Refactor now, Fix flaky 2h, then Draft, Audit and Plan (run sessions included) in that order.
    const stamped = (title: string): number =>
      page.sessions.find((row) => row.metadata.title === title)?.startedAt ?? 0;
    const ages = Object.entries(mockupAges(now));
    expect(ages.length).toBeGreaterThan(0);
    for (const [title, age] of ages)
      expect(Math.abs(now.getTime() - age - stamped(title))).toBeLessThan(300_000);
    const byRecency = MOCKUP_TITLES.toSorted((x, y) => stamped(y) - stamped(x));
    expect(byRecency).toEqual(MOCKUP_TITLES.toReversed());
    const refactor = page.sessions.find(
      (row) => row.metadata.title === "Refactor auth middleware",
    ) as (typeof page.sessions)[number];
    await peer.openSession(refactor.identity.sessionId);
    const { runtime } = await peer.openSession(refactor.identity.sessionId);
    const tools = runtime.transcript.filter((entry) => entry.kind === "tool");
    // The refactor turns ran through the runtime: its tool cards come from real calls.
    expect(tools.some((entry) => entry.tool === "command" && entry.exitCode === 1)).toBe(true);
    expect(tools.at(-1)).toMatchObject({ tool: "edit", status: "completed" });
    // Each real call's duration was saved with the history, so a reloaded card still shows it.
    const calls = tools.filter((tool) => tool.tool === "command" || tool.tool === "edit");
    expect(calls.length).toBeGreaterThan(0);
    for (const entry of calls) expect(entry.durationMs).toEqual(expect.any(Number));
    // The last turn's read, test run and edit carry the mockup cards' times (2.1s, 2.2s and 2.3s).
    const lastTurn = tools.slice(-3);
    expect(lastTurn.map((entry) => entry.tool)).toEqual(["read", "command", "edit"]);
    expect(lastTurn.map((entry) => entry.durationMs)).toEqual([2_100, 2_200, 2_300]);
    const users = runtime.transcript.filter((entry) => entry.kind === "user");
    expect(users).toHaveLength(4);
    expect(users.at(-1)).toMatchObject({
      content: expect.stringMatching(/^fix the 401 retry loop/u),
    });
    // Real receipts: the OpenRouter-shaped answers bill $0.84 across the session's requests.
    const saved = await peer.getSavedSessionRequests?.(refactor.identity.sessionId);
    const readbacks = await Promise.all(
      (saved?.requests ?? []).map((request) =>
        peer.getSessionUsage(refactor.identity.sessionId, request.submissionId),
      ),
    );
    expect(readbacks).toHaveLength(4);
    const cost = readbacks
      .flatMap((readback) => readback.calls)
      .reduce((sum, row) => sum + (row.call.costUsd ?? 0), 0);
    expect(cost).toBeCloseTo(0.84, 6);
    // The context estimate the statusbar reads: the mockup's 18%.
    const context = await peer.getContextState(refactor.identity.sessionId);
    expect(Math.round((context?.capacity.ratio ?? 0) * 100)).toBe(18);

    // The client's own persisted state: each session's last activity reads as the mockup's sidebar ages.
    const book = JSON.parse(readFileSync(join(home, "home-activity.json"), "utf8")) as Record<
      string,
      { at: number; messages: number; title: string }
    >;
    const entry = book[refactor.identity.sessionId];
    expect(entry).toMatchObject({
      title: "Refactor auth middleware",
      at: now.getTime(),
    });
    const ageOf = (title: string): number => {
      const found = Object.values(book).find((row) => row.title === title);
      return Math.round((now.getTime() - (found?.at ?? 0)) / 3_600_000);
    };
    expect(ageOf("Fix flaky retry test")).toBe(2);
    expect(ageOf("Draft release notes")).toBe(24);
    expect(mockupAges(now)["Plan the storage migration"]).toBeGreaterThan(7 * 24 * 3_600_000);
  } finally {
    await client.close();
    await app.close();
  }
}, 60_000);

/** The state the mockup's status line and queue card show comes from the runtime's own paths (see `createMockupState`). */
it("restarts into a suspended queued message, two running jobs and a profile named default", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-mockup-state-")));
  temporaryRoots.push(root);
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  installMockupShim(BatchActivity);
  const state = createMockupState();
  const options = {
    stateDirectory,
    workspaceDirectory,
    fixtureProvider: true,
    provider: state.gate(createMockupProviderFixture()),
    commandPolicy: state.commandPolicy,
    accountFetcher: state.accountFetcher,
  };
  let app = await startPrivateRuntimeApplication(options);
  await seedMockupSessions(app, { workspace: workspaceDirectory });
  await state.seed(app);
  await app.close();
  app = await startPrivateRuntimeApplication(options);
  await state.reopen(app);
  await finishMockupRefactor(app, workspaceDirectory);
  const client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  try {
    const peer = createRemoteProfilePeer(client);
    await peer.openWorkspace();
    const page = await peer.pageSessionCatalog?.(
      { ...DEFAULT_SESSION_CATALOG_QUERY, view: "all" },
      undefined,
    );
    const refactor = page?.sessions.find(
      (row) => row.metadata.title === "Refactor auth middleware",
    );
    const { runtime } = await peer.openSession(refactor?.identity.sessionId as string);
    expect(runtime.profile.label).toBe("default");
    // The refactor's last turn runs after the jobs start, so the conversation still ends on it.
    expect(runtime.transcript.filter((entry) => entry.kind === "user").at(-1)).toMatchObject({
      content: expect.stringMatching(/^fix the 401 retry loop/u),
    });
    const live = runtime.queue?.rows.filter((row) =>
      ["queued", "running", "suspended"].includes(row.state),
    );
    expect(live?.map((row) => [row.state, row.text])).toEqual([["suspended", QUEUED_PROMPT]]);
    // The peer's snapshot drops the jobs the runtime lists on open, so read the reply itself.
    const reply = parseRpcEnvelope(
      await client.sendFrame(
        encodeRpcRequest("client.session.open", "jobs", {
          sessionId: refactor?.identity.sessionId as string,
        }),
      ),
    );
    if (reply.kind !== "response" || "error" in reply) throw new Error(JSON.stringify(reply));
    // Three lint runs, the build and the watcher: the lints wait for the live events, the other two run on.
    const statuses = (reply.result as { jobs: { status: string }[] }).jobs.map((job) => job.status);
    expect(statuses).toHaveLength(5);
    expect(statuses.filter((status) => status === "running").length).toBeGreaterThanOrEqual(2);
    // The runs ended long ago: the lints ending now still reach a client attached to the session.
    const ended = new Set<string>();
    client.onFrame((frame) => {
      const note = JSON.parse(new TextDecoder().decode(frame)) as {
        method?: string;
        params?: { frame?: string };
      };
      if (note.method !== "runtime.session.event" || note.params?.frame === undefined) return;
      const { event } = JSON.parse(note.params.frame) as {
        event: { kind: string; status?: string; jobId?: string };
      };
      if (event.kind === "job.updated" && event.status === "exited") ended.add(event.jobId ?? "");
    });
    await scheduleMockupLive(0);
    await eventually(() => expect(ended.size).toBe(3));
  } finally {
    await client.close();
    await app.close();
  }
}, 60_000);
