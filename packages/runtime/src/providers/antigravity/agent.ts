import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord } from "../../../../protocol/src/value-guards.ts";
import { AcpConnection, type AcpLaunch, type AcpModel } from "../../acp/connection.ts";
import { RpcError } from "../../acp/rpc.ts";
import {
  disclose,
  install,
  launchOf,
  remove,
  status,
  type BinaryApproval,
  type BinaryDeps,
  type BinaryDisclosure,
  type BinaryStatus,
} from "./binary.ts";

/** The most agent processes kept running for open sessions; the longest idle one ends first. */
const MAX_LIVE = 4;
/** The agent's own sign-in method, the only one SyPi relays. */
export const SIGN_IN_METHOD = "oauth-personal";
/** `session/new` answers this when the agent needs a sign-in first. */
const AUTH_REQUIRED = -32000;

/** What an agent account selects: its SyPi account and the model of its plan. The key is an unused placeholder. */
export interface AgentSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly model: string;
}

/** Something the agent or its install went wrong with, in words that are safe to show the person. */
export class AgentUserError extends Error {
  constructor(message: string) {
    super(message.replace(/\s+/gu, " ").slice(0, 300));
    this.name = "AgentUserError";
  }
}

/** The agent wants its Google sign-in done again. */
export class SignInRequiredError extends AgentUserError {
  constructor() {
    super("Antigravity asked you to sign in again; use Sign in to Google Antigravity");
    this.name = "SignInRequiredError";
  }
}

/** A running agent session a turn can prompt. */
export interface AgentSession {
  readonly connection: AcpConnection;
  readonly sessionId: string;
  /** The program the agent runs as: what an approval names. */
  readonly executable: string;
}

/** What a turn needs of an agent account: a session on the account's agent, started on demand. */
export interface AgentAccess {
  /** What cards of the agent's own actions say ran them. */
  readonly label: string;
  session(input: {
    readonly key: string;
    readonly cwd: string;
    readonly model: string;
    readonly signal: AbortSignal;
  }): Promise<AgentSession>;
  /** Drops the agent process of a session that ended or failed. */
  release(key: string): void;
}

function sypiVersion(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const depth of [4, 5]) {
    const path = join(resolve(here, ...Array.from({ length: depth }, () => "..")), "package.json");
    if (!existsSync(path)) continue;
    try {
      const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (
        isRecord(manifest) &&
        manifest["name"] === "sypi" &&
        typeof manifest["version"] === "string"
      )
        return manifest["version"];
    } catch {
      // A damaged manifest only costs the version number.
    }
  }
  return "unknown";
}

interface Live {
  readonly connection: AcpConnection;
  readonly executable: string;
  readonly sessionId: string;
  readonly model: string;
  readonly cwd: string;
}

/** Owns one agent install: its lifecycle, its sign-in, and the processes running sessions. */
export class AgentRuntime implements AgentAccess {
  readonly directory: string;
  readonly label: string;
  readonly #deps: BinaryDeps;
  readonly #env: NodeJS.ProcessEnv;
  readonly #live = new Map<string, Live>();
  readonly #version = sypiVersion();

  constructor(
    directory: string,
    label: string,
    deps: BinaryDeps,
    env: NodeJS.ProcessEnv = process.env,
  ) {
    this.directory = directory;
    this.label = label;
    this.#deps = deps;
    this.#env = env;
  }

  status(): Promise<BinaryStatus> {
    return status(this.directory);
  }

  disclose(): Promise<BinaryDisclosure> {
    return disclose(this.directory, this.#deps);
  }

  install(approval: BinaryApproval | undefined): Promise<BinaryStatus> {
    return install(this.directory, approval, this.#deps);
  }

  async remove(): Promise<void> {
    this.closeAll();
    await remove(this.directory);
  }

  /** Ends every agent process; running sessions lose the agent's own memory of them. */
  closeAll(): void {
    for (const live of this.#live.values()) live.connection.close();
    this.#live.clear();
  }

  /** Starts the installed agent as a process of its own; the person's environment minus SyPi's own. */
  async open(
    cwd: string,
    signal?: AbortSignal,
  ): Promise<{ connection: AcpConnection; executable: string }> {
    const { command, args } = await launchOf(this.directory);
    const env = Object.fromEntries(
      Object.entries(this.#env).filter(([name]) => !name.startsWith("SYPI_")),
    );
    const launch: AcpLaunch = { command, args, cwd, env };
    const connection = await AcpConnection.open(
      launch,
      { name: "sypi", title: "SyPi", version: this.#version },
      signal,
    );
    return { connection, executable: command };
  }

  /** The agent's own sign-in, started and relayed: SyPi receives only that it finished. */
  async signIn(connection: AcpConnection, signal?: AbortSignal): Promise<void> {
    const methods = connection.authMethods;
    if (methods.length === 0) return;
    const method = methods.find((candidate) => candidate.id === SIGN_IN_METHOD);
    if (!method)
      throw new Error(
        `the agent offers no ${SIGN_IN_METHOD} sign-in (it offers: ${methods.map((item) => item.id).join(", ")})`,
      );
    await connection.authenticate(method.id, signal);
  }

  /** Opens a session on a fresh agent to read what it offers; used right after signing in and for the picker. */
  async models(
    cwd: string,
    signal?: AbortSignal,
  ): Promise<{ models: readonly AcpModel[]; current: string | undefined }> {
    const { connection } = await this.open(cwd, signal);
    try {
      const opened = await connection.newSession(cwd, signal);
      return { models: opened.models, current: opened.currentModelId };
    } catch (error) {
      if (error instanceof RpcError && error.code === AUTH_REQUIRED)
        throw new SignInRequiredError();
      throw error;
    } finally {
      connection.close();
    }
  }

  /** The agent session of one SyPi session, started on first use and kept for the next message. */
  async session(input: {
    readonly key: string;
    readonly cwd: string;
    readonly model: string;
    readonly signal: AbortSignal;
  }): Promise<AgentSession> {
    const known = this.#live.get(input.key);
    if (known?.connection.alive && known.cwd === input.cwd) {
      this.#live.delete(input.key);
      this.#live.set(input.key, known);
      if (known.model !== input.model) {
        await known.connection.setModel(known.sessionId, input.model, input.signal);
        this.#live.set(input.key, { ...known, model: input.model });
      }
      return {
        connection: known.connection,
        sessionId: known.sessionId,
        executable: known.executable,
      };
    }
    known?.connection.close();
    this.#live.delete(input.key);
    const { connection, executable } = await this.open(input.cwd, input.signal);
    try {
      let opened;
      try {
        opened = await connection.newSession(input.cwd, input.signal);
      } catch (error) {
        if (!(error instanceof RpcError) || error.code !== AUTH_REQUIRED) throw error;
        throw new SignInRequiredError();
      }
      if (opened.currentModelId !== input.model)
        await connection.setModel(opened.sessionId, input.model, input.signal);
      this.#live.set(input.key, {
        connection,
        executable,
        sessionId: opened.sessionId,
        model: input.model,
        cwd: input.cwd,
      });
      for (const [key, live] of this.#live) {
        if (this.#live.size <= MAX_LIVE) break;
        // A connection mid-turn is never evicted; the cap yields until it is idle.
        if (live.connection.busy) continue;
        live.connection.close();
        this.#live.delete(key);
      }
      return { connection, sessionId: opened.sessionId, executable };
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  /** Drops the agent process of a session that ended or whose account changed. */
  release(key: string): void {
    this.#live.get(key)?.connection.close();
    this.#live.delete(key);
  }
}
