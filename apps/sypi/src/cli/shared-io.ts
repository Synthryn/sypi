import { resolve as resolvePath } from "node:path";
import { createInterface } from "node:readline";
import { sypiHome } from "../config/home.ts";
import { confirmFoldersTrusted } from "../config/trust.ts";
import { formatProblem, type Settings } from "../config/settings.ts";
import type { ExtensionsSource } from "../runtime/extensions.ts";
import type { ModelsSource } from "../runtime/models.ts";
import type { PackControl } from "../runtime/pack-control.ts";
import { openSettings as openRunSettings } from "./overrides.ts";
import { writeStdout, writeStderr } from "../terminal-text.ts";
import { UsageError } from "./usage.ts";
import { realPath } from "../../../../packages/protocol/src/real-path.ts";

export interface Where {
  readonly config?: string | undefined;
  readonly workspace?: string | undefined;
}

export const WHERE_FLAGS = ["--config-file", "--workspace"];

export const whereFrom = (values: ReadonlyMap<string, string>): Where => ({
  config: values.get("--config-file"),
  workspace: values.get("--workspace"),
});

export interface Io {
  out(text: string): void;
  err(text: string): void;
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** One answer to `question`; `secret` keeps the typed text off the screen. */
  ask(question: string, secret?: boolean): Promise<string>;
  /** Both stdin and stdout are a terminal: the only place a person can confirm something. */
  interactive: boolean;
  /** `models`, `packs` and `extensions` start the runtime when none runs; `close` releases it. */
  models(
    stateDirectory: string | undefined,
    where: Where,
  ): Promise<{ source: ModelsSource; close(): Promise<void> }>;
  packs?(
    stateDirectory: string | undefined,
    where: Where,
  ): Promise<{ control: PackControl | undefined; close(): Promise<void> }>;
  extensions?(
    stateDirectory: string | undefined,
    where: Where,
  ): Promise<{ source: ExtensionsSource; close(): Promise<void> }>;
}

let piped: AsyncIterator<string> | undefined;

function readHidden(): Promise<string> {
  return new Promise((resolve) => {
    const { stdin } = process;
    let text = "";
    stdin.setRawMode(true);
    stdin.resume();
    const done = (): void => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
    };
    const onData = (chunk: Buffer): void => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n") {
          done();
          resolve(text);
          return;
        }
        if (char === "\u0003") {
          done();
          process.exit(130);
        }
        if (char === "\u007f" || char === "\b") text = text.slice(0, -1);
        else text += char;
      }
    };
    stdin.on("data", onData);
  });
}

async function ask(question: string, secret = false): Promise<string> {
  writeStdout(question);
  if (process.stdin.isTTY) {
    if (secret) return readHidden();
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    return new Promise((resolve) =>
      rl.question("", (answer) => {
        rl.close();
        resolve(answer);
      }),
    );
  }
  piped ??= createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  const next = await piped.next();
  return next.done === true ? "" : next.value;
}

async function connectFor(stateDirectory: string | undefined, where: Where) {
  // Not static imports: a settings command never loads the runtime connection.
  const [{ connectRuntimeFor }, { createClientStore }] = await Promise.all([
    import("../runtime/open.ts"),
    import("../state/client-store.ts"),
  ]);
  const { configFrom } = await import("../config/schema.ts");
  const io = processIo();
  const settings = openSettings(io, where);
  const { runtime, extensions, projectConfig } = configFrom(settings, sypiHome(process.env));
  settings.close();
  const client = createClientStore();
  const workspace = realPath(resolvePath(io.cwd, where.workspace ?? "."));
  await confirmFoldersTrusted(projectConfig.requireTrust, sypiHome(process.env), [workspace], io);
  const session = await connectRuntimeFor(
    {
      stateDirectory,
      workspace,
      config: undefined,
      fixture: undefined,
      fixtureApproval: undefined,
      fixtureProvider: false,
      fixtureScenario: undefined,
    },
    workspace,
    client,
    runtime.toolHeartbeatMs,
    runtime.access,
    {
      policy: () => ({
        enableScope: extensions.enableScope,
        settleMode: extensions.settleMode,
        purgeOnRemove: extensions.purgeOnRemove,
      }),
    },
    () => "",
  );
  return {
    session,
    close: async () => {
      client.dispose();
      await session.close();
    },
  };
}

export function processIo(): Io {
  return {
    out: writeStdout,
    err: writeStderr,
    env: process.env,
    cwd: process.env["INIT_CWD"] ?? process.cwd(),
    ask,
    interactive: process.stdin.isTTY && process.stdout.isTTY,
    models: (stateDirectory, where) =>
      connectFor(stateDirectory, where).then(({ session, close }) => ({
        source: session.models,
        close,
      })),
    packs: (stateDirectory, where) =>
      connectFor(stateDirectory, where).then(({ session, close }) => ({
        control: session.control.library?.pack,
        close,
      })),
    extensions: (stateDirectory, where) =>
      connectFor(stateDirectory, where).then(({ session, close }) => ({
        source: session.extensions,
        close,
      })),
  };
}

/** Settings as the app reads them. Close them when done. */
export function openSettings(io: Pick<Io, "env" | "cwd">, where: Where = {}): Settings {
  return openRunSettings(
    {
      config: where.config === undefined ? undefined : resolvePath(io.cwd, where.config),
      overrides: [],
    },
    {
      home: sypiHome(io.env),
      workspace: realPath(resolvePath(io.cwd, where.workspace ?? ".")),
    },
    () => undefined,
  );
}

/**
 * A settings file that cannot be read may be the one that sandboxes the run: a person is asked
 * before going on without it, and a run with nobody to ask stops.
 */
export async function confirmSettingsReadable(
  settings: Pick<Settings, "problems">,
  io: Pick<Io, "ask" | "interactive"> = processIo(),
): Promise<void> {
  const broken = settings.problems.filter((problem) => problem.unreadable === true);
  if (broken.length === 0) return;
  const what = broken.map(formatProblem).join("\n");
  if (io.interactive) {
    const answer = await io.ask(
      `${what}\nNone of this file's settings are in force, including its sandbox and offline settings. Start anyway? [y/N] `,
    );
    if (/^y(es)?$/iu.test(answer.trim())) return;
  }
  throw new UsageError(`${what}\nfix the settings file; nothing was sent`, false);
}

/** `--flag value`, `--flag=value` and `--switch` out of `args`; what is left are the positional words (all of them after a `--`). */
export function splitFlags(
  args: readonly string[],
  valued: readonly string[],
  switches: readonly string[],
): { positional: string[]; values: Map<string, string>; on: Set<string> } | string {
  const positional: string[] = [];
  const values = new Map<string, string>();
  const on = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    const equals = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const name = equals > 0 ? arg.slice(0, equals) : arg;
    if (valued.includes(name)) {
      const value = equals > 0 ? arg.slice(equals + 1) : args[++i];
      if (value === undefined || value === "") return `${name} needs a value`;
      values.set(name, value);
    } else if (switches.includes(name)) {
      if (equals > 0) return `${name} takes no value`;
      on.add(name);
    } else if (arg.startsWith("--")) return `unknown option ${name}`;
    else positional.push(arg);
  }
  return { positional, values, on };
}
