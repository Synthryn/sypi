import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, fixture } from "./helpers.ts";

afterEach(cleanup);

describe("mock.start, mock.stop, mock.requests", () => {
  it("start returns the base URL and every route with its full path", async () => {
    const box = app();
    const result = await box.tool("mock.start");
    expect(result).toMatchObject({ status: "ok", running: true, routes: 7 });
    expect(result.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
    expect(result.text).toContain(`GET ${result.url}/v1/pets/{petId}`);
  });

  it("start is a no-op while running, and takes the spec and port the call names", async () => {
    const box = app({
      "a/openapi.yaml": fixture("petstore.yaml"),
      "b/swagger.json": fixture("swagger.json"),
    });
    const first = await box.tool("mock.start", { spec: "b/swagger.json" });
    expect(first.text).toContain("Legacy shop");
    expect((await box.tool("mock.start")).text).toContain("already running");
    await box.tool("mock.stop");
    const again = await box.tool("mock.start", { spec: "a/openapi.yaml", port: 0 });
    expect(again.text).toContain("Petstore");
  });

  it("uses the spec setting, else the first spec found", async () => {
    const files = {
      "a/openapi.yaml": fixture("petstore.yaml"),
      "b/swagger.json": fixture("swagger.json"),
    };
    expect((await app(files).tool("mock.start")).text).toContain("a/openapi.yaml");
    expect((await app(files, { spec: "b/swagger.json" }).tool("mock.start")).text).toContain(
      "b/swagger.json",
    );
  });

  it("refuses with a reason when there is no spec, the spec is outside the workspace or the port is taken", async () => {
    const empty = app({ "readme.md": "hi" });
    expect(await empty.tool("mock.start")).toMatchObject({ status: "refused", running: false });
    expect((await empty.tool("mock.start")).text).toContain("No OpenAPI or Swagger spec");
    const box = app();
    expect((await box.tool("mock.start", { spec: process.execPath })).text).toContain(
      "outside the workspace",
    );
    const taken = await app().tool("mock.start");
    const port = Number(new URL(taken.url).port);
    const clash = await box.tool("mock.start", { port });
    expect(clash.status).toBe("refused");
    expect(clash.text).toContain("already in use");
    expect(box.jobs.at(-1)).toMatchObject({ status: "failed" });
  });

  it("is switched off by enabled and modelTool", async () => {
    const off = app(undefined, { enabled: false });
    expect((await off.tool("mock.start")).text).toContain("turned off");
    const quiet = app(undefined, { modelTool: false });
    expect((await quiet.tool("mock.start")).text).toContain("modelTool is off");
    expect(quiet.consumer.server.running).toBe(false);
  });

  it("stop ends the server and keeps the log for mock.requests", async () => {
    const box = app();
    await box.tool("mock.start");
    await box.call("/v1/pets");
    const stopped = await box.tool("mock.stop");
    expect(stopped).toMatchObject({ running: false, requests: 1 });
    expect((await box.tool("mock.requests")).text).toContain("GET /v1/pets 200");
    expect((await box.tool("mock.stop")).text).toContain("not running");
  });

  it("requests lists newest first, filters, and shows one in full", async () => {
    const box = app();
    await box.tool("mock.start");
    await box.call("/v1/pets");
    await box.call("/v1/pets/2");
    await box.call("/v1/pets", {
      method: "POST",
      body: '{"name":"Tom"}',
      headers: { authorization: "Bearer zz" },
    });
    const all = (await box.tool("mock.requests")).text.split("\n");
    expect(all[1]).toMatch(/^#3 POST \/v1\/pets 201 \d+ms$/u);
    expect(all[3]).toMatch(/^#1 GET /u);
    expect((await box.tool("mock.requests", { method: "GET", path: "pets/2" })).text).toContain(
      "#2 GET",
    );
    expect((await box.tool("mock.requests", { limit: 1 })).text.split("\n")).toHaveLength(2);
    const one = (await box.tool("mock.requests", { id: 3 })).text;
    expect(one).toContain('"name": "Tom"');
    expect(one).toContain("authorization: [redacted]");
    expect(one).not.toContain("Bearer zz");
    expect(one).toContain("HTTP 201");
    expect((await box.tool("mock.requests", { id: 99 })).status).toBe("refused");
  });
});
