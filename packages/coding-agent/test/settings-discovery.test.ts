import { describe, expect, it } from "vitest";
import { SettingsManager } from "../src/core/settings-manager.ts";
import type { Settings } from "../src/core/settings-types.ts";

function malformedSettings(value: unknown): Partial<Settings> {
  return value as Partial<Settings>;
}

describe("getDiscoverySettings", () => {
  it("returns defaults when the discovery block is absent", () => {
    const manager = SettingsManager.inMemory({});
    expect(manager.getDiscoverySettings()).toEqual({
      enabled: true,
      allowUntrusted: false,
      sources: {},
      kinds: {},
    });
  });

  it("honors explicit boolean values", () => {
    const manager = SettingsManager.inMemory({
      discovery: { enabled: false, allowUntrusted: true },
    });
    expect(manager.getDiscoverySettings()).toEqual({
      enabled: false,
      allowUntrusted: true,
      sources: {},
      kinds: {},
    });
  });

  it("honors explicit source scope overrides", () => {
    const manager = SettingsManager.inMemory({
      discovery: {
        sources: { claude: { project: false }, codex: { user: true } },
      },
    });
    expect(manager.getDiscoverySettings().sources).toEqual({
      claude: { project: false },
      codex: { user: true },
    });
  });

  it("honors explicit kind toggles and drops unknown kind names", () => {
    const manager = SettingsManager.inMemory({
      discovery: {
        kinds: { skills: false, mcp: true, telepathy: true },
      } as unknown as NonNullable<Settings["discovery"]>,
    });
    expect(manager.getDiscoverySettings().kinds).toEqual({ skills: false, mcp: true });
  });

  it("fails closed to defaults when values have the wrong type", () => {
    const manager = SettingsManager.inMemory(
      malformedSettings({
        discovery: {
          enabled: "yes",
          allowUntrusted: 1,
          sources: "claude",
          kinds: [true],
        },
      }),
    );
    expect(manager.getDiscoverySettings()).toEqual({
      enabled: true,
      allowUntrusted: false,
      sources: {},
      kinds: {},
    });
  });

  it("fails closed per-source: malformed source entries are dropped, scopes keep boolean values only", () => {
    const manager = SettingsManager.inMemory(
      malformedSettings({
        discovery: {
          sources: {
            good: { project: false, user: "yes" },
            bad: "nope",
            arr: [],
            partial: { project: true },
          },
        },
      }),
    );
    expect(manager.getDiscoverySettings().sources).toEqual({
      good: { project: false },
      partial: { project: true },
    });
  });
});
