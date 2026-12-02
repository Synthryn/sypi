import { isDeepStrictEqual } from "node:util";
import {
  contextSettings,
  DEFAULT_CONTEXT_SETTINGS,
} from "../../../../packages/runtime/src/profiles/context-settings.ts";
import { parseRuleFileSetting } from "../../../../packages/runtime/src/context/rule-files.ts";
import {
  type Binding,
  type ContextSettings,
  type Link,
  type ProfileDraft,
  type ProfileEditorSource,
  type SectionId,
} from "./profile-editor.ts";

const DEFAULT_CONTEXT: ContextSettings = DEFAULT_CONTEXT_SETTINGS;

/** Whether the runtime's own Context validation accepts these values. */
function validContext(values: ContextSettings): boolean {
  try {
    contextSettings(values as unknown as Record<string, never>);
    return true;
  } catch {
    return false;
  }
}

type Body = Omit<ProfileDraft, "id" | "dirty">;

interface Held {
  readonly revision: number;
  readonly body: Body;
}

/** A profile as another client would save it, for tests of the save conflict. */
export interface InMemoryProfileEditor extends ProfileEditorSource {
  /** Another client saves `change` over the stored `id`. */
  external(id: string, change: Partial<Body>): void;
  /** The saved name, instructions... of `id`, as a reopen would read them. */
  saved(id: string): Body | undefined;
}

const blank = (name: string): Body => ({
  name,
  instructions: "",
  skills: [],
  context: DEFAULT_CONTEXT,
  binding: undefined,
  links: {
    instructions: { kind: "own" },
    skills: { kind: "own" },
    context: { kind: "own" },
    authReferences: { kind: "own" },
    pluginConfiguration: { kind: "own" },
  },
  packages: [],
});

const slug = (name: string): string => name.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-");
const VALUE: Record<SectionId, readonly (keyof Body)[]> = {
  instructions: ["instructions"],
  skills: ["skills"],
  context: ["context"],
  authReferences: ["binding"],
  pluginConfiguration: ["packages"],
};

/**
 * Profiles held in this process with the runtime's draft rules: edits sit in a draft until
 * `save`, a reopen keeps an unsaved draft, and a save refuses when the stored profile moved on.
 */
export function inMemoryProfileEditor(options: {
  readonly profiles: readonly {
    readonly id: string;
    readonly name: string;
    readonly body?: Partial<Body>;
  }[];
  readonly active: string;
  readonly bindings?: readonly Binding[];
}): InMemoryProfileEditor {
  const stored = new Map<string, Held>(
    options.profiles.map((p) => [p.id, { revision: 1, body: { ...blank(p.name), ...p.body } }]),
  );
  const drafts = new Map<string, Held>();
  let active = options.active;
  const view = (id: string): ProfileDraft => {
    const draft = drafts.get(id);
    const base = stored.get(id);
    if (draft === undefined || base === undefined) throw new Error("no such profile");
    return { id, ...draft.body, dirty: !isDeepStrictEqual(draft.body, base.body) };
  };
  const change = (id: string, patch: Partial<Body>, section?: SectionId) => {
    const draft = drafts.get(id);
    if (draft === undefined)
      return Promise.resolve({ ok: false, reason: "open the profile first" } as const);
    const links: Record<SectionId, Link> =
      section === undefined
        ? draft.body.links
        : { ...draft.body.links, [section]: { kind: "own" } };
    drafts.set(id, { ...draft, body: { ...draft.body, ...patch, links } });
    return Promise.resolve({ ok: true, draft: view(id) } as const);
  };
  const made = (name: string, body: Body) => {
    if (name.trim() === "")
      return Promise.resolve({ ok: false, reason: "a profile needs a name" } as const);
    // Names may repeat, as in the runtime; the id is what tells two apart.
    let id = slug(name);
    for (let n = 2; stored.has(id); n += 1) id = `${slug(name)}-${n}`;
    stored.set(id, { revision: 1, body });
    return Promise.resolve({ ok: true, profile: { id, name } } as const);
  };
  return {
    external(id, patch) {
      const held = stored.get(id);
      if (held !== undefined)
        stored.set(id, { revision: held.revision + 1, body: { ...held.body, ...patch } });
    },
    saved: (id) => stored.get(id)?.body,
    list: () =>
      Promise.resolve({
        ok: true,
        profiles: [...stored].map(([id, held]) => ({ id, name: held.body.name })),
        active,
      }),
    open(id) {
      const held = stored.get(id);
      if (held === undefined)
        return Promise.resolve({ ok: false, reason: `profile ${id} not found` });
      if (!drafts.has(id)) drafts.set(id, held);
      return Promise.resolve({ ok: true, draft: view(id) });
    },
    savedPackages(id) {
      const held = stored.get(id);
      return Promise.resolve(
        held === undefined
          ? { ok: false, reason: `profile ${id} not found` }
          : { ok: true, packages: held.body.packages },
      );
    },
    bindings: () => Promise.resolve({ ok: true, bindings: options.bindings ?? [] }),
    rename(id, name) {
      return name.trim() === ""
        ? Promise.resolve({ ok: false, reason: "a profile needs a name" })
        : change(id, { name });
    },
    setInstructions: (id, text) => change(id, { instructions: text }, "instructions"),
    setSkills: (id, skills) => change(id, { skills }, "skills"),
    setContext(id, patch) {
      const draft = drafts.get(id);
      const base = { ...(draft?.body.context ?? DEFAULT_CONTEXT) };
      for (const key of patch.clear ?? []) Object.assign(base, { [key]: DEFAULT_CONTEXT[key] });
      const next = { ...base, ...patch.updates };
      const budgets = [next.maxModelRequestsPerTurn, next.maxModelRequestsPerChild];
      if (
        !(next.warningThreshold > 0 && next.warningThreshold <= 100) ||
        !budgets.every((n) => Number.isInteger(n) && n >= 0 && n <= 10_000) ||
        !(
          Number.isInteger(next.maxContinuationsPerTurn) &&
          next.maxContinuationsPerTurn >= 0 &&
          next.maxContinuationsPerTurn <= 32
        ) ||
        parseRuleFileSetting(next.ruleFiles) === undefined ||
        !validContext(next)
      )
        return Promise.resolve({ ok: false, reason: "invalid Context settings" });
      return change(id, { context: next }, "context");
    },
    select: (id, credential, model) =>
      change(id, { binding: { credential, model } }, "authReferences"),
    setPackage(id, origin, packageId, value) {
      const draft = drafts.get(id);
      const rest = (draft?.body.packages ?? []).filter(
        (p) => p.origin !== origin || p.packageId !== packageId,
      );
      return change(
        id,
        { packages: [...rest, { origin, packageId, value }] },
        "pluginConfiguration",
      );
    },
    link(id, section, how) {
      const draft = drafts.get(id);
      if (draft === undefined)
        return Promise.resolve({ ok: false, reason: "open the profile first" });
      if (how.kind === "follow") {
        const source = stored.get(how.from);
        if (source === undefined || how.from === id)
          return Promise.resolve({ ok: false, reason: `profile ${how.from} cannot be followed` });
        const copied = Object.fromEntries(VALUE[section].map((key) => [key, source.body[key]]));
        drafts.set(id, {
          ...draft,
          body: {
            ...draft.body,
            ...copied,
            links: { ...draft.body.links, [section]: { kind: "follow", from: how.from } },
          },
        });
      } else {
        const kind = how.kind === "freeze" ? "snapshot" : "own";
        if (how.kind === "freeze" && draft.body.links[section].kind !== "follow")
          return Promise.resolve({ ok: false, reason: "that section follows no profile" });
        drafts.set(id, {
          ...draft,
          body: { ...draft.body, links: { ...draft.body.links, [section]: { kind } } },
        });
      }
      return Promise.resolve({ ok: true, draft: view(id) });
    },
    save(id) {
      const draft = drafts.get(id);
      const held = stored.get(id);
      if (draft === undefined || held === undefined)
        return Promise.resolve({ ok: false, conflict: false, reason: "nothing to save" });
      if (draft.revision !== held.revision)
        return Promise.resolve({
          ok: false,
          conflict: true,
          reason: "the profile changed elsewhere; your edits are kept",
        });
      const next = { revision: held.revision + 1, body: draft.body };
      stored.set(id, next);
      drafts.set(id, next);
      return Promise.resolve({ ok: true, draft: view(id) });
    },
    discard(id) {
      const held = stored.get(id);
      if (held === undefined)
        return Promise.resolve({ ok: false, reason: `profile ${id} not found` });
      drafts.set(id, held);
      return Promise.resolve({ ok: true, draft: view(id) });
    },
    create: (name) => made(name, blank(name)),
    copy(id, name) {
      const draft = drafts.get(id) ?? stored.get(id);
      return draft === undefined
        ? Promise.resolve({ ok: false, reason: `profile ${id} not found` })
        : made(name, { ...draft.body, name });
    },
    remove(id) {
      stored.delete(id);
      drafts.delete(id);
      if (active === id) active = [...stored.keys()][0] ?? "";
      return Promise.resolve({ ok: true });
    },
    activate(id) {
      if (!stored.has(id)) return Promise.resolve({ ok: false, reason: `profile ${id} not found` });
      active = id;
      return Promise.resolve({ ok: true });
    },
  };
}
