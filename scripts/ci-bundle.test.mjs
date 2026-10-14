import assert from "node:assert/strict";
import test from "node:test";
import { downloadBundle } from "./ci-bundle.mjs";

test("refuses untrusted SDK locations before transmitting credentials", async () => {
  for (const url of [
    "https://example.com/",
    "http://git.jarodschupp.com/",
    "https://user:pass@git.jarodschupp.com/",
    "https://git.jarodschupp.com/?token=x",
  ]) {
    await assert.rejects(
      downloadBundle("unused", url, "synthetic", () => assert.fail("network must not run")),
    );
  }
});

test("refuses a changed manifest and disables authenticated redirects", async () => {
  let calls = 0;
  await assert.rejects(
    downloadBundle(
      "unused",
      "https://git.jarodschupp.com/bundle/",
      "synthetic",
      async (url, options) => {
        calls++;
        assert.equal(url.href, "https://git.jarodschupp.com/bundle/manifest.json");
        assert.equal(options.redirect, "error");
        assert.equal(options.headers.Authorization, "Bearer synthetic");
        return new Response("{}");
      },
    ),
    /manifest does not match/,
  );
  assert.equal(calls, 1);
});

test("CI isolates private dependency caches and requires immutable Linux tool images", async () => {
  const { readFileSync } = await import("node:fs");
  const { createRequire } = await import("node:module");
  const { parse } = createRequire(import.meta.url)("yaml");
  const workflow = parse(
    readFileSync(new URL("../.forgejo/workflows/ci.yml", import.meta.url), "utf8"),
  );
  assert.equal(workflow.env.npm_config_cache, "${{ runner.temp }}/sypi-npm-cache");
  for (const job of Object.values(workflow.jobs)) {
    assert.equal(job["runs-on"], "homelab");
    assert.ok(job["timeout-minutes"] <= 20);
    assert.equal(
      job.container.image,
      "${{ vars.SYPI_CI_IMAGE || 'missing-required-sypi-ci-image.invalid/image' }}",
    );
    assert.equal(
      job.steps.some((step) => step.uses?.includes("setup-node") || step.uses?.includes("/cache@")),
      false,
    );
  }
  const dockerfile = readFileSync(new URL("./ci-runner.Dockerfile", import.meta.url), "utf8");
  const image = dockerfile.split("\n").find((line) => line.startsWith("FROM "));
  assert.match(
    image,
    /^FROM --platform=linux\/amd64 node:22\.23\.2-bookworm-slim@sha256:[0-9a-f]{64}$/,
  );
});
