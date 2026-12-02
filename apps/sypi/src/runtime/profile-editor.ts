import type { ContextSettings } from "../../../../packages/runtime/src/profiles/context-settings.ts";

export type { ContextSettings };

/** The parts of a runtime profile that can follow another profile. */
export const SECTIONS = [
  "instructions",
  "skills",
  "context",
  "authReferences",
  "pluginConfiguration",
] as const;
export type SectionId = (typeof SECTIONS)[number];

/** Where a section's values come from: its own, a live copy of another profile's, or a kept copy. */
export type Link =
  | { readonly kind: "own" }
  | { readonly kind: "follow"; readonly from: string }
  | { readonly kind: "snapshot" };

/** What a profile's package keeps for one installed package, as JSON text. */
export interface PackageSetting {
  readonly origin: string;
  readonly packageId: string;
  readonly value: string;
}

/** A model account and the model it answers with. */
export interface Binding {
  readonly credential: string;
  readonly model: string;
  readonly label: string;
}

/** The runtime's draft of one profile: edits stay in it until `save` and are lost on `discard`. */
export interface ProfileDraft {
  readonly id: string;
  readonly name: string;
  /** Something differs from the saved profile. */
  readonly dirty: boolean;
  readonly instructions: string;
  readonly skills: readonly string[];
  readonly context: ContextSettings;
  /** The account and model the profile selects; `undefined` when it selects none. */
  readonly binding: { readonly credential: string; readonly model: string } | undefined;
  readonly links: Readonly<Record<SectionId, Link>>;
  readonly packages: readonly PackageSetting[];
}

export interface ProfileSummary {
  readonly id: string;
  readonly name: string;
}

export type ProfileListing =
  | {
      readonly ok: true;
      readonly profiles: readonly ProfileSummary[];
      /** The profile the runtime serves now. */
      readonly active: string | undefined;
    }
  | { readonly ok: false; readonly reason: string };

export type SavedPackages =
  | { readonly ok: true; readonly packages: readonly PackageSetting[] }
  | { readonly ok: false; readonly reason: string };

export type BindingListing =
  | { readonly ok: true; readonly bindings: readonly Binding[] }
  | { readonly ok: false; readonly reason: string };

/** A draft after an edit, or why the runtime refused it (the draft the page holds stays as it was). */
export type DraftResult =
  | { readonly ok: true; readonly draft: ProfileDraft }
  | { readonly ok: false; readonly reason: string };

export type SaveResult =
  | { readonly ok: true; readonly draft: ProfileDraft }
  /** Another client changed one of the profiles the draft depends on; the draft is kept. */
  | { readonly ok: false; readonly conflict: boolean; readonly reason: string };

export type CreateResult =
  | { readonly ok: true; readonly profile: ProfileSummary }
  | { readonly ok: false; readonly reason: string };

export type LinkChange =
  | { readonly kind: "follow"; readonly from: string }
  | { readonly kind: "freeze" }
  | { readonly kind: "detach" };

export interface ContextChange {
  readonly updates?: Partial<ContextSettings>;
  readonly clear?: readonly (keyof ContextSettings)[];
}

/** What the Profiles page asks of the runtime's profile catalog. */
export interface ProfileEditorSource {
  list(): Promise<ProfileListing>;
  /** Read the profile into a draft (an unsaved one stays as it is). */
  open(id: string): Promise<DraftResult>;
  /** The package settings last saved for `id`, read without opening or changing its draft. */
  savedPackages(id: string): Promise<SavedPackages>;
  /** The models the profile may select. */
  bindings(): Promise<BindingListing>;
  rename(id: string, name: string): Promise<DraftResult>;
  setInstructions(id: string, text: string): Promise<DraftResult>;
  setSkills(id: string, skills: readonly string[]): Promise<DraftResult>;
  setContext(id: string, change: ContextChange): Promise<DraftResult>;
  select(id: string, credential: string, model: string): Promise<DraftResult>;
  /** Replace the settings of one package; `value` is JSON text. */
  setPackage(id: string, origin: string, packageId: string, value: string): Promise<DraftResult>;
  link(id: string, section: SectionId, change: LinkChange): Promise<DraftResult>;
  save(id: string): Promise<SaveResult>;
  discard(id: string): Promise<DraftResult>;
  /** A new profile with default settings. */
  create(name: string): Promise<CreateResult>;
  /** A new profile holding `id`'s draft as it is now, unsaved edits included; `id` keeps its own. */
  copy(id: string, name: string): Promise<CreateResult>;
  remove(
    id: string,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>;
  /** Make `id` the profile the runtime serves. */
  activate(
    id: string,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>;
  /** Called after a save or a switch changes the saved values of a profile's packages; a draft edit does not. */
  onChanged?(listener: () => void): () => void;
}

const UNAVAILABLE = "this runtime does not manage profiles";

export function unavailableProfileEditor(): ProfileEditorSource {
  const refused = (): Promise<{ ok: false; reason: string; conflict: false }> =>
    Promise.resolve({ ok: false, reason: UNAVAILABLE, conflict: false });
  return {
    list: refused,
    open: refused,
    savedPackages: refused,
    bindings: refused,
    rename: refused,
    setInstructions: refused,
    setSkills: refused,
    setContext: refused,
    select: refused,
    setPackage: refused,
    link: refused,
    save: refused,
    discard: refused,
    create: refused,
    copy: refused,
    remove: refused,
    activate: refused,
  };
}
