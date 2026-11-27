import type { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  isPluginHostSelections,
  isPluginSlotSelections,
  type PluginSelector,
  type PluginSlotSelection,
} from "../../../../packages/protocol/src/plugin-customization-contract.ts";
import { hostSelectionsOf } from "../../../../packages/runtime/src/profiles/plugin-tool-selection.ts";
import type { PluginOrderEntry } from "../../../../packages/runtime/src/profiles/plugin-order.ts";
import { failure, type ControlResult } from "./control.ts";

export type { PluginOrderEntry };

export interface ResolvedOrder {
  readonly order: readonly PluginOrderEntry[];
  readonly conflicts: readonly string[];
}

export type DraftResult<T> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly reason: string };

/**
 * The plugin choices of the active profile: execution order and sidebar layout. Edits go into the
 * profile's draft; nothing applies until `save` publishes the whole draft.
 */
export interface PluginProfileSource {
  order(): Promise<DraftResult<ResolvedOrder>>;
  setOrder(order: readonly PluginOrderEntry[]): Promise<DraftResult<ResolvedOrder>>;
  layout(): Promise<DraftResult<{ readonly layout: readonly PluginSlotSelection[] }>>;
  setLayout(
    layout: readonly PluginSlotSelection[],
  ): Promise<DraftResult<{ readonly layout: readonly PluginSlotSelection[] }>>;
  /** The plugin tools the draft offers the model. */
  tools(): Promise<DraftResult<{ readonly tools: readonly PluginSelector[] }>>;
  setTools(
    tools: readonly PluginSelector[],
  ): Promise<DraftResult<{ readonly tools: readonly PluginSelector[] }>>;
  /** Whether the draft holds changes that are not saved. */
  dirty(): boolean;
  save(): Promise<ControlResult>;
}

const UNAVAILABLE = "this runtime does not expose profile plugin settings";

export function unavailablePluginProfile(): PluginProfileSource {
  const refuse = (): Promise<{ ok: false; reason: string }> =>
    Promise.resolve({ ok: false, reason: UNAVAILABLE });
  return {
    order: refuse,
    setOrder: refuse,
    layout: refuse,
    setLayout: refuse,
    tools: refuse,
    setTools: refuse,
    dirty: () => false,
    save: refuse,
  };
}

type Peer = ReturnType<typeof createRemoteProfilePeer>;

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The plugin choices of the runtime's active profile, edited through the profile draft. */
export function peerPluginProfile(
  peer: Peer,
  profile: () => string | undefined,
): PluginProfileSource {
  // One open per profile: the parallel reads of a first load must not each open (and supersede) it.
  const opened = new Map<string, Promise<unknown>>();
  const guard = async <T>(
    work: (profileId: string) => Promise<DraftResult<T>>,
  ): Promise<DraftResult<T>> => {
    const profileId = profile();
    if (profileId === undefined) return { ok: false, reason: "no profile is open" };
    try {
      let opening = opened.get(profileId);
      if (opening === undefined) {
        opening = peer.openDraft(profileId);
        opened.set(profileId, opening);
        opening.catch(() => opened.delete(profileId));
      }
      await opening;
      return await work(profileId);
    } catch (error) {
      return { ok: false, reason: reasonOf(error) };
    }
  };
  const read = (profileId: string): DraftResult<{ layout: readonly PluginSlotSelection[] }> => {
    const value: unknown = peer.resolveDraft(profileId).sections.appearance.values["hostLayout"];
    if (value === undefined) return { ok: true, layout: [] };
    return isPluginSlotSelections(value)
      ? { ok: true, layout: value }
      : { ok: false, reason: "the profile holds an invalid plugin layout" };
  };
  const readTools = (profileId: string): DraftResult<{ tools: readonly PluginSelector[] }> => {
    const stored: unknown =
      peer.resolveDraft(profileId).sections.pluginConfiguration.values["hostSelections"];
    return stored === undefined || isPluginHostSelections(stored)
      ? { ok: true, tools: hostSelectionsOf(stored).tools }
      : { ok: false, reason: "the profile holds invalid plugin tool selections" };
  };
  const order = async (profileId: string): Promise<DraftResult<ResolvedOrder>> => {
    const resolved = await peer.getPluginExecutionOrder?.(profileId);
    return resolved === undefined ? { ok: false, reason: UNAVAILABLE } : { ok: true, ...resolved };
  };
  return {
    order: () => guard(order),
    setOrder: (next) =>
      guard(async (profileId) => {
        await peer.setPluginExecutionOrder?.(profileId, next);
        return order(profileId);
      }),
    layout: () => guard((profileId) => Promise.resolve(read(profileId))),
    tools: () => guard((profileId) => Promise.resolve(readTools(profileId))),
    setTools: (next) =>
      guard(async (profileId) => {
        if (peer.setPluginTools === undefined) return { ok: false, reason: UNAVAILABLE };
        await peer.setPluginTools(profileId, next);
        return readTools(profileId);
      }),
    setLayout: (next) =>
      guard(async (profileId) => {
        await peer.setAppearanceSettings(profileId, { updates: { hostLayout: next } });
        return read(profileId);
      }),
    dirty() {
      const profileId = profile();
      return profileId !== undefined && peer.hasUnsavedChanges(profileId);
    },
    async save(): Promise<ControlResult> {
      const profileId = profile();
      if (profileId === undefined) return { ok: false, reason: "no profile is open" };
      try {
        const result = await peer.saveDraft(profileId);
        if (result.status === "saved") return { ok: true };
        return {
          ok: false,
          reason: result.status === "invalid" ? result.error : "the profile changed elsewhere",
        };
      } catch (error) {
        return failure(error);
      }
    },
  };
}

const key = (entry: PluginOrderEntry): string => `${entry.origin}/${entry.packageId}`;

/** Plugin choices held in this process, for the scripted fixture and tests. */
export function inMemoryPluginProfile(
  initial: {
    readonly order?: readonly PluginOrderEntry[];
    /** The packages that take part in the order; others requested are reported as conflicts. */
    readonly available?: readonly PluginOrderEntry[];
    readonly layout?: readonly PluginSlotSelection[];
    readonly tools?: readonly PluginSelector[];
  } = {},
): PluginProfileSource & { readonly saved: () => { order: readonly PluginOrderEntry[] } } {
  let order = [...(initial.order ?? [])];
  let savedOrder = order;
  let layout = [...(initial.layout ?? [])];
  let savedLayout = layout;
  let tools = [...(initial.tools ?? [])];
  let savedTools = tools;
  const resolve = (): ResolvedOrder => {
    const available = initial.available ?? [];
    const conflicts: string[] = [];
    const seen = new Set<string>();
    const kept: PluginOrderEntry[] = [];
    for (const entry of order) {
      if (seen.has(key(entry))) conflicts.push(`Duplicate order entry: ${key(entry)}`);
      else if (!available.some((item) => key(item) === key(entry))) {
        conflicts.push(`Unavailable plugin: ${key(entry)}`);
      } else kept.push(entry);
      seen.add(key(entry));
    }
    const rest = available
      .filter((item) => !seen.has(key(item)))
      .toSorted((a, b) => key(a).localeCompare(key(b)));
    return { order: [...kept, ...rest], conflicts };
  };
  return {
    order: () => Promise.resolve({ ok: true, ...resolve() }),
    setOrder(next) {
      order = [...next];
      return Promise.resolve({ ok: true, ...resolve() });
    },
    layout: () => Promise.resolve({ ok: true, layout }),
    setLayout(next) {
      layout = [...next];
      return Promise.resolve({ ok: true, layout });
    },
    tools: () => Promise.resolve({ ok: true, tools }),
    setTools(next) {
      tools = [...next];
      return Promise.resolve({ ok: true, tools });
    },
    dirty: () => order !== savedOrder || layout !== savedLayout || tools !== savedTools,
    save() {
      savedOrder = order;
      savedLayout = layout;
      savedTools = tools;
      return Promise.resolve({ ok: true });
    },
    saved: () => ({ order: savedOrder }),
  };
}
