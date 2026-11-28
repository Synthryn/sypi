import { expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { endpointOf } from "../src/host.ts";
import { settings } from "./helpers.ts";

it("a package without settings has defaults and no destinations", () => {
  expect(configuration(null)).toMatchObject({ destinations: [], tableRows: 20, cacheMinutes: 60 });
});

it("refuses unknown keys, out-of-range numbers and non-URL endpoints", () => {
  expect(() => configuration({ nope: 1 })).toThrow("unknown nope");
  expect(() => configuration({ tableRows: 65 })).toThrow(
    "tableRows must be a whole number from 1 to 64",
  );
  expect(() => configuration({ confirmQueries: "yes" })).toThrow("true or false");
  expect(() => configuration({ endpoint: "ftp://x" })).toThrow("http(s) URL");
  expect(() => configuration({ destinations: [{ method: "POST" }] })).toThrow("destinationId");
});

it("the endpoint is the setting, else the address of the first POST destination", () => {
  const url = "https://api.example.org/graphql/";
  expect(endpointOf(configuration(settings(url)))).toBe(url);
  expect(
    endpointOf(configuration(settings(url, { endpoint: "https://api.example.org/gql" }))),
  ).toBe("https://api.example.org/gql");
  expect(endpointOf(configuration(null))).toBe("");
});
