import { createContext, type ReactElement, type ReactNode } from "react";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { LongText } from "../../ui/long-text-view.tsx";
import { DiffBody } from "../tool-cards/diff-body.tsx";
import { RichNode } from "./rich-nodes.tsx";

/** Draws what a view says where one of its buttons approves it; undefined in every other view. */
export const ApprovedWords = createContext<((said: ReactNode) => ReactNode) | undefined>(undefined);

export const isControl = ({ kind }: PublicClientNode): boolean =>
  kind === "button" || kind === "choice" || kind === "input";

/** A table as `label: value` lines, which wrap at any width. */
export const tableText = (
  header: readonly string[],
  rows: readonly (readonly string[])[],
): string =>
  rows.map((row) => row.map((cell, at) => `${header[at] ?? ""}: ${cell}`).join("\n")).join("\n\n");

/** Text a person approves with the view: hidden characters are written out. */
export const plain = (text: string): ReactElement => (
  <LongText className="text-ink break-words" text={showForApproval(text, "\n\t")} />
);

/** A node of a view that asks for approval: all it says, as the package wrote it, nothing folded, cut or left out. */
export function WholeNode({ node }: { readonly node: PublicClientNode }): ReactElement {
  const { theme } = useEnvironment();
  switch (node.kind) {
    case "text":
    case "code":
      return plain(node.text);
    case "table":
      return plain(
        tableText(
          node.columns.map((column) => column.label),
          node.rows,
        ),
      );
    case "badges":
      return plain(node.items.map((item) => item.label).join(", "));
    case "diff":
      return (
        <div className="flex flex-col">
          <span className={`${theme.typography.strong} text-primary break-words`}>
            {showForApproval(node.label)}
          </span>
          <DiffBody
            diff={showForApproval(node.text, "\n\t")}
            bare
            whole
            {...(node.layout ? { mode: node.layout } : {})}
          />
        </div>
      );
    default:
      return <RichNode node={node} />;
  }
}
