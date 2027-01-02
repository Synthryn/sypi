import type { Readable, Writable } from "node:stream";
import { openRuntime } from "../headless/index.ts";
import { resolveWorkspace, type Arguments } from "../runtime/launch-args.ts";
import {
  acpAskQuestions,
  acpMcpPassthrough,
  acpEditorFiles,
  acpEditorWrites,
  acpEnabled,
  acpThoughts,
} from "../config/domains/acp.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import type { HostToolsGate } from "../headless/host-tools.ts";
import { createClientStore, type ClientStore } from "../state/client-store.ts";
import { runAcp } from "../acp/server.ts";
import { openSettings, splitFlags, WHERE_FLAGS } from "./shared-io.ts";
import { version } from "../../../../packages/runtime/src/package-version.ts";
import { writeStderr } from "../terminal-text.ts";

const USAGE = `usage: sypi --acp [--model <model>] [--profile <name>]
Also: --config-file <file>, --workspace <dir>, --state-directory <dir>
`;

/** What the server talks to; the process provides it, tests pass their own. */
export interface AcpStreams {
  readonly stdin: Readable;
  readonly stdout: Writable;
  readonly stderr: (text: string) => void;
}

type Open = (
  options: Parameters<typeof openRuntime>[0],
  env: NodeJS.ProcessEnv,
  client: ClientStore,
) => Promise<RuntimeSession & HostToolsGate>;

/** `sypi --acp` without the process around it: returns the exit code once the editor closes stdin. */
export async function runAcpCommand(
  args: readonly string[],
  streams: AcpStreams,
  env: NodeJS.ProcessEnv = process.env,
  open: Open = openRuntime,
): Promise<number> {
  const parsed = splitFlags(
    args,
    ["--model", "--profile", "--state-directory", "--fixture-scenario", ...WHERE_FLAGS],
    ["--fixture-provider"],
  );
  if (typeof parsed === "string" || parsed.positional.length > 0) {
    streams.stderr(
      `sypi: ${typeof parsed === "string" ? parsed : "acp takes no arguments"}\n${USAGE}`,
    );
    return 2;
  }
  const { values, on } = parsed;
  const settings = openSettings(
    { env, cwd: env["INIT_CWD"] ?? process.cwd() },
    {
      config: values.get("--config-file"),
      workspace: values.get("--workspace"),
    },
  );
  const enabled = settings.get(acpEnabled);
  const editorFiles = settings.get(acpEditorFiles);
  const thoughts = settings.get(acpThoughts);
  const editorWrites = settings.get(acpEditorWrites);
  const askQuestions = settings.get(acpAskQuestions);
  const mcpPassthrough = settings.get(acpMcpPassthrough);
  settings.close();
  if (!enabled) {
    streams.stderr("sypi: the editor server is turned off (acp.enabled is false)\n");
    return 1;
  }
  const runtime = {
    stateDirectory: values.get("--state-directory"),
    workspace: values.get("--workspace"),
    config: values.get("--config-file"),
    fixture: undefined,
    fixtureApproval: undefined,
    fixtureProvider: on.has("--fixture-provider"),
    fixtureScenario: values.get("--fixture-scenario") as Arguments["fixtureScenario"],
  };
  const client = createClientStore();
  let session: (RuntimeSession & HostToolsGate) | undefined;
  try {
    session = await open({ runtime }, env, client);
    return await runAcp(
      session,
      client,
      {
        workspace: resolveWorkspace(runtime, env),
        model: values.get("--model"),
        profile: values.get("--profile"),
        thoughts,
        editorFiles,
        editorWrites,
        askQuestions,
        mcpPassthrough,
        version: version(),
      },
      streams.stdin,
      streams.stdout,
    );
  } catch (error) {
    streams.stderr(`sypi: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    client.dispose();
    await session?.close();
  }
}

/** The subcommand: runs on the process's own streams, lets stdout drain, then exits. */
export async function run(args: readonly string[]): Promise<number> {
  const code = await runAcpCommand(args, {
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: writeStderr,
  });
  await new Promise<void>((done) => process.stdout.write("", () => done()));
  process.exit(code);
}
