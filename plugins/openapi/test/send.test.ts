import { expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { covering } from "../src/destinations.ts";
import type { Built } from "../src/request.ts";
import { preview, stage } from "../src/send.ts";

const config = configuration({
  destinations: [
    { destinationId: "wide", destinationRevision: "r", method: "GET", url: "https://a.test/" },
    { destinationId: "narrow", destinationRevision: "r", method: "GET", url: "https://a.test/v1/" },
    { destinationId: "post", destinationRevision: "r", method: "POST", url: "https://a.test/v1/" },
  ],
});
const built: Built = {
  method: "GET",
  url: "https://a.test/v1/pets?limit=2",
  headers: ["X-Trace: 1"],
  body: "",
  missing: [],
};

it("the longest destination prefix of the same method covers a request", () => {
  expect(covering(config.destinations, "GET", "https://a.test/v1/x")?.destinationId).toBe("narrow");
  expect(covering(config.destinations, "GET", "https://a.test/other")?.destinationId).toBe("wide");
  expect(covering(config.destinations, "DELETE", "https://a.test/v1/x")).toBeUndefined();
  expect(covering(config.destinations, "POST", "https://b.test/v1/x")).toBeUndefined();
});

it("a staged request shows what is sent: no credential headers, a User-Agent, the body after a blank line", () => {
  const staged = stage(
    {
      ...built,
      method: "POST",
      headers: ["Authorization: Bearer x", "X-Api-Key: k", "x-trace: 1", "X-Trace: 2"],
      body: '{"a":1}',
    },
    "k",
    config,
  );
  expect(staged.dropped).toEqual(["Authorization", "X-Api-Key"]);
  expect(staged.destination.destinationId).toBe("post");
  expect(staged.headers).toEqual({
    Accept: "application/json, */*;q=0.5",
    "X-Trace": "2",
    "User-Agent": "sypi-openapi",
  });
  expect(preview(staged)).toBe(
    [
      "POST https://a.test/v1/pets?limit=2",
      "Accept: application/json, */*;q=0.5",
      "X-Trace: 2",
      "User-Agent: sypi-openapi",
      "",
      '{"a":1}',
    ].join("\n"),
  );
});

it("refuses what cannot or should not be sent, saying why", () => {
  const refused = (change: Partial<Built>, pattern: RegExp) =>
    expect(() => stage({ ...built, ...change }, "k", config)).toThrow(pattern);
  refused({ method: "TRACE" }, /TRACE cannot be sent/u);
  refused({ missing: ["id", "q"] }, /Fill in id, q first/u);
  refused({ body: "x" }, /GET request cannot carry a body/u);
  refused({ url: "https://user:pw@a.test/v1/" }, /without credentials/u);
  refused({ url: "https://elsewhere.test/v1/" }, /No GET destination covers/u);
  refused({ method: "POST", body: "x".repeat(16000), url: "https://a.test/v1/p" }, /too large/u);
});
