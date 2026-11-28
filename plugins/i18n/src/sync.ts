import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginHostEffectSpec } from "sypi/sdk/host";
import type { Missing } from "./compare.ts";
import type { Configuration, SyncMode } from "./config.ts";
import { templated, type LocaleFile } from "./discover.ts";
import { insertKeys, type Addition } from "./insert.ts";
import { MAX_WRITE, patchOf, type Patch } from "./patch.ts";
import type { Scan } from "./scanner.ts";

export interface Planned {
  /** The source key. */
  readonly key: string;
  readonly text: string;
  readonly value: string;
  readonly file: string;
}
export interface FileChange {
  readonly path: string;
  readonly absolute: string;
  readonly created: boolean;
  /** SHA-256 of the file as it was read, or null for a file that must not exist yet. */
  readonly expectedDigest: string | null;
  readonly patch: Patch;
  readonly keys: number;
}
export interface Plan {
  readonly locale: string;
  readonly mode: SyncMode;
  readonly items: readonly Planned[];
  readonly changes: readonly FileChange[];
  readonly skipped: readonly { key: string; why: string }[];
  /** Missing keys this plan leaves for another run. */
  readonly remaining: number;
}

export interface Options {
  /** Only these keys. */
  readonly keys?: readonly string[] | undefined;
  /** At most this many keys. */
  readonly limit?: number | undefined;
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const bytes = (text: string) => Buffer.byteLength(text);

/** The missing keys one sync covers, and how many it leaves. */
export function selection(scan: Scan, config: Configuration, locale: string, options: Options) {
  const report = scan.report.locales.find((item) => item.code === locale);
  if (!report) return undefined;
  const wanted =
    options.keys === undefined
      ? report.missing
      : report.missing.filter((item) => options.keys?.includes(item.key));
  const cap = Math.min(config.syncKeys, options.limit ?? config.syncKeys);
  return { missing: wanted.slice(0, cap), remaining: wanted.length - Math.min(wanted.length, cap) };
}

const isNested = (text: string) => {
  try {
    const tree: unknown = JSON.parse(text);
    return Object.values(tree as object).some(
      (value) => value !== null && typeof value === "object",
    );
  } catch {
    return false;
  }
};

/** The change that adds the missing keys to the locale's files; `values` holds translations by source key. */
export function plan(
  workspace: string,
  scan: Scan,
  config: Configuration,
  locale: string,
  mode: SyncMode,
  missing: readonly Missing[],
  remaining: number,
  values: ReadonlyMap<string, string> = new Map(),
): Plan {
  const source = scan.report.source;
  const files = scan.loaded.filter((item) => item.locale === locale).map((item) => item.file);
  const byTemplate = new Map(files.map((file) => [file.template, file]));
  const skipped: { key: string; why: string }[] = [];
  const groups = new Map<
    string,
    {
      file: LocaleFile | undefined;
      from: LocaleFile;
      adds: Addition[];
      keys: string[];
      texts: string[];
    }
  >();
  for (const item of missing)
    for (const key of item.keys) {
      const slot = source?.slots.get(key);
      if (!slot) continue;
      const text = slot.entry.value !== "" ? slot.entry.value : (slot.entry.origin ?? "");
      // The same file of this locale; else the one the source file's name gives; a lone file of a locale named some other way.
      const named = slot.file.template.includes("\0")
        ? templated(slot.file.template, locale)
        : undefined;
      const existing =
        byTemplate.get(slot.file.template) ??
        (named === undefined && files.length === 1 ? files[0] : undefined);
      const path = existing?.path ?? named;
      if (path === undefined) {
        skipped.push({ key, why: "no file of this locale holds it" });
        continue;
      }
      const prefix = slot.file.namespace === undefined ? "" : `${slot.file.namespace}:`;
      const value =
        mode === "empty"
          ? ""
          : mode === "translate" && values.has(key)
            ? (values.get(key) ?? "")
            : `${config.copyPrefix}${text}`;
      const group = groups.get(path) ?? {
        file: existing,
        from: slot.file,
        adds: [],
        keys: [],
        texts: [],
      };
      group.adds.push({ key: key.slice(prefix.length), value, plural: slot.entry.plural });
      group.keys.push(key);
      group.texts.push(text);
      groups.set(path, group);
    }
  const items: Planned[] = [];
  const changes: FileChange[] = [];
  let left = remaining;
  for (const [path, group] of groups) {
    const absolute = join(workspace, path);
    const created = group.file === undefined;
    if (created && existsSync(absolute)) {
      skipped.push(
        ...group.keys.map((key) => ({ key, why: `${path} exists but is not a locale file` })),
      );
      continue;
    }
    let before = "";
    try {
      before = created ? "" : readFileSync(absolute, "utf8");
    } catch {
      skipped.push(...group.keys.map((key) => ({ key, why: `${path} could not be read` })));
      continue;
    }
    const target = {
      format: group.from.format,
      text: before,
      root: group.file ? group.file.root : group.from.root === undefined ? undefined : locale,
      locale,
      plurals: group.file?.plurals,
      nested: group.from.format === "json" && isNested(group.from.text),
    };
    let count = group.adds.length;
    for (;;) {
      let inserted;
      try {
        inserted = insertKeys(target, group.adds.slice(0, count));
      } catch (error) {
        skipped.push(
          ...group.keys.map((key) => ({ key, why: `${path}: ${String(error).slice(0, 100)}` })),
        );
        count = group.adds.length;
        break;
      }
      const patch = patchOf(before, inserted.text);
      if (patch && bytes(patch.newText) > MAX_WRITE) {
        if (count === 1) {
          const why = `too large for one write: ${path} would be rewritten, not just added to (use its usual indentation)`;
          skipped.push(...group.keys.map((key) => ({ key, why })));
          count = group.adds.length;
          break;
        }
        count = Math.ceil(count / 2);
        continue;
      }
      const dropped = new Set(inserted.skipped.map((item) => item.key));
      skipped.push(
        ...inserted.skipped.map((item) => ({
          key: group.keys[group.adds.findIndex((add) => add.key === item.key)] ?? item.key,
          why: item.why,
        })),
      );
      group.adds.slice(0, count).forEach((add, at) => {
        if (!dropped.has(add.key))
          items.push({
            key: group.keys[at] ?? add.key,
            text: group.texts[at] ?? "",
            value: add.value,
            file: path,
          });
      });
      if (patch)
        changes.push({
          path,
          absolute,
          created,
          expectedDigest: created ? null : digest(before),
          patch,
          keys: count - dropped.size,
        });
      break;
    }
    left += group.adds.length - count;
  }
  return { locale, mode, items, changes, skipped, remaining: left };
}

/** Writes each file's change through the host, which asks the person to approve its diff; stops at the first refusal. */
export async function writeChanges(
  effect: (spec: PluginHostEffectSpec) => Promise<unknown>,
  planned: Plan,
): Promise<{ written: number; notes: string[] }> {
  let written = 0;
  const notes: string[] = [];
  for (const change of planned.changes) {
    try {
      await effect({
        kind: "workspace.write",
        path: change.absolute,
        expectedDigest: change.expectedDigest,
        ...(change.patch.oldText === undefined ? {} : { oldText: change.patch.oldText }),
        newText: change.patch.newText,
      });
      written += change.keys;
    } catch (error) {
      const why = (error instanceof Error ? error.message : String(error)).slice(0, 200);
      notes.push(`${change.path} was not written (${why}).`);
      break;
    }
  }
  return { written, notes };
}
