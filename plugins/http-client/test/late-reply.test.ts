import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { slowApproval } from "../../../tests/helpers/late-host-reply.ts";

async function getApproved(afterMs: number) {
  const data = mkdtempSync(join(tmpdir(), "http-late-"));
  try {
    return await slowApproval({
      main: join(resolve(import.meta.dirname, ".."), "dist/main.js"),
      pluginId: "http-client",
      tool: "http.get",
      input: { url: "https://example.test/page" },
      configuration: {
        destinations: [
          {
            destinationId: "api",
            destinationRevision: "revision",
            method: "GET",
            url: "https://example.test/",
          },
        ],
      },
      env: { SYPI_PLUGIN_DATA_DIR: data },
      value: { statusCode: 200, body: "hello", headers: {} },
      afterMs,
    });
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
}

it("an approval that arrives after the plugin's deadline fails the call without killing the plugin", async () => {
  // Past every deadline the plugin has.
  const run = await getApproved(3_600_000);
  expect(run.stderr).not.toContain("invalid plugin host frame");
  expect(run.alive).toBe(true);
  expect(run.outcome).toMatchObject({ status: "failed", effects: "unknown" });
  expect(run.cancels).toMatchObject([{ actionId: "action", reason: "deadline" }]);
});

it("a request approved after five minutes is still answered", async () => {
  const run = await getApproved(300_000);
  expect(run.outcome).toMatchObject({ status: "completed" });
});
