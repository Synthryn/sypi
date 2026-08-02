/**
 * sypi-ext — install and remove optional extensions.
 *
 * Core is the set a session cannot sensibly run without. Everything else is
 * optional and costs nothing until a user asks for it: an extension that is
 * not installed is never resolved, never imported, and contributes no tool
 * schema and no prompt fragment to the request prefix.
 *
 * Installing writes one source into the host's install list. It never edits
 * the product's own manifest, so the shipped default set and a user's chosen
 * extras stay separate things. `session_start` also trims the loader's
 * transpile cache, whose entries outlive the extensions that produced them.
 */
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  MaterializationRequirements,
  RequirementDisclosure,
} from "@synthryn/sypi-coding-agent";
import {
  EXTENSION_API_VERSION,
  satisfiesExtensionApi,
} from "@synthryn/sypi-coding-agent/extension-api";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import type { SelectItem } from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import { resolveProfile } from "../../core/profile.ts";
import { BOARD_LAYOUT, BOARD_MAX_VISIBLE, mountBoard } from "../../core/tui/board.ts";
import { sweepTranspileCache } from "../../core/paths.ts";
import {
  declarationRefusal,
  editInstallList,
  entrySource,
  gatedOffInstalls,
  gateNamesFor,
  type IndexEntry,
  type ExtensionRequirement,
  isInstalled,
  isRemoteSource,
  looksLikeSource,
  readIndex,
  readInstallList,
  recordChoice,
  seedIndex,
  unshippedSourceRefusal,
} from "./catalog.ts";

type Notify = (message: string, level: "info" | "warning" | "error") => void;

/** A row the board shows: an index entry plus whether it is installed today. */
interface Row {
  readonly entry: IndexEntry;
  readonly source: string;
  readonly installed: boolean;
}

const UNREADABLE_LIST = "ext cannot read the install list - fix settings.json, then retry";

function rows(cwd: string, projectTrusted: boolean): Row[] | undefined {
  const list = readInstallList();
  if (list === undefined) return undefined;
  return readIndex(cwd, projectTrusted).extensions.map((entry) => {
    const source = entrySource(entry);
    return { entry, source, installed: isInstalled(list, source) };
  });
}

function items(all: readonly Row[]): SelectItem[] {
  return all.map((row) => ({
    value: row.entry.name,
    label: `${row.installed ? "installed" : "available"}  ${row.entry.name}`,
    description: row.entry.summary,
  }));
}

/**
 * Apply one install or removal. Returns the receipt to show; a refusal comes
 * back as a warning so the remedy reaches the user rather than the log.
 */
function apply(
  source: string,
  install: boolean,
  cwd: string,
  projectTrusted: boolean,
  indexed?: IndexEntry,
): { message: string; ok: boolean } {
  const unshipped = install ? unshippedSourceRefusal(source) : undefined;
  if (unshipped !== undefined) return { message: `ext ${unshipped}`, ok: false };
  if (install && !looksLikeSource(source)) {
    return { message: `ext cannot install ${source} - not a known name or source`, ok: false };
  }
  if (
    install &&
    indexed !== undefined &&
    !satisfiesExtensionApi(EXTENSION_API_VERSION, indexed.extensionApi)
  ) {
    return {
      message: `ext ${indexed.name} needs extension api ${indexed.extensionApi} but this build is ${EXTENSION_API_VERSION} - update the index or use a compatible build`,
      ok: false,
    };
  }
  const refusal =
    install && !isRemoteSource(source)
      ? declarationRefusal(source, indexed?.extensionApi)
      : undefined;
  if (refusal !== undefined) return { message: `ext ${refusal}`, ok: false };

  const edit = editInstallList(source, install, indexed?.extensionApi);
  if (edit === undefined) return { message: UNREADABLE_LIST, ok: false };
  if (edit === "unchanged") {
    return {
      message: install ? `ext already installed ${source}` : `ext has no ${source} installed`,
      ok: false,
    };
  }
  // Said out loud: a gate edit the user did not ask for is one they should
  // hear about, and hearing it is what stops the whitelist case being silent.
  const written = gateNamesFor(source, cwd, projectTrusted)
    .filter((name) => recordChoice(name, install, cwd) === "enabled")
    .toSorted();
  const enabled = written.length === 0 ? "" : ` and enabled ${written.join(", ")} in this profile`;
  const action = edit === "updated" ? "recorded index contract for" : edit;
  return { message: `ext ${action} ${source}${enabled}`, ok: true };
}

function enableInstalledSource(source: string, cwd: string, projectTrusted: boolean): string {
  const written = gateNamesFor(source, cwd, projectTrusted)
    .filter((name) => recordChoice(name, true, cwd) === "enabled")
    .toSorted();
  return written.length === 0 ? "" : ` and enabled ${written.join(", ")} in this profile`;
}

/** Resolve names through the index while passing explicit sources through unchanged. */
function resolveTarget(
  cwd: string,
  projectTrusted: boolean,
  argument: string,
): { source: string; indexed: IndexEntry | undefined } {
  if (looksLikeSource(argument)) return { source: argument, indexed: undefined };
  const entry = readIndex(cwd, projectTrusted).extensions.find(
    (candidate) => candidate.name === argument,
  );
  return entry === undefined
    ? { source: argument, indexed: undefined }
    : { source: entrySource(entry), indexed: entry };
}

async function runBoard(ctx: ExtensionCommandContext, notify: Notify): Promise<void> {
  const projectTrusted = ctx.isProjectTrusted();
  const all = rows(ctx.cwd, projectTrusted);
  if (all === undefined) {
    notify(UNREADABLE_LIST, "error");
    return;
  }
  if (all.length === 0) {
    notify(
      "ext lists no installable optional extensions - install one by source with /ext install <source>",
      "info",
    );
    return;
  }

  const chosen = await mountBoard<string | undefined>(
    ctx,
    (done) => {
      const list = new SelectList(
        items(all),
        BOARD_MAX_VISIBLE,
        getSelectListTheme(),
        BOARD_LAYOUT,
      );
      list.onSelect = (item): void => done(item.value);
      list.onCancel = (): void => done(undefined);
      return list;
    },
    {
      height: "centered",
      title: "extensions",
      legend: () => ["↑↓ move · enter install/remove · q/esc close"],
    },
  );

  const row = all.find((candidate) => candidate.entry.name === chosen);
  if (row === undefined) return;
  if (!row.installed && !(await confirmInstall(ctx, row.source, row.entry.requirements))) return;
  if (!row.installed && isRemoteSource(row.source)) {
    await installRemote(ctx, row.source, row.entry.requirements);
    notify(
      `ext installed ${row.source}${enableInstalledSource(row.source, ctx.cwd, projectTrusted)}`,
      "info",
    );
    return;
  }
  const result = apply(row.source, !row.installed, ctx.cwd, projectTrusted, row.entry);
  notify(result.message, result.ok ? "info" : "warning");
  if (result.ok) await ctx.reload();
}

export function requirementDisclosure(
  source: string,
  requirements: readonly ExtensionRequirement[] | undefined,
): string {
  if (requirements === undefined) {
    return `No catalog metadata is available for ${source}, so its external requirements are unknown. It will run with your user privileges.`;
  }
  const declared =
    requirements.length === 0
      ? "none declared"
      : requirements.map(({ kind, name }) => `${kind}: ${name}`).join(", ");
  return `Declared external requirements: ${declared}. It will run with your user privileges.`;
}

async function confirmInstall(
  ctx: ExtensionCommandContext,
  source: string,
  requirements?: readonly ExtensionRequirement[],
): Promise<boolean> {
  return ctx.ui.confirm(
    "install optional extension",
    `Add ${source} to your extension settings? Remote sources may download and run third-party code. ${requirementDisclosure(source, requirements)}`,
  );
}

function installReceipt(
  source: string,
  requirements: readonly ExtensionRequirement[] | undefined,
): RequirementDisclosure {
  const declared: MaterializationRequirements =
    requirements === undefined
      ? { kind: "unknown" }
      : requirements.map((requirement) => ({ kind: requirement.kind, name: requirement.name }));
  const request = { source, reason: "missing" as const };
  return {
    request,
    requirements: declared,
    acceptance: { type: "accepted", request, requirements: declared },
  };
}

async function installRemote(
  ctx: ExtensionCommandContext,
  source: string,
  requirements: readonly ExtensionRequirement[] | undefined,
): Promise<void> {
  await ctx.materializeOptionalPackage(installReceipt(source, requirements));
  await ctx.reload();
}

async function runArgument(
  ctx: ExtensionCommandContext,
  notify: Notify,
  args: string,
): Promise<void> {
  const trimmed = args.trim();
  const separator = trimmed.search(/\s/u);
  const verb = separator < 0 ? trimmed : trimmed.slice(0, separator);
  const target = separator < 0 ? "" : trimmed.slice(separator).trim();
  if (verb !== "install" && verb !== "remove") {
    notify(
      `ext does not know ${verb} - use /ext install <name|source> or /ext remove <name>`,
      "warning",
    );
    return;
  }
  if (target === "") {
    notify(`ext needs something to ${verb} - name an extension or a source`, "warning");
    return;
  }
  const projectTrusted = ctx.isProjectTrusted();
  const resolved = resolveTarget(ctx.cwd, projectTrusted, target);
  if (
    verb === "install" &&
    !(await confirmInstall(ctx, resolved.source, resolved.indexed?.requirements))
  ) {
    notify("ext optional install cancelled", "info");
    return;
  }
  if (verb === "install" && isRemoteSource(resolved.source)) {
    const unshipped = unshippedSourceRefusal(resolved.source);
    if (unshipped !== undefined) {
      notify(`ext ${unshipped}`, "warning");
      return;
    }
    if (
      resolved.indexed !== undefined &&
      !satisfiesExtensionApi(EXTENSION_API_VERSION, resolved.indexed.extensionApi)
    ) {
      notify(
        `ext ${resolved.indexed.name} needs extension api ${resolved.indexed.extensionApi} but this build is ${EXTENSION_API_VERSION} - update the index or use a compatible build`,
        "warning",
      );
      return;
    }
    await installRemote(ctx, resolved.source, resolved.indexed?.requirements);
    notify(
      `ext installed ${resolved.source}${enableInstalledSource(resolved.source, ctx.cwd, projectTrusted)}`,
      "info",
    );
    return;
  }
  const result = apply(
    resolved.source,
    verb === "install",
    ctx.cwd,
    projectTrusted,
    resolved.indexed,
  );
  notify(result.message, result.ok ? "info" : "warning");
  if (result.ok) await ctx.reload();
}

/**
 * The safety net for installs this extension did not perform — a hand-edited
 * settings file, the host's own installer, a project settings entry. Those miss
 * the bookkeeping above, and under a whitelist gate an install that lands
 * disabled with no message reads as a broken install.
 */
export function gateWarning(cwd: string, projectTrusted = false): string | undefined {
  const { names, whitelist } = gatedOffInstalls(cwd, projectTrusted);
  if (names.length === 0) return undefined;
  const why = whitelist
    ? "this profile's extension whitelist does not name them"
    : "this profile disables them";
  return `ext installed but not running: ${names.join(", ")} - ${why}, edit it with /profile`;
}

const DEFAULT_TRANSPILE_CACHE_MB = 32;

/** Cache bound in MB from the active profile's `ext.transpileCacheMb`, else 32. */
export function transpileCacheMb(cwd: string, projectTrusted = false): number {
  const declared = resolveProfile(cwd, projectTrusted)?.ext?.transpileCacheMb;
  if (declared === undefined || !Number.isFinite(declared) || declared < 0) {
    return DEFAULT_TRANSPILE_CACHE_MB;
  }
  return declared;
}

/**
 * Trim the loader's transpile cache after the session is up. Deferred off the
 * hook: every entry this session needs is already written by the time a start
 * finishes, so the sweep has nothing to gain from delaying one.
 */
function scheduleTranspileSweep(cwd: string, projectTrusted = false): void {
  setTimeout((): void => {
    sweepTranspileCache(transpileCacheMb(cwd, projectTrusted));
  }, 0).unref();
}

export function registerExt(pi: ExtensionAPI): void {
  seedIndex();
  pi.on("session_start", (_payload: unknown, ctx: ExtensionContext): void => {
    scheduleTranspileSweep(ctx.cwd, ctx.isProjectTrusted());
    const warning = gateWarning(ctx.cwd, ctx.isProjectTrusted());
    if (warning !== undefined) ctx.ui.notify(warning, "warning");
  });
  pi.registerCommand("ext", {
    description: "Install or remove optional extensions, by name or by source",
    handler: async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const notify: Notify = (message, level) => ctx.ui.notify(message, level);
      if (args.trim() === "") await runBoard(ctx, notify);
      else await runArgument(ctx, notify, args);
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerExt(pi);
}
