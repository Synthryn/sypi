import { existsSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { SETTINGS, profilesActive } from "../config/definitions.ts";
import { headlessHostTools } from "../config/domains/headless.ts";
import { sypiHome } from "../config/home.ts";
import { configFrom } from "../config/schema.ts";
import { confirmSettingsReadable } from "../cli/shared-io.ts";
import { formatProblem, Settings } from "../config/settings.ts";
import { beginEarlyLaunch } from "../runtime/attach.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import { connectRuntimeFor, stateDirectoryFor } from "../runtime/open.ts";
import { runtimeArguments, type Arguments } from "../runtime/launch-args.ts";
import { createClientStore, type ClientStore } from "../state/client-store.ts";
import { parseHeadless, unknownAllowed, type HeadlessOptions } from "./args.ts";
import type { HostToolsGate } from "./host-tools.ts";
import { runNdjson } from "./ndjson.ts";
import { runPrint } from "./print.ts";
import { writeStdout, writeStderr } from "../terminal-text.ts";

/** What the process offers a headless run; tests pass their own. */
export interface HeadlessIo {
  readonly stdin: NodeJS.ReadableStream & { readonly isTTY?: boolean };
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Told how to stop the run, once there is one to stop. */
  readonly opened?: (stop: () => Promise<unknown>) => void;
}

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

export function resolveWorkspace(args: Arguments, env: NodeJS.ProcessEnv): string {
  const workspace = realpathSync(args.workspace ?? env["INIT_CWD"] ?? process.cwd());
  if (!statSync(workspace).isDirectory()) throw new Error(`${workspace} is not a directory`);
  return workspace;
}

/** Opens the runtime the way the TUI does (an existing one is attached, else one starts). */
export async function openRuntime(
  options: Pick<HeadlessOptions, "runtime"> & { readonly basePrompt?: string | undefined },
  env: NodeJS.ProcessEnv,
  client: ClientStore,
): Promise<RuntimeSession & HostToolsGate> {
  const args = options.runtime;
  const workspace = resolveWorkspace(args, env);
  if (args.config !== undefined && !existsSync(args.config)) {
    throw new Error(`cannot read config ${args.config}: no such file`);
  }
  const home = sypiHome(env);
  const settings = new Settings({
    registry: SETTINGS,
    home,
    workspace,
    ...(args.config === undefined ? {} : { globalFile: resolve(args.config) }),
    ...(options.basePrompt === undefined
      ? {}
      : { overrides: new Map([["context.basePrompt", options.basePrompt]]) }),
  });
  settings.useProfile(settings.get(profilesActive) || undefined);
  // An unreadable file is named by the error that stops the run.
  for (const problem of settings.problems.filter((entry) => entry.unreadable !== true))
    process.stderr.write(`sypi: ${formatProblem(problem)}\n`);
  // Nobody can be asked here, so an unreadable file stops the run.
  await confirmSettingsReadable(settings, { interactive: false, ask: async () => "" });
  const { runtime, extensions, handoff } = configFrom(settings, home);
  const hostToolsEnabled = settings.get(headlessHostTools);
  settings.close();
  const state = stateDirectoryFor(args);
  // The runtime starts while the rest loads; the arguments match the TUI's so both share one.
  beginEarlyLaunch(
    state,
    workspace,
    runtimeArguments(
      state,
      workspace,
      runtime.toolHeartbeatMs,
      args.fixtureProvider,
      runtime.access,
      args.fixtureScenario,
    ),
  );
  const { enableScope, settleMode, purgeOnRemove } = extensions;
  const session = await connectRuntimeFor(
    args,
    workspace,
    client,
    runtime.toolHeartbeatMs,
    runtime.access,
    { policy: () => ({ enableScope, settleMode, purgeOnRemove }) },
    () => "",
    (text) => process.stderr.write(`sypi: ${text}\n`),
  );
  return Object.assign(session, { hostToolsEnabled, handoff });
}

export async function runHeadless(
  argv: readonly string[],
  io: HeadlessIo,
  env: NodeJS.ProcessEnv = process.env,
  open: typeof openRuntime = openRuntime,
  /** The caller's lines in ndjson mode; stdin's by default. */
  lines?: AsyncIterable<string>,
): Promise<number> {
  let options: HeadlessOptions;
  try {
    options = parseHeadless(argv);
  } catch (error) {
    io.stderr(`sypi: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  for (const warning of unknownAllowed(options.allow)) io.stderr(`sypi: warning: ${warning}\n`);
  let prompt = options.prompt;
  if (options.mode === "print") {
    // A terminal has nothing piped; reading it would wait for the person to type.
    let piped = "";
    if (io.stdin.isTTY !== true) {
      // A pipe nobody writes to or closes would hang without a word.
      const notice =
        prompt === ""
          ? undefined
          : setTimeout(
              () => io.stderr("sypi: waiting for stdin to end (close it, or add </dev/null)\n"),
              1000,
            );
      try {
        piped = await readAll(io.stdin);
      } finally {
        clearTimeout(notice);
      }
    }
    prompt = [prompt, piped].filter((part) => part.trim() !== "").join("\n\n");
    if (prompt === "") {
      io.stderr(`sypi: no prompt: give it as words (sypi --print fix the test) or pipe it in\n`);
      return 2;
    }
  }
  const client = createClientStore();
  let session: (RuntimeSession & HostToolsGate) | undefined;
  try {
    session = await open(options, env, client);
    const { control } = session;
    io.opened?.(() => control.stop());
    return options.mode === "print"
      ? await runPrint(session, client, options, prompt, io)
      : await runNdjson(
          session,
          client,
          options,
          // The iterator is made at once: a line read before it exists is lost.
          lines ?? createInterface({ input: io.stdin })[Symbol.asyncIterator](),
          io.stdout,
        );
  } catch (error) {
    io.stderr(`sypi: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    client.dispose();
    await session?.close();
  }
}

/** Nothing left to wait for and no result: the runtime went away mid-run. */
function lost(): void {
  writeStderr("sypi: the run was lost: the runtime stopped answering before it finished\n");
  process.exit(1);
}

/**
 * The process entry: runs, lets stdout drain, exits. A signal stops the run and then takes its
 * default effect; a closed stdout stops the run and ends quietly.
 */
export async function main(argv: readonly string[]): Promise<void> {
  let stop: (() => Promise<unknown>) | undefined;
  let halting = false;
  /** Stops the run in flight, then ends; a runtime that does not answer gets 2 s. */
  const halt = (end: () => void): void => {
    if (halting) return;
    halting = true;
    const cap = setTimeout(end, 2000);
    void Promise.resolve(stop?.())
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(cap);
        end();
      });
  };
  // `once` has removed the handler when the signal is sent again, so the status is the signal's own.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.once(signal, () => halt(() => process.kill(process.pid, signal)));
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    halt(() => process.exit(0));
  });
  process.once("beforeExit", lost);
  const code = await runHeadless(argv, {
    stdin: process.stdin,
    stdout: writeStdout,
    stderr: writeStderr,
    opened: (value) => void (stop = value),
  });
  process.off("beforeExit", lost);
  if (halting) return;
  await new Promise<void>((done) => process.stdout.write("", () => done()));
  process.exit(code);
}
