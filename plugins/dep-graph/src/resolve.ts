import { posix } from "node:path";
import type { Ref } from "./parse.ts";

const TS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
/** A TypeScript import may name the compiled file: `./a.js` is `./a.ts`. */
const COMPILED: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};
const RUST_ROOT = ["lib.rs", "main.rs", "mod.rs"];

/** What imports are matched against: the files of the graph and the Go module names. */
export class Resolver {
  private readonly dirs = new Map<string, string[]>();

  constructor(
    private readonly files: ReadonlySet<string>,
    /** `go.mod` path -> module name. */
    private readonly goModules: ReadonlyMap<string, string>,
  ) {
    for (const file of files) {
      const dir = posix.dirname(file);
      this.dirs.set(dir, [...(this.dirs.get(dir) ?? []), file]);
    }
  }

  /** The files `ref`, written in `from`, points at. */
  resolve(from: string, ref: Ref): string[] {
    const found =
      ref.kind === "ts"
        ? this.typescript(from, ref.spec)
        : ref.kind === "py"
          ? this.python(from, ref)
          : ref.kind === "go"
            ? this.golang(from, ref.spec)
            : ref.kind === "mod"
              ? this.child(from, ref.name)
              : this.use(from, ref.path);
    return found.filter((file) => file !== from);
  }

  private has(path: string): string[] {
    return this.files.has(path) ? [path] : [];
  }

  private typescript(from: string, spec: string): string[] {
    const clean = spec.replace(/[?#].*$/u, "");
    const relative = clean.startsWith(".");
    // A bare name is tried from the workspace root and `src/` (a path alias such as `@/x` or `~/x`).
    const bases = relative
      ? [posix.join(posix.dirname(from), clean)]
      : ["", "src"].map((root) => posix.join(root, clean.replace(/^[@~]\//u, "")));
    for (const base of bases) {
      if (base.startsWith("..") || base.startsWith("/")) continue;
      const ext = posix.extname(base);
      const stem = base.slice(0, base.length - ext.length);
      const tries = [
        base,
        ...(COMPILED[ext] ?? []).map((swap) => stem + swap),
        ...TS_EXTENSIONS.map((add) => base + add),
        ...TS_EXTENSIONS.map((add) => posix.join(base, `index${add}`)),
      ];
      for (const path of tries) if (this.files.has(path)) return [path];
    }
    return [];
  }

  private python(from: string, ref: Extract<Ref, { kind: "py" }>): string[] {
    const parts = ref.module.split(".").filter(Boolean);
    const roots: string[] = [];
    if (ref.dots > 0) {
      let dir = posix.dirname(from);
      for (let up = 1; up < ref.dots; up += 1) dir = posix.dirname(dir);
      roots.push(dir);
    } else {
      roots.push("", "src");
      for (let dir = posix.dirname(from); dir !== "."; dir = posix.dirname(dir)) roots.push(dir);
    }
    for (const root of roots) {
      const base = posix.join(root, ...parts);
      const found = [
        ...ref.names.flatMap((name) => [
          ...this.has(posix.join(base, `${name}.py`)),
          ...this.has(posix.join(base, name, "__init__.py")),
        ]),
        ...(parts.length > 0 ? this.has(`${base}.py`) : []),
        ...this.has(posix.join(base, "__init__.py")),
      ];
      if (found.length > 0) return [...new Set(found)];
    }
    return [];
  }

  private golang(from: string, spec: string): string[] {
    for (const [mod, name] of this.goModules) {
      if (spec !== name && !spec.startsWith(`${name}/`)) continue;
      const dir = posix.join(posix.dirname(mod), spec.slice(name.length + 1));
      return (this.dirs.get(dir) ?? []).filter(
        (file) => file.endsWith(".go") && !file.endsWith("_test.go") && posix.dirname(from) !== dir,
      );
    }
    return [];
  }

  /** The folder a Rust file's child modules live in. */
  private home(file: string): string {
    return RUST_ROOT.includes(posix.basename(file))
      ? posix.dirname(file)
      : file.replace(/\.rs$/u, "");
  }

  private child(from: string, name: string, dir = this.home(from)): string[] {
    const flat = this.has(posix.join(dir, `${name}.rs`));
    return flat.length > 0 ? flat : this.has(posix.join(dir, name, "mod.rs"));
  }

  /** `use crate::a::b`, `self::a`, `super::a`: the deepest module the path names. */
  private use(from: string, path: readonly string[]): string[] {
    const [head, ...segs] = path;
    let dir = this.home(from);
    if (head === "crate") {
      dir = posix.dirname(from);
      while (posix.basename(dir) !== "src" && dir !== ".") dir = posix.dirname(dir);
      if (dir === ".") return [];
    } else if (head === "super") {
      dir = posix.dirname(dir);
      while (segs[0] === "super") {
        dir = posix.dirname(dir);
        segs.shift();
      }
    }
    let last: string[] = [];
    for (const seg of segs) {
      const next = this.child("", seg, dir);
      if (next.length === 0) break;
      last = next;
      dir = posix.join(dir, seg);
    }
    if (last.length > 0 || head !== "crate") return last;
    // Nothing below the crate root is named: the item lives in the root file itself.
    return [...this.has(posix.join(dir, "lib.rs")), ...this.has(posix.join(dir, "main.rs"))].slice(
      0,
      1,
    );
  }
}
