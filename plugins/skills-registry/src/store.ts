import { randomBytes, randomUUID } from "node:crypto";
import {
  constants,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { collect, isSkillName, type PackageFile, type SkillPackage } from "./skill.ts";
import { isRecord } from "@synthryn/sypi/sdk/host";

export interface Install {
  readonly name: string;
  /** Where it was installed from: a folder, a `host/path` git source, or `drafted`. */
  readonly source: string;
  /** The URL or folder to fetch again for an update; absent for drafted skills. */
  readonly origin?: string;
  readonly commit?: string;
  readonly digest: string;
  readonly installedAt: string;
}
interface Registry {
  readonly version: 1;
  readonly skills: { readonly [root: string]: { readonly [name: string]: Install } };
}

export interface Entry {
  readonly name: string;
  readonly description: string;
  readonly files: number;
  readonly bytes: number;
  readonly digest: string;
  /** Set when this plugin installed it; absent for folders that were already there. */
  readonly record?: Install;
}

const isText = (value: unknown) => typeof value === "string";
const isInstall = (value: unknown): value is Install =>
  isRecord(value) &&
  ["name", "source", "digest", "installedAt"].every((key) => isText(value[key])) &&
  ["origin", "commit"].every((key) => value[key] === undefined || isText(value[key]));
const isRegistry = (value: unknown): value is Registry =>
  isRecord(value) &&
  value["version"] === 1 &&
  isRecord(value["skills"]) &&
  Object.values(value["skills"]).every(
    (root) => isRecord(root) && Object.values(root).every(isInstall),
  );

/** The folder skills are installed into: absolute, or relative to the workspace; `~` is the home. */
export function skillsRoot(workspace: string, setting: string): string {
  const text =
    setting === "~" || setting.startsWith("~/") ? join(homedir(), setting.slice(1)) : setting;
  return resolve(workspace, text);
}

export class Store {
  constructor(private readonly stateDirectory: string) {}
  private get file(): string {
    return join(this.stateDirectory, "installed.json");
  }
  /** A registry that is not valid is set aside as `.bad-<time>`: it only holds update provenance, but the next write must not erase it. */
  private read(): Registry {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, skills: {} };
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (isRegistry(parsed)) return parsed;
    setAside(this.file);
    return { version: 1, skills: {} };
  }
  private write(next: Registry): void {
    mkdirSync(this.stateDirectory, { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${randomBytes(4).toString("hex")}`;
    writeFileSync(temp, `${JSON.stringify(next, null, 1)}\n`, { mode: 0o600 });
    renameSync(temp, this.file);
  }
  record(root: string, name: string): Install | undefined {
    return this.read().skills[root]?.[name];
  }
  /** Every skill folder in `root`, with what this plugin knows about where it came from. */
  list(root: string): Entry[] {
    if (!existsSync(root)) return [];
    const entries: Entry[] = [];
    for (const item of readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isSkillName(entry.name))
      .toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
      const collected = collect(join(root, item.name));
      if (!collected.ok) continue;
      const record = this.record(root, item.name);
      entries.push({
        name: item.name,
        description: collected.pkg.description,
        files: collected.pkg.files.length,
        bytes: collected.pkg.bytes,
        digest: collected.pkg.digest,
        ...(record ? { record } : {}),
      });
    }
    return entries;
  }
  /** Writes a package next to its final place, then swaps it in; an old copy is replaced whole. */
  install(
    root: string,
    pkg: SkillPackage,
    source: Omit<Install, "name" | "digest" | "installedAt">,
  ): void {
    if (!isSkillName(pkg.name)) throw new Error("Invalid skill name");
    const target = join(root, pkg.name);
    const existing = existsSync(target) || isLink(target);
    if (existing && !this.record(root, pkg.name))
      throw new Error(`${pkg.name} already exists in ${root} and was not installed here`);
    if (isLink(target)) throw new Error(`${target} is a symbolic link`);
    mkdirSync(root, { recursive: true });
    const stage = join(root, `.incoming-${pkg.name}-${randomBytes(4).toString("hex")}`);
    try {
      for (const file of pkg.files) put(stage, file);
      const backup = `${stage}.old`;
      if (existing) renameSync(target, backup);
      renameSync(stage, target);
      if (existing) rmSync(backup, { recursive: true, force: true });
    } catch (error) {
      rmSync(stage, { recursive: true, force: true });
      throw error;
    }
    const registry = this.read();
    this.write({
      ...registry,
      skills: {
        ...registry.skills,
        [root]: {
          ...registry.skills[root],
          [pkg.name]: {
            ...source,
            name: pkg.name,
            digest: pkg.digest,
            installedAt: new Date().toISOString(),
          },
        },
      },
    });
  }
  /** Deletes a skill this plugin installed. */
  remove(root: string, name: string): void {
    if (!this.record(root, name))
      throw new Error(`${name} was not installed by the skills registry`);
    const target = join(root, name);
    if (isLink(target)) throw new Error(`${target} is a symbolic link`);
    rmSync(target, { recursive: true, force: true });
    const registry = this.read();
    const rest = Object.fromEntries(
      Object.entries(registry.skills[root] ?? {}).filter(([key]) => key !== name),
    );
    this.write({ ...registry, skills: { ...registry.skills, [root]: rest } });
  }
  /** The files of an installed skill, for a diff against a newer version. */
  files(root: string, name: string): readonly PackageFile[] {
    const collected = collect(join(root, name));
    return collected.ok ? collected.pkg.files : [];
  }
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function put(stage: string, file: PackageFile): void {
  const path = join(stage, file.path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, file.bytes, { mode: 0o644, flag: "wx" });
}

/** Takes `held` to a fresh `<file>.bad-<time>` name: a link, which never replaces an earlier copy, or a copy where the filesystem has no hard links. */
function finishSetAside(file: string, held: string): string {
  for (let n = 0; ; n++) {
    const aside = `${file}.bad-${Date.now()}${n === 0 ? "" : `-${n}`}`;
    try {
      try {
        linkSync(held, aside);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error;
        copyFileSync(held, aside, constants.COPYFILE_EXCL);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    unlinkSync(held);
    return aside;
  }
}

/**
 * Moves a damaged file to `<file>.bad-<time>` and returns that path. The file is first taken by an
 * atomic rename to a unique name, so a good file another process writes to the same path afterwards
 * is never removed. A `<file>.held-*` left by a crash between that rename and the final name is
 * finished first.
 */
export function setAside(file: string): string {
  const prefix = `${basename(file)}.held-`;
  for (const name of readdirSync(dirname(file)))
    if (name.startsWith(prefix)) finishSetAside(file, join(dirname(file), name));
  const held = `${file}.held-${randomUUID()}`;
  renameSync(file, held);
  return finishSetAside(file, held);
}
