import {
  asArray,
  asObject,
  numberValue,
  required,
  stringValue,
  type JsonObject,
  type JsonValue,
} from "./json.js";
import { asEnvelope, decimalId, errorMessage } from "./solver-utils.js";
import type { VectorResult } from "./solver-types.js";

export function solveTransactionCorpus(fixture: JsonValue): readonly VectorResult[] {
  const root = asEnvelope(fixture, "transaction fixture", "transactions");
  return asArray(required(root, "transactions", "transaction fixture"), "transactions").map(
    (entry, index) => {
      const vector = asObject(entry, `transaction vector ${index}`);
      const id = stringValue(
        required(vector, "id", `transaction vector ${index}`),
        "transaction vector id",
      );
      try {
        const transaction = asObject(
          required(vector, "transaction", `transaction vector ${id}`),
          `transaction ${id}`,
        );
        const output = validateTransaction(transaction);
        const expected = asObject(
          required(vector, "expected", `transaction vector ${id}`),
          `transaction expected ${id}`,
        );
        const expectedStatus = stringValue(
          required(expected, "status", `transaction expected ${id}`),
          "transaction expected status",
        );
        const status: VectorResult["status"] =
          output.status === expectedStatus ? "agreed" : "mismatch";
        return {
          id,
          status,
          reason: status === "agreed" ? null : "transaction outcome differs",
          output,
        };
      } catch (cause: unknown) {
        const expected = asObject(
          required(vector, "expected", `transaction vector ${id}`),
          `transaction expected ${id}`,
        );
        const expectedStatus = stringValue(
          required(expected, "status", `transaction expected ${id}`),
          "transaction expected status",
        );
        const reason = errorMessage(cause);
        const status: VectorResult["status"] = expectedStatus === "refused" ? "agreed" : "mismatch";
        return {
          id,
          status,
          reason: status === "agreed" ? null : reason,
          output: { status: "refused", reason },
        };
      }
    },
  );
}

function validateTransaction(transaction: JsonObject): JsonObject {
  const spec = asObject(required(transaction, "spec", "TerminalTransaction"), "transaction spec");
  if (
    stringValue(required(spec, "contractId", "transaction spec"), "transaction contract") !==
    "TerminalTransaction"
  ) {
    throw new Error("SYTUI_TRANSACTION_CONTRACT_UNSUPPORTED");
  }
  if (
    stringValue(required(spec, "revision", "transaction spec"), "transaction revision") !== "0.2"
  ) {
    throw new Error("SYTUI_CONTRACT_REVISION_UNSUPPORTED");
  }
  const targetFrameId = decimalId(
    required(transaction, "targetFrameId", "transaction"),
    "target frame ID",
  );
  const baseline = required(transaction, "baselineFrameId", "transaction");
  if (baseline !== null) decimalId(baseline, "baseline frame ID");
  const operations = asArray(
    required(transaction, "operations", "transaction"),
    "transaction operations",
  );
  const encodedBase64 = stringValue(
    required(transaction, "encodedBase64", "transaction"),
    "transaction bytes",
  );
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encodedBase64)) {
    throw new Error("SYTUI_TRANSACTION_BASE64_INVALID");
  }
  const byteLength = decodedByteLength(encodedBase64);
  const boundaries = asArray(
    required(transaction, "writeBoundaries", "transaction"),
    "write boundaries",
  ).map((entry, index) => numberValue(entry, `write boundary ${index}`));
  let previous = 0;
  for (const boundary of boundaries) {
    if (boundary < previous || boundary > byteLength)
      throw new Error("SYTUI_TRANSACTION_BOUNDARY_INVALID");
    previous = boundary;
  }
  const acceptedByteOffset = numberValue(
    required(transaction, "acceptedByteOffset", "transaction"),
    "accepted byte offset",
  );
  if (acceptedByteOffset > byteLength) throw new Error("SYTUI_TRANSACTION_OFFSET_INVALID");
  const writerState = stringValue(
    required(transaction, "writerState", "transaction"),
    "writer state",
  );
  const recoveryState = stringValue(
    required(transaction, "recoveryState", "transaction"),
    "recovery state",
  );
  const outcome = stringValue(
    required(transaction, "outcome", "transaction"),
    "transaction outcome",
  );
  if (writerState === "desynchronized" && recoveryState !== "full-frame-required") {
    throw new Error("SYTUI_TRANSACTION_RECOVERY_MISMATCH");
  }
  if (outcome === "desynchronized" && writerState !== "desynchronized") {
    throw new Error("SYTUI_TRANSACTION_WRITER_MISMATCH");
  }
  if (outcome === "completed" && acceptedByteOffset !== byteLength) {
    throw new Error("SYTUI_TRANSACTION_COMPLETION_OFFSET");
  }
  return {
    status: "accepted",
    targetFrameId,
    operationCount: operations.length,
    byteLength,
    acceptedByteOffset,
    writerState,
    recoveryState,
    outcome,
  };
}

function decodedByteLength(encodedBase64: string): number {
  const padding = encodedBase64.endsWith("==") ? 2 : encodedBase64.endsWith("=") ? 1 : 0;
  return (encodedBase64.length / 4) * 3 - padding;
}
