import assert from "node:assert/strict";
import test from "node:test";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { createAdmissionPreview, type AdmissionPreviewSelection } from "./preview.tsx";

void test("user previews selected admission metadata without changing active work", async () => {
  const selected: AdmissionPreviewSelection = {
    profileId: "selected-profile",
    sessionId: "selected-session",
    generation: "selected-generation",
    connection: "connected",
    submissionId: "selected-admission",
  };
  const activeWork = { submissionId: "streaming-admission", state: "active", draft: "kept" };
  const originalWork = { ...activeWork };
  const calls: string[] = [];
  const effects: string[] = [];
  const availableReply = (): ControlObject => ({
    status: "available",
    timing: "current-record",
    submissionId: selected.submissionId,
    admissionSequence: "12",
    completion: "incomplete",
    profileId: selected.profileId,
  });
  let reply: ControlObject = availableReply();
  let held: Promise<ControlObject> | undefined;
  let fail = false;
  const peer = {
    async getAdmissionMetadata(submissionId: string): Promise<ControlObject> {
      calls.push(submissionId);
      if (fail) throw new Error("private credential and prompt must never appear");
      return held ?? reply;
    },
    async submitMessage() {
      effects.push("submit");
      activeWork.submissionId = "duplicate";
    },
    async stopRun() {
      effects.push("stop");
      activeWork.state = "stopped";
    },
    async selectProfile() {
      effects.push("select");
      activeWork.draft = "lost";
    },
  };
  const preview = createAdmissionPreview(selected, peer);
  const renderer = renderView(preview.source, {
    viewport: { columns: 100, rows: 18 },
    actions: {
      "session.admission.preview": () => preview.preview(),
      "session.admission.preview.close": () => preview.close(),
    },
  });
  async function click(name: string): Promise<void> {
    const result = await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }));
    assert.ok(result.ok);
    assert.equal(result.value.pointer?.activated, true);
    await renderer.user.idle();
    await preview.source.whenIdle();
  }
  async function frame(): Promise<string> {
    await preview.source.whenIdle();
    return renderer.screen.captureText();
  }
  async function tabTo(name: string): Promise<void> {
    for (let tabs = 0; tabs < 6; tabs++) {
      const target = renderer.screen.getByRole("button", { name });
      assert.ok(target.nodeId);
      if (tabs > 0 && renderer.screen.queryFocused() === target.nodeId) return;
      assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
      assert.equal((await renderer.user.idle()).ok, true);
      await preview.source.whenIdle();
    }
    const target = renderer.screen.getByRole("button", { name });
    assert.ok(target.nodeId);
    assert.equal(renderer.screen.queryFocused(), target.nodeId);
  }
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.deepEqual(calls, []);
    await click("Preview");
    assert.deepEqual(calls, [selected.submissionId]);
    assert.match(await frame(), /Current-record admission sequence: 12/u);
    assert.match(await frame(), /Completion marker: incomplete/u);
    assert.match(await frame(), /not live status/u);
    reply = { ...reply, completion: "completed" };
    await click("Preview");
    assert.match(await frame(), /Completion marker: completed/u);
    reply = {
      status: "available",
      timing: "current-record",
      submissionId: selected.submissionId,
      admissionSequence: "12",
      completion: "unavailable",
    };
    await click("Preview");
    assert.match(await frame(), /Completion marker: unknown/u);

    for (const invalidReply of [
      { ...availableReply(), submissionId: "mismatched-submission" },
      { ...availableReply(), profileId: "mismatched-profile" },
      { ...availableReply(), timing: "previous-record" },
      { ...availableReply(), admissionSequence: "invalid-sequence" },
      { ...availableReply(), completion: "unsupported-marker" },
    ]) {
      reply = invalidReply;
      const beforeInvalidReply: number = calls.length;
      await click("Preview");
      assert.deepEqual(calls.slice(beforeInvalidReply), [selected.submissionId]);
      const unavailable = await frame();
      assert.match(unavailable, /Admission metadata unavailable/u);
      assert.doesNotMatch(
        unavailable,
        /mismatched-submission|mismatched-profile|previous-record|invalid-sequence|unsupported-marker/u,
      );
      assert.doesNotMatch(unavailable, /private credential|prompt must/u);
    }

    reply = { status: "unavailable" };
    await click("Preview");
    assert.match(await frame(), /Admission metadata unavailable/u);
    fail = true;
    await click("Preview");
    assert.match(await frame(), /Admission metadata unavailable/u);
    assert.doesNotMatch(await frame(), /private credential|prompt must/u);
    fail = false;

    const beforeMissing = calls.length;
    for (const target of [
      undefined,
      { ...selected, submissionId: "" },
      { ...selected, profileId: "" },
      { ...selected, sessionId: "" },
      { ...selected, generation: "" },
      { ...selected, connection: "disconnected" as const },
    ]) {
      preview.update(target, peer);
      await click("Preview");
      assert.match(await frame(), /Admission metadata unavailable/u);
    }
    preview.update(selected, undefined);
    await click("Preview");
    assert.equal(calls.length, beforeMissing);

    preview.update(selected, peer);
    reply = { ...availableReply(), admissionSequence: "13", completion: "completed" };
    await preview.source.whenIdle();
    await tabTo("Preview");
    const previewButton = renderer.screen.getByRole("button", { name: "Preview" });
    assert.ok(previewButton.nodeId);
    assert.equal(renderer.screen.queryFocused(), previewButton.nodeId);
    const beforeKeyboardPreview = calls.length;
    const keyboardPreview = await renderer.user.keyboard({ key: "Enter" });
    assert.ok(keyboardPreview.ok);
    assert.equal(keyboardPreview.value.command?.commandId, "session.admission.preview");
    assert.equal((await renderer.user.idle()).ok, true);
    await preview.source.whenIdle();
    assert.deepEqual(calls.slice(beforeKeyboardPreview), [selected.submissionId]);
    assert.match(await frame(), /Current-record admission sequence: 13/u);
    assert.match(await frame(), /Completion marker: completed/u);

    await tabTo("Close");
    const closeButton = renderer.screen.getByRole("button", { name: "Close" });
    assert.ok(closeButton.nodeId);
    assert.equal(renderer.screen.queryFocused(), closeButton.nodeId);
    const beforeKeyboardClose = calls.length;
    const keyboardClose = await renderer.user.keyboard({ key: "Enter" });
    assert.ok(keyboardClose.ok);
    assert.equal(keyboardClose.value.command?.commandId, "session.admission.preview.close");
    assert.equal((await renderer.user.idle()).ok, true);
    await preview.source.whenIdle();
    assert.match(await frame(), /Admission preview closed/u);
    assert.equal(calls.length, beforeKeyboardClose);

    // A held read uses the existing peer metadata shape, never session navigation.
    for (const boundary of ["selection", "profile", "disconnect", "close", "dispose"] as const) {
      preview.update(selected, peer);
      let release!: (value: ControlObject) => void;
      held = new Promise((resolve) => {
        release = resolve;
      });
      const pending = preview.preview();
      assert.match(await frame(), /Reading selected admission metadata/u);
      if (boundary === "selection")
        preview.update({ ...selected, generation: "next", submissionId: "next-admission" }, peer);
      if (boundary === "profile")
        preview.update({ ...selected, profileId: "next-profile", sessionId: "next-session" }, peer);
      if (boundary === "disconnect")
        preview.update({ ...selected, connection: "disconnected" }, peer);
      if (boundary === "close") await click("Close");
      if (boundary === "dispose") preview.dispose();
      const beforeReply = await frame();
      release({
        status: "available",
        timing: "current-record",
        submissionId: selected.submissionId,
        admissionSequence: "99",
        completion: "completed",
        profileId: selected.profileId,
      });
      await pending;
      assert.equal(await frame(), beforeReply);
      held = undefined;
    }
    const beforeDisposed = calls.length;
    await preview.preview();
    assert.equal(calls.length, beforeDisposed);
    assert.deepEqual(activeWork, originalWork);
    assert.deepEqual(effects, []);
  } finally {
    try {
      const disposal = renderer.dispose();
      assert.ok(disposal.ok);
    } finally {
      preview.dispose();
    }
  }
});

void test("admission preview retains its result across resize and retires repeated mounts", async () => {
  const selection: AdmissionPreviewSelection = {
    profileId: "profile",
    sessionId: "session",
    generation: "generation",
    connection: "connected",
    submissionId: "submission",
  };
  let reads = 0;
  for (let mount = 0; mount < 3; mount++) {
    const preview = createAdmissionPreview(selection, {
      async getAdmissionMetadata() {
        reads++;
        return {
          status: "available",
          timing: "current-record",
          submissionId: selection.submissionId,
          admissionSequence: "12",
          completion: "completed",
          profileId: selection.profileId,
        };
      },
    });
    const renderer = renderView(preview.source, {
      viewport: { columns: 100, rows: 24 },
    });
    let updates = 0;
    const unsubscribe = preview.source.subscribe(() => updates++);
    try {
      await preview.preview();
      await preview.source.whenIdle();
      assert.match(renderer.screen.captureText(), /Current-record admission sequence: 12/u);
      assert.ok((await renderer.user.resize({ columns: 40, rows: 8 })).ok);
      assert.ok((await renderer.user.idle()).ok);
      await preview.source.whenIdle();
      assert.match(renderer.screen.captureText(), /Resize to at least/u);
      assert.equal(renderer.screen.queryByRole("button", { name: "Preview" }), null);
      assert.ok(renderer.screen.getByRole("button", { name: "Close" }));
      assert.ok((await renderer.user.resize({ columns: 100, rows: 24 })).ok);
      assert.ok((await renderer.user.idle()).ok);
      await preview.source.whenIdle();
      assert.match(renderer.screen.captureText(), /Current-record admission sequence: 12/u);
      preview.dispose();
      const retiredUpdates = updates;
      await preview.preview();
      preview.update(selection, undefined);
      preview.close();
      assert.equal(updates, retiredUpdates);
      assert.equal(reads, mount + 1);
    } finally {
      unsubscribe();
      renderer.dispose();
      preview.dispose();
    }
  }
});
