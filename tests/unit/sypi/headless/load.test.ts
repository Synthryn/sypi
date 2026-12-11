import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isHeadless, parseHeadless } from "../../../../apps/sypi/src/headless/args.ts";

describe("headless startup", () => {
  it("loads neither React, SyTUI nor any view", () => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), "sypi-load-"));
    try {
      const log = join(dir, "resolved.txt");
      const preload = join(dir, "preload.mjs");
      writeFileSync(
        preload,
        `import { registerHooks } from "node:module";
import { appendFileSync } from "node:fs";
registerHooks({ resolve(specifier, context, next) {
  const result = next(specifier, context);
  appendFileSync(${JSON.stringify(log)}, result.url + "\\n");
  return result;
} });`,
      );
      const entry = new URL("../../../../apps/sypi/src/headless/index.ts", import.meta.url).href;
      execFileSync(
        process.execPath,
        [
          "--import",
          preload,
          "--input-type=module",
          "-e",
          `await import(${JSON.stringify(entry)})`,
        ],
        { stdio: "pipe" },
      );
      const loaded = readFileSync(log, "utf8").split("\n");
      expect(loaded.filter((url) => /\/node_modules\/(react|sytui)|\.tsx$/u.test(url))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("headless arguments", () => {
  it("detects the headless flags only", () => {
    expect(isHeadless(["--print", "hi"])).toBe(true);
    expect(isHeadless(["--mode", "ndjson"])).toBe(true);
    expect(isHeadless(["--theme", "night"])).toBe(false);
    expect(isHeadless(["fix", "--", "--print"])).toBe(false);
  });

  it("reads the prompt, repeatable --allow and the shared runtime flags", () => {
    const options = parseHeadless([
      "--print",
      "do it",
      "--allow",
      "command",
      "--allow",
      "write",
      "--model",
      "m",
      "--effort",
      "low",
      "--state-directory",
      "/s",
      "--json",
    ]);
    expect(options).toMatchObject({
      mode: "print",
      prompt: "do it",
      allow: ["command", "write"],
      model: "m",
      effort: "low",
      json: true,
      runtime: { stateDirectory: "/s" },
    });
  });

  it("lets a bare --print take its prompt from stdin, and joins prompt words", () => {
    expect(parseHeadless(["--print", "fix", "the", "failing", "test"]).prompt).toBe(
      "fix the failing test",
    );
    expect(parseHeadless(["--print", "--json"])).toMatchObject({ prompt: "", json: true });
    expect(parseHeadless(["--print"]).prompt).toBe("");
  });

  it("refuses combinations that make no sense", () => {
    expect(() => parseHeadless(["--print", "x", "--mode", "ndjson"])).toThrow("cannot be combined");
    expect(() => parseHeadless(["--mode", "rpc"])).toThrow("takes ndjson");
    expect(() => parseHeadless(["--mode", "ndjson", "words"])).toThrow("takes no prompt");
    expect(() => parseHeadless(["--print", "x", "--profile", "a", "--continue=last"])).toThrow(
      "cannot be combined",
    );
    expect(() => parseHeadless(["--print", "x", "--modle", "m"])).toThrow('did you mean "--model"');
    expect(() => parseHeadless(["--print", "-p"])).toThrow("--print was given twice");
    expect(() => parseHeadless(["--print", "x", "-x"])).toThrow("unknown flag");
    expect(() => parseHeadless(["--print", "x", "--theme", "night"])).toThrow("headless");
    expect(parseHeadless(["--print", "hello", "--json"]).prompt).toBe("hello");
  });

  it("reads the run limits and switches, in both modes, and refuses a value that is no number", () => {
    const flags = [
      "--max-time",
      "90",
      "--max-cost",
      "1.5",
      "--warn-cost",
      "0.25",
      "--print-thoughts",
      "--wait-async",
    ];
    const expected = {
      maxTime: 90,
      maxCost: 1.5,
      warnCost: 0.25,
      printThoughts: true,
      waitAsync: true,
    };
    expect(parseHeadless(["--print", "x", ...flags])).toMatchObject(expected);
    expect(parseHeadless(["--mode", "ndjson", ...flags])).toMatchObject(expected);
    expect(parseHeadless(["--print", "x"])).toMatchObject({
      maxTime: undefined,
      maxCost: undefined,
      printThoughts: false,
      waitAsync: false,
    });
    for (const bad of ["abc", "0", "-3"])
      expect(() => parseHeadless(["--print", "x", "--max-cost", bad])).toThrow("positive number");
  });
});
