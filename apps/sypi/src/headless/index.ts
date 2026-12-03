import { existsSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { SETTINGS, profilesActive } from "../config/definitions.ts";
import { sypiHome } from "../config/home.ts";
import { configFrom } from "../config/schema.ts";
import { Settings } from "../config/settings.ts";
import { beginEarlyLaunch } from "../runtime/attach.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import { connectRuntimeFor, stateDirectoryFor } from "../runtime/open.ts";
import { runtimeArguments, type Arguments } from "../runtime/launch-args.ts";
import { createClientStore, type ClientStore } from "../state/client-store.ts";
import { HEADLESS_USAGE, parseHeadless, type HeadlessOptions } from "./args.ts";
import { runNdjson } from "./ndjson.ts";
import { runPrint } from "./print.ts";

/** What the process offers a headless run; tests pass their own. */
export interface HeadlessIo {
  readonly stdin: NodeJS.ReadableStream & { readonly isTTY?: boolean };
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

/** The real path of the directory a headless run works in. */
export function resolveWorkspace(args: Arguments, env: NodeJS.ProcessEnv): string {
  const workspace = realpathSync(args.workspace ?? env["INIT_CWD"] ?? process.cwd());
  if (!statSync(workspace).isDirectory()) throw new Error(`${workspace} is not a directory`);
  return workspace;
}

/** Opens the runtime the way the TUI does (an existing one is attached, else one starts). */
export async function openRuntime(
  options: Pick<HeadlessOptions, "runtime">,
  env: NodeJS.ProcessEnv,
  client: ClientStore,
): Promise<RuntimeSession> {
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
  });
  settings.useProfile(settings.get(profilesActive) || undefined);
  const { runtime, extensions } = configFrom(settings, home);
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
  return connectRuntimeFor(
    args,
    workspace,
    client,
    runtime.toolHeartbeatMs,
    runtime.access,
    { policy: () => ({ enableScope, settleMode, purgeOnRemove }) },
    () => "",
  );
}

/** Runs `sypi -p` or `sypi --mode ndjson` and returns the process exit code. */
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
  let prompt = options.prompt;
  if (options.mode === "print") {
    // A terminal has nothing piped; reading it would wait for the person to type.
    const piped = io.stdin.isTTY === true ? "" : await readAll(io.stdin);
    prompt = [prompt, piped].filter((part) => part.trim() !== "").join("\n\n");
    if (prompt === "") {
      io.stderr(`sypi: no prompt: pass one after -p or pipe it in\n${HEADLESS_USAGE}\n`);
      return 2;
    }
  }
  const client = createClientStore();
  let session: RuntimeSession | undefined;
  try {
    session = await open(options, env, client);
    return options.mode === "print"
      ? await runPrint(session, client, options, prompt, io)
      : await runNdjson(
          session,
          client,
          options,
          lines ?? createInterface({ input: io.stdin }),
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

/** The process entry: runs, lets stdout drain, exits. */
export async function main(argv: readonly string[]): Promise<void> {
  const code = await runHeadless(argv, {
    stdin: process.stdin,
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
  });
  await new Promise<void>((done) => process.stdout.write("", () => done()));
  process.exit(code);
}
