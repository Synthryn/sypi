import { expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

const remote = {
  name: "shop",
  url: "https://example.org/o.json",
  destinationId: "d",
  destinationRevision: "r",
};

const destination = {
  destinationId: "dest-1",
  destinationRevision: "rev-1",
  method: "POST",
  url: "https://api.example.com/v1/",
};

it("no settings gives the defaults, and every setting it reads changes the result", () => {
  expect(configuration(null)).toBe(DEFAULTS);
  const set = configuration({
    schemaDepth: 6,
    panelRows: 9,
    timeoutSeconds: 60,
    responseChars: 500,
    destinations: [destination],
    openGlyph: "v",
    startOpen: "all",
    methodTones: { PUT: "danger", TRACE: "info" },
    remotes: [remote],
  });
  expect(set).toMatchObject({
    schemaDepth: 6,
    panelRows: 9,
    timeoutSeconds: 60,
    responseChars: 500,
    destinations: [destination],
    openGlyph: "v",
    startOpen: "all",
  });
  expect(set.methodTones).toMatchObject({ GET: "success", PUT: "danger", TRACE: "info" });
  expect(set.remotes).toEqual([remote]);
});

it("refuses unknown keys, out-of-range numbers and malformed values, naming the setting", () => {
  expect(() => configuration({ colour: 1 })).toThrow(/unknown colour/u);
  expect(() => configuration({ panelRows: 31 })).toThrow(
    /panelRows must be a whole number from 3 to 30/u,
  );
  expect(() => configuration({ panelRows: 3.5 })).toThrow(/panelRows/u);
  expect(() => configuration({ startOpen: "some" })).toThrow(/startOpen is one of/u);
  expect(() => configuration({ discoverNames: "(" })).toThrow(/valid regular expression/u);
  expect(() => configuration({ cacheDir: "../up" })).toThrow(/cacheDir/u);
  expect(() => configuration({ cacheDir: "/abs" })).toThrow(/cacheDir/u);
  expect(() => configuration({ specs: ["../x.yaml"] })).toThrow(/specs/u);
  expect(() => configuration({ server: "ftp://x" })).toThrow(/server must start with http/u);
  expect(() => configuration({ methodTones: { get: "info" } })).toThrow(/capitals/u);
  expect(() => configuration({ methodTones: { GET: "pink" } })).toThrow(/methodTones.GET/u);
  expect(() => configuration({ remotes: [{ ...remote, url: "file:///x" }] })).toThrow(/http/u);
  expect(() => configuration({ remotes: [remote, remote] })).toThrow(/unique/u);
  expect(() => configuration({ remotes: [{ ...remote, extra: 1 }] })).toThrow(/unknown extra/u);
  expect(() => configuration({ destinations: [{ ...destination, method: "HEAD" }] })).toThrow(
    /method is unknown/u,
  );
  expect(() => configuration({ destinations: [{ ...destination, url: "ftp://x/" }] })).toThrow(
    /http\(s\)/u,
  );
  expect(() => configuration({ destinations: [{ method: "GET", url: "http://x/" }] })).toThrow(
    /destinationId/u,
  );
  expect(() => configuration({ timeoutSeconds: 0 })).toThrow(/timeoutSeconds/u);
  expect(() => configuration({ httpTool: "x.y" })).toThrow(/unknown httpTool/u);
});
