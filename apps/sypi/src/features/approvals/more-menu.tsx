import type { ReactElement } from "react";
import { Menu, MenuItem, MenuTrigger, Popover } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { IconButton } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Rounded } from "../../ui/rounded.tsx";
import type { Approvals } from "./model.ts";

export interface MoreItem {
  readonly id: string;
  readonly text: string;
  readonly note?: string;
  /** Stands for `id` in the test id when that is volatile (a pattern's id differs per home). */
  readonly testKey?: string;
  readonly run: () => void;
}

/** The card's "more" button and the menu of the answers that do not fit beside it. */
export function MoreMenu({
  items: more,
  approvals,
  size: tight,
}: {
  readonly items: readonly MoreItem[];
  readonly approvals: Approvals;
  readonly size: "compact";
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const { touch, buttonRows } = useMetrics();
  const settings = config.approvals;
  return more.length === 0 ? null : (
    <MenuTrigger
      onOpenChange={(open) => {
        if (open) approvals.menuOpen.current = true;
        else setTimeout(() => void (approvals.menuOpen.current = false), 0);
      }}
    >
      <IconButton
        icon="more"
        variant="secondary"
        size={tight}
        testId="approval-more"
        label={settings.moreLabel}
        onPress={() => undefined}
      />
      <Popover
        placement="top end"
        className="flex flex-col rounded-card"
        style={{ maxWidth: "100%" }}
      >
        <Rounded
          fill="bg-raised"
          radius="rounded-card"
          pad="px-1"
          cellPad=""
          frame="w-full"
          className="flex flex-col"
        >
          <Menu
            aria-label={settings.moreLabel}
            className="flex flex-col"
            onAction={(key) => more.find((item) => item.id === key)?.run()}
          >
            {more.map((item) => (
              <MenuItem
                key={item.id}
                id={item.id}
                data-testid={`approval-more-${item.testKey ?? item.id}`}
                textValue={item.text}
                className={`flex flex-col px-2 rounded-row text-ink data-[hovered]:bg-surface data-[focus-visible]:bg-selected ${touch ? `justify-center min-h-[${buttonRows}rem]` : ""}`}
              >
                <span>{item.text}</span>
                {item.note === undefined ? null : (
                  <span className={theme.typography.footnote}>{item.note}</span>
                )}
              </MenuItem>
            ))}
          </Menu>
        </Rounded>
      </Popover>
    </MenuTrigger>
  );
}
