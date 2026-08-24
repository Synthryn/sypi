import { describe, expect, it } from "vitest";

import {
  ClipboardCapability,
  type ClipboardOperationOptions,
  copyDocumentInputToClipboard,
  copyTextInputToClipboard,
  cutDocumentInputToClipboard,
  cutTextInputToClipboard,
  DEFAULT_CLIPBOARD_MAX_BYTES,
  DocumentEditorController,
  DocumentEditorInputController,
  pasteDocumentInputFromClipboard,
  pasteTextInputFromClipboard,
  TextInputController,
} from "../src/index.ts";

describe("ClipboardCapability", () => {
  it("sanitizes terminal controls and returns a deterministic write receipt", async () => {
    let written = "";
    const clipboard = new ClipboardCapability({
      writeText: (text) => {
        written = text;
        return true;
      },
    });

    const result = await clipboard.writeText("a\u0000b\u0007\u001b[31m\u007f\u0085\t\n\r😀");

    expect(result).toEqual({
      ok: true,
      value: {
        operation: "write-text",
        status: "accepted",
        bytes: 13,
        removedControls: 5,
      },
    });
    expect(written).toBe("ab[31m\t\n\r😀");
  });

  it("supports asynchronous reads, aliases, and redacted adapter failures", async () => {
    const read = new ClipboardCapability({ read: () => "ok\u0000" });
    await expect(read.readText({ userGesture: true })).resolves.toMatchObject({
      ok: true,
      value: { operation: "read-text", text: "ok", removedControls: 1 },
    });

    const failing = new ClipboardCapability({
      readText: () => {
        throw new Error("secret host detail");
      },
    });
    await expect(failing.read({ userGesture: true })).resolves.toEqual({
      ok: false,
      error: {
        code: "clipboard-adapter-failed",
        operation: "clipboard.read-text",
        expected: ["a non-throwing clipboard adapter"],
        received: ["Error:18"],
        remedy: "repair the injected adapter before retrying read clipboard text",
        redacted: true,
      },
    });
  });

  it("rejects malformed or oversized payloads before invoking the adapter", async () => {
    let reads = 0;
    let writes = 0;
    const clipboard = new ClipboardCapability({
      maxBytes: 3,
      readText: () => {
        reads += 1;
        return "😀";
      },
      writeText: () => {
        writes += 1;
        return true;
      },
    });

    await expect(clipboard.readText({ userGesture: true })).resolves.toMatchObject({
      ok: false,
      error: { code: "clipboard-limit-exceeded" },
    });
    await expect(clipboard.writeText("\ud83d")).resolves.toMatchObject({
      ok: false,
      error: { code: "clipboard-invalid-input" },
    });
    await expect(clipboard.writeText("12345")).resolves.toMatchObject({
      ok: false,
      error: { code: "clipboard-limit-exceeded" },
    });
    expect(reads).toBe(1);
    expect(writes).toBe(0);
    expect(DEFAULT_CLIPBOARD_MAX_BYTES).toBe(1_048_576);
  });

  it("reports unavailable and rejected operations without throwing", async () => {
    const unavailable = new ClipboardCapability();
    await expect(unavailable.readText({ userGesture: true })).resolves.toMatchObject({
      ok: false,
      error: { code: "clipboard-unavailable" },
    });
    await expect(unavailable.writeText("safe")).resolves.toMatchObject({
      ok: false,
      error: { code: "clipboard-unavailable" },
    });

    const rejected = new ClipboardCapability({ writeText: () => false });
    await expect(rejected.writeText("safe")).resolves.toMatchObject({
      ok: false,
      error: { code: "clipboard-rejected" },
    });
  });

  it("enforces explicit permission and user-gesture policy before invoking a provider", async () => {
    let reads = 0;
    const clipboard = new ClipboardCapability({
      readText: () => {
        reads += 1;
        return "secret";
      },
      policy: { read: "deny", requireUserGesture: true },
    });
    await expect(clipboard.readText({ userGesture: true })).resolves.toMatchObject({
      ok: false,
      error: { code: "clipboard-permission-denied" },
    });
    expect(reads).toBe(0);

    const gestureClipboard = new ClipboardCapability({
      readText: () => "secret",
      policy: { requireUserGesture: true },
    });
    await expect(gestureClipboard.readText()).resolves.toMatchObject({
      ok: false,
      error: { code: "clipboard-permission-denied" },
    });
    await expect(gestureClipboard.readText({ userGesture: true })).resolves.toMatchObject({
      ok: true,
      value: { text: "secret" },
    });
  });

  it("rejects silent reads before invoking the host adapter", async () => {
    let reads = 0;
    const clipboard = new ClipboardCapability({
      readText: () => {
        reads += 1;
        return "secret";
      },
    });

    await expect(clipboard.readText()).resolves.toMatchObject({
      ok: false,
      error: {
        code: "clipboard-permission-denied",
        operation: "clipboard.read-text",
        redacted: true,
      },
    });
    expect(reads).toBe(0);
    await expect(clipboard.readText({ userGesture: true })).resolves.toMatchObject({ ok: true });
    expect(reads).toBe(1);
  });

  it("rejects malformed operation options without throwing or invoking an adapter", async () => {
    let reads = 0;
    const clipboard = new ClipboardCapability({
      readText: () => {
        reads += 1;
        return "secret";
      },
    });

    const malformedOptions: ClipboardOperationOptions = {};
    Object.defineProperty(malformedOptions, "userGesture", { value: "yes" });
    await expect(clipboard.readText(malformedOptions)).resolves.toMatchObject({
      ok: false,
      error: { code: "clipboard-invalid-input", redacted: true },
    });
    expect(reads).toBe(0);
  });

  it("cancels a pending provider and forwards the abort signal", async () => {
    let providerSignal: AbortSignal | undefined;
    const clipboard = new ClipboardCapability({
      readText: (context) => {
        providerSignal = context.signal;
        return new Promise<string>(() => undefined);
      },
    });
    const abort = new AbortController();
    const pending = clipboard.readText({
      signal: abort.signal,
      timeoutMs: 1_000,
      userGesture: true,
    });
    abort.abort();
    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { code: "clipboard-cancelled" },
    });
    expect(providerSignal?.aborted).toBe(true);
  });

  it("times out a pending provider without letting a late result enter editor state", async () => {
    const clipboard = new ClipboardCapability({
      readText: () => new Promise<string>(() => undefined),
      timeoutMs: 1,
    });
    await expect(clipboard.readText({ userGesture: true })).resolves.toMatchObject({
      ok: false,
      error: { code: "clipboard-timeout" },
    });
  });
});

describe("editor clipboard integration", () => {
  it("uses sanitized clipboard text for text input copy, paste, and cut", async () => {
    let written = "";
    const clipboard = new ClipboardCapability({
      readText: () => "x\u0000y",
      writeText: (text) => {
        written = text;
        return true;
      },
    });
    const input = new TextInputController({ value: "A😀B" });
    expect(input.setSelection(1, "A😀".length)).toMatchObject({ ok: true });

    await expect(copyTextInputToClipboard(input, clipboard)).resolves.toMatchObject({
      ok: true,
      value: { operation: "write-text", bytes: 4, removedControls: 0 },
    });
    expect(written).toBe("😀");
    await expect(cutTextInputToClipboard(input, clipboard)).resolves.toMatchObject({
      ok: true,
      value: { value: "AB" },
    });

    const pasted = new TextInputController({ value: "A" });
    await expect(
      pasteTextInputFromClipboard(pasted, clipboard, { userGesture: true }),
    ).resolves.toMatchObject({
      ok: true,
      value: { value: "Axy" },
    });
  });

  it("does not overwrite a text input changed while a read is pending", async () => {
    let resolveRead: ((value: string) => void) | undefined;
    const clipboard = new ClipboardCapability({
      readText: () =>
        new Promise<string>((resolve) => {
          resolveRead = resolve;
        }),
    });
    const input = new TextInputController({ value: "draft" });
    const pending = pasteTextInputFromClipboard(input, clipboard);
    expect(input.setValue("new draft")).toMatchObject({ ok: true });
    resolveRead?.("clipboard");

    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { operation: "input.paste-clipboard" },
    });
    expect(input.snapshot.value).toBe("new draft");
  });

  it("preserves a text selection when an asynchronous cut races an editor change", async () => {
    let resolveWrite: ((accepted: boolean) => void) | undefined;
    const clipboard = new ClipboardCapability({
      writeText: () =>
        new Promise<boolean>((resolve) => {
          resolveWrite = resolve;
        }),
    });
    const input = new TextInputController({ value: "keep selected" });
    expect(input.setSelection(0, 4)).toMatchObject({ ok: true });
    const pending = cutTextInputToClipboard(input, clipboard);
    expect(input.setValue("changed")).toMatchObject({ ok: true });
    resolveWrite?.(true);
    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { operation: "input.cut-clipboard" },
    });
    expect(input.snapshot.value).toBe("changed");
  });

  it("supports bounded clipboard operations for virtual document input", async () => {
    let written = "";
    const clipboard = new ClipboardCapability({
      readText: () => "inserted",
      writeText: (text) => {
        written = text;
        return true;
      },
    });
    const editor = new DocumentEditorController("hello world");
    const input = new DocumentEditorInputController({ editor, cursor: 5 });
    expect(input.setSelection(0, 5)).toMatchObject({ ok: true });
    await expect(copyDocumentInputToClipboard(input, clipboard)).resolves.toMatchObject({
      ok: true,
      value: { operation: "write-text", bytes: 5 },
    });
    expect(written).toBe("hello");
    await expect(cutDocumentInputToClipboard(input, clipboard)).resolves.toMatchObject({
      ok: true,
      value: { selectedLength: 0 },
    });
    expect(editor.readText({ start: 0, end: editor.snapshot.length })).toMatchObject({
      ok: true,
      value: " world",
    });
    await expect(
      pasteDocumentInputFromClipboard(input, clipboard, { userGesture: true }),
    ).resolves.toMatchObject({
      ok: true,
      value: { selectedLength: 0 },
    });
    expect(editor.readText({ start: 0, end: editor.snapshot.length })).toMatchObject({
      ok: true,
      value: "inserted world",
    });
  });
});
