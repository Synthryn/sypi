import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { DEFAULTS } from "../src/config.ts";
import { Kernel, type Language, type RunOptions } from "../src/kernel.ts";
import { launchFor } from "../src/launch.ts";
import { alive, PYTHON_PLOT, scratch } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const cwd = scratch("kernel");
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

const launchOf = (language: Language) => {
  const launch = launchFor(language, DEFAULTS, cwd);
  if ("problem" in launch) throw new Error(launch.problem);
  return launch;
};
const hasPython = !("problem" in launchFor("python", DEFAULTS, cwd));
const options = (
  language: Language,
  code: string,
  extra: Partial<RunOptions> = {},
): RunOptions => ({
  code,
  timeoutMs: 10000,
  maxOutputBytes: 4000,
  maxRows: 50,
  maxColumns: 20,
  launch: launchOf(language),
  idleMs: 0,
  ...extra,
});

describe.each([
  { language: "python" as const, skip: !hasPython },
  { language: "javascript" as const, skip: false },
])("$language kernel", ({ language, skip }) => {
  const kernel = new Kernel(language);
  const cell = (code: string, extra: Partial<RunOptions> = {}) =>
    kernel.run(options(language, code, extra));
  const say = language === "python" ? "print" : "console.log";
  const stderr =
    language === "python" ? "import sys; print('bad', file=sys.stderr)" : "console.error('bad')";
  const table =
    language === "python"
      ? "[{'a': 1, 'b': 'x'}, {'a': 2, 'b': 'y'}]"
      : "[{ a: 1, b: 'x' }, { a: 2, b: 'y' }]";
  const fail = language === "python" ? "1 / 0" : "null.x";
  const spin = language === "python" ? "while True: pass" : "for (;;) {}";
  afterAll(async () => void (await kernel.stop()));

  it.skipIf(skip)(
    "keeps variables between cells and reports stdout, stderr and the last value",
    async () => {
      const set = language === "python" ? "count = 41" : "var count = 41";
      expect((await cell(set)).ok).toBe(true);
      const first = await cell(`${say}('hello'); ${stderr}; count + 1`);
      expect(first).toMatchObject({ ok: true, stdout: "hello\n", stderr: "bad\n", killed: false });
      expect(first.displays).toEqual([{ kind: "text", text: "42" }]);
      expect(first.version).not.toBe("");
      expect(kernel.status()).toMatchObject({ state: "idle", cells: 2 });
    },
  );

  it.skipIf(skip)(
    "turns a list of records into a table and a raised error into a traceback",
    async () => {
      const shown = await cell(table);
      expect(shown.displays).toEqual([
        {
          kind: "table",
          columns: ["a", "b"],
          rows: [
            ["1", "x"],
            ["2", "y"],
          ],
          total: 2,
        },
      ]);
      const broken = await cell(fail);
      expect(broken.ok).toBe(false);
      expect(broken.error).toMatch(/ZeroDivisionError|TypeError/u);
      expect(broken.error).not.toContain("drivers");
      // The kernel survives an error and keeps its variables.
      expect((await cell("count")).displays).toEqual([{ kind: "text", text: "41" }]);
    },
  );

  it.skipIf(skip)("caps what a cell prints and says how much was cut", async () => {
    const loud = language === "python" ? "print('x' * 10000)" : "console.log('x'.repeat(10000))";
    const result = await cell(loud, { maxOutputBytes: 1000 });
    expect(result.stdout.length).toBe(1000);
    expect(result.dropped).toBeGreaterThan(9000);
    expect(result.stdout).not.toContain("SYPI-END");
  });

  it.skipIf(skip)("caps table rows and columns while the cell is still running", async () => {
    const rows =
      language === "python"
        ? "[{'n': i, 'sq': i * i} for i in range(1000)]"
        : "Array.from({ length: 1000 }, (_, i) => ({ n: i, sq: i * i }))";
    const result = await cell(rows, { maxRows: 3, maxColumns: 1 });
    expect(result.displays).toEqual([
      { kind: "table", columns: ["n"], rows: [["0"], ["1"], ["2"]], total: 1000 },
    ]);
  });

  it.skipIf(skip)("stops a runaway cell at the limit and starts a fresh kernel after", async () => {
    // The limit runs out only once the cell is running, however slowly it started.
    const marker = join(cwd, `spinning-${language}`);
    const mark =
      language === "python"
        ? `open(${JSON.stringify(marker)}, "w").close()`
        : `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "")`;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let running: ReturnType<typeof cell>;
    try {
      running = cell(`${mark}\n${spin}`, { timeoutMs: 600 });
      await eventually(() => expect(existsSync(marker)).toBe(true));
      vi.advanceTimersByTime(600);
    } finally {
      vi.useRealTimers();
    }
    const timed = await running;
    expect(timed.timedOut).toBe(true);
    expect(timed.ok).toBe(false);
    // Python is interrupted and keeps its state; node cannot be, so it restarts.
    const next = await cell(language === "python" ? "count" : "typeof count");
    expect(next.displays).toEqual([
      { kind: "text", text: language === "python" ? "41" : "'undefined'" },
    ]);
    expect(next.restartedBecause === undefined).toBe(language === "python");
  });

  it.skipIf(skip)("reset discards variables", async () => {
    await cell(language === "python" ? "gone = 1" : "var gone = 1");
    const pid = kernel.status().pid ?? 0;
    expect(await kernel.stop()).toBe(true);
    expect(kernel.status().state).toBe("off");
    await eventually(() => expect(alive(pid)).toBe(false));
    const fresh = await cell(language === "python" ? "'gone' in globals()" : "typeof gone");
    expect(fresh.restartedBecause).toBeUndefined();
    expect(fresh.displays).toEqual([
      { kind: "text", text: language === "python" ? "False" : "'undefined'" },
    ]);
  });

  it.skipIf(skip)("reports a kernel that died during the cell", async () => {
    const die = language === "python" ? "import os; os._exit(3)" : "process.exit(3)";
    const dead = await cell(die);
    expect(dead).toMatchObject({ ok: false, killed: true, timedOut: false });
    expect(dead.error).toContain("ended during the cell");
    const next = await cell("1 + 1");
    expect(next.restartedBecause).toContain("ended during the cell");
    expect(next.displays).toEqual([{ kind: "text", text: "2" }]);
  });

  it.skipIf(skip)("output printed by a child process cannot corrupt a result", async () => {
    const spawnOut =
      language === "python"
        ? "import os; os.system('echo from-child'); 7"
        : "require('child_process').execSync('echo from-child', { stdio: 'inherit' }); 7";
    const result = await cell(spawnOut);
    expect(result.stdout).toContain("from-child");
    expect(result.displays).toEqual([{ kind: "text", text: "7" }]);
  });

  it.skipIf(skip)("cancelling stops the kernel", async () => {
    const controller = new AbortController();
    const running = cell(spin, { signal: controller.signal, timeoutMs: 20000 });
    await eventually(() => expect(kernel.status().state).toBe("busy"));
    const pid = kernel.status().pid ?? 0;
    controller.abort();
    expect(await running).toMatchObject({ killed: true, ok: false });
    await eventually(() => expect(alive(pid)).toBe(false));
  });

  it.skipIf(skip)("stops a kernel nobody used for the idle time", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await cell("1", { idleMs: 200 });
      expect(kernel.status().state).toBe("idle");
      await vi.advanceTimersByTimeAsync(200);
    } finally {
      vi.useRealTimers();
    }
    await eventually(() => expect(kernel.status().state).toBe("off"));
    expect((await cell("1")).restartedBecause).toContain("idle");
  });
});

describe("python results", () => {
  const kernel = new Kernel("python");
  afterAll(async () => void (await kernel.stop()));
  it.skipIf(!hasPython)("returns a PNG drawn by a cell as an image", async () => {
    const result = await kernel.run(options("python", PYTHON_PLOT));
    expect(result.ok).toBe(true);
    const image = result.displays[0];
    expect(image).toMatchObject({ kind: "image" });
    const bytes = Buffer.from(image?.kind === "image" ? image.data : "", "base64");
    expect(bytes.subarray(1, 4).toString()).toBe("PNG");
  });
});

describe("javascript results", () => {
  const kernel = new Kernel("javascript");
  afterAll(async () => void (await kernel.stop()));
  it("awaits a promise and shows a PNG buffer as an image", async () => {
    const result = await kernel.run(
      options(
        "javascript",
        "display(Buffer.from('89504e470d0a1a0a0000', 'hex')); (async () => { await new Promise((r) => setTimeout(r, 20)); return { done: true }; })()",
      ),
    );
    expect(result.displays.map((item) => item.kind)).toEqual(["image", "text"]);
    expect(result.displays[1]).toEqual({ kind: "text", text: '{\n  "done": true\n}' });
  });
  it("explains a redeclaration instead of failing silently", async () => {
    await kernel.run(options("javascript", "const x = 1"));
    const again = await kernel.run(options("javascript", "const x = 2"));
    expect(again.error).toContain("already been declared");
  });
});
