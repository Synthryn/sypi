import type { RemoteProfilePeerWithTransfer as Peer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { McpServerSetting } from "../../../../packages/runtime/src/mcp/settings.ts";
import {
  previewExternalImport,
  type ExternalImportPreview,
} from "../../../../packages/runtime/src/profiles/external-import.ts";
import type {
  PortableCoreProfile,
  ProfileTransferWarning,
} from "../../../../packages/runtime/src/profiles/import-export.ts";
import type { CreateResult, ProfileSummary } from "./profile-editor.ts";

export type { PortableCoreProfile, ProfileTransferWarning };

export type Reply<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string };

/** What leaves a profile, before anything is written anywhere. */
export interface ExportView {
  readonly document: PortableCoreProfile;
  /** What the portable copy does not carry. */
  readonly warnings: readonly ProfileTransferWarning[];
  /** Private fields left out of the document. */
  readonly omittedPrivateFields: readonly string[];
}

/** What reading an outside file would create: nothing exists until it is confirmed. */
export interface ImportView extends ExportView {
  /** Each setting taken, in words. */
  readonly mapped: readonly string[];
  readonly unsupported: readonly string[];
  /** Credentials the file refers to; never imported, never shown. */
  readonly secretReferences: readonly string[];
  /** MCP servers the copy would add, all switched off. */
  readonly servers: readonly McpServerSetting[];
}

export interface Imported {
  readonly profile: ProfileSummary;
  readonly warnings: readonly ProfileTransferWarning[];
}

export interface TransferSource {
  exportPreview(profileId: string): Promise<Reply<ExportView>>;
  /** Read an instruction file, MCP settings file or skills folder; creates nothing. */
  previewImport(path: string): Promise<Reply<ImportView>>;
  /** Create the profile the preview describes, with every MCP server it holds disabled, and serve it. */
  confirmImport(view: ImportView, name: string): Promise<Reply<Imported>>;
}

const UNAVAILABLE = "this runtime does not transfer profiles";
const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : "the runtime refused the request";

export function unavailableTransfer(): TransferSource {
  const refused = (): Promise<{ ok: false; reason: string }> =>
    Promise.resolve({ ok: false, reason: UNAVAILABLE });
  return { exportPreview: refused, previewImport: refused, confirmImport: refused };
}

async function guarded<T>(work: () => Promise<T>): Promise<Reply<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  }
}

/** Profile transfer over the private peer; the outside file is read here, the profile is made there. */
export function peerTransfer(peer: Peer): TransferSource {
  return {
    exportPreview: (profileId) => guarded(() => peer.exportProfile(profileId)),
    previewImport: (path) =>
      guarded(async () => {
        const read: ExternalImportPreview = await previewExternalImport(path);
        const checked = await peer.previewProfileImport(read.document, read.servers);
        return { ...read, ...checked };
      }),
    confirmImport: (view, name) =>
      guarded(async () => {
        const made = await peer.importProfile(view.document, name, view.servers);
        await peer.selectProfile(made.profile.id);
        return {
          profile: { id: made.profile.id, name: made.profile.displayName },
          warnings: made.warnings,
        };
      }),
  };
}

/** Transfer held in this process: exports come from `exports`, a confirmed import is recorded. */
export function inMemoryTransfer(
  exports: Readonly<Record<string, ExportView>> = {},
  /** Makes the profile a confirmed import becomes; without it the import is only recorded. */
  create?: (name: string) => Promise<CreateResult>,
): TransferSource & { readonly imported: readonly { view: ImportView; name: string }[] } {
  const imported: { view: ImportView; name: string }[] = [];
  return {
    imported,
    exportPreview: (id) => {
      const view = exports[id];
      return Promise.resolve(
        view === undefined
          ? { ok: false, reason: `profile ${id} not found` }
          : { ok: true, value: view },
      );
    },
    previewImport: (path) =>
      guarded(async () => {
        const read = await previewExternalImport(path);
        return {
          ...read,
          omittedPrivateFields: [],
          warnings: ["auth-bindings-unbound", "skills-unbound"] as const,
        };
      }),
    async confirmImport(view, name) {
      imported.push({ view, name });
      const made = create === undefined ? undefined : await create(name);
      if (made !== undefined && !made.ok) return { ok: false, reason: made.reason };
      const profile = made?.ok === true ? made.profile : { id: name.toLowerCase(), name };
      return { ok: true, value: { profile, warnings: view.warnings } };
    },
  };
}
