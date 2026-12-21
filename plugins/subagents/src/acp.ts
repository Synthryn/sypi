import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/**
 * The ACP delegate backend: runs one Agent Client Protocol agent (Codex or Claude Code through its
 * ACP adapter) as a child process for one task. Opt-in through the `acpCommand` setting.
 * The agent gets no file or terminal access through this client and every permission request
 * is cancelled, so it works only with what its own sandbox allows.
 */
export interface AcpResult {
  readonly text: string;
  readonly stopReason: string;
}

const MAX_TEXT = 64 * 1024;

/** Splits a command line on spaces, honouring double quotes; no shell is involved. */
export function splitCommand(line: string): string[] {
  return [...line.matchAll(/"([^"]*)"|(\S+)/gu)].map((part) => part[1] ?? part[2] ?? "");
}

export async function runAcp(
  commandLine: string,
  cwd: string,
  prompt: string,
  options: { timeoutMs: number; cancelled: () => boolean },
): Promise<AcpResult> {
  const [command, ...args] = splitCommand(commandLine);
  if (command === undefined || command === "") throw new Error("acpCommand is empty.");
  const child = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "ignore"] });
  let text = "";
  let nextId = 1;
  const pending = new Map<number, { ok(value: unknown): void; fail(error: Error): void }>();
  const send = (message: Record<string, unknown>) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const call = (method: string, params: unknown) => {
    const { promise, resolve, reject } = Promise.withResolvers<Record<string, unknown>>();
    const id = nextId++;
    pending.set(id, {
      ok: (value) => resolve((value ?? {}) as Record<string, unknown>),
      fail: reject,
    });
    send({ id, method, params });
    return promise;
  };
  const exit = Promise.withResolvers<never>();
  exit.promise.catch(() => {});
  child.once("error", (error) => exit.reject(error));
  child.once("exit", (code) =>
    exit.reject(new Error(`The ACP agent exited (${code ?? "signal"}).`)),
  );
  child.stdin.on("error", () => {});
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const id = message["id"];
    const method = message["method"];
    if (typeof method !== "string") {
      const waiter = typeof id === "number" ? pending.get(id) : undefined;
      if (typeof id === "number") pending.delete(id);
      const error = message["error"] as { message?: string } | undefined;
      if (error !== undefined) waiter?.fail(new Error(error.message ?? "ACP error"));
      else waiter?.ok(message["result"]);
      return;
    }
    if (method === "session/update") {
      const update = (message["params"] as { update?: Record<string, unknown> } | undefined)
        ?.update;
      const content = update?.["content"] as { type?: unknown; text?: unknown } | undefined;
      if (
        update?.["sessionUpdate"] === "agent_message_chunk" &&
        content?.type === "text" &&
        typeof content.text === "string" &&
        text.length < MAX_TEXT
      )
        text += content.text;
      return;
    }
    if (id === undefined) return;
    // Permission requests are cancelled; any other agent-to-client call (files, terminals) is unsupported.
    if (method === "session/request_permission")
      send({ id, result: { outcome: { outcome: "cancelled" } } });
    else send({ id, error: { code: -32601, message: "Not supported by this client" } });
  });
  const timer = setTimeout(() => child.kill(), options.timeoutMs);
  const watch = setInterval(() => {
    if (options.cancelled()) child.kill();
  }, 500);
  const run = async (): Promise<AcpResult> => {
    await call("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const session = await call("session/new", { cwd, mcpServers: [] });
    const sessionId = session["sessionId"];
    if (typeof sessionId !== "string") throw new Error("The ACP agent opened no session.");
    const done = await call("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: prompt }],
    });
    return {
      text: text.slice(0, MAX_TEXT),
      stopReason: typeof done["stopReason"] === "string" ? done["stopReason"] : "unknown",
    };
  };
  try {
    return await Promise.race([run(), exit.promise]);
  } finally {
    clearTimeout(timer);
    clearInterval(watch);
    child.kill();
  }
}
