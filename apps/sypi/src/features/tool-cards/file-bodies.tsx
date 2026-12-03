import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import type { FolderListing, GlobMatches } from "./file-results.ts";

/** A glob's count line, its listed paths (`children`) and why the list may be short. */
export function GlobBody({
  found,
  children,
}: {
  readonly found: GlobMatches;
  readonly children: ReactNode;
}): ReactElement {
  const { search } = useEnvironment().config;
  return (
    <div className="flex flex-col">
      <span className="text-subtle">
        {search.globLabel.replace("{n}", String(found.lines.length))}
      </span>
      {children}
      {found.truncated && <span className="text-warning">{search.globCutLabel}</span>}
      {found.timedOut && <span className="text-warning">{search.globTimedOutLabel}</span>}
    </div>
  );
}

/** A folder read's entry count, its tree (`children`) and a note when it was cut. */
export function FolderBody({
  folder,
  children,
}: {
  readonly folder: FolderListing;
  readonly children: ReactNode;
}): ReactElement {
  const { search } = useEnvironment().config;
  return (
    <div className="flex flex-col">
      <span className="text-subtle">{search.treeLabel.replace("{n}", String(folder.entries))}</span>
      {children}
      {folder.truncated && <span className="text-warning">{search.treeCutLabel}</span>}
    </div>
  );
}
