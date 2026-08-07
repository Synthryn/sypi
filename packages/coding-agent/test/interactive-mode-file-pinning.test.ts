import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ImageContent } from "@synthryn/sypi-ai";
import { describe, expect, it, vi } from "vitest";
import { type ExpandFileMentionsResult, expandFileMentions } from "../src/cli/file-processor.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "sypi-file-pin-"));
}

function createTinyBmp1x1Red24bpp(): Buffer {
  const buffer = Buffer.alloc(58);
  buffer.write("BM", 0, "ascii");
  buffer.writeUInt32LE(buffer.length, 2);
  buffer.writeUInt32LE(54, 10);
  buffer.writeUInt32LE(40, 14);
  buffer.writeInt32LE(1, 18);
  buffer.writeInt32LE(1, 22);
  buffer.writeUInt16LE(1, 26);
  buffer.writeUInt16LE(24, 28);
  buffer.writeUInt32LE(0, 30);
  buffer.writeUInt32LE(4, 34);
  buffer[56] = 0xff;
  return buffer;
}

function expectExpansionOk(result: ExpandFileMentionsResult): {
  text: string;
  images: ImageContent[];
} {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("expected expansion to succeed");
  return { text: result.text, images: result.images };
}

describe("expandFileMentions", () => {
  it("folds a text file mention into the message", async () => {
    const dir = makeTempDir();
    try {
      writeFileSync(join(dir, "notes.md"), "hello world\n");

      const expansion = expectExpansionOk(
        await expandFileMentions(`look at @notes.md`, { cwd: dir }),
      );

      expect(expansion.images).toEqual([]);
      expect(expansion.text).toContain(
        `<file name="${join(dir, "notes.md")}">\nhello world\n\n</file>\n`,
      );
      expect(expansion.text).toContain("look at @notes.md");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves quoted mentions with spaces", async () => {
    const dir = makeTempDir();
    try {
      writeFileSync(join(dir, "my notes.txt"), "spaced\n");

      const expansion = expectExpansionOk(
        await expandFileMentions(`read @"my notes.txt"`, { cwd: dir }),
      );

      expect(expansion.text).toContain(
        `<file name="${join(dir, "my notes.txt")}">\nspaced\n\n</file>\n`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports a missing mention without sending", async () => {
    const dir = makeTempDir();
    try {
      const result = await expandFileMentions(`@${join(dir, "missing.ts")}`, { cwd: dir });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error("expected expansion to fail");
      expect(result.errors[0]?.mention).toBe(`@${join(dir, "missing.ts")}`);
      expect(result.errors[0]?.message).toContain("File not found");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("turns an image mention into an attachment", async () => {
    const dir = makeTempDir();
    try {
      writeFileSync(join(dir, "pic.bmp"), createTinyBmp1x1Red24bpp());

      const expansion = expectExpansionOk(await expandFileMentions(`see @pic.bmp`, { cwd: dir }));

      expect(expansion.images).toHaveLength(1);
      expect(expansion.images[0]?.type).toBe("image");
      expect(expansion.images[0]?.mimeType).toBe("image/png");
      expect(expansion.text).toContain(`<file name="${join(dir, "pic.bmp")}">`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("folds multiple mentions in order", async () => {
    const dir = makeTempDir();
    try {
      writeFileSync(join(dir, "a.txt"), "aaa\n");
      writeFileSync(join(dir, "b.txt"), "bbb\n");

      const expansion = expectExpansionOk(
        await expandFileMentions(`@a.txt and @b.txt`, { cwd: dir }),
      );

      expect(expansion.text.indexOf("aaa")).toBeLessThan(expansion.text.indexOf("bbb"));
      expect(expansion.text).toContain("and @b.txt");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("skips empty files and leaves the message unchanged", async () => {
    const dir = makeTempDir();
    try {
      writeFileSync(join(dir, "empty.txt"), "");

      const expansion = expectExpansionOk(await expandFileMentions(`@empty.txt`, { cwd: dir }));

      expect(expansion.images).toEqual([]);
      expect(expansion.text).toBe("@empty.txt");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves messages without mentions untouched", async () => {
    const dir = makeTempDir();
    try {
      const expansion = expectExpansionOk(
        await expandFileMentions(`no mentions here`, { cwd: dir }),
      );

      expect(expansion.images).toEqual([]);
      expect(expansion.text).toBe("no mentions here");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not treat email-style @ as a mention", async () => {
    const dir = makeTempDir();
    try {
      const expansion = expectExpansionOk(
        await expandFileMentions(`mail user@example.com now`, { cwd: dir }),
      );

      expect(expansion.text).toBe("mail user@example.com now");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

type PinContext = {
  defaultEditor: { onSubmit?: (text: string) => void | Promise<void> };
  editor: {
    addToHistory?: (text: string) => void;
    setText: (text: string) => void;
  };
  session: {
    isCompacting: boolean;
    isStreaming: boolean;
    isBashRunning: boolean;
    prompt: (text: string, options?: unknown) => Promise<void>;
  };
  sessionManager: { getCwd: () => string };
  flushPendingBashComponents: () => void;
  showError: (message: string) => void;
  pendingUserInputs: Array<{ text: string; images: unknown[] }>;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as {
  setupEditorSubmitHandler(this: PinContext): void;
};

function createPinContext(cwd: string): PinContext {
  return {
    defaultEditor: {},
    editor: {
      addToHistory: vi.fn<(text: string) => void>(),
      setText: vi.fn<(text: string) => void>(),
    },
    session: {
      isCompacting: false,
      isStreaming: false,
      isBashRunning: false,
      prompt: vi.fn<(text: string, options?: unknown) => Promise<void>>(async () => {}),
    },
    sessionManager: { getCwd: () => cwd },
    flushPendingBashComponents: vi.fn<() => void>(),
    showError: vi.fn<(message: string) => void>(),
    pendingUserInputs: [],
  };
}

describe("InteractiveMode composer @file pinning", () => {
  it("pins an existing file mention into the queued prompt on send", async () => {
    const dir = makeTempDir();
    try {
      writeFileSync(join(dir, "notes.md"), "hello world\n");
      const context = createPinContext(dir);
      interactiveModePrototype.setupEditorSubmitHandler.call(context);

      await context.defaultEditor.onSubmit?.("look at @notes.md");

      expect(context.pendingUserInputs).toHaveLength(1);
      const [queued] = context.pendingUserInputs;
      expect(queued?.images).toEqual([]);
      expect(queued?.text).toContain(
        `<file name="${join(dir, "notes.md")}">\nhello world\n\n</file>\n`,
      );
      expect(queued?.text).toContain("look at @notes.md");
      expect(context.session.prompt).not.toHaveBeenCalled();
      expect(context.showError).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks the send and restores text when a mention is missing", async () => {
    const dir = makeTempDir();
    try {
      const context = createPinContext(dir);
      interactiveModePrototype.setupEditorSubmitHandler.call(context);

      await context.defaultEditor.onSubmit?.(`@${join(dir, "missing.ts")}`);

      expect(context.pendingUserInputs).toEqual([]);
      expect(context.session.prompt).not.toHaveBeenCalled();
      expect(context.showError).toHaveBeenCalledWith(
        `could not pin @${join(dir, "missing.ts")}: File not found: ${join(dir, "missing.ts")}`,
      );
      expect(context.editor.setText).toHaveBeenCalledWith(`@${join(dir, "missing.ts")}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("threads image mentions as attachments through the queued prompt", async () => {
    const dir = makeTempDir();
    try {
      writeFileSync(join(dir, "pic.bmp"), createTinyBmp1x1Red24bpp());
      const context = createPinContext(dir);
      interactiveModePrototype.setupEditorSubmitHandler.call(context);

      await context.defaultEditor.onSubmit?.("see @pic.bmp");

      expect(context.pendingUserInputs).toHaveLength(1);
      const [queued] = context.pendingUserInputs;
      expect(queued?.images).toHaveLength(1);
      expect(queued?.text).toContain(`<file name="${join(dir, "pic.bmp")}">`);
      expect(context.showError).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves the composer input unchanged when no mentions are present", async () => {
    const dir = makeTempDir();
    try {
      const context = createPinContext(dir);
      interactiveModePrototype.setupEditorSubmitHandler.call(context);

      await context.defaultEditor.onSubmit?.("plain message");

      expect(context.pendingUserInputs).toEqual([{ text: "plain message", images: [] }]);
      expect(context.editor.setText).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
