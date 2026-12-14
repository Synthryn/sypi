import type { ReactElement } from "react";
import { Header, Menu, MenuItem, MenuSection, Popover } from "sytui";
import { Icon, IconSlot } from "../../ui/icon.tsx";
import { Appear } from "../../ui/appear.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Rounded, useCappedRow } from "../../ui/rounded.tsx";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import { runItem } from "./run.ts";
import type { ContextMenus } from "./controller.ts";
import type { ResolvedItem } from "./registry.ts";

/** Hover and focus share the selection tint, a step on the menu's ground: the old darker hover read as a black bar. */
const ITEM =
  "flex flex-row items-center w-full px-2 text-ink data-[hovered]:bg-selected data-[focus-visible]:bg-selected";
const DANGER_ITEM =
  "flex flex-row items-center w-full px-2 text-danger data-[hovered]:bg-selected data-[focus-visible]:bg-selected";

const DESTRUCTIVE_LABEL = /^(?:delete|remove|stop)\b/iu;

/** True when a menu item is explicitly danger-toned or names a destructive action (Delete, Remove, Stop). */
export function isDangerMenuItem(item: Pick<ResolvedItem, "tone" | "label">): boolean {
  if (item.tone === "danger") return true;
  if (item.tone === "default") return false;
  return DESTRUCTIVE_LABEL.test(item.label.trim());
}

/** Items of one target and group, in drawing order. */
function sections(items: readonly ResolvedItem[]): readonly (readonly ResolvedItem[])[] {
  const out: ResolvedItem[][] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (last !== undefined && last[0]?.group === item.group) last.push(item);
    else out.push([item]);
  }
  return out;
}

/**
 * The menu popover: drawn at the cell the menu opened at, over whatever is there, closed by
 * Escape, a press outside or choosing an item. A failing item says why in the transcript.
 */
export function ContextMenuView({
  menus,
  client,
}: {
  readonly menus: ContextMenus;
  readonly client: ClientStore;
}): ReactElement | null {
  const open = useStore(menus.open, (state) => state);
  const { config, theme } = useEnvironment();
  const copy = useCopy();
  const metrics = useMetrics();
  // A touch window gets rows as tall as a tap target.
  const tall = metrics.touch ? "py-row-1" : "";
  const row = useCappedRow(`${ITEM} ${tall} rounded-control gap-2`, "px-2");
  const dangerRow = useCappedRow(`${DANGER_ITEM} ${tall} rounded-control gap-2`, "px-2");
  if (open === undefined) return null;
  const ui = config.contextMenu;
  const items = menus.registry.resolve(open.targets, { config, copy });
  const close = (): void => menus.open.set(undefined);
  const choose = (key: unknown): void => {
    const item = items.find((candidate) => candidate.key === key);
    close();
    if (item === undefined) return;
    void runItem(client, config, item);
  };
  const rect = open.trigger.getRect();
  // The icon column exists only if an item has an icon.
  const icons = items.some((item) => item.icon !== undefined);
  return (
    <Popover
      isOpen
      onOpenChange={(next) => {
        if (!next) close();
      }}
      triggerRef={{ current: open.trigger }}
      placement="bottom start"
      crossOffset={rect === null ? 0 : open.column - rect.column}
      offset={rect === null ? 0 : open.row + 1 - (rect.row + rect.height)}
      className="flex flex-col rounded-card"
      style={{ width: `${ui.width}ch`, maxWidth: "100%" }}
      aria-label={ui.ariaLabel}
    >
      <Rounded
        fill="bg-overlay"
        radius="rounded-card"
        outline="border-hair"
        pad="px-1"
        cellPad=""
        frame="w-full"
        className="flex flex-col"
      >
        <Appear size="micro" rise={1}>
          <Menu
            aria-label={ui.ariaLabel}
            onAction={choose}
            className="flex flex-col w-full"
            renderEmptyState={() => <span className="px-3 text-subtle">{ui.empty}</span>}
          >
            {sections(items).map((group, at) => (
              <MenuSection
                key={group[0]?.group ?? at}
                aria-label={group[0]?.heading ?? group[0]?.group ?? ""}
                className={`flex flex-col w-full ${at === 0 ? "" : "pt-1"}`}
              >
                {group[0]?.heading === undefined ? null : (
                  <Header className={`px-2 truncate ${theme.typography.footnote}`}>
                    {group[0].heading}
                  </Header>
                )}
                {group.map((item) => {
                  const danger = isDangerMenuItem(item);
                  const styled = danger ? dangerRow : row;
                  return (
                    <MenuItem
                      key={item.key}
                      id={item.key}
                      data-testid={`context-menu-item-${item.key}`}
                      {...(danger ? { "data-tone": "danger" } : {})}
                      textValue={item.label}
                      className={styled.className}
                    >
                      {(state) =>
                        styled.children(
                          state,
                          <>
                            {icons && (
                              <IconSlot>
                                {item.icon === undefined ? null : (
                                  <Icon
                                    name={item.icon}
                                    {...(danger ? { className: "text-danger" } : {})}
                                  />
                                )}
                              </IconSlot>
                            )}
                            <span className={`truncate ${danger ? "text-danger" : ""}`}>
                              {item.label}
                            </span>
                          </>,
                          "flex flex-row items-center gap-2 min-w-0",
                        )
                      }
                    </MenuItem>
                  );
                })}
              </MenuSection>
            ))}
          </Menu>
        </Appear>
      </Rounded>
    </Popover>
  );
}
