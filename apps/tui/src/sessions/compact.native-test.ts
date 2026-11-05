import assert from "node:assert/strict";
import test from "node:test";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import { recordedServiceFixture } from "../../../../tests/helpers/recorded-service.ts";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { openSessionViewStore } from "../../../../packages/runtime/src/storage/session-views.ts";
import { createRecordedSessionLibrary } from "./library.tsx";

void test(
  "recorded session views preserve state through compact and tiny viewport cycles",
  { timeout: 100000 },
  async () => {
    const service = await recordedServiceFixture("compact-library", "client.runtime.open");
    let disposeView: (() => void) | undefined;
    try {
      const initial = await service.peer.openWorkspace();
      const identity = { ...service.identity, sessionId: "compact-retained-record" };
      const scope = {
        identity,
        clientId: "saved-client",
        submissionId: "saved-compact",
        profileId: "retired-profile",
      };
      await service.journal.admit({ scope, payload: { text: "Retained request, never execute" } });
      await service.journal.conversation.appendRecord({
        ...scope,
        recordId: "canonical-reply",
        kind: "assistant-message",
        content: { text: "RETAINED CANONICAL REPLY" },
        provider: { providerId: "offline", accountBindingId: "offline" },
      });
      const submission = await service.journal.readSubmission(scope);
      assert.ok(submission);
      openSessionViewStore({
        stateDirectory: service.stateDirectory,
        workspaceDirectory: service.workspaceDirectory,
      }).saveSessionView({
        ...scope,
        sequence: submission.admissionSequence,
        status: "completed",
        text: "Legacy projection must not replace canonical bytes",
        journal: submission,
      });
      const metadata = await service.peer.updateSessionMetadata?.(identity.sessionId, "0", {
        title: "Narrow retained record",
        pinned: false,
        archived: false,
      });
      assert.equal(metadata?.status, "updated");
      let catalogueReads = 0;
      let replyReads = 0;
      let closes = 0;
      const library = createRecordedSessionLibrary(
        {
          connectionId: "compact-user",
          profileId: initial.runtime.profile.id,
          generation: 1,
          connected: true,
        },
        {
          ...service.peer,
          async pageSessionCatalog(query, cursor) {
            catalogueReads++;
            if (!service.peer.pageSessionCatalog) throw new Error("catalogue unavailable");
            return service.peer.pageSessionCatalog(query, cursor);
          },
          async previewRecordedReply(selected) {
            replyReads++;
            assert.deepEqual(selected, identity);
            if (!service.peer.previewRecordedReply) throw new Error("preview unavailable");
            return service.peer.previewRecordedReply(selected);
          },
        },
        () => {
          closes++;
        },
      );
      disposeView = () => library.dispose();
      const renderer = renderView(library.source, {
        viewport: { columns: 80, rows: 40 },
        actions: library.actions,
      });
      disposeView = () => {
        try {
          assert.ok(renderer.dispose().ok);
        } finally {
          library.dispose();
        }
      };
      const journey = createNativeJourney(renderer);
      await journey.click("textbox", "Search session titles");
      assert.ok((await renderer.user.fill("Narrow")).ok);
      await journey.click("button", "Refresh");
      await waitForNativeWorkspace(
        library,
        renderer,
        () =>
          !!renderer.screen.queryByRole("listitem", { name: "Narrow retained record" })?.node
            ?.bounds,
        "saved compact catalogue",
      );
      await journey.click("listitem", "Narrow retained record");
      await journey.click("button", "Preview saved reply");
      await waitForNativeWorkspace(
        library,
        renderer,
        () => renderer.screen.captureText().includes("RETAINED CANONICAL REPLY"),
        "canonical retained preview",
      );
      const beforeSequence = await service.journal.lastSequence();
      const beforeCatalogue = catalogueReads;
      const beforePreview = replyReads;
      assert.equal(beforeCatalogue, 1);
      assert.equal(beforePreview, 1);
      assert.ok((await renderer.user.resize({ columns: 40, rows: 32 })).ok);
      await journey.idle();
      assert.match(renderer.screen.captureText(), /RETAINED CANONICAL REPLY/u);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Search session titles" }).node?.value,
        "Narrow",
      );
      await journey.click("button", "Session details");
      await waitForNativeWorkspace(
        library,
        renderer,
        () => !!renderer.screen.queryByRole("textbox", { name: "Session name" })?.node?.bounds,
        "compact saved metadata",
      );
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Session name" }).node?.value,
        "Narrow retained record",
      );
      await journey.click("button", "Back to library");
      assert.ok((await renderer.user.resize({ columns: 40, rows: 8 })).ok);
      await journey.idle();
      assert.match(renderer.screen.captureText(), /Resize to/u);
      const close = renderer.screen.getByRole("button", { name: "Close" });
      assert.ok(close.nodeId);
      const placement = renderer.native.applied.geometry?.placements.find(
        (entry) => entry.node === close.nodeId,
      );
      assert.equal(placement?.visible, true);
      assert.ok(
        placement?.clippedRect &&
          placement.clippedRect.width > 0 &&
          placement.clippedRect.height > 0,
      );
      for (let step = 0; step < 10 && renderer.screen.queryFocused() !== close.nodeId; step++) {
        assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
        await journey.idle();
      }
      renderer.screen.assertFocus(close.nodeId);
      assert.ok((await renderer.user.resize({ columns: 80, rows: 40 })).ok);
      await journey.idle();
      assert.match(renderer.screen.captureText(), /RETAINED CANONICAL REPLY/u);
      assert.match(renderer.screen.captureText(), /Selected identity:/u);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Search session titles" }).node?.value,
        "Narrow",
      );
      assert.equal(catalogueReads, beforeCatalogue);
      assert.equal(replyReads, beforePreview);
      assert.equal(await service.journal.lastSequence(), beforeSequence);
      await journey.click("button", "Close");
      assert.equal(closes, 1);
    } finally {
      try {
        disposeView?.();
      } finally {
        await service.close();
      }
    }
  },
);
