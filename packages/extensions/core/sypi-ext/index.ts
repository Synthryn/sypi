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
 * extras stay separate things.
 */
import {
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ToolInfo,
  EXTENSION_API_VERSION,
  getAgentDir,
  satisfiesExtensionApi,
} from "@synthryn/sypi-coding-agent/extension-api";

import {
  checkoutSourceForEntry,
  declarationRefusal,
  editInstallList,
  entrySource,
  gitSourceForEntry,
  gateNamesFor,
  type IndexEntry,
  type ExtensionRequirement,
  isInstalled,
  isRemoteSource,
  type ListEdit,
  looksLikeSource,
  readIndex,
  readSeedCatalog,
  readInstallList,
  recordChoice,
  resolveGitSourceForCwd,
  seedIndex,
  synthesizeEntry,
  undoInstallListAdd,
  unshippedSourceRefusal,
} from "./catalog.ts";
import {
  ExtensionPicker,
  measureTokenFacts,
  requirementDisclosure,
  type Fg,
  type InstallStage,
  type PickerResult,
  type PickerRow,
} from "./picker.ts";

export { requirementDisclosure } from "./picker.ts";

/**
 * The package-layer materialization contract. The shapes are mirrored here
 * because the extension API does not export them yet; they match the product
 * package-manager surface the host resolves against.
 */
type MaterializationRequirementKind =
  | "external-account"
  | "api-key"
  | "token"
  | "password"
  | "system-tool";

interface MaterializationRequirement {
  readonly kind: MaterializationRequirementKind;
  readonly name: string;
}

type MaterializationRequirements =
  | readonly MaterializationRequirement[]
  | { readonly kind: "unknown" };

interface MaterializationRequest {
  readonly source: string;
  readonly reason: "missing" | "version-mismatch" | "refresh";
}

interface RequirementDisclosure {
  readonly request: MaterializationRequest;
  readonly requirements: MaterializationRequirements;
  readonly acceptance: {
    readonly type: "accepted";
    readonly request: MaterializationRequest;
    readonly requirements: MaterializationRequirements;
  };
}

type Notify = (message: string, level: "info" | "warning" | "error") => void;

const UNREADABLE_LIST = "ext cannot read the install list - fix settings.json, then retry";

/**
 * The receipt for a fetch that failed, after undoing the install-list entry
 * the attempt recorded. A recorded-but-unfetched source reads as installed
 * everywhere and sends the retry down the already-installed branch, so the
 * entry has to go with the failure. Only an add is undone: an entry that
 * predated the attempt is the user's, and the undo re-reads the file so an
 * edit that landed in between survives — a surviving entry is named in the
 * receipt rather than left to be discovered.
 */
function installFailure(
  source: string,
  error: unknown,
  edit: ListEdit,
  indexedExtensionApi: string | undefined,
): string {
  const rawReason = error instanceof Error ? error.message : String(error);
  const reason =
    source.startsWith("npm:") && /(?:\b404\b|not found)/iu.test(rawReason)
      ? "npm package is not published yet - choose script install (git:)"
      : rawReason
          .replace(/\s+/gu, " ")
          .replace(/\/(?:Users|home|private|var)\/\S+/gu, "<local-path>")
          .trim();
  const residue =
    edit === "added" && undoInstallListAdd(source, indexedExtensionApi) !== "removed"
      ? ` - ${source} is still in the install list, remove it before retrying`
      : "";
  return `ext install failed for ${source}: ${reason}${residue}`;
}

function rows(cwd: string, projectTrusted: boolean): PickerRow[] | undefined {
  const list = readInstallList();
  if (list === undefined) return undefined;
  const all: PickerRow[] = readIndex(cwd, projectTrusted).extensions.map((entry) => {
    const npmSource = entrySource(entry);
    const checkoutSource = checkoutSourceForEntry(entry, cwd);
    const gitSource = gitSourceForEntry(entry, cwd);
    const installedSource = [npmSource, checkoutSource, gitSource].find(
      (source): source is string => source !== undefined && isInstalled(list, source),
    );
    const source = installedSource ?? npmSource;
    return {
      entry,
      source,
      installed: installedSource !== undefined,
      ...(checkoutSource === undefined ? {} : { localSource: checkoutSource }),
      ...(gitSource === undefined ? {} : { gitSource }),
    };
  });
  // A source installed straight through the package layer is not in the index;
  // without a synthesized row it would be invisible in the board and could not
  // be removed from it. Refused identities stay out entirely.
  const covered = new Set(
    all.flatMap((row) => [row.source, entrySource(row.entry), row.localSource, row.gitSource]),
  );
  for (const source of list.sources) {
    if (covered.has(source)) continue;
    if (unshippedSourceRefusal(source) !== undefined) continue;
    all.push({ entry: synthesizeEntry(source, getAgentDir()), source, installed: true });
  }
  return all;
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

/** Let an active turn finish before reload invalidates its extension context. */
async function reloadAfterExtensionChange(ctx: ExtensionCommandContext): Promise<void> {
  if (!ctx.isIdle()) await ctx.waitForIdle();
  await ctx.reload();
}

/** Resolve names through the index while passing explicit sources through unchanged. */
function resolveTarget(
  cwd: string,
  projectTrusted: boolean,
  argument: string,
): { source: string; indexed: IndexEntry | undefined } {
  if (looksLikeSource(argument)) {
    return {
      source: argument.startsWith("git:") ? resolveGitSourceForCwd(argument, cwd) : argument,
      indexed: undefined,
    };
  }
  const entry = readIndex(cwd, projectTrusted).extensions.find(
    (candidate) => candidate.name === argument,
  );
  if (entry === undefined) return { source: argument, indexed: undefined };
  return { source: checkoutSourceForEntry(entry, cwd) ?? entrySource(entry), indexed: entry };
}

/**
 * Install one indexed row from the picker, reporting each stage so the
 * picker's progress bar can advance. The checks mirror the argument path's
 * `apply`/`installRemote` refusals; a refusal comes back as a warning receipt
 * rather than a thrown error so the remedy reaches the user in the picker.
 */
async function installRow(
  ctx: ExtensionCommandContext,
  row: PickerRow,
  onStage: (stage: InstallStage) => void,
): Promise<{ message: string; ok: boolean }> {
  const source = row.source;
  const unshipped = unshippedSourceRefusal(source);
  if (unshipped !== undefined) return { message: `ext ${unshipped}`, ok: false };
  if (!looksLikeSource(source)) {
    return { message: `ext cannot install ${source} - not a known name or source`, ok: false };
  }
  if (!satisfiesExtensionApi(EXTENSION_API_VERSION, row.entry.extensionApi)) {
    return {
      message: `ext ${row.entry.name} needs extension api ${row.entry.extensionApi} but this build is ${EXTENSION_API_VERSION} - update the index or use a compatible build`,
      ok: false,
    };
  }
  const refusal = !isRemoteSource(source)
    ? declarationRefusal(source, row.entry.extensionApi)
    : undefined;
  if (refusal !== undefined) return { message: `ext ${refusal}`, ok: false };

  onStage("write");
  const edit = editInstallList(source, true, row.entry.extensionApi);
  if (edit === undefined) return { message: UNREADABLE_LIST, ok: false };
  if (edit === "unchanged") {
    return { message: `ext already installed ${source}`, ok: false };
  }
  if (isRemoteSource(source)) {
    onStage("fetch");
    try {
      await ctx.materializeOptionalPackage(installReceipt(source, row.entry.requirements));
    } catch (error) {
      return {
        message: installFailure(source, error, edit, row.entry.extensionApi),
        ok: false,
      };
    }
  }
  onStage("enable");
  const written = gateNamesFor(source, ctx.cwd, ctx.isProjectTrusted())
    .filter((name) => recordChoice(name, true, ctx.cwd) === "enabled")
    .toSorted();
  const enabled = written.length === 0 ? "" : ` and enabled ${written.join(", ")} in this profile`;
  const action = edit === "updated" ? "recorded index contract for" : edit;
  onStage("done");
  return { message: `ext ${action} ${source}${enabled}`, ok: true };
}

function removeRow(ctx: ExtensionCommandContext, row: PickerRow): { message: string; ok: boolean } {
  return apply(row.source, false, ctx.cwd, ctx.isProjectTrusted(), row.entry);
}

async function runBoard(
  ctx: ExtensionCommandContext,
  notify: Notify,
  getAllTools: () => readonly ToolInfo[],
): Promise<void> {
  const projectTrusted = ctx.isProjectTrusted();
  const all = rows(ctx.cwd, projectTrusted);
  if (all === undefined) {
    notify(UNREADABLE_LIST, "error");
    return;
  }
  if (all.length === 0) {
    notify(
      "ext lists no installable optional extensions - add one to the catalog, then reopen Settings > extensions",
      "info",
    );
    return;
  }

  const tokenFacts = measureTokenFacts(all, getAllTools());
  const indexed = readIndex(ctx.cwd, projectTrusted);
  const indexedCount = indexed.extensions.length;
  const indexedNames = new Set(indexed.extensions.map((entry) => entry.name));
  const withheldCount = readSeedCatalog().extensions.filter(
    (entry) => unshippedSourceRefusal(entry.name) !== undefined && !indexedNames.has(entry.name),
  ).length;
  const catalogNote = `${indexedCount} available${withheldCount === 0 ? "" : ` · ${withheldCount} withheld`}`;
  const build = (
    done: (value: PickerResult | undefined) => void,
    requestRender: () => void,
    fg: Fg,
  ): ExtensionPicker =>
    new ExtensionPicker({
      rows: all,
      tokenFacts,
      fg,
      requestRender,
      done,
      performInstall: (row, onStage) => installRow(ctx, row, onStage),
      performRemove: (row) => removeRow(ctx, row),
      catalogNote,
      debugInstallAll: all.some(
        (row) => row.localSource !== undefined && !row.installed && row.entry.core !== true,
      ),
    });
  // The fullscreen frame sizes the board to the terminal, so descriptions
  // wrap at the surface width instead of a centered card's capped column.
  // The picker draws its own legend inside the board, where it can wrap
  // instead of being truncated; the frame's default hint is never shown.
  const chosen = await (typeof ctx.ui.runBoard === "function"
    ? ctx.ui
        .runBoard<PickerResult | undefined>({
          factory: (tui, theme, _keybindings, done) =>
            build(
              done,
              (): void => tui.requestRender(),
              (color, text) => theme.fg(color, text),
            ),
          frame: {
            title: "extensions",
            size: "fullscreen",
            cancelValue: (): undefined => undefined,
          },
          dialog: async (): Promise<undefined> => undefined,
          headless: (): undefined => undefined,
        })
        .then((run) => run.value)
    : ctx.ui.custom<PickerResult | undefined>(
        (tui, theme, _keybindings, done) =>
          build(
            done,
            (): void => tui.requestRender(),
            (color, text) => theme.fg(color, text),
          ),
        { overlay: true },
      ));

  if (chosen === undefined) return;
  notify(chosen.message, chosen.ok ? "info" : "warning");
  if (chosen.ok || chosen.results?.some((result) => result.ok) === true) {
    await reloadAfterExtensionChange(ctx);
  }
}

function registerSettingsRoute(api: ExtensionAPI, getAllTools: () => readonly ToolInfo[]): void {
  api.registerSettingsRoute({
    id: "extension-ext-catalog",
    category: "extensions",
    label: "extensions",
    description: "browse, install, and remove optional extensions",
    currentValue: () => "open",
    open: async (ctx) => {
      const notify: Notify = (message, level) => ctx.ui.notify(message, level);
      await runBoard(ctx, notify, getAllTools);
    },
  });
}

/**
 * The package-layer receipt carries only the requirement kinds the
 * materialization layer models today; a `runtime` requirement is disclosed
 * in the picker and the argument confirm straight from the catalog, and the
 * package layer gains the kind when it models runtime prerequisites.
 */
function materializableRequirement(
  requirement: ExtensionRequirement,
): MaterializationRequirement | undefined {
  switch (requirement.kind) {
    case "external-account":
    case "api-key":
    case "token":
    case "password":
    case "system-tool":
      return { kind: requirement.kind, name: requirement.name };
    case "runtime":
      return undefined;
  }
}

function installReceipt(
  source: string,
  requirements: readonly ExtensionRequirement[] | undefined,
): RequirementDisclosure {
  const declared: MaterializationRequirements =
    requirements === undefined
      ? { kind: "unknown" }
      : requirements
          .map(materializableRequirement)
          .filter(
            (requirement): requirement is NonNullable<typeof requirement> =>
              requirement !== undefined,
          );
  const request = { source, reason: "missing" as const };
  return {
    request,
    requirements: declared,
    acceptance: { type: "accepted", request, requirements: declared },
  };
}

/** The trust statement the argument-path confirm carries for an indexed source. */
function trustDisclosureForConfirm(entry: IndexEntry | undefined): string {
  return entry?.core === true || entry?.official === true
    ? "indexed and pinned by sypi - the recorded integrity is verified at install."
    : "this is third-party code not reviewed or verified by sypi.";
}

/** The argument path's overlay confirm; the picker keeps its own inline one. */
async function confirmInstall(
  ctx: ExtensionCommandContext,
  source: string,
  indexed?: IndexEntry,
): Promise<boolean> {
  return ctx.ui.confirm(
    "install optional extension",
    `add ${source} to your extension settings? ${trustDisclosureForConfirm(indexed)} ${isRemoteSource(source) ? "remote sources may download and run third-party code" : "the local checkout will run with your user privileges"}. ${requirementDisclosure(source, indexed?.requirements)}`,
  );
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
      `ext does not know ${verb} - open settings > extensions to install or remove extensions`,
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
  if (verb === "install" && !(await confirmInstall(ctx, resolved.source, resolved.indexed))) {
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
    // Record the indexed extension-api contract before the fetch, exactly like
    // the picker path, so the host's index-agreement check applies to argument
    // installs too. The package layer leaves the recorded entry as is.
    const edit = editInstallList(resolved.source, true, resolved.indexed?.extensionApi);
    if (edit === undefined) {
      notify(UNREADABLE_LIST, "warning");
      return;
    }
    // Only the fetch is undone: a reload that fails afterwards leaves a
    // package that really was installed, and dropping its entry would hide it.
    try {
      await ctx.materializeOptionalPackage(
        installReceipt(resolved.source, resolved.indexed?.requirements),
      );
    } catch (error) {
      notify(
        installFailure(resolved.source, error, edit, resolved.indexed?.extensionApi),
        "warning",
      );
      return;
    }
    await reloadAfterExtensionChange(ctx);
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
  if (result.ok) await reloadAfterExtensionChange(ctx);
}

export function registerExt(api: ExtensionAPI): void {
  // On load, not at install time: an index written by an older build has to be
  // migrated before the first command reads it, and a user who has never
  // installed anything still needs a catalog to browse.
  seedIndex();
  const getTools = (api as { getAllTools?: () => ToolInfo[] }).getAllTools;
  const getAllTools = (): readonly ToolInfo[] => (getTools === undefined ? [] : getTools());
  const command = {
    description: "install or remove optional extensions, by name or by source",
    handler: async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const notify: Notify = (message, level) => ctx.ui.notify(message, level);
      if (args.trim() === "") {
        notify("ext catalog is available in settings > extensions", "info");
        return;
      }
      await runArgument(ctx, notify, args);
    },
  };
  registerSettingsRoute(api, getAllTools);
  // Keep explicit install/remove arguments for scripts, but the catalog board
  // now lives under Settings > extensions instead of the command palette.
  api.registerCommand("extensions", { ...command, hidden: true });
  api.registerCommand("ext", { ...command, hidden: true });
}

export default function (api: ExtensionAPI): void {
  registerExt(api);
}
