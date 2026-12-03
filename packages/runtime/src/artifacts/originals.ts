import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, unlink } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import {
  MAX_CONTROL_FRAME_BYTES,
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import type { Journal, JournalEffect, JournalScope } from "../storage/journal.ts";
import {
  captureOriginalLifetime,
  expireOriginal,
  originalCandidates,
  originalLifetime,
  pinOriginal,
  ORIGINAL_DAY_MS,
  retentionDays,
} from "./retention.ts";

const ORIGINAL_FORMAT = "sypi-original-candidate-v1";
const SHA256 = /^[a-f0-9]{64}$/u;
const SEQUENCE = /^(?:0|[1-9]\d{0,127})$/u;

/** Redacted UTF-8 bytes kept per command stream, before JSON escaping. */
let ORIGINAL_COMMAND_STREAM_BYTES = 64 * 1024;

/** Sets how many bytes of each command stream an original keeps; set once at start. */
export function setOriginalStreamBytes(bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes < 8 * 1024 || bytes > 1024 * 1024)
    throw new RangeError("original stream bytes must be 8192 to 1048576");
  ORIGINAL_COMMAND_STREAM_BYTES = bytes;
}

export function commandOutputPrefix(value: string, limit: number): string {
  const bytes = Buffer.from(value);
  if (bytes.length <= limit) return value;
  let end = limit;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8");
}

function boundedCommandOriginal(value: ControlValue): ControlValue {
  const object = controlObject(value);
  const result = controlObject(object?.["result"]);
  if (!object || result?.["operation"] !== "command") return value;
  if (typeof result["stdout"] !== "string" || typeof result["stderr"] !== "string") return value;
  const stdout = commandOutputPrefix(result["stdout"], ORIGINAL_COMMAND_STREAM_BYTES);
  const stderr = commandOutputPrefix(result["stderr"], ORIGINAL_COMMAND_STREAM_BYTES);
  const stdoutTruncated = result["stdoutTruncated"] === true || stdout !== result["stdout"];
  const stderrTruncated = result["stderrTruncated"] === true || stderr !== result["stderr"];
  if (result["status"] !== "partial" && !stdoutTruncated && !stderrTruncated) return value;
  return {
    ...object,
    result: {
      ...result,
      stdout,
      stderr,
      stdoutTruncated,
      stderrTruncated,
      captureStatus: "partial",
      storageLimitBytes: ORIGINAL_COMMAND_STREAM_BYTES,
    },
  };
}

export interface OriginalStore {
  /** Writes one immutable result for an existing, unfinished effect; does not complete it. */
  capture(effect: JournalEffect, result: ControlValue): Promise<void>;
  /** Reads completed results or published partial captures; never completes an unknown effect. */
  read(effect: JournalEffect): Promise<ControlValue | undefined>;
  /** `isCurrent` is rechecked after the last await, immediately before the change. */
  pin(
    effect: JournalEffect,
    pinned: boolean,
    isCurrent?: () => boolean,
  ): Promise<"pinned" | "unpinned" | "expired" | "unavailable">;
  lifetime(
    effect: JournalEffect,
    isCurrent?: () => boolean,
  ): Promise<
    { readonly createdAt: number; readonly pinned: boolean; readonly expired: boolean } | undefined
  >;
}

function checkedScope(value: JournalScope): JournalScope {
  if (
    value === null ||
    typeof value !== "object" ||
    value.identity === null ||
    typeof value.identity !== "object"
  ) {
    throw new TypeError("original store requires a journal scope");
  }
  const fields = [
    value.identity.runtimeId,
    value.identity.historyId,
    value.identity.sessionId,
    value.clientId,
    value.submissionId,
  ];
  if (
    fields.some((field) => typeof field !== "string" || field.length === 0 || field.length > 256)
  ) {
    throw new TypeError("journal identity fields must be non-empty strings up to 256 characters");
  }
  return Object.freeze({
    identity: Object.freeze({
      runtimeId: value.identity.runtimeId,
      historyId: value.identity.historyId,
      sessionId: value.identity.sessionId,
    }),
    clientId: value.clientId,
    submissionId: value.submissionId,
  });
}

function checkedEffect(
  value: JournalEffect,
): Pick<JournalEffect, "effectId" | "operationDigest" | "intentSequence"> {
  if (
    value === null ||
    typeof value !== "object" ||
    typeof value.effectId !== "string" ||
    value.effectId.length === 0 ||
    value.effectId.length > 256 ||
    typeof value.operationDigest !== "string" ||
    !SHA256.test(value.operationDigest) ||
    typeof value.intentSequence !== "string" ||
    !SEQUENCE.test(value.intentSequence)
  ) {
    throw new TypeError("original result requires a journal effect receipt");
  }
  return {
    effectId: value.effectId,
    operationDigest: value.operationDigest,
    intentSequence: value.intentSequence,
  };
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function encode(value: ControlValue): { readonly value: ControlValue; readonly bytes: Buffer } {
  let json: string | undefined;
  try {
    json = JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === "number" && !Number.isFinite(item)) {
        throw new TypeError("control numbers must be finite");
      }
      if (item === undefined || typeof item === "function" || typeof item === "symbol") {
        throw new TypeError("control values must be JSON-compatible");
      }
      return item;
    });
  } catch (error) {
    throw new TypeError("original result must be JSON-compatible", { cause: error });
  }
  if (json === undefined) throw new TypeError("original result must be JSON-compatible");

  let parsed: ReturnType<typeof parseControlFrame>;
  try {
    parsed = parseControlFrame(Buffer.from(`${json}\n`));
  } catch (error) {
    throw new TypeError("original result exceeds the supported control format", { cause: error });
  }
  const bytes = Buffer.from(`${parsed.logicalIdentity}\n`);
  if (bytes.byteLength > MAX_CONTROL_FRAME_BYTES) {
    throw new RangeError(`original result must not exceed ${MAX_CONTROL_FRAME_BYTES} bytes`);
  }
  return { value: parsed.value, bytes };
}

function controlObject(value: ControlValue | undefined): ControlObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as ControlObject)
    : undefined;
}

function exactKeys(value: ControlObject, keys: readonly string[]): boolean {
  return Object.keys(value).toSorted().join("\0") === keys.toSorted().join("\0");
}

function sameScope(left: JournalScope, right: JournalScope): boolean {
  return (
    left.identity.runtimeId === right.identity.runtimeId &&
    left.identity.historyId === right.identity.historyId &&
    left.identity.sessionId === right.identity.sessionId &&
    left.clientId === right.clientId &&
    left.submissionId === right.submissionId
  );
}

function scopeValue(value: ControlValue | undefined): JournalScope | undefined {
  const scope = controlObject(value);
  const identity = controlObject(scope?.["identity"]);
  if (
    !scope ||
    !identity ||
    !exactKeys(scope, ["identity", "clientId", "submissionId"]) ||
    !exactKeys(identity, ["runtimeId", "historyId", "sessionId"]) ||
    typeof identity["runtimeId"] !== "string" ||
    typeof identity["historyId"] !== "string" ||
    typeof identity["sessionId"] !== "string" ||
    typeof scope["clientId"] !== "string" ||
    typeof scope["submissionId"] !== "string"
  ) {
    return undefined;
  }
  try {
    return checkedScope({
      identity: {
        runtimeId: identity["runtimeId"],
        historyId: identity["historyId"],
        sessionId: identity["sessionId"],
      },
      clientId: scope["clientId"],
      submissionId: scope["submissionId"],
    });
  } catch {
    return undefined;
  }
}

async function readBounded(path: string): Promise<Buffer | undefined> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    // A substituted FIFO must reach descriptor validation without waiting for a writer.
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size < 1n || before.size > BigInt(MAX_CONTROL_FRAME_BYTES)) {
      return undefined;
    }
    const bytes = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) return undefined;
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    return after.size === before.size ? bytes : undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function publish(directory: string, path: string, bytes: Buffer): Promise<void> {
  const temporary = join(directory, `.original-${randomUUID()}.tmp`);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await link(temporary, path);
    await unlink(temporary);
    // Candidate ordering: sync the immutable bytes and published name before callers record success.
    await syncDirectory(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error("original result is immutable and already exists", { cause: error });
    }
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
  }
}

export function createOriginalStore(input: {
  readonly directory: string;
  readonly scope: JournalScope;
  readonly journal: Journal;
  readonly now?: () => number;
}): OriginalStore {
  if (
    typeof input.directory !== "string" ||
    !isAbsolute(input.directory) ||
    input.directory.includes("\0")
  ) {
    throw new TypeError("original store directory must be an explicit absolute path");
  }
  const directory = resolve(input.directory);
  const scope = checkedScope(input.scope);

  const pathFor = (effectId: string): string => {
    const key = JSON.stringify([
      scope.identity.runtimeId,
      scope.identity.historyId,
      scope.identity.sessionId,
      scope.clientId,
      scope.submissionId,
      effectId,
    ]);
    return join(directory, `original-${digest(Buffer.from(key))}.json`);
  };

  const receiptFor = async (effect: ReturnType<typeof checkedEffect>) => {
    const submission = await input.journal.readSubmission(scope);
    if (!submission || !sameScope(submission.scope, scope)) return undefined;
    const receipt = submission.effects.find((item) => item.effectId === effect.effectId);
    if (
      !receipt ||
      receipt.operationDigest !== effect.operationDigest ||
      receipt.intentSequence !== effect.intentSequence
    ) {
      return undefined;
    }
    return { submission, receipt };
  };

  const store: OriginalStore = {
    capture: async (unverifiedEffect, result) => {
      const effect = checkedEffect(unverifiedEffect);
      const encodedResult = encode(boundedCommandOriginal(result));
      const current = await receiptFor(effect);
      if (
        !current ||
        !SHA256.test(current.submission.payloadDigest) ||
        current.receipt.outcome !== null ||
        current.receipt.resultSequence !== null
      ) {
        throw new Error("original capture requires the matching unfinished journal effect");
      }

      const record: ControlObject = {
        format: ORIGINAL_FORMAT,
        scope: {
          identity: {
            runtimeId: scope.identity.runtimeId,
            historyId: scope.identity.historyId,
            sessionId: scope.identity.sessionId,
          },
          clientId: scope.clientId,
          submissionId: scope.submissionId,
        },
        requestDigest: current.submission.payloadDigest,
        effectId: effect.effectId,
        operationDigest: effect.operationDigest,
        intentSequence: effect.intentSequence,
        resultDigest: digest(encodedResult.bytes),
        result: encodedResult.value,
      };
      const bytes = encode(record).bytes;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await publish(directory, pathFor(effect.effectId), bytes);
      captureOriginalLifetime(pathFor(effect.effectId), (input.now ?? Date.now)());
    },
    read: async (unverifiedEffect) => {
      const effect = checkedEffect(unverifiedEffect);
      const current = await receiptFor(effect);
      if (
        !current ||
        (current.receipt.outcome !== "completed" &&
          current.receipt.outcome !== "failed" &&
          current.receipt.outcome !== null) ||
        (current.receipt.outcome === "completed" && current.receipt.resultSequence === null) ||
        !SHA256.test(current.submission.payloadDigest)
      ) {
        return undefined;
      }
      try {
        const lifetime = originalLifetime(pathFor(effect.effectId));
        if (lifetime.expired) return expiredOriginal(lifetime.operation);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const bytes = await readBounded(pathFor(effect.effectId));
      if (!bytes) {
        try {
          const lifetime = originalLifetime(pathFor(effect.effectId));
          if (lifetime.expired) return expiredOriginal(lifetime.operation);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        return undefined;
      }

      let parsed: ReturnType<typeof parseControlFrame>;
      try {
        parsed = parseControlFrame(bytes);
      } catch {
        return undefined;
      }
      const record = controlObject(parsed.value);
      const storedScope = scopeValue(record?.["scope"]);
      if (
        !record ||
        !exactKeys(record, [
          "format",
          "scope",
          "requestDigest",
          "effectId",
          "operationDigest",
          "intentSequence",
          "resultDigest",
          "result",
        ]) ||
        record["format"] !== ORIGINAL_FORMAT ||
        record["requestDigest"] !== current.submission.payloadDigest ||
        record["effectId"] !== effect.effectId ||
        record["operationDigest"] !== effect.operationDigest ||
        record["intentSequence"] !== effect.intentSequence ||
        typeof record["resultDigest"] !== "string" ||
        !SHA256.test(record["resultDigest"]) ||
        !storedScope ||
        !sameScope(storedScope, scope)
      ) {
        return undefined;
      }
      const storedResult = record["result"];
      if (storedResult === undefined) return undefined;
      const resultObject = controlObject(controlObject(storedResult)?.["result"]);
      const operationKind = controlObject(controlObject(storedResult)?.["operation"])?.["kind"];
      if (
        current.receipt.outcome !== "completed" &&
        !(
          current.receipt.outcome === "failed" &&
          // A refused address call keeps why, so its card names the address instead of a bare failure.
          ((resultObject?.["status"] === "failed" && resultObject["operation"] === "plugin-tool") ||
            (typeof operationKind === "string" && operationKind.startsWith("address-")))
        ) &&
        !(
          current.receipt.outcome === null &&
          resultObject?.["status"] === "partial" &&
          resultObject["captureStatus"] === "partial"
        )
      )
        return undefined;
      let encodedResult: ReturnType<typeof encode>;
      try {
        encodedResult = encode(storedResult);
      } catch {
        return undefined;
      }
      return digest(encodedResult.bytes) === record["resultDigest"]
        ? encodedResult.value
        : undefined;
    },
    lifetime: async (unverifiedEffect, isCurrent) => {
      const effect = checkedEffect(unverifiedEffect);
      const current = await receiptFor(effect);
      if (
        !current ||
        (current.receipt.outcome !== "completed" &&
          (await store.read(unverifiedEffect)) === undefined) ||
        isCurrent?.() === false
      )
        return undefined;
      try {
        return originalLifetime(pathFor(effect.effectId));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
    },
    pin: async (unverifiedEffect, pinned, isCurrent) => {
      if (typeof pinned !== "boolean") throw new TypeError("pinned must be a boolean");
      const effect = checkedEffect(unverifiedEffect);
      const current = await receiptFor(effect);
      if (
        !current ||
        (current.receipt.outcome !== "completed" &&
          (await store.read(unverifiedEffect)) === undefined) ||
        isCurrent?.() === false
      )
        return "unavailable";
      try {
        return pinOriginal(pathFor(effect.effectId), pinned);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "unavailable";
        throw error;
      }
    },
  };
  return store;
}

export function isExpiredOriginal(value: ControlValue | undefined): boolean {
  const object = controlObject(value);
  const result = controlObject(object?.["result"]);
  return (
    result?.["status"] === "expired" &&
    (exactKeys(result, ["status"]) ||
      (result["captureStatus"] === "partial" &&
        Number.isSafeInteger(result["storageLimitBytes"]) &&
        exactKeys(result, ["status", "captureStatus", "storageLimitBytes"])))
  );
}

function expiredOriginal(operation: ControlValue | undefined): ControlValue {
  const metadata = controlObject(operation);
  if (metadata?.["captureStatus"] === "partial" && metadata["operation"] !== undefined) {
    return {
      operation: metadata["operation"],
      result: {
        status: "expired",
        captureStatus: "partial",
        storageLimitBytes: metadata["storageLimitBytes"] ?? null,
      },
    };
  }
  return { operation: operation ?? null, result: { status: "expired" } };
}

/** The runtime serializes collection with queue admission and pin mutations. */
export function createOriginalCollector(input: {
  readonly directory: string;
  readonly journal: Journal;
  readonly now?: () => number;
  readonly retentionDays: () => number;
  readonly protectedNow: (scope: JournalScope) => boolean;
}) {
  const candidates = originalCandidates(input.directory);
  return {
    async collect(): Promise<number> {
      const cutoff =
        (input.now ?? Date.now)() - retentionDays(input.retentionDays()) * ORIGINAL_DAY_MS;
      let expired = 0;
      for (let count = 0; count < 32; count++) {
        const path = await candidates.next();
        if (path === undefined) break;
        if (path === "") continue;
        const bytes = await readBounded(path);
        if (!bytes) continue;
        let record: ControlObject | undefined;
        try {
          record = controlObject(parseControlFrame(bytes).value);
        } catch {
          continue;
        }
        const scope = scopeValue(record?.["scope"]);
        if (!scope || record?.["format"] !== ORIGINAL_FORMAT || input.protectedNow(scope)) continue;
        const submission = await input.journal.readSubmission(scope);
        if (
          submission?.queue &&
          ["queued", "running", "suspended"].includes(submission.queue.state)
        )
          continue;
        const effect = submission?.effects.find((item) => item.effectId === record?.["effectId"]);
        if (
          submission &&
          effect &&
          ((effect.outcome !== "completed" &&
            !(
              effect.outcome === null &&
              controlObject(controlObject(record["result"])?.["result"])?.["status"] === "partial"
            )) ||
            effect.operationDigest !== record["operationDigest"] ||
            effect.intentSequence !== record["intentSequence"] ||
            submission.payloadDigest !== record["requestDigest"])
        )
          continue;
        try {
          originalLifetime(path);
        } catch {
          continue; // a corrupt retention record keeps its file instead of stopping the sweep
        }
        if (
          expireOriginal(
            path,
            cutoff,
            () => input.protectedNow(scope),
            controlObject(controlObject(record["result"])?.["result"])?.["captureStatus"] ===
              "partial"
              ? {
                  operation: controlObject(record["result"])?.["operation"] ?? null,
                  captureStatus: "partial",
                  storageLimitBytes: ORIGINAL_COMMAND_STREAM_BYTES,
                }
              : controlObject(record["result"])?.["operation"],
          )
        )
          expired++;
      }
      return expired;
    },
    close: () => candidates.close(),
  };
}
