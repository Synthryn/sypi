import { useState, type ReactElement } from "react";
import type { MessageActionsConfig } from "../../config/domains/message-actions.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { IconButton } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { contextMenus } from "../context-menu/controller.ts";
import type { ResolvedItem } from "../context-menu/registry.ts";
import { runItem } from "../context-menu/run.ts";
import { useCopy } from "../tool-cards/copy.ts";

/** What the transcript hands the `message.actions` slot. */
export interface BarProps {
  /** The messages of the bubble, leader first. */
  readonly ids: readonly string[];
  /** Whether hover, focus or the `show` setting asks for the bar now. */
  readonly visible: boolean;
  /** Whose message it is: with `align` "message" the bar sits on that side. */
  readonly role: "user" | "assistant";
}

/** The menu items a bar offers, in the order of the `items` setting; ids nobody registered are skipped. */
export function barItems(all: readonly ResolvedItem[], items: string): readonly ResolvedItem[] {
  return items
    .split(",")
    .map((id) => id.trim())
    .flatMap((id) => all.find((item) => item.id === id) ?? []);
}

/** The short text of an item: the bar's own word for the built-in ones, the menu's label otherwise. */
function shortLabel(item: ResolvedItem, ui: MessageActionsConfig, unpin: string): string {
  const own: Readonly<Record<string, string>> = {
    "message.copyText": ui.copyText,
    "message.copyMarkdown": ui.copyMarkdown,
    "message.retry": ui.retry,
    "message.fork": ui.fork,
    "message.quote": ui.quote,
    "message.edit": ui.edit,
    "message.pin": item.label === unpin ? ui.unpin : ui.pin,
  };
  return own[item.id] ?? item.label;
}

/**
 * The row of small icon buttons under a message (each is named by its tooltip and accessible label). It is the context menu's own items, so each one does
 * exactly what the menu item does, and a package's item can be added by id.
 */
export function ActionBar({
  client,
  ids,
  visible,
  role,
}: BarProps & { readonly client: ClientStore }): ReactElement | null {
  const { config, theme } = useEnvironment();
  const copy = useCopy();
  const { touch } = useMetrics();
  // A pin changes the next label; the pins are not in a store the bar listens to.
  const [, refresh] = useState(0);
  const ui = config.messageActions;
  if (!ui.enabled) return null;
  const row = `flex flex-row flex-wrap ${(ui.align === "message" ? role === "user" : ui.align === "end") ? "justify-end" : "justify-start"}`;
  const items = visible
    ? barItems(
        contextMenus.registry.resolve([{ kind: "message", payload: { ids } }], { config, copy }),
        ui.items,
      )
    : [];
  if (items.length === 0) {
    // A touch bar is three rows tall: it opens on a tap, so nothing is kept free for it.
    return ui.reserveRow && !touch ? (
      <div className={row}>
        <span className={theme.typography.chrome}> </span>
      </div>
    ) : null;
  }
  return (
    <div className={`${row} ${theme.spacing[config.density].gap}`} aria-label={ui.ariaLabel}>
      {items.map((item) => (
        <IconButton
          key={item.key}
          testId={`message-action-${item.id}`}
          icon={item.icon ?? "more"}
          label={shortLabel(item, ui, config.contextMenu.messageUnpin)}
          variant="quiet"
          size="compact"
          onPress={() => void runItem(client, config, item).then(() => refresh((n) => n + 1))}
        />
      ))}
    </div>
  );
}
