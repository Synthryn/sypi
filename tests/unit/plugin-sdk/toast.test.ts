import { expect, it } from "vitest";
import { clientToastNodeId } from "../../../packages/plugin-sdk/src/toast.ts";

it("builds the client:toast: node id carrying the buttons", () => {
  const id = clientToastNodeId({
    text: "Build done",
    buttons: [{ label: "Logs", actionId: "jobs.open", argument: "j1" }],
  });
  expect(id.startsWith("client:toast:")).toBe(true);
  expect(JSON.parse(id.slice("client:toast:".length))).toEqual({
    text: "Build done",
    buttons: [{ label: "Logs", actionId: "jobs.open", argument: "j1" }],
  });
});

it("refuses what the client would refuse", () => {
  expect(() => clientToastNodeId({ text: "" })).toThrow(/needs text/u);
  expect(() => clientToastNodeId({ text: "x", durationMs: 1.5 })).toThrow(/whole number/u);
  expect(() => clientToastNodeId({ text: "x".repeat(300) })).toThrow(/node id/u);
  const button = { label: "a", actionId: "b" };
  expect(() => clientToastNodeId({ text: "x", buttons: [button, button, button, button] })).toThrow(
    /at most 3/u,
  );
});
