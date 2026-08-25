import { existsSync } from "node:fs";
import { copyFile, mkdir, stat, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { ENV_SESSION_DIR, expandTildePath } from "../config.ts";
import { exportFromFile } from "../core/export-html/index.ts";
import {
  getDefaultSessionDir,
  type SessionEntry,
  type SessionHeader,
  type SessionInfo,
  SessionManager,
} from "../core/session-manager.ts";
import { normalizePath, resolvePath } from "../utils/paths.ts";

type OutputMode = "text" | "json";
type SessionCommand = "list" | "show" | "delete" | "export" | "import";

type ParsedSessionCommand = {
  command: SessionCommand;
  positions: string[];
  mode: OutputMode;
  all: boolean;
  yes: boolean;
  sessionDir?: string;
};

export interface SessionCommandIo {
  writeStdout(value: string): void;
  writeStderr(value: string): void;
  confirm(message: string): Promise<boolean>;
}

export interface RunSessionCommandOptions {
  cwd: string;
  sessionDir?: string;
  /** Settings-configured fallback; --session-dir and ENV_SESSION_DIR take precedence. */
  settingsSessionDir?: string;
  /** Profile-scoped default used when no explicit or settings directory is configured. */
  profileSessionDir?: string;
  io?: SessionCommandIo;
}

export interface SessionCommandRunResult {
  handled: boolean;
  exitCode?: number;
}

type SessionSummary = {
  id: string;
  path: string;
  cwd: string;
  name?: string;
  parentSessionPath?: string;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
};

type SessionDetails = SessionSummary & {
  header: SessionHeader;
  entryCount: number;
};

/** Resolve false when stdin closes without an answer so noninteractive runs cannot hang. */
export async function confirmViaStdin(
  message: string,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const readline = createInterface({ input, output });
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    readline.on("close", () => finish(false));
    readline.question(`${message} [y/N] `, (answer) => {
      finish(answer.toLowerCase() === "y" || answer.toLowerCase() === "yes");
      readline.close();
    });
  });
}

function defaultIo(): SessionCommandIo {
  return {
    writeStdout: (value) => process.stdout.write(value),
    writeStderr: (value) => process.stderr.write(value),
    confirm: (message) => confirmViaStdin(message),
  };
}

function parseSessionCommand(
  args: readonly string[],
): ParsedSessionCommand | { message: string } | undefined {
  if (args[0] !== "session") return undefined;
  const command = args[1];
  if (
    command !== "list" &&
    command !== "show" &&
    command !== "delete" &&
    command !== "export" &&
    command !== "import"
  ) {
    return undefined;
  }

  const parsed: ParsedSessionCommand = {
    command,
    positions: [],
    mode: "text",
    all: false,
    yes: false,
  };
  for (let index = 2; index < args.length; index++) {
    const value = args[index];
    if (value === undefined) continue;
    if (value === "--all") {
      parsed.all = true;
      continue;
    }
    if (value === "--yes") {
      parsed.yes = true;
      continue;
    }
    if (value === "--mode" || value.startsWith("--mode=")) {
      const mode = value === "--mode" ? args[++index] : value.slice("--mode=".length);
      if (mode === "json" || mode === "text") {
        parsed.mode = mode;
        continue;
      }
      return { message: "--mode must be text or json" };
    }
    if (value === "--session-dir" || value.startsWith("--session-dir=")) {
      const sessionDir =
        value === "--session-dir" ? args[++index] : value.slice("--session-dir=".length);
      if (sessionDir === undefined || sessionDir.length === 0 || sessionDir.startsWith("-"))
        return { message: "--session-dir requires a path" };
      parsed.sessionDir = normalizePath(sessionDir);
      continue;
    }
    if (value.startsWith("-")) return { message: `Unknown option: ${value}` };
    parsed.positions.push(value);
  }
  return parsed;
}

function toSummary(session: SessionInfo): SessionSummary {
  return {
    id: session.id,
    path: session.path,
    cwd: session.cwd,
    ...(session.name === undefined ? {} : { name: session.name }),
    ...(session.parentSessionPath === undefined
      ? {}
      : { parentSessionPath: session.parentSessionPath }),
    created: session.created.toISOString(),
    modified: session.modified.toISOString(),
    messageCount: session.messageCount,
    firstMessage: session.firstMessage,
  };
}

/** SessionManager.open() initializes empty files; read-only commands must never mutate the target. */
async function assertNonEmptySessionFile(path: string): Promise<void> {
  const fileStat = await stat(path);
  if (fileStat.size === 0) {
    throw new Error(`Session file is not a valid SyPi session: ${path}`);
  }
}

/**
 * The `firstMessage` field for a session resolved by path. `session list` gets
 * the same value from SessionManager while streaming the file; this path has
 * already loaded the entries, so it reads them directly rather than reporting
 * a field the caller cannot distinguish from an empty prompt.
 */
function firstUserMessageText(entries: readonly SessionEntry[]): string {
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const { message } = entry;
    if (!("role" in message) || message.role !== "user" || !("content" in message)) continue;
    const { content } = message;
    const text =
      typeof content === "string"
        ? content
        : content
            .filter((block) => block.type === "text")
            .map((block) => ("text" in block ? block.text : ""))
            .join(" ");
    if (text) return text;
  }
  return "(no messages)";
}

async function detailsFromPath(path: string): Promise<SessionDetails> {
  await assertNonEmptySessionFile(path);
  const manager = SessionManager.open(path);
  const header = manager.getHeader();
  const sessionFile = manager.getSessionFile();
  if (header === null || sessionFile === undefined)
    throw new Error("Session file is not available");
  const fileStat = await stat(sessionFile);
  const entries = manager.getEntries();
  const name = manager.getSessionName();
  return {
    id: header.id,
    path: sessionFile,
    cwd: header.cwd,
    ...(name === undefined ? {} : { name }),
    ...(header.parentSession === undefined ? {} : { parentSessionPath: header.parentSession }),
    created: header.timestamp,
    modified: fileStat.mtime.toISOString(),
    messageCount: entries.filter((entry) => entry.type === "message").length,
    firstMessage: firstUserMessageText(entries),
    header,
    entryCount: entries.length,
  };
}

function isSessionPath(value: string): boolean {
  return value.includes("/") || value.includes("\\") || value.endsWith(".jsonl");
}

async function resolveSession(
  value: string,
  cwd: string,
  sessionDir: string | undefined,
): Promise<SessionInfo> {
  if (isSessionPath(value)) {
    const path = resolvePath(value, cwd);
    if (!existsSync(path)) throw new Error(`Session not found: ${value}`);
    const details = await detailsFromPath(path);
    return {
      ...details,
      created: new Date(details.created),
      modified: new Date(details.modified),
    };
  }

  const local = await SessionManager.list(cwd, sessionDir);
  const all = await SessionManager.listAll(sessionDir);
  const candidates = [
    ...local,
    ...all.filter((session) => !local.some((item) => item.path === session.path)),
  ];
  const exact = candidates.find((session) => session.id === value);
  if (exact !== undefined) return exact;
  const matching = candidates.filter((session) => session.id.startsWith(value));
  const match = matching[0];
  if (matching.length === 1 && match !== undefined) return match;
  if (matching.length > 1) throw new Error(`Session ID prefix is ambiguous: ${value}`);
  throw new Error(`Session not found: ${value}`);
}

function writeResult(io: SessionCommandIo, mode: OutputMode, data: object, text: string): void {
  if (mode === "json") {
    io.writeStdout(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }
  io.writeStdout(`${text}\n`);
}

function writeError(
  io: SessionCommandIo,
  command: SessionCommand,
  mode: OutputMode,
  message: string,
): void {
  if (mode === "json") {
    io.writeStdout(
      `${JSON.stringify({ schemaVersion: 1, command: `session.${command}`, error: { code: "session_command_failed", message } }, null, 2)}\n`,
    );
    return;
  }
  io.writeStderr(`Error: ${message}\n`);
}

function expectPositions(
  command: ParsedSessionCommand,
  count: number | readonly number[],
): string | undefined {
  const counts = typeof count === "number" ? [count] : count;
  if (counts.includes(command.positions.length)) return undefined;
  return `session ${command.command} requires ${counts.join(" or ")} argument${counts.length === 1 && counts[0] === 1 ? "" : "s"}`;
}

function requiredPosition(command: ParsedSessionCommand, index: number): string {
  const value = command.positions[index];
  if (value === undefined) throw new Error(`session ${command.command} requires an argument`);
  return value;
}

function validateOptions(command: ParsedSessionCommand): string | undefined {
  if (command.all && command.command !== "list") return "--all is only valid for session list";
  if (command.yes && command.command !== "delete") return "--yes is only valid for session delete";
  return undefined;
}

export async function runSessionCommand(
  args: readonly string[],
  options: RunSessionCommandOptions,
): Promise<SessionCommandRunResult> {
  const parsed = parseSessionCommand(args);
  if (parsed === undefined) return { handled: false };
  const io = options.io ?? defaultIo();
  if ("message" in parsed) {
    io.writeStderr(`Error: ${parsed.message}\n`);
    return { handled: true, exitCode: 2 };
  }

  const sessionDir =
    parsed.sessionDir ??
    options.sessionDir ??
    (process.env[ENV_SESSION_DIR] ? expandTildePath(process.env[ENV_SESSION_DIR]) : undefined) ??
    options.settingsSessionDir ??
    options.profileSessionDir;
  try {
    const optionError = validateOptions(parsed);
    if (optionError !== undefined) throw new Error(optionError);
    switch (parsed.command) {
      case "list": {
        const positionError = expectPositions(parsed, 0);
        if (positionError) throw new Error(positionError);
        const sessions = parsed.all
          ? await SessionManager.listAll(sessionDir)
          : await SessionManager.list(options.cwd, sessionDir);
        const summaries = sessions.map(toSummary);
        writeResult(
          io,
          parsed.mode,
          { schemaVersion: 1, command: "session.list", sessions: summaries },
          summaries.length === 0
            ? "No saved sessions"
            : summaries
                .map(
                  (session) =>
                    `${session.id}\t${session.name ?? session.firstMessage}\t${session.modified}`,
                )
                .join("\n"),
        );
        return { handled: true };
      }
      case "show": {
        const positionError = expectPositions(parsed, 1);
        if (positionError) throw new Error(positionError);
        const session = await resolveSession(requiredPosition(parsed, 0), options.cwd, sessionDir);
        const details = await detailsFromPath(session.path);
        writeResult(
          io,
          parsed.mode,
          { schemaVersion: 1, command: "session.show", session: details },
          JSON.stringify(details, null, 2),
        );
        return { handled: true };
      }
      case "delete": {
        const positionError = expectPositions(parsed, 1);
        if (positionError) throw new Error(positionError);
        const session = await resolveSession(requiredPosition(parsed, 0), options.cwd, sessionDir);
        const confirmed = parsed.yes || (await io.confirm(`Delete session ${session.id}?`));
        if (!confirmed) {
          writeResult(
            io,
            parsed.mode,
            {
              schemaVersion: 1,
              command: "session.delete",
              deleted: false,
              session: toSummary(session),
            },
            "Deletion cancelled",
          );
          return { handled: true };
        }
        await unlink(session.path);
        writeResult(
          io,
          parsed.mode,
          {
            schemaVersion: 1,
            command: "session.delete",
            deleted: true,
            session: toSummary(session),
          },
          `Deleted session ${session.id}`,
        );
        return { handled: true };
      }
      case "export": {
        const positionError = expectPositions(parsed, [1, 2]);
        if (positionError) throw new Error(positionError);
        const session = await resolveSession(requiredPosition(parsed, 0), options.cwd, sessionDir);
        const outputPath = await exportFromFile(session.path, parsed.positions[1]);
        writeResult(
          io,
          parsed.mode,
          { schemaVersion: 1, command: "session.export", session: toSummary(session), outputPath },
          `Exported to: ${outputPath}`,
        );
        return { handled: true };
      }
      case "import": {
        const positionError = expectPositions(parsed, 1);
        if (positionError) throw new Error(positionError);
        const inputPath = resolvePath(requiredPosition(parsed, 0), options.cwd);
        if (!existsSync(inputPath)) throw new Error(`Session file not found: ${inputPath}`);
        await assertNonEmptySessionFile(inputPath);
        SessionManager.open(inputPath);
        const targetDir =
          sessionDir ?? options.profileSessionDir ?? getDefaultSessionDir(options.cwd);
        await mkdir(targetDir, { recursive: true });
        const destinationPath = join(targetDir, basename(inputPath));
        if (existsSync(destinationPath))
          throw new Error(`Session already exists: ${destinationPath}`);
        await copyFile(inputPath, destinationPath);
        const session = await detailsFromPath(destinationPath);
        writeResult(
          io,
          parsed.mode,
          { schemaVersion: 1, command: "session.import", session },
          `Imported session ${session.id}`,
        );
        return { handled: true };
      }
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Session command failed";
    writeError(io, parsed.command, parsed.mode, message);
    return { handled: true, exitCode: 1 };
  }
}
