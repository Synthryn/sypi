import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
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
  seedMockupSessions,
} from "../fixtures/mockup-provider.ts";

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
  await seedMockupSessions(app);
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
  } finally {
    await client.close();
    await app.close();
  }
});
