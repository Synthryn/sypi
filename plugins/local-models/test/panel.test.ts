import { afterEach, expect, it } from "vitest";
import { app, cleanup, localServer, settings } from "./helpers.ts";

afterEach(cleanup);

it("/models-local draws the installed models, what is loaded and the actions", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  await host.command("");
  expect(host.tableRows().map((row) => row[0])).toEqual([
    "llama3.2:3b",
    "nomic-embed-text:latest",
    "qwen2.5-coder:7b",
  ]);
  expect(host.badges()).toEqual(["qwen2.5-coder:7b · 6.1 GB"]);
  expect(host.texts()[0]).toContain("3 installed models; loaded: qwen2.5-coder:7b (6.1 GB)");
  expect(host.buttons()).toEqual(["Refresh"]);
});

it("picking a model shows its details and a Remove button for it", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  await host.command("");
  await host.pick("model", "qwen2.5-coder:7b");
  expect(host.selected()).toBe("qwen2.5-coder:7b");
  expect(host.texts().join("\n")).toContain("Context length: 32K tokens");
  expect(host.buttons()).toContain("Remove qwen2.5-coder:7b");
  await host.command("llama3.2:3b");
  expect(host.selected()).toBe("llama3.2:3b");
});

it("Pull and Remove are buttons that put their command in the message, with the name in it", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  await host.command("");
  expect(host.buttonIds()).not.toContain("client:insert:/models-local pull ");
  await host.type("pullname", "phi4:14b");
  expect(host.buttons()).toContain("Pull");
  expect(host.buttonIds()).toContain("client:insert:/models-local pull phi4:14b");
  await host.pick("model", "llama3.2:3b");
  expect(host.buttons()).toContain("Remove llama3.2:3b");
  expect(host.buttonIds()).toContain("client:insert:/models-local remove llama3.2:3b");
  expect(
    server.seen.filter((entry) => entry.method !== "GET" && entry.url !== "/api/show"),
  ).toEqual([]);
});

it("a name that is not a model name gets no Pull button", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  await host.command("");
  await host.type("pullname", "../etc passwd");
  expect(host.buttons()).toEqual(["Refresh"]);
});

it("pressing a client button in a client that does not run them says how to turn that on", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  await host.command("");
  await host.press("client:insert:/models-local pull x");
  expect(host.texts()[0]).toContain("Buttons that fill the message");
});

it("typed commands: pull and remove delegate, a bad name or a missing one is explained", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  await host.command("pull qwen3:8b");
  await host.command("rm llama3.2:3b");
  await host.command("pull");
  expect(host.delegated().map((effect) => effect["tool"])).toEqual([
    "localmodels.pull",
    "localmodels.remove",
  ]);
  expect(host.texts()[0]).toContain("Use /models-local");
});

it("a finished pull redraws the panel the person has open", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  await host.command("");
  await host.call("localmodels.pull", { model: "phi4:14b" });
  // The fake server lists only its fixed models, so the redraw is seen as one more panel publication.
  expect(host.panels.length).toBeGreaterThan(1);
});

it("without a connection the panel explains how to connect and still offers a refresh", async () => {
  const host = app(null);
  await host.command("");
  expect(host.texts()[0]).toContain("Connect an HTTP API");
  expect(host.buttons()).toContain("Refresh");
});

it("without the client drawing tables or badges the same content is plain text", async () => {
  const server = await localServer();
  const host = app(settings(server.url), { drawn: false });
  await host.command("");
  expect(host.tableRows()).toEqual([]);
  expect(host.texts().join("\n")).toContain("qwen2.5-coder:7b");
});

it("tableRows limits the rows the panel draws", async () => {
  const server = await localServer();
  const host = app(settings(server.url, { tableRows: 1 }));
  await host.command("");
  expect(host.tableRows()).toHaveLength(1);
});
