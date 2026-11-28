import { useState, type ReactElement } from "react";
import type { MessageActionsConfig } from "../../config/domains/message-actions.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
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
 * The row of small buttons under a message. It is the context menu's own items, so each one does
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
  // A pin changes the next label; the pins are not in a store the bar listens to.
  const [, refresh] = useState(0);
  const ui = config.messageActions;
  if (!ui.enabled) return null;
  const row = `flex flex-row ${(ui.align === "message" ? role === "user" : ui.align === "end") ? "justify-end" : "justify-start"}`;
  const items = visible
    ? barItems(
        contextMenus.registry.resolve([{ kind: "message", payload: { ids } }], { config, copy }),
        ui.items,
      )
    : [];
  if (items.length === 0) {
    return ui.reserveRow ? (
      <div className={row}>
        <span className={theme.typography.chrome}> </span>
      </div>
    ) : null;
  }
  return (
    <div className={`${row} ${theme.spacing[config.density].gap}`} aria-label={ui.ariaLabel}>
      {items.map((item) => (
        <button
          key={item.key}
          className={`px-1 ${theme.typography.chrome} text-subtle ${theme.radius.control} data-[hovered]:bg-muted data-[hovered]:text-ink data-[focus-visible]:bg-selected`}
          onClick={() => void runItem(client, config, item).then(() => refresh((n) => n + 1))}
        >
          {shortLabel(item, ui, config.contextMenu.messageUnpin)}
        </button>
      ))}
    </div>
  );
}
