/**
 * RPC mode: Headless operation with JSON stdin/stdout protocol.
 *
 * Used for embedding the agent in other applications.
 * Receives commands as JSON on stdin, outputs events and responses as JSON on stdout.
 *
 * Protocol:
 * - Commands: JSON objects with `type` field, optional `id` for correlation
 * - Responses: JSON objects with `type: "response"`, `command`, `success`, and optional `data`/`error`
 * - Events: AgentSessionEvent objects streamed as they occur, including
 *   compaction_start/compaction_end notifications (with reason and result)
 *   for both manual and automatic compaction
 * - Extension UI: Extension UI requests are emitted, client responds with extension_ui_response
 */

import type { AgentSessionRuntime } from "../../core/agent-session-runtime.ts";
import {
  flushRawStdout,
  takeOverStdout,
  waitForRawStdoutBackpressure,
} from "../../core/output-guard.ts";
import { killTrackedDetachedChildren } from "../../utils/shell.ts";
import { attachJsonlLineReader } from "./jsonl.ts";
import { handleRpcCommand } from "./rpc-command-handlers.ts";
import {
  createExtensionUIContext,
  type PendingExtensionRequests,
} from "./rpc-extension-ui-context.ts";
import { error, output } from "./rpc-protocol.ts";
import { parseRpcFrame } from "./rpc-types.ts";

// Re-export types for consumers
export type {
  RpcCommand,
  RpcCompactionEvent,
  RpcExtensionUIRequest,
  RpcExtensionUIResponse,
  RpcResponse,
  RpcSessionState,
} from "./rpc-types.ts";

const noopDetachInput = (): void => {};

/**
 * Run in RPC mode.
 * Listens for JSON commands on stdin, outputs events and responses on stdout.
 */
export async function runRpcMode(runtimeHost: AgentSessionRuntime): Promise<never> {
  takeOverStdout();
  let session = runtimeHost.session;
  let unsubscribe: (() => void) | undefined;
  let unsubscribeBackpressure: (() => void) | undefined;

  // Pending extension UI requests waiting for response
  const pendingExtensionRequests: PendingExtensionRequests = new Map();

  // Shutdown request flag
  let shutdownRequested = false;
  let shuttingDown = false;
  const signalCleanupHandlers: Array<() => void> = [];

  runtimeHost.setRebindSession(async () => {
    await rebindSession();
  });

  // new_session/switch_session/fork run concurrently (handleInputLine is dispatched
  // with `void`), each calling rebindSession() after replacing runtimeHost.session.
  // Chaining onto rebindQueue keeps their bindExtensions/unsubscribe/subscribe
  // sequences from interleaving, so a rebind can never tear down a subscription a
  // later-queued rebind already installed. rebindQueue itself must never reject —
  // a failed rebind would otherwise permanently stall every rebind queued behind it.
  let rebindQueue: Promise<void> = Promise.resolve();

  const rebindSession = (): Promise<void> => {
    const run = rebindQueue.then(() => performRebind());
    rebindQueue = run.catch(() => {});
    return run;
  };

  const performRebind = async (): Promise<void> => {
    session = runtimeHost.session;
    try {
      await session.bindExtensions({
        uiContext: createExtensionUIContext(runtimeHost, pendingExtensionRequests, output),
        mode: "rpc",
        commandContextActions: {
          waitForIdle: () => session.waitForIdle(),
          newSession: async (options) => runtimeHost.newSession(options),
          fork: async (entryId, forkOptions) => {
            const result = await runtimeHost.fork(entryId, forkOptions);
            return { cancelled: result.cancelled };
          },
          navigateTree: async (targetId, options) => {
            const result = await session.navigateTree(targetId, {
              ...(options?.summarize === undefined ? {} : { summarize: options.summarize }),
              ...(options?.customInstructions === undefined
                ? {}
                : { customInstructions: options.customInstructions }),
              ...(options?.replaceInstructions === undefined
                ? {}
                : { replaceInstructions: options.replaceInstructions }),
              ...(options?.label === undefined ? {} : { label: options.label }),
            });
            return { cancelled: result.cancelled };
          },
          switchSession: async (sessionPath, options) => {
            return runtimeHost.switchSession(sessionPath, options);
          },
          changeDirectory: async (cwd, options) => {
            await runtimeHost.changeDirectory(cwd, options);
          },
          reload: async () => {
            await session.reload();
          },
          materializeOptionalPackage: async (receipt) => {
            await session.materializeOptionalPackage(receipt);
          },
        },
        shutdownHandler: () => {
          shutdownRequested = true;
        },
        onError: (err) => {
          output({
            type: "extension_error",
            extensionPath: err.extensionPath,
            event: err.event,
            error: err.error,
          });
        },
      });
    } finally {
      // Swap the subscription pair even if bindExtensions rejected, so a failed
      // rebind never leaves the old session's subscription streaming stale events
      // while the new session (already assigned above) has none at all.
      unsubscribe?.();
      unsubscribeBackpressure?.();
      unsubscribe = session.subscribe((event) => {
        output(event);
        if (event.type === "agent_settled") {
          void checkShutdownRequested();
        }
      });
      unsubscribeBackpressure = session.agent.subscribe(async () => {
        await waitForRawStdoutBackpressure();
      });
    }
  };

  const registerSignalHandlers = (): void => {
    const signals: NodeJS.Signals[] = ["SIGTERM"];
    if (process.platform !== "win32") {
      signals.push("SIGHUP");
    }

    for (const signal of signals) {
      const handler = () => {
        killTrackedDetachedChildren();
        void shutdown(signal === "SIGHUP" ? 129 : 143, signal);
      };
      process.on(signal, handler);
      signalCleanupHandlers.push(() => process.off(signal, handler));
    }
  };

  await rebindSession();
  registerSignalHandlers();

  /**
   * Check if shutdown was requested and perform shutdown if so.
   * Called after handling each command when waiting for the next command.
   */
  let detachInput: () => void = noopDetachInput;

  async function shutdown(exitCode = 0, signal?: NodeJS.Signals): Promise<never> {
    if (shuttingDown) {
      process.exit(exitCode);
    }
    shuttingDown = true;
    for (const cleanup of signalCleanupHandlers) {
      cleanup();
    }
    unsubscribe?.();
    unsubscribeBackpressure?.();
    await runtimeHost.dispose();
    detachInput();
    process.stdin.pause();
    if (signal !== "SIGTERM") {
      await flushRawStdout();
    }
    process.exit(exitCode);
  }

  async function checkShutdownRequested(): Promise<void> {
    if (!shutdownRequested) return;
    await shutdown();
  }

  const handleInputLine = async (line: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (parseError: unknown) {
      output(
        error(
          undefined,
          "parse",
          `Failed to parse command: ${parseError instanceof Error ? parseError.message : String(parseError)}`,
        ),
      );
      await waitForRawStdoutBackpressure();
      return;
    }

    const frame = parseRpcFrame(parsed);
    if (!frame.ok) {
      output(error(frame.id, frame.command, frame.error));
      await waitForRawStdoutBackpressure();
      return;
    }

    // Handle extension UI responses
    if (frame.frame.type === "extension_ui_response") {
      const response = frame.frame;
      const pending = pendingExtensionRequests.get(response.id);
      if (pending) {
        pendingExtensionRequests.delete(response.id);
        pending.resolve(response);
      }
      return;
    }

    const command = frame.frame;
    try {
      const response = await handleRpcCommand({ session, runtimeHost, rebindSession }, command);
      if (response) {
        output(response);
        await waitForRawStdoutBackpressure();
      }
      await checkShutdownRequested();
    } catch (commandError: unknown) {
      output(
        error(
          command.id,
          command.type,
          commandError instanceof Error ? commandError.message : String(commandError),
        ),
      );
      await waitForRawStdoutBackpressure();
    }
  };

  const onInputEnd = () => {
    void shutdown();
  };
  process.stdin.on("end", onInputEnd);

  detachInput = (() => {
    const detachJsonl = attachJsonlLineReader(process.stdin, (line) => {
      void handleInputLine(line);
    });
    return () => {
      detachJsonl();
      process.stdin.off("end", onInputEnd);
    };
  })();

  // Keep process alive forever
  return new Promise(() => {});
}
