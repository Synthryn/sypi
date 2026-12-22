import type { PrivateLocalConnection } from "../../packages/client/src/local-connection.ts";
import { parseRpcEnvelope, type RpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../packages/protocol/src/session-contract.ts";
import type { RuntimeFileExecutionResult } from "../../packages/runtime/src/sessions/file-execution.ts";
import type { Journal, QueueJournal } from "../../packages/runtime/src/storage/journal.ts";

/** A caller that drives the provider itself must mark the submission running before any effect. */
export async function startAdmitted(
  journal: Journal,
  admitted: Extract<RuntimeFileExecutionResult, { readonly status: "admitted" }>,
) {
  const owner = journal as QueueJournal;
  const receipt = await owner.readQueue(admitted.admission.scope);
  if (receipt?.state === "queued")
    await owner.transitionQueue({
      scope: receipt.scope,
      expectedVersion: receipt.version,
      state: "running",
    });
  return admitted;
}

export function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return value as ControlObject;
}

export function result(envelope: RpcEnvelope): ControlValue {
  if (envelope.kind !== "response" || "error" in envelope) {
    throw new Error(`private runtime request failed: ${JSON.stringify(envelope)}`);
  }
  return envelope.result;
}

export function executionFrom(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  const projection = object(parseControlFrame(new TextEncoder().encode(frame)).value);
  const submissions = object(projection["state"])["submissions"];
  if (!Array.isArray(submissions) || submissions.length === 0) {
    throw new Error("runtime snapshot omitted a ready execution");
  }
  return object(object(submissions.at(-1))["execution"]);
}

export function notification(
  client: PrivateLocalConnection,
  method: string,
  matches: (notice: Extract<RpcEnvelope, { readonly kind: "notification" }>) => boolean = () =>
    true,
  /** Only for a test that asserts on the deadline itself: the test timeout bounds an ordinary wait. */
  timeoutMs?: number,
): Promise<Extract<RpcEnvelope, { readonly kind: "notification" }>> {
  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | undefined;
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            unsubscribe?.();
            reject(new Error(`timed out waiting for ${method}`));
          }, timeoutMs);
    unsubscribe = client.onFrame((frame) => {
      const parsed = parseRpcEnvelope(frame);
      if (parsed.kind !== "notification" || parsed.method !== method || !matches(parsed)) return;
      clearTimeout(timer);
      unsubscribe?.();
      resolve(parsed);
    });
  });
}
