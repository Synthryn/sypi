import { statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/** Turns the file names a report holds (any machine's absolute paths, module paths) into workspace paths. */
export class Resolver {
  private readonly seen = new Map<string, string>();
  constructor(readonly root: string) {}

  private file(rel: string): boolean {
    try {
      return statSync(join(this.root, rel)).isFile();
    } catch {
      return false;
    }
  }

  private inside(abs: string): string | undefined {
    const rel = relative(this.root, abs);
    return rel === "" || rel.startsWith("..") || isAbsolute(rel)
      ? undefined
      : rel.split(sep).join("/");
  }

  /** `bases` are folders the report says its names are relative to. */
  resolve(name: string, bases: readonly string[] = []): string {
    const key = `${bases.join("\0")}\u0001${name}`;
    const known = this.seen.get(key);
    if (known !== undefined) return known;
    const found = this.find(name.replaceAll("\\", "/"), bases);
    this.seen.set(key, found);
    return found;
  }

  private find(name: string, bases: readonly string[]): string {
    for (const candidate of [
      ...bases.map((base) => `${base.replaceAll("\\", "/")}/${name}`),
      name,
    ]) {
      const rel = this.inside(
        isAbsolute(candidate) ? resolve(candidate) : resolve(this.root, candidate),
      );
      if (rel !== undefined && this.file(rel)) return rel;
    }
    // Another machine's checkout or a module path: drop leading folders until a workspace file matches.
    const parts = name.split("/").filter((part) => part !== "" && part !== "." && part !== "..");
    for (let at = 0; at < parts.length - 1 && at < 12; at++) {
      const rest = parts.slice(at).join("/");
      if (this.file(rest)) return rest;
    }
    return name.replace(/^\.\//u, "");
  }
}
