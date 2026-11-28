// Real profilers where they exist: macOS `sample` and the Go toolchain.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, project, scope } from "./helpers.ts";

afterEach(cleanup);
const hasGo =
  spawnSync("go", ["version"], {
    env: { PATH: "/opt/homebrew/bin:/usr/local/go/bin:/usr/local/bin:/usr/bin" },
  }).status === 0;

const run = (box: ReturnType<typeof app>, input: Record<string, unknown>) =>
  box.profiler.invoke(
    "occurrence",
    scope,
    "profile.run",
    input as never,
    120000,
    new AbortController().signal,
  );

describe("real profilers", () => {
  it.runIf(process.platform === "darwin")(
    "profiles a command with macOS sample",
    async () => {
      const p = project();
      writeFileSync(
        join(p.workspace, "long.js"),
        "function spin() { const end = Date.now() + 1500; let x = 0; while (Date.now() < end) x += Math.sqrt(x + 1); return x; }\nspin();\n",
      );
      const result = await run(app(p.workspace, p.data), {
        command: `${process.execPath} long.js`,
        kind: "sample",
      });
      expect(result.ok, `${result.summary} ${result.output}`).toBe(true);
      expect(result.unit).toBe("us");
      expect(result.rows.length).toBeGreaterThan(0);
    },
    60000,
  );

  it.runIf(hasGo)(
    "profiles go test through its pprof file",
    async () => {
      const p = project();
      const pkg = p.workspace;
      writeFileSync(join(pkg, "go.mod"), "module prof\n\ngo 1.21\n");
      writeFileSync(
        join(pkg, "prof_test.go"),
        'package prof\n\nimport "testing"\n\nfunc fib(n int) int {\n\tif n < 2 {\n\t\treturn n\n\t}\n\treturn fib(n-1) + fib(n-2)\n}\n\nfunc TestFib(t *testing.T) {\n\tif fib(39) == 0 {\n\t\tt.Fatal()\n\t}\n}\n',
      );
      const result = await run(app(p.workspace, p.data), { command: "go test -count=1 ." });
      expect(result.ok, `${result.summary} ${result.output}`).toBe(true);
      expect(result.kind).toBe("go");
      expect(result.rows[0]?.[0]).toBe("prof.fib");
      expect(result.tree).toContain("prof.fib");
    },
    120000,
  );
});
