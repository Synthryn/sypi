import type { Cache } from "./cache.ts";
import type { Configuration, Source } from "./config.ts";
import { DocsError, type Host } from "./host.ts";
import { installedOf, localDocs, type Env, type Installed } from "./local.ts";
import {
  ECOSYSTEMS,
  manifestEcosystems,
  scanDependencies,
  type Dep,
  type Ecosystem,
} from "./manifests.ts";
import { fetchDocs } from "./remote.ts";
import { sectionsOf, type Doc, type Section } from "./sections.ts";

/** A package the workspace uses, as far as the machine and the manifests tell. */
export interface Target {
  readonly name: string;
  readonly ecosystem: Ecosystem;
  /** The requirement the manifest declares ("" when none declares it). */
  readonly declared: string;
  /** The manifest that declares it, relative to the workspace ("" when none). */
  readonly manifest: string;
  readonly dir: string;
  readonly installed: Installed | undefined;
  /** The exact version known: installed, else pinned by the manifest, else "" (the newest). */
  readonly version: string;
}
export interface Loaded {
  readonly target: Target;
  readonly version: string;
  readonly origin: "local" | "registry" | "cache";
  readonly docs: readonly Doc[];
  readonly sections: readonly Section[];
  readonly notes: readonly string[];
}
export interface Ask {
  readonly name: string;
  readonly ecosystem?: Ecosystem | undefined;
  readonly source?: Source | undefined;
  readonly refresh?: boolean | undefined;
}

const normalized = (name: string) => name.toLowerCase().replace(/[-_.]+/gu, "-");
const sameName = (dep: Dep, wanted: string) =>
  dep.ecosystem === "pypi"
    ? normalized(dep.name) === normalized(wanted)
    : dep.name === wanted || (dep.ecosystem === "go" && dep.name.endsWith(`/${wanted}`));

/** A version a requirement pins on its own: `1.2.3`, `=1.2.3` or `==1.2.3` (not ranges). */
function pinned(range: string, ecosystem: Ecosystem): string {
  if (ecosystem === "go") return range;
  const found =
    ecosystem === "pypi"
      ? /^==\s*(\d[\w.+-]*)$/u.exec(range.trim())
      : /^=?v?(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)$/u.exec(range.trim());
  return found?.[1] ?? "";
}

/** Finds packages in the workspace and loads their documentation, local files first. */
export class Library {
  constructor(
    private readonly host: Host,
    private readonly workspace: string,
    private readonly env: Env,
    private readonly cache: Cache,
  ) {}

  dependencies(config: Configuration): Dep[] {
    return scanDependencies(this.workspace, config.manifestDepth);
  }

  /** A dependency with what is installed of it. */
  describe(dep: Dep): Target {
    const installed = installedOf(dep, this.workspace, this.env);
    return {
      name: dep.name,
      ecosystem: dep.ecosystem,
      declared: dep.range,
      manifest: dep.manifest,
      dir: dep.dir,
      installed,
      version: installed?.version ?? pinned(dep.range, dep.ecosystem),
    };
  }

  /** The package a name points at: a declared dependency, else anything installed under that name, else the one ecosystem the workspace uses. */
  find(config: Configuration, name: string, ecosystem: Ecosystem | undefined): Target {
    const deps = this.dependencies(config);
    const declared = deps.find(
      (dep) => (ecosystem === undefined || dep.ecosystem === ecosystem) && sameName(dep, name),
    );
    if (declared) return this.describe(declared);
    for (const candidate of ecosystem === undefined ? ECOSYSTEMS : [ecosystem]) {
      const dep: Dep = {
        name,
        ecosystem: candidate,
        range: "",
        manifest: "",
        dir: this.workspace,
        scope: "",
      };
      const target = this.describe(dep);
      if (target.installed) return target;
    }
    const used = [
      ...new Set([...deps.map((dep) => dep.ecosystem), ...manifestEcosystems(this.workspace)]),
    ];
    const chosen = ecosystem ?? (used.length === 1 ? used[0] : undefined);
    if (chosen === undefined)
      throw new DocsError(
        `“${name}” is not in the workspace manifests or installed. Say which registry it is on: ecosystem npm, pypi, cargo or go.`,
      );
    return this.describe({
      name,
      ecosystem: chosen,
      range: "",
      manifest: "",
      dir: this.workspace,
      scope: "",
    });
  }

  async load(occurrenceId: string, config: Configuration, ask: Ask): Promise<Loaded> {
    const target = this.find(config, ask.name, ask.ecosystem);
    const mode = ask.source ?? config.source;
    const notes: string[] = [];
    if (mode !== "registry") {
      const docs =
        target.installed === undefined
          ? []
          : localDocs(
              { ...target, range: target.declared },
              target.installed,
              this.workspace,
              this.env,
              {
                bytes: config.localFileBytes,
                includeTypes: config.includeTypes,
              },
            );
      if (docs.length > 0)
        return {
          target,
          version: target.version,
          origin: "local",
          docs,
          sections: sectionsOf(docs),
          notes,
        };
      const files = target.installed?.dir !== undefined;
      if (mode === "local")
        throw new DocsError(
          `No local documentation for ${target.name}: ${files ? "its installed files carry no README or docs" : "no copy of it is installed in this workspace"}. Use source auto or registry to fetch it.`,
        );
      notes.push(
        files
          ? "The installed files carry no documentation; fetched from the registry."
          : `${target.name} has no copy installed here; documentation is for ${target.version === "" ? "the newest release" : target.version}.`,
      );
    }
    const fetched = await fetchDocs(
      { host: this.host, cache: this.cache, occurrenceId, config, refresh: ask.refresh === true },
      target.ecosystem,
      target.name,
      target.version,
      config.includeTypes,
    );
    return {
      target,
      version: fetched.version || target.version,
      origin: fetched.cached ? "cache" : "registry",
      docs: fetched.docs,
      sections: sectionsOf(fetched.docs),
      notes: [...notes, ...fetched.notes],
    };
  }
}
