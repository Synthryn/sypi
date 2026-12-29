import type { ReactElement, ReactNode } from "react";
import type { ToolsConfig } from "../../config/domains/tools.ts";
import { px } from "../../ui/space.ts";
import { asciiSafe } from "./card.tsx";

/**
 * A tool body in its `tools.box` frame: `tint` and `none` draw the output bare (tint keeps the
 * quiet gutter bar), `bar` a coloured bar at the left, `rounded` and `square` a line round it.
 */
export function ToolBox({
  box,
  ascii,
  indent = false,
  children,
}: {
  readonly box: ToolsConfig["box"];
  readonly ascii: boolean;
  /** A bare body stands at the text column, under the title (the minimal interface's tint). */
  readonly indent?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const body = <div className="flex flex-col flex-1 min-w-0">{children}</div>;
  if (box === "none") return indent ? <div className="flex flex-row pl-col-2">{body}</div> : body;
  if (box === "bar") {
    return <div className="flex flex-row border-l-2 border-primary pl-col-1">{body}</div>;
  }
  if (box === "rounded" || box === "square") {
    return (
      <div
        className={`flex flex-col bg-canvas ${box === "rounded" ? "rounded-card" : ""} border border-border ${px(1)}`}
      >
        {children}
      </div>
    );
  }
  return (
    <div className="flex flex-row gap-1">
      <span className="shrink-0 text-subtle">{asciiSafe(ascii, "\u2502", "|")}</span>
      {body}
    </div>
  );
}
