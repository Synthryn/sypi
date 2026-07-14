import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { install } from "../src/cli/install.ts";
import {
  installDeps,
  readCatalog,
  readManifest,
  writeManifest,
  type CliEnv,
} from "../src/cli/lib.ts";
import { sync, syncCommand } from "../src/cli/sync.ts";
import { uninstall } from "../src/cli/uninstall.ts";

function fixtureCatalog(betaReady: boolean): string {
  return JSON.stringify({
    core: { path: "core", installTo: "jardopi/core" },
    extensions: [
      { name: "jardopi-alpha", tier: 1, ready: true },
      { name: "jardopi-beta", tier: 2, ready: betaReady },
      { name: "jardopi-wip", tier: 3, ready: false },
    ],
  });
}

function makeEnv(): CliEnv {
  const repoRoot = mkdtempSync(join(tmpdir(), "jardopi-repo-"));
  writeFileSync(join(repoRoot, "extensions.json"), fixtureCatalog(true));
  mkdirSync(join(repoRoot, "core"));
  writeFileSync(join(repoRoot, "core", "index.ts"), "export const core = 1;\n");
  for (const name of ["jardopi-alpha", "jardopi-beta", "jardopi-wip"]) {
    mkdirSync(join(repoRoot, "extensions", name), { recursive: true });
    writeFileSync(
      join(repoRoot, "extensions", name, "index.ts"),
      `import { jardopiHome } from "../../core/index.ts";\nexport default jardopiHome; // ${name}\n`,
    );
  }
  const agentDir = mkdtempSync(join(tmpdir(), "jardopi-agent-"));
  return { repoRoot, agentDir, yes: true };
}

/** makeEnv + a catalog where alpha declares a runtime dep pinned in package.json. */
function depsEnv(): CliEnv {
  const env = makeEnv();
  writeFileSync(
    join(env.repoRoot, "extensions.json"),
    JSON.stringify({
      core: { path: "core", installTo: "jardopi/core" },
      extensions: [
        { name: "jardopi-alpha", tier: 1, ready: true, deps: ["left-pad"] },
        { name: "jardopi-beta", tier: 2, ready: true },
      ],
    }),
  );
  writeFileSync(
    join(env.repoRoot, "package.json"),
    JSON.stringify({ name: "fixture", dependencies: { "left-pad": "^1.3.0" } }),
  );
  return env;
}

const neverRun = (): void => {
  throw new Error("npm should not run");
};

const fakeInstall = (_args: string[], cwd: string): void => {
  mkdirSync(join(cwd, "node_modules", "left-pad"), { recursive: true });
};

describe("installDeps", () => {
  it("writes the agent package.json and runs npm once for declared deps", () => {
    const env = depsEnv();
    const calls: Array<{ args: string[]; cwd: string }> = [];
    const run = (args: string[], cwd: string): void => {
      calls.push({ args, cwd });
      mkdirSync(join(cwd, "node_modules", "left-pad"), { recursive: true });
    };
    const catalog = readCatalog(env.repoRoot);
    expect(installDeps(env, catalog, ["jardopi-alpha"], run)).toEqual(["left-pad"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.cwd).toBe(env.agentDir);
    expect(calls[0]?.args[0]).toBe("install");
    const pkg = JSON.parse(readFileSync(join(env.agentDir, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    expect(pkg.dependencies).toEqual({ "left-pad": "^1.3.0" });
    // already satisfied → npm not invoked again
    expect(installDeps(env, catalog, ["jardopi-alpha"], run)).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("preserves machine-local package.json keys when rewriting", () => {
    const env = depsEnv();
    writeFileSync(
      join(env.agentDir, "package.json"),
      JSON.stringify({ allowScripts: { "some-pkg@1.0.0": true }, dependencies: {} }),
    );
    const catalog = readCatalog(env.repoRoot);
    expect(installDeps(env, catalog, ["jardopi-alpha"], fakeInstall)).toEqual(["left-pad"]);
    const pkg = JSON.parse(readFileSync(join(env.agentDir, "package.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(pkg["allowScripts"]).toEqual({ "some-pkg@1.0.0": true });
    expect(pkg["dependencies"]).toEqual({ "left-pad": "^1.3.0" });
  });

  it("no-ops when no installed extension declares deps", () => {
    const env = depsEnv();
    const catalog = readCatalog(env.repoRoot);
    expect(installDeps(env, catalog, ["jardopi-beta"], neverRun)).toEqual([]);
    expect(existsSync(join(env.agentDir, "package.json"))).toBe(false);
  });

  it("throws when a declared dep is missing from repo dependencies", () => {
    const env = depsEnv();
    writeFileSync(join(env.repoRoot, "package.json"), JSON.stringify({ name: "fixture" }));
    const catalog = readCatalog(env.repoRoot);
    expect(() => installDeps(env, catalog, ["jardopi-alpha"])).toThrow(/not in package.json/);
  });
});

describe("jardopi CLI", () => {
  it("install copies core + ready extensions, seeds profiles, writes manifest", async () => {
    const env = makeEnv();
    const result = await install(env);
    expect(result.core).toBe(true);
    expect(result.installed.toSorted()).toEqual(["jardopi-alpha", "jardopi-beta"]);
    expect(existsSync(join(env.agentDir, "jardopi", "core", "index.ts"))).toBe(true);
    expect(existsSync(join(env.agentDir, "extensions", "jardopi-alpha", "index.ts"))).toBe(true);
    expect(existsSync(join(env.agentDir, "extensions", "jardopi-wip"))).toBe(false);
    // core import rewritten for the installed layout
    expect(
      readFileSync(join(env.agentDir, "extensions", "jardopi-alpha", "index.ts"), "utf8"),
    ).toContain('"../../jardopi/core/index.ts"');
    expect(existsSync(join(env.agentDir, "jardopi", "profiles", "personal.json"))).toBe(true);
    expect(existsSync(join(env.agentDir, "jardopi", "state.json"))).toBe(true);
    const manifest = readManifest(env);
    expect(Object.keys(manifest.extensions).toSorted()).toEqual(["jardopi-alpha", "jardopi-beta"]);
    const settings = JSON.parse(readFileSync(join(env.agentDir, "settings.json"), "utf8")) as {
      jardopi?: { extensions: string[] };
    };
    expect(settings.jardopi?.extensions).toEqual(["jardopi-alpha", "jardopi-beta"]);
    // idempotent second run
    const again = await install(env);
    expect(again.core).toBe(false);
  });

  it("install <ext> targets one ready extension; rejects unknown/unready", async () => {
    const env = makeEnv();
    const result = await install(env, "jardopi-alpha");
    expect(result.installed).toEqual(["jardopi-alpha"]);
    expect(existsSync(join(env.agentDir, "extensions", "jardopi-beta"))).toBe(false);
    await expect(install(env, "jardopi-wip")).rejects.toThrow(/not ready/);
    await expect(install(env, "nope")).rejects.toThrow(/unknown extension/);
  });

  it("sync updates changed, installs new, removes dropped, honors ignore", async () => {
    const env = makeEnv();
    await install(env);

    // changed extension content → updated
    writeFileSync(join(env.repoRoot, "extensions", "jardopi-alpha", "index.ts"), "// v2\n");
    let result = sync(env, { pull: false });
    expect(result.updated).toEqual(["jardopi-alpha"]);
    expect(
      readFileSync(join(env.agentDir, "extensions", "jardopi-alpha", "index.ts"), "utf8"),
    ).toBe("// v2\n");

    // beta flipped ready:false → removed (via syncCommand cleanup)
    writeFileSync(join(env.repoRoot, "extensions.json"), fixtureCatalog(false));
    await syncCommand(env, { pull: false });
    expect(existsSync(join(env.agentDir, "extensions", "jardopi-beta"))).toBe(false);
    expect(readManifest(env).extensions["jardopi-beta"]).toBeUndefined();

    // ignored extension never comes back
    writeFileSync(join(env.repoRoot, "extensions.json"), fixtureCatalog(true));
    const manifest = readManifest(env);
    manifest.ignore = ["jardopi-beta"];
    writeManifest(env, manifest);
    result = sync(env, { pull: false });
    expect(result.ignored).toEqual(["jardopi-beta"]);
    expect(existsSync(join(env.agentDir, "extensions", "jardopi-beta"))).toBe(false);

    // deleted install dir converges back
    rmSync(join(env.agentDir, "extensions", "jardopi-alpha"), { recursive: true });
    result = sync(env, { pull: false });
    expect(result.installed).toEqual(["jardopi-alpha"]);
  });

  it("install/sync converge deps without npm when already satisfied", async () => {
    const env = depsEnv();
    writeFileSync(
      join(env.agentDir, "package.json"),
      `${JSON.stringify({ name: "jardopi-agent-deps", private: true, dependencies: { "left-pad": "^1.3.0" } }, null, 2)}\n`,
    );
    mkdirSync(join(env.agentDir, "node_modules", "left-pad"), { recursive: true });
    const result = await install(env);
    expect(result.deps).toEqual([]);
    expect(sync(env, { pull: false }).deps).toEqual([]);
  });

  it("uninstall removes everything but preserves state by default", async () => {
    const env = makeEnv();
    await install(env);
    const result = await uninstall(env);
    expect(result.removed.toSorted()).toEqual(["jardopi-alpha", "jardopi-beta"]);
    expect(result.purgedState).toBe(false);
    expect(existsSync(join(env.agentDir, "extensions", "jardopi-alpha"))).toBe(false);
    expect(existsSync(join(env.agentDir, "jardopi", "core"))).toBe(false);
    expect(existsSync(join(env.agentDir, "jardopi", "profiles", "personal.json"))).toBe(true);
    const settings = JSON.parse(
      readFileSync(join(env.agentDir, "settings.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(settings["jardopi"]).toBeUndefined();
    await expect(uninstall(env, "jardopi-alpha")).rejects.toThrow(/not installed/);
  });
});
