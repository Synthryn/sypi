import { afterEach, describe, expect, it } from "vitest";
import { selectDraft, selectSessionUi } from "../../../../../apps/sypi/src/state/selectors.ts";
import { mount } from "./harness.tsx";
import {
  MESSAGE_EDIT,
  MESSAGE_EDIT_CANCEL,
  MESSAGE_EDIT_LAST,
  MESSAGE_RESEND,
} from "../../../../../apps/sypi/src/features/prompt-history/ids.ts";

type Mounted = Awaited<ReturnType<typeof mount>>;
const open: Mounted[] = [];
afterEach(async () => {
  for (const m of open.splice(0)) await m.view.unmount();
});
async function start(options: Parameters<typeof mount>[0] = {}): Promise<Mounted> {
  const m = await mount(options);
  open.push(m);
  return m;
}
const draft = (m: Mounted): string => selectDraft(m.client.get(), "s1");
const editing = (m: Mounted) => selectSessionUi(m.client.get(), "s1").editing;

describe("edit a message", () => {
  it("puts the message in the composer with a banner that names its number", async () => {
    const m = await start();
    m.client.setDraft("s1", "half typed");
    await m.actions.run(MESSAGE_EDIT, "user-s11");
    await m.settle();
    expect(draft(m)).toBe("add a dark mode toggle");
    expect(m.frame()).toContain("Editing message 2 - Enter resends as a new branch, Esc cancels");
  });

  it("cancelling brings the earlier draft back and removes the banner", async () => {
    const m = await start();
    m.client.setDraft("s1", "half typed");
    await m.actions.run(MESSAGE_EDIT, "user-s10");
    await m.actions.run(MESSAGE_EDIT, "user-s11");
    await m.actions.run(MESSAGE_EDIT_CANCEL);
    await m.settle();
    expect(draft(m)).toBe("half typed");
    expect(editing(m)).toBeUndefined();
    expect(m.frame()).not.toContain("Editing message");
  });

  it("resending forks from the reply before the message, then sends the new text", async () => {
    const m = await start();
    await m.actions.run(MESSAGE_EDIT, "user-s11");
    const result = await m.actions.run(MESSAGE_RESEND, "add a light mode toggle");
    expect(result).toEqual({ ok: true });
    expect(m.calls.forks).toEqual(["assistant-s10"]);
    expect(m.calls.sent).toEqual(["add a light mode toggle"]);
    expect(editing(m)).toBeUndefined();
    expect(draft(m)).toBe("");
  });

  it("starts a fresh session when the first message is edited", async () => {
    const m = await start();
    await m.actions.run(MESSAGE_EDIT, "user-s10");
    await m.actions.run(MESSAGE_RESEND, "fix the signup bug");
    expect(m.calls.forks).toEqual([]);
    expect(m.calls.fresh).toEqual([1]);
    expect(m.calls.sent).toEqual(["fix the signup bug"]);
  });

  it("keeps editing and sends nothing when the fork is refused", async () => {
    const m = await start({ forkResult: { ok: false, reason: "a run is active" } });
    await m.actions.run(MESSAGE_EDIT, "user-s11");
    expect(await m.actions.run(MESSAGE_RESEND, "changed")).toEqual({
      ok: false,
      reason: "Could not resend: a run is active",
    });
    expect(m.calls.sent).toEqual([]);
    expect(editing(m)?.messageId).toBe("user-s11");
  });

  it("refuses an empty resend", async () => {
    const m = await start();
    await m.actions.run(MESSAGE_EDIT, "user-s11");
    expect(await m.actions.run(MESSAGE_RESEND, "  ")).toEqual({
      ok: false,
      reason: "Write the new message before resending",
    });
    expect(m.calls.forks).toEqual([]);
  });

  it("edits the latest message of yours when no message is named", async () => {
    const m = await start();
    await m.actions.run(MESSAGE_EDIT_LAST);
    expect(draft(m)).toBe("add a dark mode toggle");
  });

  it("words the banner from the settings", async () => {
    const m = await start({
      settings: {
        promptHistory: { editBanner: "Revising #{n} ({cancel} to stop)", cancelKey: "ctrl+g" },
      },
    });
    await m.actions.run(MESSAGE_EDIT, "user-s10");
    await m.settle();
    expect(m.frame()).toContain("Revising #1 (Ctrl+G to stop)");
  });
});
