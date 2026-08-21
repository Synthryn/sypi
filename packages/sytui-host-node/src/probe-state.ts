import type { CapabilityLedger } from "./capability.ts";
import {
  ProbeBrokerError,
  validateIdentifier,
  type ActiveProbe,
  type NormalizedProbe,
  type ProbeLeaseContext,
} from "./probe-contracts.ts";

export function nextProbeContext(
  sequence: number,
  definition: NormalizedProbe,
  ledger: ReturnType<CapabilityLedger["beginEpoch"]>,
): ProbeLeaseContext {
  return Object.freeze({
    leaseId: validateIdentifier(
      `probe:${ledger.routeGeneration}:${ledger.epoch}:${sequence}`,
      "probe lease",
    ),
    probeId: definition.probeId,
    feature: definition.feature,
    route: ledger.route,
    routeGeneration: ledger.routeGeneration,
    epoch: ledger.epoch,
  });
}

export function staleProbeReason(
  active: ActiveProbe,
  ledger: CapabilityLedger["snapshot"],
): "stale-epoch" | "stale-route" {
  if (
    ledger.route !== active.context.route ||
    ledger.routeGeneration !== active.context.routeGeneration
  ) {
    return "stale-route";
  }
  return "stale-epoch";
}

export function prepareProbeTimestamp(lastAtMs: number, atMs: number): number {
  if (!Number.isSafeInteger(atMs) || atMs < lastAtMs || atMs < 0) {
    throw new ProbeBrokerError(
      "SYTUI_PROBE_INVALID_TIMESTAMP",
      `a safe monotonic timestamp at or after ${lastAtMs}`,
      `${atMs}`,
      "provide an injected monotonic timestamp",
    );
  }
  return atMs;
}

export function assertProbeOpen(closed: boolean, terminalError: ProbeBrokerError | null): void {
  if (!closed) return;
  if (terminalError !== null) throw terminalError;
  throw new ProbeBrokerError(
    "SYTUI_PROBE_CLOSED",
    "an open probe broker",
    "closed probe broker",
    "create a new broker for the next terminal session",
  );
}
