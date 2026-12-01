import { randomUUID } from "node:crypto";
import type { AcpConnection } from "../../acp/connection.ts";
import type { AgentRuntime } from "./agent.ts";

/** Where the agent's own docs describe its sign-in, shown when the agent names no address itself. */
const DOCS_URL = "https://antigravity.google/docs/install";
/** How long the sign-in waits for the agent to name the address it opened. */
const ADDRESS_WAIT_MS = 2_000;
const POLL_MS = 100;

/** The SyPi account a sign-in is for; it is created only once the agent says it is signed in. */
export interface SignInAccount {
  readonly provider: string;
  readonly accountId: string;
  readonly model: string;
  readonly optionsJson: string;
}

interface Waiting {
  readonly account: SignInAccount;
  readonly connectionId: string;
  readonly connection: AcpConnection;
  readonly controller: AbortController;
  readonly done: Promise<void>;
  readonly cwd: string;
}

/** Whether a sign-in is waiting on the person; the agent itself holds the Google credentials it obtains. */
export class AgentSignIns {
  readonly #agent: AgentRuntime;
  readonly #cwd: string;
  readonly #waiting = new Map<string, Waiting>();

  constructor(agent: AgentRuntime, cwd: string) {
    this.#agent = agent;
    this.#cwd = cwd;
  }

  /**
   * Starts the agent and its own sign-in. The agent opens the browser itself; the address is shown
   * too when the agent writes it, so the person can open it by hand.
   */
  async begin(
    connectionId: string,
    account: SignInAccount,
  ): Promise<{ loginId: string; url: string }> {
    const controller = new AbortController();
    const { connection } = await this.#agent.open(this.#cwd, controller.signal);
    const done = this.#agent.signIn(connection, controller.signal);
    done.catch(() => undefined);
    const loginId = randomUUID();
    this.#waiting.set(loginId, {
      account,
      connectionId,
      connection,
      controller,
      done,
      cwd: this.#cwd,
    });
    let url = DOCS_URL;
    const state = { over: false };
    const ended = () => void (state.over = true);
    void done.then(ended, ended);
    for (let waited = 0; waited < ADDRESS_WAIT_MS && !state.over; waited += POLL_MS) {
      const found = /https:\/\/[^\s"'<>]+/u.exec(connection.diagnostics)?.[0];
      if (found !== undefined) {
        url = found;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    return { loginId, url };
  }

  /** Resolves once the agent finished signing in; the model it offers first becomes the account's. */
  async finish(
    connectionId: string,
    loginId: string,
    save: (account: SignInAccount, model: string) => void,
  ): Promise<void> {
    const waiting = this.#waiting.get(loginId);
    if (!waiting || waiting.connectionId !== connectionId) throw new Error("Unknown login");
    try {
      await waiting.done;
      const opened = await waiting.connection.newSession(waiting.cwd, waiting.controller.signal);
      const model = opened.currentModelId ?? opened.models[0]?.id;
      if (model === undefined) throw new Error("the agent offers no model on this plan");
      save(waiting.account, model);
    } finally {
      this.#waiting.delete(loginId);
      waiting.connection.close();
    }
  }

  cancel(connectionId: string, loginId: string): void {
    const waiting = this.#waiting.get(loginId);
    if (!waiting || waiting.connectionId !== connectionId) return;
    this.#waiting.delete(loginId);
    waiting.controller.abort();
    waiting.connection.close();
  }

  /** Ends every sign-in still waiting, and the agent processes they started. */
  closeAll(): void {
    for (const waiting of this.#waiting.values()) {
      waiting.controller.abort();
      waiting.connection.close();
    }
    this.#waiting.clear();
  }

  owns(loginId: string): boolean {
    return this.#waiting.has(loginId);
  }
}
