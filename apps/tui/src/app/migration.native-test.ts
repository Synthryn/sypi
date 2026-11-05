import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { borrowRoot } from "../../../../tests/helpers/react-view.ts";
import { runPrivateNativeApplication } from "../main.tsx";

for (const presentation of ["full", "minimal"] as const) {
  void test(
    `${presentation} external migration previews cancels and confirms disabled independent MCP copies`,
    { timeout: 160_000 },
    async () => {
      const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-migration-native-"));
      const stateDirectory = join(root, "state"),
        workspaceDirectory = join(root, "workspace"),
        file = join(root, "servers.json");
      mkdirSync(stateDirectory, { mode: 0o700 });
      mkdirSync(workspaceDirectory, { mode: 0o700 });
      const document = JSON.stringify({
        mcpServers: {
          fixture: {
            command: "/usr/bin/example",
            args: ["--read-only"],
            env: { API_KEY: "synthetic-never-import" },
            custom: true,
          },
        },
        hooks: { preCommit: { command: "/usr/bin/true" } },
      });
      writeFileSync(file, document);
      const instructions = join(root, "instructions.md");
      writeFileSync(instructions, "refresh_token=opaque123");
      try {
        await runPrivateNativeApplication({
          stateDirectory,
          workspaceDirectory,
          presentation,
          runUi: async (workspace, runtime) => {
            assert.ok(runtime);
            const connection = await connectPrivateLocalService({
              socketPath: runtime.socketPath,
              credentialPath: runtime.credentialPaths.user,
            });
            const peer = createRemoteProfilePeer(connection);
            await peer.openWorkspace();
            const originalIds = peer.listProfiles().map((profile) => profile.id);
            const renderer = testRender(borrowRoot(workspace.source), {
              viewport: { columns: 100, rows: 32 },
              actionRegistry: workspace.source.actionRegistry,
            });
            const text = () => renderer.screen.captureText().replace(/\s+/gu, " ");
            const wait = (predicate: () => boolean, label: string) =>
              waitForNativeWorkspace(workspace, renderer, predicate, label);
            const click = async (name: string) => {
              await wait(() => {
                const node = renderer.screen.getByRole("button", { name }).node;
                return !!node && !node.state.disabled;
              }, name);
              assert.ok(
                (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
              );
              await renderer.user.idle();
            };
            try {
              await renderer.user.idle();
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("textbox", { name: "Import file path" }),
                  )
                ).ok,
              );
              assert.ok((await renderer.user.fill(instructions)).ok);
              await click("Preview external configuration");
              await wait(() => text().includes("Nothing committed"), "credential-free preview");
              assert.doesNotMatch(text(), /opaque123/u);
              assert.match(text(), /secret-like content omitted/u);
              await click("Cancel import");
              await wait(() => text().includes("Import cancelled"), "cancel credential preview");
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("textbox", { name: "Import file path" }),
                  )
                ).ok,
              );
              assert.ok((await renderer.user.fill(file)).ok);
              await click("Preview external configuration");
              await wait(() => text().includes("Nothing committed"), "migration preview");
              assert.match(text(), /mcpServers.fixture/u);
              assert.match(text(), /API_KEY/u);
              assert.match(text(), /hooks\.preCommit → inactive hook \(never executed\)/u);
              assert.match(text(), /disabled/u);
              assert.doesNotMatch(text(), /synthetic-never-import/u);
              await peer.openWorkspace();
              assert.deepEqual(
                peer.listProfiles().map((profile) => profile.id),
                originalIds,
              );
              await click("Cancel import");
              await wait(() => text().includes("Import cancelled"), "cancel preview");
              await peer.openWorkspace();
              assert.deepEqual(
                peer.listProfiles().map((profile) => profile.id),
                originalIds,
              );
              await click("Preview external configuration");
              await wait(() => text().includes("Nothing committed"), "second preview");
              await click("Confirm import");
              await wait(() => text().includes("Choose model"), "confirmed import");
              const selected = (await peer.openWorkspace()).runtime.profile.id;
              assert.ok(!originalIds.includes(selected));
              const settings = await peer.getMcpSettings(selected);
              assert.deepEqual(settings.servers["fixture"], {
                source: "profile",
                definition: {
                  id: "fixture",
                  name: "fixture",
                  enabled: false,
                  transport: { kind: "stdio", command: "/usr/bin/example", argv: ["--read-only"] },
                },
              });
              assert.deepEqual(
                Object.entries((await peer.loadDraft(selected)).sections.authReferences.values),
                [],
              );
              assert.equal(readFileSync(file, "utf8"), document);
            } finally {
              assert.ok(renderer.dispose().ok);
              await connection.close();
            }
          },
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}
