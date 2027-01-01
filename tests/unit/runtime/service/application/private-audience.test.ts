import { expect, it } from "vitest";
import type { RuntimeContext } from "../../../../../packages/runtime/src/service/application/context.ts";
import { isRuntimeEvent } from "../../../../../packages/runtime/src/service/application/private-rules.ts";
import { audience } from "../../../../../packages/runtime/src/service/application/private-work.ts";

const ctx = {
  privateWork: new Map([
    ["secret", "secret"],
    ["run", "secret"],
    ["question", "secret"],
  ]),
  windows: new Map([
    ["inside", { session: { identity: { sessionId: "secret" } } }],
    ["beside", { session: { identity: { sessionId: "open" } } }],
  ]),
  openedSessions: new Map(),
  clientInstances: new Map(),
  visibleQueue: new Map(),
  recentTerminal: new Map(),
} as unknown as RuntimeContext;

const hear = (params: unknown, of?: string) => {
  const may = audience(ctx, "runtime.plugin.approval.pending", params, of);
  return may && ["inside", "beside"].filter((window) => may(window));
};

it("a notification reaches only the windows that may know what it names", () => {
  expect(hear({ execution: { runId: "run" } })).toEqual(["inside"]);
  expect(hear({ target: { execution: { runId: "run" } } })).toEqual(["inside"]);
  expect(hear({}, "secret")).toEqual(["inside"]);
  expect(hear({ execution: { runId: "another" } })).toEqual(["inside", "beside"]);
  expect(hear({ execution: { runId: null } })).toEqual(["inside", "beside"]);
  expect(hear({ approvalId: "question", execution: { runId: null } })).toEqual(["inside"]);
});

it("one that should name its session and does not reaches none, nor does an unknown one", () => {
  expect(hear({ approvalId: "a" })).toBeUndefined();
  expect(isRuntimeEvent("runtime.invented")).toBe(false);
});
