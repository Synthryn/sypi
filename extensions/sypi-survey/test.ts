/**
 * sypi-survey tests — real git repos in temp dirs, driven through the fake
 * `pi`/`ctx` harness. The walk reads `.git` directly, so these assert the
 * actual HEAD/mtime cache mechanism rather than a mock of it. All state lands
 * in the harness's injected temp state root, never the real `~/.sypi`.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { resetStateCache } from "../../core/state.ts";
import { writeProfile } from "../../core/profile.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import surveyExtension, { ensureSurvey, readSurveyConfig, surveyBlock } from "./index.ts";
import { estimateTokens, renderSurvey, SURVEY_MARKER } from "./render.ts";
import { readSurvey, surveyPath, writeSurvey } from "./store.ts";
import { computeSurvey, gitHead, stampRepos, surveyKey } from "./survey.ts";

function gitIn(repo: string, args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  gitIn(dir, ["init", "-q", "-b", "main"]);
  gitIn(dir, ["config", "user.email", "test@sypi"]);
  gitIn(dir, ["config", "user.name", "sypi test"]);
  gitIn(dir, ["config", "commit.gpgsign", "false"]);
  gitIn(dir, ["commit", "--allow-empty", "-q", "-m", "root"]);
}

function write(path: string, body: string): void {
  writeFileSync(path, body);
}

function packageJson(name: string, version: string, scripts: Record<string, string>): string {
  return JSON.stringify({ name, version, scripts }, null, 2);
}

/** A parent dir holding two sibling checkouts plus a non-repo dir. */
function makeMultiRepo(): { parent: string; node: string; rust: string } {
  const parent = mkdtempSync(join(tmpdir(), "sypi-survey-multi-"));
  const node = join(parent, "web-app");
  const rust = join(parent, "engine");
  initRepo(node);
  write(
    join(node, "package.json"),
    packageJson("web-app", "2.1.0", { format: "oxfmt --write .", lint: "oxlint", test: "vitest" }),
  );
  mkdirSync(join(node, "src", "components", "ui"), { recursive: true });
  mkdirSync(join(node, "node_modules", "junk"), { recursive: true });
  initRepo(rust);
  write(join(rust, "Cargo.toml"), '[package]\nname = "engine"\nversion = "0.4.2"\n');
  mkdirSync(join(rust, "src"), { recursive: true });
  for (let i = 0; i < 10; i += 1) mkdirSync(join(parent, "notes", `n${i}`), { recursive: true });
  return { parent, node, rust };
}

function survey(cwd: string): ReturnType<typeof computeSurvey> {
  const stamps = stampRepos(cwd);
  return computeSurvey(cwd, stamps, surveyKey(stamps));
}

describe("sypi-survey — repo discovery", () => {
  beforeEach(() => {
    resetStateCache();
  });

  it("lists every git root in a parent-of-repos layout with name@version", () => {
    const { parent } = makeMultiRepo();
    const data = survey(parent);
    expect(data.repos.map((repo) => repo.rel).toSorted()).toEqual(["engine", "web-app"]);

    const node = data.repos.find((repo) => repo.rel === "web-app");
    expect(node?.name).toBe("web-app");
    expect(node?.version).toBe("2.1.0");
    expect(node?.branch).toBe("main");
    expect(node?.head).toBe(gitIn(join(parent, "web-app"), ["rev-parse", "HEAD"]));

    const rust = data.repos.find((repo) => repo.rel === "engine");
    expect(rust?.name).toBe("engine");
    expect(rust?.version).toBe("0.4.2");
    expect(rust?.kind).toBe("rust");
  });

  it("surveys the cwd itself when cwd is the repo", () => {
    const { node } = makeMultiRepo();
    const data = survey(node);
    expect(data.repos).toHaveLength(1);
    expect(data.repos[0]?.rel).toBe(".");
  });

  it("reads HEAD without shelling out, including a detached HEAD", () => {
    const { node } = makeMultiRepo();
    const sha = gitIn(node, ["rev-parse", "HEAD"]);
    expect(gitHead(node)).toEqual({ head: sha, branch: "main" });
    gitIn(node, ["checkout", "-q", "--detach"]);
    expect(gitHead(node)).toEqual({ head: sha, branch: null });
  });

  it("returns no repos for a directory with neither git nor a manifest", () => {
    const plain = mkdtempSync(join(tmpdir(), "sypi-survey-plain-"));
    mkdirSync(join(plain, "stuff"));
    expect(stampRepos(plain)).toEqual([]);
    expect(ensureSurvey(plain)).toBeUndefined();
  });

  it("survives a repo whose package.json is unparseable", () => {
    const repo = mkdtempSync(join(tmpdir(), "sypi-survey-broken-"));
    initRepo(repo);
    write(join(repo, "package.json"), "{ not json");
    const data = survey(repo);
    expect(data.repos[0]?.name).toBeNull();
    expect(data.repos[0]?.kind).toBe("node");
  });
});

describe("sypi-survey — toolchain detection", () => {
  it("prefers npm scripts and reports them as commands", () => {
    const { parent } = makeMultiRepo();
    const node = survey(parent).repos.find((repo) => repo.rel === "web-app");
    expect(node?.toolchain).toEqual({
      format: "npm run format",
      lint: "npm run lint",
      test: "npm test",
    });
  });

  it("falls back to config files when there are no scripts", () => {
    const repo = mkdtempSync(join(tmpdir(), "sypi-survey-config-"));
    initRepo(repo);
    write(join(repo, "package.json"), packageJson("cfg", "1.0.0", {}));
    write(join(repo, "oxfmt.toml"), "");
    write(join(repo, ".oxlintrc.json"), "{}");
    write(join(repo, "vitest.config.ts"), "");
    expect(survey(repo).repos[0]?.toolchain).toEqual({
      format: "oxfmt",
      lint: "oxlint",
      test: "vitest run",
    });
  });

  it("uses language defaults for a non-node repo", () => {
    const { parent } = makeMultiRepo();
    const rust = survey(parent).repos.find((repo) => repo.rel === "engine");
    expect(rust?.toolchain).toEqual({
      format: "cargo fmt",
      lint: "cargo clippy",
      test: "cargo test",
    });
  });

  it("states 'none' explicitly when a repo has no toolchain at all", () => {
    const repo = mkdtempSync(join(tmpdir(), "sypi-survey-bare-"));
    initRepo(repo);
    write(join(repo, "package.json"), packageJson("bare", "0.0.1", {}));
    const data = survey(repo);
    expect(data.repos[0]?.toolchain).toEqual({ format: null, lint: null, test: null });
    const text = renderSurvey(data, 600);
    expect(text).toContain("format: none · lint: none · test: none");
  });
});

describe("sypi-survey — skeleton and token cap", () => {
  it("skips node_modules and dot-dirs in the skeleton", () => {
    const { node } = makeMultiRepo();
    const text = renderSurvey(survey(node), 600);
    expect(text).toContain("src/");
    expect(text).toContain("components/");
    expect(text).not.toContain("node_modules");
    expect(text).not.toContain(".git");
  });

  it("counts the dirs it did not list, at every level", () => {
    const { parent } = makeMultiRepo();
    const text = renderSurvey(survey(parent), 600);
    // A level wider than the walk lists reports the remainder …
    expect(text).toContain("notes/  +2 more");
    // … and so does the cut-off depth, which is counted but never walked.
    expect(text).toContain("components/  +1 more");
    expect(text).not.toContain("ui/");
  });

  it("never exceeds the token cap, at any cap", () => {
    const { parent } = makeMultiRepo();
    const data = survey(parent);
    for (let cap = 1; cap <= 600; cap += 1) {
      expect(estimateTokens(renderSurvey(data, cap))).toBeLessThanOrEqual(cap);
    }
    expect(renderSurvey(data, 600)).toContain("tree (dirs, depth");
  });

  it("degrades the skeleton first, then the repo list, then injects nothing", () => {
    const { parent } = makeMultiRepo();
    const data = survey(parent);
    const rungs = Array.from({ length: 600 }, (_, i) => ({
      cap: i + 1,
      text: renderSurvey(data, i + 1),
    }));
    const caps = (match: (text: string) => boolean): number[] =>
      rungs.filter((rung) => match(rung.text)).map((rung) => rung.cap);

    const empty = caps((text) => text === "");
    const trimmed = caps((text) => text.includes("+1 more repo(s)"));
    const withTree = caps((text) => text.includes("tree (dirs"));
    expect(empty.length).toBeGreaterThan(0);
    expect(trimmed.length).toBeGreaterThan(0);
    expect(withTree.length).toBeGreaterThan(0);
    // Tightest caps inject nothing; then a trimmed repo list; the skeleton
    // only comes back once there is room for the whole thing.
    expect(Math.max(...empty)).toBeLessThan(Math.min(...trimmed));
    expect(Math.max(...trimmed)).toBeLessThan(Math.min(...withTree));
  });
});

describe("sypi-survey — cache", () => {
  let h: Harness;
  let parent: string;
  let node: string;

  beforeEach(() => {
    resetStateCache();
    const fixture = makeMultiRepo();
    parent = fixture.parent;
    node = fixture.node;
    h = createHarness({ cwd: parent });
  });

  /** Replace the cached artifact with a marked copy that keeps the same key. */
  function poisonCache(): void {
    const cached = readSurvey(parent);
    expect(cached).toBeDefined();
    if (cached === undefined) return;
    writeSurvey(parent, { ...cached, repos: [] });
  }

  it("writes the artifact to the per-project state dir, never the repo", () => {
    ensureSurvey(parent);
    expect(surveyPath(parent).startsWith(join(h.home, "survey"))).toBe(true);
    expect(readSurvey(parent)?.repos).toHaveLength(2);
  });

  it("serves a cache hit without recomputing", () => {
    ensureSurvey(parent);
    poisonCache();
    // Unchanged HEAD + manifests: the poisoned copy comes straight back, which
    // could only happen if the walk was skipped.
    expect(ensureSurvey(parent)?.repos).toEqual([]);
  });

  it("recomputes when a git HEAD moves", () => {
    ensureSurvey(parent);
    poisonCache();
    gitIn(node, ["commit", "--allow-empty", "-q", "-m", "later"]);
    expect(ensureSurvey(parent)?.repos).toHaveLength(2);
  });

  it("recomputes when a package manifest changes", () => {
    ensureSurvey(parent);
    poisonCache();
    const manifest = join(node, "package.json");
    write(manifest, packageJson("web-app", "2.2.0", { test: "vitest" }));
    const future = Date.now() / 1000 + 5;
    utimesSync(manifest, future, future);
    const recomputed = ensureSurvey(parent);
    expect(recomputed?.repos).toHaveLength(2);
    expect(recomputed?.repos.find((repo) => repo.rel === "web-app")?.version).toBe("2.2.0");
  });

  it("recomputes when the cached artifact is from an older version", () => {
    const first = ensureSurvey(parent);
    expect(first).toBeDefined();
    if (first === undefined) return;
    writeSurvey(parent, { ...first, version: 0, repos: [] });
    expect(ensureSurvey(parent)?.repos).toHaveLength(2);
  });
});

describe("sypi-survey — config", () => {
  let parent: string;

  beforeEach(() => {
    resetStateCache();
    parent = makeMultiRepo().parent;
    createHarness({ cwd: parent });
  });

  it("defaults to enabled with a 600-token cap", () => {
    expect(readSurveyConfig(parent)).toEqual({ enabled: true, tokenCap: 600 });
  });

  it("honors the profile's survey knobs", () => {
    writeProfile({ name: "personal", survey: { enabled: true, tokenCap: 120 } });
    expect(readSurveyConfig(parent)).toEqual({ enabled: true, tokenCap: 120 });
  });

  it("honors a project survey override only after project trust", () => {
    writeProfile({ name: "personal", survey: { enabled: true, tokenCap: 120 } });
    const dir = join(parent, ".sypi");
    mkdirSync(dir);
    writeFileSync(join(dir, "profile.json"), JSON.stringify({ survey: { enabled: false } }));

    expect(readSurveyConfig(parent, false)).toEqual({ enabled: true, tokenCap: 120 });
    expect(readSurveyConfig(parent, true)).toEqual({ enabled: false, tokenCap: 120 });
  });

  it("falls back to defaults on a nonsense cap", () => {
    writeProfile({ name: "personal", survey: { tokenCap: -5 } });
    expect(readSurveyConfig(parent).tokenCap).toBe(600);
  });

  it("injects nothing when the profile disables the survey", () => {
    writeProfile({ name: "personal", survey: { enabled: false } });
    expect(surveyBlock(parent)).toBeUndefined();
  });
});

describe("sypi-survey — session wiring", () => {
  let h: Harness;
  let parent: string;

  beforeEach(async () => {
    resetStateCache();
    parent = makeMultiRepo().parent;
    h = createHarness({ cwd: parent });
    await h.load(surveyExtension);
  });

  async function emitContext(messages: unknown[]): Promise<{ messages: unknown[] } | undefined> {
    const results = await h.emit("context", { type: "context", messages });
    return results[0] as { messages: unknown[] } | undefined;
  }

  it("warms the cache on session_start and injects on the first context event", async () => {
    await h.emit("session_start", { type: "session_start" });
    expect(readSurvey(parent)).toBeDefined();

    const result = await emitContext([{ role: "user", content: "hi" }]);
    const injected = result?.messages[0] as { role: string; content: string } | undefined;
    expect(injected?.role).toBe("user");
    expect(injected?.content).toContain(SURVEY_MARKER);
    expect(injected?.content).toContain("web-app@2.1.0");
    expect(injected?.content).toContain("engine@0.4.2");
    expect(result?.messages).toHaveLength(2);
  });

  it("injects at most once per session", async () => {
    await emitContext([]);
    expect(await emitContext([])).toBeUndefined();
  });

  it("does not double-inject into a session that already carries the block", async () => {
    const first = await emitContext([]);
    const carried = first?.messages[0];
    const fresh = createHarness({ cwd: parent });
    await fresh.load(surveyExtension);
    const results = await fresh.emit("context", { type: "context", messages: [carried] });
    expect(results[0]).toBeUndefined();
  });

  it("stays silent in a directory with nothing to survey", async () => {
    h.cwd = mkdtempSync(join(tmpdir(), "sypi-survey-empty-"));
    expect(await emitContext([])).toBeUndefined();
    expect(h.notifications).toHaveLength(0);
  });
});
