import { overrideWarnings, resolveOverrides } from "../cli/overrides.ts";
import { privateSessions } from "../features/private/session.ts";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { SETTINGS, profilesActive } from "../config/definitions.ts";
import { headlessHostTools } from "../config/domains/headless.ts";
import { sypiHome } from "../config/home.ts";
import { configFrom } from "../config/schema.ts";
import { confirmSettingsReadable } from "../cli/shared-io.ts";
import { existingDirectories } from "../features/session-commands/directory.ts";
import { confirmFoldersTrusted, type TrustPrompt } from "../config/trust.ts";
import { formatProblem, Settings } from "../config/settings.ts";
import { beginEarlyLaunch, runtimeAlive } from "../runtime/attach.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import { connectRuntimeFor, stateDirectoryFor } from "../runtime/open.ts";
import { runtimePolicy } from "../runtime/policy.ts";
import { requireApart, resolveWorkspace, runtimeArguments } from "../runtime/launch-args.ts";
import { createClientStore, type ClientStore } from "../state/client-store.ts";
import { runScreenReader, typedInput, type TypedInput } from "../features/screen-reader/index.ts";
import { parseHeadless, unknownAllowed, type HeadlessOptions } from "./args.ts";
import type { HostToolsGate } from "./host-tools.ts";
import { runNdjson } from "./ndjson.ts";
import { runPrint } from "./print.ts";
import { stopsWhatItSent } from "./stop-sent.ts";
import { quiesce } from "./watch.ts";
import { writeStdout, writeStderr } from "../terminal-text.ts";

/** What the process offers a headless run; tests pass their own. */
export interface HeadlessIo {
  readonly stdin: NodeJS.ReadableStream & { readonly isTTY?: boolean };
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Told how to stop the run, once there is one to stop. */
  readonly opened?: (stop: () => Promise<unknown>) => void;
  /** Told what a first interrupt stops while there is something short of the whole run to stop. */
  readonly interruptible?: (interrupt: (() => boolean) | undefined) => void;
}

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

/** Opens the runtime the way the TUI does (an existing one is attached, else one starts). */
export async function openRuntime(
  options: Pick<HeadlessOptions, "runtime"> &
    Partial<Pick<HeadlessOptions, "addDirs" | "launchDirectory">> & {
      /** Checked values of this run's `--set` and the like. */
      readonly settings?: ReadonlyMap<string, unknown>;
      /** Asks about an untrusted folder; without it the folder stops the run. */
      readonly trust?: TrustPrompt;
    },
  env: NodeJS.ProcessEnv,
  client: ClientStore,
): Promise<RuntimeSession & HostToolsGate> {
  const args = options.runtime;
  const workspace = resolveWorkspace(args, env);
  if (args.config !== undefined && !existsSync(args.config)) {
    throw new Error(`cannot read config ${args.config}: no such file`);
  }
  const home = sypiHome(env);
  const load = (overrides?: ReadonlyMap<string, unknown>): Settings => {
    const loaded = new Settings({
      registry: SETTINGS,
      home,
      workspace,
      ...(args.config === undefined ? {} : { globalFile: resolve(args.config) }),
      ...(overrides === undefined ? {} : { overrides }),
    });
    loaded.useProfile(loaded.get(profilesActive) || undefined);
    return loaded;
  };
  const settings = load(options.settings);
  // An unreadable file is named by the error that stops the run.
  for (const problem of settings.problems.filter((entry) => entry.unreadable !== true))
    writeStderr(`sypi: ${formatProblem(problem)}\n`);
  // Nobody can be asked here, so an unreadable file stops the run.
  await confirmSettingsReadable(settings, { interactive: false, ask: async () => "" });
  const config = configFrom(settings, home);
  const { runtime, extensions, handoff, privacy, projectConfig } = config;
  // An untrusted folder is asked about, or stops the run, before the runtime starts.
  const from = options.launchDirectory ?? workspace;
  await confirmFoldersTrusted(
    projectConfig.requireTrust,
    home,
    [workspace, ...existingDirectories(options.addDirs ?? [], from)],
    options.trust,
  );
  const hostToolsEnabled = settings.get(headlessHostTools);
  settings.close();
  const state = stateDirectoryFor(args);
  requireApart(state, workspace);
  // What a runtime reads only when it starts would be silently ignored by one that already runs.
  if (options.settings !== undefined && options.settings.size > 0 && runtimeAlive(state)) {
    const plain = load();
    const saved = configFrom(plain, home);
    plain.close();
    if (JSON.stringify(saved.runtime.access) !== JSON.stringify(runtime.access)) {
      throw new Error(
        "a runtime is already running, and these settings apply only when one starts; stop it, or give a new --state-directory",
      );
    }
  }
  // The runtime starts while the rest loads; the arguments match the TUI's so both share one.
  if (!args.connectOnly)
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
    undefined,
    (text) => writeStderr(`sypi: ${text}\n`),
  );
  // The runtime only tunes requests (cache retention among them) by what it has been told.
  const told = await session.setPolicy(runtimePolicy(config));
  if (!told.ok) writeStderr(`sypi: warning: the runtime refused your settings: ${told.reason}\n`);
  const opened = Object.assign(session, { hostToolsEnabled, handoff });
  if (!privacy.private) return opened;
  // A private run erases the sessions it started; one it only continued is kept.
  const privates = privateSessions(() => true);
  const { control } = session;
  return Object.assign(opened, {
    control: privates.track(control, session),
    erasePrivate: () => privates.erase(control),
  });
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
  let overrides: ReadonlyMap<string, unknown>;
  try {
    options = parseHeadless(argv);
    overrides = resolveOverrides(SETTINGS, options.overrides);
  } catch (error) {
    io.stderr(`sypi: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  for (const warning of overrideWarnings(overrides)) io.stderr(warning);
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
  let erase: (() => Promise<void>) | undefined;
  // The iterator is made at once: a line read before it exists is lost.
  const callerLines = () => lines ?? createInterface({ input: io.stdin })[Symbol.asyncIterator]();
  let typed: TypedInput | undefined;
  try {
    let trust: TrustPrompt | undefined;
    if (options.mode === "linear") {
      const terminal = io.stdin.isTTY === true;
      const input = typedInput(callerLines()[Symbol.asyncIterator](), terminal, (line) =>
        io.stdout(`${line}\n`),
      );
      typed = input;
      // Only a person at a terminal can be asked; a piped line must not trust a folder.
      if (terminal) trust = { interactive: true, ask: async (q) => (await input.answer(q)) ?? "" };
    }
    session = await open(
      { ...options, settings: overrides, ...(trust === undefined ? {} : { trust }) },
      env,
      client,
    );
    const { control, stop } = stopsWhatItSent(session.control, client);
    session = Object.assign(session, { control });
    const { erasePrivate } = session;
    if (erasePrivate !== undefined) {
      let erased: Promise<void> | undefined;
      erase = () =>
        (erased ??= (async () => {
          const result = await erasePrivate();
          if (result?.kept === true) io.stderr(`sypi: ${result.message}\n`);
        })());
    }
    io.opened?.(async () => {
      await stop();
      // The runtime will not leave a session while its run is still ending.
      if (erase === undefined) return;
      await quiesce(client, { timeoutMs: 1500 });
      await erase();
    });
    if (options.mode === "print") return await runPrint(session, client, options, prompt, io);
    if (typed !== undefined)
      return await runScreenReader(session, client, options, typed, io, {
        stop,
        interruptible: (interrupt) => io.interruptible?.(interrupt),
      });
    return await runNdjson(session, client, options, callerLines(), io.stdout);
  } catch (error) {
    io.stderr(`sypi: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    await erase?.();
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
  let interrupt: (() => boolean) | undefined;
  // The handler is gone when the signal is sent again, so the status is the signal's own.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    const onSignal = () => {
      if (signal === "SIGINT" && !halting && interrupt?.() === true) return;
      process.off(signal, onSignal);
      halt(() => process.kill(process.pid, signal));
    };
    process.on(signal, onSignal);
  }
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
    interruptible: (value) => void (interrupt = value),
  });
  process.off("beforeExit", lost);
  if (halting) return;
  await new Promise<void>((done) => process.stdout.write("", () => done()));
  process.exit(code);
}
