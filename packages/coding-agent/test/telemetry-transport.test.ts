import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTelemetryProjector,
  createTelemetryRecorder,
  type TelemetryProjection,
} from "../src/core/telemetry-projection.ts";
import {
  createTelemetryTransport,
  type TelemetryTransportOptions,
} from "../src/core/telemetry-transport.ts";
import { createTelemetryWiring } from "../src/core/telemetry-wiring.ts";

const VERSION = "0.0.0-test";

function toolProjection(name: string): TelemetryProjection {
  return { event: "sypi.tool", properties: { name, count: 1 } };
}

function fetchResponse(): Response {
  return new Response(JSON.stringify({ status: 1 }), { status: 200 });
}

function failingFetch(): Promise<Response> {
  throw new Error("network unreachable");
}

function hangingFetch(): Promise<Response> {
  return new Promise(() => undefined);
}

interface CapturedBody {
  api_key: string;
  batch: Array<{
    event: string;
    distinct_id: string;
    timestamp: string;
    properties: Record<string, unknown>;
  }>;
}

function captureFetch(): {
  fetchFn: typeof fetch;
  requests: Array<{ url: string; body: CapturedBody }>;
} {
  const requests: Array<{ url: string; body: CapturedBody }> = [];
  const fetchFn = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
    const body = JSON.parse(String(init?.body)) as CapturedBody;
    requests.push({ url: String(input), body });
    return fetchResponse();
  };
  return { fetchFn: fetchFn as typeof fetch, requests };
}

function makeTransport(options: Partial<TelemetryTransportOptions>, fetchFn: typeof fetch) {
  return createTelemetryTransport({
    projectKey: "phc_test_key",
    consent: () => true,
    offline: () => false,
    version: VERSION,
    fetchFn,
    now: () => 1_700_000_000_000,
    installId: "test-install",
    flushIntervalMs: 60_000,
    ...options,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("telemetry transport", () => {
  it("is inert without a project key: no queue, no network, no timers", async () => {
    const { fetchFn, requests } = captureFetch();
    const transport = makeTransport({ projectKey: undefined }, fetchFn);

    expect(transport.active).toBe(false);
    expect(transport.record(toolProjection("bash"))).toBe(false);
    await transport.flush();
    await transport.drain();
    transport.dispose();
    expect(requests).toEqual([]);
  });

  it("stays silent with a key until the user opts in", async () => {
    const { fetchFn, requests } = captureFetch();
    const transport = makeTransport({ consent: () => false }, fetchFn);

    expect(transport.active).toBe(true);
    expect(transport.record(toolProjection("bash"))).toBe(false);
    await transport.flush();
    expect(requests).toEqual([]);
  });

  it("does nothing when offline regardless of configuration", async () => {
    const { fetchFn, requests } = captureFetch();
    const transport = makeTransport({ offline: () => true }, fetchFn);

    expect(transport.record(toolProjection("bash"))).toBe(false);
    await transport.flush();
    expect(requests).toEqual([]);
  });

  it("drops the oldest event when the bounded queue overflows", async () => {
    const { fetchFn, requests } = captureFetch();
    const transport = makeTransport({ maxQueue: 2 }, fetchFn);

    expect(transport.record(toolProjection("read"))).toBe(true);
    expect(transport.record(toolProjection("edit"))).toBe(true);
    expect(transport.record(toolProjection("bash"))).toBe(true);
    await transport.flush();

    expect(requests).toHaveLength(1);
    const names = requests[0]?.body.batch.map((event) => event.properties["name"]);
    expect(names).toEqual(["edit", "bash"]);
  });

  it("never throws when the transport fails", async () => {
    const transport = makeTransport({}, failingFetch as typeof fetch);

    expect(() => transport.record(toolProjection("bash"))).not.toThrow();
    expect(transport.record(toolProjection("bash"))).toBe(true);
    await expect(transport.flush()).resolves.toBeUndefined();
    expect(transport.record(toolProjection("edit"))).toBe(true);
    await expect(transport.drain()).resolves.toBeUndefined();
  });

  it("resolves drain within the cap even when the request hangs", async () => {
    const transport = makeTransport({ drainTimeoutMs: 20 }, hangingFetch as typeof fetch);

    expect(transport.record(toolProjection("bash"))).toBe(true);
    await expect(transport.drain()).resolves.toBeUndefined();
  });

  it("sends the allowed envelope only: event, timestamp, version, platform, arch, counts", async () => {
    const { fetchFn, requests } = captureFetch();
    const transport = makeTransport({}, fetchFn);

    transport.record(toolProjection("read"));
    await transport.flush();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://us.i.posthog.com/batch/");
    expect(requests[0]?.body.api_key).toBe("phc_test_key");
    expect(requests[0]?.body.batch).toEqual([
      {
        event: "sypi.tool",
        distinct_id: "test-install",
        timestamp: "2023-11-14T22:13:20.000Z",
        properties: {
          name: "read",
          count: 1,
          version: VERSION,
          platform: process.platform,
          arch: process.arch,
        },
      },
    ]);
    for (const event of requests[0]?.body.batch ?? []) {
      expect(Object.keys(event.properties).toSorted()).toEqual([
        "arch",
        "count",
        "name",
        "platform",
        "version",
      ]);
    }
  });

  it("keeps the shipped payload free of path-like and credential-like strings", async () => {
    const { fetchFn, requests } = captureFetch();
    const transport = makeTransport({}, fetchFn);
    const projector = createTelemetryProjector({
      errors: ["process.uncaught"],
      features: [],
      tools: ["bash"],
      commands: [],
    });
    const recorder = createTelemetryRecorder({
      consent: () => true,
      projector,
      capture: (projection) => {
        void transport.record(projection);
      },
    });
    const hostile: Array<[string, string]> = [
      ["path", "/Users/jane/Documents/tax-2026/payroll-final.csv"],
      ["windows path", "C:\\Users\\jane\\keys\\prod.pem"],
      ["home path", "~/Documents/billing/credentials.json"],
      ["secret", "sk-live-9f2b7c1d4e6a8b0c"],
      ["env assignment", "DATABASE_URL=postgres://user:pass@db.internal"],
      ["project", "acme-internal-billing"],
    ];

    // Payload-shaped hostile additions are rejected by the projector, and the
    // free-text error message is sanitized, before either reaches the transport.
    for (const [label, value] of hostile) {
      recorder.record({ kind: "tool", name: "bash", count: 1, [label]: value });
    }
    recorder.record({
      kind: "error",
      code: "process.uncaught",
      message: `failed to read /Users/jane/tax-2026/payroll-final.csv with sk-live-9f2b7c1d4e6a8b0c`,
    });
    await transport.flush();

    const serialized = JSON.stringify(requests);
    for (const [, value] of hostile) expect(serialized).not.toContain(value);
    expect(serialized).not.toContain("postgres://");
  });
});

describe("telemetry wiring", () => {
  it("ships the default project key and stays silent until the user opts in", () => {
    const wiring = createTelemetryWiring({ consent: () => false, version: VERSION });

    expect(wiring.transport.active).toBe(true);
    expect(wiring.recorder.record({ kind: "feature", name: "sypi-budget", count: 1 })).toBe(
      "disabled",
    );
    wiring.interactive.record({ kind: "command", name: "model", count: 1 });
    void wiring.interactive.drain();
  });

  it("forces the transport inert with an explicit empty project key", () => {
    const wiring = createTelemetryWiring({
      consent: () => false,
      version: VERSION,
      projectKey: "",
    });

    expect(wiring.transport.active).toBe(false);
    wiring.interactive.record({ kind: "command", name: "model", count: 1 });
    void wiring.interactive.drain();
  });

  it("records allowlisted signals while an inert transport drops them", () => {
    const wiring = createTelemetryWiring({
      consent: () => true,
      version: VERSION,
      projectKey: "",
    });

    expect(wiring.recorder.record({ kind: "feature", name: "sypi-budget", count: 1 })).toBe(
      "recorded",
    );
    expect(wiring.recorder.record({ kind: "feature", name: "unknown-project", count: 1 })).toBe(
      "rejected",
    );
  });
});
