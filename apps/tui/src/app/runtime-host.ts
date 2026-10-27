import { fork } from "node:child_process";
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

const UI_FLAGS = [
  "--ui",
  "--submit-key",
  "--stop-continue-key",
  "--search-key",
  "--composer-max-rows",
];

/** The CLI's runtime owns a separate session, so closing a terminal cannot kill admitted work. */
export async function attachOrStartRuntime(stateDirectory: string, args: readonly string[]) {
  const socketPath = resolve(stateDirectory, "runtime.sock");
  const userCredentialPath = resolve(stateDirectory, "runtime-user.token");
  const socket = await lstat(socketPath).catch((error: unknown) => {
    if (error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  });
  if (socket) return { socketPath, userCredentialPath };
  const runtimeArgs = args.filter((_arg, index) => {
    return !UI_FLAGS.includes(args[index] ?? "") && !UI_FLAGS.includes(args[index - 1] ?? "");
  });
  const child = fork(
    new URL("../../../../packages/runtime/src/main.js", import.meta.url),
    runtimeArgs,
    {
      detached: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      execArgv: [],
    },
  );
  try {
    await new Promise<void>((accept, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new Error("Runtime startup timed out"));
      }, 10_000);
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Runtime startup failed (${code ?? "signal"})`));
      });
      child.once("message", (message) => {
        clearTimeout(timer);
        if (
          message !== null &&
          typeof message === "object" &&
          "kind" in message &&
          message.kind === "runtime-ready"
        )
          accept();
        else reject(new Error("Invalid runtime startup receipt"));
      });
    });
  } finally {
    child.unref();
  }
  return { socketPath, userCredentialPath };
}
