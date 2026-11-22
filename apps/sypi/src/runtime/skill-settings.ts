import { readFile } from "node:fs/promises";
import type { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { failure, type ControlResult } from "./control.ts";
import type { SkillInfo } from "./skills.ts";

export interface SkillEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** The SKILL.md that defines it; absent when only the runtime knows the skill. */
  readonly path: string | undefined;
  readonly scope: "global" | "project";
  readonly enabled: boolean;
}

/** Finds the skill files the client can see: their descriptions, paths and scopes. */
export type SkillFiles = () => Promise<readonly SkillInfo[]>;

export type SkillListing =
  | { readonly ok: true; readonly skills: readonly SkillEntry[] }
  | { readonly ok: false; readonly reason: string };

/** What the Skills settings ask of the runtime. */
export interface SkillsSource {
  list(): Promise<SkillListing>;
  /** Save the choice in `scope`'s settings. */
  setEnabled(id: string, enabled: boolean, scope: "global" | "project"): Promise<ControlResult>;
  /** The text of a skill's file, or `undefined` when it cannot be read. */
  read(path: string): Promise<string | undefined>;
}

const UNAVAILABLE = "this runtime does not expose its skill settings";

export function unavailableSkills(): SkillsSource {
  return {
    list: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    setEnabled: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    read: () => Promise.resolve(undefined),
  };
}

/** Skills held in this process, for the scripted fixture and tests. */
export function inMemorySkills(
  initial: readonly SkillEntry[] = [],
  files: Readonly<Record<string, string>> = {},
): SkillsSource & { readonly saved: readonly { id: string; enabled: boolean; scope: string }[] } {
  let skills = [...initial];
  const saved: { id: string; enabled: boolean; scope: string }[] = [];
  return {
    saved,
    list: () => Promise.resolve({ ok: true, skills }),
    setEnabled(id, enabled, scope) {
      if (!skills.some((skill) => skill.id === id)) {
        return Promise.resolve({ ok: false, reason: "that skill no longer exists" });
      }
      skills = skills.map((skill) => (skill.id === id ? { ...skill, enabled } : skill));
      saved.push({ id, enabled, scope });
      return Promise.resolve({ ok: true });
    },
    read: (path) => Promise.resolve(files[path]),
  };
}

type Peer = ReturnType<typeof createRemoteProfilePeer>;

/**
 * The runtime's skill choices for the active profile and workspace, joined with what the files
 * say (`found` reads them): the runtime knows which skills exist and are on, the files describe them.
 */
export function peerSkills(
  peer: Peer,
  where: { readonly profile: () => string | undefined; readonly workspace: () => string },
  found: SkillFiles,
): SkillsSource {
  return {
    async list() {
      const profileId = where.profile();
      if (profileId === undefined) return { ok: false, reason: "no profile is open" };
      if (peer.getSkillSettings === undefined) return { ok: false, reason: UNAVAILABLE };
      try {
        const [settings, files] = await Promise.all([
          peer.getSkillSettings(profileId, where.workspace()),
          found(),
        ]);
        const skills = settings.availableSkillIds.map((id): SkillEntry => {
          const info = files.find((file) => file.id === id || file.name === id);
          return {
            id,
            name: info?.name ?? id,
            description: info?.description ?? "",
            path: info?.path,
            scope: info?.scope ?? "global",
            enabled:
              settings.effective.enablement[id]?.enabled ??
              settings.effective.enabledSkillIds.includes(id),
          };
        });
        return { ok: true, skills: skills.toSorted((a, b) => a.id.localeCompare(b.id)) };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },
    async setEnabled(id, enabled, scope) {
      const profileId = where.profile();
      if (profileId === undefined) return { ok: false, reason: "no profile is open" };
      if (peer.getSkillSettings === undefined || peer.setSkillSettings === undefined) {
        return { ok: false, reason: UNAVAILABLE };
      }
      try {
        const current = await peer.getSkillSettings(profileId, where.workspace());
        const result = await peer.setSkillSettings(scope, current.revision, {
          enabled: { [id]: enabled },
        });
        return result.status === "conflict"
          ? { ok: false, reason: "the skill settings changed elsewhere; try again" }
          : { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
    read: (path) => readFile(path, "utf8").catch(() => undefined),
  };
}
