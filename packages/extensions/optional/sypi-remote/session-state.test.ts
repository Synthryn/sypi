import { describe, expect, it } from "vitest";
import { clearAcceptedSendAttachments, reconcileSendStates } from "./web/send-state.js";
import {
  createSessionState,
  createSessionControllerStore,
  createSessionStateStore,
  markSessionRead,
  MAX_SESSION_STATES,
  sessionHasPendingWork,
  sessionIndicator,
} from "./web/session-state.js";

function send(key: string, content: string, sequence: number) {
  return {
    localMessageKey: key,
    content,
    baselineIds: new Set<string>(),
    sequence,
    status: "sent",
  };
}

function message(messageKey: string, role: "user" | "assistant", text: string) {
  return { messageKey, role, text };
}

describe("remote per-session state", () => {
  it("keeps upload DOM and request payloads isolated across session switches", () => {
    type Attachment = { readonly name: string; readonly mediaType: string; readonly data: string };
    type UploadRoot = {
      readonly id: string;
      children: string[];
      replaceChildren(...children: string[]): void;
    };
    type UploadController = {
      readonly id: string;
      readonly attachments: Attachment[];
      mount(root: UploadRoot): void;
      unmount(): void;
      destroy(): void;
      select(attachment: Attachment): void;
      getAttachments(): readonly Attachment[];
    };
    const root = (id: string): UploadRoot => {
      const target: UploadRoot = {
        id,
        children: [],
        replaceChildren(...children) {
          target.children = [...children];
        },
      };
      return target;
    };
    const controllers = new Map<string, UploadController>();
    const store = createSessionControllerStore((id) => {
      let mountedRoot: UploadRoot | undefined;
      const controller: UploadController = {
        id,
        attachments: [],
        mount(target) {
          mountedRoot = target;
          target.replaceChildren(id);
        },
        unmount() {
          mountedRoot?.replaceChildren();
          mountedRoot = undefined;
        },
        destroy() {},
        select(attachment) {
          controller.attachments.splice(0, controller.attachments.length, attachment);
        },
        getAttachments() {
          return controller.attachments.map((attachment) => ({ ...attachment }));
        },
      };
      controllers.set(id, controller);
      return controller;
    });
    const requests: { id: string; attachments: readonly Attachment[] }[] = [];
    const submitAttachments = (id: string) => {
      const controller = controllers.get(id);
      requests.push({ id, attachments: controller?.getAttachments() ?? [] });
    };
    const rootA = root("a");
    const rootB = root("b");
    const first = store.activate("session-a", rootA);
    if (first === undefined) throw new Error("session-a controller was not created");
    first.select({ name: "notes.md", mediaType: "text/markdown", data: "bm90ZXM=" });
    submitAttachments("session-a");

    const second = store.activate("session-b", rootB);
    if (second === undefined) throw new Error("session-b controller was not created");
    expect(second.getAttachments()).toEqual([]);
    expect(rootA.children).toEqual([]);
    expect(rootB.children).toEqual(["session-b"]);
    submitAttachments("session-b");

    const restored = store.activate("session-a", rootA);
    if (restored === undefined) throw new Error("session-a controller was not restored");
    expect(restored.getAttachments()).toEqual([
      { name: "notes.md", mediaType: "text/markdown", data: "bm90ZXM=" },
    ]);
    expect(rootA.children).toEqual(["session-a"]);
    submitAttachments("session-a");
    expect(requests).toEqual([
      {
        id: "session-a",
        attachments: [{ name: "notes.md", mediaType: "text/markdown", data: "bm90ZXM=" }],
      },
      { id: "session-b", attachments: [] },
      {
        id: "session-a",
        attachments: [{ name: "notes.md", mediaType: "text/markdown", data: "bm90ZXM=" }],
      },
    ]);
    expect(sessionHasPendingWork(createSessionState("session-b"))).toBe(false);
  });

  it("keeps same-content optimistic sends independent across sessions", () => {
    const first = createSessionState("session-a");
    const second = createSessionState("session-b");
    first.sendStates.set("local-a", send("local-a", "same prompt", 1));
    second.sendStates.set("local-b", send("local-b", "same prompt", 1));

    reconcileSendStates(first.sendStates, [
      message("user-a", "user", "same prompt"),
      message("assistant-a", "assistant", "first reply"),
    ]);
    reconcileSendStates(second.sendStates, [
      message("user-b", "user", "same prompt"),
      message("assistant-b", "assistant", "second reply"),
    ]);

    expect(first.sendStates.get("local-a")).toMatchObject({
      remoteMessageKey: "user-a",
      assistantMessageKey: "assistant-a",
      status: "completed",
    });
    expect(second.sendStates.get("local-b")).toMatchObject({
      remoteMessageKey: "user-b",
      assistantMessageKey: "assistant-b",
      status: "completed",
    });
  });

  it("keeps a late accepted send from clearing the active session attachments", async () => {
    type Attachment = { readonly name: string; readonly mediaType: string; readonly data: string };
    type UploadRoot = {
      readonly id: string;
      replaceChildren(...children: string[]): void;
    };
    type UploadController = {
      readonly id: string;
      readonly attachments: Attachment[];
      mount(root: UploadRoot): void;
      unmount(): void;
      destroy(): void;
      select(attachment: Attachment): void;
      clear(): void;
      getAttachments(): readonly Attachment[];
    };
    const attachmentA = { name: "a.md", mediaType: "text/markdown", data: "YQ==" };
    const attachmentB = { name: "b.png", mediaType: "image/png", data: "Yg==" };
    const controllers = new Map<string, UploadController>();
    const store = createSessionControllerStore((id) => {
      const controller: UploadController = {
        id,
        attachments: [],
        mount() {},
        unmount() {},
        destroy() {},
        select(attachment) {
          controller.attachments.splice(0, controller.attachments.length, attachment);
        },
        clear() {
          controller.attachments.splice(0, controller.attachments.length);
        },
        getAttachments() {
          return controller.attachments.map((attachment) => ({ ...attachment }));
        },
      };
      controllers.set(id, controller);
      return controller;
    });
    const sessionA = createSessionState("session-a");
    const sessionB = createSessionState("session-b");
    const first = store.activate("session-a");
    if (first === undefined) throw new Error("session-a controller was not created");
    first.select(attachmentA);
    sessionA.attachments = [attachmentA];
    const pendingSend = { status: "sending" };
    const sendingController = store.get("session-a");
    const accepted = Promise.resolve({ status: 202, queued: false });

    const second = store.activate("session-b");
    if (second === undefined) throw new Error("session-b controller was not created");
    second.select(attachmentB);
    sessionB.attachments = [attachmentB];
    sessionB.composerDraft = "draft for b";
    const result = await accepted;
    expect(result.status).toBe(202);
    if (clearAcceptedSendAttachments(pendingSend, sessionA, sendingController)) {
      pendingSend.status = result.queued ? "queued" : "sent";
    }

    expect(controllers.get("session-a")?.getAttachments()).toEqual([]);
    expect(sessionA.attachments).toEqual([]);
    expect(controllers.get("session-b")?.getAttachments()).toEqual([attachmentB]);
    expect(sessionB.attachments).toEqual([attachmentB]);
    expect(sessionB.composerDraft).toBe("draft for b");
    expect(pendingSend.status).toBe("sent");
  });

  it("reports running, unread, and error indicators per session", () => {
    const session = createSessionState("session-a");
    session.streamMessage = { role: "assistant", content: "partial" };
    session.sendStates.set("running", { status: "running" });
    expect(sessionIndicator(session)).toMatchObject({ running: true, unread: 0, error: false });

    session.streamMessage = undefined;
    session.sendStates.clear();
    session.sendStates.set("done", { status: "completed", unread: true });
    session.sendStates.set("failed", { status: "failed" });
    expect(sessionIndicator(session)).toMatchObject({ running: false, unread: 1, error: true });

    const store = createSessionStateStore();
    const active = store.activate("session-a");
    if (active === undefined) throw new Error("active session was not created");
    active.sendStates.set("read", { status: "completed", unread: true });
    expect(sessionIndicator(active).unread).toBe(1);
    store.activate("session-a");
    expect(sessionIndicator(active).unread).toBe(0);
  });

  it("keeps active completions read while background completions stay unread", () => {
    const active = createSessionState("session-active");
    active.sendStates.set("active-send", send("active-send", "prompt", 1));
    reconcileSendStates(active.sendStates, [
      message("user-active", "user", "prompt"),
      message("assistant-active", "assistant", "reply"),
    ]);
    markSessionRead(active);
    expect(sessionIndicator(active).unread).toBe(0);

    const background = createSessionState("session-background");
    background.sendStates.set("background-send", send("background-send", "prompt", 1));
    reconcileSendStates(background.sendStates, [
      message("user-background", "user", "prompt"),
      message("assistant-background", "assistant", "reply"),
    ]);
    expect(sessionIndicator(background).unread).toBe(1);
  });

  it("settles an inactive session from its terminal event", () => {
    const background = createSessionState("session-background");
    background.sendStates.set("background-send", send("background-send", "prompt", 1));
    reconcileSendStates(background.sendStates, [
      message("assistant-background", "assistant", "reply"),
    ]);

    expect(background.sendStates.get("background-send")).toMatchObject({
      status: "completed",
      unread: true,
    });
    expect(sessionIndicator(background)).toMatchObject({ running: false, unread: 1 });
  });

  it("bounds retained sessions while preserving pending work before idle state", () => {
    const store = createSessionStateStore(2);
    const first = store.activate("session-a");
    if (first === undefined) throw new Error("first session was not created");
    first.composerDraft = "keep this draft";
    store.activate("session-b");
    store.activate("session-c");
    expect(store.size()).toBe(2);
    expect(store.has("session-a")).toBe(true);
    expect(store.has("session-b")).toBe(false);

    for (let index = 0; index < MAX_SESSION_STATES + 4; index += 1) store.get(`session-${index}`);
    expect(store.size()).toBeLessThanOrEqual(MAX_SESSION_STATES);
  });

  it("refuses a new session when every retained session has pending work", () => {
    const store = createSessionStateStore(2);
    const first = store.activate("session-a");
    if (first === undefined) throw new Error("first session was not created");
    first.composerDraft = "keep draft";
    const second = store.activate("session-b");
    if (second === undefined) throw new Error("second session was not created");
    second.sendStates.set("send-b", { status: "running" });
    expect(store.get("session-c")).toBeUndefined();
    expect(store.size()).toBe(2);
    expect(store.has("session-a")).toBe(true);
    expect(store.has("session-b")).toBe(true);
  });

  it("notifies upload cleanup when an idle session is evicted", () => {
    const evicted: string[] = [];
    const store = createSessionStateStore(2, (session) => evicted.push(session.id));
    store.activate("session-a");
    store.activate("session-b");
    store.activate("session-c");

    expect(evicted).toEqual(["session-a"]);
  });
});
