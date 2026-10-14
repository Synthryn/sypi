import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { downloadBundle } from "./ci-bundle.mjs";

const packageNames = [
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

function makeBundleFixture() {
  const packages = packageNames.map((name) => ({
    archive: "packages/" + name + "-0.0.0.tgz",
    bytes: Buffer.byteLength("fixture archive"),
  }));
  const manifest = Buffer.from(JSON.stringify({ packages }));
  return {
    packages,
    manifest,
    digest: createHash("sha256").update(manifest).digest("hex"),
  };
}

function makeGithubRelease(bundle, tag = "sytui-2026.10.14") {
  const files = [
    { name: "manifest.json", bytes: bundle.manifest.byteLength },
    ...bundle.packages.map((entry) => ({
      name: entry.archive.slice("packages/".length),
      bytes: entry.bytes,
    })),
  ];
  return {
    tag_name: tag,
    draft: false,
    assets: files.map((file, index) => ({
      id: index + 1,
      name: file.name,
      size: file.bytes,
      state: "uploaded",
    })),
  };
}

function findNamed(workflow, job, name) {
  return workflow.jobs[job].steps.find((step) => step.name === name);
}

function findRun(workflow, job, command) {
  return workflow.jobs[job].steps.find((step) => step.run === command);
}

test("refuses untrusted SDK locations before transmitting credentials", async () => {
  for (const url of [
    "https://example.com/",
    "http://git.jarodschupp.com/",
    "https://user:pass@git.jarodschupp.com/",
    "https://git.jarodschupp.com/?token=x",
    "https://git.jarodschupp.com/api/packages/Other/generic/sytui-sdk/v1/",
    "https://api.github.com/repos/Other/sytui/releases/tags/v1",
    "https://api.github.com/repos/Synthryn/sypi/releases/tags/v1",
    "https://api.github.com/repos/Synthryn/sytui/releases/tags/v1?token=x",
  ]) {
    await assert.rejects(
      downloadBundle("unused", url, "synthetic", () => assert.fail("network must not run")),
    );
  }
});

test("refuses a changed Forgejo manifest and disables authenticated redirects", async () => {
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

test("both providers retain the bounded Linux checks and private package gate", () => {
  const parse = createRequire(import.meta.url)("yaml").parse;
  const workflows = [
    parse(readFileSync(new URL("../.forgejo/workflows/ci.yml", import.meta.url), "utf8")),
    parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")),
  ];
  const [forgejo, github] = workflows;

  assert.deepEqual(forgejo.jobs.package.needs, ["gate"]);
  assert.deepEqual(github.jobs.package.needs, ["gate"]);
  assert.equal(Object.hasOwn(github.on, "pull_request"), true);
  assert.equal(Object.hasOwn(github.on, "workflow_dispatch"), true);
  assert.deepEqual(github.on.push.branches, ["sypi/reworkv2"]);
  assert.equal(github.permissions.contents, "read");
  assert.match(github.concurrency.group, /github[.]ref/);
  assert.equal(github.jobs.check["runs-on"], "ubuntu-latest");
  assert.equal(github.jobs.check.container, undefined);
  assert.equal(github.concurrency["cancel-in-progress"], true);
  assert.equal(github.env.NODE_VERSION, "22.23.2");
  assert.equal(github.env.CARGO_BUILD_JOBS, "1");
  assert.equal(github.env.npm_config_jobs, "1");

  for (const job of Object.values(github.jobs)) {
    assert.equal(job["runs-on"], "ubuntu-latest");
    assert.ok(job["timeout-minutes"] <= 20);
    assert.equal(job.container, undefined);
    assert.equal(
      job.steps.some((step) => step.uses?.includes("setup-node") && !step.uses.includes("@")),
      false,
    );
    assert.equal(
      job.steps.some((step) => step.uses?.includes("/cache@")),
      false,
    );
  }
  for (const jobName of ["history", "check", "package"]) {
    const job = github.jobs[jobName];
    assert.ok(
      job.steps.some(
        (step) => step.uses === "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
      ),
    );
  }

  assert.equal(
    findNamed(forgejo, "history", "validate actual pull request history").run,
    findNamed(github, "history", "validate actual pull request history").run,
  );
  assert.equal(
    findNamed(forgejo, "check", "prepare the pinned private SDK bundle").run,
    findNamed(github, "check", "prepare the pinned private SDK bundle").run,
  );
  assert.equal(findRun(forgejo, "check", "npm run check").run, "npm run check");
  assert.equal(findRun(github, "check", "npm run check").run, "npm run check");
  for (const name of [
    "run maintained protocol and measurement tests",
    "verify exact selected-test isolation",
  ]) {
    assert.equal(findNamed(forgejo, "check", name).run, findNamed(github, "check", name).run);
  }
  for (const name of [
    "prepare clean pinned dependencies",
    "qualify pinned Linux native inputs",
    "build private package",
    "qualify packed runtime closure and native presentations",
  ]) {
    assert.equal(findNamed(forgejo, "package", name).run, findNamed(github, "package", name).run);
  }
});

test("downloads an authenticated pinned Forgejo bundle into a new directory", async () => {
  const bundle = makeBundleFixture();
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
        return new Response(
          url.pathname.endsWith("manifest.json") ? bundle.manifest : "fixture archive",
        );
      },
      bundle.digest,
    );
    assert.deepEqual(paths, [
      "/api/packages/Synthryn/generic/sytui-sdk/pinned/manifest.json",
      ...bundle.packages.map(
        (entry) =>
          "/api/packages/Synthryn/generic/sytui-sdk/pinned/" +
          entry.archive.slice("packages/".length),
      ),
    ]);
    assert.equal(
      await readFile(join(directory, "manifest.json"), "utf8"),
      bundle.manifest.toString("utf8"),
    );
    assert.equal(
      await readFile(join(directory, "manifest.json.sha256"), "utf8"),
      bundle.digest + "  manifest.json\n",
    );
    for (const entry of bundle.packages) {
      assert.equal(await readFile(join(directory, entry.archive), "utf8"), "fixture archive");
    }

    await assert.rejects(
      downloadBundle(
        join(directory, "oversized"),
        "https://git.jarodschupp.com/api/packages/Synthryn/generic/sytui-sdk/pinned/",
        "synthetic",
        async (url) =>
          new Response(
            url.pathname.endsWith("manifest.json") ? bundle.manifest : "oversized fixture archive",
          ),
        bundle.digest,
      ),
      /exceeds pinned size/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("downloads private GitHub release assets without forwarding API credentials", async () => {
  const bundle = makeBundleFixture();
  const tag = "sytui-2026.10.14";
  const releaseUrl = "https://api.github.com/repos/Synthryn/sytui/releases/tags/" + tag;
  const release = makeGithubRelease(bundle, tag);
  const directory = await mkdtemp(join(tmpdir(), "sypi-ci-github-bundle-"));
  const requests = [];
  const files = new Map(release.assets.map((asset) => [asset.id, asset]));
  try {
    await downloadBundle(
      directory,
      releaseUrl,
      "synthetic",
      async (url, options) => {
        requests.push({ url: url.href, options });
        if (url.href === releaseUrl) {
          assert.equal(options.redirect, "error");
          assert.equal(options.headers.Authorization, "Bearer synthetic");
          assert.equal(options.headers.Accept, "application/vnd.github+json");
          assert.equal(options.headers["X-GitHub-Api-Version"], "2022-11-28");
          return new Response(JSON.stringify(release));
        }

        if (url.origin === "https://api.github.com") {
          assert.equal(options.redirect, "manual");
          assert.equal(options.headers.Authorization, "Bearer synthetic");
          assert.equal(options.headers.Accept, "application/octet-stream");
          const id = Number(url.pathname.split("/").at(-1));
          assert.ok(files.has(id));
          return new Response(null, {
            status: 302,
            headers: {
              location:
                "https://release-assets.githubusercontent.com/github-production-release-asset/" +
                id +
                "/fixture?sig=synthetic",
            },
          });
        }

        assert.equal(url.origin, "https://release-assets.githubusercontent.com");
        assert.equal(url.pathname.startsWith("/github-production-release-asset/"), true);
        assert.equal(options.headers.Authorization, undefined);
        assert.equal(options.redirect, "error");
        const id = Number(url.pathname.split("/").at(-2));
        const asset = files.get(id);
        assert.ok(asset);
        return new Response(asset.name === "manifest.json" ? bundle.manifest : "fixture archive");
      },
      bundle.digest,
    );

    assert.equal(requests.length, 1 + release.assets.length * 2);
    assert.equal(
      await readFile(join(directory, "manifest.json"), "utf8"),
      bundle.manifest.toString("utf8"),
    );
    assert.equal(
      await readFile(join(directory, "manifest.json.sha256"), "utf8"),
      bundle.digest + "  manifest.json\n",
    );
    for (const entry of bundle.packages) {
      assert.equal(await readFile(join(directory, entry.archive), "utf8"), "fixture archive");
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects untrusted GitHub asset redirects before making a second request", async () => {
  const bundle = makeBundleFixture();
  const tag = "sytui-2026.10.14";
  const releaseUrl = "https://api.github.com/repos/Synthryn/sytui/releases/tags/" + tag;
  const release = makeGithubRelease(bundle, tag);
  const directory = await mkdtemp(join(tmpdir(), "sypi-ci-github-redirect-"));
  let assetRedirects = 0;
  let cdnRequests = 0;
  try {
    await assert.rejects(
      downloadBundle(
        directory,
        releaseUrl,
        "synthetic",
        async (url, options) => {
          if (url.href === releaseUrl) return new Response(JSON.stringify(release));
          if (url.origin === "https://api.github.com") {
            assetRedirects++;
            assert.equal(options.headers.Authorization, "Bearer synthetic");
            return new Response(null, {
              status: 302,
              headers: { location: "https://attacker.example/collect" },
            });
          }
          cdnRequests++;
          assert.fail("untrusted redirect destination must not be requested");
        },
        bundle.digest,
      ),
      /outside the approved release CDN path/,
    );
    assert.equal(assetRedirects, 1);
    assert.equal(cdnRequests, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
