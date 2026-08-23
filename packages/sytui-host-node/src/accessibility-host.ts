import { types as nodeTypes } from "node:util";

import {
  ACCESSIBILITY_BRIDGE_REVISION,
  AccessibilityBridge,
  decodeAccessibilityBridgeMessage,
  type AccessibilityBridgeActionReceipt,
  type AccessibilityBridgeProjection,
  type AccessibilityBridgeSnapshotMessage,
  type AccessibilityProjectionInput,
} from "@sytui/core";
import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  redactedCauseMetadata,
  type AccessibilitySnapshot,
  type BridgeAction,
  type ContractCauseMetadata,
  type ContractResult,
} from "@sytui/spec";

export type AccessibilityNativeHostContractRevision = "0.2" | "0.3" | "0.4";

const ACCESSIBILITY_REVISION_02_ROLES = [
  "application",
  "button",
  "chart",
  "dialog",
  "document",
  "grid",
  "heading",
  "link",
  "list",
  "listitem",
  "log",
  "menu",
  "menuitem",
  "progressbar",
  "region",
  "status",
  "tab",
  "tablist",
  "tabpanel",
  "textbox",
  "tree",
  "treeitem",
] as const satisfies readonly AccessibilitySnapshot["nodes"][number]["role"][];

type AccessibilityNativeHostRevision02Role = (typeof ACCESSIBILITY_REVISION_02_ROLES)[number];
type AccessibilityNativeHostRevision03Role = AccessibilityNativeHostRevision02Role | "checkbox";

const ACCESSIBILITY_REVISION_02_ROLE_SET: ReadonlySet<string> = new Set<string>(
  ACCESSIBILITY_REVISION_02_ROLES,
);

type AccessibilityNativeHostRevision02Node = Omit<AccessibilitySnapshot["nodes"][number], "role"> &
  Readonly<{ readonly role: AccessibilityNativeHostRevision02Role }>;

type AccessibilityNativeHostRevision03Node = Omit<AccessibilitySnapshot["nodes"][number], "role"> &
  Readonly<{ readonly role: AccessibilityNativeHostRevision03Role }>;

type AccessibilityNativeHostRevision02Snapshot = Omit<AccessibilitySnapshot, "nodes" | "spec"> &
  Readonly<{
    readonly nodes: readonly AccessibilityNativeHostRevision02Node[];
    readonly spec: Readonly<{ readonly contractId: "accessibility"; readonly revision: "0.2" }>;
  }>;

type AccessibilityNativeHostRevision03Snapshot = Omit<AccessibilitySnapshot, "nodes" | "spec"> &
  Readonly<{
    readonly nodes: readonly AccessibilityNativeHostRevision03Node[];
    readonly spec: Readonly<{ readonly contractId: "accessibility"; readonly revision: "0.3" }>;
  }>;

export type AccessibilityNativeHostSnapshotMessage = Omit<
  AccessibilityBridgeSnapshotMessage,
  "snapshot"
> &
  Readonly<{
    readonly snapshot:
      | AccessibilityNativeHostRevision02Snapshot
      | AccessibilityNativeHostRevision03Snapshot
      | AccessibilitySnapshot;
  }>;

export interface AccessibilityNativeHostTransport {
  readonly bridgeRevision: string;
  /** Omit this field only when deliberately selecting legacy accessibility 0.2. */
  readonly accessibilityContractRevision?: AccessibilityNativeHostContractRevision;
  send(message: AccessibilityNativeHostSnapshotMessage): void | Promise<void>;
  close?(): void | Promise<void>;
}

export interface AccessibilityNativeHostOptions {
  readonly sessionGeneration: bigint;
  readonly transport: AccessibilityNativeHostTransport;
  readonly actionSink?: (action: BridgeAction) => void | Promise<void>;
}

export type AccessibilityNativeHostErrorCode =
  | "SYTUI_ACCESSIBILITY_HOST_CLOSED"
  | "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED"
  | "SYTUI_ACCESSIBILITY_HOST_LINE_LIMIT"
  | "SYTUI_ACCESSIBILITY_HOST_NEGOTIATION_REQUIRED"
  | "SYTUI_ACCESSIBILITY_HOST_PROTOCOL_MALFORMED"
  | "SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE"
  | "SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE";

interface AccessibilityNativeHostErrorSummary {
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
}

const ACCESSIBILITY_HOST_ERROR_SUMMARIES = Object.freeze({
  SYTUI_ACCESSIBILITY_HOST_CLOSED: Object.freeze({
    expected: "an open optional accessibility host",
    received: "optional accessibility host is closed",
    remedy: "create a fresh optional accessibility host",
  }),
  SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED: Object.freeze({
    expected: "the current bridge revision and a representable accessibility projection",
    received: "optional accessibility host revision or projection vocabulary is incompatible",
    remedy: `advertise bridge ${ACCESSIBILITY_BRIDGE_REVISION} and accessibility contract 0.4, or remove unsupported semantic roles`,
  }),
  SYTUI_ACCESSIBILITY_HOST_LINE_LIMIT: Object.freeze({
    expected: "a bounded UTF-8 accessibility protocol line",
    received: "optional accessibility host line exceeded its configured boundary",
    remedy: "split the message or increase the explicitly configured line limit",
  }),
  SYTUI_ACCESSIBILITY_HOST_NEGOTIATION_REQUIRED: Object.freeze({
    expected: "an accepted accessibility protocol revision",
    received: "optional accessibility host peer has not completed revision negotiation",
    remedy: "exchange the line protocol hello before sending accessibility actions",
  }),
  SYTUI_ACCESSIBILITY_HOST_PROTOCOL_MALFORMED: Object.freeze({
    expected: "a versioned accessibility protocol line",
    received: "optional accessibility host protocol line was malformed",
    remedy: "send one canonical JSON hello, action, or resync line",
  }),
  SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE: Object.freeze({
    expected: "a cooperating native host transport",
    received: "optional accessibility host transport failed",
    remedy: "repair the injected transport or leave the optional feature unavailable",
  }),
  SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE: Object.freeze({
    expected: "an injected cooperating native host transport",
    received: "optional accessibility host is unavailable",
    remedy: "install a compatible cooperating host before enabling the optional feature",
  }),
}) satisfies Readonly<
  Record<AccessibilityNativeHostErrorCode, AccessibilityNativeHostErrorSummary>
>;

export class AccessibilityNativeHostError extends Error {
  readonly code: AccessibilityNativeHostErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
  readonly cause: ContractCauseMetadata | null;

  constructor(code: AccessibilityNativeHostErrorCode, cause?: unknown) {
    const summary = ACCESSIBILITY_HOST_ERROR_SUMMARIES[code];
    super(`${code}: ${summary.received}`);
    this.name = "AccessibilityNativeHostError";
    this.code = code;
    this.expected = summary.expected;
    this.received = summary.received;
    this.remedy = summary.remedy;
    this.cause = cause === undefined ? null : redactedCauseMetadata(cause);
  }
}

export type AccessibilityNativeHostResult<Value> =
  | ContractResult<Value>
  | Readonly<{ readonly ok: false; readonly error: AccessibilityNativeHostError }>;

export type AccessibilityHostUnavailableReason =
  | "bridge-revision-unsupported"
  | "not-configured"
  | "transport-invalid";

export interface AccessibilityHostUnavailable {
  readonly outcome: "unavailable";
  readonly reason: AccessibilityHostUnavailableReason;
  readonly error: AccessibilityNativeHostError;
}

export interface AccessibilityHostAvailable {
  readonly outcome: "available";
  readonly host: AccessibilityNativeHost;
}

export type OptionalAccessibilityHostResult =
  | AccessibilityHostAvailable
  | AccessibilityHostUnavailable;

export class AccessibilityNativeHost {
  readonly #actionSink: ((action: BridgeAction) => void | Promise<void>) | undefined;
  readonly #bridge: AccessibilityBridge;
  readonly #transport: AccessibilityNativeHostTransport;
  readonly #closedSignal: Promise<void>;
  #closed = false;
  #resolveClosed: (() => void) | undefined;
  #operationEpoch = 0;
  #pendingActions = 0;
  #sendInFlight: PendingAccessibilitySend | null = null;
  readonly #sendQueue: PendingAccessibilitySend[] = [];

  constructor(options: AccessibilityNativeHostOptions) {
    const normalized = normalizeAccessibilityNativeHostOptions(options);
    if (!normalized.ok) {
      throw new AccessibilityNativeHostError(
        "SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE",
        normalized.cause,
      );
    }
    if (normalized.value.transport.bridgeRevision !== ACCESSIBILITY_BRIDGE_REVISION) {
      throw new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED");
    }
    this.#closedSignal = new Promise<void>((resolve) => {
      this.#resolveClosed = resolve;
    });
    this.#bridge = new AccessibilityBridge(normalized.value.sessionGeneration);
    this.#transport = normalized.value.transport;
    this.#actionSink = normalized.value.actionSink;
  }

  get bridge(): AccessibilityBridge {
    return this.#bridge;
  }

  get bridgeRevision(): typeof ACCESSIBILITY_BRIDGE_REVISION {
    return ACCESSIBILITY_BRIDGE_REVISION;
  }

  get closed(): boolean {
    return this.#closed;
  }

  publish(
    input: AccessibilityProjectionInput,
  ): Promise<AccessibilityNativeHostResult<AccessibilityBridgeProjection>> {
    const projection = this.#bridge.publish(input);
    if (!projection.ok) return Promise.resolve(projection);
    return this.sendProjection(projection.value);
  }

  resync(): Promise<AccessibilityNativeHostResult<AccessibilityBridgeProjection>> {
    const projection = this.#bridge.requestResync();
    if (!projection.ok) return Promise.resolve(projection);
    return this.sendProjection(projection.value);
  }

  async receive(
    message: unknown,
  ): Promise<
    AccessibilityNativeHostResult<AccessibilityBridgeProjection | AccessibilityBridgeActionReceipt>
  > {
    if (this.#closed)
      return hostFailure(new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CLOSED"));
    const decoded = decodeAccessibilityBridgeMessage(message);
    if (!decoded.ok) return decoded;
    if (decoded.value.kind === "snapshot") {
      return hostFailure(
        new AccessibilityNativeHostError(
          "SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE",
          new Error("native host snapshot input is not accepted"),
        ),
      );
    }
    const result = this.#bridge.receive(decoded.value);
    if (!result.ok) return result;
    if (result.value.kind === "action-accepted") {
      const acceptedAction = result.value;
      const actionSink = this.#actionSink;
      if (actionSink !== undefined) {
        if (this.#pendingActions >= MAX_PENDING_ACTIONS) {
          return hostFailure(
            new AccessibilityNativeHostError(
              "SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE",
              new Error("optional accessibility host action queue is full"),
            ),
          );
        }
        this.#pendingActions += 1;
        try {
          const epoch = this.#operationEpoch;
          const actionOutcome = await this.awaitOrClosed(
            Promise.resolve().then(() => {
              if (this.#closed || epoch !== this.#operationEpoch) {
                throw new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CLOSED");
              }
              return actionSink(acceptedAction.action);
            }),
          );
          if (actionOutcome.kind === "closed" || this.#closed || epoch !== this.#operationEpoch) {
            return hostFailure(new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CLOSED"));
          }
          if (actionOutcome.kind === "failed") {
            return hostFailure(
              actionOutcome.cause instanceof AccessibilityNativeHostError
                ? actionOutcome.cause
                : new AccessibilityNativeHostError(
                    "SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE",
                    actionOutcome.cause,
                  ),
            );
          }
        } finally {
          this.#pendingActions -= 1;
        }
      }
      return result;
    }
    return this.sendProjection(result.value);
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#operationEpoch += 1;
    this.#resolveClosed?.();
    this.#resolveClosed = undefined;
    this.#bridge.close();
    for (const pending of this.#sendQueue) {
      this.settleSend(
        pending,
        hostFailure(new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CLOSED")),
      );
    }
    this.#sendQueue.length = 0;
    if (this.#sendInFlight !== null) {
      this.settleSend(
        this.#sendInFlight,
        hostFailure(new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CLOSED")),
      );
    }
    if (this.#transport.close === undefined) return;
    try {
      await this.#transport.close();
    } catch (cause: unknown) {
      throw new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE", cause);
    }
  }

  private sendProjection(
    projection: AccessibilityBridgeProjection,
  ): Promise<AccessibilityNativeHostResult<AccessibilityBridgeProjection>> {
    if (this.#closed) {
      return Promise.resolve(
        hostFailure(new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CLOSED")),
      );
    }
    const messageResult = makeSnapshotMessage(
      projection,
      this.#transport.accessibilityContractRevision ?? "0.2",
    );
    if (!messageResult.ok) {
      return Promise.resolve(
        hostFailure(
          new AccessibilityNativeHostError(
            "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED",
            messageResult.error,
          ),
        ),
      );
    }
    const message = messageResult.value;
    if (this.#sendQueue.length + (this.#sendInFlight === null ? 0 : 1) >= MAX_PENDING_SENDS) {
      return Promise.resolve(
        hostFailure(
          new AccessibilityNativeHostError(
            "SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE",
            new Error("optional accessibility host send queue is full"),
          ),
        ),
      );
    }
    return new Promise((resolve) => {
      const pending: PendingAccessibilitySend = {
        epoch: this.#operationEpoch,
        message,
        projection,
        resolve,
        settled: false,
      };
      this.#sendQueue.push(pending);
      this.pumpSends();
    });
  }

  private pumpSends(): void {
    if (this.#closed || this.#sendInFlight !== null) return;
    const pending = this.#sendQueue.shift();
    if (pending === undefined) return;
    this.#sendInFlight = pending;
    void this.dispatchSend(pending);
  }

  private async dispatchSend(pending: PendingAccessibilitySend): Promise<void> {
    try {
      await this.#transport.send(pending.message);
      if (this.#closed || pending.epoch !== this.#operationEpoch) {
        this.settleSend(
          pending,
          hostFailure(new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CLOSED")),
        );
      } else {
        this.settleSend(pending, contractSuccess(pending.projection));
      }
    } catch (cause: unknown) {
      this.settleSend(
        pending,
        hostFailure(
          cause instanceof AccessibilityNativeHostError
            ? cause
            : new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE", cause),
        ),
      );
    } finally {
      if (this.#sendInFlight === pending) this.#sendInFlight = null;
      this.pumpSends();
    }
  }

  private settleSend(
    pending: PendingAccessibilitySend,
    result: AccessibilityNativeHostResult<AccessibilityBridgeProjection>,
  ): void {
    if (pending.settled) return;
    pending.settled = true;
    pending.resolve(result);
  }

  private async awaitOrClosed<Value>(
    operation: Promise<Value>,
  ): Promise<
    | Readonly<{ readonly kind: "completed"; readonly value: Value }>
    | Readonly<{ readonly kind: "failed"; readonly cause: unknown }>
    | Readonly<{ readonly kind: "closed" }>
  > {
    const completed = operation.then(
      (value) => Object.freeze({ kind: "completed" as const, value }),
      (cause: unknown) => Object.freeze({ kind: "failed" as const, cause }),
    );
    const closed = this.#closedSignal.then(() => Object.freeze({ kind: "closed" as const }));
    return Promise.race([completed, closed]);
  }
}

function makeSnapshotMessage(
  projection: AccessibilityBridgeProjection,
  contractRevision: AccessibilityNativeHostContractRevision,
): ContractResult<AccessibilityNativeHostSnapshotMessage> {
  const snapshot =
    contractRevision === "0.4"
      ? contractSuccess<AccessibilitySnapshot>(projection.snapshot)
      : contractRevision === "0.3"
        ? downgradeAccessibilitySnapshot03(projection.snapshot)
        : downgradeAccessibilitySnapshot02(projection.snapshot);
  if (!snapshot.ok) return snapshot;
  return contractSuccess(
    Object.freeze({
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      kind: "snapshot" as const,
      projectionEpoch: projection.projectionEpoch,
      projectionIdentity: projection.projectionIdentity,
      snapshot: snapshot.value,
    }),
  );
}

function downgradeAccessibilitySnapshot02(
  snapshot: AccessibilitySnapshot,
): ContractResult<AccessibilityNativeHostRevision02Snapshot> {
  const nodes: AccessibilityNativeHostRevision02Node[] = [];
  for (const node of snapshot.nodes) {
    const role = node.role;
    if (!isAccessibilityRevision02Role(role)) return unsupportedRole("0.2", role);
    nodes.push(Object.freeze({ ...node, role }));
  }
  return contractSuccess(
    Object.freeze({
      ...snapshot,
      spec: Object.freeze({ contractId: "accessibility" as const, revision: "0.2" as const }),
      nodes: Object.freeze(nodes),
    }),
  );
}

function downgradeAccessibilitySnapshot03(
  snapshot: AccessibilitySnapshot,
): ContractResult<AccessibilityNativeHostRevision03Snapshot> {
  const nodes: AccessibilityNativeHostRevision03Node[] = [];
  for (const node of snapshot.nodes) {
    const role = node.role;
    if (!isAccessibilityRevision03Role(role)) return unsupportedRole("0.3", role);
    nodes.push(Object.freeze({ ...node, role }));
  }
  return contractSuccess(
    Object.freeze({
      ...snapshot,
      spec: Object.freeze({ contractId: "accessibility" as const, revision: "0.3" as const }),
      nodes: Object.freeze(nodes),
    }),
  );
}

function unsupportedRole<Value>(
  contractRevision: "0.2" | "0.3",
  role: AccessibilitySnapshot["nodes"][number]["role"],
): ContractResult<Value> {
  return contractFailure({
    code: "SYTUI_CONTRACT_REVISION_UNSUPPORTED",
    class: "contract-mismatch",
    operation: "compatibility.negotiate",
    expected: [`an accessibility snapshot representable by contract ${contractRevision}`],
    received: [`role ${role} is unavailable in accessibility contract ${contractRevision}`],
    remedy: "advertise accessibility contract 0.4 or remove unsupported semantic roles",
    retryability: "after-correction",
    terminalOutcome: "unavailable",
    context: contractErrorContext({ contractId: "accessibility", contractRevision }),
  });
}

function isAccessibilityRevision02Role(
  role: AccessibilitySnapshot["nodes"][number]["role"],
): role is AccessibilityNativeHostRevision02Role {
  return ACCESSIBILITY_REVISION_02_ROLE_SET.has(role);
}

function isAccessibilityRevision03Role(
  role: AccessibilitySnapshot["nodes"][number]["role"],
): role is AccessibilityNativeHostRevision03Role {
  return role === "checkbox" || isAccessibilityRevision02Role(role);
}

export function createOptionalAccessibilityHost(
  options: Omit<AccessibilityNativeHostOptions, "transport"> &
    Readonly<{ readonly transport?: AccessibilityNativeHostTransport }>,
): OptionalAccessibilityHostResult {
  const normalized = normalizeAccessibilityNativeHostOptions(options);
  if (!normalized.ok && normalized.reason === "not-configured") {
    return Object.freeze({
      outcome: "unavailable" as const,
      reason: "not-configured" as const,
      error: new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE"),
    });
  }
  if (!normalized.ok) {
    return Object.freeze({
      outcome: "unavailable" as const,
      reason: "transport-invalid" as const,
      error: new AccessibilityNativeHostError(
        "SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE",
        normalized.cause,
      ),
    });
  }
  if (normalized.value.transport.bridgeRevision !== ACCESSIBILITY_BRIDGE_REVISION) {
    return Object.freeze({
      outcome: "unavailable" as const,
      reason: "bridge-revision-unsupported" as const,
      error: new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED"),
    });
  }
  try {
    return Object.freeze({
      outcome: "available" as const,
      host: new AccessibilityNativeHost(normalized.value),
    });
  } catch (cause: unknown) {
    return Object.freeze({
      outcome: "unavailable" as const,
      reason: "not-configured" as const,
      error: new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE", cause),
    });
  }
}

export const createAccessibilityNativeHost = createOptionalAccessibilityHost;

const MAX_PENDING_SENDS = 64;
const MAX_PENDING_ACTIONS = 64;

interface PendingAccessibilitySend {
  readonly epoch: number;
  readonly message: AccessibilityNativeHostSnapshotMessage;
  readonly projection: AccessibilityBridgeProjection;
  readonly resolve: (result: AccessibilityNativeHostResult<AccessibilityBridgeProjection>) => void;
  settled: boolean;
}

interface NormalizedAccessibilityNativeHostOptions {
  readonly sessionGeneration: bigint;
  readonly transport: AccessibilityNativeHostTransport;
  readonly actionSink?: (action: BridgeAction) => void | Promise<void>;
}

type NormalizedOptionsResult =
  | Readonly<{ readonly ok: true; readonly value: NormalizedAccessibilityNativeHostOptions }>
  | Readonly<{
      readonly ok: false;
      readonly reason: "not-configured" | "invalid";
      readonly cause: unknown;
    }>;

type TransportCallable = (...arguments_: readonly unknown[]) => unknown;

type DataPropertyResult =
  | Readonly<{ readonly kind: "missing" }>
  | Readonly<{ readonly kind: "value"; readonly value: unknown }>
  | Readonly<{ readonly kind: "invalid"; readonly cause: unknown }>;

function normalizeAccessibilityNativeHostOptions(value: unknown): NormalizedOptionsResult {
  const options = safeObject(value);
  if (options === null) {
    return Object.freeze({
      ok: false as const,
      reason: "invalid" as const,
      cause: new Error("optional accessibility host options must be a data object"),
    });
  }
  const sessionGeneration = readDataProperty(options, "sessionGeneration");
  if (sessionGeneration.kind !== "value" || typeof sessionGeneration.value !== "bigint") {
    return Object.freeze({
      ok: false as const,
      reason: "invalid" as const,
      cause:
        sessionGeneration.kind === "invalid"
          ? sessionGeneration.cause
          : new Error("optional accessibility host session generation is invalid"),
    });
  }
  const transport = readDataProperty(options, "transport");
  if (
    transport.kind === "missing" ||
    (transport.kind === "value" && transport.value === undefined)
  ) {
    return Object.freeze({
      ok: false as const,
      reason: "not-configured" as const,
      cause: undefined,
    });
  }
  if (transport.kind === "invalid") {
    return Object.freeze({
      ok: false as const,
      reason: "invalid" as const,
      cause: transport.cause,
    });
  }
  const normalizedTransport = normalizeTransport(transport.value);
  if (!normalizedTransport.ok) {
    return Object.freeze({
      ok: false as const,
      reason: "invalid" as const,
      cause: normalizedTransport.cause,
    });
  }
  const actionSink = readDataProperty(options, "actionSink");
  if (
    actionSink.kind === "invalid" ||
    (actionSink.kind === "value" &&
      actionSink.value !== undefined &&
      !isTransportCallable(actionSink.value))
  ) {
    return Object.freeze({
      ok: false as const,
      reason: "invalid" as const,
      cause:
        actionSink.kind === "invalid"
          ? actionSink.cause
          : new Error("optional accessibility host action sink is invalid"),
    });
  }
  const actionSinkMethod: TransportCallable | undefined =
    actionSink.kind === "value" && isTransportCallable(actionSink.value)
      ? actionSink.value
      : undefined;
  return Object.freeze({
    ok: true as const,
    value: Object.freeze({
      sessionGeneration: sessionGeneration.value,
      transport: normalizedTransport.value,
      ...(actionSinkMethod === undefined
        ? {}
        : {
            actionSink: (action: BridgeAction) =>
              invokeTransportMethod(actionSinkMethod, options, [action]),
          }),
    }),
  });
}

function normalizeTransport(
  value: unknown,
):
  | Readonly<{ readonly ok: true; readonly value: AccessibilityNativeHostTransport }>
  | Readonly<{ readonly ok: false; readonly cause: unknown }> {
  const transport = safeObject(value);
  if (transport === null) {
    return Object.freeze({
      ok: false as const,
      cause: new Error("optional accessibility transport is invalid"),
    });
  }
  const bridgeRevision = readDataProperty(transport, "bridgeRevision");
  const accessibilityContractRevision = readDataProperty(
    transport,
    "accessibilityContractRevision",
  );
  const send = readDataProperty(transport, "send");
  const close = readDataProperty(transport, "close");
  if (bridgeRevision.kind !== "value" || typeof bridgeRevision.value !== "string") {
    return Object.freeze({
      ok: false as const,
      cause: new Error("optional accessibility transport revision is invalid"),
    });
  }
  if (send.kind !== "value" || !isTransportCallable(send.value)) {
    return Object.freeze({
      ok: false as const,
      cause: new Error("optional accessibility transport send method is invalid"),
    });
  }
  if (
    accessibilityContractRevision.kind === "invalid" ||
    (accessibilityContractRevision.kind === "value" &&
      accessibilityContractRevision.value !== undefined &&
      !isAccessibilityContractRevision(accessibilityContractRevision.value))
  ) {
    return Object.freeze({
      ok: false as const,
      cause:
        accessibilityContractRevision.kind === "invalid"
          ? accessibilityContractRevision.cause
          : new Error(
              "optional accessibility transport accessibility contract revision is invalid",
            ),
    });
  }
  if (
    close.kind === "invalid" ||
    (close.kind === "value" && close.value !== undefined && !isTransportCallable(close.value))
  ) {
    const cause = [bridgeRevision, send, close].find(
      (entry): entry is Readonly<{ readonly kind: "invalid"; readonly cause: unknown }> =>
        entry.kind === "invalid",
    );
    return Object.freeze({
      ok: false as const,
      cause: cause?.cause ?? new Error("optional accessibility transport requires data methods"),
    });
  }
  const sendMethod = send.value;
  const closeMethod: TransportCallable | undefined =
    close.kind === "value" && isTransportCallable(close.value) ? close.value : undefined;
  const contractRevision =
    accessibilityContractRevision.kind === "value" &&
    isAccessibilityContractRevision(accessibilityContractRevision.value)
      ? accessibilityContractRevision.value
      : "0.2";
  return Object.freeze({
    ok: true as const,
    value: Object.freeze({
      bridgeRevision: bridgeRevision.value,
      accessibilityContractRevision: contractRevision,
      send: (message: AccessibilityNativeHostSnapshotMessage) =>
        invokeTransportMethod(sendMethod, transport, [message]),
      ...(closeMethod === undefined
        ? {}
        : { close: () => invokeTransportMethod(closeMethod, transport, []) }),
    }),
  });
}

function isAccessibilityContractRevision(
  value: unknown,
): value is AccessibilityNativeHostContractRevision {
  return value === "0.2" || value === "0.3" || value === "0.4";
}

function invokeTransportMethod(
  method: TransportCallable,
  receiver: object,
  arguments_: readonly unknown[],
): void | Promise<void> {
  const result = Reflect.apply(method, receiver, [...arguments_]);
  if (result === undefined) return;
  return Promise.resolve(result).then(() => undefined);
}

function safeObject(value: unknown): object | null {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !nodeTypes.isProxy(value)
    ? value
    : null;
}

function readDataProperty(value: object, key: string): DataPropertyResult {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) return Object.freeze({ kind: "missing" as const });
    if (!("value" in descriptor)) {
      return Object.freeze({
        kind: "invalid" as const,
        cause: new Error(`optional accessibility property ${key} must be a data property`),
      });
    }
    const propertyValue: unknown = descriptor.value;
    return Object.freeze({ kind: "value" as const, value: propertyValue });
  } catch (cause: unknown) {
    return Object.freeze({ kind: "invalid" as const, cause });
  }
}

function isTransportCallable(value: unknown): value is TransportCallable {
  return typeof value === "function";
}

function hostFailure<Value>(
  error: AccessibilityNativeHostError,
): AccessibilityNativeHostResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
