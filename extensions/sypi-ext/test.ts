import { mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@synthryn/sypi-coding-agent";
import { beforeEach, describe, expect, it } from "vitest";
import { readProfile, type ToggleGate, writeProfile } from "../../core/profile.ts";
import { resetStateCache } from "../../core/state.ts";
import { settingsPath, sweepTranspileCache, transpileCacheDir } from "../../core/paths.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import {
  declarationRefusal,
  editInstallList,
  entrySource,
  gatedOffInstalls,
  gateNamesFor,
  isInstalled,
  isRemoteSource,
  looksLikeSource,
  productRoot,
  readIndex,
  readInstallList,
  recordChoice,
  seedIndex,
} from "./catalog.ts";
import { gateWarning, registerExt, transpileCacheMb } from "./index.ts";

/** Run `/ext` with a scripted command ctx: `reload` stubbed and counted. */
async function runExt(h: Harness, args: string, overlay?: string): Promise<{ reloads: number }> {
  const command = h.commands.get("ext");
  if (command === undefined) throw new Error("ext command not registered");
  let reloads = 0;
  const base = h.ctx as unknown as Record<string, unknown>;
  const ctx = {
    ...base,
    reload: (): Promise<void> => {
      reloads += 1;
      return Promise.resolve();
    },
    ui: {
      ...(base["ui"] as Record<string, unknown>),
      custom: (): Promise<string | undefined> => Promise.resolve(overlay),
    },
  } as unknown as ExtensionContext;
  await command.handler(args, ctx);
  return { reloads };
}

function installedSources(): string[] {
  const list = readInstallList();
  return list === undefined ? [] : [...list.sources];
}

describe("sypi-ext index", () => {
  beforeEach(() => {
    resetStateCache();
  });

  it("reads the bundled index and resolves a bundled entry to a real directory", () => {
    createHarness();
    const index = readIndex(process.cwd());
    expect(index.extensions.length).toBeGreaterThan(0);
    for (const entry of index.extensions) {
      const source = entrySource(entry);
      expect(source.startsWith(productRoot())).toBe(true);
      expect(declarationRefusal(source)).toBeUndefined();
    }
  });

  it("seeds the global copy once and leaves a user's edits alone", () => {
    const h = createHarness();
    const target = join(h.home, "sypi", "ext", "index.json");
    seedIndex();
    writeFileSync(target, JSON.stringify({ version: 1, extensions: [] }));
    seedIndex();
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ version: 1, extensions: [] });
  });

  it("lets the global copy win over the bundle", () => {
    const h = createHarness();
    mkdirSync(join(h.home, "sypi", "ext"), { recursive: true });
    writeFileSync(
      join(h.home, "sypi", "ext", "index.json"),
      JSON.stringify({
        version: 1,
        extensions: [
          {
            name: "local",
            extension: "sypi-local",
            summary: "an entry only the global copy knows",
            extensionApi: ">=0.1",
            source: { kind: "remote", spec: "git:example.invalid/user/repo" },
          },
        ],
      }),
    );
    expect(readIndex(h.cwd).extensions.map((e) => e.name)).toEqual(["local"]);
  });

  it("ignores a malformed layer rather than failing the session", () => {
    const h = createHarness();
    mkdirSync(join(h.home, "sypi", "ext"), { recursive: true });
    writeFileSync(join(h.home, "sypi", "ext", "index.json"), "{ not json");
    expect(readIndex(h.cwd).extensions.length).toBeGreaterThan(0);
  });
});

describe("sypi-ext source parsing", () => {
  it("separates fetched sources from on-disk ones", () => {
    expect(isRemoteSource("git:github.com/user/repo")).toBe(true);
    expect(isRemoteSource("npm:@scope/pkg@1.0.0")).toBe(true);
    expect(isRemoteSource("https://example.invalid/user/repo")).toBe(true);
    expect(isRemoteSource("/opt/thing")).toBe(false);
  });

  it("accepts a source spec or a path, and nothing else", () => {
    expect(looksLikeSource("git:github.com/user/repo")).toBe(true);
    expect(looksLikeSource("./local")).toBe(true);
    expect(looksLikeSource("/abs/local")).toBe(true);
    expect(looksLikeSource("mysql")).toBe(false);
  });
});

describe("sypi-ext install list", () => {
  beforeEach(() => {
    resetStateCache();
  });

  it("adds and drops one source, leaving every other setting untouched", () => {
    createHarness();
    writeFileSync(settingsPath(), JSON.stringify({ theme: "maple", packages: ["npm:keep-me"] }));
    expect(editInstallList("/opt/thing", true)).toBe("added");
    expect(editInstallList("/opt/thing", true)).toBe("unchanged");
    expect(installedSources()).toEqual(["npm:keep-me", "/opt/thing"]);
    expect(editInstallList("/opt/thing", false)).toBe("removed");
    expect(editInstallList("/opt/thing", false)).toBe("unchanged");
    const settings = JSON.parse(readFileSync(settingsPath(), "utf8")) as Record<string, unknown>;
    expect(settings["theme"]).toBe("maple");
    expect(settings["packages"]).toEqual(["npm:keep-me"]);
  });

  it("refuses to touch an unreadable settings file", () => {
    createHarness();
    writeFileSync(settingsPath(), "{ not json");
    expect(editInstallList("/opt/thing", true)).toBeUndefined();
    expect(readInstallList()).toBeUndefined();
  });

  it("counts a filter-object entry as installed", () => {
    createHarness();
    writeFileSync(
      settingsPath(),
      JSON.stringify({ packages: [{ source: "/opt/thing", extensions: [] }] }),
    );
    const list = readInstallList();
    expect(list).toBeDefined();
    expect(list !== undefined && isInstalled(list, "/opt/thing")).toBe(true);
  });
});

describe("sypi-ext declaration", () => {
  it("refuses a directory that declares no range, and states the remedy", () => {
    const h = createHarness();
    const dir = join(h.home, "undeclared");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", pi: { extensions: [] } }));
    expect(declarationRefusal(dir)).toContain('add "extensionApi"');
  });

  it("refuses a directory with no manifest at all", () => {
    const h = createHarness();
    const dir = join(h.home, "bare");
    mkdirSync(dir, { recursive: true });
    expect(declarationRefusal(dir)).toContain("has no package.json");
  });

  it("accepts a directory that declares a range", () => {
    const h = createHarness();
    const dir = join(h.home, "declared");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "x", pi: { extensionApi: ">=0.1", extensions: ["index.ts"] } }),
    );
    expect(declarationRefusal(dir)).toBeUndefined();
  });
});

describe("sypi-ext command", () => {
  beforeEach(() => {
    resetStateCache();
  });

  it("installs by index name and reloads so the host picks it up", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads } = await runExt(h, "install mysql");
    expect(reloads).toBe(1);
    expect(installedSources()).toEqual([join(productRoot(), "extensions/sypi-mysql")]);
    expect(h.notifications.at(-1)?.level).toBe("info");
  });

  it("installs by plain source, with no index entry involved", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, "install git:github.com/user/repo@v1");
    expect(installedSources()).toEqual(["git:github.com/user/repo@v1"]);
  });

  it("removes what it installed", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, "install mysql");
    await runExt(h, "remove mysql");
    expect(installedSources()).toEqual([]);
  });

  it("warns on an unknown name instead of installing it as a source", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads } = await runExt(h, "install nope");
    expect(reloads).toBe(0);
    expect(installedSources()).toEqual([]);
    expect(h.notifications.at(-1)?.level).toBe("warning");
  });

  it("warns on a verb it does not know", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, "frobnicate mysql");
    expect(h.notifications.at(-1)?.message).toContain("does not know");
  });

  it("toggles the row the board returns", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads } = await runExt(h, "", "swagger");
    expect(reloads).toBe(1);
    expect(installedSources()).toEqual([join(productRoot(), "extensions/sypi-swagger")]);
  });

  it("does nothing when the board is dismissed", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    const { reloads } = await runExt(h, "");
    expect(reloads).toBe(0);
    expect(installedSources()).toEqual([]);
  });

  it("reports an unreadable install list rather than clobbering it", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), "{ not json");
    await h.load(registerExt);
    await runExt(h, "");
    expect(h.notifications.at(-1)?.level).toBe("error");
    expect(readFileSync(settingsPath(), "utf8")).toBe("{ not json");
  });
});

/** Give the active profile an extension gate, then read back what it holds. */
function withGate(gate: ToggleGate): void {
  writeProfile({ name: "personal", extensions: gate });
}

function gateNow(): ToggleGate | undefined {
  return readProfile("personal")?.extensions;
}

describe("sypi-ext gate bookkeeping", () => {
  beforeEach(() => {
    resetStateCache();
  });

  it("names the gate entries a source contributes", () => {
    createHarness();
    expect(gateNamesFor(join(productRoot(), "extensions/sypi-mysql"), process.cwd())).toEqual([
      "sypi-mysql",
    ]);
    expect(gateNamesFor("git:github.com/user/repo", process.cwd())).toEqual([]);
  });

  it("adds an installed extension to a whitelist that predates it", () => {
    const h = createHarness();
    withGate({ enabled: ["sypi-profile"] });
    expect(recordChoice("sypi-mysql", true, h.cwd)).toBe("enabled");
    expect(gateNow()?.enabled).toEqual(["sypi-mysql", "sypi-profile"]);
  });

  it("clears a stale blacklist entry on install", () => {
    const h = createHarness();
    withGate({ disabled: ["sypi-mysql"] });
    expect(recordChoice("sypi-mysql", true, h.cwd)).toBe("enabled");
    expect(gateNow()?.disabled).toEqual([]);
  });

  it("leaves a gate that already allows the extension alone", () => {
    const h = createHarness();
    withGate({ disabled: ["sypi-web"] });
    expect(recordChoice("sypi-mysql", true, h.cwd)).toBe("untouched");
    expect(gateNow()?.disabled).toEqual(["sypi-web"]);
  });

  it("invents no gate for a profile that has none", () => {
    const h = createHarness();
    writeProfile({ name: "personal" });
    expect(recordChoice("sypi-mysql", true, h.cwd)).toBe("untouched");
    expect(gateNow()).toBeUndefined();
  });

  it("forgets the name on removal rather than disabling it", () => {
    const h = createHarness();
    withGate({ enabled: ["sypi-mysql", "sypi-profile"] });
    expect(recordChoice("sypi-mysql", false, h.cwd)).toBe("forgotten");
    expect(gateNow()?.enabled).toEqual(["sypi-profile"]);
  });

  it("leaves no blacklist residue that would bite on reinstall", () => {
    const h = createHarness();
    withGate({ disabled: [] });
    recordChoice("sypi-mysql", false, h.cwd);
    expect(gateNow()?.disabled).toEqual([]);
    expect(recordChoice("sypi-mysql", true, h.cwd)).toBe("untouched");
  });

  it("says so in the receipt when installing wrote to the gate", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
    withGate({ enabled: ["sypi-profile"] });
    await h.load(registerExt);
    await runExt(h, "install mysql");
    expect(h.notifications.at(-1)?.message).toContain("enabled sypi-mysql in this profile");
    expect(gateNow()?.enabled).toContain("sypi-mysql");
  });

  it("keeps the receipt quiet when no gate edit was needed", async () => {
    const h = createHarness();
    writeFileSync(settingsPath(), JSON.stringify({}));
    await h.load(registerExt);
    await runExt(h, "install mysql");
    expect(h.notifications.at(-1)?.message).not.toContain("enabled");
  });
});

describe("sypi-ext startup warning", () => {
  beforeEach(() => {
    resetStateCache();
  });

  it("names an install a whitelist is hiding, and explains why", () => {
    const h = createHarness();
    writeFileSync(
      settingsPath(),
      JSON.stringify({ packages: [join(productRoot(), "extensions/sypi-mysql")] }),
    );
    withGate({ enabled: ["sypi-profile"] });
    expect(gatedOffInstalls(h.cwd).names).toEqual(["sypi-mysql"]);
    const warning = gateWarning(h.cwd);
    expect(warning).toContain("sypi-mysql");
    expect(warning).toContain("whitelist");
  });

  it("explains a blacklist differently, since the user named the thing", () => {
    const h = createHarness();
    writeFileSync(
      settingsPath(),
      JSON.stringify({ packages: [join(productRoot(), "extensions/sypi-mysql")] }),
    );
    withGate({ disabled: ["sypi-mysql"] });
    expect(gateWarning(h.cwd)).toContain("this profile disables them");
  });

  it("stays silent when every install is running", () => {
    const h = createHarness();
    writeFileSync(
      settingsPath(),
      JSON.stringify({ packages: [join(productRoot(), "extensions/sypi-mysql")] }),
    );
    withGate({ enabled: ["sypi-mysql"] });
    expect(gateWarning(h.cwd)).toBeUndefined();
  });

  it("warns on session start, not only on demand", async () => {
    const h = createHarness();
    writeFileSync(
      settingsPath(),
      JSON.stringify({ packages: [join(productRoot(), "extensions/sypi-swagger")] }),
    );
    withGate({ enabled: ["sypi-profile"] });
    await h.load(registerExt);
    await h.emit("session_start", {});
    expect(h.notifications.at(-1)?.level).toBe("warning");
    expect(h.notifications.at(-1)?.message).toContain("sypi-swagger");
  });
});

/** Write `mb` megabytes into the transpile cache under `name`, aged `ageDays`. */
function cacheEntry(name: string, mb: number, ageDays: number): string {
  const dir = transpileCacheDir();
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, "x".repeat(mb * 1024 * 1024));
  const when = new Date(Date.now() - ageDays * 86_400_000);
  utimesSync(file, when, when);
  return file;
}

describe("sypi-ext transpile cache", () => {
  beforeEach(() => {
    resetStateCache();
  });

  it("leaves a cache under the bound alone", () => {
    createHarness();
    cacheEntry("a.mjs", 1, 30);
    cacheEntry("b.mjs", 1, 1);
    expect(sweepTranspileCache(8)).toEqual([]);
    expect(readdirSync(transpileCacheDir()).toSorted()).toEqual(["a.mjs", "b.mjs"]);
  });

  it("trims back under the bound, oldest write first", () => {
    createHarness();
    cacheEntry("oldest.mjs", 2, 90);
    cacheEntry("older.mjs", 2, 30);
    cacheEntry("newest.mjs", 2, 0);
    expect(sweepTranspileCache(5)).toEqual(["oldest.mjs"]);
    expect(readdirSync(transpileCacheDir()).toSorted()).toEqual(["newest.mjs", "older.mjs"]);
  });

  it("keeps everything at 0, and never throws on a cache that is not there", () => {
    createHarness();
    cacheEntry("a.mjs", 2, 90);
    expect(sweepTranspileCache(0)).toEqual([]);
    expect(sweepTranspileCache(-1)).toEqual([]);
    rmSync(transpileCacheDir(), { recursive: true, force: true });
    expect(sweepTranspileCache(1)).toEqual([]);
  });

  it("takes the bound from the profile, defaulting to 32", () => {
    const h = createHarness();
    expect(transpileCacheMb(h.cwd)).toBe(32);
    writeProfile({ name: "personal", ext: { transpileCacheMb: 4 } });
    expect(transpileCacheMb(h.cwd)).toBe(4);
    writeProfile({ name: "personal", ext: { transpileCacheMb: -1 } });
    expect(transpileCacheMb(h.cwd)).toBe(32);
  });

  it("sweeps after session start rather than during it", async () => {
    const h = createHarness();
    writeProfile({ name: "personal", ext: { transpileCacheMb: 1 } });
    cacheEntry("stale.mjs", 2, 90);
    await h.load(registerExt);
    await h.emit("session_start", {});
    expect(readdirSync(transpileCacheDir())).toEqual(["stale.mjs"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readdirSync(transpileCacheDir())).toEqual([]);
  });
});
