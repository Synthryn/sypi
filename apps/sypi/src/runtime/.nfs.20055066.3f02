import type { RemoteProfilePeerWithTransfer as Peer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { contextSettings } from "../../../../packages/runtime/src/profiles/context-settings.ts";
import {
  profilePluginSettings,
  type ProfilePluginSettings,
} from "../../../../packages/runtime/src/profiles/plugin-packages.ts";
import type { PluginHostJson } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { refreshDraft } from "./draft-refresh.ts";
import { reread } from "./reread.ts";
import { StaleProfileReply } from "../../../../packages/client/src/remote-profile-peer/peer-state.ts";
import {
  type Link,
  type ProfileDraft,
  type ProfileEditorSource,
  type SectionId,
  type DraftResult,
} from "./profile-editor.ts";

type Kind = "follow" | "snapshot" | "none" | undefined;
const UNAVAILABLE = "this runtime cannot edit that part of a profile";
const CONFLICT =
  "another client changed this profile; your edits are kept, save again after review";
const DONE = new Set(["updated", "frozen", "detached"]);

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : "the runtime refused the request";

const linkOf = (kind: Kind, from: string | undefined): Link =>
  kind === "follow"
    ? { kind: "follow", from: from ?? "" }
    : kind === "snapshot"
      ? { kind: "snapshot" }
      : { kind: "own" };

/** What a refused edit says: the runtime's own reason, or that a profile it depends on moved. */
function refusal(result: unknown): string | undefined {
  if (typeof result !== "object" || result === null) return undefined;
  const { status, error, reason } = result as Record<string, unknown>;
  if (status === undefined || (typeof status === "string" && DONE.has(status))) return undefined;
  if (status === "conflict") return CONFLICT;
  if (typeof error === "string") return error;
  return typeof reason === "string" ? reason : `the runtime refused: ${JSON.stringify(status)}`;
}

/** The runtime's profile catalog over the private peer; `active` is the profile it serves now. */
export function peerProfileEditor(
  peer: Peer,
  active: () => string | undefined,
): ProfileEditorSource {
  const sources = (id: string): Record<SectionId, Link> => ({
    instructions: linkOf(
      peer.getInstructionsSourceKind(id),
      peer.getInstructionsFollowSourceId(id),
    ),
    skills: linkOf(peer.getSkillsSourceKind?.(id), peer.getSkillsFollowSourceId?.(id)),
    context: linkOf(peer.getContextSourceKind?.(id), peer.getContextFollowSourceId?.(id)),
    authReferences: linkOf(
      peer.getAuthReferencesSourceKind(id),
      peer.getAuthReferencesFollowSourceId(id),
    ),
    pluginConfiguration: linkOf(
      peer.getPluginConfigurationSourceKind(id),
      peer.getPluginConfigurationFollowSourceId(id),
    ),
  });
  // Every edit, open and save reply carries the resolved draft, so it is read from the peer's cache
  // rather than with another round trip.
  const draftOf = (id: string): ProfileDraft => {
    const resolved = peer.resolveDraft(id);
    const { sections } = resolved;
    const references = sections.authReferences.values;
    const credential = references["credentialReference"];
    const model = references["modelReference"];
    const selected = sections.skills.values["selectedSkillIds"];
    const instructions = sections.instructions.values["text"];
    return {
      id,
      name: peer.getDraftName(id) ?? id,
      dirty: peer.hasUnsavedChanges(id),
      instructions: typeof instructions === "string" ? instructions : "",
      skills: Array.isArray(selected) ? selected.filter((item) => typeof item === "string") : [],
      context: contextSettings(sections.context.values),
      binding:
        typeof credential === "string" && typeof model === "string"
          ? { credential, model }
          : undefined,
      links: sources(id),
      packages: profilePluginSettings(resolved).map((entry) => ({
        origin: entry.origin,
        packageId: entry.packageId,
        value: JSON.stringify(entry.value),
      })),
    };
  };
  const edit = async (id: string, work: () => Promise<unknown>): Promise<DraftResult> => {
    try {
      const bad = refusal(await work());
      return bad === undefined ? { ok: true, draft: draftOf(id) } : { ok: false, reason: bad };
    } catch (error) {
      return { ok: false, reason: reasonOf(error) };
    }
  };
  /** The call of a method this runtime may lack: the refusal says so. */
  const need = <T>(call: Promise<T> | undefined): Promise<T> =>
    call ?? Promise.reject(new Error(UNAVAILABLE));
  const linkers: Record<
    SectionId,
    (id: string, change: Parameters<ProfileEditorSource["link"]>[2]) => Promise<unknown>
  > = {
    instructions: (id, c) =>
      c.kind === "follow"
        ? peer.setInstructionsFollowSource(id, c.from)
        : c.kind === "freeze"
          ? peer.freezeFollowedInstructions(id)
          : peer.detachInstructionsSource(id),
    skills: (id, c) =>
      c.kind === "follow"
        ? need(peer.setSkillsFollowSource?.(id, c.from))
        : c.kind === "freeze"
          ? need(peer.freezeFollowedSkills?.(id))
          : need(peer.detachSkillsSource?.(id)),
    context: (id, c) => peer.setContextSource(id, c.kind, c.kind === "follow" ? c.from : undefined),
    authReferences: (id, c) =>
      c.kind === "follow"
        ? peer.setAuthReferencesFollowSource(id, c.from)
        : c.kind === "freeze"
          ? peer.freezeFollowedAuthReferences(id)
          : peer.detachAuthReferencesSource(id),
    pluginConfiguration: (id, c) =>
      c.kind === "follow"
        ? peer.setPluginConfigurationFollowSource(id, c.from)
        : c.kind === "freeze"
          ? peer.freezeFollowedPluginConfiguration(id)
          : peer.detachPluginConfigurationSource(id),
  };
  const plain = async (work: () => Promise<unknown>) => {
    try {
      await work();
      return { ok: true } as const;
    } catch (error) {
      return { ok: false, reason: reasonOf(error) } as const;
    }
  };
  const made = async (work: () => Promise<unknown>) => {
    try {
      const result = (await work()) as {
        status: string;
        error?: string;
        profile?: { id: string; displayName: string };
      };
      if (
        result.profile === undefined ||
        (result.status !== "created" && result.status !== "copied")
      )
        return { ok: false, reason: refusal(result) ?? UNAVAILABLE } as const;
      return {
        ok: true,
        profile: { id: result.profile.id, name: result.profile.displayName },
      } as const;
    } catch (error) {
      return { ok: false, reason: reasonOf(error) } as const;
    }
  };
  return {
    list: () =>
      Promise.resolve({
        ok: true,
        profiles: peer.listProfiles().map((profile) => ({ id: profile.id, name: profile.label })),
        active: active(),
      }),
    async open(id) {
      // Another reader of the same profile may issue a newer read while this one is out; its reply wins
      // and this one is refused as superseded, so read again rather than show a page with no draft.
      try {
        return await reread(async () => {
          await peer.loadDraft(id);
          await peer.openProfileEditor(id);
          return { ok: true, draft: draftOf(id) } as const;
        });
      } catch (error) {
        return { ok: false, reason: reasonOf(error) };
      }
    },
    async savedPackages(id) {
      try {
        const saved = (await need(peer.getSavedPluginSettings?.(id))).map((entry) => ({
          origin: entry.origin,
          packageId: entry.packageId,
          value: JSON.stringify(entry.value),
        }));
        return { ok: true, packages: saved };
      } catch (error) {
        return { ok: false, reason: reasonOf(error) };
      }
    },
    async bindings() {
      try {
        const rows = await peer.listProviderBindings();
        return {
          ok: true,
          bindings: rows.map((row) => ({
            credential: row.credentialReference,
            model: row.modelReference,
            label: row.label,
          })),
        };
      } catch (error) {
        return { ok: false, reason: reasonOf(error) };
      }
    },
    rename: (id, name) => edit(id, () => peer.updateDraftName(id, name)),
    setInstructions: (id, text) => edit(id, () => peer.setInstructionsText(id, text)),
    setSkills: (id, skills) =>
      edit(id, () =>
        skills.length === 0
          ? need(peer.clearSkillsSelection?.(id))
          : need(peer.setSkillsSelection?.(id, skills)),
      ),
    setContext: (id, change) => edit(id, () => peer.setContextSettings(id, change)),
    select: (id, credential, model) =>
      edit(id, () => peer.selectProviderBinding(id, credential, model)),
    setPackage: (id, origin, packageId, value) =>
      edit(id, async () => {
        const json = JSON.parse(value) as PluginHostJson;
        // The saved profile can move on (a package install settling) after the draft was read: the
        // runtime refuses the write. A draft without unsaved edits is re-read from the saved profile
        // and the write retried once; one holding edits keeps them and the refusal stands.
        const write = async (): Promise<unknown> => {
          if (!peer.setPluginSettings) throw new Error(UNAVAILABLE);
          // Opening returns the guard and the draft from one moment, so the merge needs no read of its own.
          await peer.openProfileEditor(id);
          const guard = peer.getProfileEditorState(id)?.guard;
          if (guard === null || guard === undefined)
            throw new Error("the profile is not open for editing");
          const next: ProfilePluginSettings[] = [
            ...profilePluginSettings(peer.resolveDraft(id)).filter(
              (entry) => entry.origin !== origin || entry.packageId !== packageId,
            ),
            { origin, packageId, value: json },
          ];
          return peer.setPluginSettings(id, next, guard);
        };
        return write().catch(async (error: unknown) => {
          if (!reasonOf(error).includes("read back before editing") || peer.hasUnsavedChanges(id))
            throw error;
          await refreshDraft(peer, id);
          return write();
        });
      }),
    link: (id, section, change) => edit(id, () => linkers[section](id, change)),
    async save(id) {
      try {
        const result = await peer.saveDraft(id);
        if (result.status === "saved") return { ok: true, draft: draftOf(id) };
        return {
          ok: false,
          conflict: result.status === "conflict",
          reason: refusal(result) ?? UNAVAILABLE,
        };
      } catch (error) {
        return { ok: false, conflict: false, reason: reasonOf(error) };
      }
    },
    async discard(id) {
      try {
        await peer.discardDraft(id);
        await peer.loadDraft(id);
        return { ok: true, draft: draftOf(id) };
      } catch (error) {
        return { ok: false, reason: reasonOf(error) };
      }
    },
    create: (name) => made(() => peer.createProfile(name)),
    copy: (id, name) => made(() => peer.saveDraftAsCopy(id, name)),
    remove: (id) => plain(() => peer.deleteProfile(id)),
    activate: (id) =>
      plain(async () => {
        try {
          await peer.selectProfile(id);
        } catch (error) {
          if (!(error instanceof StaleProfileReply)) throw error;
          throw new Error("the profile kept changing while it was switched; press Use again", {
            cause: error,
          });
        }
      }),
  };
}
