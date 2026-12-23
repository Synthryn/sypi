import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as Timers from "node:timers/promises";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app, cleanup, fixture } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

vi.mock("node:timers/promises", async (original) => {
  const real = await original<typeof Timers>();
  return { ...real, setTimeout: vi.fn<typeof real.setTimeout>(real.setTimeout) };
});
afterEach(cleanup);

const started = async (config: Record<string, unknown> = {}) => {
  const box = app(undefined, config);
  const result = await box.tool("mock.start");
  expect(result.status).toBe("ok");
  return box;
};

describe("serving a spec", () => {
  it("binds to 127.0.0.1 and mounts the routes under the first server's path", async () => {
    const box = await started();
    expect(box.consumer.server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
    expect((await box.call("/v1/pets")).status).toBe(200);
    expect((await box.call("/pets")).status).toBe(404);
  });

  it("mounts at the root when useServerPath is off", async () => {
    const box = await started({ useServerPath: false });
    expect((await box.call("/pets")).status).toBe(200);
  });

  it("answers with the spec's example, else a value made from the schema", async () => {
    const box = await started();
    const listed = await box.call("/v1/pets");
    expect(JSON.parse(listed.body)).toEqual([{ id: 1, name: "Rex", tag: "dog" }]);
    expect(listed.headers.get("content-type")).toContain("application/json");
    const made = JSON.parse((await box.call("/v1/pets/9")).body) as Record<string, unknown>;
    expect(made).toMatchObject({ name: expect.any(String), id: expect.any(Number) });
    expect(Number.isInteger(made["id"])).toBe(true);
  });

  it("uses the lowest 2xx status and sends no body for 204", async () => {
    const box = await started();
    const created = await box.call("/v1/pets", { method: "POST", body: "{}" });
    expect(created.status).toBe(201);
    const removed = await box.call("/v1/pets/4", { method: "DELETE" });
    expect(removed).toMatchObject({ status: 204, body: "" });
  });

  it("answers a documented non-default status when x-mock-status asks for it", async () => {
    const box = await started();
    const missing = await box.call("/v1/pets/9", { headers: { "x-mock-status": "404" } });
    expect(missing).toMatchObject({ status: 404, body: "" });
    const error = await box.call("/v1/pets", { headers: { "x-mock-status": "500" } });
    expect(error.status).toBe(500);
    expect(JSON.parse(error.body)).toMatchObject({
      code: expect.any(Number),
      message: expect.any(String),
    });
  });

  it("answers an unknown path with 404 and a wrong method with 405", async () => {
    const box = await started();
    expect((await box.call("/v1/nothing")).status).toBe(404);
    expect((await box.call("/v1/health", { method: "PUT" })).status).toBe(405);
  });

  it("sends no cross-origin headers by default", async () => {
    const box = await started();
    const plain = await box.call("/v1/pets");
    expect(plain.headers.get("access-control-allow-origin")).toBeNull();
    expect((await box.call("/v1/pets", { method: "OPTIONS" })).status).not.toBe(204);
  });

  it("answers a cross-origin preflight and allows any origin when cors is on", async () => {
    const box = await started({ cors: true });
    const preflight = await box.call("/v1/pets", { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect((await box.call("/v1/pets")).headers.get("access-control-allow-origin")).toBe("*");
  });

  it("stops listening when stopped", async () => {
    const box = await started();
    const url = box.consumer.server.url;
    await box.tool("mock.stop");
    await expect(fetch(`${url}/v1/pets`)).rejects.toThrow("fetch failed");
  });
});

describe("generated values and the seed", () => {
  const body = async (config: Record<string, unknown>) => {
    const box = await started({ examples: "schema", ...config });
    return (await box.call("/v1/pets/3")).body;
  };

  it("repeat for the same seed, in a new server and for the same route", async () => {
    const box = await started({ examples: "schema", seed: 5 });
    const first = (await box.call("/v1/pets/3")).body;
    expect((await box.call("/v1/pets/3")).body).toBe(first);
    expect(await body({ seed: 5 })).toBe(first);
  });

  it("change with the seed setting", async () => {
    expect(await body({ seed: 5 })).not.toBe(await body({ seed: 6 }));
  });

  it("ignore the spec's example when examples is schema", async () => {
    const box = await started({ examples: "schema" });
    expect((await box.call("/v1/pets")).body).not.toContain("Rex");
  });

  it("make as many array items as arrayItems says", async () => {
    const box = await started({ examples: "schema", arrayItems: 4 });
    expect(JSON.parse((await box.call("/v1/pets")).body)).toHaveLength(4);
  });
});

describe("latency and errors", () => {
  it("delays every answer by latencyMs, and changing the setting applies to the running server", async () => {
    const box = await started({ latencyMs: 200 });
    const latency = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<number | undefined>();
    vi.mocked(delay).mockImplementationOnce((ms) => {
      asked.resolve(ms);
      return latency.promise;
    });
    let answered = false;
    const answer = box.call("/v1/health").then(() => (answered = true));
    expect(await asked.promise).toBe(200);
    // A full request on another server: an answer that did not wait would be in by now.
    await (await started()).call("/v1/health");
    expect(answered).toBe(false);
    latency.resolve();
    await answer;
    box.set({ latencyMs: 0 });
    await box.tool("mock.requests");
    vi.mocked(delay).mockClear();
    await box.call("/v1/health");
    expect(delay).not.toHaveBeenCalled();
  });

  it("answers errorRate percent of requests with errorStatus, and 0 never", async () => {
    const box = await started({ errorRate: 100, errorStatus: 503 });
    const failed = await box.call("/v1/pets");
    expect(failed.status).toBe(503);
    expect(failed.body).toContain("injected");
    expect(box.consumer.server.log.at(-1)?.injected).toBe(true);
    box.set({ errorRate: 0 });
    await box.tool("mock.requests");
    expect((await box.call("/v1/pets")).status).toBe(200);
  });

  it("draws the same errors again for the same seed", async () => {
    const run = async () => {
      const box = await started({ errorRate: 50, seed: 11 });
      const statuses: number[] = [];
      for (let at = 0; at < 12; at++) statuses.push((await box.call("/v1/health")).status);
      await box.tool("mock.stop");
      return statuses;
    };
    const first = await run();
    expect(await run()).toEqual(first);
    expect(new Set(first).size).toBe(2);
  });
});

describe("the overrides file", () => {
  const file = ".sypi/api-mock.json";

  it("replaces a route's status, body and headers", async () => {
    const box = app(undefined, {});
    box.write({
      [file]: JSON.stringify({
        "GET /pets/{petId}": { status: 418, body: { tea: true }, headers: { "X-Brew": "yes" } },
      }),
    });
    await box.tool("mock.start");
    const answered = await box.call("/v1/pets/2");
    expect(answered.status).toBe(418);
    expect(JSON.parse(answered.body)).toEqual({ tea: true });
    expect(answered.headers.get("x-brew")).toBe("yes");
    expect((await box.call("/v1/pets")).status).toBe(200);
  });

  it("applies a route's own latency and error rate, and `*` to the rest", async () => {
    const box = app(undefined, {});
    box.write({
      [file]: JSON.stringify({ "*": { errorRate: 100 }, "GET /health": { errorRate: 0 } }),
    });
    await box.tool("mock.start");
    expect((await box.call("/v1/health")).status).toBe(200);
    expect((await box.call("/v1/pets")).status).toBe(500);
  });

  it("follows edits to the file, adds routes the spec lacks and keeps the last good file when broken", async () => {
    const box = app(undefined, {});
    await box.tool("mock.start");
    expect((await box.call("/v1/webhooks", { method: "POST" })).status).toBe(404);
    box.write({ [file]: JSON.stringify({ "POST /webhooks": { status: 202, body: "queued" } }) });
    const added = await box.call("/v1/webhooks", { method: "POST" });
    expect(added).toMatchObject({ status: 202, body: "queued" });
    box.write({ [file]: "{ nope" });
    expect((await box.call("/v1/webhooks", { method: "POST" })).status).toBe(202);
    expect(box.consumer.server.log.length).toBe(3);
    await box.command();
    const shown = JSON.stringify(box.panels.at(-1)?.children);
    expect(shown).toContain("is not used: not valid JSON");
  });

  it("refuses an override that is not a whole number or names an unknown field", async () => {
    const box = app(undefined, {});
    box.write({ [file]: JSON.stringify({ "GET /pets": { status: 200.5 } }) });
    await box.tool("mock.start");
    await box.call("/v1/pets");
    await box.command();
    expect(JSON.stringify(box.panels.at(-1)?.children)).toContain("status is a whole number");
  });

  it("does not read a file that links out of the workspace", async () => {
    const box = app(undefined, {});
    const outside = mkdtempSync(join(tmpdir(), "sypi-api-mock-outside-"));
    try {
      writeFileSync(join(outside, "api-mock.json"), "{}");
      mkdirSync(`${box.root}/.sypi`);
      symlinkSync(join(outside, "api-mock.json"), `${box.root}/${file}`);
      await box.tool("mock.start");
      await box.call("/v1/pets");
      await box.command();
      expect(JSON.stringify(box.panels.at(-1)?.children)).toContain("outside the workspace");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("the request log", () => {
  it("keeps method, path, status, bodies and hides credentials", async () => {
    const box = await started();
    await box.call("/v1/pets?limit=2", {
      headers: { authorization: "Bearer s3cret", "x-trace": "t1" },
    });
    await box.call("/v1/pets", {
      method: "POST",
      body: '{"name":"Tom"}',
      headers: { "content-type": "application/json" },
    });
    const [first, second] = box.consumer.server.log;
    expect(first).toMatchObject({
      id: 1,
      method: "GET",
      path: "/v1/pets?limit=2",
      status: 200,
      route: "GET /pets",
    });
    expect(first?.requestHeaders["authorization"]).toBe("[redacted]");
    expect(first?.requestHeaders["x-trace"]).toBe("t1");
    expect(first?.responseBody).toContain("Rex");
    expect(second).toMatchObject({
      id: 2,
      method: "POST",
      status: 201,
      requestBody: '{"name":"Tom"}',
    });
  });

  it("keeps the newest logKeep requests and clips bodies to bodyBytes", async () => {
    const box = await started({ logKeep: 10, bodyBytes: 200 });
    for (let at = 0; at < 14; at++)
      await box.call("/v1/pets", { method: "POST", body: "x".repeat(500) });
    const { log } = box.consumer.server;
    expect(log).toHaveLength(10);
    expect(log[0]?.id).toBe(5);
    expect(log[0]?.requestBody.length).toBe(201);
  });

  it("reports each request to the Jobs tray feed", async () => {
    const box = await started();
    await box.call("/v1/pets");
    expect(box.effects[0]).toMatchObject({ kind: "job.register", stoppable: true });
    await eventually(() =>
      expect(box.jobs.map((job) => job.append ?? "").join("")).toContain("GET /v1/pets 200"),
    );
  });

  it("is ended by the tray's stop: the port closes and the job reads cancelled", async () => {
    const box = await started();
    const jobId = String(box.effects[0]?.["jobId"]);
    const url = box.consumer.server.url;
    box.consumer.stopFromHost(jobId);
    await eventually(() => expect(fetch(`${url}/v1/pets`)).rejects.toThrow("fetch failed"));
    expect(box.jobs.at(-1)).toMatchObject({ status: "cancelled" });
  });
});

describe("a spec of another shape", () => {
  it("serves a Swagger 2 json under its basePath, from examples and from schemas", async () => {
    const box = app({ "swagger.json": fixture("swagger.json") });
    await box.tool("mock.start");
    expect(JSON.parse((await box.call("/v2/orders", { method: "POST" })).body)).toEqual({
      id: 7,
      sku: "abc",
      quantity: 2,
    });
    expect(JSON.parse((await box.call("/v2/orders/3")).body)).toMatchObject({
      id: expect.any(Number),
    });
    expect((await box.call("/v2/upload", { method: "POST" })).status).toBe(204);
  });
});
