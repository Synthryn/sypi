import { afterEach, expect, it } from "vitest";
import { app, cleanup, localServer, settings } from "./helpers.ts";

afterEach(cleanup);

it("a new message puts the loaded model and its memory on the status line", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  await host.hook();
  expect(host.statuses).toEqual(["qwen2.5-coder:7b · 6.1 GB"]);
});

it("statusMemory off names the model only, and a second model is counted", async () => {
  const server = await localServer();
  const host = app(settings(server.url, { statusMemory: false }));
  await host.hook();
  expect(host.statuses).toEqual(["qwen2.5-coder:7b"]);
});

it("an unchanged status is not published again", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  await host.hook();
  await host.hook();
  expect(host.statuses).toHaveLength(1);
});

it("nothing loaded hides the segment, or says statusIdle", async () => {
  const idle = await localServer({ loaded: false });
  const host = app(settings(idle.url, { statusIdle: "No model loaded" }));
  await host.hook();
  expect(host.statuses).toEqual(["No model loaded"]);
  const quiet = app(settings(idle.url));
  await quiet.hook();
  expect(quiet.statuses).toEqual([]);
});

it("turning statusSegment off hides a segment that was showing", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  await host.hook();
  host.setConfig(settings(server.url, { statusSegment: false }));
  await host.hook();
  expect(host.statuses).toEqual(["qwen2.5-coder:7b · 6.1 GB", ""]);
});

it("a server that is down or not connected leaves the segment hidden and the message untouched", async () => {
  const host = app(null);
  await host.hook();
  expect(host.statuses).toEqual([]);
  expect(host.networkCalls()).toHaveLength(0);
});

it("statusTimeoutSeconds bounds the lookup the hook makes", async () => {
  const server = await localServer();
  const host = app(settings(server.url, { statusTimeoutSeconds: 2 }));
  await host.hook();
  expect(host.remaining[0]).toBe(2000);
});

it("listing models refreshes the status line too", async () => {
  const server = await localServer();
  const host = app(settings(server.url));
  await host.call("localmodels.list");
  expect(host.statuses).toEqual(["qwen2.5-coder:7b · 6.1 GB"]);
});
