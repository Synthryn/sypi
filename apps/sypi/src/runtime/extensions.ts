import type {
  PluginGuidedSetup,
  PluginManifestProvision,
  PluginHostValue,
  PluginManifestClientSurfaces,
  PluginManifestMenu,
  PluginSecretSetting,
  PluginUiMode,
} from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { PluginSettingField } from "../../../../packages/protocol/src/schemas/plugin-settings.ts";
import type { ControlResult } from "./control.ts";

/** What an extension adds to the screen; it grants nothing and is drawn only while the extension is on. */
export interface ExtensionSurfaces {
  /** Text segments of the status line. */
  readonly statusSegments: readonly { readonly id: string; readonly text: string }[];
  /** Palette actions; running one sends `command` as a slash command to the session. */
  readonly actions: readonly {
    readonly id: string;
    readonly title: string;
    readonly command: string;
  }[];
}

/** Everything a package declares, as the review shows it. */
export interface ExtensionDetails {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly permissions:
    | { readonly mode: "required"; readonly capabilities: readonly string[] }
    | { readonly mode: "inherit-profile" };
  /** The package's origin, which with `id` names its settings in a profile. */
  readonly origin?: string;
  /** The guided setup recipe the package supports. */
  readonly guidedSetup?: PluginGuidedSetup;
  /** Host-provided values the package receives at start, by their manifest names. */
  readonly hostValues?: readonly PluginHostValue[];
  /** Secrets the package asks the person to enter in Settings. */
  readonly secretSettings?: readonly PluginSecretSetting[];
  /** The package's own settings, drawn as a form in Settings > Plugins. */
  readonly settings?: readonly PluginSettingField[];
  /** `program` is the command line the package runs with the user's full access; absent when it runs none. */
  readonly program: string | undefined;
  /** What the package says it does on this computer directly, in plain words; nothing enforces it. */
  readonly machineUse?: readonly string[];
  /** Every file the install would copy, relative to the package. */
  readonly files: readonly string[];
  readonly commands: readonly {
    readonly name: string;
    readonly description: string;
    /** The semantic icon id and the other slash names the manifest gives the command. */
    readonly icon?: string;
    readonly aliases?: readonly string[];
  }[];
  /** The name the package asks to be shown by; absent means its id. */
  readonly displayName?: string;
  /** Context menu items the package adds. */
  readonly menus?: readonly PluginManifestMenu[];
  /** Pages and terminals the package adds to the client; drawn only while it is enabled. */
  readonly clientSurfaces?: PluginManifestClientSurfaces;
  /** The presentations the package's UI is drawn in; absent means both. */
  readonly modes?: readonly PluginUiMode[];
  /** Roles the package fills with its own commands. */
  readonly provides?: readonly PluginManifestProvision[];
  readonly tools: readonly {
    readonly name: string;
    readonly description: string;
    /** A human title for the tool, when the package gives one. */
    readonly title?: string;
    /** Every call to it is approved on its own. */
    readonly everyCall?: true;
  }[];
  /** What it draws on the screen; for an installed extension, what the running package contributes. */
  readonly surfaces: ExtensionSurfaces;
  /** The runtime's own warning about what trusting the package means. */
  readonly trust?: string;
}

/** How an update settles the old version's work; the runtime reports it while it does. */
export interface ExtensionUpdateProgress {
  readonly state: "staged" | "activating" | "draining" | "done" | "refused";
  /** Runs of the old version still going. */
  readonly runs: number;
  readonly writers: number;
  readonly reason?: string;
}

/** Where a package keeps data of its own: removal can delete it too. */
export interface ExtensionData {
  readonly namespaces: readonly { readonly profile: string; readonly namespace: string }[];
  /** Some data belongs to no profile. */
  readonly unattributed: boolean;
}

export interface InstalledExtension extends ExtensionDetails {
  readonly enabled: boolean;
  readonly update?: ExtensionUpdateProgress;
  readonly data?: ExtensionData;
  /** Where it came from, to review an update; unknown after a restart for a package from a path. */
  readonly source?: ExtensionTarget;
  /** Why the runtime does not run it, when it is on but not running. */
  readonly problem?: string;
  /** The runtime stopped it and keeps it down until restarted. */
  readonly failed?: boolean;
  /**
   * It has permission only in `folder` and does not run in this one; `refused` when the person said
   * "Don't allow". Giving it permission makes it work in every folder.
   */
  readonly permission?: { readonly folder: string; readonly refused: boolean };
}

/** A catalog entry that is not necessarily installed. */
export interface ExtensionOffer {
  readonly id: string;
  readonly version: string;
  readonly description: string;
}

/** A named set of catalog packages a person installs together. */
export interface ExtensionBundle {
  readonly id: string;
  readonly title: string;
  /** A short icon name the client maps to a glyph of the active icon pack. */
  readonly icon: string;
  readonly description: string;
  /** Catalog package ids. */
  readonly plugins: readonly string[];
}

export type ExtensionTarget =
  | { readonly kind: "path"; readonly path: string }
  | { readonly kind: "catalog"; readonly id: string };

/** What the person is asked to approve. Installing takes this review's `token` and nothing else. */
export interface ExtensionReview {
  readonly token: string;
  readonly target: ExtensionTarget;
  /** The archive the install reads and where it is read from; nothing is downloaded. */
  readonly fetch?: {
    readonly from: string;
    readonly sha256: string;
    /** The digest the catalog pins for it, when it came from the catalog. */
    readonly pinned?: string;
    /** Anything else the install would download, such as a managed runtime; empty when nothing. */
    readonly downloads?: readonly string[];
  };
  readonly details: ExtensionDetails;
  /** Set when the package replaces an installed version. */
  readonly installedVersion: string | undefined;
  /** Commands the package shares a name with an active package of the same profile; empty when none. */
  readonly collisions?: readonly {
    readonly profile: string;
    readonly name: string;
    /** `<origin>/<package>:<command>` of every owner already active. */
    readonly owners: readonly string[];
  }[];
}

/** `enable: false` installs a new package turned off, in the same step as the install. */
interface InstallOptions {
  readonly enable?: boolean;
}

export interface RemoveOptions {
  /** Whether the package's data goes too; without it the person's default applies. */
  readonly purge?: boolean;
  /** Which package, when packages of several origins share the id. */
  readonly origin?: string;
}

export type ExtensionListing =
  | {
      readonly ok: true;
      readonly installed: readonly InstalledExtension[];
      readonly offers: readonly ExtensionOffer[];
      readonly bundles?: readonly ExtensionBundle[];
    }
  | { readonly ok: false; readonly reason: string };

export type ExtensionReviewResult =
  | { readonly ok: true; readonly review: ExtensionReview }
  | { readonly ok: false; readonly reason: string };

/** What a running package's processes use, read at one moment. */
export interface ExtensionResources {
  readonly id: string;
  readonly memoryBytes: number;
  /** `"js"` when it runs in a thread: its JavaScript heap plus its children's resident memory. */
  readonly memoryScope?: "js";
  /** Thousandths of one core; absent until a second reading exists. */
  readonly cpuPermille?: number;
  /** Why the extension keeps itself running: one reason per open keep-alive hold. */
  readonly holds?: readonly string[];
}

/** What the extension manager asks for; the source keeps what is installed. */
export interface ExtensionsSource {
  list(): Promise<ExtensionListing>;
  /** Read a package and say what installing it would give it; changes nothing. */
  review(target: ExtensionTarget): Promise<ExtensionReviewResult>;
  /** Install exactly what the review with this token showed (an update when already installed). */
  install(token: string, options?: InstallOptions): Promise<ControlResult>;
  setEnabled(id: string, enabled: boolean): Promise<ControlResult>;
  /** Clears a stopped package's halt and starts it again. */
  restart?(id: string): Promise<ControlResult>;
  /** Lets a package with permission only in another folder work in every folder. */
  givePermission?(id: string): Promise<ControlResult>;
  /** Memory and recent CPU of the packages that are running now, by id; a stopped one is absent. */
  resources?(): Promise<readonly ExtensionResources[]>;
  remove(id: string, options?: RemoveOptions): Promise<ControlResult>;
  /** Settle the old version's work of an update by waiting for it or cancelling it. */
  settleUpdate?(id: string, mode: "drain" | "cancel"): Promise<ControlResult>;
  /** Calls `listener` when what the runtime runs changes by itself; returns the way to stop. */
  onChanged?(listener: () => void): () => void;
}

const UNAVAILABLE = "this runtime does not expose its extensions";

export function unavailableExtensions(): ExtensionsSource {
  const refuse = (): Promise<ControlResult> => Promise.resolve({ ok: false, reason: UNAVAILABLE });
  return {
    list: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    review: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    install: refuse,
    setEnabled: refuse,
    remove: refuse,
  };
}

const keyOf = (target: ExtensionTarget): string =>
  target.kind === "path" ? target.path : `catalog:${target.id}`;

/** Packages held in this process, for the scripted fixture and tests: `packages` maps a path (or `catalog:<id>`) to what it declares. */
export function inMemoryExtensions(
  packages: Readonly<Record<string, ExtensionDetails>>,
  offers: readonly ExtensionOffer[] = [],
  bundles: readonly ExtensionBundle[] = [],
  preinstalled: readonly ExtensionDetails[] = [],
): ExtensionsSource {
  let installed: InstalledExtension[] = preinstalled.map((details) => ({
    ...details,
    enabled: true,
  }));
  const pending = new Map<string, ExtensionReview>();
  let counter = 0;
  const listeners = new Set<() => void>();
  const changed = (): void => listeners.forEach((listener) => listener());
  return {
    onChanged(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    list: () => Promise.resolve({ ok: true, installed, offers, bundles }),
    // Stand-in figures, so the scripted fixture shows the numbers: every enabled package reads as running.
    resources: () =>
      Promise.resolve(
        installed.flatMap(({ id, enabled }, index) =>
          enabled
            ? [
                {
                  id,
                  memoryBytes: (48 + (index % 3) * 132) * 1_048_576,
                  cpuPermille: 20 + (index % 3) * 310,
                },
              ]
            : [],
        ),
      ),
    review(target) {
      const details = packages[keyOf(target)];
      if (details === undefined) return Promise.resolve({ ok: false, reason: "no package there" });
      const token = `review-${++counter}`;
      const review: ExtensionReview = {
        token,
        target,
        details,
        installedVersion: installed.find((item) => item.id === details.id)?.version,
      };
      pending.set(token, review);
      return Promise.resolve({ ok: true, review });
    },
    install(token, options) {
      const review = pending.get(token);
      if (review === undefined) return Promise.resolve({ ok: false, reason: "review it first" });
      pending.delete(token);
      const previous = installed.find((item) => item.id === review.details.id);
      installed = [
        ...installed.filter((item) => item.id !== review.details.id),
        {
          ...review.details,
          enabled: previous?.enabled ?? options?.enable ?? true,
          source: review.target,
        },
      ];
      changed();
      return Promise.resolve({ ok: true });
    },
    setEnabled(id, enabled) {
      installed = installed.map((item) => (item.id === id ? { ...item, enabled } : item));
      changed();
      return Promise.resolve({ ok: true });
    },
    remove(id) {
      installed = installed.filter((item) => item.id !== id);
      changed();
      return Promise.resolve({ ok: true });
    },
  };
}
