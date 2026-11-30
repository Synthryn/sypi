import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { launch, commandEnv } from "../src/exec.ts";
import { Scanner, type Scan } from "../src/scan.ts";
import { cleanup, fakeNpm, NPM_AUDIT, project } from "./helpers.ts";

afterEach(cleanup);
const PACKAGE = JSON.stringify({ name: "app" });

const fakeManager = (name: string) =>
  `#!/bin/sh\necho "${name} $@" >> "$0.calls"\ncase "$1" in outdated) echo '{}' ;; *) echo '{}' ;; esac\n`;
const scanner = (root: string) => new Scanner(root);
const settings = (bin: string, more: Record<string, unknown> = {}) =>
  configuration({ path: [bin], ...more });
const ids = (scan: Scan) =>
  scan.ecosystems.flatMap((one) => one.items.map((item) => `${one.id}:${item.name}`));

describe("node", () => {
  it("runs the project's package manager, orders by advisory then jump, and attaches the audit", async () => {
    const { root, bin } = project({ "package.json": PACKAGE }, { npm: fakeNpm() });
    const scan = await scanner(root).scan(settings(bin));
    const node = scan.ecosystems[0];
    expect(node).toMatchObject({ id: "node", manager: "npm", status: "ok", source: "tool" });
    // lodash has an advisory (first), then major jumps by name, then minor.
    expect(node?.items.map((item) => `${item.name}:${item.jump}`)).toEqual([
      "lodash:patch",
      "react:major",
      "vitest:major",
      "@scope/pkg:minor",
    ]);
    expect(node?.items[0]?.advisories[0]?.title).toBe("Prototype Pollution in lodash");
    // minimist is flagged by the audit but is not behind: it stays available to the panel.
    expect([...(node?.advisories.keys() ?? [])].toSorted()).toEqual(["lodash", "minimist"]);
  });

  it("picks pnpm from the lockfile and yarn from the setting, running the matching commands", async () => {
    const { root, bin } = project(
      { "package.json": PACKAGE, "pnpm-lock.yaml": "" },
      { pnpm: fakeManager("pnpm"), yarn: fakeManager("yarn"), npm: fakeManager("npm") },
    );
    expect((await scanner(root).scan(settings(bin))).ecosystems[0]?.manager).toBe("pnpm");
    expect(
      (await scanner(root).scan(settings(bin, { packageManager: "yarn" }))).ecosystems[0]?.manager,
    ).toBe("yarn");
  });

  it("settings change the result: ignore, ecosystems and audit", async () => {
    const { root, bin } = project({ "package.json": PACKAGE }, { npm: fakeNpm() });
    const run = scanner(root);
    expect(
      ids(await run.scan(settings(bin, { ignore: ["react", "@scope/*"] }), { force: true })),
    ).toEqual(["node:lodash", "node:vitest"]);
    expect(
      (await run.scan(settings(bin, { ecosystems: ["go"] }), { force: true })).ecosystems,
    ).toEqual([]);
    const quiet = await run.scan(settings(bin, { audit: false }), { force: true });
    const items = quiet.ecosystems[0]?.items ?? [];
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.advisories.length === 0)).toBe(true);
  });

  it("reports a tool that failed with its own words instead of an empty list", async () => {
    const broken = fakeNpm('{"error":{"code":"ENOLOCK","summary":"no lockfile"}}');
    const { root, bin } = project({ "package.json": PACKAGE }, { npm: broken });
    const node = (await scanner(root).scan(settings(bin))).ecosystems[0];
    expect(node?.status).toBe("failed");
    expect(node?.note).toContain("npm outdated --json");
  });

  it("reuses a fresh scan, and scans again when forced or when a setting that shapes it changes", async () => {
    const counting = `#!/bin/sh\necho x >> "$0.count"\necho '{}'\n`;
    const { root, bin } = project({ "package.json": PACKAGE }, { npm: counting });
    const calls = () =>
      readFileSync(join(bin, "npm.count"), "utf8").split("\n").filter(Boolean).length;
    const run = scanner(root);
    const config = settings(bin, { audit: false });
    await run.scan(config);
    await run.scan(config);
    expect(calls()).toBe(1);
    await run.scan(config, { force: true });
    expect(calls()).toBe(2);
    await run.scan(settings(bin, { audit: false, ignore: ["x"] }));
    expect(calls()).toBe(3);
    run.invalidate();
    await run.scan(config);
    expect(calls()).toBe(4);
  });
});

describe("cargo", () => {
  const CARGO = '[package]\nname = "app"\n[dependencies]\nserde = "1.0"\ntokio = "1.2"\n';
  const NO_OUTDATED = `#!/bin/sh\necho "error: no such command: \\\`outdated\\\`" >&2\nexit 101\n`;

  it("asks crates.io when cargo outdated is not installed, and says so", async () => {
    const { root, bin } = project({ "Cargo.toml": CARGO }, { cargo: NO_OUTDATED });
    const asked: string[] = [];
    const scan = await scanner(root).scan(settings(bin), {
      registry: async (name) => {
        asked.push(name);
        return name === "serde" ? "1.0.214" : "1.2.0";
      },
    });
    expect(asked.toSorted()).toEqual(["serde", "tokio"]);
    const cargo = scan.ecosystems[0];
    expect(cargo).toMatchObject({ id: "cargo", source: "registry", status: "ok" });
    expect(
      cargo?.items.map((item) => `${item.name} ${item.current}->${item.latest} ${item.jump}`),
    ).toEqual(["serde 1.0->1.0.214 patch", "tokio 1.2->1.2.0 patch"]);
    expect(cargo?.note).toContain("asked crates.io for 2 crates");
  });

  it("stops at the first registry failure with the setup hint, and honours registryLookups and registryLimit", async () => {
    const { root, bin } = project({ "Cargo.toml": CARGO }, { cargo: NO_OUTDATED });
    const refused = await scanner(root).scan(settings(bin), {
      force: true,
      registry: () => Promise.reject(new Error("No destination covers it")),
    });
    expect(refused.ecosystems[0]).toMatchObject({ status: "failed" });
    expect(refused.ecosystems[0]?.note).toContain("No destination covers it");
    const off = await scanner(root).scan(settings(bin, { registryLookups: false }), {
      force: true,
    });
    expect(off.ecosystems[0]?.note).toContain("turned off");
    const asked: string[] = [];
    await scanner(root).scan(settings(bin, { registryLimit: 1 }), {
      force: true,
      registry: async (name) => {
        asked.push(name);
        return "9.0.0";
      },
    });
    expect(asked).toHaveLength(1);
  });

  it("uses cargo outdated and cargo audit when they exist", async () => {
    const cargo = `#!/bin/sh
case "$1" in
  outdated) echo '{"dependencies":[{"name":"serde","project":"1.0.1","compat":"1.0.9","latest":"2.0.0","kind":"Normal"}]}' ;;
  audit) echo '{"vulnerabilities":{"list":[{"advisory":{"id":"RUSTSEC-1","title":"Bad"},"package":{"name":"serde"}}]}}'; exit 1 ;;
esac
`;
    const { root, bin } = project({ "Cargo.toml": CARGO }, { cargo });
    const found = (await scanner(root).scan(settings(bin))).ecosystems[0];
    expect(found).toMatchObject({ source: "tool", status: "ok" });
    expect(found?.items[0]).toMatchObject({ name: "serde", jump: "major", wanted: "1.0.9" });
    expect(found?.items[0]?.advisories[0]?.title).toBe("RUSTSEC-1 Bad");
  });
});

describe("python and go", () => {
  it("pip list --outdated and go list -u -m, side by side", async () => {
    const pip = `#!/bin/sh\necho '[{"name":"requests","version":"2.28.0","latest_version":"3.0.0"}]'\n`;
    const go = `#!/bin/sh\necho '{"Path":"github.com/a/b","Version":"v1.0.0","Update":{"Version":"v1.0.1"}}'\n`;
    const { root, bin } = project(
      { "requirements.txt": "requests\n", "go.mod": "module app\n" },
      { pip, go },
    );
    const scan = await scanner(root).scan(settings(bin));
    expect(ids(scan)).toEqual(["python:requests", "go:github.com/a/b"]);
    expect(scan.ecosystems.map((one) => one.command.join(" "))).toEqual(["pip", "go"]);
  });

  it("a workspace with no project files has no ecosystems", async () => {
    const { root, bin } = project({ "README.md": "" });
    expect((await scanner(root).scan(settings(bin))).ecosystems).toEqual([]);
  });
});

describe("launch", () => {
  it("reports a program that is not installed apart from one that failed", async () => {
    const env = commandEnv(configuration(null));
    const options = { cwd: ".", env, timeoutMs: 5000, cap: 1000 };
    expect((await launch(["definitely-not-installed-tool-xyz"], options).done).missing).toBe(true);
    const failed = await launch(["sh", "-c", "echo out; echo err >&2; exit 3"], options).done;
    expect(failed).toMatchObject({ code: 3, stdout: "out\n", stderr: "err\n", missing: false });
  });

  it("keeps the end of long output, stops a slow command by timeout and by request", async () => {
    const env = commandEnv(configuration(null));
    const long = await launch(
      ["sh", "-c", "i=0; while [ $i -lt 500 ]; do echo line$i; i=$((i+1)); done"],
      {
        cwd: ".",
        env,
        timeoutMs: 5000,
        cap: 100,
      },
    ).done;
    expect(long.truncated).toBe(true);
    expect(long.stdout).toContain("line499");
    expect(long.stdout).not.toContain("line0\n");
    const slow = await launch(["sleep", "30"], { cwd: ".", env, timeoutMs: 100, cap: 100 }).done;
    expect(slow.timedOut).toBe(true);
    const handle = launch(["sleep", "30"], { cwd: ".", env, timeoutMs: 20000, cap: 100 });
    handle.stop();
    expect((await handle.done).stopped).toBe(true);
  });

  it("the audit output of a project is only read, never required: no audit tool, no advisories", async () => {
    const { root, bin } = project({ "package.json": PACKAGE }, { npm: fakeNpm("{}", "not json") });
    const node = (await scanner(root).scan(settings(bin))).ecosystems[0];
    expect(node?.status).toBe("ok");
    expect(node?.advisories.size).toBe(0);
    expect(NPM_AUDIT).toContain("lodash");
  });
});
