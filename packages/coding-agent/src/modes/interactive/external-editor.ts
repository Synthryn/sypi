import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface ExternalEditorOptions {
  command: string;
  content: string;
}

export type ExternalEditorResult = { status: "complete"; content: string } | { status: "failed" };

/** Terminal notice shown while the editor owns the session input. */
export function externalEditorLaunchNotice(command: string): string {
  return `Launching external editor: ${command}\nSyPi will resume when the editor exits.\n`;
}

export async function editInExternalEditor(
  options: ExternalEditorOptions,
): Promise<ExternalEditorResult> {
  const directory = mkdtempSync(join(tmpdir(), "sypi-editor-"));
  const filePath = join(directory, "prompt.md");
  try {
    writeFileSync(filePath, options.content, "utf-8");
    const [editor, ...editorArgs] = options.command.split(" ");
    process.stdout.write(externalEditorLaunchNotice(options.command));
    if (editor === undefined || editor.length === 0) return { status: "failed" };

    // Do not use spawnSync here. On Windows, synchronous child_process calls can keep
    // Node/libuv's console input read active after the parent pauses stdin, racing
    // vim/nvim for the console input buffer until Ctrl+C cancels the pending read.
    const exitCode = await new Promise<number | null>((resolve) => {
      const args = [...editorArgs, filePath];
      let child: ChildProcess;
      if (process.platform === "win32")
        child = spawn(editor, args, { stdio: "inherit", shell: true });
      else child = spawn(editor, args, { stdio: "inherit" });
      child.on("error", () => resolve(null));
      child.on("close", (code) => resolve(code));
    });

    if (exitCode !== 0) {
      return { status: "failed" };
    }

    return { status: "complete", content: readFileSync(filePath, "utf-8").replace(/\n$/, "") };
  } finally {
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch {
      // Cleanup is best effort.
    }
  }
}
