import { expect, it } from "vitest";
import { configuration } from "../src/config.ts";

it("defaults while nothing is set, with no destination", () => {
  expect(configuration(null)).toMatchObject({
    limit: 5,
    logLines: 100,
    destinations: [],
    projects: [],
  });
});

it("takes every setting and rejects what is out of range or unknown", () => {
  const given = configuration({
    limit: 3,
    logLines: 40,
    timeoutSeconds: 9,
    cliTimeoutSeconds: 60,
    messageChars: 20,
    cloudflareAccount: "abc123",
    flyCommand: "/opt/fly",
    projects: [{ provider: "vercel", name: "web", id: "prj_1", team: "team_1" }],
    destinations: [
      {
        destinationId: "d1",
        destinationRevision: "r1",
        method: "GET",
        url: "https://api.vercel.com",
      },
    ],
  });
  expect(given).toMatchObject({
    limit: 3,
    logLines: 40,
    timeoutSeconds: 9,
    cliTimeoutSeconds: 60,
    messageChars: 20,
    cloudflareAccount: "abc123",
    flyCommand: "/opt/fly",
    projects: [{ provider: "vercel", name: "web", id: "prj_1", team: "team_1" }],
  });
  expect(given.destinations).toHaveLength(1);
  for (const bad of [
    { limit: 0 },
    { limit: 11 },
    { logLines: 1000 },
    { nope: 1 },
    { cloudflareAccount: "a b" },
    { projects: [{ provider: "heroku", name: "x" }] },
    { projects: [{ provider: "fly", name: "bad name" }] },
    {
      destinations: [
        { destinationId: "d", destinationRevision: "r", method: "TRACE", url: "https://x.test" },
      ],
    },
  ])
    expect(() => configuration(bad)).toThrow(/Invalid deploy configuration/);
});
