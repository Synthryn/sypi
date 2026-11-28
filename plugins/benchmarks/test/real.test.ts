// Real runners where they exist: the Go toolchain and hyperfine.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { app, call, cleanup, project } from "./helpers.ts";

afterEach(cleanup);
const has = (program: string, args: string[]) =>
  spawnSync(program, args, {
    env: {
      PATH: "/opt/homebrew/bin:/usr/local/go/bin:/usr/local/bin:/usr/bin:/Users/dev/.local/share/mise/installs/github-sharkdp-hyperfine/1.20.0",
    },
  }).status === 0;

describe("real runners", () => {
  it.runIf(has("go", ["version"]))(
    "runs go test -bench and compares with a saved baseline",
    async () => {
      const p = project();
      writeFileSync(join(p.workspace, "go.mod"), "module b\n\ngo 1.21\n");
      writeFileSync(
        join(p.workspace, "b_test.go"),
        'package b\n\nimport "testing"\n\nfunc BenchmarkSum(b *testing.B) {\n\tfor i := 0; i < b.N; i++ {\n\t\ts := 0\n\t\tfor j := 0; j < 100; j++ {\n\t\t\ts += j\n\t\t}\n\t\t_ = s\n\t}\n}\n',
      );
      const box = app(p.workspace, p.data);
      const first = await call(
        box,
        "bench.run",
        { suite: "go", saveAs: "real" },
        undefined,
        120000,
      );
      expect(first).toMatchObject({ ok: true, suite: "go" });
      expect(first.rows[0]?.[0]).toBe("BenchmarkSum");
      const second = await call(
        box,
        "bench.run",
        { suite: "go", baseline: "real" },
        undefined,
        120000,
      );
      expect(second.ok).toBe(true);
      expect(second.columns).toContain("Change");
    },
    120000,
  );

  it.runIf(has("hyperfine", ["--version"]))(
    "runs hyperfine on the commands of the settings",
    async () => {
      const p = project();
      const box = app(p.workspace, p.data, { hyperfine: ["true"] });
      const result = await call(box, "bench.run", { suite: "hyperfine" }, undefined, 120000);
      expect(result).toMatchObject({ ok: true, suite: "hyperfine" });
      expect(result.rows[0]?.[0]).toBe("true");
    },
    60000,
  );
});
