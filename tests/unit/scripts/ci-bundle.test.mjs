import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { downloadBundle } from "../../../scripts/ci-bundle.mjs";

const packageNames = ["sytui"];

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

const REGISTRY = "https://registry.example";
const PACKAGE_PATH = "/api/packages/Synthryn/generic/sytui-sdk/pinned/";

void test("refuses untrusted SDK locations before transmitting credentials", async () => {
  for (const [url, origin = REGISTRY] of [
    ["https://example.com/"],
    ["https://user:pass@registry.example" + PACKAGE_PATH],
    [REGISTRY + PACKAGE_PATH + "?token=x"],
    [REGISTRY + PACKAGE_PATH + "#x"],
    [REGISTRY + "/api/packages/Other/generic/sytui-sdk/v1/"],
    [REGISTRY + PACKAGE_PATH, ""],
    [REGISTRY + PACKAGE_PATH, "https://other.example"],
    [REGISTRY + PACKAGE_PATH, REGISTRY + "/"],
    [REGISTRY + ":8443" + PACKAGE_PATH],
    ["http://registry.example" + PACKAGE_PATH],
    ["http://registry.example" + PACKAGE_PATH, "http://registry.example"],
    ["https://api.github.com/repos/Other/sytui/releases/tags/v1"],
    ["https://api.github.com/repos/Synthryn/sypi/releases/tags/v1"],
    ["https://api.github.com/repos/Synthryn/sytui/releases/tags/v1?token=x"],
  ]) {
    await assert.rejects(
      downloadBundle(
        "unused",
        url,
        "synthetic",
        () => assert.fail("network must not run"),
        undefined,
        origin,
      ),
      /SDK bundle (?:URL must not|requires)/u,
      url + " " + origin,
    );
  }
  // Unset: GitHub releases only.
  await assert.rejects(
    downloadBundle("unused", REGISTRY + PACKAGE_PATH, "synthetic", () =>
      assert.fail("network must not run"),
    ),
    /SDK bundle requires/u,
  );
});

void test("refuses a changed Forgejo manifest and disables authenticated redirects", async () => {
  let calls = 0;
  await assert.rejects(
    downloadBundle(
      "unused",
      REGISTRY + PACKAGE_PATH,
      "synthetic",
      async (url, options) => {
        calls++;
        assert.equal(url.href, REGISTRY + PACKAGE_PATH + "manifest.json");
        assert.equal(options.redirect, "error");
        assert.equal(options.headers.Authorization, "Bearer synthetic");
        return new Response("{}");
      },
      undefined,
      REGISTRY,
    ),
    /manifest does not match/,
  );
  assert.equal(calls, 1);
});

// Workflow hygiene: exercise parsed configuration, not YAML spelling.
void test("the workflow retains bounded Linux checks", () => {
  const parse = createRequire(import.meta.url)("yaml").parse;
  const github = parse(
    readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8"),
  );
  assert.deepEqual(github.jobs.package.needs, ["history", "check"]);
  assert.deepEqual(github.jobs.check.needs, ["history"]);
  assert.deepEqual(github.jobs.gate.needs, [
    "history",
    "check",
    "package",
    "unit",
    "node-tests",
    "docs",
    "node-compat",
  ]);
  assert.equal(github.jobs.gate.if, "always()");
  assert.equal(Object.hasOwn(github.on, "pull_request"), true);
  assert.equal(Object.hasOwn(github.on, "workflow_dispatch"), true);
  assert.deepEqual(github.on.push.branches, ["dev", "staging", "master"]);
  // Affected-only dev pushes rely on a nightly full suite on the dev tip.
  assert.equal(github.on.schedule.length, 1);
  assert.equal(github.on.workflow_dispatch.inputs.tier.default, "dev");
  assert.deepEqual(github.on.workflow_dispatch.inputs.tier.options, ["dev", "staging", "master"]);
  assert.equal(github.permissions.contents, "read");
  assert.match(github.concurrency.group, /github[.]event[.]number/);
  const cancellation = github.concurrency["cancel-in-progress"];
  assert.match(cancellation, /event_name == 'push'.*refs\/heads\/dev/u);
  assert.match(cancellation, /event_name == 'pull_request'.*base_ref == 'dev'/u);
  assert.match(cancellation, /event_name == 'workflow_dispatch'.*inputs[.]tier == 'dev'/u);
  assert.doesNotMatch(cancellation, /staging|master/u);
  assert.equal(github.env.NODE_VERSION, "22.23.2");
  assert.equal(github.env.CARGO_BUILD_JOBS, "1");
  assert.equal(github.env.npm_config_jobs, "1");

  const jobs = Object.values(github.jobs);
  assert.equal(jobs.length, 8);
  assert.deepEqual(Object.keys(github.jobs).toSorted(), [
    "check",
    "docs",
    "gate",
    "history",
    "node-compat",
    "node-tests",
    "package",
    "unit",
  ]);
  // The unit job must never cut its lane steps short: their limits plus setup fit inside it.
  const laneSeconds = github.jobs.unit.steps
    .map((step) => /timeout --signal=TERM --kill-after=10s (\d+)s/u.exec(step.run ?? "")?.[1])
    .filter((seconds) => seconds !== undefined)
    .reduce((sum, seconds) => sum + Number(seconds), 0);
  assert.equal(laneSeconds, 1800);
  assert.ok(github.jobs.unit["timeout-minutes"] * 60 >= laneSeconds + 300);
  for (const job of jobs) {
    assert.equal(job["runs-on"], "ubuntu-24.04");
    assert.ok(job["timeout-minutes"] <= (job === github.jobs.unit ? 40 : 20));
    // Only the engine-range job fans out.
    if (job !== github.jobs["node-compat"]) assert.equal(job.strategy?.matrix, undefined);
    assert.equal(
      job.steps.some((step) => step.uses?.includes("/cache@")),
      false,
    );
  }
  for (const jobName of [
    "history",
    "check",
    "package",
    "unit",
    "node-tests",
    "docs",
    "node-compat",
  ]) {
    const checkout = github.jobs[jobName].steps.find((step) =>
      step.uses?.startsWith("actions/checkout@"),
    );
    assert.equal(checkout.uses, "actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683");
    assert.equal(checkout.with["persist-credentials"], false);
  }

  assert.ok(findNamed(github, "history", "validate actual pull request history").run);
  assert.equal(github.jobs.check.outputs.tier, "${{ steps.tier.outputs.tier }}");
  assert.match(findNamed(github, "check", "select fixed branch tier").run, /PR_BASE_REF/u);
  assert.match(findNamed(github, "check", "select fixed branch tier").run, /EVENT_REF/u);
  assert.match(findNamed(github, "check", "select fixed branch tier").run, /REQUESTED_TIER/u);
  assert.equal(
    findNamed(github, "check", "verify fixed branch tier routing").run,
    "timeout --signal=TERM 240s node --test --test-concurrency=1 --test-timeout=300000 tests/unit/scripts/ci-tier.test.mjs tests/unit/scripts/install-git-hooks.test.mjs tests/unit/scripts/affected-tests.test.mjs tests/unit/scripts/ci-profiles.test.mjs tests/unit/scripts/ci-test-summary.test.mjs tests/unit/scripts/start.test.mjs tests/unit/scripts/catalog-drift.test.mjs",
  );
  assert.ok(findNamed(github, "check", "prepare the pinned private SDK bundle").run);
  assert.equal(findRun(github, "check", "pnpm run check").run, "pnpm run check");
  assert.match(github.jobs.package.if, /needs[.]check[.]outputs[.]tier != 'dev'/u);
  for (const name of [
    "run maintained protocol and measurement tests",
    "run cross-layer integration journeys",
    "run workflow impact, kill, migration and history journeys",
    "run plugin management, presentation and journal boundaries",
    "run plugin and permission boundaries",
    "run notifications protocol and policy boundaries",
    "run notifications installed SDK consumer",
    "run subagent persistence scheduling and managed package boundaries",
    "verify exact selected-test isolation",
    "build private package",
    "prepare the notifications local SDK and archive",
    "qualify packed runtime closure and installed client",
  ]) {
    assert.ok(findNamed(github, "package", name).run);
    assert.equal(
      github.jobs.check.steps.some((step) => step.name === name),
      false,
    );
  }
  const selections = github.jobs.package.steps.filter((step) =>
    step.run?.startsWith("node scripts/test.mjs "),
  );
  assert.equal(selections.length, 10);
  for (const step of selections) {
    assert.match(step.run, /--process-scope group/u);
    assert.match(step.run, /--deadline-ms 120000/u);
    assert.match(step.run, /--external-inputs "\$RUNNER_TEMP\/sypi-vitest-inputs.json"/u);
  }
  assert.ok(findNamed(github, "package", "prepare clean pinned dependencies").run);
});

void test("prepared ordinary closure excludes bundled dependencies and native artifacts", async () => {
  const workflow = createRequire(import.meta.url)("yaml").parse(
    readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8"),
  );
  const directory = await mkdtemp(join(tmpdir(), "sypi-ci-inputs-"));
  async function file(path, content = "export {};") {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  }
  try {
    await mkdir(join(directory, "scripts"));
    await copyFile(
      new URL("../../../scripts/test-inputs.mjs", import.meta.url),
      join(directory, "scripts/test-inputs.mjs"),
    );
    // The script reads the workflow's selections and the tests they name.
    const workflowText = readFileSync(
      new URL("../../../.github/workflows/ci.yml", import.meta.url),
      "utf8",
    );
    await file(".github/workflows/ci.yml", workflowText);
    for (const [, selected] of workflowText.matchAll(
      /--files ((?:tests|apps|packages|plugins)\/\S+)/gu,
    ))
      await file(selected, readFileSync(new URL(`../../../${selected}`, import.meta.url), "utf8"));
    await file("node_modules/vitest/dist/index.js");
    // pnpm layout: the top-level tar is a link into its store directory.
    const tarStore = "node_modules/.pnpm/tar@8.1.12/node_modules";
    for (const name of [
      "node_modules/yaml",
      "node_modules/eventsource-parser",
      "node_modules/smol-toml",
      `${tarStore}/tar`,
    ]) {
      await file(`${name}/index.js`);
      await file(`${name}/package.json`, "{}");
      await file(`${name}/unused.node`, "native");
    }
    await symlink(join(directory, tarStore, "tar"), join(directory, "node_modules/tar"));
    const installed = "plugins/notifications/node_modules/@synthryn/sypi";
    await file(`${installed}/package.json`, "{}");
    for (const name of ["protocol", "host", "contributions"])
      await file(`${installed}/dist/packages/plugin-sdk/src/${name}.js`);
    for (const name of [
      "session-contract",
      "public-session-contract",
      "rpc-envelope",
      "plugin-host-contract",
      "plugin-hooks-contract",
      "plugin-contribution-contract",
      "plugin-contribution-snapshot",
    ])
      await file(`${installed}/dist/packages/protocol/src/${name}.js`);
    for (let index = 0; index < 5001; index++)
      await file(`${installed}/node_modules/unrelated/${index}.js`);
    await file("plugins/notifications/dist/main.js");
    await file("plugins/notifications/dist/main.js.map", "{}");
    for (const packageName of [
      "goal",
      "memory",
      "plan",
      "subagents",
      "search-fetch",
      "reducer",
      "code-intelligence",
    ]) {
      const installedPackage = `plugins/${packageName}/node_modules/@synthryn/sypi`;
      await file(`${installedPackage}/package.json`, "{}");
      await file(`${installedPackage}/dist/packages/plugin-sdk/src/protocol.js`);
      await file(`${installedPackage}/dist/packages/protocol/src/rpc-envelope.js`);
      await file(`plugins/${packageName}/dist/main.js`);
      await file(`${installedPackage}/node_modules/unrelated/ignored.js`);
      await file(`plugins/${packageName}/dist/ignored.node`, "native");
    }
    for (const packageName of [
      "goal",
      "memory",
      "plan",
      "notifications",
      "code-intelligence",
      "subagents",
      "search-fetch",
      "reducer",
    ]) {
      await file(`plugins/${packageName}/sypi-plugin.json`, "{}");
      await file(`plugins/${packageName}/plugin-manifest.json`, "{}");
      await file(`.cache/catalog/sypi-${packageName}-0.1.0.tgz`, "reviewed archive");
    }
    await file("plugins/reducer/node_modules/@synthryn/sypi/dist/packages/plugin-sdk/src/hooks.js");
    await file(
      "plugins/reducer/node_modules/@synthryn/sypi/dist/packages/protocol/src/result-projection-contract.d.ts",
      "export interface Projection {}",
    );
    for (const packageName of ["notifications", "plan", "subagents", "search-fetch"])
      await file(`plugins/${packageName}/sypi-${packageName}-0.1.0.tgz`, "reviewed archive");
    await file(
      "catalog/packages.json",
      JSON.stringify({
        packages: [
          "goal",
          "memory",
          "plan",
          "notifications",
          "code-intelligence",
          "subagents",
          "search-fetch",
          "reducer",
        ].map((id) => ({ id, version: "0.1.0" })),
      }),
    );
    await file("plugins/code-intelligence/node_modules/typescript/package.json", "{}");
    await file("plugins/code-intelligence/node_modules/typescript/lib/typescript.js");
    await file("plugins/code-intelligence/node_modules/web-tree-sitter/web-tree-sitter.js");
    await file(
      "plugins/code-intelligence/node_modules/typescript/lib/lib.es2022.d.ts",
      "declare const example: string;",
    );
    const result = spawnSync(
      "bash",
      ["-euc", findNamed(workflow, "package", "prepare the selected runner input").run],
      {
        cwd: directory,
        env: { ...process.env, RUNNER_TEMP: directory },
        encoding: "utf8",
        timeout: 60_000,
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const inputs = JSON.parse(await readFile(join(directory, "sypi-vitest-inputs.json"), "utf8"));
    assert.ok(inputs.length > 0 && inputs.length <= 5000);
    assert.equal(new Set(inputs.map(({ id }) => id)).size, inputs.length);
    assert.ok(inputs.some(({ id }) => id.endsWith("/plugin-sdk/src/protocol.js")));
    assert.ok(inputs.some(({ id }) => id.endsWith("/notifications/dist/main.js")));
    assert.ok(inputs.some(({ id }) => id.endsWith("/plan/dist/main.js")));
    assert.ok(inputs.some(({ id }) => id.endsWith("/subagents/dist/main.js")));
    assert.ok(inputs.some(({ id }) => id.endsWith("/search-fetch/dist/main.js")));
    assert.ok(inputs.some(({ id }) => id.endsWith("/web-tree-sitter/web-tree-sitter.js")));
    assert.ok(inputs.some(({ id }) => id.endsWith("/smol-toml/index.js")));
    // Plugins with selected tests pin their SDK copy; goal and memory only their child files.
    for (const id of ["search-fetch", "reducer", "code-intelligence", "plan", "subagents"])
      assert.ok(
        inputs.some(({ id: input }) =>
          input.endsWith(
            `/${id}/node_modules/@synthryn/sypi/dist/packages/protocol/src/rpc-envelope.js`,
          ),
        ),
        id,
      );
    for (const id of ["goal", "memory"]) {
      assert.ok(
        !inputs.some(({ id: input }) => input.includes(`/${id}/node_modules/@synthryn/sypi/dist/`)),
      );
      assert.ok(inputs.some(({ id: input }) => input.endsWith(`/${id}/dist/main.js`)));
    }
    assert.ok(inputs.some(({ id }) => id.endsWith("/lib.es2022.d.ts")));
    assert.ok(inputs.some(({ id }) => id.endsWith(`/${tarStore}/tar/index.js`)));
    assert.ok(
      !inputs.some(({ id }) => id.includes("/node_modules/tar/") && !id.includes("/.pnpm/")),
    );
    assert.ok(inputs.some(({ id }) => id.endsWith("/.cache/catalog/sypi-search-fetch-0.1.0.tgz")));
    // Every plugin archive a selected test reads is packed by an earlier package step.
    const steps = workflow.jobs.package.steps;
    const closureStep = steps.findIndex(
      (step) => step.name === "prepare the selected runner input",
    );
    const packed = inputs.flatMap(
      ({ id }) => /\/plugins\/([a-z0-9-]+)\/sypi-\1-0\.1\.0\.tgz$/u.exec(id)?.[1] ?? [],
    );
    assert.deepEqual(packed.toSorted(), ["notifications", "plan", "search-fetch", "subagents"]);
    for (const id of packed)
      assert.ok(
        steps
          .slice(0, closureStep)
          .some(
            (step) =>
              step["working-directory"] === `plugins/${id}` && step.run?.includes("pnpm run pack"),
          ),
        id,
      );
    assert.ok(inputs.some(({ id }) => id.endsWith("/reducer/dist/main.js")));
    assert.ok(
      inputs.some(({ id }) =>
        id.endsWith("/reducer/node_modules/@synthryn/sypi/dist/packages/plugin-sdk/src/hooks.js"),
      ),
    );
    assert.ok(inputs.some(({ id }) => id.endsWith("/result-projection-contract.d.ts")));
    assert.ok(inputs.some(({ id }) => id.endsWith("/.cache/catalog/sypi-reducer-0.1.0.tgz")));
    assert.ok(inputs.length > 0, "bundle inputs were recorded");
    for (const input of inputs) {
      assert.doesNotMatch(input.id, /\.node$|\/unrelated\/|\.map$/u);
      assert.equal(
        input.sha256,
        createHash("sha256")
          .update(await readFile(input.id))
          .digest("hex"),
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("PR concurrency groups do not collide after a cross-base retarget", () => {
  const parse = createRequire(import.meta.url)("yaml").parse;
  const github = parse(
    readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8"),
  );
  const group = github.concurrency.group;
  const baseRef = "${{ github.base_ref || 'no-base' }}";

  assert.match(group, /github[.]event[.]number \|\| github[.]ref/u);
  assert.match(group, /inputs[.]tier/u);
  assert.ok(group.includes(baseRef));
  assert.notEqual(group.replace(baseRef, "staging"), group.replace(baseRef, "dev"));
});

void test("downloads an authenticated pinned Forgejo bundle into a new directory", async () => {
  const bundle = makeBundleFixture();
  const directory = await mkdtemp(join(tmpdir(), "sypi-ci-bundle-"));
  const paths = [];
  try {
    await downloadBundle(
      directory,
      REGISTRY + PACKAGE_PATH,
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
      REGISTRY,
    );
    assert.deepEqual(paths, [
      PACKAGE_PATH + "manifest.json",
      ...bundle.packages.map((entry) => PACKAGE_PATH + entry.archive.slice("packages/".length)),
    ]);
    assert.equal(
      await readFile(join(directory, "manifest.json"), "utf8"),
      bundle.manifest.toString("utf8"),
    );
    assert.equal(
      await readFile(join(directory, "manifest.json.sha256"), "utf8"),
      bundle.digest + "  manifest.json\n",
    );
    assert.ok(bundle.packages.length > 0, "bundle lists packages");
    for (const entry of bundle.packages) {
      assert.equal(await readFile(join(directory, entry.archive), "utf8"), "fixture archive");
    }

    await assert.rejects(
      downloadBundle(
        join(directory, "oversized"),
        REGISTRY + PACKAGE_PATH,
        "synthetic",
        async (url) =>
          new Response(
            url.pathname.endsWith("manifest.json") ? bundle.manifest : "oversized fixture archive",
          ),
        bundle.digest,
        REGISTRY,
      ),
      /exceeds pinned size/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("downloads private GitHub release assets without forwarding API credentials", async () => {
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
    assert.ok(bundle.packages.length > 0, "bundle lists packages");
    for (const entry of bundle.packages) {
      assert.equal(await readFile(join(directory, entry.archive), "utf8"), "fixture archive");
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("rejects untrusted GitHub asset redirects before making a second request", async () => {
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
