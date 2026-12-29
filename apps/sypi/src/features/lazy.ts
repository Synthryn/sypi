import type { ActionMeta } from "../actions/registry.ts";
import type { Feature, FeatureContext } from "./feature.ts";

/** An action entry without its handler; the title may be left to the action's declared default. */
export type LazyAction = Omit<ActionMeta, "title"> & { readonly title?: string };

export interface LazyParts {
  readonly id: string;
  /** What the feature's actions look like before it exists: palette, slash and key entries. */
  readonly actions: readonly LazyAction[] | ((context: FeatureContext) => readonly LazyAction[]);
  /**
   * Builds the real feature; called once, the first time it is needed. A promise when the body is
   * imported only then: actions run meanwhile wait for it.
   */
  readonly build: () => Feature | Promise<Feature>;
  /**
   * What must work before the feature is first used (a tip on the welcome card, an automatic
   * open): `install` brings the real feature in when that part needs it.
   */
  readonly early?: (context: FeatureContext, install: () => void | Promise<void>) => () => void;
}

/**
 * A feature that installs the first time one of its actions runs, then runs that action again on
 * the real thing. Until then only the action entries exist, so a rarely used feature costs the
 * start nothing: no stores built, no files read, no subscriptions held.
 */
export function lazyFeature(parts: LazyParts): Feature {
  return {
    id: parts.id,
    install(context) {
      const { actions } = context;
      let real: (() => void) | undefined;
      let closed = false;
      const stubs: (() => void)[] = [];
      const undoStubs = (): void => {
        for (const undo of stubs.splice(0).toReversed()) undo();
      };
      let loading: Promise<void> | undefined;
      const put = (feature: Feature): void => {
        if (closed) return;
        undoStubs();
        real = feature.install(context);
      };
      const install = (): void | Promise<void> => {
        if (real !== undefined || closed) return;
        if (loading !== undefined) return loading;
        const built = parts.build();
        if (!(built instanceof Promise)) return put(built);
        loading = built.then(put).finally(() => (loading = undefined));
        return loading;
      };
      const metas = typeof parts.actions === "function" ? parts.actions(context) : parts.actions;
      for (const meta of metas) {
        stubs.push(
          actions.provide({
            ...meta,
            run(argument) {
              // A stand-in for an action a package turned out not to add runs nothing.
              const again = () =>
                closed || actions.get(meta.id) === undefined
                  ? undefined
                  : actions.run(meta.id, argument);
              const wait = install();
              return wait === undefined ? again() : wait.then(again);
            },
          }),
        );
      }
      const early = parts.early?.(context, install);
      return () => {
        closed = true;
        if (real !== undefined) real();
        else undoStubs();
        early?.();
      };
    },
  };
}
