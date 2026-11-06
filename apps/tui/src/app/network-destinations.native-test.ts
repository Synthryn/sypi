import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { sypiTheme } from "../presentation/theme.ts";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";

await prepareFullPresentation();
await prepareMinimalPresentation();
for (const presentationMode of ["full", "minimal"] as const) {
  void test(
    `${presentationMode} private destinations can be created edited and deleted`,
    { timeout: 80000 },
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-destination-ui-")));
      mkdirSync(join(root, "workspace"));
      mkdirSync(join(root, "state"), { mode: 0o700 });
      const app = await startPrivateRuntimeApplication({
        stateDirectory: join(root, "state"),
        workspaceDirectory: join(root, "workspace"),
      });
      const connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      const peer = createRemoteProfilePeer(connection);
      const listDestinations = peer.listNetworkDestinations?.bind(peer);
      const setDestination = peer.setNetworkDestination?.bind(peer);
      const removeDestination = peer.removeNetworkDestination?.bind(peer);
      const listPlugins = peer.listPlugins?.bind(peer);
      if (!listPlugins || !listDestinations || !setDestination || !removeDestination)
        throw new Error("destination methods unavailable");
      let pendingRequest: Promise<unknown> | undefined;
      const opened = await peer.openWorkspace();
      const workspace = createClientWorkspace({
        presentationMode,
        initialSnapshot: opened.runtime,
        initialSnapshotFrame: opened.snapshotFrame,
        profilePeer: {
          ...peer,
          listPlugins: () => {
            const request = listPlugins();
            pendingRequest = request;
            return request;
          },
          listNetworkDestinations: () => {
            const request = listDestinations();
            pendingRequest = request;
            return request;
          },
          setNetworkDestination: (destination) => {
            const request = setDestination(destination);
            pendingRequest = request;
            return request;
          },
          removeNetworkDestination: (id) => {
            const request = removeDestination(id);
            pendingRequest = request;
            return request;
          },
        },
        requestResync: (reason) => {
          throw new Error(reason);
        },
        sendFrame: async () => {
          throw new Error("Destination edits cannot invoke models");
        },
      });
      const renderer = renderNode(createElement(workspace.Frame), {
        viewport: { columns: 120, rows: 48 },
        actions: workspace.actions,
        keymap: workspace.keymap,
        ...(presentationMode === "minimal" ? { theme: sypiTheme() } : {}),
      });
      const click = async (role: "button" | "textbox" | "listitem", name: string) => {
        assert.equal(
          (await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok,
          true,
        );
        await pendingRequest;
        await renderer.user.idle();
      };
      const fill = async (name: string, value: string) => {
        await click("textbox", name);
        assert.equal((await renderer.user.fill(value)).ok, true);
        await renderer.user.idle();
      };
      try {
        await renderer.user.idle();
        await createNativeJourney(renderer).searchCommands("Plugins");
        await click("listitem", "Plugins");
        await click("button", "Network destinations");
        await fill("Destination id", "alerts");
        await fill("Destination URL", "https://example.invalid/alerts");
        await fill("Credential reference (optional)", "host-reference");
        await click("button", "Save destination");
        const first = (await listDestinations())[0];
        assert.equal(first?.credentialReference, "host-reference");
        assert.equal(first?.url, "https://example.invalid/alerts");
        assert.equal(first?.method, "POST");
        await click("button", "Edit alerts");
        await fill("Destination URL", "https://example.invalid/updated");
        await click("button", "Method: POST");
        await click("button", "Save destination");
        const second = (await listDestinations())[0];
        assert.equal(second?.url, "https://example.invalid/updated");
        assert.equal(second?.method, "GET");
        assert.notEqual(first?.revision, second?.revision);
        assert.ok(second);
        assert.ok(renderer.screen.captureText().includes(second.revision));
        await click("button", "Edit alerts");
        assert.ok(renderer.screen.getByRole("button", { name: "Method: GET" }));
        await click("button", "Delete destination");
        assert.deepEqual(await listDestinations(), []);
        assert.ok(renderer.screen.captureText().includes("No destinations"));
        await click("button", "Close");
      } finally {
        // A failed renderer teardown must not skip closing the runtime: its sockets keep the process alive.
        const disposed = renderer.dispose();
        try {
          workspace.dispose();
          try {
            await connection.close();
          } finally {
            await app.close();
          }
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
        assert.equal(disposed.ok, true);
      }
    },
  );
}
