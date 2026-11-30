import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "smol-toml";
import { equal, isRecord, MANAGED_FILE, writeManagedFile } from "../../config/files.ts";
import type { SettingsRegistry } from "../../config/registry.ts";
import { parseToml } from "../../config/toml.ts";
import { setAside } from "../../set-aside.ts";

/** How a profile's setting relates to its parent's: live copy, remembered copy, or its own. */
export type Link = "follow" | "freeze" | "detach";

/** What `profile.json` remembers beside the profile's settings. */
interface Meta {
  readonly parent?: string;
  /** The parent's value at the moment a setting was frozen (`null`: the parent had none). */
  readonly frozen: Readonly<Record<string, unknown>>;
}

export interface Conflict {
  readonly id: string;
  /** The child's own, frozen value. */
  readonly frozen: unknown;
  /** What the parent holds now. */
  readonly parent: unknown;
}

export type Outcome = { readonly ok: true } | { readonly ok: false; readonly message: string };

export interface ProfileRow {
  readonly id: string;
  readonly link: Link;
  /** What this profile's layer holds for the setting. */
  readonly value: unknown;
  readonly conflict: Conflict | undefined;
}

export const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/u;
/** Written next to the managed file; the profile layer reads it first so own values win. */
const INHERITED_FILE = "inherited.toml";
const META_FILE = "profile.json";

const fail = (message: string): Outcome => ({ ok: false, message });
const OK: Outcome = { ok: true };

/**
 * Profiles on disk under `<home>/config/profiles/<name>/`: `settings.toml` holds a profile's own
 * values, `profile.json` its parent and frozen baselines, and `inherited.toml` is the generated
 * copy of what it follows. A setting with no own value follows the parent; an own value with a
 * baseline is frozen; an own value without one is detached. Profiles share nothing else.
 */
export class ProfileStore {
  readonly #home: string;
  readonly #registry: SettingsRegistry;
  readonly #onProblem: ((message: string) => void) | undefined;

  constructor(home: string, registry: SettingsRegistry, onProblem?: (message: string) => void) {
    this.#home = home;
    this.#registry = registry;
    this.#onProblem = onProblem;
  }

  #dir(name: string): string {
    return join(this.#home, "config", "profiles", name);
  }

  exists(name: string): boolean {
    return NAME.test(name) && existsSync(this.#dir(name));
  }

  list(): string[] {
    const root = join(this.#home, "config", "profiles");
    if (!existsSync(root)) return [];
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && NAME.test(entry.name))
      .map((entry) => entry.name)
      .toSorted((a, b) => a.localeCompare(b));
  }

  parentOf(name: string): string | undefined {
    const parent = this.#meta(name).parent;
    return parent !== undefined && this.exists(parent) ? parent : undefined;
  }

  /** The profile, its parent, its grandparent...; a cycle in hand-edited files ends the chain. */
  chain(name: string): string[] {
    const out: string[] = [];
    for (let at: string | undefined = name; at !== undefined && !out.includes(at);) {
      out.push(at);
      at = this.parentOf(at);
    }
    return out;
  }

  create(name: string, parent?: string): Outcome {
    if (!NAME.test(name)) return fail(`"${name}" is not a valid profile name`);
    if (existsSync(this.#dir(name))) return fail(`profile ${name} already exists`);
    if (parent !== undefined && !this.exists(parent)) return fail(`profile ${parent} not found`);
    mkdirSync(this.#dir(name), { recursive: true });
    this.#writeMeta(name, { ...(parent === undefined ? {} : { parent }), frozen: {} });
    this.sync();
    return OK;
  }

  /** The values this profile's layer holds: its ancestors', each overlaid by the next. */
  resolved(name: string): Record<string, unknown> {
    return Object.assign(
      {},
      ...this.chain(name)
        .toReversed()
        .map((link) => this.own(link)),
    );
  }

  /** Values only this profile sets, from its `settings.toml`, by `table.key`. */
  own(name: string): Record<string, unknown> {
    const file = join(this.#dir(name), MANAGED_FILE);
    if (!existsSync(file)) return {};
    const parsed = parseToml(readFileSync(file, "utf8"));
    if (!parsed.ok) return {};
    const out: Record<string, unknown> = {};
    for (const [group, table] of Object.entries(parsed.table)) {
      if (!isRecord(table)) continue;
      for (const [key, value] of Object.entries(table)) out[`${group}.${key}`] = value;
    }
    return out;
  }

  /** Every setting the profile or an ancestor sets, with its link and any conflict. */
  rows(name: string): ProfileRow[] {
    const values = this.resolved(name);
    const parent = this.parentOf(name);
    const parentValues = parent === undefined ? {} : this.resolved(parent);
    const frozen = this.#meta(name).frozen;
    const own = this.own(name);
    return Object.keys(values)
      .toSorted((a, b) => a.localeCompare(b))
      .map((id) => {
        const link: Link = !(id in own) ? "follow" : id in frozen ? "freeze" : "detach";
        const now = parentValues[id] ?? null;
        const conflict =
          link === "freeze" && !equal(now, frozen[id])
            ? { id, frozen: own[id], parent: parentValues[id] }
            : undefined;
        return { id, link, value: values[id], conflict };
      });
  }

  conflicts(name: string): Conflict[] {
    return this.rows(name).flatMap((row) => (row.conflict === undefined ? [] : [row.conflict]));
  }

  /** Write the profile's own value for a setting (detached unless it is frozen). */
  setOwn(name: string, id: string, value: unknown): Outcome {
    const definition = this.#registry.get(id);
    if (definition === undefined) return fail(`${id} is not a setting`);
    if (!definition.scopes.includes("profile")) return fail(`${id} cannot be set in a profile`);
    const checked = definition.parse(value);
    if ("error" in checked) return fail(`${id} ${checked.error}`);
    return this.#edit(name, (own) => ({ ...own, [id]: checked.value }));
  }

  /** Drop the profile's own value and any baseline: the setting follows the parent again. */
  follow(name: string, id: string): Outcome {
    this.#frozen(name, (frozen) => without(frozen, id));
    return this.#edit(name, (own) => without(own, id));
  }

  /** Keep a copy of the value now and remember the parent's value, so a later change is a conflict. */
  freeze(name: string, id: string): Outcome {
    const parent = this.parentOf(name);
    const value = this.resolved(name)[id];
    if (value === undefined) return fail(`${id} has no value to freeze`);
    const base = parent === undefined ? null : (this.resolved(parent)[id] ?? null);
    const written = this.#edit(name, (own) => ({ ...own, [id]: value }));
    if (!written.ok) return written;
    this.#frozen(name, (frozen) => ({ ...frozen, [id]: base }));
    return OK;
  }

  /** Make the value the profile's own, forgetting the parent. */
  detach(name: string, id: string): Outcome {
    const value = this.resolved(name)[id];
    if (value === undefined) return fail(`${id} has no value to detach`);
    this.#frozen(name, (frozen) => without(frozen, id));
    return this.#edit(name, (own) => ({ ...own, [id]: value }));
  }

  /** Regenerate every profile's `inherited.toml` from the current values; writes only on change. */
  sync(): void {
    for (const name of this.list()) {
      const file = join(this.#dir(name), INHERITED_FILE);
      const parent = this.parentOf(name);
      const own = this.own(name);
      const entries =
        parent === undefined
          ? []
          : Object.entries(this.resolved(parent)).filter(
              ([id]) => !(id in own) && this.#registry.get(id)?.scopes.includes("profile") === true,
            );
      const table: Record<string, Record<string, unknown>> = {};
      for (const [id, value] of entries) {
        const [group, key] = id.split(".") as [string, string];
        table[group] = { ...table[group], [key]: value };
      }
      const text =
        entries.length === 0
          ? ""
          : `# Generated from the parent profile; edit the parent or freeze a setting instead.\n${stringify(table)}\n`;
      const current = existsSync(file) ? readFileSync(file, "utf8") : "";
      if (text === current) continue;
      if (text === "") rmSync(file, { force: true });
      else writeFileSync(file, text);
    }
  }

  #edit(name: string, change: (own: Record<string, unknown>) => Record<string, unknown>): Outcome {
    if (!this.exists(name)) return fail(`profile ${name} not found`);
    const result = writeManagedFile({ home: this.#home, profile: name }, "profile", () => {
      const next = change(this.own(name));
      const grouped: Record<string, Record<string, unknown>> = {};
      for (const [id, value] of Object.entries(next)) {
        const [group, key] = id.split(".") as [string, string];
        grouped[group] = { ...grouped[group], [key]: value };
      }
      return grouped;
    });
    if (result.ok) this.sync();
    return result;
  }

  #frozen(
    name: string,
    change: (frozen: Record<string, unknown>) => Record<string, unknown>,
  ): void {
    const meta = this.#meta(name);
    this.#writeMeta(name, { ...meta, frozen: change({ ...meta.frozen }) });
    this.sync();
  }

  /** No file is no lineage; one that does not parse is set aside as `.bad-<time>` and reported, so a later write cannot erase it. */
  #meta(name: string): Meta {
    const file = join(this.#dir(name), META_FILE);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { frozen: {} };
      throw error;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = undefined;
    }
    if (!isRecord(raw)) {
      const aside = setAside(file);
      this.#onProblem?.(
        `Profile ${name}: its lineage file was damaged and set aside as ${aside}; it lost its parent link and frozen values.`,
      );
      return { frozen: {} };
    }
    const parent = typeof raw["parent"] === "string" ? raw["parent"] : undefined;
    return {
      ...(parent === undefined ? {} : { parent }),
      frozen: isRecord(raw["frozen"]) ? raw["frozen"] : {},
    };
  }

  #writeMeta(name: string, meta: Meta): void {
    writeFileSync(join(this.#dir(name), META_FILE), `${JSON.stringify(meta, null, 2)}\n`);
  }
}

function without<T>(record: Readonly<Record<string, T>>, id: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key !== id));
}
