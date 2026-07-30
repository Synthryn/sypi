import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Check } from "typebox/value";
import { describe, expect, it } from "vitest";
import { stateDir } from "../../core/paths.ts";
import { createHarness, type Harness, type ToolResultLike } from "../../test/harness.ts";
import { type PlaybookConfig, DEFAULT_CONFIG, readPlaybookConfig } from "./config.ts";
import { type PlaybookDeps, registerPlaybook } from "./index.ts";
import { loadUserPlaybooks, type Playbook, PLAYBOOK_SCHEMA, SEED_PLAYBOOKS } from "./playbooks.ts";
import {
  collectPaths,
  collectStrings,
  compilePlaybook,
  globToRegExp,
  matchInput,
  renderPlaybook,
} from "./triggers.ts";

// --- fixtures --------------------------------------------------------------

/** A tiny two-playbook corpus so hook tests are isolated from the seed set. */
const FIXTURE: readonly Playbook[] = [
  {
    id: "docker",
    title: "Docker gotchas",
    trigger: { pathGlobs: ["**/Dockerfile"], keywords: ["docker build"] },
    body: "- pin the base image",
  },
  {
    id: "force-push",
    title: "Force push",
    trigger: { keywords: ["git push --force"] },
    body: "- use --force-with-lease",
  },
];

function cfg(overrides: Partial<PlaybookConfig> = {}): PlaybookConfig {
  return { ...DEFAULT_CONFIG, ...overrides };
}

/** Load the extension with a fixed on-corpus and an enabled/disabled config. */
async function load(deps: PlaybookDeps): Promise<Harness> {
  const h = createHarness();
  await h.load((pi) => {
    registerPlaybook(pi, { loadPlaybooks: () => FIXTURE, ...deps });
  });
  return h;
}

async function toolResult(
  h: Harness,
  toolName: string,
  input: Record<string, unknown>,
): Promise<ToolResultLike> {
  return h.emitToolResult({
    toolName,
    toolCallId: `${toolName}-call`,
    input,
    content: [{ type: "text", text: "tool output" }],
    isError: false,
  });
}

/** Joined text of every block in a result (the appended playbook, if any). */
function allText(result: ToolResultLike): string {
  return result.content.map((c) => c.text ?? "").join("\n");
}

// --- injection on trigger --------------------------------------------------

describe("playbook injection", () => {
  it("injects the matching playbook when a path trigger fires", async () => {
    const h = await load({ readConfig: () => cfg({ enabled: true }) });

    const result = await toolResult(h, "read", { path: "services/api/Dockerfile" });

    expect(result.content.length).toBe(2); // original block + one appended playbook
    expect(allText(result)).toContain("playbook: Docker gotchas");
    expect(allText(result)).toContain("pin the base image");
  });

  it("injects on a keyword trigger in a bash command", async () => {
    const h = await load({ readConfig: () => cfg({ enabled: true }) });

    const result = await toolResult(h, "bash", { command: "git push --force origin main" });

    expect(result.content.length).toBe(2);
    expect(allText(result)).toContain("playbook: Force push");
  });

  it("injects nothing for a novel path that matches no trigger", async () => {
    const h = await load({ readConfig: () => cfg({ enabled: true }) });

    const result = await toolResult(h, "read", { path: "src/index.ts" });

    expect(result.content.length).toBe(1); // untouched
    expect(allText(result)).not.toContain("playbook:");
  });

  it("leaves non-array result content untouched (never substitutes → no data loss)", async () => {
    const h = await load({ readConfig: () => cfg({ enabled: true }) });
    // A matching trigger, but the result content is not a block array — the hook
    // must not replace it with only playbook text.
    const result = await h.emitToolResult({
      toolName: "read",
      toolCallId: "read-call",
      input: { path: "services/api/Dockerfile" },
      content: "raw string output" as unknown as ToolResultLike["content"],
      isError: false,
    });
    expect(result.content as unknown).toBe("raw string output");
  });

  it("is OFF by default — opt-in off injects nothing even on a match", async () => {
    const h = await load({ readConfig: () => cfg() }); // enabled: false

    const result = await toolResult(h, "read", { path: "Dockerfile" });

    expect(result.content.length).toBe(1);
  });

  it("injects a given playbook at most once per session", async () => {
    const h = await load({ readConfig: () => cfg({ enabled: true }) });

    const first = await toolResult(h, "read", { path: "Dockerfile" });
    const second = await toolResult(h, "edit", { path: "Dockerfile" });

    expect(first.content.length).toBe(2); // injected the first time
    expect(second.content.length).toBe(1); // already injected — silent
  });

  it("real default config (no profile) leaves injection off", async () => {
    // No readConfig override: exercises the actual profile-backed default.
    const h = createHarness();
    await h.load((pi) => {
      registerPlaybook(pi, { loadPlaybooks: () => FIXTURE });
    });

    const result = await toolResult(h, "read", { path: "Dockerfile" });

    expect(result.content.length).toBe(1);
  });

  it("honors project enablement only when trusted", () => {
    const h = createHarness();
    const dir = join(h.cwd, ".sypi");
    mkdirSync(dir);
    writeFileSync(join(dir, "profile.json"), JSON.stringify({ playbook: { enabled: true } }));
    expect(readPlaybookConfig(h.cwd, false).enabled).toBe(false);
    expect(readPlaybookConfig(h.cwd, true).enabled).toBe(true);
  });
});

// --- unit: glob matching ---------------------------------------------------

describe("globToRegExp", () => {
  it("matches a basename anywhere under **/", () => {
    const re = globToRegExp("**/Dockerfile");
    expect(re.test("Dockerfile")).toBe(true);
    expect(re.test("a/b/Dockerfile")).toBe(true);
    expect(re.test("notADockerfileReally")).toBe(false);
  });

  it("* stays within a single path segment", () => {
    const re = globToRegExp("**/*.sql");
    expect(re.test("db/001.sql")).toBe(true);
    expect(re.test("x.sql")).toBe(true);
    expect(re.test("db/001.sql.bak")).toBe(false);
  });

  it("** spans directory separators", () => {
    const re = globToRegExp("**/migrations/**");
    expect(re.test("app/db/migrations/2026/x.sql")).toBe(true);
    expect(re.test("migrations/x.sql")).toBe(true);
    expect(re.test("src/index.ts")).toBe(false);
  });

  it("matches dotfile globs case-insensitively", () => {
    const re = globToRegExp("**/.env.*");
    expect(re.test(".env.local")).toBe(true);
    expect(re.test("conf/.ENV.PROD")).toBe(true);
    expect(re.test(".environment")).toBe(false);
  });
});

// --- unit: input harvesting ------------------------------------------------

describe("collectPaths / collectStrings", () => {
  it("pulls path-like fields, including arrays", () => {
    expect(collectPaths({ path: "a.ts" })).toEqual(["a.ts"]);
    expect(collectPaths({ paths: ["a.ts", "b.ts"], other: 1 })).toEqual(["a.ts", "b.ts"]);
    expect(collectPaths("not-an-object")).toEqual([]);
  });

  it("harvests only string VALUES, never object keys", () => {
    const strings = collectStrings({ command: "rm -rf build", nested: { note: "hi" } });
    expect(strings).toContain("rm -rf build");
    expect(strings).toContain("hi");
    expect(strings).not.toContain("command"); // keys are excluded
  });
});

// --- unit: matcher fail-closed ---------------------------------------------

describe("matchInput", () => {
  it("returns nothing for a trigger with neither glob nor keyword (fail-closed)", () => {
    const empty = compilePlaybook({
      id: "empty",
      title: "Empty",
      trigger: {},
      body: "x",
    });
    expect(matchInput([empty], { path: "Dockerfile", command: "anything" })).toEqual([]);
  });

  it("matches by keyword against nested input values", () => {
    const compiled = FIXTURE.map(compilePlaybook);
    const matched = matchInput(compiled, { command: "docker build -t app ." });
    expect(matched.map((p) => p.id)).toEqual(["docker"]);
  });
});

// --- unit: render ----------------------------------------------------------

describe("renderPlaybook", () => {
  it("fences the body with a labeled, injected-once marker", () => {
    const text = renderPlaybook(FIXTURE[0] as Playbook);
    expect(text).toContain("playbook: Docker gotchas");
    expect(text).toContain("pin the base image");
    expect(text).toContain("injected once this session");
  });
});

// --- user-authored loader --------------------------------------------------

describe("loadUserPlaybooks", () => {
  it("loads a valid user playbook and skips an invalid one", () => {
    createHarness(); // isolates PI_CODING_AGENT_DIR to a fresh temp home
    const dir = stateDir("playbooks");
    writeFileSync(
      join(dir, "custom.json"),
      JSON.stringify({
        id: "team-rules",
        title: "Team rules",
        trigger: { keywords: ["todo"] },
        body: "- follow the team rules",
      }),
    );
    writeFileSync(join(dir, "broken.json"), "{ not valid json");
    writeFileSync(join(dir, "off-schema.json"), JSON.stringify({ id: 5 }));

    const loaded = loadUserPlaybooks();

    expect(loaded.map((p) => p.id)).toEqual(["team-rules"]);
  });
});

// --- seed corpus sanity ----------------------------------------------------

describe("seed corpus", () => {
  it("has unique ids and validates against the playbook schema", () => {
    const ids = SEED_PLAYBOOKS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const pb of SEED_PLAYBOOKS) {
      expect(Check(PLAYBOOK_SCHEMA, pb)).toBe(true);
    }
  });

  it("every playbook has a firing trigger and a non-empty body (no dead entries)", () => {
    for (const pb of SEED_PLAYBOOKS) {
      const hasGlob = (pb.trigger.pathGlobs?.length ?? 0) > 0;
      const hasKeyword = (pb.trigger.keywords?.length ?? 0) > 0;
      expect(hasGlob || hasKeyword).toBe(true);
      expect(pb.body.trim().length).toBeGreaterThan(0);
    }
  });

  it("bodies and titles carry no banned emoji/dingbat/geometric glyphs (glyph policy)", () => {
    // Same ban as test/glyphs.test.ts BANNED_IN_SOURCE; typographic punctuation
    // (em-dash, ellipsis) stays legal, matching the repo-wide gate.
    const banned =
      /[\u{1F000}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{25A0}-\u{25FF}]|\u{FE0F}/u;
    for (const pb of SEED_PLAYBOOKS) {
      expect(banned.test(pb.title + pb.body), `${pb.id} has a banned glyph`).toBe(false);
    }
  });
});
