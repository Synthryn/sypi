/**
 * Bash command execution with streaming support and cancellation.
 *
 * This module provides a unified bash execution implementation used by:
 * - AgentSession.executeBash() for interactive and RPC modes
 * - Direct calls from modes that need bash execution
 */

import { randomBytes } from "node:crypto";
import { createWriteStream, type WriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripAnsi } from "../utils/ansi.ts";
import { sanitizeBinaryOutput } from "../utils/shell.ts";
import type { BashOperations } from "./tools/bash.ts";
import { DEFAULT_MAX_BYTES, truncateTail } from "./tools/truncate.ts";

// ============================================================================
// Types
// ============================================================================

export interface BashExecutorOptions {
  /** Callback for streaming output chunks (already sanitized) */
  onChunk?: (chunk: string) => void;
  /** AbortSignal for cancellation */
  signal?: AbortSignal;
  /** Apply program-aware output minimization after retaining a raw capture. */
  minimizeOutput?: boolean;
  /** Existing session-owned directory for retained raw captures. */
  rawOutputDirectory?: string;
}

export interface BashResult {
  /** Combined stdout + stderr output (sanitized, possibly truncated) */
  output: string;
  /** Process exit code (undefined if killed/cancelled) */
  exitCode: number | undefined;
  /** Whether the command was cancelled via signal */
  cancelled: boolean;
  /** Whether the output was truncated */
  truncated: boolean;
  /** Path to temp file containing full output (if output exceeded truncation threshold) */
  fullOutputPath?: string;
}

type BashProgram = "vitest" | "jest" | "npm" | "bun" | "tsc" | "oxlint" | "git";

const PROGRAMS = new Set<BashProgram>(["vitest", "jest", "npm", "bun", "tsc", "oxlint", "git"]);
const TEST_DETAIL =
  /(?:\bFAIL\b|\bError\b|\bAssertion\b|Expected:|Received:|\bTest Files\b|^\s*Tests\b|^\s*Duration\b|\bSnapshot\b)/i;
const DIAGNOSTIC_DETAIL = /\b(?:error|warning|fail(?:ed|ing)?|TS\d+|oxlint)\b/i;
const CODE_FRAME = /^\s*(?:\d+\s*[|:]|[>|^~])/;
const GIT_PROGRESS =
  /^(?:Enumerating objects|Counting objects|Compressing objects|Writing objects|Receiving objects|Resolving deltas):/;

function commandProgram(command: string): BashProgram | undefined {
  const segment = command.split(/[;\n]/).at(-1)?.trim();
  if (!segment) return undefined;
  const tokens = segment.split(/\s+/);
  let index = 0;
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] ?? "")) index += 1;
  if (tokens[index] === "command") index += 1;
  const name = tokens[index]
    ?.split("/")
    .at(-1)
    ?.replace(/\.cmd$/i, "");
  return name !== undefined && PROGRAMS.has(name as BashProgram)
    ? (name as BashProgram)
    : undefined;
}

function retainProgramLines(program: BashProgram, lines: readonly string[]): string[] {
  if (program === "git") return lines.filter((line) => !GIT_PROGRESS.test(line));
  if (program === "tsc" || program === "oxlint") {
    return lines.filter((line) => DIAGNOSTIC_DETAIL.test(line) || CODE_FRAME.test(line));
  }
  return lines.filter((line) => TEST_DETAIL.test(line) || CODE_FRAME.test(line));
}

function minimizeBashOutput(
  command: string,
  output: string,
): { program: BashProgram; output: string } | undefined {
  const program = commandProgram(command);
  if (program === undefined) return undefined;
  const lines = output.split("\n");
  if (lines.length < 8) return undefined;
  const retained = retainProgramLines(program, lines).filter(
    (line, index, source) => line !== "" || source[index - 1] !== "",
  );
  if (retained.length === 0) {
    if (program === "tsc" || program === "oxlint")
      retained.push(`${program} completed without diagnostics`);
    else retained.push(`${program} completed`);
  }
  const minimized = retained.join("\n");
  return minimized.length * 4 <= output.length * 3 ? { program, output: minimized } : undefined;
}

function minimizationNotice(program: BashProgram, rawOutputPath: string): string {
  const shellPath = `'${rawOutputPath.replaceAll("'", "'\"'\"'")}'`;
  return `\n\n[SyPi minimized ${program} output; raw capture: ${rawOutputPath}; retrieve with \`sed -n '1,240p' ${shellPath}\`]`;
}

// ============================================================================
// Implementation
// ============================================================================

/**
 * Execute a bash command using custom BashOperations.
 * Used for remote execution (SSH, containers, etc.).
 */
export async function executeBashWithOperations(
  command: string,
  cwd: string,
  operations: BashOperations,
  options?: BashExecutorOptions,
): Promise<BashResult> {
  const outputChunks: string[] = [];
  let outputBytes = 0;
  const maxOutputBytes = DEFAULT_MAX_BYTES * 2;

  let tempFilePath: string | undefined;
  let tempFileStream: WriteStream | undefined;
  let tempFileFailed = false;
  let totalBytes = 0;

  const ensureTempFile = () => {
    if (tempFilePath) {
      return;
    }
    const id = randomBytes(8).toString("hex");
    tempFilePath = join(options?.rawOutputDirectory ?? tmpdir(), `sypi-bash-${id}.log`);
    tempFileStream = createWriteStream(tempFilePath);
    // Without a listener a stream error is an unhandled event, which is fatal.
    tempFileStream.on("error", () => {
      tempFileFailed = true;
    });
    for (const chunk of outputChunks) {
      tempFileStream.write(chunk);
    }
  };

  /**
   * Flush and close the temp file, then report where the full output landed.
   * Callers read the path as soon as this call returns, so the write has to be
   * complete by then; a failed write reports no path rather than a partial one.
   */
  const finishTempFile = async (): Promise<string | undefined> => {
    const stream = tempFileStream;
    tempFileStream = undefined;
    if (!stream) {
      return undefined;
    }
    await new Promise<void>((resolve) => {
      stream.once("close", resolve);
      stream.end();
    });
    return tempFileFailed ? undefined : tempFilePath;
  };

  const decoder = new TextDecoder();
  let decoderFlushed = false;

  const recordText = (text: string) => {
    if (text === "") {
      return;
    }

    if (tempFileStream) {
      tempFileStream.write(text);
    }

    outputChunks.push(text);
    outputBytes += text.length;
    while (outputBytes > maxOutputBytes && outputChunks.length > 1) {
      const removed = outputChunks.shift();
      if (removed === undefined) break;
      outputBytes -= removed.length;
    }

    if (options?.onChunk) {
      options.onChunk(text);
    }
  };

  const flushDecoder = () => {
    if (decoderFlushed) {
      return;
    }
    decoderFlushed = true;
    recordText(sanitizeBinaryOutput(stripAnsi(decoder.decode())).replace(/\r/g, ""));
  };

  const onData = (data: Buffer) => {
    totalBytes += data.length;

    // Sanitize: strip ANSI, replace binary garbage, normalize newlines
    const text = sanitizeBinaryOutput(stripAnsi(decoder.decode(data, { stream: true }))).replace(
      /\r/g,
      "",
    );

    // Start writing to temp file if exceeds threshold
    if (totalBytes > DEFAULT_MAX_BYTES) {
      ensureTempFile();
    }

    recordText(text);
  };

  try {
    const result = await operations.exec(
      command,
      cwd,
      options?.signal === undefined ? { onData } : { onData, signal: options.signal },
    );

    flushDecoder();
    const fullOutput = outputChunks.join("");
    const truncationResult = truncateTail(fullOutput);
    const minimized = options?.minimizeOutput ? minimizeBashOutput(command, fullOutput) : undefined;
    if (truncationResult.truncated || minimized !== undefined) {
      ensureTempFile();
    }
    const fullOutputPath = await finishTempFile();
    const cancelled = options?.signal?.aborted ?? false;
    const appliedMinimization = minimized !== undefined && fullOutputPath !== undefined;
    const output = appliedMinimization
      ? `${minimized.output}${minimizationNotice(minimized.program, fullOutputPath)}`
      : truncationResult.truncated
        ? truncationResult.content
        : fullOutput;

    return {
      output,
      exitCode: cancelled ? undefined : (result.exitCode ?? undefined),
      cancelled,
      truncated: truncationResult.truncated || appliedMinimization,
      ...(fullOutputPath === undefined ? {} : { fullOutputPath }),
    };
  } catch (err) {
    flushDecoder();
    // Check if it was an abort
    if (options?.signal?.aborted) {
      const fullOutput = outputChunks.join("");
      const truncationResult = truncateTail(fullOutput);
      if (truncationResult.truncated) {
        ensureTempFile();
      }
      const fullOutputPath = await finishTempFile();
      return {
        output: truncationResult.truncated ? truncationResult.content : fullOutput,
        exitCode: undefined,
        cancelled: true,
        truncated: truncationResult.truncated,
        ...(fullOutputPath === undefined ? {} : { fullOutputPath }),
      };
    }

    await finishTempFile();

    throw err;
  }
}
