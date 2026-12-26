import { expect, it } from "vitest";
import { checkManifest } from "../../manifest-contract.ts";
import { declarations } from "../src/declarations.ts";
import { configuration } from "../src/config.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

it("is a manifest and declarations the host accepts, with slash names nothing else holds", () => {
  expect(() => checkManifest(manifest as never, declarations)).not.toThrow();
});

it("the Settings form's keys resolve a connected destination into fetch and search", () => {
  const destinations = [
    { destinationId: "api-a-get", destinationRevision: "r1" },
    { destinationId: "api-b-get", destinationRevision: "r2" },
  ];
  expect(
    configuration({
      destinations,
      fetchDestination: "api-a-get",
      preferLlmsTxt: false,
      searchEngine: "searxng",
      searchDestination: "api-b-get",
      searchEndpoint: "https://s.example/search",
      defaultResults: 3,
    }),
  ).toMatchObject({
    fetch: { destinationId: "api-a-get", destinationRevision: "r1", preferLlmsTxt: false },
    search: {
      engine: "searxng",
      defaultResults: 3,
      engines: { searxng: { destinationId: "api-b-get", destinationRevision: "r2" } },
    },
  });
  // No destination chosen: the public web, and nothing to search with.
  expect(configuration({ destinations })).toEqual({
    fetch: {
      destinationId: "host:public-web",
      destinationRevision: "1",
      pageBytes: 12000,
      preferLlmsTxt: false,
    },
  });
  expect(() => configuration({ destinations, fetchDestination: "gone" })).toThrow(/not among/);
});
