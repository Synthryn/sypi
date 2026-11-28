import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { NAME } from "./config.ts";
import { PadError } from "./host.ts";

export interface Pad {
  readonly name: string;
  readonly text: string;
  /** When the file last changed. */
  readonly updated: number;
}
export interface Limits {
  readonly maxPads: number;
  readonly maxPadBytes: number;
}

const PINNED = ".pinned";

/** The data folder is shared by every workspace; each keeps its pads in a folder named by a digest of its path. */
export const padsFolder = (dataDirectory: string, workspace: string) =>
  join(dataDirectory, "pads", createHash("sha256").update(workspace).digest("hex").slice(0, 16));

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Checks a name and a text against the limits; the error says what to change. */
export function check(name: string, text: string, limits: Limits): void {
  if (!NAME.test(name))
    throw new PadError(
      `Name “${name}” is not allowed: up to 48 letters, digits, spaces, dots, dashes or underscores.`,
    );
  if (text.includes("\0")) throw new PadError("A pad cannot contain a NUL character.");
  if (Buffer.byteLength(text) > limits.maxPadBytes)
    throw new PadError(`A pad holds at most ${limits.maxPadBytes} bytes.`);
}

/** What `text` becomes with `added` appended on a line of its own. */
export const appended = (text: string, added: string) =>
  text === "" ? added : `${text}${text.endsWith("\n") ? "" : "\n"}${added}`;

/** Pads as markdown files in a folder: `<root>/<name>.md`, and the pinned pad's name in `.pinned`. */
export class Store {
  constructor(private readonly root: string) {
    mkdirSync(root, { recursive: true });
  }

  private path(name: string) {
    return join(this.root, `${name}.md`);
  }

  /** Every pad; a file whose name is not a pad name is left alone. */
  all(): Pad[] {
    return readdirSync(this.root, { withFileTypes: true }).flatMap((entry) => {
      const name = entry.name.slice(0, -3);
      if (!entry.isFile() || !entry.name.endsWith(".md") || !NAME.test(name)) return [];
      const file = join(this.root, entry.name);
      return [{ name, text: readFileSync(file, "utf8"), updated: statSync(file).mtimeMs }];
    });
  }

  find(name: string): Pad | undefined {
    return this.all().find((pad) => same(pad.name, name.trim()));
  }

  private pinnedName(): string {
    try {
      return readFileSync(join(this.root, PINNED), "utf8");
    } catch {
      return "";
    }
  }

  /** The pinned pad, when one is pinned and still exists. */
  pinned(): Pad | undefined {
    return this.find(this.pinnedName());
  }
  pin(name: string | undefined) {
    if (name === undefined) rmSync(join(this.root, PINNED), { force: true });
    else writeFileSync(join(this.root, PINNED), name);
  }

  /** Keeps a pad; `replaces` is the name it renames. A name another pad has is refused. */
  save(name: string, text: string, limits: Limits, replaces = name): "created" | "updated" {
    check(name, text, limits);
    const pads = this.all();
    const clash = pads.find((pad) => same(pad.name, name) && !same(pad.name, replaces));
    if (clash) throw new PadError(`There is already a pad “${clash.name}”.`);
    const old = pads.find((pad) => same(pad.name, replaces));
    if (!old && pads.length >= limits.maxPads)
      throw new PadError(`At most ${limits.maxPads} pads are kept; delete one first.`);
    // A name that differs from the pad's own only in case keeps the pad's file.
    const target = this.path(old !== undefined && same(old.name, name) ? old.name : name);
    writeFileSync(`${target}.tmp`, text);
    renameSync(`${target}.tmp`, target);
    if (old !== undefined && !same(old.name, name)) {
      rmSync(this.path(old.name), { force: true });
      if (same(this.pinnedName(), old.name)) this.pin(name);
    }
    return old ? "updated" : "created";
  }

  remove(name: string) {
    rmSync(this.path(name), { force: true });
    if (same(this.pinnedName(), name)) this.pin(undefined);
  }
}
