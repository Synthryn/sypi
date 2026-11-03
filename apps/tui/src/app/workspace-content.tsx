/** @jsxImportSource @sytui/react */
import { Button, NativeSource, Stack, Text } from "@sytui/react";
import type { AppSource, UIViewport } from "sytui";
import type { UIActionBinding } from "sytui/ui";
import type { ReactElement } from "react";
import { appearanceTextColor, type PresentationPalette } from "../presentation/select.ts";

/** What the workspace shows in the space the presentation gives it. */
export interface WorkspaceContent {
  readonly destination:
    | {
        /** The profile editor; its host cannot be asked to stop from here. */
        readonly kind: "profiles";
        readonly source: AppSource<unknown>;
        /** Present when a destination publication left a draft to recover. */
        readonly notice?: string;
        readonly recoverDisabled: boolean;
      }
    | {
        readonly kind: "view";
        readonly source: AppSource<unknown>;
        /** Keys the view so Stop works from anywhere inside it. */
        readonly stopId: string;
        readonly stopBinding: UIActionBinding;
        /** Names the child run a pending decision belongs to. */
        readonly origin?: string;
        readonly status?: string;
      };
  /** Settings-lookup status and transient usage, shown above the destination. */
  readonly notices: readonly string[];
  readonly palette?: PresentationPalette | undefined;
}

function Destination({
  content,
  viewport,
}: {
  content: WorkspaceContent["destination"];
  viewport: UIViewport;
}): ReactElement {
  if (content.kind === "profiles") {
    const editor = <NativeSource source={content.source} viewport={viewport} />;
    return content.notice ? (
      <Stack direction="column" className="col grow overflow-clip">
        <Text text={content.notice} />
        <Button
          label="Recover destination draft"
          commandId="workspace.models"
          disabled={content.recoverDisabled}
        />
        {editor}
      </Stack>
    ) : (
      editor
    );
  }
  return (
    <Stack
      id={content.stopId}
      className="col grow overflow-clip"
      direction="column"
      bindings={[content.stopBinding]}
    >
      {content.origin ? <Text text={content.origin} /> : null}
      <NativeSource source={content.source} viewport={viewport} />
      {content.status ? <Text text={content.status} /> : null}
    </Stack>
  );
}

/** Rows a notice occupies once wrapped to the available columns. */
function noticeRows(notices: readonly string[], columns: number): number {
  return notices.reduce(
    (rows, line) => rows + Math.max(1, Math.ceil(line.length / Math.max(1, columns))),
    0,
  );
}

/** The destination under its notices, sized to the rows left after them. */
export function WorkspaceContentView({
  content,
  viewport,
}: {
  content: WorkspaceContent;
  viewport: UIViewport;
}): ReactElement {
  if (!content.notices.length)
    return <Destination content={content.destination} viewport={viewport} />;
  const { palette } = content;
  return (
    <Stack className="col grow overflow-clip" direction="column">
      {content.notices.map((line, index) => (
        <Text
          key={index}
          text={line}
          {...(palette
            ? {
                style: {
                  paint: {
                    foreground: appearanceTextColor(
                      palette.muted,
                      palette.canvas,
                      palette.contrast,
                    ),
                  },
                },
              }
            : { className: "fg-muted", tone: "muted" as const })}
        />
      ))}
      <Stack className="col grow overflow-clip" direction="column">
        <Destination
          content={content.destination}
          viewport={{
            ...viewport,
            rows: Math.max(1, viewport.rows - noticeRows(content.notices, viewport.columns)),
          }}
        />
      </Stack>
    </Stack>
  );
}
