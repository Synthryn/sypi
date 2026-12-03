import { realpathSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { createInterface } from "node:readline";
import { sypiHome } from "../config/home.ts";
import type { Settings } from "../config/settings.ts";
import type { ModelsSource } from "../runtime/models.ts";
import { openSettings as openRunSettings } from "./overrides.ts";

/** The command-line options that say which settings and workspace a subcommand reads. */
export interface Where {
  readonly config?: string | undefined;
  readonly workspace?: string | undefined;
}

export const WHERE_FLAGS = ["--config", "--workspace"];

export const whereFrom = (values: ReadonlyMap<string, string>): Where => ({
  config: values.get("--config"),
  workspace: values.get("--workspace"),
});

/** What a subcommand talks to; the process provides it, tests pass their own. */
export interface Io {
  out(text: string): void;
  err(text: string): void;
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** One answer to `question`; `secret` keeps the typed text off the screen. */
  ask(question: string, secret?: boolean): Promise<string>;
  /** The runtime's sign-in source (starting the runtime when none runs) and the way to release it. */
  /** Both stdin and stdout are a terminal: the only place a person can confirm something. */
  interactive: boolean;
  models(
    stateDirectory: string | undefined,
    where: Where,
  ): Promise<{ source: ModelsSource; close(): Promise<void> }>;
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
  process.stdout.write(question);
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

export function processIo(): Io {
  return {
    out: (text) => void process.stdout.write(text),
    err: (text) => void process.stderr.write(text),
    env: process.env,
    cwd: process.env["INIT_CWD"] ?? process.cwd(),
    ask,
    interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
    async models(stateDirectory, where) {
      // Not static imports: a settings command never loads the runtime connection.
      const [{ connectRuntimeFor }, { createClientStore }] = await Promise.all([
        import("../runtime/open.ts"),
        import("../state/client-store.ts"),
      ]);
      const { configFrom } = await import("../config/schema.ts");
      const home = sypiHome(process.env);
      const settings = openSettings(this, where);
      const { runtime, extensions } = configFrom(settings, home);
      settings.close();
      const client = createClientStore();
      const workspace = realpathSync(resolvePath(this.cwd, where.workspace ?? "."));
      const session = await connectRuntimeFor(
        {
          stateDirectory,
          workspace,
          config: undefined,
          theme: undefined,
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
        source: session.models,
        close: async () => {
          client.dispose();
          await session.close();
        },
      };
    },
  };
}

/** The settings as the app reads them (same loader, `--config` and `--workspace` included). Close it when done. */
export function openSettings(io: Pick<Io, "env" | "cwd">, where: Where = {}): Settings {
  return openRunSettings(
    {
      config: where.config === undefined ? undefined : resolvePath(io.cwd, where.config),
      overrides: [],
      theme: undefined,
    },
    {
      home: sypiHome(io.env),
      workspace: realpathSync(resolvePath(io.cwd, where.workspace ?? ".")),
    },
    () => undefined,
  );
}

/** `--flag value` and `--switch` out of `args`; what is left are the positional words. */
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
    if (valued.includes(arg)) {
      const value = args[++i];
      if (value === undefined) return `${arg} needs a value`;
      values.set(arg, value);
    } else if (switches.includes(arg)) on.add(arg);
    else if (arg.startsWith("--")) return `unknown option ${arg}`;
    else positional.push(arg);
  }
  return { positional, values, on };
}
