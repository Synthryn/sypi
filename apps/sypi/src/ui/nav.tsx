import { useState, type ReactElement, type ReactNode } from "react";
import { Disclosure as Expander, Button as Pressable } from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import { Chevron, Collapse } from "./collapse.tsx";
import { gap, px, py, type Cols } from "./space.ts";
import { SMALL_CONTROL } from "./control-size.ts";

export { List, ListHeading } from "./list-item.tsx";

export interface TabItem {
  readonly id: string;
  readonly label: string;
  readonly count?: number;
  readonly disabled?: boolean;
}

interface DisclosureProps {
  readonly title: string;
  readonly badge?: ReactNode;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onToggle?: (open: boolean) => void;
  /** Columns the content is indented from the trigger's edge (default 2). */
  readonly indent?: Cols;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

export function Disclosure({
  title,
  badge,
  open: controlled,
  defaultOpen = false,
  onToggle,
  indent = 2,
  className = "",
  testId,
  children,
}: DisclosureProps): ReactElement {
  const { theme } = useEnvironment();
  const [uncontrolled, setUncontrolled] = useState(defaultOpen);
  const isOpen = controlled ?? uncontrolled;

  return (
    <div
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-col ${className}`}
    >
      <Expander
        isExpanded={isOpen}
        onExpandedChange={(next) => {
          if (controlled === undefined) setUncontrolled(next);
          onToggle?.(next);
        }}
        className="flex flex-col"
      >
        <Pressable
          variant="quiet"
          size={SMALL_CONTROL}
          slot="trigger"
          aria-label={title}
          className={({ isHovered }) =>
            `flex flex-row items-center w-full rounded-control ${px(1)} ${gap(2)} ${theme.typography.chrome} ${
              isHovered ? "bg-mist text-ink" : "text-subtle"
            }`
          }
        >
          <Chevron
            open={isOpen}
            closed={theme.icons.chevronRight}
            opened={theme.icons.chevronDown}
          />
          <span className="min-w-0 truncate">{title}</span>
          {badge}
        </Pressable>
        {/* Not the library's DisclosurePanel: it unmounts at once, without the closing motion. */}
        <Collapse open={isOpen}>
          <div className={`flex flex-col ${px(indent)} ${py(0)}`}>{children}</div>
        </Collapse>
      </Expander>
    </div>
  );
}
