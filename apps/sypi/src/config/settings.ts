import { homedir } from "node:os";
import { basename, dirname } from "node:path";
import {
  equal,
  isRecord,
  movedIds,
  LayerStamp,
  layerDir,
  layerFiles,
  parentConfigDirs,
  MANAGED_FILE,
  readSettingsFile,
  winnersOf,
  writeManagedFile,
  type Entry,
  type FileScope,
  type Problem,
} from "./files.ts";
import { SCOPES, type Scope, type SettingDefinition, type SettingsRegistry } from "./registry.ts";
import { PROJECT_WALK_UP_ID } from "./domains/project-config.ts";

export { formatProblem, type Problem } from "./files.ts";

const SCOPES_TOP_FIRST = SCOPES.toReversed();

export interface Provenance {
  readonly layer: "default" | Scope;
  readonly file?: string;
  readonly line?: number;
}

export interface Effective<T> {
  readonly id: string;
  /** The winning value of the layers. */
  readonly value: T;
  readonly source: Provenance;
  /** Lower layers that also set it, highest first, ending with the built-in default. */
  readonly shadowed: readonly { readonly source: Provenance; readonly value: T }[];
  /** A setting that is not hot changed; `get()` keeps the old value until restart. */
  readonly restartRequired: boolean;
}

export interface ChangeSet {
  /** Ids whose applied value changed, all applied together. */
  readonly changed: readonly string[];
  /** Ids whose new value waits for a restart. */
  readonly restart: readonly string[];
  /** Everything currently rejected; a layer with problems keeps its last valid contents. */
  readonly problems: readonly Problem[];
}

export type WriteResult = { readonly ok: true } | { readonly ok: false; readonly message: string };

export interface SettingHandle<T> {
  readonly id: string;
  /** The applied value, or with a scope the value that layer sets (`undefined` when it sets none). */
  get(): T;
  get(scope: Scope): T | undefined;
  effective(): Effective<T>;
  /** Called after a change set applied with the new and previous value. */
  listen(listener: (value: T, previous: T) => void): () => void;
  set(value: T, scope?: Scope): WriteResult;
  /** Drop this layer's value: live always; a file layer only when the managed file holds it. */
  reset(scope?: Scope): WriteResult;
}

export interface SettingsOptions {
  readonly registry: SettingsRegistry;
  readonly home: string;
  readonly workspace?: string;
  readonly profile?: string;
  /** Use this one file as the whole global layer instead of `<home>/config/*.toml`. */
  readonly globalFile?: string;
  /** Values validated by the caller that sit in the live layer from the first read: one run's overrides, never written. */
  readonly overrides?: ReadonlyMap<string, unknown>;
  readonly debounceMs?: number;
  /**
   * How often the layer files are compared by size, modification time and inode. Polling, not
   * file watchers: on macOS a loaded machine delays or drops watcher events, and closing a
   * watcher can block the event loop for seconds.
   */
  readonly pollMs?: number;
  /** A listener failed; defaults to a line on stderr. */
  readonly onError?: (error: unknown) => void;
}

export class Settings {
  #options: SettingsOptions;
  readonly #registry: SettingsRegistry;
  /** Last valid entries per file: a file that turns invalid keeps contributing these. */
  readonly #files = new Map<FileScope, Map<string, Map<string, Entry>>>();
  readonly #live = new Map<string, Entry>();
  readonly #resolved = new Map<string, unknown>();
  readonly #applied = new Map<string, unknown>();
  /** The winners of the last reload: only ids whose winner moved can change value. */
  #winnersSeen = new Map<string, unknown>();
  /** Non-hot ids whose value waits for a restart. */
  readonly #pending = new Set<string>();
  readonly #listeners = new Map<string, Set<(value: never, previous: never) => void>>();
  readonly #observers = new Set<(changes: ChangeSet) => void>();
  #problems: readonly Problem[] = [];
  /** `.sypi` folders above the workspace read this load, farthest first. */
  #parents: readonly string[] = [];
  #timer: ReturnType<typeof setTimeout> | undefined;
  #poll: ReturnType<typeof setInterval> | undefined;
  #stamp = "";
  readonly #stamps = new LayerStamp();
  #watching = false;

  constructor(options: SettingsOptions) {
    this.#options = options;
    this.#registry = options.registry;
    for (const [id, value] of options.overrides ?? []) this.#live.set(id, { value });
    this.reload();
  }

  get problems(): readonly Problem[] {
    return this.#problems;
  }

  /** The files read from folders above the workspace, farthest first; empty when walking up is off or nothing is there. */
  get parentConfigFiles(): readonly string[] {
    const own = layerDir(this.#options, "project");
    return [...(this.#files.get("project")?.keys() ?? [])].filter((file) => dirname(file) !== own);
  }

  /** The profile whose folder is the profile layer, if any. */
  get profile(): string | undefined {
    return this.#options.profile;
  }

  /** Make another profile's folder the profile layer; the changed values apply live. */
  useProfile(name: string | undefined): ChangeSet {
    if (name === this.#options.profile)
      return { changed: [], restart: [], problems: this.#problems };
    const { profile: _previous, ...rest } = this.#options;
    this.#options = name === undefined ? rest : { ...rest, profile: name };
    return this.reload();
  }

  /** Ids with a changed value waiting for a restart. */
  get pendingRestart(): readonly string[] {
    return this.#inOrder(this.#pending).map((d) => d.id);
  }

  get<T>(definition: SettingDefinition<T>): T;
  get<T>(definition: SettingDefinition<T>, scope: Scope): T | undefined;
  get<T>(definition: SettingDefinition<T>, scope?: Scope): T | undefined {
    this.#known(definition);
    if (scope === undefined) return this.#applied.get(definition.id) as T;
    return this.#layered(definition.id).find((item) => item.source.layer === scope)?.value as
      | T
      | undefined;
  }

  effective<T>(definition: SettingDefinition<T>): Effective<T> {
    this.#known(definition);
    const [top, ...shadowed] = this.#layered(definition.id);
    if (top === undefined) throw new Error("unreachable: the default layer always exists");
    return {
      id: definition.id,
      value: top.value as T,
      source: top.source,
      shadowed: shadowed as { source: Provenance; value: T }[],
      restartRequired: !equal(top.value, this.#applied.get(definition.id)),
    };
  }

  handle<T>(definition: SettingDefinition<T>): SettingHandle<T> {
    this.#known(definition);
    return {
      id: definition.id,
      get: ((scope?: Scope) =>
        scope === undefined
          ? this.get(definition)
          : this.get(definition, scope)) as SettingHandle<T>["get"],
      effective: () => this.effective(definition),
      listen: (listener) => {
        let set = this.#listeners.get(definition.id);
        if (set === undefined) this.#listeners.set(definition.id, (set = new Set()));
        const entry = listener as (value: never, previous: never) => void;
        set.add(entry);
        return () => void set.delete(entry);
      },
      set: (value, scope = "live") => this.set(definition, value, scope),
      reset: (scope = "live") => this.reset(definition, scope),
    };
  }

  /** Every change set, applied atomically; also problems appearing or clearing. */
  observe(listener: (changes: ChangeSet) => void): () => void {
    this.#observers.add(listener);
    return () => void this.#observers.delete(listener);
  }

  set<T>(definition: SettingDefinition<T>, value: T, scope: Scope = "live"): WriteResult {
    this.#known(definition);
    const checked = definition.parse(value);
    if ("error" in checked) return { ok: false, message: `${definition.id} ${checked.error}` };
    if (!definition.scopes.includes(scope)) {
      return { ok: false, message: `${definition.id} cannot be set in the ${scope} layer` };
    }
    if (scope === "live") {
      this.#live.set(definition.id, { value: checked.value });
      this.reload();
      return { ok: true };
    }
    // A save is the person's latest word: it must not stay under an earlier session-only value.
    const session = this.#live.get(definition.id);
    this.#live.delete(definition.id);
    const saved = this.#writeManaged(scope, (table) => {
      const [group, key] = definition.id.split(".") as [string, string];
      const current = table[group];
      return { ...table, [group]: { ...(isRecord(current) ? current : {}), [key]: checked.value } };
    });
    if (!saved.ok && session !== undefined) this.#live.set(definition.id, session);
    return saved;
  }

  reset<T>(definition: SettingDefinition<T>, scope: Scope = "live"): WriteResult {
    this.#known(definition);
    if (scope === "live") {
      this.#live.delete(definition.id);
      this.reload();
      return { ok: true };
    }
    const holder = [...(this.#files.get(scope)?.entries() ?? [])]
      .toReversed()
      .find(([, entries]) => entries.has(definition.id));
    if (holder === undefined) return { ok: true };
    const entry = holder[1].get(definition.id);
    if (basename(holder[0]) !== MANAGED_FILE) {
      return {
        ok: false,
        message: `${definition.id} is set at ${holder[0]}:${entry?.line ?? 1}; remove it there`,
      };
    }
    return this.#writeManaged(scope, (table) => {
      const [group, key] = definition.id.split(".") as [string, string];
      const current = table[group];
      if (!isRecord(current)) return table;
      const { [key]: _removed, ...rest } = current;
      const { [group]: _group, ...others } = table;
      return Object.keys(rest).length === 0 ? others : { ...others, [group]: rest };
    });
  }

  /** Re-read every file, validate, and apply the result as one change set (a no-op when equal). */
  reload(): ChangeSet {
    this.#stamp = this.#fileStamp();
    const problems: Problem[] = [];
    // The project layer is read last: whether it walks up is decided by the layers a repository cannot write.
    for (const scope of ["global", "profile", "project"] as const) {
      if (scope === "project") this.#findParents();
      this.#readLayer(scope, problems);
    }

    const changed: string[] = [];
    const notify: (() => void)[] = [];
    const first = this.#resolved.size === 0;
    const winners = winnersOf(this.#live, this.#files);
    // Every write reloads, so walking all ~2800 definitions each time made a run of edits quadratic.
    const moved = movedIds(this.#winnersSeen, winners);
    this.#winnersSeen = winners;
    const definitions = first ? this.#registry.definitions : this.#inOrder(moved);
    for (const definition of definitions) {
      const top = winners.has(definition.id) ? winners.get(definition.id) : definition.default;
      const reuse = this.#resolved.get(definition.id);
      const value = equal(top, reuse) ? reuse : top;
      this.#resolved.set(definition.id, value);
      const previous = this.#applied.get(definition.id);
      if (first) this.#applied.set(definition.id, value);
      else if (equal(value, previous)) this.#pending.delete(definition.id);
      else if (definition.hot) {
        this.#applied.set(definition.id, value);
        changed.push(definition.id);
        for (const listener of this.#listeners.get(definition.id) ?? []) {
          notify.push(() => (listener as (a: unknown, b: unknown) => void)(value, previous));
        }
      } else this.#pending.add(definition.id);
    }
    const restart = this.pendingRestart;
    const problemsChanged = !equal(problems, this.#problems);
    this.#problems = problems;
    const changes: ChangeSet = { changed, restart, problems };
    if (changed.length > 0 || problemsChanged) {
      for (const observer of this.#observers) notify.push(() => observer(changes));
    }
    for (const call of notify) this.#guard(call);
    return changes;
  }

  /** Watch the layer files; a burst of edits becomes one reload. */
  start(): void {
    this.#watching = true;
    this.#stamp = this.#fileStamp();
    this.#poll = setInterval(() => {
      // A reload already waiting keeps its time: re-arming it every poll would starve it.
      if (this.#timer === undefined && this.#fileStamp() !== this.#stamp) this.#schedule();
    }, this.#options.pollMs ?? 250);
    this.#poll.unref();
  }

  close(): void {
    this.#watching = false;
    clearTimeout(this.#timer);
    clearInterval(this.#poll);
    this.#observers.clear();
    this.#listeners.clear();
  }

  #inOrder(ids: ReadonlySet<string>): readonly SettingDefinition[] {
    return ids.size === 0 ? [] : this.#registry.definitions.filter((d) => ids.has(d.id));
  }

  #places(): SettingsOptions & { readonly parents: readonly string[] } {
    return { ...this.#options, parents: this.#parents };
  }

  /** The `.sypi` folders above the workspace to read, when walking up is on; changed folders drop the cached listing. */
  #findParents(): void {
    const { workspace, home } = this.#options;
    const on = this.#layered(PROJECT_WALK_UP_ID).find((item) => item.source.layer !== "project");
    const next =
      workspace !== undefined && on?.value === true
        ? parentConfigDirs(workspace, home, homedir())
        : [];
    this.#parents = next;
  }

  #known(definition: SettingDefinition): void {
    if (this.#registry.get(definition.id) !== definition) {
      throw new Error(`setting ${definition.id} is not in this registry`);
    }
  }

  #guard(call: () => void): void {
    try {
      call();
    } catch (error) {
      (this.#options.onError ?? ((e) => process.stderr.write(`sypi: ${String(e)}\n`)))(error);
    }
  }

  /** Winning value first; the built-in default is always last. */
  #layered(id: string): { source: Provenance; value: unknown }[] {
    const out: { source: Provenance; value: unknown }[] = [];
    for (const scope of SCOPES_TOP_FIRST) {
      if (scope === "live") {
        const entry = this.#live.get(id);
        if (entry !== undefined) out.push({ source: { layer: "live" }, value: entry.value });
        continue;
      }
      for (const [file, entries] of [...(this.#files.get(scope)?.entries() ?? [])].toReversed()) {
        const entry = entries.get(id);
        if (entry === undefined) continue;
        out.push({
          source: { layer: scope, file, ...(entry.line === undefined ? {} : { line: entry.line }) },
          value: entry.value,
        });
      }
    }
    out.push({ source: { layer: "default" }, value: this.#registry.get(id)?.default });
    return out;
  }

  #readLayer(scope: FileScope, problems: Problem[]): void {
    const previous = this.#files.get(scope) ?? new Map<string, Map<string, Entry>>();
    const next = new Map<string, Map<string, Entry>>();
    for (const file of layerFiles(this.#places(), scope)) {
      const entries = readSettingsFile(this.#registry, scope, file, problems);
      next.set(file, entries ?? previous.get(file) ?? new Map());
    }
    this.#files.set(scope, next);
  }

  #writeManaged(
    scope: FileScope,
    edit: (table: Record<string, unknown>) => Record<string, unknown>,
  ): WriteResult {
    const result = writeManagedFile(this.#options, scope, edit);
    if (result.ok) this.reload();
    return result;
  }

  #fileStamp(): string {
    return this.#stamps.stamp(this.#places());
  }

  #schedule(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#watching) this.reload();
    }, this.#options.debounceMs ?? 75);
  }
}
