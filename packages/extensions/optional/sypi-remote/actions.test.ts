import { describe, expect, it, vi } from "vitest";
import {
  createActionController,
  DEFAULT_ACTIONS,
  DEFAULT_QUICK_ACTIONS,
  terminalTextForKey,
  terminalTextForKeyboardEvent,
} from "./web/actions.js";

describe("remote action controller", () => {
  it("maps terminal arrows and modifier keys without stealing browser shortcuts", () => {
    expect(terminalTextForKey("left")).toBe("\u001b[D");
    expect(terminalTextForKey("→")).toBe("\u001b[C");
    expect(terminalTextForKeyboardEvent({ key: "ArrowUp" })).toBe("\u001b[A");
    expect(terminalTextForKeyboardEvent({ key: "Tab", shiftKey: true })).toBe("\u001b[Z");
    expect(terminalTextForKeyboardEvent({ key: "c", ctrlKey: true })).toBe("\u0003");
    expect(terminalTextForKeyboardEvent({ key: "v", metaKey: true })).toBeUndefined();
    expect(terminalTextForKeyboardEvent({ key: "a", isComposing: true })).toBeUndefined();
  });

  it("copies and pastes through injected clipboard boundaries", async () => {
    const writes: string[] = [];
    const clipboard = {
      readText: vi.fn<() => Promise<string>>(async () => "pasted text"),
      writeText: vi.fn<(value: string) => Promise<void>>(async (value: string) => {
        writes.push(value);
      }),
    };
    const target = {
      value: "hello",
      selectionStart: 5,
      selectionEnd: 5,
      focus: vi.fn<() => void>(),
      setRangeText(text: string, start: number, end: number) {
        this.value = `${this.value.slice(0, start)}${text}${this.value.slice(end)}`;
      },
    };
    const statuses: string[] = [];
    const controller = createActionController({
      clipboard,
      composer: target,
      lastAssistantMessage: { role: "assistant", text: "last reply" },
      onStatus: ({ message }: { message: string }) => statuses.push(message),
    });

    await expect(controller.run("copy-last")).resolves.toMatchObject({ ok: true });
    await expect(controller.run("paste")).resolves.toMatchObject({ ok: true, text: "pasted text" });
    expect(writes).toEqual(["last reply"]);
    expect(target.value).toBe("hellopasted text");
    expect(statuses.at(-1)).toBe("Clipboard pasted");
  });

  it("keeps offline and reconnect actions observable through hooks", async () => {
    const onReconnect = vi.fn<() => Promise<void>>(async () => undefined);
    const onConnection = vi.fn<(online: boolean, detail: unknown) => void>();
    const statuses: string[] = [];
    const controller = createActionController({
      onReconnect,
      onConnection,
      online: true,
      onStatus: ({ message }: { message: string }) => statuses.push(message),
    });
    expect(controller.setOnline(true)).toBe(true);
    expect(statuses).toEqual([]);
    expect(onConnection).not.toHaveBeenCalled();
    expect(controller.setOnline(false)).toBe(false);
    expect(controller.state().status?.message).toBe("Offline; queued work will wait for reconnect");
    expect(statuses).toHaveLength(1);
    await expect(controller.run("reconnect")).resolves.toMatchObject({ ok: true });
    expect(onReconnect).toHaveBeenCalledOnce();
    expect(onConnection).toHaveBeenCalledWith(false, expect.anything());
  });

  it("routes dictation and speech through injected browser hooks", async () => {
    const listeners = new Map<string, (event: Record<string, unknown>) => void>();
    const recognition = {
      addEventListener: vi.fn<
        (name: string, handler: (event: Record<string, unknown>) => void) => void
      >((name, handler) => listeners.set(name, handler)),
      start: vi.fn<() => void>(),
      stop: vi.fn<() => void>(),
    };
    const target = {
      value: "",
      selectionStart: 0,
      selectionEnd: 0,
      focus: vi.fn<() => void>(),
      setRangeText(text: string) {
        this.value += text;
      },
    };
    const speech = {
      speak: vi.fn<(utterance: { text: string }) => void>(),
      cancel: vi.fn<() => void>(),
    };
    const controller = createActionController({
      composer: target,
      speechRecognitionFactory: vi.fn<() => typeof recognition>(() => recognition),
      speechSynthesis: speech,
      lastAssistantMessage: "read this",
    });

    await expect(controller.startDictation()).resolves.toMatchObject({ ok: true });
    listeners.get("result")?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: "say this" } }],
    });
    expect(target.value).toBe("say this");
    expect(controller.stopDictation()).toMatchObject({ ok: true });
    expect(recognition.stop).toHaveBeenCalledOnce();
    await expect(controller.speakLast()).resolves.toMatchObject({ ok: true, text: "read this" });
    expect(speech.speak).toHaveBeenCalledOnce();
    expect(controller.stopSpeaking()).toMatchObject({ ok: true });
    expect(speech.cancel).toHaveBeenCalled();
  });

  it("turns image clipboard items into photo attachments", async () => {
    const photo = new Blob(["png"], { type: "image/png" });
    const onFiles = vi.fn<(files: readonly Blob[], detail: Record<string, unknown>) => void>();
    const controller = createActionController({
      clipboard: {
        read: vi.fn<() => Promise<readonly unknown[]>>(async () => [
          { types: ["image/png"], getType: async () => photo },
        ]),
      },
      onFiles,
    });

    await expect(controller.run("paste")).resolves.toMatchObject({ ok: true, kind: "photos" });
    expect(onFiles).toHaveBeenCalledWith(
      [expect.anything()],
      expect.objectContaining({ kind: "photos" }),
    );
  });

  it("supports custom actions and agent switching without inert buttons", async () => {
    const onAgentChange = vi.fn<(agent: string, detail: Record<string, unknown>) => Promise<void>>(
      async () => undefined,
    );
    const onAction = vi.fn<(id: string, result: unknown, detail: unknown) => void>();
    const custom = vi.fn<(context: unknown) => Promise<{ ok: boolean }>>(async () => ({
      ok: true,
    }));
    const controller = createActionController({
      agents: ["plan", "build"],
      onAgentChange,
      onAction,
      actions: [{ id: "custom", label: "Custom", description: "Run custom", run: custom }],
    });

    expect(DEFAULT_ACTIONS.some((action) => action.id === "command-palette")).toBe(true);
    expect(DEFAULT_QUICK_ACTIONS).toContain("reconnect");
    expect(controller.registerAction({ id: "another", label: "Another", run: () => true })).toBe(
      true,
    );
    await expect(controller.run("custom")).resolves.toEqual({ ok: true });
    await expect(controller.run("agent-next")).resolves.toMatchObject({ ok: true });
    expect(custom).toHaveBeenCalledOnce();
    expect(onAgentChange).toHaveBeenCalledWith("build", expect.objectContaining({ direction: 1 }));
    expect(onAction).toHaveBeenCalledWith("custom", { ok: true }, expect.anything());
  });

  it("reports permission and capability failures instead of silently doing nothing", async () => {
    const statuses: Array<{ message: string; kind: string }> = [];
    const controller = createActionController({
      onStatus: (status: { message: string; kind: string }) => statuses.push(status),
    });
    await expect(controller.run("paste")).resolves.toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(statuses.at(-1)).toMatchObject({ kind: "warning" });
    expect(statuses.at(-1)?.message).toBe("Clipboard access is unavailable");
  });

  it("keeps native action failures out of visible copy while retaining a safe reason", async () => {
    const clipboardController = createActionController({
      clipboard: {
        writeText: vi.fn<(_value: string) => Promise<void>>(async () => {
          throw new Error("clipboard: private device detail /Users/dev/secret");
        }),
      },
      lastAssistantMessage: "last reply",
    });
    const clipboardResult = await clipboardController.copyLast();
    expect(clipboardResult.reason).toContain("private device detail");
    expect(clipboardController.state().status).toMatchObject({
      message: "Clipboard action could not be completed",
      kind: "error",
    });

    class FailingRecognition {
      start(): void {
        throw new Error("speech recognition: private device detail");
      }
    }
    const voiceController = createActionController({ speechRecognition: FailingRecognition });
    const voiceResult = await voiceController.startDictation();
    expect(voiceResult.reason).toContain("private device detail");
    expect(voiceController.state().status).toMatchObject({
      message: "Voice input could not start",
      kind: "error",
    });

    const speech = {
      speak: vi.fn<(_utterance: { text: string }) => void>(() => {
        throw new Error("speech: private device detail");
      }),
      cancel: vi.fn<() => void>(),
    };
    const speechController = createActionController({
      speechSynthesis: speech,
      lastAssistantMessage: "read this",
    });
    const speechResult = await speechController.speakLast();
    expect(speechResult.reason).toContain("private device detail");
    expect(speechController.state().status).toMatchObject({
      message: "Read aloud could not start",
      kind: "error",
    });
  });
});
