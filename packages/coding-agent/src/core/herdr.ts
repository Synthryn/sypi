import { once } from "node:events";
import { createConnection } from "node:net";
import type { UserAttentionState } from "./user-attention.ts";

const AGENT = "sypi";
const SOURCE = "sypi:core";

export type HerdrAgentState = "working" | "blocked" | "idle";

type HerdrSessionReference = {
  readonly sessionId: string;
  readonly sessionPath?: string;
};

type HerdrStateParams = {
  readonly pane_id: string;
  readonly source: typeof SOURCE;
  readonly agent: typeof AGENT;
  readonly state: HerdrAgentState;
  readonly seq: number;
  readonly message?: string;
  readonly agent_session_id?: string;
  readonly agent_session_path?: string;
};

type HerdrSessionParams = {
  readonly pane_id: string;
  readonly source: typeof SOURCE;
  readonly agent: typeof AGENT;
  readonly seq: number;
  readonly agent_session_id?: string;
  readonly agent_session_path?: string;
  readonly session_start_source?: string;
};

type HerdrReleaseParams = {
  readonly pane_id: string;
  readonly source: typeof SOURCE;
  readonly agent: typeof AGENT;
  readonly seq: number;
};

export type HerdrRequest =
  | { readonly id: string; readonly method: "pane.report_agent"; readonly params: HerdrStateParams }
  | {
      readonly id: string;
      readonly method: "pane.report_agent_session";
      readonly params: HerdrSessionParams;
    }
  | {
      readonly id: string;
      readonly method: "pane.release_agent";
      readonly params: HerdrReleaseParams;
    };

export type HerdrRequestSender = (request: HerdrRequest) => Promise<void>;

export interface HerdrAgentReporterOptions {
  readonly environment?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly now?: () => number;
  readonly sendRequest?: HerdrRequestSender;
}

type HerdrConnection = {
  readonly paneId: string;
  readonly sendRequest: HerdrRequestSender;
};

type QueuedState = {
  readonly state: HerdrAgentState;
  readonly message?: string;
};

export function resolveHerdrSocketEndpoint(socketPath: string, platform: NodeJS.Platform): string {
  if (platform !== "win32" || socketPath.startsWith("\\\\.\\pipe\\")) {
    return socketPath;
  }
  return `\\\\.\\pipe\\${socketPath}`;
}

function sendRequestAttempt(
  endpoint: string,
  request: HerdrRequest,
  timeoutMs: number,
): Promise<boolean> {
  const socket = createConnection(endpoint);
  const abortController = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
    timer.unref();
  });
  socket.once("connect", () => socket.write(`${JSON.stringify(request)}\n`));

  return Promise.race([
    once(socket, "data", { signal: abortController.signal }).then(
      () => true,
      () => false,
    ),
    once(socket, "end", { signal: abortController.signal }).then(
      () => false,
      () => false,
    ),
    timeout,
  ]).finally(() => {
    abortController.abort();
    if (timer) clearTimeout(timer);
    socket.destroy();
  });
}

function createSocketSender(endpoint: string): HerdrRequestSender {
  return async (request): Promise<void> => {
    if (await sendRequestAttempt(endpoint, request, 500)) return;
    await sendRequestAttempt(endpoint, request, 1500);
  };
}

function resolveConnection(options: HerdrAgentReporterOptions): HerdrConnection | undefined {
  const environment = options.environment ?? process.env;
  const socketPath = environment["HERDR_SOCKET_PATH"];
  const paneId = environment["HERDR_PANE_ID"];
  if (environment["HERDR_ENV"] !== "1" || !socketPath || !paneId) {
    return undefined;
  }

  return {
    paneId,
    sendRequest:
      options.sendRequest ??
      createSocketSender(
        resolveHerdrSocketEndpoint(socketPath, options.platform ?? process.platform),
      ),
  };
}

/** Reports SyPi's core lifecycle when the process is running in a Herdr pane. */
export class HerdrAgentReporter {
  private readonly connection: HerdrConnection | undefined;
  private readonly pendingRequests: HerdrRequest[] = [];
  private sequence: number;
  private drainPromise: Promise<void> | undefined;
  private session: HerdrSessionReference | undefined;
  private attention: UserAttentionState = { active: false };
  private agentActive = false;
  private started = false;
  private disposed = false;
  private lastState: QueuedState | undefined;

  constructor(options: HerdrAgentReporterOptions = {}) {
    this.connection = resolveConnection(options);
    this.sequence = Math.floor((options.now ?? Date.now)() * 1000);
  }

  get enabled(): boolean {
    return this.connection !== undefined;
  }

  bindSession(session: HerdrSessionReference, agentActive: boolean, startSource?: string): void {
    if (!this.connection || this.disposed) return;
    this.started = true;
    this.session = session;
    this.agentActive = agentActive;
    this.enqueue(this.sessionRequest(session, this.connection.paneId, startSource));
    this.publishState(true);
  }

  setAgentActive(active: boolean): void {
    if (this.disposed) return;
    this.agentActive = active;
    this.publishState();
  }

  setAttention(attention: UserAttentionState): void {
    if (this.disposed) return;
    this.attention = attention;
    this.publishState();
  }

  async dispose(): Promise<void> {
    if (!this.connection || this.disposed) {
      if (this.drainPromise) await this.drainPromise;
      return;
    }
    this.disposed = true;
    if (!this.started) return;

    this.pendingRequests.length = 0;
    this.enqueueRelease();
    if (this.drainPromise) await this.drainPromise;
  }

  async flush(): Promise<void> {
    if (this.drainPromise) await this.drainPromise;
  }

  private nextSequence(): number {
    this.sequence += 1;
    return this.sequence;
  }

  private requestId(sequence: number): string {
    return `${SOURCE}:${sequence}`;
  }

  private sessionFields(session: HerdrSessionReference): {
    readonly agent_session_id?: string;
    readonly agent_session_path?: string;
  } {
    if (session.sessionPath) {
      return { agent_session_path: session.sessionPath };
    }
    return { agent_session_id: session.sessionId };
  }

  private sessionRequest(
    session: HerdrSessionReference,
    paneId: string,
    startSource?: string,
  ): HerdrRequest {
    const sequence = this.nextSequence();
    return {
      id: this.requestId(sequence),
      method: "pane.report_agent_session",
      params: {
        pane_id: paneId,
        source: SOURCE,
        agent: AGENT,
        seq: sequence,
        ...this.sessionFields(session),
        ...(startSource === undefined ? {} : { session_start_source: startSource }),
      },
    };
  }

  private desiredState(): QueuedState {
    if (this.attention.active) {
      return {
        state: "blocked",
        ...(this.attention.message === undefined ? {} : { message: this.attention.message }),
      };
    }
    return { state: this.agentActive ? "working" : "idle" };
  }

  private publishState(force = false): void {
    if (!this.connection || !this.started || this.disposed || !this.session) return;
    const desired = this.desiredState();
    if (
      !force &&
      desired.state === this.lastState?.state &&
      desired.message === this.lastState.message
    ) {
      return;
    }
    this.lastState = desired;

    const sequence = this.nextSequence();
    this.enqueueState({
      id: this.requestId(sequence),
      method: "pane.report_agent",
      params: {
        pane_id: this.connection.paneId,
        source: SOURCE,
        agent: AGENT,
        state: desired.state,
        seq: sequence,
        ...this.sessionFields(this.session),
        ...(desired.message === undefined ? {} : { message: desired.message }),
      },
    });
  }

  private enqueueState(request: Extract<HerdrRequest, { method: "pane.report_agent" }>): void {
    const previous = this.pendingRequests.at(-1);
    if (previous?.method === "pane.report_agent") {
      this.pendingRequests[this.pendingRequests.length - 1] = request;
      return;
    }
    this.enqueue(request);
  }

  private enqueueRelease(): void {
    if (!this.connection) return;
    const sequence = this.nextSequence();
    this.enqueue({
      id: this.requestId(sequence),
      method: "pane.release_agent",
      params: {
        pane_id: this.connection.paneId,
        source: SOURCE,
        agent: AGENT,
        seq: sequence,
      },
    });
  }

  private enqueue(request: HerdrRequest): void {
    this.pendingRequests.push(request);
    if (!this.drainPromise) {
      this.drainPromise = this.drain();
    }
  }

  private async drain(): Promise<void> {
    try {
      while (this.pendingRequests.length > 0) {
        const request = this.pendingRequests.shift();
        if (request && this.connection) {
          await this.connection.sendRequest(request);
        }
      }
    } finally {
      this.drainPromise = undefined;
      if (this.pendingRequests.length > 0) {
        this.drainPromise = this.drain();
      }
    }
  }
}
