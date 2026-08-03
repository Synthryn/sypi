import { describe, expect, it, vi } from "vitest";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createTelemetryProjector } from "../src/core/telemetry-projection.ts";
import { isInstallTelemetryEnabled } from "../src/core/telemetry.ts";

describe("telemetry defaults", () => {
  it("keeps install and analytics telemetry off without a network request", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const settings = SettingsManager.inMemory();

      expect(settings.getEnableInstallTelemetry()).toBe(false);
      expect(isInstallTelemetryEnabled(settings, "")).toBe(false);
      expect(settings.getEnableAnalytics()).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("allows only an explicit telemetry opt-in to enable provider attribution", () => {
    const settings = SettingsManager.inMemory();

    expect(isInstallTelemetryEnabled(settings, undefined)).toBe(false);
    expect(isInstallTelemetryEnabled(settings, "0")).toBe(false);
    expect(isInstallTelemetryEnabled(settings, "1")).toBe(true);

    settings.setEnableInstallTelemetry(true);
    expect(isInstallTelemetryEnabled(settings, undefined)).toBe(true);
  });

  it("admits only anonymous allowlisted telemetry projections", () => {
    const telemetry = createTelemetryProjector({
      errors: [],
      features: ["profiles"],
      tools: [],
      commands: [],
    });

    expect(telemetry.project({ kind: "feature", name: "profiles", count: 1 })).toEqual({
      event: "sypi.feature",
      properties: { name: "profiles", count: 1 },
    });
    expect(
      telemetry.project({
        kind: "feature",
        name: "profiles",
        count: 1,
        trackingId: "6b296080-a497-4cf6-9442-e9e7b929bf03",
      }),
    ).toBeUndefined();
  });
});
