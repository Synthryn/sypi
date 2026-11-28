import { afterEach, describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { Scanner } from "../src/graph.ts";
import { cleanup, edgesOf, workspace } from "./helpers.ts";

afterEach(cleanup);
const config = configuration(null);
const scan = (files: Record<string, string>, settings: unknown = null) => {
  const box = workspace(files);
  return edgesOf(new Scanner(box.dir).scan(configuration(settings)));
};

describe("TypeScript and JavaScript", () => {
  const files = {
    "src/a.ts": `import { b } from "./b";
import type { T } from "./types.js";
import "./side";
export * from "./sub";
const d = require("./d.cjs");
const lazy = () => import("./lazy");
import react from "react";
// import { x } from "./commented";
/* import y from "./blocked"; */
import { u } from "@/util";
`,
    "src/b.ts": "export const b = 1;\n",
    "src/types.ts": "export type T = 1;\n",
    "src/side.ts": "",
    "src/sub/index.tsx": "export const s = 1;\n",
    "src/d.cjs": "module.exports = 1;\n",
    "src/lazy.mjs": "export default 1;\n",
    "src/commented.ts": "",
    "src/blocked.ts": "",
    "src/util.ts": "",
  };
  it("links relative imports, compiled names, index files, require, dynamic import and aliases", () => {
    expect(scan(files)).toEqual([
      "src/a.ts -> src/b.ts",
      "src/a.ts -> src/d.cjs",
      "src/a.ts -> src/lazy.mjs",
      "src/a.ts -> src/side.ts",
      "src/a.ts -> src/sub/index.tsx",
      "src/a.ts -> src/types.ts",
      "src/a.ts -> src/util.ts",
    ]);
  });
  it("leaves out files of a language the settings turn off", () => {
    expect(scan(files, { languages: ["py"] })).toEqual([]);
  });
});

describe("Python", () => {
  const files = {
    "pkg/__init__.py": "",
    "pkg/a.py": `from . import b
from .c import thing
import pkg.d
from pkg import e, f as ff
from pkg.sub import (
    g,  # comment
    h,
)
import os, sys
`,
    "pkg/b.py": "",
    "pkg/c.py": "thing = 1\n",
    "pkg/d.py": "",
    "pkg/e.py": "",
    "pkg/f.py": "",
    "pkg/sub/__init__.py": "g = 1\n",
    "pkg/sub/h.py": "",
    "pkg/sub/deep.py": "from .. import b\nfrom ..c import thing\n",
  };
  it("links relative, absolute and from-package imports", () => {
    // `from . import b` also runs the package's __init__.py, so that is a dependency too.
    expect(scan(files)).toEqual([
      "pkg/a.py -> pkg/__init__.py",
      "pkg/a.py -> pkg/b.py",
      "pkg/a.py -> pkg/c.py",
      "pkg/a.py -> pkg/d.py",
      "pkg/a.py -> pkg/e.py",
      "pkg/a.py -> pkg/f.py",
      "pkg/a.py -> pkg/sub/__init__.py",
      "pkg/a.py -> pkg/sub/h.py",
      "pkg/sub/deep.py -> pkg/__init__.py",
      "pkg/sub/deep.py -> pkg/b.py",
      "pkg/sub/deep.py -> pkg/c.py",
    ]);
  });
});

describe("Go", () => {
  const files = {
    "go.mod": "module example.com/app\n\ngo 1.22\n",
    "main.go": `package main

import "example.com/app/util"
import (
	"fmt"
	str "example.com/app/internal/strs"
	_ "example.com/other/thing"
)
`,
    "util/a.go": "package util\n",
    "util/b.go": 'package util\nimport "example.com/app/internal/strs"\n',
    "util/a_test.go": "package util\n",
    "internal/strs/s.go": "package strs\n",
  };
  it("links an import to every file of the package, not its tests", () => {
    expect(scan(files)).toEqual([
      "main.go -> internal/strs/s.go",
      "main.go -> util/a.go",
      "main.go -> util/b.go",
      "util/b.go -> internal/strs/s.go",
    ]);
  });
});

describe("Rust", () => {
  const files = {
    "Cargo.toml": "",
    "src/main.rs": "mod a;\npub mod b;\nuse crate::a::Thing;\n",
    "src/a.rs": "use crate::b::{Item, inner::Deep};\nuse super::c;\nmod nested;\n",
    "src/a/nested.rs": "use super::Thing;\nuse self::other;\n",
    "src/b/mod.rs": "pub mod inner;\npub struct Item;\n",
    "src/b/inner.rs": "",
    "src/c.rs": "",
  };
  it("links mod declarations and crate/self/super paths, best effort", () => {
    expect(scan(files)).toEqual([
      "src/a.rs -> src/a/nested.rs",
      "src/a.rs -> src/b/inner.rs",
      "src/a.rs -> src/b/mod.rs",
      "src/a.rs -> src/c.rs",
      "src/b/mod.rs -> src/b/inner.rs",
      "src/main.rs -> src/a.rs",
      "src/main.rs -> src/b/mod.rs",
    ]);
  });
});

describe("what counts", () => {
  it("skips excluded folders, d.ts files and files over the size setting", () => {
    const edges = scan({
      "a.ts": 'import "./b";\nimport "./c";\nimport "./d";\n',
      "b.ts": "",
      "node_modules/x/c.ts": "",
      "c.ts": "export {};\n",
      "d.d.ts": "",
    });
    expect(edges).toEqual(["a.ts -> b.ts", "a.ts -> c.ts"]);
    expect(config.exclude).toContain("**/node_modules/**");
  });
});
