import type { ColorScheme } from "../../theme/tokens.ts";
import type { ThemeCatalog } from "../../theme/registry.ts";
import { diagnostics } from "../../diagnostics.ts";
import type { Feature } from "../feature.ts";
import { systemScheme, type SchemeSource } from "./detect.ts";

/** Seconds between reads of the system appearance. */
const POLL_MS = 5000;

/**
 * Theme follows light/dark: while `theme.auto` is on, the dark or light theme is shown for the
 * appearance in force. The chosen `theme.id` stays as it is; turning the setting off returns to it.
 */
export function themeSchemeFeature(deps: {
  readonly catalog: ThemeCatalog;
  readonly source?: SchemeSource;
  readonly polls?: boolean;
  readonly pollMs?: number;
}): Feature {
  const system = deps.source === undefined ? systemScheme() : undefined;
  const source = deps.source ?? system?.source ?? (() => Promise.resolve(undefined));
  const polls = deps.polls ?? system?.polls ?? false;
  return {
    id: "theme-scheme",
    install: ({ app, config }) => {
      let scheme: ColorScheme | undefined;
      let following = false;
      let timer: ReturnType<typeof setInterval> | undefined;
      let stopped = false;
      const show = (id: string): void =>
        app.set((state) => (state.themeId === id ? state : { ...state, themeId: id }));
      const apply = (): void => {
        const { auto, dark, light } = config.get().scheme;
        if (!auto) {
          if (following) show(config.get().theme.id);
          following = false;
          clearInterval(timer);
          timer = undefined;
          return;
        }
        following = true;
        if (polls && timer === undefined) {
          timer = setInterval(() => void read(), deps.pollMs ?? POLL_MS);
          timer.unref();
        }
        if (scheme === undefined) return;
        const id = scheme === "dark" ? dark : light;
        if (deps.catalog.get(id) === undefined) {
          diagnostics.report(`theme.${scheme} names an unknown theme "${id}"`);
          return;
        }
        show(id);
      };
      const read = async (): Promise<void> => {
        const next = await source();
        if (stopped || next === undefined || next === scheme) return;
        scheme = next;
        apply();
      };
      let seen = JSON.stringify(config.get().scheme);
      const stopConfig = config.subscribe(() => {
        const key = JSON.stringify(config.get().scheme);
        if (key === seen) return;
        seen = key;
        if (config.get().scheme.auto && scheme === undefined) void read();
        apply();
      });
      apply();
      if (config.get().scheme.auto) void read();
      return () => {
        stopped = true;
        stopConfig();
        clearInterval(timer);
      };
    },
  };
}
