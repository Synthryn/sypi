import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type ExternalEditorResult,
  editInExternalEditor,
  externalEditorLaunchNotice,
  isSpawnableEditorCommand,
  isSafeExternalEditorPath,
} from "../src/modes/interactive/external-editor.ts";

const editorFixturePath = fileURLToPath(
  new URL("./fixtures/fake-external-editor.mjs", import.meta.url),
);

interface EditorCapture {
  filePath: string;
  content: string;
  entries: string[];
  directoryMode: number;
}

async function runExternalEditor(fixtureFlag?: "--fail" | "--empty"): Promise<{
  result: ExternalEditorResult;
  capture: EditorCapture;
}> {
  const testDirectory = mkdtempSync(join(tmpdir(), "sypi-external-editor-test-"));
  const capturePath = join(testDirectory, "capture.json");
  try {
    const result = await editInExternalEditor({
      command: `${process.execPath} "${editorFixturePath}" "${capturePath}"${fixtureFlag ? ` ${fixtureFlag}` : ""}`,
      content: "original",
    });
    const capture = JSON.parse(readFileSync(capturePath, "utf-8")) as EditorCapture;
    return { result, capture };
  } finally {
    rmSync(testDirectory, { recursive: true, force: true });
  }
}

describe("external editor launch notice", () => {
  it("uses SyPi identity while the editor owns terminal input", () => {
    expect(externalEditorLaunchNotice("vim")).toBe(
      "launching external editor: vim\nSyPi will resume when the editor exits\n",
    );
  });
});

describe("editInExternalEditor", () => {
  it("edits a prompt inside a private temporary directory", async () => {
    const { result, capture } = await runExternalEditor();
    const directory = dirname(capture.filePath);

    expect(result).toEqual({ status: "complete", content: "edited" });
    expect(dirname(directory)).toBe(tmpdir());
    expect(basename(directory)).toMatch(/^sypi-editor-.+$/);
    expect(basename(capture.filePath)).toBe("prompt.md");
    expect(capture.entries).toEqual(["prompt.md"]);
    expect(capture.content).toBe("original");
    const directoryHasNoExtraWriteBits = (capture.directoryMode & 0o077) === 0;
    expect(directoryHasNoExtraWriteBits || process.platform === "win32").toBe(true);
    expect(existsSync(directory)).toBe(false);
  });

  it("keeps the original content when the editor exits unsuccessfully", async () => {
    const { result, capture } = await runExternalEditor("--fail");
    expect(result).toEqual({ status: "failed" });
    expect(existsSync(dirname(capture.filePath))).toBe(false);
  });

  it("returns empty content when the editor clears the prompt", async () => {
    const { result } = await runExternalEditor("--empty");
    expect(result).toEqual({ status: "complete", content: "" });
  });

  it("refuses a command carrying shell syntax instead of spawning it", async () => {
    const testDirectory = mkdtempSync(join(tmpdir(), "sypi-external-editor-test-"));
    const capturePath = join(testDirectory, "capture.json");
    const injectedPath = join(testDirectory, "injected.json");
    try {
      // On Windows the editor is spawned through cmd.exe, which would read the
      // `&` as a command separator and run the second editor invocation too.
      const result = await editInExternalEditor({
        command: `${process.execPath} ${editorFixturePath} ${capturePath} & ${process.execPath} ${editorFixturePath} ${injectedPath}`,
        content: "original",
      });

      expect(result).toEqual({ status: "failed" });
      expect(existsSync(capturePath)).toBe(false);
      expect(existsSync(injectedPath)).toBe(false);
    } finally {
      rmSync(testDirectory, { recursive: true, force: true });
    }
  });
});

describe("isSpawnableEditorCommand", () => {
  it("accepts the plain argv commands editors are configured with", () => {
    for (const command of ["vim", "nvim -u NONE", "code -w", "C:\\tools\\vim(x86)\\vim.exe"]) {
      expect(isSpawnableEditorCommand(command)).toBe(true);
    }
  });

  it("refuses every shell operator a re-parse would honour", () => {
    for (const command of [
      "vim & calc.exe",
      "vim | calc.exe",
      "vim; calc",
      "vim `calc`",
      "vim $(calc)",
      "vim > out.txt",
      "vim < in.txt",
      "vim ^& calc",
      "vim\ncalc",
    ]) {
      expect(isSpawnableEditorCommand(command)).toBe(false);
    }
  });

  it("accepts quoted arguments and rejects an unfinished quote", () => {
    expect(isSpawnableEditorCommand('vim "a b"')).toBe(true);
    expect(isSpawnableEditorCommand("vim 'a b'")).toBe(true);
    expect(isSpawnableEditorCommand('vim "a b')).toBe(false);
  });
});

describe("isSafeExternalEditorPath", () => {
  it("rejects cmd.exe syntax in a generated Windows path", () => {
    expect(isSafeExternalEditorPath(String.raw`C:\Users\A&B\sypi-editor\prompt.md`)).toBe(false);
    expect(isSafeExternalEditorPath(String.raw`C:\Users\A%B\sypi-editor\prompt.md`)).toBe(false);
    expect(isSafeExternalEditorPath(String.raw`C:\Users\A B\sypi-editor\prompt.md`)).toBe(true);
  });
});
