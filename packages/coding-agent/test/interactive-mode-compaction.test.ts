import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { ImageContent } from "@synthryn/sypi-ai";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

/** A queue entry whose composer text needed no pinning. */
function entry(
  text: string,
  mode: "steer" | "followUp",
): { text: string; originalText: string; images: ImageContent[]; mode: "steer" | "followUp" } {
  return { text, originalText: text, images: [], mode };
}

describe("InteractiveMode compaction events", () => {
  test("reports model promotion as a context-preserving compaction fallback", async () => {
    const fakeThis = {
      isInitialized: true,
      showStatus: vi.fn<(message: string) => void>(),
    };
    const handleEvent = Reflect.get(InteractiveMode.prototype, "handleEvent") as (
      this: typeof fakeThis,
      event: {
        type: "compaction_promotion";
        reason: "threshold" | "overflow";
        previousModel: { provider: string; id: string };
        model: { provider: string; id: string };
      },
    ) => Promise<void>;

    await handleEvent.call(fakeThis, {
      type: "compaction_promotion",
      reason: "threshold",
      previousModel: { provider: "first", id: "small" },
      model: { provider: "second", id: "large" },
    });

    expect(fakeThis.showStatus).toHaveBeenCalledWith(
      "compaction: promoted first/small to second/large; context kept",
    );
  });

  test("preserves rendered scrollback and appends a compaction boundary", async () => {
    const fakeThis = {
      isInitialized: true,
      autoCompactionEscapeHandler: undefined as (() => void) | undefined,
      autoCompactionLoader: undefined,
      defaultEditor: {},
      statusContainer: { clear: vi.fn<() => void>() },
      chatContainer: { clear: vi.fn<() => void>() },
      rebuildChatFromMessages: vi.fn<() => void>(),
      addMessageToChat: vi.fn<(message: unknown) => void>(),
      showError: vi.fn<(message: string) => void>(),
      showStatus: vi.fn<(message: string) => void>(),
      clearStatusIndicator: vi.fn<() => void>(),
      flushCompactionQueue: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      checkShutdownRequested: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      herdrReporter: { setAgentActive: vi.fn<(active: boolean) => void>() },
      session: { isIdle: true },
      settingsManager: { getShowTerminalProgress: () => false },
      ui: {
        requestRender: vi.fn<() => void>(),
        terminal: { setProgress: vi.fn<(value: number) => void>() },
      },
    };

    const handleEvent = Reflect.get(InteractiveMode.prototype, "handleEvent") as (
      this: typeof fakeThis,
      event: {
        type: "compaction_end";
        reason: "manual" | "threshold" | "overflow";
        result: { tokensBefore: number; summary: string } | undefined;
        aborted: boolean;
        willRetry: boolean;
        errorMessage?: string;
      },
    ) => Promise<void>;

    await handleEvent.call(fakeThis, {
      type: "compaction_end",
      reason: "manual",
      result: {
        tokensBefore: 123,
        summary: "summary",
      },
      aborted: false,
      willRetry: false,
    });

    expect(fakeThis.chatContainer.clear).not.toHaveBeenCalled();
    expect(fakeThis.rebuildChatFromMessages).not.toHaveBeenCalled();
    expect(fakeThis.addMessageToChat).toHaveBeenCalledTimes(1);
    expect(fakeThis.addMessageToChat).toHaveBeenCalledWith(
      expect.objectContaining({
        role: "compactionSummary",
        tokensBefore: 123,
        summary: "summary",
      }),
    );
    expect(fakeThis.showStatus).toHaveBeenCalledWith(
      "compaction: context replaced; previous prompt-cache prefix no longer applies",
    );
    expect(fakeThis.flushCompactionQueue).toHaveBeenCalledWith({ willRetry: false });
  });

  test("preserves steering behavior when flushing into an active agent run", async () => {
    const fakeThis = {
      compactionQueuedMessages: [
        {
          text: "change direction",
          originalText: "change direction",
          images: [] as ImageContent[],
          mode: "steer" as const,
        },
      ],
      session: {
        clearQueue: vi.fn<() => void>(),
        prompt: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
        steer: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
        followUp: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      },
      isExtensionCommand: vi.fn<() => boolean>().mockReturnValue(false),
      updatePendingMessagesDisplay: vi.fn<() => void>(),
      showError: vi.fn<(message: string) => void>(),
    };

    const flushCompactionQueue = Reflect.get(InteractiveMode.prototype, "flushCompactionQueue") as (
      this: typeof fakeThis,
      options?: { willRetry?: boolean },
    ) => Promise<void>;

    await flushCompactionQueue.call(fakeThis, { willRetry: false });

    expect(fakeThis.session.prompt).toHaveBeenCalledWith("change direction", {
      streamingBehavior: "steer",
    });
    expect(fakeThis.compactionQueuedMessages).toEqual([]);
    expect(fakeThis.showError).not.toHaveBeenCalled();
  });

  test("flushes queued images with their message on both lanes", async () => {
    const firstImage: ImageContent = { type: "image", mimeType: "image/png", data: "first" };
    const followUpImage: ImageContent = { type: "image", mimeType: "image/png", data: "second" };
    const fakeThis = {
      compactionQueuedMessages: [
        {
          text: "look at this",
          originalText: "look at this",
          images: [firstImage],
          mode: "steer" as const,
        },
        {
          text: "and afterwards",
          originalText: "and afterwards",
          images: [followUpImage],
          mode: "followUp" as const,
        },
      ],
      session: {
        clearQueue: vi.fn<() => void>(),
        prompt: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
        steer: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
        followUp: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      },
      isExtensionCommand: vi.fn<() => boolean>().mockReturnValue(false),
      updatePendingMessagesDisplay: vi.fn<() => void>(),
      showError: vi.fn<(message: string) => void>(),
    };

    const flushCompactionQueue = Reflect.get(InteractiveMode.prototype, "flushCompactionQueue") as (
      this: typeof fakeThis,
      options?: { willRetry?: boolean },
    ) => Promise<void>;

    await flushCompactionQueue.call(fakeThis, { willRetry: false });

    expect(fakeThis.session.prompt).toHaveBeenCalledWith("look at this", {
      streamingBehavior: "steer",
      images: [firstImage],
    });
    expect(fakeThis.session.followUp).toHaveBeenCalledWith("and afterwards", [followUpImage]);
    expect(fakeThis.showError).not.toHaveBeenCalled();
  });

  test("queues pinned images alongside the message text", () => {
    const image: ImageContent = { type: "image", mimeType: "image/png", data: "pinned" };
    const fakeThis = {
      compactionQueuedMessages: [] as Array<{
        text: string;
        originalText: string;
        images: ImageContent[];
        mode: "steer" | "followUp";
      }>,
      editor: {
        addToHistory: vi.fn<(text: string) => void>(),
        setText: vi.fn<(text: string) => void>(),
      },
      updatePendingMessagesDisplay: vi.fn<() => void>(),
      showStatus: vi.fn<(message: string) => void>(),
    };

    const queueCompactionMessage = Reflect.get(
      InteractiveMode.prototype,
      "queueCompactionMessage",
    ) as (
      this: typeof fakeThis,
      prompt: { text: string; images: ImageContent[] },
      originalText: string,
      mode: "steer" | "followUp",
    ) => void;

    queueCompactionMessage.call(
      fakeThis,
      { text: "with image [pinned]", images: [image] },
      "with image",
      "steer",
    );

    expect(fakeThis.compactionQueuedMessages).toEqual([
      { text: "with image [pinned]", originalText: "with image", images: [image], mode: "steer" },
    ]);
    // History records what the user typed, not the expanded pin.
    expect(fakeThis.editor.addToHistory).toHaveBeenCalledWith("with image");
    expect(fakeThis.editor.setText).toHaveBeenCalledWith("");
  });

  test("expands @file mentions before queueing a follow-up during compaction", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-compaction-queue-"));
    try {
      writeFileSync(join(dir, "note.txt"), "hello notes");
      const fakeThis = {
        editor: {
          getText: () => "please read @note.txt",
          setText: vi.fn<(text: string) => void>(),
          addToHistory: vi.fn<(text: string) => void>(),
        },
        session: { isCompacting: true },
        isExtensionCommand: vi.fn<() => boolean>().mockReturnValue(false),
        sessionManager: { getCwd: () => dir },
        showError: vi.fn<(message: string) => void>(),
        queueCompactionMessage:
          vi.fn<
            (
              prompt: { text: string; images: ImageContent[] },
              originalText: string,
              mode: string,
            ) => void
          >(),
      };

      const handleFollowUp = Reflect.get(InteractiveMode.prototype, "handleFollowUp") as (
        this: typeof fakeThis,
      ) => Promise<void>;

      await handleFollowUp.call(fakeThis);

      expect(fakeThis.showError).not.toHaveBeenCalled();
      expect(fakeThis.queueCompactionMessage).toHaveBeenCalledTimes(1);
      const [prompt, originalText, mode] = fakeThis.queueCompactionMessage.mock.calls[0] ?? [];
      expect(mode).toBe("followUp");
      expect(originalText).toBe("please read @note.txt");
      expect(prompt?.text).toContain("hello notes");
      expect(prompt?.text).toContain("please read @note.txt");
      expect(prompt?.images).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("dequeue returns the original composer text so a resend pins once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-compaction-dequeue-"));
    try {
      writeFileSync(join(dir, "note.txt"), "hello notes");
      let editorText = "please read @note.txt";
      const fakeThis = {
        compactionQueuedMessages: [] as Array<{
          text: string;
          originalText: string;
          images: ImageContent[];
          mode: "steer" | "followUp";
        }>,
        editor: {
          getText: () => editorText,
          setText: vi.fn<(text: string) => void>((text) => {
            editorText = text;
          }),
          addToHistory: vi.fn<(text: string) => void>(),
        },
        session: {
          isCompacting: true,
          removeLastQueuedMessage: () => undefined,
        },
        isExtensionCommand: () => false,
        sessionManager: { getCwd: () => dir },
        showError: vi.fn<(message: string) => void>(),
        showStatus: vi.fn<(message: string) => void>(),
        updatePendingMessagesDisplay: vi.fn<() => void>(),
        queueCompactionMessage: Reflect.get(InteractiveMode.prototype, "queueCompactionMessage"),
        takeLatestQueuedMessage: Reflect.get(InteractiveMode.prototype, "takeLatestQueuedMessage"),
      };

      const handleFollowUp = Reflect.get(InteractiveMode.prototype, "handleFollowUp") as (
        this: typeof fakeThis,
      ) => Promise<void>;
      const handleDequeue = Reflect.get(InteractiveMode.prototype, "handleDequeue") as (
        this: typeof fakeThis,
      ) => void;

      await handleFollowUp.call(fakeThis);
      expect(fakeThis.showError).not.toHaveBeenCalled();
      expect(fakeThis.editor.addToHistory).toHaveBeenCalledWith("please read @note.txt");
      expect(editorText).toBe("");

      handleDequeue.call(fakeThis);
      expect(editorText).toBe("please read @note.txt");
      expect(fakeThis.compactionQueuedMessages).toEqual([]);

      await handleFollowUp.call(fakeThis);
      const requeued = fakeThis.compactionQueuedMessages[0];
      expect(requeued?.originalText).toBe("please read @note.txt");
      // The pinned file block appears exactly once after the round trip.
      expect(requeued === undefined ? 0 : requeued.text.split("hello notes").length - 1).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("restores only undispatched messages when a queued send fails mid-flush", async () => {
    const fakeThis = {
      compactionQueuedMessages: [
        entry("/pre-command", "steer"),
        entry("first prompt", "steer"),
        entry("queued fine", "steer"),
        entry("fails to queue", "followUp"),
      ],
      session: {
        clearQueue: vi.fn<() => void>(),
        prompt: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
        steer: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
        followUp: vi.fn<() => Promise<void>>().mockRejectedValue(new Error("queue full")),
      },
      isExtensionCommand: vi.fn<(text: string) => boolean>((text) => text.startsWith("/")),
      updatePendingMessagesDisplay: vi.fn<() => void>(),
      showError: vi.fn<(message: string) => void>(),
    };

    const flushCompactionQueue = Reflect.get(InteractiveMode.prototype, "flushCompactionQueue") as (
      this: typeof fakeThis,
      options?: { willRetry?: boolean },
    ) => Promise<void>;

    await flushCompactionQueue.call(fakeThis, { willRetry: false });

    // Only the failed message returns to the queue; the executed pre-command,
    // the started prompt, and the successfully queued steer do not.
    expect(fakeThis.compactionQueuedMessages).toEqual([entry("fails to queue", "followUp")]);
    // The session queue is left alone so messages queued after flush start survive.
    expect(fakeThis.session.clearQueue).not.toHaveBeenCalled();
    expect(fakeThis.session.prompt).toHaveBeenCalledTimes(2);
    expect(fakeThis.showError).toHaveBeenCalledTimes(1);
  });

  test("restores only the failed prompt after the flush settles, keeping later additions", async () => {
    let rejectPrompt: ((error: Error) => void) | undefined;
    const fakeThis = {
      compactionQueuedMessages: [entry("doomed prompt", "steer"), entry("second message", "steer")],
      session: {
        clearQueue: vi.fn<() => void>(),
        prompt: vi.fn<() => Promise<void>>().mockImplementation(
          () =>
            new Promise<void>((_resolve, reject) => {
              rejectPrompt = reject;
            }),
        ),
        steer: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
        followUp: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      },
      isExtensionCommand: vi.fn<() => boolean>().mockReturnValue(false),
      updatePendingMessagesDisplay: vi.fn<() => void>(),
      showError: vi.fn<(message: string) => void>(),
    };

    const flushCompactionQueue = Reflect.get(InteractiveMode.prototype, "flushCompactionQueue") as (
      this: typeof fakeThis,
      options?: { willRetry?: boolean },
    ) => Promise<void>;

    await flushCompactionQueue.call(fakeThis, { willRetry: false });
    expect(fakeThis.compactionQueuedMessages).toEqual([]);

    // A message queued after the flush finished must survive the recovery.
    const addedDuringRun = entry("added after flush", "followUp");
    fakeThis.compactionQueuedMessages.push(addedDuringRun);

    rejectPrompt?.(new Error("turn failed"));
    await Promise.resolve();
    await Promise.resolve();

    expect(fakeThis.compactionQueuedMessages).toEqual([
      entry("doomed prompt", "steer"),
      addedDuringRun,
    ]);
    expect(fakeThis.session.clearQueue).not.toHaveBeenCalled();
    // The second message stays with the session; it is not re-queued.
    expect(fakeThis.session.steer).toHaveBeenCalledTimes(1);
    expect(fakeThis.showError).toHaveBeenCalledTimes(1);
  });

  test("gates prompt-failure recovery until the dispatch loop settles", async () => {
    let resolveSteer: (() => void) | undefined;
    const fakeThis = {
      compactionQueuedMessages: [entry("fails fast", "steer"), entry("slow lane", "steer")],
      session: {
        clearQueue: vi.fn<() => void>(),
        prompt: vi.fn<() => Promise<void>>().mockRejectedValue(new Error("prompt refused")),
        steer: vi.fn<() => Promise<void>>().mockImplementation(
          () =>
            new Promise<void>((resolve) => {
              resolveSteer = resolve;
            }),
        ),
        followUp: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      },
      isExtensionCommand: vi.fn<() => boolean>().mockReturnValue(false),
      updatePendingMessagesDisplay: vi.fn<() => void>(),
      showError: vi.fn<(message: string) => void>(),
    };

    const flushCompactionQueue = Reflect.get(InteractiveMode.prototype, "flushCompactionQueue") as (
      this: typeof fakeThis,
      options?: { willRetry?: boolean },
    ) => Promise<void>;

    const flushPromise = flushCompactionQueue.call(fakeThis, { willRetry: false });
    await Promise.resolve();
    await Promise.resolve();

    // The prompt already failed, but restore waits for the steer to settle.
    expect(fakeThis.compactionQueuedMessages).toEqual([]);
    expect(fakeThis.showError).not.toHaveBeenCalled();

    resolveSteer?.();
    await flushPromise;

    // Only the failed prompt is restored; the dispatched steer is not duplicated.
    expect(fakeThis.compactionQueuedMessages).toEqual([entry("fails fast", "steer")]);
    expect(fakeThis.session.steer).toHaveBeenCalledTimes(1);
    expect(fakeThis.showError).toHaveBeenCalledTimes(1);
  });
});
