import assert from "node:assert/strict";
import test from "node:test";
import { TextInputController } from "sytui/ui";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import { createMultilineComposer } from "./composer.tsx";

function draftState(controller: TextInputController) {
  const { value, cursor, selectionStart, selectionEnd } = controller.snapshot;
  return { value, cursor, selectionStart, selectionEnd };
}

void test("Composer grows to its row bound, scrolls, and keeps explicit input routes", async () => {
  const submissions: string[] = [];
  const controller = new TextInputController({ multiline: true, maxLength: 4_096 });
  const composer = createMultilineComposer({
    controller,
    getState: () => ({ disabled: false, status: "idle" }),
    submit: () => {
      submissions.push(controller.snapshot.value);
    },
    height: 3,
  });
  const renderer = renderView(composer.source, {
    viewport: { columns: 48, rows: 18 },
    actions: composer.actions,
  });
  const paintedEditorHeight = (): number => {
    const editor = renderer.screen.getByRole("textbox", { name: "Message input" });
    const placement = renderer.native.applied.geometry?.placements.find(
      (candidate) => candidate.node === editor.nodeId,
    );
    assert.ok(placement, "message editor must have applied native geometry");
    return placement.contentRect.height;
  };

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    await renderer.user.idle();
    assert.equal(paintedEditorHeight(), 1);

    const editor = renderer.screen.getByRole("textbox", { name: "Message input" });
    assert.equal((await renderer.user.clickTarget(editor)).ok, true);
    assert.equal((await renderer.user.text("first line")).ok, true);
    await renderer.user.idle();
    assert.equal(paintedEditorHeight(), 1);

    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["shift"] })).ok, true);
    assert.equal((await renderer.user.text("second line")).ok, true);
    await renderer.user.idle();
    assert.equal(controller.snapshot.value, "first line\nsecond line");
    assert.equal(paintedEditorHeight(), 2);

    const pasted = "\n資料/very-long-unbroken-path-👩🏽‍💻.json\nthird line\nfourth line";
    assert.equal((await renderer.user.paste(pasted)).ok, true);
    await renderer.user.idle();
    const expected = `first line\nsecond line${pasted}`;
    assert.equal(submissions.length, 0);
    assert.equal(controller.snapshot.value, expected);
    assert.equal(paintedEditorHeight(), 3);
    const painted = renderer.screen.captureText();
    assert.ok(painted.includes("fourth line"), `latest line must remain painted:\n${painted}`);
    assert.equal(painted.includes("first line"), false, "old lines must scroll inside the editor");

    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
    await renderer.user.idle();
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0], expected);
    assert.equal(controller.snapshot.value, expected);
    controller.setValue("");
    await renderer.user.idle();
    assert.equal(paintedEditorHeight(), 1);

    assert.equal((await renderer.user.text("pointer send")).ok, true);
    await renderer.user.idle();
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: /send/iu }))).ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(submissions.length, 2);
    assert.equal(submissions[1], "pointer send");
  } finally {
    assert.equal(renderer.dispose().ok, true);
    composer.dispose();
    controller.dispose();
  }
});

void test("large pasted drafts expand without implicit submission", async () => {
  const submissions: string[] = [];
  const controller = new TextInputController({ multiline: true, maxLength: 4_096 });
  const composer = createMultilineComposer({
    controller,
    getState: () => ({ disabled: false, status: "idle" }),
    submit: () => {
      submissions.push(controller.snapshot.value);
    },
    height: 3,
    collapseThreshold: 80,
  });
  const renderer = renderView(composer.source, {
    viewport: { columns: 48, rows: 18 },
    actions: composer.actions,
  });
  const text = "Notes 資料 👩🏽‍💻 e\u0301\nA normal multiline draft with a longer paragraph.\n".repeat(
    4,
  );
  const focusButton = async (name: string): Promise<void> => {
    const target = renderer.screen.getByRole("button", { name }).nodeId;
    for (let tab = 0; tab < 16 && renderer.screen.queryFocused() !== target; tab++) {
      assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
      await renderer.user.idle();
    }
    assert.equal(renderer.screen.queryFocused(), target, `${name} must be reachable by Tab`);
  };

  const click = async (name: string): Promise<void> => {
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
      true,
    );
    await renderer.user.idle();
  };
  try {
    await renderer.user.idle();
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("textbox", { name: "Message input" }),
        )
      ).ok,
      true,
    );
    assert.equal((await renderer.user.paste(text)).ok, true);
    await renderer.user.idle();
    assert.equal(controller.snapshot.value, text);
    assert.equal(submissions.length, 0);
    assert.ok(renderer.screen.captureText().includes("252 characters"));
    assert.equal(renderer.screen.captureText().includes("A normal multiline draft"), false);

    controller.setSelection(6, 8);
    const before = draftState(controller);
    await click("Expand message draft");
    assert.ok(renderer.screen.getByRole("textbox", { name: "Message input" }));
    assert.deepEqual(draftState(controller), before);
    assert.equal(submissions.length, 0);
    composer.update();
    assert.equal((await renderer.user.resize({ columns: 32, rows: 16 })).ok, true);
    await renderer.user.idle();
    assert.deepEqual(draftState(controller), before);

    await click("Collapse message draft");
    assert.deepEqual(draftState(controller), before);
    assert.equal(submissions.length, 0);
    await focusButton("Expand message draft");
    assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
    await renderer.user.idle();
    assert.ok(renderer.screen.getByRole("textbox", { name: "Message input" }));
    assert.deepEqual(draftState(controller), before);
    assert.equal(submissions.length, 0);

    await focusButton("Collapse message draft");
    assert.equal((await renderer.user.keyboard({ key: "F4" })).ok, true);
    await renderer.user.idle();
    assert.ok(renderer.screen.getByRole("button", { name: "Expand message draft" }));
    assert.deepEqual(draftState(controller), before);
    assert.equal(submissions.length, 0);
    await focusButton("send");
    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
    await renderer.user.idle();
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0], text);
    assert.equal(controller.snapshot.value, text);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    composer.dispose();
    controller.dispose();
  }
});

void test("focused editor submits Enter and retains explicit multiline input", async () => {
  const submissions: string[] = [];
  const controller = new TextInputController({ multiline: true, maxLength: 4_096 });
  const composer = createMultilineComposer({
    controller,
    getState: () => ({ disabled: false, status: "idle" }),
    submit: () => {
      submissions.push(controller.snapshot.value);
    },
  });
  const renderer = renderView(composer.source, {
    viewport: { columns: 48, rows: 18 },
    actions: composer.actions,
  });
  const paintedEditorHeight = (): number => {
    const editor = renderer.screen.getByRole("textbox", { name: "Message input" });
    const placement = renderer.native.applied.geometry?.placements.find(
      (candidate) => candidate.node === editor.nodeId,
    );
    assert.ok(placement, "message editor must have applied native geometry");
    return placement.contentRect.height;
  };
  try {
    await renderer.user.idle();
    assert.equal(paintedEditorHeight(), 1, "empty draft occupies one row");
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("textbox", { name: "Message input" }),
        )
      ).ok,
      true,
    );
    assert.equal(submissions.length, 0, "focusing the editor must not submit");
    assert.equal((await renderer.user.text("First line")).ok, true);
    await renderer.user.idle();
    assert.equal(paintedEditorHeight(), 1, "single-line draft occupies one row");
    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["shift"] })).ok, true);
    await renderer.user.idle();
    assert.equal(controller.snapshot.value, "First line\n");
    assert.equal(paintedEditorHeight(), 2, "two-line draft occupies two rows");
    assert.equal((await renderer.user.paste("Second 資料 👩🏽‍💻\nThird line")).ok, true);
    await renderer.user.idle();
    const expected = "First line\nSecond 資料 👩🏽‍💻\nThird line";
    assert.equal(controller.snapshot.value, expected);
    assert.equal(paintedEditorHeight(), 2, "default draft stays bounded to two rows");
    assert.equal(submissions.length, 0);
    assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
    await renderer.user.idle();
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0], expected);
    assert.equal(controller.snapshot.value, expected, "submit leaves settlement to the host");
  } finally {
    assert.equal(renderer.dispose().ok, true);
    composer.dispose();
    controller.dispose();
  }
});

void test("host state updates preserve draft selection through resize and disable submission routes", async () => {
  const controller = new TextInputController({ multiline: true, maxLength: 4_096 });
  let state: { disabled: boolean; status: "idle" | "error"; message?: string } = {
    disabled: false,
    status: "idle",
  };
  const submitted: string[] = [];
  const composer = createMultilineComposer({
    controller,
    getState: () => state,
    submit: () => {
      submitted.push(controller.snapshot.value);
    },
    height: 3,
  });
  const renderer = renderView(composer.source, {
    viewport: { columns: 48, rows: 18 },
    actions: composer.actions,
  });
  try {
    await renderer.user.idle();
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("textbox", { name: "Message input" }),
        )
      ).ok,
      true,
    );
    const text = "Exact 資料 draft\nsecond line";
    assert.equal((await renderer.user.paste(text)).ok, true);
    await renderer.user.idle();
    assert.deepEqual(submitted, []);
    assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
    await renderer.user.idle();
    assert.deepEqual(submitted, [text]);
    assert.equal(controller.snapshot.value, text);
    controller.setSelection(2, 7);
    const before = draftState(controller);
    state = { disabled: true, status: "idle", message: "Admission uncertain · reconcile" };
    composer.update();
    // The status shares its row with the 12-cell Send button; 46 columns keep the whole message.
    assert.equal((await renderer.user.resize({ columns: 46, rows: 18 })).ok, true);
    await renderer.user.idle();
    assert.deepEqual(draftState(controller), before);
    assert.match(renderer.screen.captureText(), /Admission uncertain/u);
    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
    await renderer.user.idle();
    assert.deepEqual(submitted, [text], "disabled keyboard route must not submit");
    assert.deepEqual(draftState(controller), before);
    state = { disabled: false, status: "error", message: "Send failed · draft kept" };
    composer.update();
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /Send failed/u);
    assert.deepEqual(draftState(controller), before);
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "send" }))).ok,
      true,
    );
    await renderer.user.idle();
    assert.deepEqual(submitted, [text, text], "reenabled pointer route reaches the host");
    assert.deepEqual(draftState(controller), before);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    composer.dispose();
    controller.dispose();
  }
});

void test("configured Send colors remain painted across collapsed and expanded drafts", async () => {
  const controller = new TextInputController({ multiline: true, maxLength: 4_096 });
  let submitColors = {
    background: "truecolor:123456",
    foreground: "truecolor:ffffff",
    border: "truecolor:123456",
  };
  const submitted: string[] = [];
  const composer = createMultilineComposer({
    controller,
    getState: () => ({ disabled: false, status: "idle", submitColors }),
    submit: () => {
      submitted.push(controller.snapshot.value);
    },
    height: 3,
    collapseThreshold: 80,
  });
  const renderer = renderView(composer.source, {
    viewport: { columns: 48, rows: 18 },
    actions: composer.actions,
  });
  function assertSendPaint(background: string, foreground: string): void {
    const bounds = renderer.screen.getByRole("button", { name: "send" }).node?.bounds;
    assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
    const painted = renderer.frame.spans.filter(
      (span) =>
        span.row >= bounds.row &&
        span.row < bounds.row + bounds.height &&
        span.startColumn < bounds.column + bounds.width &&
        span.startColumn + span.width > bounds.column &&
        span.text.trim().length > 0,
    );
    assert.ok(painted.length > 0, "Send text must actually be painted");
    assert.match(painted.map(({ text }) => text).join(""), /send/iu);
    for (const span of painted) {
      const style = renderer.frame.styles.find(({ id }) => id === span.styleId);
      assert.ok(style);
      assert.equal(style.background, background);
      // A collapsed draft's bordered Send draws its border in the fill colour.
      assert.equal(style.foreground, /[─│╭╮╰╯]/u.test(span.text) ? background : foreground);
    }
  }
  try {
    await renderer.user.idle();
    assertSendPaint("truecolor:123456", "truecolor:ffffff");
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("textbox", { name: "Message input" }),
        )
      ).ok,
      true,
    );
    const text = "Configured draft 資料\n".repeat(8);
    assert.equal((await renderer.user.paste(text)).ok, true);
    await renderer.user.idle();
    assert.ok(renderer.screen.getByRole("button", { name: "Expand message draft" }));
    assertSendPaint("truecolor:123456", "truecolor:ffffff");
    assert.deepEqual(submitted, []);
    submitColors = {
      background: "truecolor:654321",
      foreground: "truecolor:ffff00",
      border: "truecolor:654321",
    };
    composer.update();
    await renderer.user.idle();
    assertSendPaint("truecolor:654321", "truecolor:ffff00");
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Expand message draft" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    assertSendPaint("truecolor:654321", "truecolor:ffff00");
    assert.deepEqual(submitted, []);
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "send" }))).ok,
      true,
    );
    await renderer.user.idle();
    assert.deepEqual(submitted, [text]);
    assert.equal(controller.snapshot.value, text);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    composer.dispose();
    controller.dispose();
  }
});

void test("configured submission key preserves explicit intent and multiline draft", async () => {
  const submissions: string[] = [];
  const controller = new TextInputController({ multiline: true, maxLength: 4_096 });
  const collapsedDraft = "Pinned words 資料 👩🏽‍💻\n".repeat(8);
  controller.setValue(collapsedDraft);
  let disabled = false;
  let invalidComposer: ReturnType<typeof createMultilineComposer> | undefined;
  const composer = createMultilineComposer({
    controller,
    submitKey: "control-enter",
    getState: () => ({ disabled, status: "idle" }),
    submit: () => {
      submissions.push(controller.snapshot.value);
    },
    collapseThreshold: 80,
  });
  const renderer = renderView(composer.source, {
    viewport: { columns: 48, rows: 18 },
    actions: composer.actions,
  });

  try {
    for (const submitKey of ["invalid", null]) {
      assert.throws(() => {
        invalidComposer = createMultilineComposer({
          controller,
          submit: () => {},
          // Exercise the JavaScript boundary that bypasses the TypeScript option union.
          submitKey: submitKey as never,
          getState: () => ({ disabled: false, status: "idle" }),
        });
      }, /submitKey/u);
    }
    await renderer.user.idle();
    assert.ok(renderer.screen.captureText().includes("Draft preserved; Ctrl+Enter sends"));
    const expandButton = renderer.screen.getByRole("button", { name: "Expand message draft" });
    if (renderer.screen.queryFocused() !== expandButton.nodeId) {
      assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
      await renderer.user.idle();
    }
    assert.equal(renderer.screen.queryFocused(), expandButton.nodeId);
    assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
    await renderer.user.idle();
    assert.ok(renderer.screen.getByRole("textbox", { name: "Message input" }));
    assert.equal(controller.snapshot.value, collapsedDraft);
    assert.deepEqual(submissions, []);

    controller.setValue("");
    composer.update();
    await renderer.user.idle();
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("textbox", { name: "Message input" }),
        )
      ).ok,
      true,
    );
    assert.equal((await renderer.user.text("first  ")).ok, true);
    assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
    await renderer.user.idle();
    assert.equal(controller.snapshot.value, "first  \n");
    assert.deepEqual(submissions, []);
    assert.equal((await renderer.user.text("second")).ok, true);
    await renderer.user.idle();
    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["shift"] })).ok, true);
    await renderer.user.idle();
    assert.equal(
      (await renderer.user.paste("資料/very-long-unbroken-path-👩🏽‍💻.json\nlast  ")).ok,
      true,
    );
    await renderer.user.idle();
    const exactDraft = "first  \nsecond\n資料/very-long-unbroken-path-👩🏽‍💻.json\nlast  ";
    assert.equal(controller.snapshot.value, exactDraft);
    assert.deepEqual(submissions, []);

    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
    await renderer.user.idle();
    assert.deepEqual(submissions, [exactDraft]);
    assert.equal(controller.snapshot.value, exactDraft);

    disabled = true;
    composer.update();
    await renderer.user.idle();
    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
    await renderer.user.idle();
    assert.deepEqual(submissions, [exactDraft]);
    assert.equal(controller.snapshot.value, exactDraft);

    disabled = false;
    composer.update();
    await renderer.user.idle();
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "send" }))).ok,
      true,
    );
    await renderer.user.idle();
    assert.deepEqual(submissions, [exactDraft, exactDraft]);
    await renderer.user.idle();
  } finally {
    assert.equal(renderer.dispose().ok, true);
    invalidComposer?.dispose();
    composer.dispose();
    controller.dispose();
  }
});
