import type { ReactElement } from "react";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Icon } from "../../ui/icon.tsx";

/** What the palette's "Load more" row draws: Zen's plain row with the count, else the icon row. */
export function LoadMoreBody({
  zen,
  focused,
  label,
  left,
}: {
  readonly zen: boolean;
  readonly focused: boolean;
  readonly label: string;
  readonly left: number;
}): ReactElement {
  const { config, theme } = useEnvironment();
  if (!zen) {
    return (
      <>
        <div className="flex flex-row w-[2ch] shrink-0 justify-center text-subtle">
          <Icon name="more" />
        </div>
        <span className="flex-1 min-w-0 truncate">{label}</span>
      </>
    );
  }
  return (
    <>
      <span className="w-[2ch] shrink-0 text-accent">{focused ? theme.icons.tool : ""}</span>
      <span className="flex-1 min-w-0 truncate">{config.palette.loadMore}</span>
      <span className="shrink-0 text-subtle">
        {fill(config.palette.loadMoreCount, { count: left })}
      </span>
    </>
  );
}
