import { describe, expect, it } from "vitest";
import {
  findTrigger,
  pathCandidates,
} from "../../../../../apps/sypi/src/features/composer/providers.ts";
import { defaultConfig } from "../../../../../apps/sypi/src/config/schema.ts";

const config = defaultConfig("").composer;
const first = (paths: string[], query: string) => pathCandidates(paths, query, config)[0]?.key;

describe("@ path ranking", () => {
  it("puts scattered letters that start words first", () => {
    const paths = ["codex-rs/tui/src/snapshots/codex_tui__a_p_p.snap", "codex-rs/tui/src/app.rs"];
    expect(first(paths, "tuiapp")).toBe("codex-rs/tui/src/app.rs");
    expect(first(["a/xgxrxpxh.c", "kitty/graphics.c"], "grph")).toBe("kitty/graphics.c");
  });

  it("prefers a file near the root over a deep one that matches a little better", () => {
    expect(first(["a/b/c/d/e/f/README", "README.md"], "readme")).toBe("README.md");
  });

  it("matches every word of an open quoted mention, in any order", () => {
    const context = findTrigger('see @"graphics kitty', config);
    expect(context).toEqual({ kind: "file", query: "graphics kitty", start: 4 });
    const paths = ["kitty/boss.py", "tools/graphics.go", "kitty/graphics.c"];
    expect(pathCandidates(paths, "graphics kitty", config).map((hit) => hit.key)).toEqual([
      "kitty/graphics.c",
    ]);
    expect(findTrigger('see @"a b.txt" and', config)).toBeUndefined();
  });

  it("keeps the first places that were already right on two large trees", () => {
    // Each wanted file beside what ranked near it on the measured kitty and codex trees.
    const paths = [
      "kitty/glfw.c",
      "glfw/xkb_glfw.c",
      "glfw/dbus_glfw.c",
      "kitty/graphics.c",
      "kitty/graphics.h",
      "tools/tui/graphics/",
      "tools/vt/graphics.go",
      "kitty/boss.py",
      "shell-integration/ssh/bootstrap.sh",
      "docs/kittens/broadcast.rst",
      "kittens/ssh/main.go",
      "kittens/ssh/main.py",
      "kittens/ssh/main_test.go",
      "Makefile",
      "docs/Makefile",
      "kitty/conf/types.py",
      "tools/icons/file-types.go",
      "kitty/options/types.py",
      "setup.py",
      "kitty/fonts/features.py",
      "codex-rs/Cargo.toml",
      "codex-rs/cli/Cargo.toml",
      "codex-rs/tui/src/app.rs",
      "codex-rs/ext/connectors/src/plugin_app.rs",
      "codex-rs/tui/src/lib.rs",
      "codex-rs/tui/src/lib_tests.rs",
      "codex-rs/lmstudio/src/lib.rs",
    ];
    const wanted = {
      "glfw.c": "kitty/glfw.c",
      graphics: "kitty/graphics.c",
      grph: "kitty/graphics.c",
      "graphics.c": "kitty/graphics.c",
      boss: "kitty/boss.py",
      sshmain: "kittens/ssh/main.go",
      Makefile: "Makefile",
      conftypes: "kitty/conf/types.py",
      "options/types": "kitty/options/types.py",
      setup: "setup.py",
      "Cargo.toml": "codex-rs/Cargo.toml",
      "app.rs": "codex-rs/tui/src/app.rs",
      "tui/lib": "codex-rs/tui/src/lib.rs",
    };
    expect(
      Object.fromEntries(Object.keys(wanted).map((query) => [query, first(paths, query)])),
    ).toEqual(wanted);
  });
});
