import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS, parseResource } from "../src/config.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

const dest = (over: Record<string, unknown> = {}) => ({
  destinationId: "d",
  destinationRevision: "r",
  method: "POST",
  url: "https://otlp.example.com:4318/",
  ...over,
});

describe("configuration", () => {
  it("is the manifest's defaults without settings and not connected", () => {
    expect(configuration(null)).toMatchObject({ ...DEFAULTS, destination: null, resource: {} });
    const declared = Object.fromEntries(
      manifest.settings.filter((f) => "default" in f).map((f) => [f.id, f.default]),
    );
    expect(DEFAULTS).toMatchObject(declared);
    expect(Object.keys(declared).length).toBeGreaterThan(8);
  });

  it("takes the first POST address and trims its trailing slash", () => {
    const c = configuration({
      destinations: [
        dest({ method: "GET", destinationId: "g" }),
        dest(),
        dest({ destinationId: "second" }),
      ],
    });
    expect(c.destination).toEqual({
      destinationId: "d",
      destinationRevision: "r",
      url: "https://otlp.example.com:4318",
    });
  });

  it("falls back for a path or number out of range", () => {
    const c = configuration({
      tracesPath: "/a/../b",
      metricsPath: "v1/m?x=1",
      samplingPercent: 101,
      queueSpans: 3,
      timeoutSeconds: 99,
      serviceName: "x".repeat(65),
    });
    expect(c).toMatchObject({
      tracesPath: "/v1/traces",
      metricsPath: "/v1/metrics",
      samplingPercent: 100,
      queueSpans: 512,
      timeoutSeconds: 10,
      serviceName: "sypi",
    });
  });

  it("accepts the values a person sets", () => {
    expect(
      configuration({
        destinations: [dest()],
        tracesPath: "/otlp/traces",
        samplingPercent: 0,
        includeToolNames: true,
        includeModelNames: false,
        exportMetrics: false,
        enabled: false,
      }),
    ).toMatchObject({
      tracesPath: "/otlp/traces",
      samplingPercent: 0,
      includeToolNames: true,
      includeModelNames: false,
      exportMetrics: false,
      enabled: false,
    });
  });

  it("parses resource attributes and skips malformed pairs", () => {
    expect(parseResource("team=platform, env = dev,novalue,=x,9bad=1,k=")).toEqual({
      team: "platform",
      env: "dev",
    });
    expect(
      Object.keys(parseResource(Array.from({ length: 30 }, (_, i) => `k${i}=v`).join(","))),
    ).toHaveLength(16);
  });
});
