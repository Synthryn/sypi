import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { refusalReason } from "./refusal-reason.ts";
import { join, resolve } from "node:path";
import { importedSkillsDirectory } from "../config/home.ts";
import type { RemoteProfilePeerWithTransfer as Peer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { StaleProfileReply } from "../../../../packages/client/src/remote-profile-peer/peer-state.ts";
import type { McpServerSetting } from "../../../../packages/runtime/src/mcp/settings.ts";
import {
  previewExternalImport,
  type ExternalImportPreview,
  type ImportedSkill,
} from "../../../../packages/runtime/src/profiles/external-import.ts";
import {
  combineExternalItems,
  scanExternalSources,
  type ExternalItem,
  type ExternalSource,
} from "../../../../packages/runtime/src/profiles/external-sources.ts";
import type {
  PortableCoreProfile,
  ProfileTransferWarning,
} from "../../../../packages/runtime/src/profiles/import-export.ts";
import type { CreateResult, ProfileSummary } from "./profile-editor.ts";
import { reread } from "./reread.ts";

export { unavailableTransfer } from "./profile-transfer-unavailable.ts";

export type { ExternalItem, ExternalSource, ProfileTransferWarning };

/** Where other tools keep their files: the home and the project the client was started in. */
export interface ScanRoots {
  readonly home: string;
  readonly project: string;
  /** How the home is written in found paths; `~` when absent. */
  readonly shown?: string;
  /** The PATH bare MCP commands (`npx`) are resolved on; the client's own when absent. */
  readonly path?: string;
}
const defaultRoots = (): ScanRoots => ({ home: homedir(), project: process.cwd() });

/**
 * The roots that scan one chosen folder instead of this machine: it stands for both the home and the
 * project, so `<folder>/.claude/skills`, `<folder>/AGENTS.md` and the rest are found, and paths are
 * written from it (`~/old-setup/.claude/skills/x`).
 */
function folderRoots(folder: string, roots: ScanRoots, home = homedir()): ScanRoots {
  const full = resolve(roots.project, folder.replace(/^~(?=\/|$)/u, home));
  const shown = full === home || full.startsWith(`${home}/`) ? `~${full.slice(home.length)}` : full;
  return {
    home: full,
    project: full,
    shown,
    ...(roots.path === undefined ? {} : { path: roots.path }),
  };
}

type Reply<T> =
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
  /** Skills the copy would add to SyPi's own skill folder. */
  readonly skills: readonly ImportedSkill[];
}

interface Imported {
  readonly profile: ProfileSummary;
  readonly warnings: readonly ProfileTransferWarning[];
  /** Names of the imported skills, and of those already there, which were left as they are. */
  readonly skills: { readonly added: readonly string[]; readonly kept: readonly string[] };
}

/**
 * Writes each skill's SKILL.md into SyPi's own skill folder, never over an existing one. The text is
 * only read, when someone types `$name`, as any other skill's is.
 */
async function writeSkills(
  directory: string,
  skills: ImportView["skills"],
): Promise<Imported["skills"]> {
  const added: string[] = [],
    kept: string[] = [];
  for (const { name, source } of skills) {
    const folder = join(directory, name);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    try {
      await writeFile(join(folder, "SKILL.md"), source, { flag: "wx", mode: 0o600 });
      added.push(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      kept.push(name);
    }
  }
  return { added, kept };
}

export interface TransferSource {
  exportPreview(profileId: string): Promise<Reply<ExportView>>;
  /** Read an instruction file, MCP settings file or skills folder; creates nothing. */
  previewImport(path: string): Promise<Reply<ImportView>>;
  /**
   * Other tools' MCP servers, instructions and skills found under the home and the project, or under
   * `folder` alone (Settings: "import skills from another folder"); reads only.
   */
  scanSources(folder?: string): Promise<Reply<readonly ExternalSource[]>>;
  /** What the chosen items would create together; creates nothing. */
  previewItems(items: readonly ExternalItem[]): Promise<Reply<ImportView>>;
  /**
   * Create the profile the preview describes, with every MCP server it holds disabled. It is
   * served at once unless `serve` is false, which leaves the profile that runs untouched.
   */
  confirmImport(view: ImportView, name: string, serve?: boolean): Promise<Reply<Imported>>;
}

/** Export is a pure read: a draft change of the same profile may supersede it, so it is read again. */
async function exportRead(peer: Peer, profileId: string): Promise<ExportView> {
  try {
    return await reread(() => peer.exportProfile(profileId));
  } catch (error) {
    if (error instanceof StaleProfileReply)
      throw new Error("the profile kept changing while it was exported; press Export again", {
        cause: error,
      });
    throw error;
  }
}

async function guarded<T>(work: () => Promise<T>): Promise<Reply<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, reason: refusalReason(error) };
  }
}

/** Profile transfer over the private peer; the outside file is read here, the profile is made there. */
export function peerTransfer(
  peer: Peer,
  roots: ScanRoots = defaultRoots(),
  skillsDirectory: string = importedSkillsDirectory(),
): TransferSource {
  return {
    exportPreview: (profileId) => guarded(() => exportRead(peer, profileId)),
    scanSources: (folder) =>
      guarded(() => scanExternalSources(folder === undefined ? roots : folderRoots(folder, roots))),
    previewItems: (items) =>
      guarded(async () => {
        const read = combineExternalItems(items);
        const checked = await peer.previewProfileImport(read.document, read.servers);
        return { ...read, ...checked };
      }),
    previewImport: (path) =>
      guarded(async () => {
        const read: ExternalImportPreview = await previewExternalImport(path);
        const checked = await peer.previewProfileImport(read.document, read.servers);
        return { ...read, ...checked };
      }),
    confirmImport: (view, name, serve = true) =>
      guarded(async () => {
        const made = await peer.importProfile(view.document, name, view.servers);
        const skills = await writeSkills(skillsDirectory, view.skills);
        if (serve) await peer.selectProfile(made.profile.id);
        return {
          profile: { id: made.profile.id, name: made.profile.displayName },
          warnings: made.warnings,
          skills,
        };
      }),
  };
}

/** Transfer held in this process: exports come from `exports`, a confirmed import is recorded. */
export function inMemoryTransfer(
  exports: Readonly<Record<string, ExportView>> = {},
  /** Makes the profile a confirmed import becomes; without it the import is only recorded. */
  create?: (name: string) => Promise<CreateResult>,
  roots: ScanRoots = defaultRoots(),
): TransferSource & {
  readonly imported: readonly { view: ImportView; name: string; serve: boolean }[];
} {
  const imported: { view: ImportView; name: string; serve: boolean }[] = [];
  return {
    imported,
    scanSources: (folder) =>
      guarded(() => scanExternalSources(folder === undefined ? roots : folderRoots(folder, roots))),
    previewItems: (items) =>
      guarded(async () => ({
        ...combineExternalItems(items),
        omittedPrivateFields: [],
        warnings: ["auth-bindings-unbound", "skills-unbound"] as const,
      })),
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
    async confirmImport(view, name, serve = true) {
      imported.push({ view, name, serve });
      const made = create === undefined ? undefined : await create(name);
      if (made !== undefined && !made.ok) return { ok: false, reason: made.reason };
      const profile = made?.ok === true ? made.profile : { id: name.toLowerCase(), name };
      const skills = { added: view.skills.map((skill) => skill.name), kept: [] };
      return { ok: true, value: { profile, warnings: view.warnings, skills } };
    },
  };
}
