import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { settings, type Settings } from "../src/config.ts";
import { formatFiles } from "../src/format.ts";
import { changedFiles } from "../src/git.ts";
import { makeWorkspace, TIDY, UNTIDY } from "./fixture.ts";

const ws = makeWorkspace();
afterAll(() => ws.remove());
const only = (given: Record<string, unknown> = {}): Settings =>
  settings({
    mapping: { "*": ["fmt", "--write", "{file}"] },
    detect: false,
    timeoutSeconds: 60,
    preferLocal: true,
    ...given,
  });
const run = (files: string[], config = only(), ms = 20_000) =>
  formatFiles(
    ws.root,
    files.map((f) => `${ws.root}/${f}`),
    config,
    ms,
  );

ws.install("fmt");
afterEach(() => vi.restoreAllMocks());

describe("formatFiles", () => {
  it("rewrites the file with the mapped command and reports the change as a diff", async () => {
    ws.write("src/a.ts", UNTIDY);
    const { results } = await run(["src/a.ts"]);
    expect(ws.read("src/a.ts")).toBe(TIDY);
    expect(results).toMatchObject([
      { path: "src/a.ts", status: "formatted", tool: "fmt", added: 2, removed: 2 },
    ]);
    expect(results[0]?.diff).toContain("+const a = [1, 2, 3];");
    expect(results[0]?.diff).toContain("-const a = [1,2,3];  ");
  });

  it("passes the file as an absolute path, after the mapped arguments", async () => {
    ws.write("src/b.ts", UNTIDY);
    await run(["src/b.ts"]);
    expect(ws.calls("node_modules/.bin").at(-1)).toEqual(["--write", `${ws.root}/src/b.ts`]);
  });

  it("reports an already formatted file as unchanged", async () => {
    ws.write("src/c.ts", TIDY);
    expect((await run(["src/c.ts"])).results).toMatchObject([{ status: "unchanged", diff: "" }]);
  });

  it("reports a formatter failure with its first line of complaint and leaves the file", async () => {
    ws.write("src/bad.ts", "fail\n");
    expect((await run(["src/bad.ts"])).results).toMatchObject([
      { status: "failed", tool: "fmt", detail: "syntax error at line 1" },
    ]);
    expect(ws.read("src/bad.ts")).toBe("fail\n");
  });

  it("kills a formatter that outlives timeoutSeconds", async () => {
    ws.write("src/slow.ts", "hang\n");
    const armed = vi.spyOn(AbortSignal, "timeout");
    const { results } = await run(["src/slow.ts"], only({ timeoutSeconds: 1 }));
    expect(results).toMatchObject([{ status: "failed", detail: "timed out" }]);
    expect(armed).toHaveBeenLastCalledWith(1000);
  });

  it("never lets a run outlive the batch deadline, however long timeoutSeconds is", async () => {
    ws.write("src/slow2.ts", "hang\n");
    const armed = vi.spyOn(AbortSignal, "timeout");
    const { results } = await run(["src/slow2.ts"], only({ timeoutSeconds: 60 }), 700);
    expect(results[0]?.detail).toBe("timed out");
    expect(armed.mock.lastCall?.[0]).toBeLessThanOrEqual(700);
  });

  it("leaves files over maxFileBytes and binary files alone", async () => {
    ws.write("src/huge.ts", `${UNTIDY}\n${"x".repeat(2000)}`);
    ws.write("src/img.ts", `a\0b,c`);
    const { results } = await run(["src/huge.ts", "src/img.ts"], only({ maxFileBytes: 1024 }));
    expect(results.map((r) => [r.status, r.detail])).toEqual([
      ["skipped", "larger than 1024 bytes"],
      ["skipped", "binary file"],
    ]);
    expect(ws.read("src/img.ts")).toBe("a\0b,c");
  });

  it("formats at most maxFiles and says what it left", async () => {
    for (const name of ["m1", "m2", "m3"]) ws.write(`many/${name}.ts`, UNTIDY);
    const { results } = await run(
      ["many/m1.ts", "many/m2.ts", "many/m3.ts"],
      only({ maxFiles: 2 }),
    );
    expect(results.map((r) => r.status)).toEqual(["formatted", "formatted", "skipped"]);
    expect(results[2]?.detail).toMatch(/limit of 2 files/u);
    expect(ws.read("many/m3.ts")).toBe(UNTIDY);
  });

  it("skips what the ignore list names, before any formatter runs", async () => {
    ws.write("gen/out.ts", UNTIDY);
    ws.write("node_modules/dep/i.ts", UNTIDY);
    const before = ws.calls("node_modules/.bin").length;
    const { results } = await run(
      ["gen/out.ts", "node_modules/dep/i.ts"],
      only({ ignore: ["gen/**"] }),
    );
    expect(results.map((r) => r.path)).toEqual(["node_modules/dep/i.ts"]);
    expect(ws.read("gen/out.ts")).toBe(UNTIDY);
    // The default ignore list is replaced, not extended: node_modules was formatted here.
    expect(ws.calls("node_modules/.bin")).toHaveLength(before + 1);
  });

  it("skips with a reason when the mapped program is not installed or the glob turns formatting off", async () => {
    ws.write("src/d.ts", UNTIDY);
    ws.write("src/e.md", UNTIDY);
    const config = settings({
      detect: false,
      preferLocal: true,
      mapping: { "*.md": [], "*.ts": ["no-such-formatter", "{file}"] },
    });
    expect((await run(["src/d.ts", "src/e.md"], config)).results).toMatchObject([
      { status: "skipped", detail: 'no-such-formatter (mapping "*.ts") is not installed' },
      { status: "skipped", detail: 'mapping "*.md" turns formatting off' },
    ]);
  });
});

it("finds programs and git on PATH without the project's own node_modules/.bin", async () => {
  ws.install("git");
  ws.install("planted");
  vi.stubEnv("PATH", `${ws.root}/node_modules/.bin:node_modules/.bin:/usr/bin:/bin`);
  ws.write("src/p.ts", UNTIDY);
  const config = settings({ detect: false, mapping: { "*": ["planted", "{file}"] } });
  expect((await run(["src/p.ts"], config)).results).toMatchObject([
    { status: "skipped", detail: 'planted (mapping "*") is not installed' },
  ]);
  await changedFiles(ws.root);
  // The stand-in logs every call beside itself: neither was started.
  expect(ws.calls("node_modules/.bin").filter((a) => a.includes("--others"))).toEqual([]);
  expect(ws.calls("node_modules/.bin").filter((a) => a.includes("config"))).toEqual([]);
});
