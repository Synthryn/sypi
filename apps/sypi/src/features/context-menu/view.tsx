import type { ReactElement } from "react";
import { Header, Menu, MenuItem, MenuSection, Popover } from "sytui";
import type { ClientStore } from "../../state/client-store.ts";
import { postNotice } from "../../state/notice.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import { fill } from "../session-commands/model.ts";
import type { ContextMenus } from "./controller.ts";
import type { ResolvedItem } from "./registry.ts";

const ITEM =
  "flex flex-row items-center w-full px-2 rounded-md text-foreground data-[hovered]:bg-muted data-[focus-visible]:bg-selected";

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
  if (open === undefined) return null;
  const ui = config.contextMenu;
  const items = menus.registry.resolve(open.targets, { config, copy });
  const close = (): void => menus.open.set(undefined);
  const choose = (key: unknown): void => {
    const item = items.find((candidate) => candidate.key === key);
    close();
    if (item === undefined) return;
    const fail = (reason: unknown): void =>
      postNotice(
        client,
        fill(ui.failed, {
          item: item.label,
          reason: reason instanceof Error ? reason.message : String(reason),
        }),
      );
    try {
      void Promise.resolve(item.run()).catch(fail);
    } catch (error) {
      fail(error);
    }
  };
  const rect = open.trigger.getRect();
  const { gap } = theme.spacing[config.density];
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
      style={{ width: `${ui.width}ch`, maxWidth: "100%" }}
      aria-label={ui.ariaLabel}
    >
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
              <Header className="px-2 text-subtle truncate">{group[0].heading}</Header>
            )}
            {group.map((item) => (
              <MenuItem
                key={item.key}
                id={item.key}
                textValue={item.label}
                className={`${ITEM} ${gap}`}
              >
                <span className="truncate">{item.label}</span>
              </MenuItem>
            ))}
          </MenuSection>
        ))}
      </Menu>
    </Popover>
  );
}
