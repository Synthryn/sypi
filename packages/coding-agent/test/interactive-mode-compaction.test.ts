import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { ImageContent } from "@synthryn/sypi-ai";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

describe("InteractiveMode compaction events", () => {
  test("reports model promotion as a context-preserving compaction fallback", async () => {
    const fakeThis = {
      isInitialized: true,
      footer: { invalidate: vi.fn<() => void>() },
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
      footer: { invalidate: vi.fn<() => void>() },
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
        { text: "change direction", images: [] as ImageContent[], mode: "steer" as const },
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
        { text: "look at this", images: [firstImage], mode: "steer" as const },
        { text: "and afterwards", images: [followUpImage], mode: "followUp" as const },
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
      mode: "steer" | "followUp",
    ) => void;

    queueCompactionMessage.call(fakeThis, { text: "with image", images: [image] }, "steer");

    expect(fakeThis.compactionQueuedMessages).toEqual([
      { text: "with image", images: [image], mode: "steer" },
    ]);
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
          vi.fn<(prompt: { text: string; images: ImageContent[] }, mode: string) => void>(),
      };

      const handleFollowUp = Reflect.get(InteractiveMode.prototype, "handleFollowUp") as (
        this: typeof fakeThis,
      ) => Promise<void>;

      await handleFollowUp.call(fakeThis);

      expect(fakeThis.showError).not.toHaveBeenCalled();
      expect(fakeThis.queueCompactionMessage).toHaveBeenCalledTimes(1);
      const [prompt, mode] = fakeThis.queueCompactionMessage.mock.calls[0] ?? [];
      expect(mode).toBe("followUp");
      expect(prompt?.text).toContain("hello notes");
      expect(prompt?.text).toContain("please read @note.txt");
      expect(prompt?.images).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
