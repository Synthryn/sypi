import type { ReactElement, ReactNode } from "react";
import { Button, Menu, MenuItem, MenuTrigger, Popover } from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import { Appear } from "./appear.tsx";
import { testIdKey } from "./test-id.ts";

export interface Choice {
  readonly id: string;
  readonly label: string;
}

/**
 * A select box that opens a menu of its options under it, as the design's dropdown does: the box
 * (`children`) is the trigger, the current option is marked, and arrows, Enter, a tap or Escape
 * choose or close.
 */
export function ChoiceMenu({
  label,
  value,
  options,
  onChange,
  children,
  width,
  testId,
  open,
  onOpenChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly Choice[];
  readonly onChange: (id: string) => void;
  /** The box; pressing it opens the menu. */
  readonly children: ReactNode;
  /** Width of the menu, as a CSS length; defaults to the widest option. */
  readonly width?: string;
  readonly testId?: string;
  /** Controls whether the menu is open, for a page whose own keys open it. */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}): ReactElement {
  const { theme } = useEnvironment();
  const widest = Math.max(...options.map((option) => option.label.length));
  return (
    <MenuTrigger
      {...(open === undefined ? {} : { isOpen: open })}
      {...(onOpenChange === undefined ? {} : { onOpenChange })}
    >
      <Button className={() => "flex flex-col shrink-0"} aria-label={label} data-testid={testId}>
        {children}
      </Button>
      <Popover
        placement="bottom end"
        offset={0}
        className={() => "flex flex-col rounded-card"}
        style={{ width: width ?? `${widest + 8}ch`, maxWidth: "100%" }}
      >
        <div className="flex flex-col bg-overlay rounded-card border border-hair px-1 w-full">
          <Appear size="micro" rise={1}>
            <Menu
              aria-label={label}
              className={() => "flex flex-col w-full"}
              autoFocus
              selectionMode="single"
              disallowEmptySelection
              selectedKeys={[value]}
              onSelectionChange={(keys) => {
                const [key] = keys === "all" ? [] : keys;
                if (key !== undefined && String(key) !== value) onChange(String(key));
              }}
            >
              {options.map((option) => (
                <MenuItem
                  key={option.id}
                  id={option.id}
                  textValue={option.label}
                  data-testid={`choice-${testIdKey(option.id)}`}
                  className={() =>
                    `flex flex-row items-center w-full px-2 gap-2 text-ink rounded-control data-[hovered]:bg-selected data-[focus-visible]:bg-selected`
                  }
                >
                  <>
                    <span className="flex-1 truncate">{option.label}</span>
                    {option.id === value && (
                      <span className="text-subtle">{theme.icons.success}</span>
                    )}
                  </>
                </MenuItem>
              ))}
            </Menu>
          </Appear>
        </div>
      </Popover>
    </MenuTrigger>
  );
}
