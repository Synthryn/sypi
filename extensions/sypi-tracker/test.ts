/**
 * sypi-tracker tests: argv builders and renderers as pure units; the tool
 * through the shared harness with a scripted exec (no binaries, no network);
 * a CLI smoke over the real spawn path (node itself, plus `gh --version`
 * when installed). All state lives in the harness's temp home.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHarness, type ToolResultLike } from "../../test/harness.ts";
import {
  resetExtConfigWarnings,
  writeProfile,
  writeState,
  type Profile,
} from "../../core/profile.ts";
import {
  boundText,
  MAX_RESULT_CHARS,
  TrackerError,
  type RunResult,
  type TrackerExec,
} from "./backend.ts";
import {
  buildGithubBackend,
  describeGhFailure,
  ghCommentArgs,
  ghCreateArgs,
  ghEditArgs,
  ghSearchArgs,
  ghTransitionArgs,
  ghViewArgs,
  normalizeIssueId,
  renderIssue,
  renderIssueList,
} from "./github.ts";
import {
  backendNames,
  READ_OPS,
  resolveTrackerConfig,
  setup,
  trackerExec,
  WRITE_OPS,
} from "./index.ts";

interface Call {
  command: string;
  args: string[];
}

/** Exec that records every spawn and replays canned results in order. */
function scriptedExec(outputs: RunResult[], seen: Call[]): TrackerExec {
  return (command, args) => {
    seen.push({ command, args: [...args] });
    return Promise.resolve(outputs.shift() ?? { stdout: "", stderr: "", code: 0 });
  };
}

function ok(stdout: string): RunResult {
  return { stdout, stderr: "", code: 0 };
}

/** Seed a profile whose `tracker` block is `setting`, then activate it. */
function seedProfile(setting: unknown): void {
  const profile: Profile = { name: "work" };
  (profile as unknown as Record<string, unknown>)["tracker"] = setting;
  writeProfile(profile);
  writeState({ activeProfile: "work" });
}

function dig(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** The `op` literal values a registered tool's schema exposes to the model. */
function opUnion(params: unknown): string[] {
  const anyOf = dig(params, "properties", "op", "anyOf");
  if (!Array.isArray(anyOf)) return [];
  return anyOf.map((s) => dig(s, "const")).filter((c): c is string => typeof c === "string");
}

function resultText(result: ToolResultLike): string {
  return result.content[0]?.text ?? "";
}

const LIST_JSON = JSON.stringify([
  {
    number: 12,
    title: "login crashes on empty password",
    state: "OPEN",
    labels: [{ name: "bug" }],
    assignees: [{ login: "alice" }],
    updatedAt: "2026-07-01T00:00:00Z",
  },
  { number: 9, title: "add dark mode", state: "CLOSED", labels: [], assignees: [] },
]);

const VIEW_JSON = JSON.stringify({
  number: 12,
  title: "login crashes on empty password",
  state: "OPEN",
  body: "Steps to reproduce:\n1. leave password empty\n2. submit",
  labels: [{ name: "bug" }],
  assignees: [{ login: "alice" }],
  url: "https://example.invalid/i/12",
  comments: [
    { author: { login: "bob" }, body: "confirmed on main" },
    { author: { login: "alice" }, body: "fix incoming" },
  ],
});

beforeEach(() => {
  resetExtConfigWarnings();
});

describe("gh argv builders", () => {
  it("builds the search argv with query, limit, and json fields", () => {
    const args = ghSearchArgs("crash", 5, undefined);
    expect(args.slice(0, 2)).toEqual(["issue", "list"]);
    expect(args).toContain("--search");
    expect(args[args.indexOf("--search") + 1]).toBe("crash");
    expect(args[args.indexOf("--limit") + 1]).toBe("5");
    expect(args).toContain("--json");
    expect(args).not.toContain("--repo");
  });

  it("targets the configured repo when one is set", () => {
    const args = ghSearchArgs("crash", 5, "acme/widgets");
    expect(args[args.indexOf("--repo") + 1]).toBe("acme/widgets");
  });

  it("normalizes issue ids and rejects non-numbers", () => {
    expect(normalizeIssueId("#42")).toBe("42");
    expect(normalizeIssueId(" 42 ")).toBe("42");
    expect(() => normalizeIssueId("PROJ-42")).toThrow(TrackerError);
  });

  it("views by bare number", () => {
    expect(ghViewArgs("#12", undefined).slice(0, 3)).toEqual(["issue", "view", "12"]);
  });

  it("always passes a body on create so gh never goes interactive", () => {
    const args = ghCreateArgs({ title: "t" }, undefined);
    expect(args[args.indexOf("--body") + 1]).toBe("");
  });

  it("rejects an empty update", () => {
    expect(() => ghEditArgs("12", {}, undefined)).toThrow("requires a title or body");
    expect(ghEditArgs("12", { title: "new" }, undefined)).toContain("--title");
  });

  it("maps states onto close/reopen and rejects anything else", () => {
    expect(ghTransitionArgs("12", "closed", undefined)[1]).toBe("close");
    expect(ghTransitionArgs("12", "Done", undefined)[1]).toBe("close");
    expect(ghTransitionArgs("12", "open", undefined)[1]).toBe("reopen");
    expect(() => ghTransitionArgs("12", "In Review", undefined)).toThrow("open or closed");
  });

  it("comments through --body", () => {
    expect(ghCommentArgs("12", "hi", undefined)).toEqual([
      "issue",
      "comment",
      "12",
      "--body",
      "hi",
    ]);
  });
});

describe("renderers", () => {
  it("renders a compact issue list, never raw JSON", () => {
    const text = renderIssueList(LIST_JSON);
    expect(text).toContain("2 issue(s)");
    expect(text).toContain("#12  [open]  login crashes on empty password  bug  @alice");
    expect(text).toContain("#9  [closed]  add dark mode");
    expect(text).not.toContain("{");
  });

  it("reports an empty list plainly", () => {
    expect(renderIssueList("[]")).toBe("no matching issues");
  });

  it("renders one issue with url, body, and a comment tail", () => {
    const text = renderIssue(VIEW_JSON);
    expect(text).toContain("#12  [open]");
    expect(text).toContain("https://example.invalid/i/12");
    expect(text).toContain("Steps to reproduce");
    expect(text).toContain("last 2 of 2 comment(s):");
    expect(text).toContain("@alice: fix incoming");
  });

  it("bounds any oversized payload", () => {
    const huge = boundText("x".repeat(MAX_RESULT_CHARS + 100));
    expect(huge.length).toBeLessThan(MAX_RESULT_CHARS + 30);
    expect(huge).toContain("truncated");
  });
});

describe("failure wording", () => {
  it("names the install remedy when gh is missing", () => {
    expect(describeGhFailure({ stdout: "", stderr: "spawn gh ENOENT", code: 127 })).toContain(
      "not installed",
    );
  });

  it("names the login remedy when gh is unauthenticated", () => {
    const failure = describeGhFailure({
      stdout: "",
      stderr: "To get started with GitHub CLI, please run:  gh auth login",
      code: 4,
    });
    expect(failure).toBe("github cli is not authenticated - run: gh auth login");
  });

  it("surfaces any other exit verbatim", () => {
    expect(describeGhFailure({ stdout: "", stderr: "boom", code: 2 })).toBe("gh exited 2: boom");
  });
});

describe("profile config", () => {
  beforeEach(() => {
    createHarness();
  });

  it("defaults to the github backend, read-only, no repo pin", () => {
    expect(resolveTrackerConfig()).toEqual({ backend: "github", repo: "", readOnly: true });
  });

  it("reads backend, repo, and readOnly from the active profile", () => {
    seedProfile({ backend: "github", repo: "acme/widgets", readOnly: false });
    expect(resolveTrackerConfig()).toEqual({
      backend: "github",
      repo: "acme/widgets",
      readOnly: false,
    });
  });

  it("defaults a malformed key and reports it once", () => {
    seedProfile({ readOnly: "yes" });
    const warned: string[] = [];
    expect(resolveTrackerConfig((m) => warned.push(m)).readOnly).toBe(true);
    expect(warned[0]).toContain("tracker.readOnly");
  });
});

describe("tracker tool", () => {
  it("registers read-only by default: only read ops in the schema", async () => {
    const h = createHarness();
    await h.load((pi) => {
      setup(pi, { exec: scriptedExec([], []) });
    });
    const tool = h.tools.get("tracker");
    expect(tool).toBeDefined();
    expect(opUnion(tool?.parameters)).toEqual([...READ_OPS]);
    expect(tool?.description).toContain("READ-ONLY");
  });

  it("exposes write ops when the profile sets readOnly false", async () => {
    const h = createHarness();
    seedProfile({ readOnly: false });
    await h.load((pi) => {
      setup(pi, { exec: scriptedExec([], []) });
    });
    expect(opUnion(h.tools.get("tracker")?.parameters)).toEqual([...READ_OPS, ...WRITE_OPS]);
  });

  it("runs op:search through gh and returns compact rows", async () => {
    const h = createHarness();
    const seen: Call[] = [];
    await h.load((pi) => {
      setup(pi, { exec: scriptedExec([ok(LIST_JSON)], seen) });
    });
    const result = await h.callTool("tracker", { op: "search", query: "crash" });
    expect(result.isError).toBeUndefined();
    expect(seen[0]?.command).toBe("gh");
    expect(seen[0]?.args).toEqual(ghSearchArgs("crash", 10, undefined));
    expect(resultText(result)).toContain("#12  [open]");
    expect(result.details).toEqual({ op: "search" });
  });

  it("passes the profile repo through to gh", async () => {
    const h = createHarness();
    seedProfile({ repo: "acme/widgets" });
    const seen: Call[] = [];
    await h.load((pi) => {
      setup(pi, { exec: scriptedExec([ok(VIEW_JSON)], seen) });
    });
    await h.callTool("tracker", { op: "get_issue", id: "#12" });
    expect(seen[0]?.args).toEqual(ghViewArgs("12", "acme/widgets"));
  });

  it("hard-rejects a write op in read-only mode, with the remedy", async () => {
    const h = createHarness();
    const seen: Call[] = [];
    await h.load((pi) => {
      setup(pi, { exec: scriptedExec([], seen) });
    });
    const result = await h.callTool("tracker", { op: "create_issue", title: "t" });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("read-only");
    expect(resultText(result)).toContain("tracker.readOnly");
    expect(seen).toHaveLength(0);
  });

  it("runs the write ops when the profile allows them", async () => {
    const h = createHarness();
    seedProfile({ readOnly: false });
    const seen: Call[] = [];
    await h.load((pi) => {
      setup(pi, {
        exec: scriptedExec([ok("https://example.invalid/i/13\n"), ok(""), ok("")], seen),
      });
    });
    const created = await h.callTool("tracker", { op: "create_issue", title: "t", body: "b" });
    expect(resultText(created)).toBe("issue created - https://example.invalid/i/13");
    const closed = await h.callTool("tracker", { op: "transition", id: "13", state: "closed" });
    expect(resultText(closed)).toBe("issue #13 closed");
    const commented = await h.callTool("tracker", { op: "comment", id: "13", body: "done" });
    expect(resultText(commented)).toBe("comment added");
    expect(seen.map((c) => c.args.slice(0, 2))).toEqual([
      ["issue", "create"],
      ["issue", "close"],
      ["issue", "comment"],
    ]);
  });

  it("rejects an unknown backend and names the roster", async () => {
    const h = createHarness();
    seedProfile({ backend: "linear", readOnly: false });
    await h.load((pi) => {
      setup(pi, { exec: scriptedExec([], []) });
    });
    const result = await h.callTool("tracker", { op: "search", query: "x" });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('unknown tracker backend "linear"');
    for (const name of backendNames()) expect(resultText(result)).toContain(name);
  });

  it("surfaces a missing gh as a one-line install remedy", async () => {
    const h = createHarness();
    await h.load((pi) => {
      setup(pi, { exec: scriptedExec([{ stdout: "", stderr: "spawn gh ENOENT", code: 127 }], []) });
    });
    const result = await h.callTool("tracker", { op: "search", query: "x" });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("gh auth login");
  });

  it("requires the op's arguments and says which is missing", async () => {
    const h = createHarness();
    await h.load((pi) => {
      setup(pi, { exec: scriptedExec([], []) });
    });
    const result = await h.callTool("tracker", { op: "get_issue" });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe("op:get_issue requires id");
  });
});

describe("github backend units", () => {
  it("threads one exec seam through every op", async () => {
    const seen: Call[] = [];
    const backend = buildGithubBackend({
      exec: scriptedExec([ok(LIST_JSON), ok(VIEW_JSON), ok(""), ok("")], seen),
      repo: "acme/widgets",
    });
    expect(backend.name).toBe("github");
    await backend.search("q", 3);
    await backend.getIssue("4");
    await backend.updateIssue("4", { body: "b" });
    expect(await backend.comment("4", "hi")).toBe("comment added");
    expect(seen.every((call) => call.command === "gh")).toBe(true);
    expect(seen.every((call) => call.args.includes("acme/widgets"))).toBe(true);
  });
});

const hasGh = ((): boolean => {
  try {
    execFileSync("gh", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe("CLI smoke — the real spawn path", () => {
  it("spawns a real process through pi.exec and returns stdout + exit code", async () => {
    const h = createHarness();
    const exec = trackerExec(h.pi);
    const result = await exec(process.execPath, ["--version"], undefined);
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toMatch(/^v\d+/);
  });

  it("surfaces an unspawnable binary as a failed run, never a throw", async () => {
    const h = createHarness();
    const exec = trackerExec(h.pi);
    const result = await exec("sypi-definitely-not-a-binary", [], undefined);
    expect(result.code).not.toBe(0);
  });

  it.skipIf(!hasGh)("drives the real gh binary offline", async () => {
    const h = createHarness();
    const exec = trackerExec(h.pi);
    const result = await exec("gh", ["--version"], undefined);
    expect(result.code).toBe(0);
    expect(result.stdout.toLowerCase()).toContain("gh version");
  });
});
