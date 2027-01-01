import { attempts } from "../state/attempts.ts";

export type ActionOwner = "core" | `plugin:${string}`;

export type ActionResult =
  | { readonly ok: true; readonly message?: string }
  | {
      readonly ok: false;
      readonly reason: string;
      /** An action that resolves the refusal; the composer keeps the message and offers it. */
      readonly fix?: string;
      /** The action has already said why in the conversation: the composer does not say it again. */
      readonly noted?: boolean;
    };

export interface ActionContext {
  readonly activeSessionId?: string | undefined;
  readonly overlayOpen?: boolean;
  readonly running?: boolean;
  readonly approvalPending?: boolean;
  /** The window has lost its runtime. */
  readonly disconnected?: boolean;
}

export interface ActionSpec extends ActionMeta {
  readonly run: (
    argument?: string,
    context?: ActionContext,
  ) => ActionResult | void | Promise<ActionResult | void>;
}

export interface ActionMeta {
  readonly id: string;
  readonly title: string;
  /** A line under the palette label saying more; plugin commands put their description here. */
  readonly subtitle?: string;
  readonly icon?: string;
  /** Default chords, e.g. `ctrl+n`; the user's keymap replaces them. */
  readonly keys?: readonly string[];
  /** The setting `keys` comes from, when one does. */
  readonly keySetting?: string;
  /** That setting was changed, so the chord is the person's own choice. */
  readonly keyChosen?: boolean;
  /** Slash names without the slash; canonical first, aliases after. */
  readonly slash?: readonly string[];
  /** What the command's argument looks like (`<file> [note]`); drawn dimmed after `/name ` while the argument is empty. */
  readonly argumentHint?: string;
  /** Availability; when false the action is listed but refuses to run, saying `whyNot`. */
  readonly when?: (context: ActionContext) => boolean;
  readonly whyNot?: string;
  /**
   * Whether the action means anything now. The palette shows one that does not as disabled, saying
   * `notApplicable`; keys and slash commands are not held back by it (unlike `when`).
   */
  readonly applies?: (context: ActionContext) => boolean;
  readonly notApplicable?: string;
  /**
   * Set when the chords only make sense inside one region (composer, transcript...): the global
   * keymap leaves them out and that region binds them. Conflicts still count across scopes.
   */
  readonly keyScope?: string;
  readonly owner?: ActionOwner;
  /** Listed in the palette (a pointer route). Default true. */
  readonly palette?: boolean;
  /** Off in completion and palette until the user sets `commands.<id>.hidden=false`. */
  readonly hidden?: boolean;
}

export interface ActionRegistry {
  /** Add an action; the returned function removes it. Duplicate ids throw. */
  register(action: ActionSpec): () => void;
  /**
   * Give an action its handler: a declared action keeps its title, keys and slash names and gains
   * `action.run`; an unknown one is registered whole, so it needs a title. The returned function
   * undoes exactly that.
   */
  provide(action: ProvidedAction): () => void;
  /**
   * Declares that more actions are on their way (a plugin list still being read); `settled`
   * resolves once every held source is done, whether it worked or not.
   */
  hold(source: Promise<unknown>): void;
  settled(): Promise<void>;
  loading(): boolean;
  unregisterOwner(owner: ActionOwner): number;
  /** Give each listed action the chords of a changed key setting; ids that are not registered are skipped. */
  rekey(keys: ReadonlyMap<string, readonly string[]>): void;
  get(id: string): ActionSpec | undefined;
  /** The name to show for `action`: the user's `commands.<id>.title`, else its own. */
  title(action: ActionMeta): string;
  list(): readonly ActionSpec[];
  /** The reason `action` does not apply now (see `ActionMeta.applies`); undefined when it does. */
  inapplicable(action: ActionMeta): string | undefined;
  /** Run by id; throws for an unknown id, resolves to a refusal when `when` says no. */
  run(id: string, argument?: string): ActionResult | Promise<ActionResult>;
}

/** What `provide` takes: the title only matters for an action nothing declared. */
type ProvidedAction = Omit<ActionSpec, "title"> & { readonly title?: string };

const OK: ActionResult = { ok: true };

function normalize(result: ActionResult | void): ActionResult {
  return result ?? OK;
}

const TOAST_SHOW = "toast.show";

export function createActionRegistry(
  getContext: () => ActionContext = () => ({}),
  /** The user's title for an id (`commands.<id>.title`), read when a name is shown. */
  titleOf: (id: string) => string | undefined = () => undefined,
  /** Why the current presentation cannot run an id. */
  refusal: (id: string) => string | undefined = () => undefined,
): ActionRegistry {
  const actions = new Map<string, ActionSpec>();
  const title = (action: ActionMeta): string => titleOf(action.id) ?? action.title;
  let pending: Promise<unknown>[] = [];
  let unfinished = 0;
  return {
    hold(source) {
      pending.push(source);
      unfinished += 1;
      void source.then(
        () => void (unfinished -= 1),
        () => void (unfinished -= 1),
      );
    },
    loading: () => unfinished > 0,
    async settled() {
      while (pending.length > 0) {
        const waiting = pending;
        pending = [];
        await Promise.allSettled(waiting);
      }
    },
    register(action) {
      if (actions.has(action.id)) throw new Error(`action already registered: ${action.id}`);
      actions.set(action.id, action);
      return () => void (actions.get(action.id) === action && actions.delete(action.id));
    },
    provide(action) {
      const declared = actions.get(action.id);
      if (declared === undefined) {
        const { title: own } = action;
        if (own === undefined) throw new Error(`action not declared: ${action.id}`);
        const whole: ActionSpec = { ...action, title: own };
        actions.set(action.id, whole);
        return () => void (actions.get(action.id) === whole && actions.delete(action.id));
      }
      const provided: ActionSpec = { ...declared, run: action.run };
      actions.set(action.id, provided);
      return () => void (actions.get(action.id) === provided && actions.set(action.id, declared));
    },
    unregisterOwner(owner) {
      let removed = 0;
      for (const [id, action] of actions) {
        if ((action.owner ?? "core") === owner) {
          actions.delete(id);
          removed += 1;
        }
      }
      return removed;
    },
    rekey(keys) {
      for (const [id, chords] of keys) {
        const action = actions.get(id);
        if (action !== undefined && action.keys?.join() !== chords.join())
          actions.set(id, { ...action, keys: chords });
      }
    },
    get: (id) => actions.get(id),
    title,
    list: () => [...actions.values()],
    inapplicable: (action) =>
      action.applies === undefined || action.applies(getContext())
        ? undefined
        : (action.notApplicable ?? `${title(action)} does not apply now`),
    run(id, argument) {
      const action = actions.get(id);
      if (action === undefined) throw new Error(`unknown action: ${id}`);
      const context = getContext();
      const refused = refusal(id);
      if (refused !== undefined) {
        void actions
          .get(TOAST_SHOW)
          ?.run(JSON.stringify({ text: refused, tone: "warning" }), context);
        return { ok: false, reason: refused };
      }
      if (action.when !== undefined && !action.when(context)) {
        return { ok: false, reason: action.whyNot ?? `${title(action)} is not available now` };
      }
      const failed = (cause: unknown): ActionResult => {
        const reason = `${title(action)} failed: ${cause instanceof Error ? cause.message : String(cause)}`;
        // Keys and buttons drop the result, so the failure is also shown.
        if (id !== TOAST_SHOW)
          void actions
            .get(TOAST_SHOW)
            ?.run(JSON.stringify({ text: reason, tone: "danger" }), context);
        return { ok: false, reason };
      };
      attempts.set((count) => count + 1);
      try {
        const result = action.run(argument, context);
        return result instanceof Promise ? result.then(normalize, failed) : normalize(result);
      } catch (cause: unknown) {
        return failed(cause);
      }
    },
  };
}
