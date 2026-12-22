import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { slowApproval } from "../../../tests/helpers/late-host-reply.ts";

const fetchApproved = (afterMs: number) =>
  slowApproval({
    main: join(resolve(import.meta.dirname, ".."), "dist/main.js"),
    pluginId: "search-fetch",
    tool: "web.fetch",
    input: { url: "https://example.test/page" },
    configuration: { fetch: { destinationId: "web", destinationRevision: "revision" } },
    value: { statusCode: 200, body: "hello", contentType: "text/plain" },
    afterMs,
  });

it("an approval that arrives after the plugin's deadline fails the call without killing the plugin", async () => {
  const run = await fetchApproved(3_600_000);
  expect(run.stderr).not.toContain("invalid plugin host frame");
  expect(run.alive).toBe(true);
  expect(run.outcome).toMatchObject({ status: "failed", effects: "unknown" });
  expect(run.cancels).toMatchObject([{ actionId: "action", reason: "deadline" }]);
});

it("a fetch approved after twenty seconds still returns the page", async () => {
  const run = await fetchApproved(20_000);
  expect(run.outcome).toMatchObject({ status: "completed" });
});
