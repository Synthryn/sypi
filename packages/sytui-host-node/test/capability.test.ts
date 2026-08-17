import { describe, expect, it } from "vitest";

import {
  CapabilityLedger,
  CapabilityLedgerError,
  type CapabilityEvidenceSource,
  type CapabilityObservation,
  type CapabilityState,
} from "../src/index.ts";
import { validateContractValue } from "@sytui/spec";

function ledger(): CapabilityLedger {
  return new CapabilityLedger({
    route: "terminal-route",
    routeGeneration: "1",
    epoch: "4",
    forceableFeatures: ["osc-8"],
  });
}

function observation(
  feature: string,
  source: CapabilityEvidenceSource,
  state: CapabilityState,
  overrides: Readonly<Partial<CapabilityObservation>> = {},
): CapabilityObservation {
  return {
    feature,
    state,
    source,
    route: "terminal-route",
    routeGeneration: "1",
    epoch: "4",
    observedAt: "10",
    ...overrides,
  };
}

function captureLedgerError(action: () => void): CapabilityLedgerError {
  try {
    action();
  } catch (cause: unknown) {
    if (cause instanceof CapabilityLedgerError) return cause;
    if (cause instanceof Error) throw cause;
    throw new Error("expected capability ledger error", { cause });
  }
  throw new Error("expected capability ledger error");
}

describe("SyTUI capability ledger", () => {
  it("makes user disable authoritative over every enabling signal", () => {
    const capabilities = ledger();
    capabilities.observe(observation("mouse", "environment", "observed"));
    capabilities.observe(
      observation("mouse", "route-observation", "observed", {
        presentationObservation: true,
      }),
    );
    const receipt = capabilities.observe(observation("mouse", "user-disable", "disabled"));

    expect(receipt).toMatchObject({ outcome: "accepted", reason: "current" });
    expect(capabilities.get("mouse")).toMatchObject({
      state: "disabled",
      source: "user-disable",
      conflict: false,
    });
  });

  it("uses end-to-end route evidence before current replies and configuration", () => {
    const capabilities = ledger();
    capabilities.observe(observation("osc-8", "environment", "unsupported"));
    capabilities.observe(observation("osc-8", "terminfo", "unsupported"));
    capabilities.observe(observation("osc-8", "probe-reply", "unsupported"));
    capabilities.observe(
      observation("osc-8", "route-observation", "observed", {
        presentationObservation: true,
        immediatePeer: "tmux",
      }),
    );

    expect(capabilities.get("osc-8")).toMatchObject({
      state: "observed",
      source: "route-observation",
      immediatePeer: "tmux",
      presentationObservation: true,
    });
  });

  it("keeps every feature independent", () => {
    const capabilities = ledger();
    capabilities.observe(
      observation("mouse", "route-observation", "observed", {
        presentationObservation: true,
      }),
    );

    expect(capabilities.get("mouse").state).toBe("observed");
    expect(capabilities.get("kitty-keyboard")).toMatchObject({
      state: "unknown",
      source: "fallback",
    });
    expect(capabilities.snapshot.capabilities.evidence).toHaveLength(1);
    expect(
      validateContractValue("CapabilitySnapshot", capabilities.snapshot.capabilities),
    ).toMatchObject({ ok: true });
  });

  it("quarantines stale route and epoch evidence without changing current state", () => {
    const capabilities = ledger();
    capabilities.observe(observation("sync-output", "probe-reply", "observed"));

    expect(
      capabilities.observe(
        observation("sync-output", "probe-reply", "unsupported", { epoch: "3" }),
      ),
    ).toMatchObject({ outcome: "quarantined", reason: "stale-epoch" });
    expect(
      capabilities.observe(
        observation("sync-output", "route-observation", "unsupported", {
          route: "old-route",
          routeGeneration: "0",
          presentationObservation: true,
        }),
      ),
    ).toMatchObject({ outcome: "quarantined", reason: "stale-route" });
    expect(capabilities.get("sync-output").state).toBe("observed");
    expect(capabilities.snapshot.quarantinedObservations).toBe(2);
  });

  it("expires reply and live evidence at an epoch boundary", () => {
    const capabilities = ledger();
    capabilities.observe(observation("pixel-geometry", "probe-reply", "observed"));
    capabilities.observe(observation("mouse", "environment", "observed"));

    capabilities.beginEpoch("5");

    expect(capabilities.get("pixel-geometry").state).toBe("unknown");
    expect(capabilities.get("mouse").state).toBe("observed");
    expect(
      capabilities.observe(
        observation("pixel-geometry", "live-behavior", "observed", {
          epoch: "5",
          observedAt: "11",
        }),
      ),
    ).toMatchObject({ outcome: "accepted" });
  });

  it("uses configuration before environment and keeps identity diagnostic only", () => {
    const capabilities = ledger();
    capabilities.observe(observation("clipboard", "environment", "observed"));
    capabilities.observe(observation("clipboard", "platform", "unsupported"));
    capabilities.observe(observation("images", "identity", "observed"));

    expect(capabilities.get("clipboard")).toMatchObject({
      state: "unsupported",
      source: "platform",
    });
    expect(capabilities.get("images")).toMatchObject({
      state: "unknown",
      source: "identity",
      recognition: "unknown",
    });
  });

  it("falls back to unknown when equal-priority evidence conflicts", () => {
    const capabilities = ledger();
    capabilities.observe(observation("focus", "probe-reply", "observed"));
    capabilities.observe(observation("focus", "live-behavior", "unsupported"));

    expect(capabilities.get("focus")).toMatchObject({
      state: "unknown",
      recognition: "unknown",
      conflict: true,
    });
  });

  it("keeps conflicting end-to-end peers conservative", () => {
    const capabilities = ledger();
    capabilities.observe(
      observation("clipboard", "route-observation", "observed", {
        immediatePeer: "tmux",
        presentationObservation: true,
      }),
    );
    capabilities.observe(
      observation("clipboard", "route-observation", "unsupported", {
        immediatePeer: "zellij",
        presentationObservation: true,
        observedAt: "11",
      }),
    );

    expect(capabilities.get("clipboard")).toMatchObject({
      state: "unknown",
      recognition: "unknown",
      conflict: true,
    });
  });

  it("allows force only for a declared bounded optional feature", () => {
    const capabilities = ledger();
    capabilities.observe(observation("osc-8", "user-force", "observed"));

    expect(capabilities.get("osc-8")).toMatchObject({
      state: "observed",
      source: "user-force",
    });
    expect(() => capabilities.observe(observation("images", "user-force", "observed"))).toThrow(
      CapabilityLedgerError,
    );
  });

  it("rejects a new evidence source at the per-feature bound", () => {
    const capabilities = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
      maxEvidencePerFeature: 2,
    });
    capabilities.observe(
      observation("clipboard", "environment", "observed", { immediatePeer: "tmux" }),
    );
    capabilities.observe(observation("clipboard", "platform", "unsupported"));

    expect(() => capabilities.observe(observation("clipboard", "identity", "observed"))).toThrow(
      CapabilityLedgerError,
    );
    expect(capabilities.get("clipboard")).toMatchObject({
      state: "unsupported",
      source: "platform",
    });
    expect(capabilities.snapshot.capabilities.evidence).toHaveLength(1);
    expect(
      () =>
        new CapabilityLedger({
          route: "terminal-route",
          routeGeneration: "1",
          maxEvidencePerFeature: 0,
        }),
    ).toThrow(CapabilityLedgerError);
  });

  it("clears all evidence when the terminal route changes", () => {
    const capabilities = ledger();
    capabilities.observe(observation("mouse", "environment", "observed"));

    const snapshot = capabilities.beginRoute("next-route", "2", "0");

    expect(snapshot).toMatchObject({
      route: "next-route",
      routeGeneration: "2",
      epoch: "0",
      records: [],
    });
    expect(capabilities.get("mouse").state).toBe("unknown");
  });

  it("validates a route transition before changing any capability state", () => {
    const capabilities = ledger();
    capabilities.observe(observation("mouse", "environment", "observed"));
    const before = capabilities.snapshot;

    expect(() => capabilities.beginRoute("next route", "2", "0")).toThrow(CapabilityLedgerError);
    expect(capabilities.snapshot).toEqual(before);
    expect(() => capabilities.beginRoute("next-route", "not-a-generation", "0")).toThrow(
      CapabilityLedgerError,
    );
    expect(capabilities.snapshot).toEqual(before);
    expect(() => capabilities.beginRoute("next-route", "2", "not-an-epoch")).toThrow(
      CapabilityLedgerError,
    );
    expect(capabilities.snapshot).toEqual(before);
  });

  it("requires an explicit epoch for direct live and probe observations", () => {
    const capabilities = ledger();
    const epochlessProbe = observation("mouse", "probe-reply", "observed");
    const epochlessLive = observation("focus", "live-behavior", "observed");
    expect(Reflect.deleteProperty(epochlessProbe, "epoch")).toBe(true);
    expect(Reflect.deleteProperty(epochlessLive, "epoch")).toBe(true);

    expect(() => capabilities.observe(epochlessProbe)).toThrow(CapabilityLedgerError);
    expect(() => capabilities.observe(epochlessLive)).toThrow(CapabilityLedgerError);
    expect(capabilities.snapshot.capabilities.evidence).toEqual([]);
  });

  it("keeps a route peer distinct from an absent peer", () => {
    const capabilities = ledger();
    capabilities.observe(
      observation("clipboard", "route-observation", "observed", {
        presentationObservation: true,
      }),
    );
    capabilities.observe(
      observation("clipboard", "route-observation", "unsupported", {
        immediatePeer: "route",
        presentationObservation: true,
      }),
    );

    expect(capabilities.get("clipboard")).toMatchObject({ state: "unknown", conflict: true });
  });

  it("uses code-unit ordering for capability snapshots", () => {
    const capabilities = ledger();
    capabilities.observe(observation("a-feature", "environment", "observed"));
    capabilities.observe(observation("Z-feature", "environment", "observed"));
    capabilities.observe(observation("z-feature", "environment", "observed"));

    expect(capabilities.snapshot.records.map((record) => record.feature)).toEqual([
      "Z-feature",
      "a-feature",
      "z-feature",
    ]);
  });

  it("keeps control-bearing identifiers out of typed errors", () => {
    const capabilities = ledger();
    const control = String.fromCharCode(0x1b);
    const error = captureLedgerError(() => {
      capabilities.observe(observation(`mouse${control}`, "environment", "observed"));
    });

    expect(error.message).not.toContain(control);
    expect(error.received).not.toContain(control);
    expect(error.received).toBe("control-containing value");
    expect(error.cause).toBeUndefined();
    expect(error.causeMetadata).toBeNull();
  });

  it("bounds private oversized capability diagnostics", () => {
    const capabilities = ledger();
    const privateValue = `ghp_${"x".repeat(10_000)}`;
    const error = captureLedgerError(() => {
      capabilities.observe(observation(privateValue, "environment", "observed"));
    });

    expect(error.message).not.toContain(privateValue);
    expect(error.received).not.toContain(privateValue);
    expect(error.received).toBe("<redacted>");
    expect(error.cause).toBeUndefined();
    expect(error.causeMetadata).toBeNull();
  });
});
