import { useContext, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { useMetrics } from "../../../ui/metrics.ts";
import { buildKeymap } from "../../../actions/keymap.ts";
import { equal } from "../../../config/files.ts";
import { formatChord } from "../../../actions/chord-text.ts";
import type { SypiConfig } from "../../../config/schema.ts";
import { useStore } from "../../../state/store.ts";
import { createStore } from "../../../state/create-store.ts";
import { useEnvironment } from "../../../theme/context.tsx";
import { chordOf, pressed } from "./chords.ts";
import { ListRow } from "../../../ui/list.tsx";
import { Refocus } from "../../../ui/page-focus.ts";
import { px } from "../../../ui/space.ts";
import { testIdKey } from "../../../ui/test-id.ts";
import { PanelFrame } from "./frame.tsx";
import {
  catalogFor,
  layered,
  rebind,
  reset,
  swap,
  type Holder,
  type Keymap,
} from "./keymap-model.ts";
import type { Panel, PanelContext, PanelKey } from "./types.ts";

const KEYMAP = "actions.keymap";
/** Rows around the list besides the header: top bar, search, panel title, notice, hints, buttons, status line. */
const CHROME_ROWS = 15;

interface State {
  readonly cursor: number;
  readonly capturing: boolean;
  /** The chord that was refused and who holds it; the swap key takes it over. */
  readonly conflict: { readonly chord: string; readonly holder: Holder } | undefined;
  readonly notice: string | undefined;
}

const FRESH: State = { cursor: 0, capturing: false, conflict: undefined, notice: undefined };
const MOVES: Readonly<Record<string, number>> = { ArrowUp: -1, ArrowDown: 1 };

/**
 * The key binding editor: every action with its keys, rebinding by pressing the new chord. A chord
 * another action holds is refused, naming that action, unless the user swaps it explicitly.
 */
export function createKeymapPanel(ctx: PanelContext): Panel {
  const { page } = ctx;
  const state = createStore<State>(FRESH);
  const patch = (changes: Partial<State>): void => state.set((s) => ({ ...s, ...changes }));

  const specs = () => ctx.actions.list();
  const keymap = (): Keymap => (page.get(KEYMAP) ?? {}) as Keymap;
  const preset = () => ctx.config.get().keyPresets.preset;
  const rows = () =>
    catalogFor(specs(), keymap(), preset()).actions.toSorted((a, b) =>
      a.title.localeCompare(b.title),
    );
  const selected = () => rows()[Math.min(state.get().cursor, rows().length - 1)];

  /** Stage the keymap unless the compiled keymap refuses it. */
  const stage = (next: Keymap): void => {
    try {
      buildKeymap(ctx.config.get(), layered(preset(), next));
    } catch (error) {
      patch({ notice: error instanceof Error ? error.message : String(error) });
      return;
    }
    if (!equal(next, keymap())) page.set(KEYMAP, next);
    patch({ capturing: false, conflict: undefined, notice: undefined });
  };

  const attempt = (chord: string, editors: SypiConfig["editors"]): void => {
    const action = selected();
    if (action === undefined) return;
    const result = rebind(specs(), preset(), keymap(), action.id, chord);
    if ("keymap" in result) {
      stage(result.keymap);
      return;
    }
    const message = editors.conflict
      .replace("{keys}", formatChord(chord))
      .replace("{action}", result.holder.title);
    patch({
      conflict: { chord, holder: result.holder },
      notice: `${message}; ${editors.swapHint.replace("{swap}", formatChord(editors.keySwap))}`,
    });
  };

  function View(): ReactElement {
    const { config, theme } = useEnvironment();
    const refocus = useContext(Refocus);
    const editors = config.editors;
    const { rows: height } = useRenderContext().viewport;
    const { headerRows } = useMetrics();
    useStore(page.state, (s) => s);
    const current = useStore(state, (s) => s);
    const list = rows();
    const at = Math.min(current.cursor, list.length - 1);
    const fit = Math.max(3, height - CHROME_ROWS - headerRows);
    const first = Math.max(0, Math.min(at - Math.floor(fit / 2), list.length - fit));
    return (
      <PanelFrame title={editors.titleKeymap} hint={editors.hintKeymap}>
        {list.slice(first, first + fit).map((action, offset) => {
          const index = first + offset;
          const source =
            action.keySource === "user"
              ? editors.changed
              : action.keySource === "preset"
                ? editors.fromPreset
                : "";
          const lost = action.lostKeys.map(formatChord).join(" / ");
          const keys =
            current.capturing && index === at
              ? editors.capture
              : action.keys.length === 0
                ? editors.unbound
                : action.keys.map(formatChord).join(" / ");
          const text = `${action.title}  ${action.id}${source === "" ? "" : `  ${source}`}`;
          return (
            <ListRow
              key={action.id}
              plain="inset"
              tabStop={false}
              reveal={false}
              selected={index === at}
              testId={`panel-row-${testIdKey(text)}`}
              title={text}
              accessory={
                <span className={`shrink-0 ${theme.typography.footnote}`}>
                  {lost === "" ? keys : `${keys}  ${editors.lostKeys.replace("{keys}", lost)}`}
                </span>
              }
              onPress={() => {
                patch({ cursor: index, capturing: false, conflict: undefined });
                refocus();
              }}
            />
          );
        })}
        {current.notice !== undefined && (
          <span className={`${px(1)} text-warning`}>{current.notice}</span>
        )}
      </PanelFrame>
    );
  }

  return {
    id: "keymap",
    tab: "Keys",
    title: (config) => config.editors.titleKeymap,
    chord: (config) => config.editors.keyKeymap,
    enter: () => state.set(FRESH),
    capturing: () => state.get().capturing,
    key(event: PanelKey, config) {
      const s = state.get();
      const editors = config.editors;
      if (s.capturing) {
        if (s.conflict !== undefined && pressed(event, editors.keySwap)) {
          const action = selected();
          if (action !== undefined)
            stage(swap(specs(), preset(), keymap(), action.id, s.conflict.chord));
          return true;
        }
        if (event.key === "Escape" && event.modifiers.length === 0) {
          patch({ capturing: false, conflict: undefined, notice: undefined });
          return true;
        }
        const chord = chordOf(event);
        if (chord !== undefined) attempt(chord, editors);
        return true;
      }
      const move = event.modifiers.length === 0 ? MOVES[event.key] : undefined;
      if (move !== undefined) {
        const count = rows().length;
        patch({ cursor: (s.cursor + move + count) % count, notice: undefined });
        return true;
      }
      if (event.key === "Enter" && event.modifiers.length === 0) {
        patch({ capturing: true, conflict: undefined, notice: undefined });
        return true;
      }
      if (pressed(event, config.settingsUi.keyReset)) {
        const action = selected();
        if (action !== undefined) stage(reset(keymap(), action.id));
        return true;
      }
      return false;
    },
    View,
  };
}
