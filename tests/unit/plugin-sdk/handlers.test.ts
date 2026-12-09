import { expect, it } from "vitest";
import {
  controllerInput,
  toHostJson,
  transformInput,
} from "../../../packages/plugin-sdk/src/handlers.ts";

const scope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  profileId: "profile",
  runId: "run",
  operationId: "operation",
  generation: "generation",
  configRevision: "config",
};
const transform = {
  phase: "model.before_request",
  scope,
  run: { kind: "root" },
  requestId: "request",
  instructions: ["be brief"],
};
const settle = {
  phase: "run.before_settle",
  scope,
  cause: { kind: "provider-complete", requestId: "request" },
  continuationId: "continuation",
  depth: 0,
  ordinal: 0,
  attended: true,
  openTodos: [],
};

it("hands a handler's output to the host as JSON, naming what the host would refuse", () => {
  expect(toHostJson({ status: "unchanged", list: [1, null, "x"] })).toEqual({
    status: "unchanged",
    list: [1, null, "x"],
  });
  expect(() => toHostJson({ rate: 0.5 })).toThrow(/\$\.rate/u);
});

it("narrows a handler input to its own contract and refuses the other one", () => {
  expect(transformInput(transform).phase).toBe("model.before_request");
  expect(controllerInput(settle).phase).toBe("run.before_settle");
  expect(() => transformInput(settle)).toThrow(TypeError);
  expect(() => controllerInput(transform)).toThrow(TypeError);
  expect(() => controllerInput(null)).toThrow(TypeError);
});
