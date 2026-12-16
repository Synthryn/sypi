import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../packages/protocol/src/session-catalog.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import {
  createMockupProviderFixture,
  MOCKUP_SESSIONS,
  mockupAges,
  seedMockupSessions,
} from "../fixtures/mockup-provider.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import { createMockupState, QUEUED_PROMPT } from "../fixtures/mockup-state.ts";

/** `--fixture-provider --fixture-provider-scenario mockup`: the mockup's sessions arrive through the runtime's own pack import. */
it("seeds the mockup's sessions into the runtime's catalogue, newest first", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-mockup-scenario-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const provider = createMockupProviderFixture();
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    fixtureProvider: true,
    provider,
  });
  const home = join(root, "home");
  const now = new Date("2026-12-16T12:00:00");
  await seedMockupSessions(app, { home, workspace: workspaceDirectory, now });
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
    const titles = page.sessions.map((row) => row.metadata.title);
    expect(titles.slice(0, MOCKUP_SESSIONS.length)).toEqual(
      MOCKUP_SESSIONS.map((session) => session.title).toReversed(),
    );
    const refactor = page.sessions.find(
      (row) => row.metadata.title === "Refactor auth middleware",
    ) as (typeof page.sessions)[number];
    await peer.openSession(refactor.identity.sessionId);
    const { runtime } = await peer.openSession(refactor.identity.sessionId);
    const tools = runtime.transcript.filter((entry) => entry.kind === "tool");
    expect(tools.map((entry) => entry.tool)).toContain("bash");
    expect(tools.some((entry) => entry.tool === "bash" && entry.exitCode === 1)).toBe(true);
    expect(tools.at(-1)).toMatchObject({ tool: "edit", status: "completed" });
    // Each call's run time travels with its card, as it does for a run the runtime watched itself.
    expect(tools.slice(-3).map((entry) => entry.durationMs)).toEqual([2100, 2200, 2300]);
    expect(runtime.transcript.filter((entry) => entry.kind === "user")).toHaveLength(4);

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
    // 2026-12-16 is a Wednesday: Tuesday is held at two days so it stays older than Yesterday.
    expect(ageOf("Bump tokio to 1.40")).toBe(48);
    expect(ageOf("Explain build.rs")).toBe(72);
    expect(mockupAges(now)["Plan the storage migration"]).toBeGreaterThan(7 * 24 * 3_600_000);
  } finally {
    await client.close();
    await app.close();
  }
});

/** The state the mockup's status line and queue card show comes from the runtime's own paths (see `createMockupState`). */
it("restarts into a suspended queued message, two running jobs and a profile named default", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-mockup-state-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const state = createMockupState();
  const options = {
    stateDirectory,
    workspaceDirectory,
    fixtureProvider: true,
    provider: state.gate(createMockupProviderFixture()),
    commandPolicy: state.commandPolicy,
  };
  let app = await startPrivateRuntimeApplication(options);
  await seedMockupSessions(app, { workspace: workspaceDirectory });
  await state.seed(app);
  await app.close();
  app = await startPrivateRuntimeApplication(options);
  await state.reopen(app);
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
    expect((reply.result as { jobs: { status: string }[] }).jobs.map((job) => job.status)).toEqual([
      "running",
      "running",
    ]);
  } finally {
    await client.close();
    await app.close();
  }
}, 60_000);
