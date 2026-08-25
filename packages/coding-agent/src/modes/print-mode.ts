/**
 * Print mode (single-shot): Send prompts, output result, exit.
 *
 * Used for:
 * - `sypi -p "prompt"` - text output
 * - `sypi --mode json "prompt"` - JSON event stream
 *
 * JSON mode stream layout (one JSON object per line, valid NDJSON):
 * 1. Optional header line from `SessionManager.getHeader()`.
 * 2. One `AgentSessionEvent` per line, exactly as emitted.
 * 3. A single terminating `PrintResultEnvelope` line (`type: "result"`) so
 *    automation can wait for one final schema-stable line instead of inferring
 *    completion from stream silence.
 */

import type { AssistantMessage, ImageContent } from "@synthryn/sypi-ai";
import type { AgentSessionRuntime } from "../core/agent-session-runtime.ts";
import { flushRawStdout, writeRawStdout } from "../core/output-guard.ts";
import { killTrackedDetachedChildren } from "../utils/shell.ts";

/**
 * Terminating result line for json print mode.
 *
 * Modeled on Claude Code's `--output-format json` result envelope. It is
 * always the last line of the stream and is schema-stable for consumers.
 */
export interface PrintResultEnvelope {
  /** Fixed discriminator so consumers can locate the terminating line. */
  type: "result";
  /** "success" for a normal completion, "error" for failed, "aborted" for aborted runs. */
  subtype: "success" | "error" | "aborted";
  /** True when the run ended in error or was aborted. */
  is_error: boolean;
  /** Final assistant text, or the assistant error message when the run failed. */
  result: string;
  /** Stable session id; matches the header line id when one was printed. */
  session_id: string;
  /** Billed cost in USD across the session (0 when no usage was recorded). */
  total_cost_usd: number;
  /** Wall-clock duration of the run in milliseconds. */
  duration_ms: number;
  /** Number of completed assistant turns (turn_end events). */
  num_turns: number;
  /** Stop reason of the final assistant message ("end_turn" when none). */
  stop_reason: string;
  /** Aggregated token usage across the session. */
  usage: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
}

/** Inputs for building a {@link PrintResultEnvelope}. */
export interface PrintResultEnvelopeInput {
  subtype: PrintResultEnvelope["subtype"];
  result: string;
  sessionId: string;
  totalCostUsd: number;
  durationMs: number;
  numTurns: number;
  stopReason: string;
  usage: PrintResultEnvelope["usage"];
}

/** Build the terminating result line for json print mode. */
export function buildResultEnvelope(input: PrintResultEnvelopeInput): PrintResultEnvelope {
  return {
    type: "result",
    subtype: input.subtype,
    is_error: input.subtype !== "success",
    result: input.result,
    session_id: input.sessionId,
    total_cost_usd: input.totalCostUsd,
    duration_ms: input.durationMs,
    num_turns: input.numTurns,
    stop_reason: input.stopReason,
    usage: input.usage,
  };
}

/**
 * Emit the terminating result envelope for a completed json-mode run and
 * derive the exit code from the final assistant message.
 */
function writeResultEnvelope(options: {
  session: AgentSessionRuntime["session"];
  numTurns: number;
  startedAt: number;
}): number {
  const { session, numTurns, startedAt } = options;
  const stats = session.getSessionStats();
  const lastMessage = session.state.messages[session.state.messages.length - 1];

  let subtype: PrintResultEnvelope["subtype"] = "success";
  let result = "";
  let stopReason = "end_turn";

  if (lastMessage?.role === "assistant") {
    const assistantMsg = lastMessage as AssistantMessage;
    stopReason = assistantMsg.stopReason ?? "end_turn";
    if (assistantMsg.stopReason === "error" || assistantMsg.stopReason === "aborted") {
      subtype = assistantMsg.stopReason === "aborted" ? "aborted" : "error";
    }
    const text = assistantMsg.content
      .filter(
        (content): content is Extract<typeof content, { type: "text" }> => content.type === "text",
      )
      .map((content) => content.text)
      .join("\n");
    result = text === "" ? (assistantMsg.errorMessage ?? "") : text;
  }

  writeRawStdout(
    `${JSON.stringify(
      buildResultEnvelope({
        subtype,
        result,
        sessionId: stats.sessionId,
        totalCostUsd: stats.cost,
        durationMs: Date.now() - startedAt,
        numTurns,
        stopReason,
        usage: stats.tokens,
      }),
    )}\n`,
  );

  return subtype === "success" ? 0 : 1;
}

/**
 * Options for print mode.
 */
export interface PrintModeOptions {
  /** Output mode: "text" for final response only, "json" for all events */
  mode: "text" | "json";
  /** Array of additional prompts to send after initialMessage */
  messages?: string[];
  /** First message to send (may contain @file content) */
  initialMessage?: string;
  /** Images to attach to the initial message */
  initialImages?: ImageContent[];
}

/**
 * Run in print (single-shot) mode.
 * Sends prompts to the agent and outputs the result.
 */
export async function runPrintMode(
  runtimeHost: AgentSessionRuntime,
  options: PrintModeOptions,
): Promise<number> {
  const { mode, messages = [], initialMessage, initialImages } = options;
  let exitCode = 0;
  let session = runtimeHost.session;
  let unsubscribe: (() => void) | undefined;
  let disposed = false;
  let numTurns = 0;
  const startedAt = Date.now();
  const signalCleanupHandlers: Array<() => void> = [];

  const disposeRuntime = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    unsubscribe?.();
    await runtimeHost.dispose();
  };

  const registerSignalHandlers = (): void => {
    const signals: NodeJS.Signals[] = ["SIGTERM"];
    if (process.platform !== "win32") {
      signals.push("SIGHUP");
    }

    for (const signal of signals) {
      const handler = () => {
        killTrackedDetachedChildren();
        void disposeRuntime().finally(() => {
          process.exit(signal === "SIGHUP" ? 129 : 143);
        });
      };
      process.on(signal, handler);
      signalCleanupHandlers.push(() => process.off(signal, handler));
    }
  };

  registerSignalHandlers();

  runtimeHost.setRebindSession(async () => {
    await rebindSession();
  });

  const rebindSession = async (): Promise<void> => {
    session = runtimeHost.session;
    await session.bindExtensions({
      mode: mode === "json" ? "json" : "print",
      commandContextActions: {
        waitForIdle: () => session.waitForIdle(),
        newSession: async (newSessionOptions) => runtimeHost.newSession(newSessionOptions),
        fork: async (entryId, forkOptions) => {
          const result = await runtimeHost.fork(entryId, forkOptions);
          return { cancelled: result.cancelled };
        },
        navigateTree: async (targetId, navigateOptions) => {
          const result = await session.navigateTree(targetId, {
            ...(navigateOptions?.summarize === undefined
              ? {}
              : { summarize: navigateOptions.summarize }),
            ...(navigateOptions?.customInstructions === undefined
              ? {}
              : { customInstructions: navigateOptions.customInstructions }),
            ...(navigateOptions?.replaceInstructions === undefined
              ? {}
              : { replaceInstructions: navigateOptions.replaceInstructions }),
            ...(navigateOptions?.label === undefined ? {} : { label: navigateOptions.label }),
          });
          return { cancelled: result.cancelled };
        },
        switchSession: async (sessionPath, switchOptions) => {
          return runtimeHost.switchSession(sessionPath, switchOptions);
        },
        changeDirectory: async (cwd, changeOptions) => {
          await runtimeHost.changeDirectory(cwd, changeOptions);
        },
        reload: async () => {
          await session.reload();
        },
        materializeOptionalPackage: async (receipt) => {
          await session.materializeOptionalPackage(receipt);
        },
      },
      onError: (err) => {
        process.stderr.write(`Extension error (${err.extensionPath}): ${err.error}\n`);
      },
    });

    unsubscribe?.();
    unsubscribe = session.subscribe((event) => {
      if (mode === "json") {
        if (event.type === "turn_end") {
          numTurns++;
        }
        writeRawStdout(`${JSON.stringify(event)}\n`);
      }
    });
  };

  try {
    if (mode === "json") {
      const header = session.sessionManager.getHeader();
      if (header) {
        writeRawStdout(`${JSON.stringify(header)}\n`);
      }
    }

    await rebindSession();

    if (initialMessage) {
      await session.prompt(
        initialMessage,
        initialImages === undefined ? {} : { images: initialImages },
      );
    }

    for (const message of messages) {
      await session.prompt(message);
    }

    if (mode === "text") {
      const state = session.state;
      const lastMessage = state.messages[state.messages.length - 1];

      if (lastMessage?.role === "assistant") {
        const assistantMsg = lastMessage as AssistantMessage;
        if (assistantMsg.stopReason === "error" || assistantMsg.stopReason === "aborted") {
          process.stderr.write(
            `${assistantMsg.errorMessage || `Request ${assistantMsg.stopReason}`}\n`,
          );
          exitCode = 1;
        } else {
          for (const content of assistantMsg.content) {
            if (content.type === "text") {
              writeRawStdout(`${content.text}\n`);
            }
          }
        }
      }
    }

    if (mode === "json") {
      exitCode = writeResultEnvelope({ session, numTurns, startedAt });
    }

    return exitCode;
  } catch (error: unknown) {
    if (mode === "json") {
      writeRawStdout(
        `${JSON.stringify(
          buildResultEnvelope({
            subtype: "error",
            result: error instanceof Error ? error.message : String(error),
            sessionId: session.sessionManager.getSessionId(),
            totalCostUsd: 0,
            durationMs: Date.now() - startedAt,
            numTurns,
            stopReason: "error",
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          }),
        )}\n`,
      );
    }
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    for (const cleanup of signalCleanupHandlers) {
      cleanup();
    }
    await disposeRuntime();
    await flushRawStdout();
  }
}
