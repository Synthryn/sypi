import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { describe, expect, it, vi } from "vitest";
import {
  createComposerContextResolver,
  type ComposerContextRuntimeOptions,
} from "../src/modes/interactive/composer-context-runtime.ts";

function runtimeOptions(messages: readonly AgentMessage[] = []) {
  const exec = vi.fn<ComposerContextRuntimeOptions["exec"]>(async () => ({
    stdout: "",
    stderr: "",
    code: 0,
    killed: false,
  }));
  const readClipboardText = vi.fn<ComposerContextRuntimeOptions["readClipboardText"]>(
    async () => null,
  );
  const readClipboardImage = vi.fn<ComposerContextRuntimeOptions["readClipboardImage"]>(
    async () => null,
  );
  return {
    cwd: () => "/tmp/project",
    diagnostics: () => [],
    messages: () => messages,
    exec,
    readClipboardText,
    readClipboardImage,
  };
}

describe("composer context runtime", () => {
  it("collects status, staged changes, and working-tree changes", async () => {
    const options = runtimeOptions();
    options.exec
      .mockResolvedValueOnce({ stdout: " M src/app.ts\n", stderr: "", code: 0, killed: false })
      .mockResolvedValueOnce({ stdout: "staged\n", stderr: "", code: 0, killed: false })
      .mockResolvedValueOnce({ stdout: "unstaged\n", stderr: "", code: 0, killed: false });

    const result = await createComposerContextResolver(options).resolve("diff", undefined);

    expect(result.text).toContain("status:\n M src/app.ts");
    expect(result.text).toContain("staged diff:\nstaged");
    expect(result.text).toContain("working-tree diff:\nunstaged");
  });

  it("returns the latest shell output without running a command", async () => {
    const options = runtimeOptions([
      {
        role: "bashExecution",
        command: "npm test",
        output: "passed",
        exitCode: 0,
        cancelled: false,
        truncated: false,
        timestamp: 1,
      },
    ]);

    const result = await createComposerContextResolver(options).resolve("last-output", undefined);

    expect(result).toEqual({ text: "$ npm test\npassed" });
    expect(options.exec).not.toHaveBeenCalled();
  });

  it("attaches clipboard text and image through injected readers", async () => {
    const options = runtimeOptions();
    options.readClipboardText.mockResolvedValue("clipboard text");
    options.readClipboardImage.mockResolvedValue({
      bytes: Uint8Array.from([1, 2, 3]),
      mimeType: "image/png",
    });

    const result = await createComposerContextResolver(options).resolve("clipboard", undefined);

    expect(result).toEqual({
      text: "clipboard text",
      images: [{ type: "image", data: "AQID", mimeType: "image/png" }],
    });
  });
});
