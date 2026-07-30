/**
 * sypi-core/catalog — resolving a model reference against more than one
 * catalog, in a declared order, so a miss can say where it looked.
 *
 * Every source is read from disk, so resolution never waits on the network.
 * The shipped snapshot is the offline floor and is always consulted; the
 * published index is a second source a profile turns on; the fallback index
 * covers only for a published index that answered nothing at all, and its
 * refresh is scheduled after the answer rather than before it; the user's own
 * definitions always win. Later sources answer over earlier ones.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Type, type Static, type TSchema } from "typebox";
import { Value } from "typebox/value";
import { MODELS_DEV_LABEL, readModelsDevIndex, refreshModelsDevIndex } from "./models-dev.ts";
import { agentDir } from "./paths.ts";
import {
  readExtConfig,
  resolveProfile,
  type ConfigCoercer,
  type ReadExtConfigOptions,
} from "./profile.ts";

export type CatalogSourceId = "bundled" | "index" | "models-dev" | "custom";

export interface CatalogSourceInfo {
  readonly id: CatalogSourceId;
  /** Named as a user would recognise it, for a resolution report. */
  readonly label: string;
}

/** The declared order, floor first. */
export const CATALOG_SOURCES: readonly CatalogSourceInfo[] = [
  { id: "bundled", label: "the shipped snapshot" },
  { id: "index", label: "the published model index" },
  { id: "models-dev", label: MODELS_DEV_LABEL },
  { id: "custom", label: "your own model definitions" },
];

/** The switchable remote index, and the fallback declared after it so its answer is known first. */
const PRIMARY_SOURCE: CatalogSourceId = "index";
const FALLBACK_SOURCE: CatalogSourceId = "models-dev";

/** Which sources a profile turns on. The snapshot and the user's own file are never off. */
export type CatalogMode = "bundled" | "index";

/**
 * Offline by default: a session resolves models without a request leaving the
 * machine, and reaching the index is something a user asks for.
 */
export const DEFAULT_CATALOG_MODE: CatalogMode = "bundled";

const CATALOG_MODES: readonly CatalogMode[] = ["bundled", "index"];

/** Profile block name; also the warn scope, so a mistyped key names `catalog.…`. */
export const CATALOG_SCOPE = "catalog";

const coerceCatalogMode: ConfigCoercer<CatalogMode> = (raw) => {
  if (typeof raw !== "string") return undefined;
  const normalized = raw.trim().toLowerCase();
  return CATALOG_MODES.find((candidate) => candidate === normalized);
};

export interface ResolveCatalogModeOptions {
  /** The `catalog` profile block (read defensively; never trusted blindly). */
  block: unknown;
  /** Warn sink for a rejected value. Wire to `ctx.ui.notify(msg, "warning")`. */
  onBadKey?: (message: string, key: string) => void;
}

/** Resolve `profile.catalog.source`, falling back to {@link DEFAULT_CATALOG_MODE}. */
export function catalogMode(options: ResolveCatalogModeOptions): CatalogMode {
  const readOptions: ReadExtConfigOptions = { scope: CATALOG_SCOPE };
  if (options.onBadKey !== undefined) readOptions.onBadKey = options.onBadKey;
  const { source } = readExtConfig<{ source: CatalogMode }>(
    options.block,
    { source: coerceCatalogMode },
    { source: DEFAULT_CATALOG_MODE },
    readOptions,
  );
  return source;
}

/** The `catalog` block of the resolved profile (defensive read). */
export function catalogConfigBlock(cwd?: string): unknown {
  const profile = resolveProfile(cwd);
  if (profile === undefined) return undefined;
  return (profile as unknown as Record<string, unknown>)[CATALOG_SCOPE];
}

/** The sources a mode consults, in order; the fallback is listed but read conditionally. */
export function activeCatalogSources(mode: CatalogMode): readonly CatalogSourceId[] {
  const remoteOn = mode === PRIMARY_SOURCE;
  return CATALOG_SOURCES.filter(
    (source) => remoteOn || (source.id !== PRIMARY_SOURCE && source.id !== FALLBACK_SOURCE),
  ).map((source) => source.id);
}

export interface CatalogEntry {
  readonly provider: string;
  readonly id: string;
}

/** Reads one source. Injectable, so a test can drive each source in isolation. */
export type CatalogReader = (source: CatalogSourceId) => Promise<readonly CatalogEntry[]>;

/** What one source held when it was asked. */
export interface ConsultedSource {
  readonly id: CatalogSourceId;
  readonly label: string;
  readonly count: number;
  /** Why the source could not be read at all, if it could not. */
  readonly error?: string;
}

export interface CatalogHit {
  readonly found: true;
  readonly provider: string;
  readonly id: string;
  /** The source that answered — the last one in the order that held the id. */
  readonly source: CatalogSourceId;
  readonly consulted: readonly ConsultedSource[];
}

export interface CatalogMiss {
  readonly found: false;
  readonly reference: string;
  readonly consulted: readonly ConsultedSource[];
}

export type CatalogResolution = CatalogHit | CatalogMiss;

function labelOf(id: CatalogSourceId): string {
  return CATALOG_SOURCES.find((source) => source.id === id)?.label ?? id;
}

/**
 * Absent, unreadable, malformed, and empty are one silence. A primary holding
 * any model has answered, stale or not, so a thin result never swaps catalogs.
 */
function primaryAnsweredNothing(consulted: readonly ConsultedSource[]): boolean {
  const primary = consulted.find((entry) => entry.id === PRIMARY_SOURCE);
  return primary !== undefined && (primary.error !== undefined || primary.count === 0);
}

/**
 * Resolve a `provider/model` reference across the active sources. Every source
 * is read even after one answers, because the report has to say what each held
 * and the last source in the order wins.
 */
export async function resolveModelReference(
  reference: string,
  sources: readonly CatalogSourceId[],
  read: CatalogReader,
): Promise<CatalogResolution> {
  const slash = reference.indexOf("/");
  const provider = slash > 0 ? reference.slice(0, slash) : undefined;
  const id = slash > 0 ? reference.slice(slash + 1) : undefined;
  const consulted: ConsultedSource[] = [];
  let answer: CatalogSourceId | undefined;

  for (const source of sources) {
    if (source === FALLBACK_SOURCE && !primaryAnsweredNothing(consulted)) continue;
    let entries: readonly CatalogEntry[] = [];
    let failure: string | undefined;
    try {
      entries = await read(source);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    consulted.push({
      id: source,
      label: labelOf(source),
      count: entries.length,
      ...(failure === undefined ? {} : { error: failure }),
    });
    if (provider !== undefined && entries.some((e) => e.provider === provider && e.id === id)) {
      answer = source;
    }
  }

  if (answer === undefined || provider === undefined || id === undefined) {
    return { found: false, reference, consulted };
  }
  return { found: true, provider, id, source: answer, consulted };
}

/** One line naming every source consulted and what it held. */
export function describeCatalogMiss(miss: CatalogMiss): string {
  const looked = miss.consulted
    .map((entry) =>
      entry.error === undefined
        ? `${entry.label} (${entry.count})`
        : `${entry.label} (unreadable: ${entry.error})`,
    )
    .join(", ");
  const remedy = miss.consulted.some((entry) => entry.id === PRIMARY_SOURCE)
    ? "check the id, or refresh the model index"
    : `set catalog.source to "${PRIMARY_SOURCE}" in your profile to also consult ${labelOf(PRIMARY_SOURCE)}`;
  return `catalog: "${miss.reference}" not found - looked in ${looked} - ${remedy}`;
}

const STORE_SCHEMA = Type.Record(
  Type.String(),
  Type.Object({ models: Type.Array(Type.Object({ id: Type.String() })) }),
);

const CONFIG_SCHEMA = Type.Object({
  providers: Type.Optional(
    Type.Record(
      Type.String(),
      Type.Object({
        models: Type.Optional(Type.Array(Type.Object({ id: Type.String() }))),
        modelOverrides: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
      }),
    ),
  ),
});

function readJson<T extends TSchema>(path: string, schema: T): Static<T> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined; // absent or malformed reads as an empty source, never a crash
  }
  return Value.Check(schema, parsed) ? (parsed as Static<T>) : undefined;
}

async function readBundled(): Promise<readonly CatalogEntry[]> {
  const { getBuiltinProviders, getBuiltinModels } = await import("@synthryn/sypi-ai/providers/all");
  const entries: CatalogEntry[] = [];
  for (const provider of getBuiltinProviders()) {
    for (const model of getBuiltinModels(provider)) entries.push({ provider, id: model.id });
  }
  return entries;
}

function readIndex(): readonly CatalogEntry[] {
  const stored = readJson(join(agentDir(), "models-store.json"), STORE_SCHEMA);
  if (stored === undefined) return [];
  return Object.entries(stored).flatMap(([provider, entry]) =>
    entry.models.map((model) => ({ provider, id: model.id })),
  );
}

function readCustom(): readonly CatalogEntry[] {
  const config = readJson(join(agentDir(), "models.json"), CONFIG_SCHEMA);
  const providers = config?.providers;
  if (providers === undefined) return [];
  return Object.entries(providers).flatMap(([provider, entry]) => [
    ...(entry.models ?? []).map((model) => ({ provider, id: model.id })),
    ...Object.keys(entry.modelOverrides ?? {}).map((id) => ({ provider, id })),
  ]);
}

/** The on-disk reader every source resolves through outside tests. */
export const diskCatalogReader: CatalogReader = async (source) => {
  if (source === "bundled") return readBundled();
  if (source === "index") return readIndex();
  return source === "models-dev" ? readModelsDevIndex() : readCustom();
};

/** Restocks the fallback index. Injectable, so a test drives the trigger without a request. */
export type FallbackRefresh = () => Promise<unknown>;

const refreshFallbackOverHttp: FallbackRefresh = () => refreshModelsDevIndex();

let fallbackAttempt: Promise<void> | undefined;
let fallbackAttempted = false;

/** The background refresh in flight, if any; awaiting it observes its outcome. */
export function pendingFallbackRefresh(): Promise<void> | undefined {
  return fallbackAttempt;
}

/** Forget that this process already tried, so no test inherits another's attempt. */
export function resetFallbackRefresh(): void {
  fallbackAttempt = undefined;
  fallbackAttempted = false;
}

/**
 * One attempt per process, never awaited: the fetch stocks the fallback for a
 * later resolution rather than holding this one up. Success says nothing — a
 * fallback nobody notices is working — but a failure is reported, or a fallback
 * that never arrives stays invisible.
 */
function scheduleFallbackRefresh(
  refresh: FallbackRefresh,
  onDiagnostic: ((message: string) => void) | undefined,
): void {
  if (fallbackAttempted) return;
  fallbackAttempted = true;
  fallbackAttempt = (async () => {
    try {
      await refresh();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      onDiagnostic?.(
        `catalog: background refresh of the fallback index failed (${reason}) - resolution stays on the catalogs already on disk`,
      );
    }
  })();
}

export interface ResolveModelOptions {
  readonly cwd?: string;
  readonly read?: CatalogReader;
  /** Replaces the fallback's background fetch, so nothing leaves the machine. */
  readonly refresh?: FallbackRefresh;
  /** Warn sink for a failed background refresh. Wire to `ctx.ui.notify(msg, "warning")`. */
  readonly onDiagnostic?: (message: string) => void;
}

/** Resolve a reference under the active profile's catalog setting. */
export async function resolveModel(
  reference: string,
  options: ResolveModelOptions = {},
): Promise<CatalogResolution> {
  const mode = catalogMode({ block: catalogConfigBlock(options.cwd) });
  const resolution = await resolveModelReference(
    reference,
    activeCatalogSources(mode),
    options.read ?? diskCatalogReader,
  );
  if (resolution.consulted.some((entry) => entry.id === FALLBACK_SOURCE)) {
    scheduleFallbackRefresh(options.refresh ?? refreshFallbackOverHttp, options.onDiagnostic);
  }
  return resolution;
}
