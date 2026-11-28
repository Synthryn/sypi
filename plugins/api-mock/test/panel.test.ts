import { afterEach, describe, expect, it } from "vitest";
import type { Node } from "../../openapi/src/nodes.ts";
import { app, cleanup, flat, last, texts } from "./helpers.ts";

afterEach(cleanup);

const find = (nodes: readonly Node[], id: string) => flat(nodes).find((node) => node.nodeId === id);
const table = (nodes: readonly Node[]) => {
  const node = find(nodes, "requests");
  return node?.kind === "table" ? node.rows : [];
};

describe("/mock", () => {
  it("offers to start when nothing runs", async () => {
    const box = app();
    await box.command();
    const children = last(box);
    expect(find(children, "start")).toMatchObject({ kind: "button" });
    expect(find(children, "stop")).toBeUndefined();
    expect(texts(children).join("\n")).toContain("Nothing served yet.");
  });

  it("`start` serves the spec and the panel then shows the URL, a stop button and each request", async () => {
    const box = app();
    await box.command("start");
    expect(box.consumer.server.running).toBe(true);
    await box.call("/v1/pets");
    await box.call("/v1/pets/4", { headers: { "x-mock-status": "404" } });
    await box.press("refresh");
    const children = last(box);
    expect(JSON.stringify(children)).toContain(box.consumer.server.url);
    expect(find(children, "stop")).toBeDefined();
    const rows = table(children);
    expect(rows.map((row) => row.slice(2, 5))).toEqual([
      ["GET", "/v1/pets/4", "404"],
      ["GET", "/v1/pets", "200"],
    ]);
  });

  it("a bare spec path starts it, like the file's context menu item", async () => {
    const box = app();
    await box.command("openapi.yaml");
    expect(box.consumer.server.running).toBe(true);
  });

  it("choosing a request shows its request and response bodies", async () => {
    const box = app();
    await box.command("start");
    await box.call("/v1/pets", {
      method: "POST",
      body: '{"name":"Tom"}',
      headers: { authorization: "Bearer zz", "content-type": "application/json" },
    });
    await box.press("refresh");
    const option = find(last(box), "request");
    expect(option?.kind === "choice" ? option.options[0]?.id : "").toBe("1");
    await box.choose("request", "1");
    const detail = JSON.stringify(find(last(box), "detail"));
    expect(detail).toContain("POST /v1/pets");
    expect(detail).toContain("[redacted]");
    expect(detail).not.toContain("Bearer zz");
    expect(detail).toContain("Tom");
    expect(detail).toContain("HTTP 201");
  });

  it("Clear empties the log, Stop ends the server, Start begins it again", async () => {
    const box = app();
    await box.command("start");
    await box.call("/v1/pets");
    await box.press("clear");
    expect(box.consumer.server.log).toHaveLength(0);
    await box.press("stop");
    expect(box.consumer.server.running).toBe(false);
    expect(find(last(box), "start")).toBeDefined();
    await box.press("start");
    expect(box.consumer.server.running).toBe(true);
  });

  it("panelRows decides how many requests the table shows", async () => {
    const box = app(undefined, { panelRows: 3 });
    await box.command("start");
    for (let at = 0; at < 6; at++) await box.call("/v1/health");
    await box.press("refresh");
    expect(table(last(box))).toHaveLength(3);
    box.set({ panelRows: 5 });
    await box.press("refresh");
    expect(table(last(box))).toHaveLength(5);
  });

  it("explains a wrong word and a missing spec instead of failing", async () => {
    const box = app({ "readme.md": "x" });
    await box.command("frobnicate");
    expect(texts(last(box)).join("\n")).toContain("Usage: /mock");
    await box.command("start");
    expect(texts(last(box)).join("\n")).toContain("No OpenAPI or Swagger spec");
  });

  it("draws plain text where the client has no tables, chips or code", async () => {
    const box = app(undefined, {}, { drawn: false });
    await box.command("start");
    await box.call("/v1/pets");
    await box.press("refresh");
    await box.choose("request", "1");
    const kinds = new Set(flat(last(box)).map((node) => node.kind));
    expect(kinds.has("table") || kinds.has("badges") || kinds.has("code")).toBe(false);
  });

  it("a model start refreshes a panel the person opened", async () => {
    const box = app();
    await box.command();
    const before = box.panels.length;
    await box.tool("mock.start");
    expect(box.panels.length).toBeGreaterThan(before);
    expect(find(last(box), "stop")).toBeDefined();
  });
});
