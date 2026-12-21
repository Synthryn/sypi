import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configure, settingsOf } from "../src/config.ts";
import { runTool } from "../src/git.ts";
import { checkMessage, compose, prompt } from "../src/message.ts";
import { makeRepo, write, type TestRepo } from "../../../tests/helpers/git-repo.ts";

let repo: TestRepo;
beforeEach(() => {
  repo = makeRepo();
});
afterEach(() => {
  configure(null);
  repo.remove();
});
const reply = (subject: string, body = "") =>
  JSON.stringify({ type: "fix", scope: null, subject, body });

describe("git package settings", () => {
  it("refuse unknown keys and values outside their range", () => {
    expect(settingsOf({ timeoutSeconds: 30 }).timeoutSeconds).toBe(30);
    expect(() => settingsOf({ timeoutSeconds: 0 })).toThrow(/timeoutSeconds/u);
    expect(() => settingsOf({ commitDiffChars: 12000 })).toThrow(/commitDiffChars/u);
    expect(() => settingsOf({ commitHeaderLimit: 72.5 })).toThrow(/commitHeaderLimit/u);
    expect(() => settingsOf({ references: "lib=relative/path" })).toThrow(/references/u);
    expect(settingsOf({ references: "a=/x;b=/y" }).references).toBe("a=/x;b=/y");
    expect(() => settingsOf({ nothing: 1 })).toThrow(/unknown setting/u);
    expect(settingsOf(null).commitMapReduce).toBe(true);
    expect(settingsOf({ commitMapReduce: false }).commitMapReduce).toBe(false);
    expect(() => settingsOf({ commitMapReduce: "no" })).toThrow(/commitMapReduce/u);
    expect(() => settingsOf({ commitMapReduceChars: 100 })).toThrow(/commitMapReduceChars/u);
    expect(settingsOf(null).stagingView).toBe("split");
    expect(settingsOf({ stagingView: "hunks", stagingHunksPerPage: 8 }).stagingView).toBe("hunks");
    expect(() => settingsOf({ stagingView: "wide" })).toThrow(/stagingView/u);
    expect(() => settingsOf({ stagingHunksPerPage: 9 })).toThrow(/stagingHunksPerPage/u);
  });

  it("commitHeaderLimit moves the header cut-off for proposals, edits and the prompt", () => {
    const long = "x".repeat(70);
    expect(() => compose(reply(long))).toThrow(/over 72/u);
    configure({ commitHeaderLimit: 120 });
    expect(compose(reply(long))).toBe(`fix: ${long}`);
    expect(() => checkMessage(`fix: ${"y".repeat(130)}`)).toThrow(/over 120/u);
    expect(prompt({ branch: "b", recent: "r", stat: "s", patch: "p", cut: false })).toContain(
      "at most 120 characters",
    );
    configure({ commitHeaderLimit: 50 });
    expect(() => compose(reply(long))).toThrow(/over 50/u);
  });

  it("commitBodyLimit bounds a proposed body", () => {
    expect(compose(reply("ok", "b".repeat(1500)))).toContain("b".repeat(1500));
    configure({ commitBodyLimit: 200 });
    expect(() => compose(reply("ok", "b".repeat(1500)))).toThrow(/body is too long/u);
  });

  it("maxOutputBytes cuts a git tool's output and says so", async () => {
    write(repo.root, "a.txt", "changed line of text\n".repeat(1000));
    expect((await runTool(repo.root, "git.diff", { path: "a.txt" })).truncated).toBe(false);
    configure({ maxOutputBytes: 4000 });
    const diff = await runTool(repo.root, "git.diff", { path: "a.txt" });
    expect(diff.truncated).toBe(true);
    expect(Buffer.byteLength(diff.text)).toBeLessThanOrEqual(4000);
  });
});
