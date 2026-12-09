import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { workspaceAsk, type AskHost } from "../src/ask.ts";
import { ASK_TOOL, declarationsFor } from "../src/declarations.ts";
import { DEFAULT_LIMITS, limitsOf, type Limits } from "../src/limits.ts";

let workspace = "";
beforeAll(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-ask-")));
  mkdirSync(join(workspace, "src/net"), { recursive: true });
  mkdirSync(join(workspace, "build"));
  // Neither the path nor a whole word of the content says "retry"; only a declaration name does.
  writeFileSync(
    join(workspace, "src/net/pace.ts"),
    "export function computeRetryDelay(attempt: number): number {\n  return 2 ** attempt;\n}\n",
  );
  writeFileSync(
    join(workspace, "src/other.ts"),
    "export function greet(): string {\n  return 'hi';\n}\n",
  );
  // The same declaration in an ignored folder and in a private file.
  writeFileSync(join(workspace, ".gitignore"), "build\n");
  writeFileSync(join(workspace, "build/old.ts"), "export function computeRetryDelayOld() {}\n");
  writeFileSync(join(workspace, ".env"), "RETRY_TOKEN=1\n");
  writeFileSync(join(workspace, ".envrc"), "export RETRY_TOKEN=1\n");
  writeFileSync(join(workspace, "terraform.tfstate.backup"), '{"retry": 1}\n');
  mkdirSync(join(workspace, ".kube"));
  writeFileSync(join(workspace, ".kube/config"), "retry: token\n");
  writeFileSync(join(workspace, "notes.md"), "We retry failed requests.\n");
  symlinkSync("/etc", join(workspace, "etc-link"));
});
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

/** A fast model that answers the keyword prompt with `keywords` and picks candidate 1 when ranking. */
const model = (keywords: string[], prompts: string[] = []): AskHost => ({
  ask: async (prompt) => {
    prompts.push(prompt);
    return prompt.startsWith("List up to")
      ? JSON.stringify(keywords)
      : JSON.stringify([{ n: 1, why: "declares it" }]);
  },
});
const ask = (
  host: AskHost,
  limits: Partial<Limits> = {},
  question = "how long do we wait before trying again?",
) =>
  workspaceAsk(
    workspace,
    question,
    host,
    { ...DEFAULT_LIMITS, ...limits },
    new AbortController().signal,
  );

it("finds a file by a declaration name when its path and whole-word content miss", async () => {
  const prompts: string[] = [];
  const result = await ask(model(["retry"], prompts));
  expect(result.rows[0]).toEqual(["src/net/pace.ts:1", "declares it"]);
  // The ranking prompt carries the symbol candidate, which the model could not otherwise have seen.
  expect(prompts.at(-1)).toContain("[symbol] export function computeRetryDelay");
});

it("never lists ignored, private or symlinked files, but does list an ordinary one", async () => {
  const result = await ask({
    ask: async (p) => (p.startsWith("List up to") ? '["retry","delay","token"]' : "[]"),
  });
  const spans = result.rows.map((row) => row[0] ?? "");
  expect(spans).toContain("src/net/pace.ts:1");
  expect(spans.some((span) => /build|\.env|etc-link|tfstate|\.kube/u.test(span))).toBe(false);
});

it("returns partial results with a note when the byte budget runs out", async () => {
  const full = await ask(model(["greet"]));
  expect(full.truncated).toBe(false);
  const cut = await ask(model(["greet"]), { askMaxBytes: 1 });
  expect(cut.truncated).toBe(true);
  expect(cut.summary).toMatch(/byte budget/u);
});

it("uses one model call to rank, with the question's own words, when the call budget is 1", async () => {
  const prompts: string[] = [];
  const result = await ask(
    model(["ignored"], prompts),
    { askModelCalls: 1 },
    "where is greet defined",
  );
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).not.toMatch(/^List up to/u);
  expect(result.summary).toMatch(/model-call budget/u);
});

it("falls back to match order, saying so, when the model fails", async () => {
  const result = await ask(
    { ask: async () => Promise.reject(new Error("down")) },
    {},
    "where is greet defined",
  );
  expect(result.summary).toMatch(/unavailable/u);
});

const ids = (on: boolean) => declarationsFor(false, on).map((item) => item.contributionId);
it("registers code.ask only when the ask setting is on", () => {
  expect(ids(false)).not.toContain(ASK_TOOL);
  expect(ids(true)).toContain(ASK_TOOL);
  expect(limitsOf(null).ask).toBe(false);
  expect(limitsOf({ ask: true }).ask).toBe(true);
});

it("makes no ranking call once cancelled, and ranks when it is not", async () => {
  const run = async (cancel: boolean) => {
    const controller = new AbortController();
    const prompts: string[] = [];
    const host: AskHost = {
      ask: async (prompt) => {
        prompts.push(prompt);
        if (cancel) controller.abort();
        return prompt.startsWith("List up to") ? '["greet"]' : '[{"n":1,"why":"x"}]';
      },
    };
    const outcome = await workspaceAsk(
      workspace,
      "where is greet",
      host,
      DEFAULT_LIMITS,
      controller.signal,
    ).then(
      () => "done",
      (error: Error) => error.message,
    );
    return { outcome, prompts };
  };
  const cancelled = await run(true);
  expect(cancelled.outcome).toBe("Cancelled");
  expect(cancelled.prompts.some((prompt) => prompt.startsWith("Question about"))).toBe(false);
  const free = await run(false);
  expect(free.outcome).toBe("done");
  expect(free.prompts.some((prompt) => prompt.startsWith("Question about"))).toBe(true);
});

it("offers the model no more candidates than the cap", async () => {
  const prompts: string[] = [];
  const count = async (askMaxCandidates: number) => {
    prompts.length = 0;
    await ask(model(["function"], prompts), { askMaxCandidates });
    return (prompts.at(-1)?.match(/^\d+\. /gmu) ?? []).length;
  };
  expect(await count(1)).toBe(1);
  expect(await count(30)).toBeGreaterThan(1);
});
