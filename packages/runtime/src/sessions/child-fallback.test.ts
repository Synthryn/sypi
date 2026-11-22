import { expect, test } from "vitest";
import type { ChildRoleBinding } from "../../../protocol/src/child-work-contract.ts";
import { runChain, type AttemptOutcome } from "./child-fallback.ts";

const role: ChildRoleBinding = {
  origin: "local",
  packageId: "roles",
  contributionId: "delegate",
  roleId: "review",
  revision: "1",
  label: "Review",
  credentialReference: "main-account",
  modelReference: "main",
  effort: null,
  instructions: "",
  tools: [],
  fileGrantIds: [],
};
const chain = [
  { credentialReference: "b-account", modelReference: "second" },
  { credentialReference: "c-account", modelReference: "third" },
];
const done: AttemptOutcome = { outcome: "completed" };
const limited: AttemptOutcome = { outcome: "failed", failure: "rate-limit" };
const erred: AttemptOutcome = { outcome: "failed", failure: "provider-error" };

function run(
  results: Readonly<Record<string, AttemptOutcome>>,
  options: { unavailable?: readonly string[]; aborted?: boolean } = {},
) {
  const controller = new AbortController();
  const tried: string[] = [];
  return runChain({
    role,
    fallbacks: chain,
    signal: controller.signal,
    validate: (candidate) => {
      if (options.unavailable?.includes(candidate.modelReference)) throw new Error("no binding");
    },
    attempt: async (candidate) => {
      tried.push(`${candidate.credentialReference}/${candidate.modelReference}`);
      if (options.aborted) controller.abort();
      return results[candidate.modelReference] ?? done;
    },
  }).then((result) => ({ result, tried }));
}

test("the role's own model serves when nothing fails", async () => {
  const { result, tried } = await run({});
  expect(tried).toEqual(["main-account/main"]);
  expect(result.served).toEqual({ model: "main", fellBackFrom: [] });
});

test("a provider error or limit moves down the chain with each reason recorded", async () => {
  const { result, tried } = await run({ main: limited, second: erred });
  expect(tried).toEqual(["main-account/main", "b-account/second", "c-account/third"]);
  expect(result.outcome).toEqual(done);
  expect(result.served).toEqual({
    model: "third",
    fellBackFrom: [
      { model: "main", reason: "rate-limit" },
      { model: "second", reason: "provider-error" },
    ],
  });
});

test("an unavailable binding is passed over without an attempt", async () => {
  const { result, tried } = await run({}, { unavailable: ["main"] });
  expect(tried).toEqual(["b-account/second"]);
  expect(result.served).toEqual({
    model: "second",
    fellBackFrom: [{ model: "main", reason: "unavailable" }],
  });
});

test("an exhausted chain reports the last model's failure", async () => {
  const { result } = await run({ main: limited, second: limited, third: erred });
  expect(result.outcome).toEqual(erred);
  expect(result.served.model).toBe("third");
  expect(result.served.fellBackFrom.map((note) => note.model)).toEqual(["main", "second"]);
});

test("no model of the chain being available runs nothing", async () => {
  const { result, tried } = await run({}, { unavailable: ["main", "second", "third"] });
  expect(tried).toEqual([]);
  expect(result.outcome).toBeUndefined();
  expect(result.served.model).toBeNull();
});

test("a stopped run and an unclassified failure never fall back", async () => {
  const stopped = await run({ main: limited }, { aborted: true });
  expect(stopped.tried).toEqual(["main-account/main"]);
  const plain = await run({ main: { outcome: "failed" } });
  expect(plain.tried).toEqual(["main-account/main"]);
});
