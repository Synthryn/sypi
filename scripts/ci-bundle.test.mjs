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
      "https://git.jarodschupp.com/api/packages/Synthryn/generic/sytui-sdk/pinned/",
      "synthetic",
      async (url, options) => {
        calls++;
        assert.equal(
          url.href,
          "https://git.jarodschupp.com/api/packages/Synthryn/generic/sytui-sdk/pinned/manifest.json",
        );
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
  assert.equal(workflow.env.npm_config_cache, undefined);
  for (const job of Object.values(workflow.jobs)) {
    assert.ok(job.steps[0].run.includes('"$RUNNER_TEMP" >> "$GITHUB_ENV"'));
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

test("downloads an authenticated pinned bundle into a new directory", async () => {
  const { createHash } = await import("node:crypto");
  const { mkdtemp, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const names = [
    "sytui",
    "sytui-controllers",
    "sytui-core",
    "sytui-extension-host",
    "sytui-extension-sdk",
    "sytui-host-node",
    "sytui-jsx",
    "sytui-spec",
    "sytui-testing",
    "sytui-ui",
    "sytui-primitives",
  ];
  const packages = names.map((name) => ({
    archive: `packages/${name}-0.0.0.tgz`,
    bytes: Buffer.byteLength("fixture archive"),
  }));
  const manifest = JSON.stringify({ packages });
  const digest = createHash("sha256").update(manifest).digest("hex");
  const directory = await mkdtemp(join(tmpdir(), "sypi-ci-bundle-"));
  const paths = [];
  try {
    await downloadBundle(
      directory,
      "https://git.jarodschupp.com/api/packages/Synthryn/generic/sytui-sdk/pinned/",
      "synthetic",
      async (url, options) => {
        assert.equal(options.headers.Authorization, "Bearer synthetic");
        assert.equal(options.redirect, "error");
        paths.push(url.pathname);
        return new Response(url.pathname.endsWith("manifest.json") ? manifest : "fixture archive");
      },
      digest,
    );
    assert.deepEqual(paths, [
      "/api/packages/Synthryn/generic/sytui-sdk/pinned/manifest.json",
      ...packages.map(
        (entry) =>
          `/api/packages/Synthryn/generic/sytui-sdk/pinned/${entry.archive.slice("packages/".length)}`,
      ),
    ]);
    assert.equal(await readFile(join(directory, "manifest.json"), "utf8"), manifest);
    assert.equal(
      await readFile(join(directory, "manifest.json.sha256"), "utf8"),
      `${digest}  manifest.json\n`,
    );
    for (const entry of packages)
      assert.equal(await readFile(join(directory, entry.archive), "utf8"), "fixture archive");
    await assert.rejects(
      downloadBundle(
        join(directory, "oversized"),
        "https://git.jarodschupp.com/api/packages/Synthryn/generic/sytui-sdk/pinned/",
        "synthetic",
        async (url) =>
          new Response(
            url.pathname.endsWith("manifest.json") ? manifest : "oversized fixture archive",
          ),
        digest,
      ),
      /exceeds pinned size/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
