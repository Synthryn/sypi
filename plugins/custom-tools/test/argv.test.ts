import { describe, expect, it } from "vitest";
import { parseDefinition, renderArgv, validateArguments } from "../src/schema.ts";
import { lint } from "./helpers.ts";

const tool = parseDefinition({ ...lint, args: ["--fix", "{path}", "--count={n}"] });

describe("renderArgv", () => {
  it.each(["a b; rm -rf /", "$(x)", "`id` && echo"])("keeps %j as one argv element", (path) => {
    expect(renderArgv(tool, { path, n: 2 })).toEqual(["--fix", path, "--count=2"]);
  });

  it("leaves out an element whose argument was not given", () => {
    expect(renderArgv(tool, { path: "p" })).toEqual(["--fix", "p"]);
  });
});

const withDash = (extra: object) =>
  parseDefinition({
    ...lint,
    args: ["--fix", "{path}", "--name={path}"],
    inputSchema: { path: { type: "string", ...extra } },
    required: ["path"],
  });

describe("a value that starts with a dash", () => {
  it("is refused when it fills a whole argv element", () => {
    expect(validateArguments(withDash({}), { path: "-rf" })).toMatch(/may not start with "-"/u);
  });

  it("is allowed when the property opts in", () => {
    expect(validateArguments(withDash({ allowOptions: true }), { path: "-rf" })).toBeUndefined();
  });

  it("is allowed inside a longer element, and in its ordinary form", () => {
    const part = parseDefinition({ ...lint, args: ["--name={path}"], required: ["path"] });
    expect(validateArguments(part, { path: "-rf" })).toBeUndefined();
    expect(validateArguments(withDash({}), { path: "src/-x" })).toBeUndefined();
  });

  it("only opts in with a boolean on a string", () => {
    expect(() => withDash({ allowOptions: "yes" })).toThrow(/allowOptions/u);
  });
});

describe("validateArguments", () => {
  it("accepts a complete, correctly typed call", () => {
    expect(validateArguments(tool, { path: "p", n: 3 })).toBeUndefined();
  });

  it.each([
    [{ path: "p", extra: 1 }, /unknown argument/u],
    [{ n: 1 }, /missing required argument path/u],
    [{ path: "p", n: "1" }, /must be a integer/u],
    [{ path: "p", n: 1.5 }, /must be a integer/u],
    [{ path: 7 }, /must be a string/u],
    [{ path: "x".repeat(33) }, /longer than 32/u],
    [{ path: "a\0b" }, /NUL/u],
    [["path"], /must be an object/u],
  ])("refuses %j", (given, reason) => {
    expect(validateArguments(tool, given)).toMatch(reason);
  });

  it("enforces an enum", () => {
    const pick = parseDefinition({
      ...lint,
      args: [],
      inputSchema: { mode: { type: "string", enum: ["a", "b"] } },
      required: [],
    });
    expect(validateArguments(pick, { mode: "c" })).toMatch(/one of/u);
    expect(validateArguments(pick, { mode: "a" })).toBeUndefined();
  });
});

describe("parseDefinition", () => {
  it("caps timeoutSeconds at 60, leaving room for the approval inside the host's 120 s", () => {
    expect(parseDefinition({ ...lint, timeoutSeconds: 9999 }).timeoutSeconds).toBe(60);
    expect(parseDefinition(lint).timeoutSeconds).toBe(30);
  });

  it("refuses more than 64 required names", () => {
    const names = Array.from({ length: 65 }, (_, i) => `p${i}`);
    const inputSchema = Object.fromEntries(names.map((n) => [n, { type: "string" }]));
    expect(() => parseDefinition({ ...lint, args: [], inputSchema, required: names })).toThrow(
      /up to 64/u,
    );
    expect(
      parseDefinition({ ...lint, args: [], inputSchema, required: names.slice(0, 64) }).required,
    ).toHaveLength(64);
  });
});
