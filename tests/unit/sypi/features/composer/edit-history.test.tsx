import { describe, expect, it } from "vitest";
import { seed } from "../prompt-history/harness.tsx";
import {
  MESSAGE_EDIT_CANCEL,
  MESSAGE_RESEND,
} from "../../../../../apps/sypi/src/features/prompt-history/ids.ts";
import { mount } from "./harness.tsx";

type Mounted = Awaited<ReturnType<typeof mount>>;

async function withHistory(settings: Record<string, Record<string, unknown>> = {}) {
  const m = await mount(settings);
  seed(m.client, "a", "Work", [
    ["fix the login bug", "fixed"],
    ["add dark mode", "added"],
  ]);
  m.client.switchSession("a");
  await m.settle();
  return m;
}

/** Records what the edit actions are asked, standing in for the prompt-history feature. */
function spyOnEdit(m: Mounted) {
  const resent: string[] = [];
  let cancelled = 0;
  m.actions.provide({
    id: MESSAGE_RESEND,
    title: "resend",
    run: (text) => void resent.push(text ?? ""),
  });
  m.actions.provide({ id: MESSAGE_EDIT_CANCEL, title: "cancel", run: () => void (cancelled += 1) });
  m.client.setEditing("a", { messageId: "user-a1", number: 2, stash: "" });
  m.client.setDraft("a", "add light mode");
  return { resent, cancelled: () => cancelled };
}

describe("composer history after a resume", () => {
  it("Up recalls the session's own earlier prompts, newest first", async () => {
    const m = await withHistory();
    await m.view.user.keyboard("{ArrowUp}");
    expect(m.view.frame()).toContain("add dark mode");
    await m.view.user.keyboard("{ArrowUp}");
    expect(m.view.frame()).toContain("fix the login bug");
    await m.view.unmount();
  });

  it("walks only an empty composer when the setting says so", async () => {
    const m = await withHistory({ promptHistory: { walk: "empty" } });
    await m.view.user.keyboard("half typed{ArrowUp}");
    expect(m.view.frame()).toContain("half typed");
    expect(m.view.frame()).not.toContain("add dark mode");
    m.client.setDraft("a", "");
    await m.settle();
    await m.view.user.keyboard("{ArrowUp}");
    expect(m.view.frame()).toContain("add dark mode");
    await m.view.unmount();
  });
});

describe("composer while editing a past message", () => {
  it("Enter resends the text as typed instead of sending it or running a command", async () => {
    const m = await withHistory();
    const spy = spyOnEdit(m);
    await m.settle();
    await m.view.user.keyboard("{Enter}");
    expect(spy.resent).toEqual(["add light mode"]);
    expect(m.sent).toEqual([]);
    m.client.setDraft("a", "/help");
    await m.settle();
    await m.view.user.keyboard("{Enter}");
    expect(spy.resent).toEqual(["add light mode", "/help"]);
    await m.view.unmount();
  });

  it("Escape cancels the edit, unless the cancel key setting is empty", async () => {
    const m = await withHistory();
    const spy = spyOnEdit(m);
    await m.settle();
    await m.view.user.keyboard("{Escape}");
    expect(spy.cancelled()).toBe(1);
    await m.view.unmount();
    const off = await withHistory({ promptHistory: { cancelKey: "" } });
    const quiet = spyOnEdit(off);
    await off.settle();
    await off.view.user.keyboard("{Escape}");
    expect(quiet.cancelled()).toBe(0);
    await off.view.unmount();
  });

  it("does not walk history while editing", async () => {
    const m = await withHistory();
    spyOnEdit(m);
    await m.settle();
    await m.view.user.keyboard("{ArrowUp}");
    expect(m.view.frame()).toContain("add light mode");
    await m.view.unmount();
  });
});
