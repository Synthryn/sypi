import type { ActionMeta } from "../actions/registry.ts";
import type { Feature, FeatureContext } from "./feature.ts";

export interface LazyParts {
  readonly id: string;
  /** What the feature's actions look like before it exists: palette, slash and key entries. */
  readonly actions: readonly ActionMeta[] | ((context: FeatureContext) => readonly ActionMeta[]);
  /** Builds the real feature; called once, the first time it is needed. */
  readonly build: () => Feature;
  /**
   * What must work before the feature is first used (a tip on the welcome card, an automatic
   * open): `install` brings the real feature in when that part needs it.
   */
  readonly early?: (context: FeatureContext, install: () => void) => () => void;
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
      const install = (): void => {
        if (real !== undefined || closed) return;
        undoStubs();
        real = parts.build().install(context);
      };
      const metas = typeof parts.actions === "function" ? parts.actions(context) : parts.actions;
      for (const meta of metas) {
        stubs.push(
          actions.provide({
            ...meta,
            run(argument) {
              install();
              return closed ? undefined : actions.run(meta.id, argument);
            },
          }),
        );
      }
      const early = parts.early?.(context, install);
      return () => {
        closed = true;
        early?.();
        if (real !== undefined) real();
        else undoStubs();
      };
    },
  };
}
