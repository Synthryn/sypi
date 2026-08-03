import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSessionCommand, type SessionCommandIo } from "../src/cli/session-commands.ts";

type Capture = {
  stdout: string;
  stderr: string;
  confirmations: string[];
  io: SessionCommandIo;
};

function createCapture(confirm = false): Capture {
  const capture: Capture = {
    stdout: "",
    stderr: "",
    confirmations: [],
    io: {
      writeStdout: (value) => {
        capture.stdout += value;
      },
      writeStderr: (value) => {
        capture.stderr += value;
      },
      confirm: async (message) => {
        capture.confirmations.push(message);
        return confirm;
      },
    },
  };
  return capture;
}

function writeSession(path: string, id: string, cwd: string): void {
  writeFileSync(
    path,
    `${JSON.stringify({ type: "session", version: 4, id, timestamp: "2026-01-02T03:04:05.000Z", cwd })}\n`,
  );
}

describe("session CLI service", () => {
  let tempDir: string;
  let projectDir: string;
  let sessionDir: string;
  let sourceDir: string;
  let sessionPath: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "sypi-session-command-"));
    projectDir = join(tempDir, "project");
    sessionDir = join(tempDir, "sessions");
    sourceDir = join(tempDir, "source");
    mkdirSync(projectDir);
    mkdirSync(sessionDir);
    mkdirSync(sourceDir);
    sessionPath = join(sessionDir, "saved.jsonl");
    writeSession(sessionPath, "saved-session", projectDir);
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("lists and shows stable JSON session details", async () => {
    const list = createCapture();
    await expect(
      runSessionCommand(["session", "list", "--mode=json"], {
        cwd: projectDir,
        sessionDir,
        io: list.io,
      }),
    ).resolves.toEqual({ handled: true });
    expect(JSON.parse(list.stdout)).toMatchObject({
      schemaVersion: 1,
      command: "session.list",
      sessions: [{ id: "saved-session", path: sessionPath, cwd: projectDir, messageCount: 0 }],
    });

    const show = createCapture();
    await runSessionCommand(["session", "show", "saved", "--mode=json"], {
      cwd: projectDir,
      sessionDir,
      io: show.io,
    });
    expect(JSON.parse(show.stdout)).toMatchObject({
      schemaVersion: 1,
      command: "session.show",
      session: { id: "saved-session", header: { version: 4, cwd: projectDir }, entryCount: 0 },
    });
  });

  it("requires confirmation before deleting and accepts explicit confirmation", async () => {
    const cancelled = createCapture(false);
    await runSessionCommand(["session", "delete", "saved-session", "--mode=json"], {
      cwd: projectDir,
      sessionDir,
      io: cancelled.io,
    });
    expect(cancelled.confirmations).toEqual(["Delete session saved-session?"]);
    expect(JSON.parse(cancelled.stdout)).toMatchObject({
      command: "session.delete",
      deleted: false,
    });
    expect(existsSync(sessionPath)).toBe(true);

    const deleted = createCapture();
    await runSessionCommand(["session", "delete", "saved-session", "--yes", "--mode=json"], {
      cwd: projectDir,
      sessionDir,
      io: deleted.io,
    });
    expect(deleted.confirmations).toEqual([]);
    expect(JSON.parse(deleted.stdout)).toMatchObject({ command: "session.delete", deleted: true });
    expect(existsSync(sessionPath)).toBe(false);
  });

  it("exports and imports session files without overwriting existing files", async () => {
    const exportCapture = createCapture();
    const outputPath = join(tempDir, "session.html");
    await expect(
      runSessionCommand(["session", "export", "saved-session", outputPath, "--mode=json"], {
        cwd: projectDir,
        sessionDir,
        io: exportCapture.io,
      }),
    ).resolves.toEqual({ handled: true });
    expect(JSON.parse(exportCapture.stdout)).toMatchObject({
      command: "session.export",
      outputPath,
    });
    expect(existsSync(outputPath)).toBe(true);

    const inputPath = join(sourceDir, "imported.jsonl");
    writeSession(inputPath, "imported-session", projectDir);
    const importDir = join(tempDir, "imports");
    const imported = createCapture();
    await expect(
      runSessionCommand(
        ["session", "import", inputPath, "--session-dir", importDir, "--mode=json"],
        {
          cwd: projectDir,
          io: imported.io,
        },
      ),
    ).resolves.toEqual({ handled: true });
    expect(JSON.parse(imported.stdout)).toMatchObject({
      command: "session.import",
      session: { id: "imported-session" },
    });
    expect(existsSync(join(importDir, "imported.jsonl"))).toBe(true);

    const duplicate = createCapture();
    await expect(
      runSessionCommand(
        ["session", "import", inputPath, "--session-dir", importDir, "--mode=json"],
        {
          cwd: projectDir,
          io: duplicate.io,
        },
      ),
    ).resolves.toEqual({ handled: true, exitCode: 1 });
    expect(JSON.parse(duplicate.stdout)).toMatchObject({
      command: "session.import",
      error: { code: "session_command_failed" },
    });
  });
});
