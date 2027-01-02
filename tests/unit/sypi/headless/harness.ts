import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, expect } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { connectRuntime } from "../../../../apps/sypi/src/runtime/connect.ts";
import { defaultConfig } from "../../../../apps/sypi/src/config/schema.ts";
import { runHeadless, type HeadlessIo } from "../../../../apps/sypi/src/headless/index.ts";
import { eventually } from "../../../helpers/eventually.ts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

const chunk = (delta: Record<string, unknown>, finish: string | null): string =>
  `data: ${JSON.stringify({
    id: "c",
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "qwen-3.8-27b",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;

export const sse = (delta: Record<string, unknown>, finish: string): Response =>
  new Response(
    `${chunk({ role: "assistant", ...delta }, null)}${chunk({}, finish)}data: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );

export const asksToRun = (
  command: readonly string[] = [process.execPath, "-e", "console.log('ran')"],
  cwd = ".",
): Response =>
  sse(
    {
      tool_calls: [
        {
          index: 0,
          id: "call-1",
          type: "function",
          function: {
            name: "command",
            arguments: JSON.stringify({
              executable: command[0],
              argv: command.slice(1),
              cwd,
              why: "say it ran",
              intent: null,
            }),
          },
        },
      ],
    },
    "tool_calls",
  );

export const toolCall = (
  name: string,
  args: Record<string, unknown>,
  id = `call-${name}`,
): Response =>
  sse(
    {
      tool_calls: [
        {
          index: 0,
          id,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    },
    "tool_calls",
  );

/** A real runtime whose model runs one command when the prompt says "run", else answers "answer N". */
export async function start(
  options: {
    files?: boolean;
    /** The key the model account holds; the fixture model takes none by default. */
    apiKey?: string;
    /** Answers every model request in place of the fixture model; `signal` aborts when the run stops. */
    fetcher?: (body: string, signal?: AbortSignal | null) => Promise<Response>;
    /** The command "please run it" asks for, program first; its program is granted too. */
    command?: readonly string[];
    /** The `headless.hostTools` setting; off unless given. */
    hostTools?: boolean;
    /** The folder of an earlier runtime that has ended, to start another one on what it saved. */
    root?: string;
    /** Names the workspace to the runtime by a link to it. */
    linked?: boolean;
  } = {},
) {
  const root = options.root ?? mkdtempSync(join(realpathSync(tmpdir()), "sypi-headless-"));
  const stateDirectory = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700, recursive: true });
  mkdirSync(workspace, { recursive: true });
  const link = join(root, "link");
  if (options.linked === true) symlinkSync(workspace, link, "junction");
  const bodies: string[] = [];
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: options.linked === true ? link : workspace,
    ...(options.files === true
      ? {
          grants: [
            { id: "workspace", directory: ".", operations: ["read", "edit", "write"] as const },
          ],
        }
      : {}),
    commandPolicy: {
      grants: [
        { id: "fixture-node", executable: process.execPath, directory: "." },
        ...(options.command === undefined
          ? []
          : [{ id: "fixture-command", executable: options.command[0] ?? "", directory: "." }]),
      ],
    },
    provider: {
      kind: "chat-completions",
      service: "local",
      local: {
        endpoint: "http://127.0.0.1:1234/v1/chat/completions",
        capabilities: "functions",
        responseMode: "sse",
        ...(options.apiKey === undefined ? {} : { keyed: true }),
      },
      label: "Offline",
      credentialReference: "offline-credential",
      modelReference: "offline-model",
      selection: {
        accountId: "offline-account",
        apiKey: options.apiKey ?? "",
        model: "qwen-3.8-27b",
      },
      fetcher: (_input, init) => {
        const body = typeof init?.body === "string" ? init.body : "";
        bodies.push(body);
        if (options.fetcher !== undefined) return options.fetcher(body, init?.signal);
        if (body.includes("hang forever") && !body.includes("after the hang")) {
          // A model that never answers; it gives up when the run is stopped.
          return new Promise((_resolve, reject) =>
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            }),
          );
        }
        const resumed = body.includes('"role":"tool"');
        if (body.includes("please write it") && !resumed)
          return Promise.resolve(
            toolCall("write", {
              path: "made.txt",
              mode: "create",
              expectedRevision: "target-absent",
              content: "FROM THE AGENT",
            }),
          );
        if (body.includes("please ask me") && !resumed)
          return Promise.resolve(
            toolCall("ask", {
              question: "Which colour?",
              mode: body.includes("pick many") ? "multiple" : "single",
              options: [
                { label: "crimson", description: null },
                { label: "teal", description: null },
              ],
              recommended: null,
              timeoutSeconds: null,
              intent: null,
            }),
          );
        if (body.includes("please run it") && !resumed)
          return Promise.resolve(asksToRun(options.command));
        return Promise.resolve(
          sse({ content: resumed ? "All done." : `answer ${bodies.length}` }, "stop"),
        );
      },
    },
  });
  let dead = false;
  cleanup.push(async () => {
    if (!dead) {
      await app.stopActiveWork(); // a test that failed may have left a run
      await app.waitForActiveDispatches();
      await app.close();
    }
    rmSync(root, { recursive: true, force: true });
  });
  const open: Parameters<typeof runHeadless>[3] = async (_options, _env, client) =>
    Object.assign(
      await connectRuntime(
        { socketPath: app.socketPath, userCredentialPath: app.credentialPaths.user },
        workspace,
        client,
      ),
      { hostToolsEnabled: options.hostTools === true, handoff: defaultConfig(root).handoff },
    );
  const settled = () => app.waitForActiveDispatches();
  const die = () => {
    dead = true;
    return app.close();
  };
  return { root, bodies, open, workspace, stateDirectory, settled, die };
}

export function io(stdin?: string): HeadlessIo & { out: string; err: string } {
  const captured = {
    out: "",
    err: "",
    stdin: Object.assign(Readable.from(stdin === undefined ? [] : [stdin]), {
      isTTY: stdin === undefined,
    }),
    stdout: (text: string) => void (captured.out += text),
    stderr: (text: string) => void (captured.err += text),
  };
  return captured;
}

export const run = (
  runtime: Awaited<ReturnType<typeof start>>,
  argv: string[],
  streams: HeadlessIo = io(),
) => runHeadless(argv, streams, {}, runtime.open);

/** Lines the test feeds as the caller; `end` closes the input. */
export function caller() {
  const queue: string[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  let reachedEnd!: () => void;
  const readToEnd = new Promise<void>((resolve) => (reachedEnd = resolve));
  return {
    send(message: unknown): void {
      queue.push(`${JSON.stringify(message)}\n`);
      wake?.();
    },
    end(): void {
      ended = true;
      wake?.();
    },
    /** Resolves once the run has asked for a line after the last one and been told there is none. */
    readToEnd,
    lines: {
      async *[Symbol.asyncIterator](): AsyncGenerator<string> {
        for (;;) {
          const next = queue.shift();
          if (next !== undefined) yield next;
          else if (ended) return reachedEnd();
          else
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
        }
      },
    },
  };
}

/** One ndjson session: every event the runtime wrote, and the caller's input. */
export function ndjson(runtime: Awaited<ReturnType<typeof start>>, argv: string[] = []) {
  const input = caller();
  const events: Record<string, unknown>[] = [];
  const finished = runHeadless(
    ["--mode", "ndjson", ...argv],
    {
      ...io(),
      stdout: (text) => {
        for (const line of text.split("\n").filter(Boolean))
          events.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
    {},
    runtime.open,
    input.lines,
  );
  const next = (match: Record<string, unknown>) =>
    eventually(() => {
      const found = events.find((e) =>
        Object.entries(match).every(([key, value]) => e[key] === value),
      );
      expect(found).toBeDefined();
      return found as Record<string, unknown>;
    });
  return { input, events, finished, next };
}
