import { createElement } from "react";
import type { ColorScheme } from "../../theme/tokens.ts";
import type { ThemeCatalog } from "../../theme/registry.ts";
import { TERMINAL_THEME_ID, terminalTheme } from "../../theme/terminal.ts";
import { diagnostics } from "../../diagnostics.ts";
import { pollShared } from "../../state/frame.ts";
import type { Feature } from "../feature.ts";
import { systemScheme, type SchemeSource } from "./detect.ts";
import { TerminalSchemeBridge, type AskColors } from "./terminal-bridge.tsx";

/** Each look starts a system program, so it is rarer than the looks at files. */
const POLL_MS = 5000;

/**
 * Theme follows light/dark: while `theme.auto` is on, the dark or light theme is shown for the
 * appearance in force: the terminal's own answer, or the system's where it gives none. The chosen `theme.id` stays as it is; turning the setting off returns to it.
 * While the Terminal theme shows, it takes the terminal's own colours, asked again when the terminal turns light or dark.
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
    install: ({ app, config, slots }) => {
      let scheme: ColorScheme | undefined;
      let answered = false;
      let following = false;
      let stopPoll: (() => void) | undefined;
      let stopped = false;
      const show = (id: string): void =>
        app.set((state) => (state.themeId === id ? state : { ...state, themeId: id }));
      const apply = (): void => {
        const { auto, dark, light } = config.get().scheme;
        if (!auto) {
          if (following) show(config.get().theme.id);
          following = false;
          stopPoll?.();
          stopPoll = undefined;
          return;
        }
        following = true;
        if (polls && !answered && stopPoll === undefined)
          stopPoll = pollShared(() => void read(), deps.pollMs ?? POLL_MS);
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
        if (stopped || answered || next === undefined || next === scheme) return;
        scheme = next;
        apply();
      };
      let ask: AskColors | undefined;
      let asked = 0;
      const readColors = async (): Promise<void> => {
        if (ask === undefined || app.get().themeId !== TERMINAL_THEME_ID) return;
        const turn = ++asked;
        const colors = await ask().catch(() => null);
        if (stopped || turn !== asked) return;
        // No answer keeps what an earlier one gave.
        if (colors !== null) deps.catalog.replaceBuiltin?.(terminalTheme(colors));
      };
      const onAsk = (next: AskColors | undefined): void => {
        if (stopped || next === ask) return;
        ask = next;
        void readColors();
      };
      let shown = app.get().themeId;
      const stopApp = app.subscribe(() => {
        const next = app.get().themeId;
        if (next === shown) return;
        shown = next;
        void readColors();
      });
      const onScheme = (next: ColorScheme | undefined): void => {
        if (stopped || next === undefined) return;
        answered = true;
        stopPoll?.();
        stopPoll = undefined;
        if (next === scheme) return;
        scheme = next;
        apply();
        void readColors();
      };
      const bridge = slots.register({
        slot: "stop",
        owner: "theme-scheme",
        op: { kind: "add", placement: "before" },
        render: () => createElement(TerminalSchemeBridge, { onScheme, onAsk }),
      });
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
        if (bridge.ok) bridge.registration.dispose();
        stopApp();
        stopConfig();
        stopPoll?.();
      };
    },
  };
}
