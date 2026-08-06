import { existsSync, unlinkSync } from "node:fs";
import { getSocketPath } from "./config.ts";
import { handleIpcRequest, openRpcStream } from "./handler.ts";
import { startIpcServer } from "./ipc/server.ts";
import { getRadiusServerBaseUrl, isRadiusEnabled, radiusPresence } from "./radius.ts";
import { supervisor, wireRadiusPresence } from "./supervisor.ts";

export interface ServerLifecycleOptions {
  /** Release everything `serve` acquired. Runs at most once. */
  runShutdown(): Promise<void>;
  exit(code: number): void;
  report(error: unknown): void;
}

export interface ServerLifecycle {
  shutdown(exitCode: number): Promise<void>;
  handleFatal(reason: unknown): void;
}

/**
 * Owns the one rule the process must not break: every path out of `serve` ends
 * in an exit. A rejecting shutdown step must never escape as an unhandled
 * rejection, because the only recovery that handler has is to await this same
 * shutdown, and a rejected promise awaited again exits nothing.
 */
export function createServerLifecycle(options: ServerLifecycleOptions): ServerLifecycle {
  let shutdownPromise: Promise<void> | undefined;
  let fatalHandled = false;

  const shutdown = async (exitCode: number): Promise<void> => {
    shutdownPromise ??= (async () => await options.runShutdown())();
    let code = exitCode;
    try {
      await shutdownPromise;
    } catch (error) {
      options.report(error);
      code = exitCode === 0 ? 1 : exitCode;
    } finally {
      options.exit(code);
    }
  };

  return {
    shutdown,
    handleFatal(reason: unknown): void {
      options.report(reason);
      if (fatalHandled) {
        // A second fatal event means the shutdown started by the first cannot
        // be trusted to finish; leave now rather than wait on it.
        options.exit(1);
        return;
      }
      fatalHandled = true;
      void shutdown(1);
    },
  };
}

function describeError(error: unknown): string {
  return error instanceof Error && error.stack ? error.stack : String(error);
}

export async function serve(): Promise<void> {
  wireRadiusPresence();
  // getSocketPath() goes through getServerDir(), which creates the directory
  // 0700; creating it here as well would only ever weaken that mode.
  const socketPath = getSocketPath();
  const server = await startIpcServer(
    Object.assign(handleIpcRequest, {
      openRpcStream,
    }),
  );

  try {
    await supervisor.recoverAfterRestart();
    if (isRadiusEnabled()) {
      const machine = await radiusPresence.start();
      process.stdout.write(
        `radius integration enabled: ${socketPath} -> ${getRadiusServerBaseUrl()}\n`,
      );
      if (machine) {
        process.stdout.write(`radius machine id: ${machine.id}\n`);
      }
    } else {
      process.stdout.write(
        "radius integration disabled: login radius in ~/.sypi/auth.json or set RADIUS_API_KEY\n",
      );
    }
  } catch (error) {
    server.close();
    if (existsSync(socketPath)) {
      unlinkSync(socketPath);
    }
    throw error;
  }

  process.stdout.write(`server listening on ${socketPath}\n`);

  const lifecycle = createServerLifecycle({
    runShutdown: async () => {
      try {
        server.close();
        await supervisor.shutdown();
        await radiusPresence.stop();
      } finally {
        // A step that failed still leaves the path claimed, and the next boot
        // must not inherit a socket file this process no longer serves.
        if (existsSync(socketPath)) {
          unlinkSync(socketPath);
        }
      }
    },
    exit: (code) => process.exit(code),
    report: (error) => {
      process.stderr.write(`${describeError(error)}\n`);
    },
  });

  process.on("SIGINT", () => {
    void lifecycle.shutdown(0);
  });
  process.on("SIGTERM", () => {
    void lifecycle.shutdown(0);
  });
  process.on("uncaughtException", (error) => {
    lifecycle.handleFatal(error);
  });
  process.on("unhandledRejection", (reason) => {
    lifecycle.handleFatal(reason);
  });

  await new Promise<void>(() => {
    // Keep the process alive until a signal or fatal error triggers shutdown.
  });
}
