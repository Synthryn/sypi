import { describe, expect, it } from "vitest";

import {
  DialogController,
  SelectionController,
  TabsController,
  TranscriptController,
  TextInputController,
  VirtualizationController,
  type ControllerResult,
} from "../src/index.ts";

function requireSuccess<Value>(result: ControllerResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected controller failure: ${result.error.code}`);
  return result.value;
}

describe("SyTUI headless controllers", () => {
  it("keeps keyboard, pointer, and command selection on one semantic path", () => {
    const controller = new SelectionController({
      items: [
        { id: "one", label: "one" },
        { id: "two", label: "two" },
        { id: "three", label: "three" },
      ],
    });
    const revisions: bigint[] = [];
    const unsubscribe = controller.subscribe((snapshot) => revisions.push(snapshot.revision));

    const keyboard = requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowDown" }));
    const pointer = requireSuccess(
      controller.dispatch({ kind: "pointer", gesture: "activate", index: 2 }),
    );
    const command = requireSuccess(
      controller.dispatch({ kind: "command", commandId: "selection.select", index: 1 }),
    );

    expect(keyboard.commandId).toBe("selection.next");
    expect(pointer.commandId).toBe("selection.select");
    expect(command.commandId).toBe(pointer.commandId);
    expect(command.snapshot.activeIndex).toBe(1);
    expect(command.snapshot.selectedIndices).toEqual([1]);
    expect(revisions).toEqual([1n, 2n, 3n]);
    unsubscribe();
    expect(controller.dispose()).toEqual({ ok: true, value: null });
    expect(controller.dispatch({ kind: "command", commandId: "selection.next" })).toMatchObject({
      ok: false,
      error: { code: "controller-disposed" },
    });
  });

  it("skips disabled items for every selection route", () => {
    const controller = new SelectionController({
      items: [
        { id: "one", label: "one" },
        { id: "disabled", label: "disabled", disabled: true },
        { id: "three", label: "three" },
      ],
      selectedIndex: 1,
      loop: true,
    });

    expect(controller.snapshot).toMatchObject({ activeIndex: 0, selectedIndices: [0] });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowDown" })),
    ).toMatchObject({
      snapshot: { activeIndex: 2 },
    });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowDown" })),
    ).toMatchObject({
      snapshot: { activeIndex: 0 },
    });
    expect(controller.dispatch({ kind: "pointer", gesture: "activate", index: 1 })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });

    const empty = new SelectionController({
      items: [
        { id: "disabled-one", label: "one", disabled: true },
        { id: "disabled-two", label: "two", disabled: true },
      ],
    });
    expect(empty.snapshot).toMatchObject({ activeIndex: -1, selectedIndices: [] });
    expect(empty.dispatch({ kind: "keyboard", key: "ArrowDown" })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
  });

  it("navigates tabs horizontally without removing vertical selection keys", () => {
    const controller = new TabsController({
      items: [
        { id: "one", label: "one" },
        { id: "disabled", label: "disabled", disabled: true },
        { id: "three", label: "three" },
      ],
      loop: true,
    });

    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowRight" })),
    ).toMatchObject({
      commandId: "selection.next",
      snapshot: { activeIndex: 2 },
    });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowLeft" })),
    ).toMatchObject({
      commandId: "selection.previous",
      snapshot: { activeIndex: 0 },
    });
    expect(
      requireSuccess(controller.dispatch({ kind: "keyboard", key: "ArrowDown" })),
    ).toMatchObject({
      commandId: "selection.next",
      snapshot: { activeIndex: 2 },
    });
    expect(controller.dispatch({ kind: "pointer", gesture: "activate", index: 1 })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
  });

  it("traps dialog dismissal and preserves text editing state", () => {
    const dialog = new DialogController({ focusableIds: ["confirm", "cancel"] });
    expect(requireSuccess(dialog.open("open-button")).open).toBe(true);
    const closed = requireSuccess(dialog.dispatch({ kind: "keyboard", key: "Escape" }));
    expect(closed.commandId).toBe("dialog.close");
    expect(closed.snapshot.open).toBe(false);

    const input = new TextInputController({ value: "ok" });
    requireSuccess(input.dispatch({ kind: "pointer", gesture: "activate" }));
    requireSuccess(input.dispatch({ kind: "keyboard", key: "ArrowLeft" }));
    requireSuccess(input.dispatch({ kind: "keyboard", key: "Backspace" }));
    expect(input.snapshot).toMatchObject({ value: "k", cursor: 0, focused: true });
    requireSuccess(input.dispatch({ kind: "command", commandId: "input.insert", text: "O" }));
    expect(input.snapshot.value).toBe("Ok");
  });

  it("bounds virtualization and cleans subscriptions without retaining listeners", () => {
    const virtualization = new VirtualizationController({
      itemCount: 100,
      viewportSize: 5,
      overscan: 2,
    });
    const updates: bigint[] = [];
    const unsubscribe = virtualization.subscribe((snapshot) => updates.push(snapshot.revision));
    requireSuccess(virtualization.dispatch({ kind: "pointer", gesture: "scroll", delta: 20 }));
    expect(virtualization.snapshot).toMatchObject({ offset: 20, start: 18, end: 27 });
    requireSuccess(virtualization.resize(10));
    expect(virtualization.snapshot).toMatchObject({ offset: 20, start: 18, end: 32 });
    unsubscribe();
    requireSuccess(virtualization.scrollTo(99));
    expect(updates).toEqual([1n, 2n]);
    expect(virtualization.snapshot.offset).toBe(90);
  });

  it("keeps committed mutations successful when a subscriber throws", () => {
    const selection = new SelectionController({
      items: [
        { id: "one", label: "one" },
        { id: "two", label: "two" },
      ],
    });
    let failedSelectionNotifications = 0;
    let selectionNotifications = 0;
    selection.subscribe(() => {
      failedSelectionNotifications += 1;
      throw new Error("broken selection subscriber");
    });
    selection.subscribe(() => {
      selectionNotifications += 1;
    });

    expect(selection.dispatch({ kind: "keyboard", key: "ArrowDown" })).toMatchObject({
      ok: true,
      value: { snapshot: { revision: 1n, activeIndex: 1 } },
    });
    expect(selection.listenerFailure).toMatchObject({
      code: "controller-listener-failed",
      operation: "controller.notify",
      received: ["Error:27"],
    });
    expect(selection.dispatch({ kind: "keyboard", key: "ArrowUp" })).toMatchObject({
      ok: true,
      value: { snapshot: { revision: 2n, activeIndex: 0 } },
    });
    expect(selection.listenerFailure).toMatchObject({
      code: "controller-listener-failed",
      received: ["Error:27"],
    });
    expect(failedSelectionNotifications).toBe(1);
    expect(selectionNotifications).toBe(2);

    const transcript = new TranscriptController();
    transcript.subscribe(() => {
      throw new Error("broken transcript subscriber");
    });
    expect(
      transcript.append({ id: "one", content: "one", kind: "plain", role: "assistant" }),
    ).toMatchObject({
      ok: true,
      value: { revision: 1n, entries: [{ id: "one" }] },
    });
    expect(transcript.snapshot.revision).toBe(1n);
  });
});
