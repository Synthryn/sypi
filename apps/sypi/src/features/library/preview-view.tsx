import type { ReactElement } from "react";
import type { LibrarySession } from "../../runtime/control.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { EmptyState, Loading, gapY, px } from "../../ui/index.ts";
import { deriveTitle } from "./auto-title.ts";
import type { SessionPreview } from "./preview.ts";

/** The last messages of the selected session, beside or below the list. */
export function SessionPreviewPane({
  session,
  preview,
}: {
  readonly session: LibrarySession | undefined;
  readonly preview: SessionPreview | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.library;
  return (
    <div
      data-testid="library-preview"
      className={`flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden bg-surface ${px(2)} ${gapY(1)}`}
    >
      {session !== undefined && (
        <span className={`truncate text-ink ${theme.typography.strong}`}>
          {session.title ?? ui.untitled}
        </span>
      )}
      {session !== undefined && (preview === undefined || preview.status === "loading") && (
        <Loading label={ui.previewLoading} />
      )}
      {preview?.status === "none" && <EmptyState icon="session" title={ui.previewEmpty} />}
      {preview?.status === "ready" &&
        preview.messages.map((message, at) => (
          <div key={at} className="flex flex-col">
            <span className={`${theme.typography.footnote} text-accent`}>
              {message.role === "user" ? ui.userKind : ui.assistantKind}
            </span>
            <span className="break-words text-ink">
              {deriveTitle(message.text, ui.previewChars) ?? ""}
            </span>
          </div>
        ))}
    </div>
  );
}
