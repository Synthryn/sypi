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
  contractSuccess,
  redactedCauseMetadata,
  type BridgeAction,
  type ContractCauseMetadata,
  type ContractResult,
} from "@sytui/spec";

export interface AccessibilityNativeHostTransport {
  readonly bridgeRevision: string;
  send(message: AccessibilityBridgeSnapshotMessage): void | Promise<void>;
  close?(): void | Promise<void>;
}

export interface AccessibilityNativeHostOptions {
  readonly sessionGeneration: bigint;
  readonly transport: AccessibilityNativeHostTransport;
  readonly actionSink?: (action: BridgeAction) => void | Promise<void>;
}

export type AccessibilityNativeHostErrorCode =
  | "SYTUI_ACCESSIBILITY_HOST_CLOSED"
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

export type AccessibilityHostUnavailableReason = "bridge-revision-unsupported" | "not-configured";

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
  #closed = false;
  #operationEpoch = 0;
  #sendTail: Promise<boolean> = Promise.resolve(true);

  constructor(options: AccessibilityNativeHostOptions) {
    if (options.transport.bridgeRevision !== ACCESSIBILITY_BRIDGE_REVISION) {
      throw new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE");
    }
    this.#bridge = new AccessibilityBridge(options.sessionGeneration);
    this.#transport = options.transport;
    this.#actionSink = options.actionSink;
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
      if (this.#actionSink !== undefined) {
        try {
          await this.#actionSink(result.value.action);
        } catch (cause: unknown) {
          return hostFailure(
            new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE", cause),
          );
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
    this.#bridge.close();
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
    const epoch = this.#operationEpoch;
    const message: AccessibilityBridgeSnapshotMessage = Object.freeze({
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      kind: "snapshot",
      snapshot: projection.snapshot,
    });
    const operation = this.#sendTail
      .then(() => {
        if (epoch !== this.#operationEpoch || this.#closed) {
          throw new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CLOSED");
        }
        return this.#transport.send(message);
      })
      .then(() => {
        if (epoch !== this.#operationEpoch || this.#closed) {
          throw new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CLOSED");
        }
        return true;
      });
    this.#sendTail = operation.catch(() => false);
    return operation.then(
      () => contractSuccess(projection),
      (cause: unknown) =>
        hostFailure(
          cause instanceof AccessibilityNativeHostError
            ? cause
            : new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE", cause),
        ),
    );
  }
}

export function createOptionalAccessibilityHost(
  options: Omit<AccessibilityNativeHostOptions, "transport"> &
    Readonly<{ readonly transport?: AccessibilityNativeHostTransport }>,
): OptionalAccessibilityHostResult {
  if (options.transport === undefined) {
    return Object.freeze({
      outcome: "unavailable" as const,
      reason: "not-configured" as const,
      error: new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE"),
    });
  }
  if (options.transport.bridgeRevision !== ACCESSIBILITY_BRIDGE_REVISION) {
    return Object.freeze({
      outcome: "unavailable" as const,
      reason: "bridge-revision-unsupported" as const,
      error: new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE"),
    });
  }
  try {
    return Object.freeze({
      outcome: "available" as const,
      host: new AccessibilityNativeHost({
        sessionGeneration: options.sessionGeneration,
        transport: options.transport,
        actionSink: options.actionSink,
      }),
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

function hostFailure<Value>(
  error: AccessibilityNativeHostError,
): AccessibilityNativeHostResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
