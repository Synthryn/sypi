import { spawn, type ChildProcess } from "node:child_process";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import {
  chunkText,
  permissionOptionsOf,
  stopReasonOf,
  toolFrameOf,
  type AcpStopReason,
  type AcpToolFrame,
} from "./frames.ts";
import { INVALID_PARAMS, METHOD_NOT_FOUND, RpcError, RpcPeer } from "./rpc.ts";

const PROTOCOL_VERSION = 1;
/** How long a cancelled prompt may take to answer before the agent is stopped. */
const CANCEL_GRACE_MS = 5_000;
const STDERR_TAIL_BYTES = 4_096;

export interface AcpLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}

export interface AcpModel {
  readonly id: string;
  readonly name: string;
}

export interface AcpAuthMethod {
  readonly id: string;
  readonly name: string;
}

export interface AcpTerminalResult {
  readonly output: string;
  readonly truncated: boolean;
  readonly exitCode: number | null;
  readonly signal: string | null;
}

/** What the agent may ask of this client; every answer is SyPi's own decision, never the agent's. */
export interface AcpHost {
  /** A permission request for something the agent is about to do itself. */
  permission(frame: AcpToolFrame, signal: AbortSignal): Promise<boolean>;
  readText(input: { path: string; line?: number; limit?: number }): Promise<string>;
  writeText(input: { path: string; content: string }): Promise<void>;
  /** Runs a command to its end; the agent's terminal calls read the stored result. */
  runCommand(input: {
    command: string;
    args: readonly string[];
    cwd?: string;
    env?: Readonly<Record<string, string>>;
  }): Promise<AcpTerminalResult>;
}

export interface AcpTurnSink {
  text(chunk: string): void;
  thought(chunk: string): void;
  toolCall(frame: AcpToolFrame): void;
  toolUpdate(frame: AcpToolFrame): void;
}

interface ClientInfo {
  readonly name: string;
  readonly title: string;
  readonly version: string;
}

const modelOf = (value: unknown, key: "modelId" | "value"): AcpModel[] => {
  if (!isRecord(value) || typeof value[key] !== "string") return [];
  const name = typeof value["name"] === "string" ? value["name"] : value[key];
  return [{ id: value[key], name }];
};

/** The model selector among a session's config options, the newer form of `models`. */
function modelOption(configOptions: unknown) {
  const option = (Array.isArray(configOptions) ? configOptions : [])
    .filter((entry) => isRecord(entry))
    .find((entry) => entry["type"] === "select" && entry["category"] === "model");
  if (option === undefined || typeof option["id"] !== "string") return undefined;
  const listed: unknown[] = Array.isArray(option["options"]) ? option["options"] : [];
  return {
    configId: option["id"],
    // Values may come in named groups.
    models: listed
      .flatMap((entry) =>
        isRecord(entry) && Array.isArray(entry["options"]) ? entry["options"] : [entry],
      )
      .flatMap((entry) => modelOf(entry, "value")),
    currentModelId: typeof option["currentValue"] === "string" ? option["currentValue"] : undefined,
  };
}

/** A spawned agent speaking the Agent Client Protocol; one process serves one account's sessions. */
export class AcpConnection {
  readonly #child: ChildProcess;
  readonly #peer: RpcPeer;
  readonly #turns = new Map<string, { sink: AcpTurnSink; host: AcpHost; signal: AbortSignal }>();
  readonly #terminals = new Map<string, AcpTerminalResult>();
  /** Session id -> the config option that picks its model, when the agent offers one. */
  readonly #modelOptions = new Map<string, string>();
  #stderr = "";
  #exited: Error | undefined;
  authMethods: readonly AcpAuthMethod[] = [];

  private constructor(child: ChildProcess) {
    this.#child = child;
    child.stderr?.on("data", (chunk: Buffer) => {
      this.#stderr = (this.#stderr + chunk.toString("utf8")).slice(-STDERR_TAIL_BYTES);
    });
    if (!child.stdout || !child.stdin) throw new Error("the agent has no standard streams");
    this.#peer = new RpcPeer(child.stdout, child.stdin, {
      request: (method, params) => this.#handle(method, params),
      notification: (method, params) => this.#notified(method, params),
      closed: (error) => {
        this.#exited = error;
      },
    });
    child.on("exit", () => this.#peer.close(new Error("ACP agent exited")));
  }

  static async open(
    launch: AcpLaunch,
    client: ClientInfo,
    signal?: AbortSignal,
  ): Promise<AcpConnection> {
    const child = spawn(launch.command, [...launch.args], {
      cwd: launch.cwd,
      env: launch.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const failed = new Promise<never>((_, reject) => {
      child.once("error", (error) =>
        reject(new Error(`could not start the agent: ${error.message}`)),
      );
    });
    failed.catch(() => undefined);
    // The agent is not used until it actually spawned; a missing file surfaces as `error`.
    const spawned = new Promise<void>((resolve) => child.once("spawn", resolve));
    await Promise.race([spawned, failed]);
    const connection = new AcpConnection(child);
    try {
      const init = await Promise.race([
        connection.#peer.request<unknown>(
          "initialize",
          {
            protocolVersion: PROTOCOL_VERSION,
            clientCapabilities: {
              fs: { readTextFile: true, writeTextFile: true },
              terminal: true,
            },
            clientInfo: client,
          },
          signal,
        ),
        failed,
      ]);
      const methods =
        isRecord(init) && Array.isArray(init["authMethods"]) ? init["authMethods"] : [];
      connection.authMethods = methods.flatMap((method): AcpAuthMethod[] =>
        isRecord(method) && typeof method["id"] === "string"
          ? [
              {
                id: method["id"],
                name: typeof method["name"] === "string" ? method["name"] : method["id"],
              },
            ]
          : [],
      );
      return connection;
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  get alive(): boolean {
    return this.#exited === undefined && this.#child.exitCode === null;
  }

  get busy(): boolean {
    return this.#turns.size > 0;
  }

  get diagnostics(): string {
    return this.#stderr;
  }

  /** Runs the agent's own sign-in; it never hands its credentials to this client. */
  async authenticate(methodId: string, signal?: AbortSignal): Promise<void> {
    await this.#peer.request("authenticate", { methodId }, signal);
  }

  async newSession(
    cwd: string,
    signal?: AbortSignal,
  ): Promise<{
    sessionId: string;
    models: readonly AcpModel[];
    currentModelId: string | undefined;
  }> {
    const result = await this.#peer.request<unknown>(
      "session/new",
      { cwd, mcpServers: [] },
      signal,
    );
    if (!isRecord(result) || typeof result["sessionId"] !== "string")
      throw new Error("the agent did not open a session");
    const option = modelOption(result["configOptions"]);
    if (option !== undefined) {
      this.#modelOptions.set(result["sessionId"], option.configId);
      const { models, currentModelId } = option;
      return { sessionId: result["sessionId"], models, currentModelId };
    }
    const state = isRecord(result["models"]) ? result["models"] : {};
    const models = (
      Array.isArray(state["availableModels"]) ? state["availableModels"] : []
    ).flatMap((model) => modelOf(model, "modelId"));
    return {
      sessionId: result["sessionId"],
      models,
      currentModelId:
        typeof state["currentModelId"] === "string" ? state["currentModelId"] : undefined,
    };
  }

  async setModel(sessionId: string, modelId: string, signal?: AbortSignal): Promise<void> {
    const configId = this.#modelOptions.get(sessionId);
    if (configId === undefined)
      await this.#peer.request("session/set_model", { sessionId, modelId }, signal);
    else
      await this.#peer.request(
        "session/set_config_option",
        { sessionId, configId, value: modelId },
        signal,
      );
  }

  /** Sends one user message and streams the turn to `sink` until the agent stops. */
  async prompt(
    sessionId: string,
    text: string,
    sink: AcpTurnSink,
    host: AcpHost,
    signal: AbortSignal,
  ): Promise<AcpStopReason> {
    // A stop that came before the prompt could start has no abort event left to hear.
    if (signal.aborted) return "cancelled";
    this.#turns.set(sessionId, { sink, host, signal });
    let grace: NodeJS.Timeout | undefined;
    const stop = () => {
      this.#peer.notify("session/cancel", { sessionId });
      grace = setTimeout(() => this.close(), CANCEL_GRACE_MS);
      grace.unref();
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      const result = await this.#peer.request<unknown>("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text }],
      });
      return stopReasonOf(result) ?? "end_turn";
    } finally {
      signal.removeEventListener("abort", stop);
      clearTimeout(grace);
      this.#turns.delete(sessionId);
    }
  }

  close(): void {
    this.#peer.close(this.#exited ?? new Error("ACP connection closed"));
    this.#child.stdin?.end();
    if (this.#child.exitCode === null) this.#child.kill("SIGTERM");
  }

  #notified(method: string, params: unknown): void {
    if (method !== "session/update" || !isRecord(params) || !isRecord(params["update"])) return;
    const turn =
      typeof params["sessionId"] === "string" ? this.#turns.get(params["sessionId"]) : undefined;
    const update = params["update"];
    if (!turn) return;
    switch (update["sessionUpdate"]) {
      case "agent_message_chunk": {
        const chunk = chunkText(update);
        if (chunk !== undefined) turn.sink.text(chunk);
        return;
      }
      case "agent_thought_chunk": {
        const chunk = chunkText(update);
        if (chunk !== undefined) turn.sink.thought(chunk);
        return;
      }
      case "tool_call":
      case "tool_call_update": {
        const frame = toolFrameOf(update);
        if (frame === undefined) return;
        if (update["sessionUpdate"] === "tool_call") turn.sink.toolCall(frame);
        else turn.sink.toolUpdate(frame);
        return;
      }
      default:
    }
  }

  async #handle(method: string, params: unknown): Promise<unknown> {
    if (!isRecord(params) || typeof params["sessionId"] !== "string")
      throw new RpcError(INVALID_PARAMS, "invalid parameters");
    const turn = this.#turns.get(params["sessionId"]);
    // Only a running prompt may ask anything: an agent between turns has no authority.
    if (!turn) throw new RpcError(INVALID_PARAMS, "no prompt is running");
    switch (method) {
      case "session/request_permission": {
        const frame = toolFrameOf(params["toolCall"]);
        if (!frame) throw new RpcError(INVALID_PARAMS, "invalid tool call");
        const options = permissionOptionsOf(params["options"]);
        const allowed = await turn.host.permission(frame, turn.signal);
        const wanted = allowed ? ["allow_once"] : ["reject_once", "reject_always"];
        // Never pick a standing choice: a remembered decision is SyPi's to make, not the agent's.
        const option = wanted
          .map((kind) => options.find((candidate) => candidate.kind === kind))
          .find((candidate) => candidate !== undefined);
        return option === undefined || turn.signal.aborted
          ? { outcome: { outcome: "cancelled" } }
          : { outcome: { outcome: "selected", optionId: option.optionId } };
      }
      case "fs/read_text_file": {
        const path = params["path"];
        if (typeof path !== "string") throw new RpcError(INVALID_PARAMS, "invalid path");
        const line = typeof params["line"] === "number" ? params["line"] : undefined;
        const limit = typeof params["limit"] === "number" ? params["limit"] : undefined;
        return {
          content: await turn.host.readText({
            path,
            ...(line === undefined ? {} : { line }),
            ...(limit === undefined ? {} : { limit }),
          }),
        };
      }
      case "fs/write_text_file": {
        const { path, content } = params;
        if (typeof path !== "string" || typeof content !== "string")
          throw new RpcError(INVALID_PARAMS, "invalid write");
        await turn.host.writeText({ path, content });
        return null;
      }
      case "terminal/create": {
        const command = params["command"];
        if (typeof command !== "string") throw new RpcError(INVALID_PARAMS, "invalid command");
        const args = Array.isArray(params["args"])
          ? params["args"].filter((item): item is string => typeof item === "string")
          : [];
        const env = envOf(params["env"]);
        const result = await turn.host.runCommand({
          command,
          args,
          ...(typeof params["cwd"] === "string" ? { cwd: params["cwd"] } : {}),
          ...(env === undefined ? {} : { env }),
        });
        const terminalId = `terminal-${this.#terminals.size + 1}`;
        this.#terminals.set(terminalId, result);
        return { terminalId };
      }
      case "terminal/output": {
        const result = this.#terminal(params["terminalId"]);
        return {
          output: result.output,
          truncated: result.truncated,
          exitStatus: { exitCode: result.exitCode, signal: result.signal },
        };
      }
      case "terminal/wait_for_exit": {
        const result = this.#terminal(params["terminalId"]);
        return { exitCode: result.exitCode, signal: result.signal };
      }
      case "terminal/kill":
      case "terminal/release":
        this.#terminal(params["terminalId"]);
        return null;
      default:
        throw new RpcError(METHOD_NOT_FOUND, "method not supported");
    }
  }

  #terminal(id: unknown): AcpTerminalResult {
    const result = typeof id === "string" ? this.#terminals.get(id) : undefined;
    if (!result) throw new RpcError(INVALID_PARAMS, "unknown terminal");
    return result;
  }

  terminalOutput(id: string): string | undefined {
    return this.#terminals.get(id)?.output;
  }
}

function envOf(value: unknown): Record<string, string> | undefined {
  if (!Array.isArray(value)) return undefined;
  const env: Record<string, string> = {};
  for (const item of value)
    if (isRecord(item) && typeof item["name"] === "string" && typeof item["value"] === "string")
      env[item["name"]] = item["value"];
  return Object.keys(env).length === 0 ? undefined : env;
}
