import { useEffect, useRef, type ReactElement } from "react";
import { Menu, MenuItem, MenuTrigger } from "@synthryn/sytui";
import type { SypiConfig } from "../../config/schema.ts";
import type { ApprovalDetail } from "../../state/entities.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { IconButton } from "../../ui/button.tsx";
import { MENU_ITEM, MenuPopover } from "../../ui/menu.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { escapeTaken } from "../../ui/modals-open.ts";
import type { Approvals } from "./model.ts";

export interface MoreItem {
  readonly id: string;
  readonly text: string;
  readonly note?: string;
  /** Stands for `id` in the test id when that is volatile (a pattern's id differs per home). */
  readonly testKey?: string;
  readonly run: () => void;
}

/** The answers that allow more than this request: its command with other arguments, or its program. */
const patternItems = (
  detail: ApprovalDetail | undefined,
  settings: SypiConfig["approvals"],
  approvals: Approvals,
  approvalId: string,
): MoreItem[] =>
  (detail?.patterns ?? [])
    .filter((pattern) => pattern.mode !== "exact")
    .map((pattern) => ({
      id: `pattern:${pattern.id}`,
      testKey: `pattern-${pattern.mode}`,
      text: pattern.mode === "positions" ? settings.alwaysPositions : settings.alwaysProgram,
      note: `${settings.scopeLabel}: ${pattern.scope} ${pattern.risk}`,
      run: () => void approvals.decide(approvalId, "always", pattern.id),
    }));

/** What the menu offers besides the answers that do not fit on the card. */
export const otherItems = (
  detail: ApprovalDetail | undefined,
  settings: SypiConfig["approvals"],
  approvals: Approvals,
  approvalId: string,
  reviewable: boolean,
  reviewing: boolean,
): MoreItem[] => [
  ...(reviewable
    ? [
        {
          id: "by-change",
          text: settings.reviewByChange,
          run: () => approvals.whole.set(undefined),
        },
      ]
    : []),
  ...(detail?.tool === "command"
    ? [{ id: "deny-note", text: settings.denyNote, run: () => approvals.startNote(approvalId) }]
    : []),
  ...(reviewing ? [] : patternItems(detail, settings, approvals, approvalId)),
];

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
  const chosen = useRef(false);
  const none = more.length === 0;
  // The request can end while its menu is open, which then goes without being closed.
  useEffect(() => () => void (approvals.menuOpen.current = false), [approvals, none]);
  return none ? null : (
    <MenuTrigger
      onOpenChange={(open) => {
        if (open) {
          approvals.menuOpen.current = true;
          chosen.current = false;
        } else {
          // Closed without a choice: by Escape, which may still be held down.
          if (!chosen.current) escapeTaken();
          setTimeout(() => void (approvals.menuOpen.current = false), 0);
        }
      }}
    >
      <IconButton
        icon="more"
        variant="secondary"
        testId="approval-more"
        label={settings.moreLabel}
        onPress={() => undefined}
      />
      <MenuPopover placement="top end" style={{ maxWidth: "100%" }}>
        <Menu
          aria-label={settings.moreLabel}
          className={() => "flex flex-col"}
          onAction={(key) => {
            chosen.current = true;
            more.find((item) => item.id === key)?.run();
          }}
        >
          {more.map((item) => (
            <MenuItem
              key={item.id}
              id={item.id}
              data-testid={`approval-more-${item.testKey ?? item.id}`}
              textValue={item.text}
              className={() =>
                `${MENU_ITEM} flex-col text-ink ${touch ? `justify-center min-h-[${buttonRows}rem]` : ""}`
              }
            >
              <span>{item.text}</span>
              {item.note === undefined ? null : (
                <span className={theme.typography.footnote}>{item.note}</span>
              )}
            </MenuItem>
          ))}
        </Menu>
      </MenuPopover>
    </MenuTrigger>
  );
}
