import type { ReactElement } from "react";
import { Menu, MenuItem, MenuTrigger, Popover } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { IconButton } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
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
}: {
  readonly items: readonly MoreItem[];
  readonly approvals: Approvals;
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
        size="compact"
        testId="approval-more"
        label={settings.moreLabel}
        onPress={() => undefined}
      />
      <Popover
        placement="top end"
        className={() => "flex flex-col rounded-card"}
        style={{ maxWidth: "100%" }}
      >
        <div className="flex flex-col bg-raised rounded-card px-1 w-full">
          <Menu
            aria-label={settings.moreLabel}
            className={() => "flex flex-col"}
            onAction={(key) => more.find((item) => item.id === key)?.run()}
          >
            {more.map((item) => (
              <MenuItem
                key={item.id}
                id={item.id}
                data-testid={`approval-more-${item.testKey ?? item.id}`}
                textValue={item.text}
                className={() =>
                  `flex flex-col px-2 rounded-row text-ink data-[hovered]:bg-surface data-[focus-visible]:bg-selected ${touch ? `justify-center min-h-[${buttonRows}rem]` : ""}`
                }
              >
                <span>{item.text}</span>
                {item.note === undefined ? null : (
                  <span className={theme.typography.footnote}>{item.note}</span>
                )}
              </MenuItem>
            ))}
          </Menu>
        </div>
      </Popover>
    </MenuTrigger>
  );
}
