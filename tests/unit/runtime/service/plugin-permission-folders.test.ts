import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { withShortStateDirectory } from "../../../helpers/plugin-activation.ts";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import {
  commands,
  inWindow,
  keepToFolder,
  permissionAsks,
  readState,
  type Window,
} from "./plugin-permission.fixture.ts";

/** The saved-state read the fixture plugin answers once it works in the window's folder. */
const works = async (window: Window) =>
  expect(JSON.parse((await readState(window)).output ?? "null")).toMatchObject({
    result: { actionId: expect.any(String) },
  });

/** Waits for the window's one folder-permission question. */
const asked = (window: Window) =>
  vi.waitFor(
    async () => {
      const asks = await permissionAsks(window);
      if (!asks.length) throw new Error("not asked yet");
      return asks;
    },
    { timeout: 10000 },
  );

const answer = (window: Window, askId: unknown, label: string) =>
  window.rpc("client.ask.answer", {
    askId: String(askId),
    answer: { selected: [label], text: "" },
  });

async function plugin({ peer }: Window) {
  if (!peer.listPlugins) throw new Error("management unavailable");
  return (await peer.listPlugins()).packages[0];
}

/**
 * Installs the fixture plugin from a window in `folder`, then keeps its grants to that folder alone,
 * as a plugin approved before approvals covered every folder.
 */
async function approvedInOneFolder(
  state: string,
  folder: string,
  artifact: { artifactPath: string; sha256: string },
) {
  const profileId = await inWindow(state, folder, async ({ peer }) => {
    if (!peer.reviewPlugin || !peer.approvePlugin) throw new Error("management unavailable");
    const snapshot = await peer.openWorkspace();
    await peer.approvePlugin(
      (await peer.reviewPlugin(artifact.artifactPath, artifact.sha256)).reviewId,
    );
    return snapshot.runtime.profile.id;
  });
  expect(await keepToFolder(state, profileId, folder)).toBeGreaterThan(0);
}

it("a plugin approved in one folder keeps its permissions in another folder", async () => {
  await managedFixture(async ({ artifactPath, sha256, workspace }) => {
    await withShortStateDirectory("sypi-folders-", async (state) => {
      await inWindow(state, workspace, async ({ peer }) => {
        if (!peer.reviewPlugin || !peer.approvePlugin) throw new Error("management unavailable");
        await peer.openWorkspace();
        const review = await peer.reviewPlugin(artifactPath, sha256);
        expect((await peer.approvePlugin(review.reviewId)).packages[0]).toMatchObject({
          enabled: true,
          state: "active",
        });
      });
      const elsewhere = join(workspace, "alpha");
      mkdirSync(elsewhere);
      await inWindow(state, elsewhere, works);
    });
  });
}, 30000);

it("a plugin kept to one folder asks once in another and works there once given permission", async () => {
  await managedFixture(async ({ artifactPath, sha256, workspace }) => {
    await withShortStateDirectory("sypi-folders-", async (state) => {
      await approvedInOneFolder(state, workspace, { artifactPath, sha256 });
      const elsewhere = join(workspace, "alpha");
      mkdirSync(elsewhere);
      await inWindow(state, elsewhere, async (window) => {
        const asks = await asked(window);
        expect(asks).toHaveLength(1);
        expect(asks[0]?.["question"]).toEqual(expect.stringContaining(realpathSync(workspace)));
        // Its timeout answers nothing (the next evaluation asks again), and the card is told so.
        expect(asks[0]).toMatchObject({
          timeoutAnswersNothing: true,
          deadline: expect.any(Number),
        });
        expect((await window.peer.openWorkspace()).runtime.asks).toMatchObject([
          { askId: asks[0]?.["askId"], timeoutAnswersNothing: true },
        ]);
        expect(await plugin(window)).toMatchObject({
          state: "needs-permission",
          permission: { folder: realpathSync(workspace), refused: false },
        });
        // Held back until answered: nothing of it is offered here.
        expect(await commands(window)).toEqual([]);
        await answer(window, asks[0]?.["askId"], "Give it permission");
        // The answer starts its host here at once, before anything calls the plugin.
        await vi.waitFor(async () => expect((await commands(window)).length).toBeGreaterThan(0), {
          timeout: 10000,
        });
        expect(await plugin(window)).toMatchObject({ state: "active" });
        await works(window);
        expect(await plugin(window)).not.toHaveProperty("permission");
      });
      // One answer covers every folder: a later window here is not asked again.
      const third = join(workspace, "beta");
      mkdirSync(third);
      await inWindow(state, third, async (window) => {
        await works(window);
        expect(await permissionAsks(window)).toEqual([]);
      });
    });
  });
}, 60000);

it("a refused plugin stays off in other folders, works in its own and can be allowed from the Plugins page", async () => {
  await managedFixture(async ({ artifactPath, sha256, workspace }) => {
    await withShortStateDirectory("sypi-folders-", async (state) => {
      await approvedInOneFolder(state, workspace, { artifactPath, sha256 });
      const elsewhere = join(workspace, "alpha");
      mkdirSync(elsewhere);
      await inWindow(state, elsewhere, async (window) => {
        const [ask] = await asked(window);
        await answer(window, ask?.["askId"], "Don't allow");
        await vi.waitFor(
          async () =>
            expect(await plugin(window)).toMatchObject({
              state: "needs-permission",
              permission: { refused: true },
            }),
          { timeout: 10000 },
        );
        expect(await commands(window)).toEqual([]);
      });
      // The refusal holds after a restart, without asking again.
      await inWindow(state, elsewhere, async (window) => {
        expect(await plugin(window)).toMatchObject({ permission: { refused: true } });
        expect(await permissionAsks(window)).toEqual([]);
      });
      await inWindow(state, workspace, async (window) => {
        // Its own folder holds the grant: the refusal elsewhere does not hold it back here.
        const own = await plugin(window);
        expect(own).toMatchObject({ enabled: true, state: "active" });
        expect(own).not.toHaveProperty("permission");
        await works(window);
        expect(await permissionAsks(window)).toEqual([]);
      });
      await inWindow(state, elsewhere, async (window) => {
        const held = await plugin(window);
        if (!held || !window.peer.answerPluginPermission) throw new Error("plugin missing");
        const { origin, id: packageId } = held.binding.manifest.identity;
        expect(
          (await window.peer.answerPluginPermission(origin, packageId, "allow")).packages[0],
        ).not.toHaveProperty("permission");
        await works(window);
      });
    });
  });
}, 60000);

it("a question closed without an answer stores nothing, and the next window asks once", async () => {
  await managedFixture(async ({ artifactPath, sha256, workspace }) => {
    await withShortStateDirectory("sypi-folders-", async (state) => {
      await approvedInOneFolder(state, workspace, { artifactPath, sha256 });
      const elsewhere = join(workspace, "alpha");
      mkdirSync(elsewhere);
      await inWindow(state, elsewhere, async (window) => {
        await asked(window);
      });
      await inWindow(state, elsewhere, async (window) => {
        expect(await plugin(window)).toMatchObject({ permission: { refused: false } });
        expect(await asked(window)).toHaveLength(1);
      });
    });
  });
}, 60000);

it("a plugin switched off in a folder waiting on its question reads disabled, not needs-permission", async () => {
  await managedFixture(async ({ artifactPath, sha256, workspace }) => {
    await withShortStateDirectory("sypi-folders-", async (state) => {
      await approvedInOneFolder(state, workspace, { artifactPath, sha256 });
      const elsewhere = join(workspace, "alpha");
      mkdirSync(elsewhere);
      await inWindow(state, elsewhere, async (window) => {
        await asked(window);
        const held = await plugin(window);
        if (!held) throw new Error("plugin missing");
        const { origin, id: packageId } = held.binding.manifest.identity;
        const switched = async (scope: string, enabled: boolean | null) => {
          await window.rpc("client.plugins.enabled.set", { origin, packageId, scope, enabled });
          return plugin(window);
        };
        // Switched off for everyone: the person's choice shows, not the open question.
        const off = await switched("global", false);
        expect(off).toMatchObject({ enabled: false, state: "disabled" });
        expect(off).not.toHaveProperty("permission");
        expect(await switched("global", null)).toMatchObject({ state: "needs-permission" });
        // Switched off for this profile only: the same.
        const inactive = await switched("profile", false);
        expect(inactive).toMatchObject({ enabled: false, state: "disabled" });
        expect(inactive).not.toHaveProperty("permission");
      });
    });
  });
}, 60000);
